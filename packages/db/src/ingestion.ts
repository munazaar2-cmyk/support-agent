import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { TenantIdSchema } from '@support-agent/core';
import type { withTenant } from './pool.ts';
import {
  documentChunkLimits,
  parseDocument,
  type DocumentFormat,
} from './document-content.ts';
import { hashDocument, ingestDocument, type DocumentKind, type IngestDocumentResult } from './documents.ts';
import { safeWebLimits, PublicUrlLoader, validatePublicHttpUrl } from './safe-web.ts';
import type { Embedder } from './embeddings.ts';

const SUPPORTED_EXTENSIONS = new Map<string, DocumentFormat>([
  ['.md', 'markdown'],
  ['.txt', 'text'],
  ['.html', 'html'],
  ['.htm', 'html'],
]);
const MAX_FILE_BYTES = safeWebLimits.maxPageBytes;
const MAX_DIRECTORY_ENTRIES = 10_000;

export interface IngestionSummary {
  total: number;
  unchanged: number;
  ingested: number;
  chunks: number;
  embeddings: number;
}

interface LocalFile {
  absolutePath: string;
  relativePath: string;
  format: DocumentFormat;
}

function emptySummary(): IngestionSummary {
  return { total: 0, unchanged: 0, ingested: 0, chunks: 0, embeddings: 0 };
}

function addResult(summary: IngestionSummary, result: IngestDocumentResult): void {
  summary.total += 1;
  summary.unchanged += result.status === 'unchanged' ? 1 : 0;
  summary.ingested += result.status === 'ingested' ? 1 : 0;
  summary.chunks += result.chunkCount;
  summary.embeddings += result.embeddingCount;
}

async function findLocalFiles(root: string): Promise<LocalFile[]> {
  const files: LocalFile[] = [];
  const pendingDirectories = [root];
  let visitedEntries = 0;

  while (pendingDirectories.length > 0) {
    const directory = pendingDirectories.pop();
    if (!directory) {
      continue;
    }
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      visitedEntries += 1;
      if (visitedEntries > MAX_DIRECTORY_ENTRIES) {
        throw new Error('The local folder contains too many entries.');
      }
      if (entry.name.startsWith('.') || entry.name === 'node_modules') {
        continue;
      }
      const absolutePath = resolve(directory, entry.name);
      if (entry.isDirectory()) {
        pendingDirectories.push(absolutePath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const format = SUPPORTED_EXTENSIONS.get(extname(entry.name).toLowerCase());
      if (!format) {
        continue;
      }
      files.push({
        absolutePath,
        relativePath: relative(root, absolutePath).split(sep).join('/'),
        format,
      });
      if (files.length > safeWebLimits.maxPages) {
        throw new Error(`Local document limit is ${safeWebLimits.maxPages} files.`);
      }
    }
  }
  return files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

export async function ingestLocalDirectory(options: {
  tenantId: string;
  directory: string;
  kind?: DocumentKind;
  embedder: Embedder;
  tenantTransaction?: typeof withTenant;
}): Promise<IngestionSummary> {
  const tenantId = TenantIdSchema.parse(options.tenantId);
  const directory = z.string().trim().min(1).parse(options.directory);
  const root = resolve(directory);
  const rootStats = await stat(root);
  if (!rootStats.isDirectory()) {
    throw new Error('The --path value must point to a local directory.');
  }
  const files = await findLocalFiles(root);
  const summary = emptySummary();
  for (const file of files) {
    const fileStats = await stat(file.absolutePath);
    if (fileStats.size > MAX_FILE_BYTES) {
      throw new Error(`Document exceeds the ${MAX_FILE_BYTES}-byte size limit: ${file.relativePath}`);
    }
    const bytes = await readFile(file.absolutePath);
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error(`Document exceeds the ${MAX_FILE_BYTES}-byte size limit: ${file.relativePath}`);
    }
    const rawContent = bytes.toString('utf8');
    const document = parseDocument(rawContent, file.format, basename(file.absolutePath, extname(file.absolutePath)));
    if (!document.text) {
      throw new Error(`Document has no text content: ${file.relativePath}`);
    }
    const result = await ingestDocument({
      tenantId,
      source: 'file',
      urlOrPath: file.relativePath,
      title: document.title,
      content: document.text,
      contentHash: hashDocument(rawContent),
      kind: options.kind,
      embedder: options.embedder,
    }, options.tenantTransaction);
    addResult(summary, result);
  }
  return summary;
}

function formatFromContentType(contentType: string): DocumentFormat {
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase();
  if (mediaType === 'text/html' || mediaType === 'application/xhtml+xml') {
    return 'html';
  }
  if (mediaType === 'text/plain' || mediaType === 'text/markdown') {
    return mediaType === 'text/markdown' ? 'markdown' : 'text';
  }
  throw new Error('Public document must be served as HTML, Markdown, or plain text.');
}

export async function ingestPublicUrls(options: {
  tenantId: string;
  urls: readonly string[];
  kind?: DocumentKind;
  embedder: Embedder;
  loader?: PublicUrlLoader;
  tenantTransaction?: typeof withTenant;
}): Promise<IngestionSummary> {
  const tenantId = TenantIdSchema.parse(options.tenantId);
  const urls = z.array(z.string().url()).min(1).max(safeWebLimits.maxPages).parse(options.urls);
  const loader = options.loader ?? new PublicUrlLoader();
  const summary = emptySummary();

  for (const rawUrl of urls) {
    const originalUrl = validatePublicHttpUrl(rawUrl);
    const response = await loader.fetch(originalUrl.toString());
    const format = formatFromContentType(response.contentType);
    const fallbackTitle = response.url.pathname.split('/').filter(Boolean).pop() ??
      response.url.hostname;
    const document = parseDocument(response.body, format, fallbackTitle);
    if (!document.text) {
      throw new Error('The public page has no text content.');
    }
    const result = await ingestDocument({
      tenantId,
      source: 'url',
      urlOrPath: originalUrl.toString(),
      title: document.title,
      content: document.text,
      contentHash: hashDocument(response.body),
      kind: options.kind,
      embedder: options.embedder,
    }, options.tenantTransaction);
    addResult(summary, result);
  }
  return summary;
}

export { documentChunkLimits };
