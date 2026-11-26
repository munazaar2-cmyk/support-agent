import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertTestDatabase } from './guard.ts';

const originalEnv = process.env;

function stubTestEnv(vars: Record<string, string>): void {
  process.env = { ...originalEnv, ...vars } as NodeJS.ProcessEnv;
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('PORT', '3333');
  vi.stubEnv('DATABASE_URL', 'postgresql://supabase:5432/dev');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('TEST_DATABASE_URL', 'postgresql://localhost:5432/test');
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = originalEnv;
});

describe('assertTestDatabase', () => {
  it('passes when TEST_DATABASE_URL is set, differs from DATABASE_URL, and is local', () => {
    expect(() => assertTestDatabase()).not.toThrow();
  });

  it('throws when TEST_DATABASE_URL is missing', () => {
    vi.unstubAllEnvs();
    delete process.env.TEST_DATABASE_URL;
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    vi.stubEnv('DATABASE_URL', 'postgresql://supabase:5432/dev');
    vi.stubEnv('LOG_LEVEL', 'silent');
    expect(() => assertTestDatabase()).toThrow(/TEST_DATABASE_URL is required/);
  });

  it('throws when TEST_DATABASE_URL equals DATABASE_URL', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://localhost:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'postgresql://localhost:5432/dev',
    });
    expect(() => assertTestDatabase()).toThrow(/must not equal DATABASE_URL/);
  });

  it('throws when TEST_DATABASE_URL points at a non-local host', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://supabase:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'postgresql://supabase-db.example.com:5432/test',
    });
    expect(() => assertTestDatabase()).toThrow(/must point to a local host/);
  });

  it('throws when TEST_DATABASE_URL is not a valid URL', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://supabase:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'not-a-url',
    });
    expect(() => assertTestDatabase()).toThrow(/not a valid URL/);
  });

  it('accepts localhost', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://supabase:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'postgresql://localhost:5432/test',
    });
    expect(() => assertTestDatabase()).not.toThrow();
  });

  it('accepts 127.0.0.1', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://supabase:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'postgresql://127.0.0.1:5432/test',
    });
    expect(() => assertTestDatabase()).not.toThrow();
  });

  it('accepts ::1', () => {
    stubTestEnv({
      NODE_ENV: 'test',
      PORT: '3333',
      DATABASE_URL: 'postgresql://supabase:5432/dev',
      LOG_LEVEL: 'silent',
      TEST_DATABASE_URL: 'postgresql://[::1]:5432/test',
    });
    expect(() => assertTestDatabase()).not.toThrow();
  });
});
