import { createHash } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import {
  GEMINI_REQUEST_TIMEOUT_MS,
  withRetry,
  type RetryOptions,
} from '@support-agent/core';
import { z } from 'zod';

export const EMBEDDING_DIMENSIONS = 768;

export const EmbeddingSchema = z.array(z.number().finite()).length(EMBEDDING_DIMENSIONS);
export type Embedding = z.infer<typeof EmbeddingSchema>;

export interface DocumentEmbeddingInput {
  title: string;
  headingPath: string;
  content: string;
}

export interface Embedder {
  embedDocument(input: DocumentEmbeddingInput): Promise<Embedding>;
  embedQuery(query: string): Promise<Embedding>;
}

type EmbedContentMethod = GoogleGenAI['models']['embedContent'];

export interface GeminiEmbedderOptions {
  retry?: RetryOptions;
  embedContent?: EmbedContentMethod;
}

const EmbedderConfigSchema = z.object({
  apiKey: z.string().min(1),
  model: z.string().min(1),
});

export class GeminiEmbedder implements Embedder {
  private readonly client: GoogleGenAI;
  private readonly model: string;
  private readonly retryOptions: RetryOptions;
  private readonly embedContent: EmbedContentMethod;

  constructor(
    config: { apiKey: string; model: string },
    options: GeminiEmbedderOptions = {},
  ) {
    const validated = EmbedderConfigSchema.parse(config);
    this.client = new GoogleGenAI({
      apiKey: validated.apiKey,
      httpOptions: {
        timeout: GEMINI_REQUEST_TIMEOUT_MS,
        retryOptions: { attempts: 1 },
      },
    });
    this.model = validated.model;
    this.retryOptions = options.retry ?? {};
    this.embedContent = options.embedContent
      ?? (request => this.client.models.embedContent(request));
  }

  async embedDocument(input: DocumentEmbeddingInput): Promise<Embedding> {
    const validated = z.object({
      title: z.string().min(1),
      headingPath: z.string(),
      content: z.string().min(1),
    }).parse(input);
    const heading = validated.headingPath || 'none';
    const text = `title: ${validated.title} | text: ${heading} - ${validated.content}`;
    return this.embedText(text);
  }

  async embedQuery(query: string): Promise<Embedding> {
    const validated = z.string().trim().min(1).max(2000).parse(query);
    return this.embedText(`task: search result | query: ${validated}`);
  }

  private async embedText(text: string): Promise<Embedding> {
    const request = {
      model: this.model,
      contents: text,
      config: { outputDimensionality: EMBEDDING_DIMENSIONS },
    } satisfies Parameters<EmbedContentMethod>[0];
    const response = await withRetry(
      () => this.embedContent(request),
      this.retryOptions,
    );
    const values = response.embeddings?.[0]?.values;
    if (!values) {
      throw new Error('Gemini returned no embedding values.');
    }
    return EmbeddingSchema.parse(values);
  }
}

function hashIndex(token: string): { index: number; sign: number } {
  const hash = createHash('sha256').update(token).digest();
  return {
    index: hash.readUInt32BE(0) % EMBEDDING_DIMENSIONS,
    sign: (hash[4]! & 1) === 0 ? 1 : -1,
  };
}

function normalizedHashEmbedding(text: string): Embedding {
  const normalized = text.toLowerCase();
  const tokens = normalized.match(/[\p{L}\p{N}]+/gu) ?? [normalized.trim()];
  const values = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);

  for (const token of tokens) {
    const { index, sign } = hashIndex(token);
    values[index] = (values[index] ?? 0) + sign;
  }
  for (let index = 0; index < tokens.length - 1; index += 1) {
    const pair = `${tokens[index]} ${tokens[index + 1]}`;
    const { index: bucket, sign } = hashIndex(pair);
    values[bucket] = (values[bucket] ?? 0) + sign;
  }

  const magnitude = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  if (magnitude === 0) {
    const { index, sign } = hashIndex(normalized || 'empty');
    values[index] = sign;
    return EmbeddingSchema.parse(values);
  }
  return EmbeddingSchema.parse(values.map(value => value / magnitude));
}

export class FakeEmbedder implements Embedder {
  readonly embeddedDocuments: DocumentEmbeddingInput[] = [];
  readonly embeddedQueries: string[] = [];

  async embedDocument(input: DocumentEmbeddingInput): Promise<Embedding> {
    const validated = z.object({
      title: z.string().min(1),
      headingPath: z.string(),
      content: z.string().min(1),
    }).parse(input);
    this.embeddedDocuments.push(validated);
    return normalizedHashEmbedding(
      `${validated.title} ${validated.headingPath} ${validated.content}`,
    );
  }

  async embedQuery(query: string): Promise<Embedding> {
    const validated = z.string().trim().min(1).max(2000).parse(query);
    this.embeddedQueries.push(validated);
    return normalizedHashEmbedding(validated);
  }
}
