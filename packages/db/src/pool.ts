import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { createLogger, loadEnv, TenantIdSchema } from '@support-agent/core';

const logger = createLogger('db');

interface PoolState {
  instance: Pool;
  connectionString: string;
}

let _pool: PoolState | null = null;

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function shouldUseSsl(connectionString: string, isTestDatabase: boolean): boolean {
  if (isTestDatabase) {
    return false;
  }
  return !isLocalHost(new URL(connectionString).hostname);
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function redactConnectionDetails(message: string, connectionString: string | undefined): string {
  if (!connectionString) {
    return '[database error details redacted]';
  }
  let redacted = message.split(connectionString).join('[redacted]');
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return '[database error details redacted]';
  }

  const credentials = [url.username, decoded(url.username), url.password, decoded(url.password)];
  for (const credential of credentials) {
    if (credential) {
      redacted = redacted.split(credential).join('[redacted]');
    }
  }
  return redacted.replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]');
}

function pgErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string') {
      return code;
    }
  }
  return 'unknown';
}

function getPool(): PoolState {
  if (!_pool) {
    const env = loadEnv();
    const isTestDatabase = env.NODE_ENV === 'test';
    const connectionString = isTestDatabase
      ? (env.TEST_DATABASE_URL ?? env.DATABASE_URL)
      : env.DATABASE_URL;
    const ssl = shouldUseSsl(connectionString, isTestDatabase)
      ? // TODO: Pin Supabase's CA certificate when available.
        { rejectUnauthorized: false }
      : false;
    const pool = new Pool({ connectionString, ssl, keepAlive: true });
    const logIdleError = (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unknown database error';
      logger.warn(
        { code: pgErrorCode(error), message: redactConnectionDetails(message, connectionString) },
        'Database connection error'
      );
    };
    // Idle clients can be reset by the server (e.g. Supabase pooler); pg emits
    // 'error' on the pool for those. Without a listener it crashes the process.
    pool.on('error', logIdleError);
    // Checked-out clients can also emit 'error' on socket failure (ECONNABORTED,
    // DNS blips). In-flight queries still reject normally; the listener only
    // prevents the unhandled 'error' event from killing the process.
    pool.on('connect', client => {
      client.on('error', logIdleError);
    });
    _pool = { instance: pool, connectionString };
  }
  return _pool;
}

export async function checkConnection(): Promise<boolean> {
  let client: PoolClient | null = null;
  let connectionString =
    process.env.NODE_ENV === 'test'
      ? (process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL)
      : process.env.DATABASE_URL;
  try {
    const pool = getPool();
    connectionString = pool.connectionString;
    const { instance } = pool;
    client = await instance.connect();
    const result = await client.query('select 1');
    return result.rowCount === 1;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown database error';
    logger.warn(
      { code: pgErrorCode(error), message: redactConnectionDetails(message, connectionString) },
      'Database connection failed'
    );
    throw error;
  } finally {
    if (client) {
      client.release();
    }
  }
}

export async function withSystemClient<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const { instance } = getPool();
  const client = await instance.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function resolveTicketTenant(ticketId: string): Promise<string | null> {
  const validatedTicketId = z.string().uuid().parse(ticketId);
  const { instance } = getPool();
  const client = await instance.connect();
  try {
    const result = await client.query<{ tenant_id: string | null }>(
      'SELECT app.resolve_ticket_tenant($1) AS tenant_id',
      [validatedTicketId],
    );
    const tenantId = result.rows[0]?.tenant_id;
    return tenantId === null || tenantId === undefined
      ? null
      : TenantIdSchema.parse(tenantId);
  } finally {
    client.release();
  }
}

export async function withTenant<T>(
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const validatedTenantId = TenantIdSchema.parse(tenantId);
  const { instance } = getPool();
  const client = await instance.connect();
  let transactionStarted = false;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [validatedTenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error: unknown) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError: unknown) {
        throw new AggregateError(
          [error, rollbackError],
          'Tenant-scoped transaction and rollback both failed'
        );
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function resetPool(): Promise<void> {
  if (_pool) {
    const pool = _pool.instance;
    _pool = null;
    await pool.end();
  }
}
