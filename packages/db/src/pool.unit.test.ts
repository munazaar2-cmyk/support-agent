import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadEnv: vi.fn(),
  warn: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
  poolOptions: [] as Array<{ connectionString: string; ssl: unknown }>,
}));

vi.mock('@support-agent/core', () => ({
  createLogger: () => ({ warn: mocks.warn }),
  loadEnv: mocks.loadEnv,
}));

vi.mock('pg', () => ({
  Pool: class {
    constructor(options: { connectionString: string; ssl: unknown }) {
      mocks.poolOptions.push(options);
    }

    connect() {
      return mocks.connect();
    }

    end() {
      return mocks.end();
    }
  },
}));

import { checkConnection, resetPool } from './pool.ts';

beforeEach(() => {
  resetPool();
  mocks.loadEnv.mockReset();
  mocks.warn.mockReset();
  mocks.connect.mockReset();
  mocks.query.mockReset();
  mocks.release.mockReset();
  mocks.end.mockReset();
  mocks.poolOptions.length = 0;
  mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
  mocks.query.mockResolvedValue({ rowCount: 1 });
  mocks.end.mockResolvedValue(undefined);
});

afterEach(() => {
  resetPool();
});

describe('database pool configuration', () => {
  it('disables SSL for a local host', async () => {
    const connectionString = 'postgresql://test-user:test-password@localhost:5432/test';
    mocks.loadEnv.mockReturnValue({ NODE_ENV: 'development', DATABASE_URL: connectionString });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(connectionString);
    expect(mocks.poolOptions[0]?.ssl).toBe(false);
  });

  it('enables SSL for a non-local DATABASE_URL', async () => {
    const connectionString = 'postgresql://test-user:test-password@db.example.invalid:5432/app';
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'development',
      DATABASE_URL: connectionString,
      TEST_DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
    });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(connectionString);
    expect(mocks.poolOptions[0]?.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('uses TEST_DATABASE_URL without SSL in test mode', async () => {
    const testDatabaseUrl = 'postgresql://test:test@localhost:5432/test';
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://test-user:test-password@db.example.invalid:5432/app',
      TEST_DATABASE_URL: testDatabaseUrl,
    });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(testDatabaseUrl);
    expect(mocks.poolOptions[0]?.ssl).toBe(false);
  });
});

describe('checkConnection error logging', () => {
  it('logs the pg code and a redacted message, then rethrows', async () => {
    const connectionString = 'postgresql://test-user:test-password@db.example.invalid:5432/app';
    const error = Object.assign(
      new Error(`connection failed for ${connectionString} as test-user with test-password`),
      { code: 'ECONNRESET' }
    );
    mocks.loadEnv.mockReturnValue({ NODE_ENV: 'development', DATABASE_URL: connectionString });
    mocks.connect.mockRejectedValue(error);

    await expect(checkConnection()).rejects.toBe(error);

    const logged = JSON.stringify(mocks.warn.mock.calls);
    expect(logged).toContain('ECONNRESET');
    expect(logged).toContain('[redacted]');
    expect(logged).not.toContain(connectionString);
    expect(logged).not.toContain('test-user');
    expect(logged).not.toContain('test-password');
  });
});
