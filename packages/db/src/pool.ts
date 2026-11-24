import { Pool, type PoolClient } from 'pg';
import { loadEnv } from '@support-agent/core';

let _pool: Pool | null = null;

function getPool(): Pool {
  if (!_pool) {
    const env = loadEnv();
    const connectionString =
      env.NODE_ENV === 'test' ? (env.TEST_DATABASE_URL ?? env.DATABASE_URL) : env.DATABASE_URL;
    _pool = new Pool({ connectionString });
  }
  return _pool;
}

export async function checkConnection(): Promise<boolean> {
  let client: PoolClient | null = null;
  try {
    client = await getPool().connect();
    const result = await client.query('select 1');
    return result.rowCount === 1;
  } finally {
    if (client) {
      client.release();
    }
  }
}

export function resetPool(): void {
  if (_pool) {
    void _pool.end();
    _pool = null;
  }
}
