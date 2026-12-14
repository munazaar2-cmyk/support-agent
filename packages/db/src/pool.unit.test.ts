import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  loadEnv: vi.fn(),
  warn: vi.fn(),
  connect: vi.fn(),
  query: vi.fn(),
  release: vi.fn(),
  end: vi.fn(),
  poolOptions: [] as Array<{ connectionString: string; ssl: unknown }>,
  poolInstances: [] as Array<{
    listeners: Map<string, Array<(error: unknown) => void>>;
    emit(event: string, error: unknown): void;
  }>,
}));

vi.mock('@support-agent/core', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...(actual as object),
    createLogger: () => ({ warn: mocks.warn }),
    loadEnv: mocks.loadEnv,
  };
});

vi.mock('pg', () => ({
  Pool: class {
    listeners = new Map<string, Array<(error: unknown) => void>>();

    constructor(options: { connectionString: string; ssl: unknown }) {
      mocks.poolOptions.push(options);
      mocks.poolInstances.push(this);
    }

    on(event: string, listener: (error: unknown) => void) {
      const list = this.listeners.get(event) ?? [];
      list.push(listener);
      this.listeners.set(event, list);
    }

    emit(event: string, error: unknown) {
      for (const listener of this.listeners.get(event) ?? []) {
        listener(error);
      }
    }

    connect() {
      return mocks.connect();
    }

    end() {
      return mocks.end();
    }
  },
}));

import { checkConnection, resetPool, withTenant } from './pool.ts';

beforeEach(async () => {
  await resetPool();
  mocks.loadEnv.mockReset();
  mocks.warn.mockReset();
  mocks.connect.mockReset();
  mocks.query.mockReset();
  mocks.release.mockReset();
  mocks.end.mockReset();
  mocks.poolOptions.length = 0;
  mocks.poolInstances.length = 0;
  mocks.connect.mockResolvedValue({ query: mocks.query, release: mocks.release });
  mocks.query.mockResolvedValue({ rowCount: 1 });
  mocks.end.mockResolvedValue(undefined);
});

afterEach(async () => {
  await resetPool();
});

describe('database pool configuration', () => {
  it('disables SSL for a local host', async () => {
    const connectionString = 'postgresql://localhost:5432/test';
    mocks.loadEnv.mockReturnValue({ NODE_ENV: 'development', DATABASE_URL: connectionString });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(connectionString);
    expect(mocks.poolOptions[0]?.ssl).toBe(false);
  });

  it('enables SSL for a non-local DATABASE_URL', async () => {
    const connectionString = 'postgresql://db.example.invalid:5432/app';
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'development',
      DATABASE_URL: connectionString,
      TEST_DATABASE_URL: 'postgresql://localhost:5432/test',
    });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(connectionString);
    expect(mocks.poolOptions[0]?.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('uses TEST_DATABASE_URL without SSL in test mode', async () => {
    const testDatabaseUrl = 'postgresql://localhost:5432/test';
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://db.example.invalid:5432/app',
      TEST_DATABASE_URL: testDatabaseUrl,
    });

    await expect(checkConnection()).resolves.toBe(true);

    expect(mocks.poolOptions[0]?.connectionString).toBe(testDatabaseUrl);
    expect(mocks.poolOptions[0]?.ssl).toBe(false);
  });

  it('logs idle client errors instead of letting them crash the process', async () => {
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://db.example.invalid:5432/app',
    });

    await checkConnection();

    const pool = mocks.poolInstances[0];
    expect(pool?.listeners.get('error')).toHaveLength(1);
    const error = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(() => pool?.emit('error', error)).not.toThrow();
    expect(mocks.warn).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ECONNRESET' }),
      'Database connection error',
    );

    // Checked-out clients get the same protection via the pool 'connect' event.
    const clientListeners = new Map<string, Array<(e: unknown) => void>>();
    const client = {
      on: (event: string, fn: (e: unknown) => void) => {
        clientListeners.set(event, [...(clientListeners.get(event) ?? []), fn]);
      },
      emit: (event: string, e: unknown) => {
        for (const fn of clientListeners.get(event) ?? []) fn(e);
      },
    };
    pool?.emit('connect', client);
    expect(() => client.emit('error', error)).not.toThrow();
    expect(mocks.warn).toHaveBeenCalledTimes(2);
  });
});

describe('checkConnection error logging', () => {
  it('logs the pg code and a redacted message, then rethrows', async () => {
    const url = new URL('postgresql://db.example.invalid:5432/app');
    const username = randomUUID();
    const password = randomUUID();
    url.username = username;
    url.password = password;
    const connectionString = url.toString();
    const error = Object.assign(
      new Error(`connection failed for ${connectionString} as ${username} with ${password}`),
      { code: 'ECONNRESET' }
    );
    mocks.loadEnv.mockReturnValue({ NODE_ENV: 'development', DATABASE_URL: connectionString });
    mocks.connect.mockRejectedValue(error);

    await expect(checkConnection()).rejects.toBe(error);

    const logged = JSON.stringify(mocks.warn.mock.calls);
    expect(logged).toContain('ECONNRESET');
    expect(logged).toContain('[redacted]');
    expect(logged).not.toContain(connectionString);
    expect(logged).not.toContain(username);
    expect(logged).not.toContain(password);
  });
});

describe('withTenant', () => {
  it('validates tenant UUIDs before acquiring a client', async () => {
    await expect(withTenant('invalid', async () => true)).rejects.toThrow();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('sets tenant context in a transaction and commits', async () => {
    const tenantId = 'c0d36456-c172-4b6a-9fd8-12b6d24a8f05';
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused.invalid:5432/unused',
      TEST_DATABASE_URL: 'postgresql://localhost:5432/test',
    });

    await expect(withTenant(tenantId, async () => 'result')).resolves.toBe('result');

    expect(mocks.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(mocks.query).toHaveBeenNthCalledWith(
      2,
      "SELECT set_config('app.tenant_id', $1, true)",
      [tenantId]
    );
    expect(mocks.query).toHaveBeenLastCalledWith('COMMIT');
    expect(mocks.release).toHaveBeenCalledOnce();
  });

  it('rolls back when the callback rejects', async () => {
    const tenantId = 'c0d36456-c172-4b6a-9fd8-12b6d24a8f05';
    const failure = new Error('callback failed');
    mocks.loadEnv.mockReturnValue({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://unused.invalid:5432/unused',
      TEST_DATABASE_URL: 'postgresql://localhost:5432/test',
    });

    await expect(withTenant(tenantId, async () => Promise.reject(failure))).rejects.toBe(failure);

    expect(mocks.query).toHaveBeenLastCalledWith('ROLLBACK');
    expect(mocks.release).toHaveBeenCalledOnce();
  });
});
