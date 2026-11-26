import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { loadEnv } from '@support-agent/core';
import { assertTestDatabase } from './guard.ts';

export async function resetAndApplyTestMigrations(): Promise<void> {
  assertTestDatabase();
  const env = loadEnv();
  if (!env.TEST_DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL is required to apply test migrations.');
  }

  const migrationsDirectory = new URL('../migrations/', import.meta.url);
  const migrations = (await readdir(migrationsDirectory))
    .filter(file => /^\d+_[a-z0-9_-]+\.sql$/i.test(file))
    .sort();
  if (migrations.length === 0) {
    throw new Error('No numbered SQL migrations were found.');
  }

  const client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'unknown';
    throw new Error(`Could not connect to the guarded test database (pg code: ${code}).`);
  }
  try {
    await client.query('DROP SCHEMA IF EXISTS app CASCADE');
    for (const migration of migrations) {
      const sql = await readFile(new URL(migration, migrationsDirectory), 'utf8');
      await client.query(sql);
    }
  } finally {
    await client.end();
  }
}
