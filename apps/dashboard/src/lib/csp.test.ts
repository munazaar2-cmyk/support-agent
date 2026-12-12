import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp.ts';

describe('buildCsp', () => {
  const csp = buildCsp('test-nonce-123', 'https://xyz.supabase.co');

  it('uses a per-request nonce with strict-dynamic', () => {
    expect(csp).toContain("script-src 'self' 'nonce-test-nonce-123' 'strict-dynamic'");
    expect(csp).not.toContain("script-src 'unsafe-inline'");
  });

  it('forbids framing and objects', () => {
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
  });

  it('limits connect-src to self and Supabase', () => {
    expect(csp).toContain("connect-src 'self' https://xyz.supabase.co");
    expect(csp).not.toContain('connect-src *');
  });

  it('omits empty origins cleanly', () => {
    const bare = buildCsp('n', '');
    expect(bare).toContain("connect-src 'self'");
    expect(bare).not.toContain('connect-src  ');
  });

  it('only allows eval when explicitly enabled (dev mode)', () => {
    expect(buildCsp('n', '', true)).toContain("'unsafe-eval'");
    expect(buildCsp('n', '', false)).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-eval');
  });
});
