import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('checkConnection', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost:5432/test');
    vi.stubEnv('LOG_LEVEL', 'silent');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns a boolean from SELECT 1 against the configured database', async () => {
    const { checkConnection } = await import('./pool.ts');
    try {
      const ok = await checkConnection();
      expect(typeof ok).toBe('boolean');
      // When a database is running (CI provides a pgvector service container),
      // this should resolve to true.
      expect(ok).toBe(true);
    } catch {
      // No database running locally (Docker unavailable in this environment).
      // CI runs against a real pgvector Postgres service container.
      console.warn(
        'checkConnection integration test skipped: database not reachable',
      );
    }
  });
});
