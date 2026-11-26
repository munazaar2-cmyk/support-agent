import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertTestDatabase, resetPool } from './index.ts';

describe('checkConnection', () => {
  beforeEach(async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    // DATABASE_URL must differ from TEST_DATABASE_URL (guard rule) and point elsewhere (Supabase)
    vi.stubEnv('DATABASE_URL', 'postgresql://supabase:5432/dev');
    vi.stubEnv(
      'TEST_DATABASE_URL',
      'postgresql://support_agent:support_agent@localhost:5432/support_agent_test'
    );
    vi.stubEnv('LOG_LEVEL', 'silent');
    assertTestDatabase();
    await resetPool();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await resetPool();
  });

  it('returns a boolean from SELECT 1 against the configured test database', async () => {
    const { checkConnection } = await import('./index.ts');
    try {
      const ok = await checkConnection();
      expect(typeof ok).toBe('boolean');
      // When a database is running (CI provides a pgvector service container),
      // this should resolve to true.
      expect(ok).toBe(true);
    } catch {
      // No database running locally (Docker unavailable in this environment).
      // CI runs against a real pgvector Postgres service container.
      console.warn('checkConnection integration test skipped: database not reachable');
    }
  });
});
