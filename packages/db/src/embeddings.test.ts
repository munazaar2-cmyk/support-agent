import { describe, expect, it } from 'vitest';
import { EMBEDDING_DIMENSIONS, FakeEmbedder } from './embeddings.ts';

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
