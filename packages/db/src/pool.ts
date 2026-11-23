import { Pool, type PoolClient } from 'pg';
import { loadEnv } from '@support-agent/core';

const env = loadEnv();

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
});

export async function checkConnection(): Promise<boolean> {
  let client: PoolClient | null = null;
  try {
    client = await pool.connect();
    const result = await client.query('select 1');
    return result.rowCount === 1;
  } finally {
    if (client) {
      client.release();
    }
  }
}
