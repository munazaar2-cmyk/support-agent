import { createHash } from 'node:crypto';
import type { PoolClient, QueryResultRow } from 'pg';
import { z } from 'zod';
import { TenantIdSchema } from '@support-agent/core';
import { withTenant } from './pool.ts';
import { chunkDocument } from './document-content.ts';
import { EmbeddingSchema, type Embedder, type Embedding } from './embeddings.ts';

const DocumentSourceSchema = z.enum(['file', 'url']);
export type DocumentSource = z.infer<typeof DocumentSourceSchema>;

export const DocumentKindSchema = z.enum(['primary', 'extra']);
export type DocumentKind = z.infer<typeof DocumentKindSchema>;

const DocumentRowSchema = z.object({
  id: z.string().uuid(),
  content_hash: z.string().regex(/^[0-9a-f]{64}$/),
  title: z.string().min(1),
});

const ExistingChunkSchema = z.object({
  heading_path: z.string(),
  content: z.string().min(1),
  embedding: z.string().regex(/^\[[\d.eE,+\- ]+\]$/).transform(value =>
    EmbeddingSchema.parse(value.slice(1, -1).split(',').map(Number)),
  ),
});

const SearchRowSchema = z.object({
  title: z.string().min(1),
  source: DocumentSourceSchema,
  url_or_path: z.string().min(1),
  heading_path: z.string(),
  content: z.string().min(1),
  score: z.number().finite(),
});

export interface IngestDocumentInput {
  tenantId: string;
  source: DocumentSource;
  urlOrPath: string;
  title: string;
  content: string;
  contentHash: string;
  kind?: DocumentKind;
  embedder: Embedder;
}

export interface IngestDocumentResult {
  status: 'unchanged' | 'ingested';
  documentId: string;
  chunkCount: number;
  embeddingCount: number;
}

export interface SearchDocumentResult {
  no_confident_match: boolean;
  results: Array<{
    score: number;
    title: string;
    url: string;
    heading: string;
    content: string;
  }>;
}

export const documentSearchDefaults = {
  // Fewer, tighter results keep tool output (which is re-sent to the model
  // on every subsequent step) small enough that a how-to run stays in the
  // low-thousands-of-tokens range.
  limit: 3,
  minimumScore: 0.55,
} as const;

const UNTRUSTED_DATA_START = '<<<BEGIN UNTRUSTED DOCUMENT DATA>>>';
const UNTRUSTED_DATA_END = '<<<END UNTRUSTED DOCUMENT DATA>>>';

function vectorLiteral(rawEmbedding: unknown): string {
  const embedding = EmbeddingSchema.parse(rawEmbedding);
  return `[${embedding.join(',')}]`;
}

