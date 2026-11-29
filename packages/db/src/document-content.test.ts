import { describe, expect, it } from 'vitest';
import { chunkDocument, parseDocument } from './document-content.ts';

describe('document parsing', () => {
  it('extracts HTML titles and headings while removing script content', () => {
    const parsed = parseDocument(
      '<html><head><title>Billing help</title><script>do not ingest</script></head>' +
        '<body><h1>Payments</h1><h2>Refunds</h2><p>Refunds take 5 days.</p></body></html>',
      'html',
      'fallback',
    );

    expect(parsed.title).toBe('Billing help');
    expect(parsed.text).toContain('# Payments');
    expect(parsed.text).toContain('## Refunds');
    expect(parsed.text).toContain('Refunds take 5 days.');
    expect(parsed.text).not.toContain('do not ingest');
  });

  it('keeps heading paths and overlaps adjacent approximately 500-token chunks', () => {
    const body = Array.from({ length: 900 }, (_, index) => `supportword${index}`).join(' ');
    const chunks = chunkDocument(`# Billing\n## Refunds\n${body}`);

    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.headingPath).toBe('Billing > Refunds');
    expect(chunks[0]?.tokenCount).toBeLessThanOrEqual(500);
    const firstWords = chunks[0]?.content.split(' ') ?? [];
    const nextWords = chunks[1]?.content.split(' ') ?? [];
    const overlap = nextWords.slice(0, 8).join(' ');
    expect(firstWords.join(' ')).toContain(overlap);
    expect(chunks.every(chunk => chunk.position >= 0)).toBe(true);
  });
});
