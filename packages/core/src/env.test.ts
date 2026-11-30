import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from './env.ts';

const originalEnv = process.env;

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('PORT', '3333');
  vi.stubEnv('DATABASE_URL', 'postgresql://localhost:5432/test');
  vi.stubEnv('LOG_LEVEL', 'silent');
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = originalEnv;
});

describe('loadEnv', () => {
  it('returns a typed config when required variables are present', () => {
    const env = loadEnv();
    expect(env.NODE_ENV).toBe('test');
    expect(env.PORT).toBe(3333);
    expect(env.DATABASE_URL).toBe('postgresql://localhost:5432/test');
    expect(env.LOG_LEVEL).toBe('silent');
  });

  it('accepts optional Supabase and test database variables', () => {
    vi.stubEnv('TEST_DATABASE_URL', 'postgresql://localhost:5432/test');
    vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-key');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
    vi.stubEnv('GEMINI_EMBEDDING_MODEL', 'gemini-embedding-2');
    const env = loadEnv();
    expect(env.TEST_DATABASE_URL).toBe('postgresql://localhost:5432/test');
    expect(env.SUPABASE_URL).toBe('https://example.supabase.co');
    expect(env.SUPABASE_ANON_KEY).toBe('anon-key');
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe('service-role-key');
    expect(env.GEMINI_EMBEDDING_MODEL).toBe('gemini-embedding-2');
  });

  it('omits optional Supabase variables when not set', () => {
    vi.unstubAllEnvs();
    delete process.env.TEST_DATABASE_URL;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    vi.stubEnv('DATABASE_URL', 'postgresql://localhost:5432/test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    const env = loadEnv();
    expect(env.TEST_DATABASE_URL).toBeUndefined();
    expect(env.SUPABASE_URL).toBeUndefined();
    expect(env.SUPABASE_ANON_KEY).toBeUndefined();
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
  });

  it('treats blank optional Gemini settings as unset', () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GEMINI_EMBEDDING_MODEL', '');
    const env = loadEnv();
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GEMINI_EMBEDDING_MODEL).toBeUndefined();
  });

  it('throws a clear message naming the missing required variable', () => {
    vi.unstubAllEnvs();
    delete process.env.DATABASE_URL;
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    // DATABASE_URL intentionally missing
    expect(() => loadEnv()).toThrow(/missing required variable: DATABASE_URL/);
  });

  it('throws a clear message when DATABASE_URL is malformed', () => {
    vi.stubEnv('DATABASE_URL', 'not-a-url');
    expect(() => loadEnv()).toThrow(/invalid variable: DATABASE_URL/);
  });

  it('throws a clear message when PORT is not a positive integer', () => {
    vi.stubEnv('PORT', 'not-a-number');
    expect(() => loadEnv()).toThrow(/invalid variable: PORT/);
  });

  it('does not print secret values in the error message', () => {
    vi.unstubAllEnvs();
    delete process.env.DATABASE_URL;
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('PORT', '3333');
    vi.stubEnv('GEMINI_API_KEY', 'super-secret-value');
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_secret');
    // DATABASE_URL missing so it throws before secrets are touched
    try {
      loadEnv();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain('super-secret-value');
      expect(message).not.toContain('sk_test_secret');
      expect(message).toContain('DATABASE_URL');
    }
  });
});