export function hashDocument(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function formatUntrustedDocumentData(content: string): string {
  const validatedContent = z.string().parse(content);
  const escapeDelimiter = (delimiter: string): string =>
    delimiter.replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
  const safeContent = validatedContent
    .replaceAll(UNTRUSTED_DATA_START, escapeDelimiter(UNTRUSTED_DATA_START))
    .replaceAll(UNTRUSTED_DATA_END, escapeDelimiter(UNTRUSTED_DATA_END));
  return `${UNTRUSTED_DATA_START}\n${safeContent}\n${UNTRUSTED_DATA_END}`;
}

export async function ingestDocument(
  input: IngestDocumentInput,
  tenantTransaction: typeof withTenant = withTenant,
): Promise<IngestDocumentResult> {
  const validated = z.object({
    tenantId: TenantIdSchema,
    source: DocumentSourceSchema,
    urlOrPath: z.string().trim().min(1),
    title: z.string().trim().min(1),
    content: z.string().trim().min(1),
    contentHash: z.string().regex(/^[0-9a-f]{64}$/),
    kind: DocumentKindSchema.default('primary'),
  }).parse(input);

  const existing = await tenantTransaction(validated.tenantId, async client => {
    const result = await client.query<QueryResultRow>(
      `SELECT id, content_hash, title FROM app.documents
       WHERE tenant_id = $1 AND source = $2 AND url_or_path = $3`,
      [validated.tenantId, validated.source, validated.urlOrPath],
    );
    const row = result.rows[0];
    return row ? DocumentRowSchema.parse(row) : null;
  });
  if (existing?.content_hash === validated.contentHash && existing.title === validated.title) {
    return {
      status: 'unchanged',
      documentId: existing.id,
      chunkCount: 0,
      embeddingCount: 0,
    };
  }

  const chunks = chunkDocument(validated.content);
  const reusable = new Map<string, Embedding[]>();
  if (existing) {
    const oldChunks = await tenantTransaction(validated.tenantId, async client => {
      const result = await client.query<QueryResultRow>(
        `SELECT heading_path, content, embedding::text AS embedding
         FROM app.chunks WHERE tenant_id = $1 AND document_id = $2`,
        [validated.tenantId, existing.id],
      );
      return result.rows.map(row => ExistingChunkSchema.parse(row));
    });
    if (existing.title === validated.title) {
      for (const chunk of oldChunks) {
        const key = chunkReuseKey(chunk.heading_path, chunk.content);
        const embeddings = reusable.get(key) ?? [];
        embeddings.push(chunk.embedding);
        reusable.set(key, embeddings);
      }
    }
  }

  const embedded: Embedding[] = [];
  let embeddingCount = 0;
  for (const chunk of chunks) {
    const key = chunkReuseKey(chunk.headingPath, chunk.content);
    const priorEmbeddings = reusable.get(key);
    const priorEmbedding = priorEmbeddings?.shift();
    if (priorEmbedding) {
      embedded.push(priorEmbedding);
      continue;
    }
    embedded.push(EmbeddingSchema.parse(await input.embedder.embedDocument({
      title: validated.title,
      headingPath: chunk.headingPath,
      content: chunk.content,
    })));
    embeddingCount += 1;
  }

  const documentId = await tenantTransaction(validated.tenantId, async client => {
    const result = await client.query<QueryResultRow>(
      `INSERT INTO app.documents
         (tenant_id, source, url_or_path, title, content_hash, kind)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, source, url_or_path)
       DO UPDATE SET title = EXCLUDED.title,
                     content_hash = EXCLUDED.content_hash,
                     kind = EXCLUDED.kind,
                     updated_at = now()
       RETURNING id, content_hash, title`,
      [
        validated.tenantId,
        validated.source,
        validated.urlOrPath,
        validated.title,
        validated.contentHash,
        validated.kind,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Document upsert returned no row.');
    }
    const document = DocumentRowSchema.parse(row);
    await client.query(
      'DELETE FROM app.chunks WHERE tenant_id = $1 AND document_id = $2',
      [validated.tenantId, document.id],
    );
    for (const [position, chunk] of chunks.entries()) {
      const embedding = embedded[position];
      if (!embedding) {
        throw new Error('Document chunk embedding is missing.');
      }
      await client.query(
        `INSERT INTO app.chunks
           (tenant_id, document_id, heading_path, content, token_count, embedding, position)
         VALUES ($1, $2, $3, $4, $5, $6::vector, $7)`,
        [
          validated.tenantId,
          document.id,
          chunk.headingPath,
          chunk.content,
          chunk.tokenCount,
          vectorLiteral(embedding),
          chunk.position,
        ],
      );
    }
    return document.id;
  });

  return {
    status: 'ingested',
    documentId,
    chunkCount: chunks.length,
    embeddingCount,
  };
}

function chunkReuseKey(headingPath: string, content: string): string {
  return createHash('sha256')
    .update(headingPath, 'utf8')
    .update('\0')
    .update(content, 'utf8')
    .digest('hex');
}

export async function searchDocuments(
  client: PoolClient,
  tenantId: string,
  query: string,
  embedder: Embedder,
  options: { limit?: number; minimumScore?: number } = {},
): Promise<SearchDocumentResult> {
  const validated = z.object({
    tenantId: TenantIdSchema,
    query: z.string().trim().min(1).max(2000),
    limit: z.number().int().min(1).max(20).default(documentSearchDefaults.limit),
    minimumScore: z.number().min(-1).max(1).default(documentSearchDefaults.minimumScore),
  }).parse({ tenantId, query, ...options });
  const embedding = vectorLiteral(await embedder.embedQuery(validated.query));
  const rows = await client.query<QueryResultRow>(
    `SELECT d.title, d.source, d.url_or_path, c.heading_path, c.content,
            1 - (c.embedding <=> $2::vector) AS score
     FROM app.chunks c
     JOIN app.documents d
       ON d.tenant_id = c.tenant_id AND d.id = c.document_id
     WHERE c.tenant_id = $1
     ORDER BY c.embedding <=> $2::vector, c.position
     LIMIT $3`,
    [validated.tenantId, embedding, validated.limit],
  );
  const results = rows.rows
    .map(row => SearchRowSchema.parse(row))
    .filter(row => row.score >= validated.minimumScore)
    .map(row => ({
      score: row.score,
      title: row.title,
      url: row.url_or_path,
      heading: row.heading_path,
      content: formatUntrustedDocumentData(row.content),
    }));
  return {
    no_confident_match: results.length === 0,
    results,
  };
}
