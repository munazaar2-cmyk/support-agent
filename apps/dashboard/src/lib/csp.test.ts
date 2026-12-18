import { describe, expect, it } from 'vitest';
import { buildCsp } from './csp.ts';

describe('buildCsp', () => {
  const csp = buildCsp('https://xyz.supabase.co');

  it('allows self-hosted and inline scripts (Next.js bootstrap)', () => {
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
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
    const bare = buildCsp('');
    expect(bare).toContain("connect-src 'self'");
    expect(bare).not.toContain('connect-src  ');
  });

  it('only allows eval when explicitly enabled (dev mode)', () => {
    expect(buildCsp('', true)).toContain("'unsafe-eval'");
    expect(buildCsp('', false)).not.toContain('unsafe-eval');
    expect(csp).not.toContain('unsafe-eval');
  });
});
