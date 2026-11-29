import { describe, expect, it } from 'vitest';
import { parseDocsIngestArgs, requiresSeedApply } from './cli-args.ts';

const tenantId = 'c0a80123-4567-489a-8abc-0123456789ab';

describe('documentation CLI arguments', () => {
  it('accepts a tenant with a local path or public URL and optional live mode', () => {
    expect(parseDocsIngestArgs([
      '--tenant',
      tenantId,
      '--path',
      'docs',
      '--url',
      'https://docs.example.com/help',
      '--live',
    ])).toEqual({
      tenantId,
      path: 'docs',
      urls: ['https://docs.example.com/help'],
      live: true,
    });
  });

  it('rejects missing inputs and invalid tenant ids', () => {
    expect(() => parseDocsIngestArgs(['--tenant', tenantId])).toThrow();
    expect(() => parseDocsIngestArgs(['--tenant', 'not-a-uuid', '--path', 'docs'])).toThrow();
  });
});

describe('tenant seed CLI guard', () => {
  it('requires the explicit --apply flag', () => {
    expect(requiresSeedApply([])).toBe(false);
    expect(requiresSeedApply(['--apply'])).toBe(true);
    expect(() => requiresSeedApply(['--force'])).toThrow();
  });
});
