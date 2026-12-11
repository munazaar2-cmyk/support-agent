import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config.ts';

describe('security headers', () => {
  it('sets baseline headers on every route', async () => {
    const config = await nextConfig.headers?.();
    expect(config).toHaveLength(1);
    const headers = config?.[0]?.headers ?? [];
    const byKey = new Map(headers.map(h => [h.key, h.value]));
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(byKey.get('Permissions-Policy')).toContain('camera=()');
    expect(config?.[0]?.source).toBe('/:path*');
  });

  it('middleware matcher covers app routes but not static assets', async () => {
    const { config } = await import('./middleware.ts');
    expect(config.matcher[0]).toContain('(?!_next/static');
  });
});
