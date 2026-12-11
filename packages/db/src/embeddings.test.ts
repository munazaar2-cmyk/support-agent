import { describe, expect, it } from 'vitest';
import { ApiError } from '@google/genai';
import type { GoogleGenAI } from '@google/genai';
import {
  EMBEDDING_DIMENSIONS,
  FakeEmbedder,
  GeminiEmbedder,
} from './embeddings.ts';

describe('FakeEmbedder', () => {
  it('creates deterministic finite vectors without network access', async () => {
    const first = new FakeEmbedder();
    const second = new FakeEmbedder();
    const input = {
      title: 'Billing',
      headingPath: 'Refunds',
      content: 'Duplicate payments are refundable.',
    };

    await expect(first.embedDocument(input)).resolves.toEqual(
      await second.embedDocument(input),
    );
    const punctuation = await first.embedQuery('?!');
    expect(punctuation).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(punctuation.every(Number.isFinite)).toBe(true);
    expect(punctuation.some(value => value !== 0)).toBe(true);
  });
});

describe('GeminiEmbedder retries', () => {
  it('retries the identical embedding request and accounts for one successful result', async () => {
    const requests: Parameters<
      GoogleGenAI['models']['embedContent']
    >[0][] = [];
    let calls = 0;
    const client = new GeminiEmbedder(
      { apiKey: 'fake-key', model: 'fake-embedding-model' },
      {
        retry: {
          sleep: async () => undefined,
          random: () => 0.5,
        },
        embedContent: async request => {
          requests.push(request);
          calls += 1;
          if (calls === 1) {
            throw new ApiError({ message: 'temporary failure', status: 503 });
          }
          return {
            embeddings: [{ values: Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.25) }],
          };
        },
      },
    );

    const embedding = await client.embedQuery('billing help');

    expect(calls).toBe(2);
    expect(requests[0]).toBe(requests[1]);
    expect(embedding).toHaveLength(EMBEDDING_DIMENSIONS);
  });
});
