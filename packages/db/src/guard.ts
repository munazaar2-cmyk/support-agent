import { loadEnv } from '@support-agent/core';

export function assertTestDatabase(): void {
  const env = loadEnv();

  if (!env.TEST_DATABASE_URL) {
    throw new Error(
      'TEST_DATABASE_URL is required for integration tests. ' +
        'It must point to a local Docker Postgres test database, never Supabase.'
    );
  }

  if (env.TEST_DATABASE_URL === env.DATABASE_URL) {
    throw new Error(
      'TEST_DATABASE_URL must not equal DATABASE_URL. ' +
        'Integration tests must use a separate test database, never Supabase.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(env.TEST_DATABASE_URL);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid URL.');
  }

  const host = parsed.hostname.toLowerCase().replace(/[[]/g, '').replace(/[\]]/g, '');
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';

  if (!isLocal) {
    throw new Error(
      `TEST_DATABASE_URL must point to a local host, but targets ${host}. ` +
        'Integration tests must use a local Docker Postgres test database, never Supabase.'
    );
  }
}

export { assertTestDatabase as guardTestDatabase };
