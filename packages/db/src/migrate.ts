import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Client, type ClientConfig } from 'pg';
import { loadEnv } from '@support-agent/core';

const MIGRATION_FILENAME_PATTERN = /^\d+_[a-z0-9_-]+\.sql$/i;
const REQUIRED_PASSWORD_LENGTH = 16;
const PASSWORD_PATTERN = /^[A-Za-z0-9]+$/;

const REQUIRED_TABLES = [
  'tenants',
  'tickets',
  'messages',
  'actions',
  'action_events',
  'audit_log',
] as const;

export interface MigrationFile {
  filename: string;
  content: string;
  checksum: string;
}

export interface ParsedArgs {
  apply: boolean;
  test: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  return {
    apply: argv.includes('--apply'),
    test: argv.includes('--test'),
  };
}

export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export function parseConnectionInfo(connectionString: string): {
  host: string;
  database: string;
} {
  const url = new URL(connectionString);
  return {
    host: url.hostname,
    database: url.pathname.replace(/^\//, '') || 'postgres',
  };
}

export function computeChecksum(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function validateAppUserPassword(password: string): {
  valid: boolean;
  error?: string;
} {
  if (password.length < REQUIRED_PASSWORD_LENGTH) {
    return {
      valid: false,
      error: `APP_USER_PASSWORD must be at least ${REQUIRED_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (!PASSWORD_PATTERN.test(password)) {
    return {
      valid: false,
      error: 'APP_USER_PASSWORD must contain only letters and numbers.',
    };
  }
  return { valid: true };
}

export function filterAndSortMigrationFiles(filenames: string[]): string[] {
  return filenames
    .filter(f => MIGRATION_FILENAME_PATTERN.test(f))
    .sort();
}

export async function loadMigrationFiles(
  migrationsDir: URL
): Promise<MigrationFile[]> {
  const filenames = await readdir(migrationsDir);
  const sorted = filterAndSortMigrationFiles(filenames);
  const result: MigrationFile[] = [];
  for (const filename of sorted) {
    const content = await readFile(new URL(filename, migrationsDir), 'utf8');
    result.push({ filename, content, checksum: computeChecksum(content) });
  }
  return result;
}

export interface MigrationPlan {
  toApply: MigrationFile[];
  skipped: Array<{ filename: string; reason: string }>;
  errors: Array<{ filename: string; message: string }>;
}

export function buildPlan(
  migrations: MigrationFile[],
  applied: Map<string, string>
): MigrationPlan {
  const sorted = [...migrations].sort((a, b) =>
    a.filename.localeCompare(b.filename)
  );
  const toApply: MigrationFile[] = [];
  const skipped: Array<{ filename: string; reason: string }> = [];
  const errors: Array<{ filename: string; message: string }> = [];

  for (const migration of sorted) {
    const existing = applied.get(migration.filename);
    if (existing) {
      if (existing !== migration.checksum) {
        errors.push({
          filename: migration.filename,
          message: `checksum mismatch for already-applied migration: stored ${existing}, current ${migration.checksum}`,
        });
      } else {
        skipped.push({ filename: migration.filename, reason: 'already applied' });
      }
    } else {
      toApply.push(migration);
    }
  }

  return { toApply, skipped, errors };
}

export function validateHost(args: ParsedArgs, host: string): {
  valid: boolean;
  error?: string;
} {
  if (args.test) {
    if (!isLocalHost(host)) {
      return {
        valid: false,
        error: `db:migrate:test requires a local host, but targets ${host}.`,
      };
    }
  } else {
    if (isLocalHost(host)) {
      return {
        valid: false,
        error: `db:migrate targets Supabase only; host ${host} is local.`,
      };
    }
  }
  return { valid: true };
}

function shouldUseSsl(connectionString: string, isTestDatabase: boolean): boolean {
  if (isTestDatabase) {
    return false;
  }
  return !isLocalHost(new URL(connectionString).hostname);
}

function redactSecrets(message: string): string {
  let redacted = message.replace(/postgres(?:ql)?:\/\/[^@]+@/gi, 'postgresql://[redacted]@');
  redacted = redacted.replace(/password[=\s]+['"]?[^'";\s]+/gi, "password=[redacted]");
  return redacted;
}

async function ensureSchemaMigrationsTable(client: Client): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now(),
      checksum text NOT NULL
    );
  `);
}

async function getAppliedMigrations(client: Client): Promise<Map<string, string>> {
  const result = await client.query<{ filename: string; checksum: string }>(
    'SELECT filename, checksum FROM public.schema_migrations'
  );
  const map = new Map<string, string>();
  for (const row of result.rows) {
    map.set(row.filename, row.checksum);
  }
  return map;
}

async function applyMigration(client: Client, migration: MigrationFile): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(migration.content);
    await client.query(
      'INSERT INTO public.schema_migrations (filename, checksum) VALUES ($1, $2)',
      [migration.filename, migration.checksum]
    );
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors; the original error is more important.
    }
    throw error;
  }
}

async function runCheckQueries(client: Client): Promise<void> {
  console.log('\nPost-application check queries:');

  // Check 1: RLS enabled and forced on all 7 tables
  const rlsResult = await client.query<{
    table_name: string;
    rls_enabled: boolean;
    rls_forced: boolean;
  }>(
    `SELECT relname AS table_name,
            relrowsecurity AS rls_enabled,
            relforcerowsecurity AS rls_forced
     FROM pg_class
     JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
     WHERE nspname = 'app' AND relkind = 'r'
     ORDER BY relname`
  );
  const rlsOk = REQUIRED_TABLES.every(table => {
    const row = rlsResult.rows.find(r => r.table_name === table);
    return row?.rls_enabled === true && row?.rls_forced === true;
  });
  console.log(`  RLS forced on all 7 tables: ${rlsOk ? 'PASS' : 'FAIL'}`);

  // Check 2: app_user not superuser and no BYPASSRLS
  const roleResult = await client.query<{
    rolsuper: boolean;
    rolbypassrls: boolean;
  }>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'app_user'"
  );
  const roleOk =
    roleResult.rows.length > 0 &&
    roleResult.rows[0]?.rolsuper === false &&
    roleResult.rows[0]?.rolbypassrls === false;
  console.log(`  app_user not superuser and no BYPASSRLS: ${roleOk ? 'PASS' : 'FAIL'}`);

  // Check 3: app schema not open to anon or authenticated
  const anonResult = await client.query<{
    rolname: string;
    can_use_schema: boolean;
    can_select_tickets: boolean;
  }>(
    `SELECT roles.rolname,
            has_schema_privilege(roles.rolname, 'app', 'USAGE') AS can_use_schema,
            has_table_privilege(roles.rolname, 'app.tickets', 'SELECT') AS can_select_tickets
     FROM pg_roles AS roles
     WHERE roles.rolname IN ('anon', 'authenticated')`
  );
  const anonOk = anonResult.rows.every(
    r => r.can_use_schema === false && r.can_select_tickets === false
  );
  console.log(`  app schema not open to anon/authenticated: ${anonOk ? 'PASS' : 'FAIL'}`);
}

async function setAppUserPassword(client: Client, password: string): Promise<void> {
  const validation = validateAppUserPassword(password);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  // format() with %L safely quotes the SQL literal. Never log the resulting SQL.
  const { rows } = await client.query<{ format: string }>(
    "SELECT format('ALTER ROLE app_user WITH PASSWORD %L', $1) AS format",
    [password]
  );
  const formattedSql = rows[0]?.format;
  if (!formattedSql) {
    throw new Error('Failed to generate ALTER ROLE statement.');
  }
  await client.query(formattedSql);
}

export async function runMigrate(args: ParsedArgs): Promise<void> {
  const env = loadEnv();

  // Safety: DATABASE_URL must not equal TEST_DATABASE_URL
  if (env.TEST_DATABASE_URL && env.DATABASE_URL === env.TEST_DATABASE_URL) {
    throw new Error('DATABASE_URL must not equal TEST_DATABASE_URL.');
  }

  const connectionString = args.test ? env.TEST_DATABASE_URL : env.DATABASE_URL;
  const modeLabel = args.test ? 'TEST_DATABASE_URL' : 'DATABASE_URL';

  if (!connectionString) {
    throw new Error(`${modeLabel} is required.`);
  }

  const info = parseConnectionInfo(connectionString);

  // Safety: host checks
  const hostValidation = validateHost(args, info.host);
  if (!hostValidation.valid) {
    throw new Error(hostValidation.error);
  }

  // Print target host and database name only (never user or password)
  console.log(`Target host: ${info.host}`);
  console.log(`Target database: ${info.database}`);
  console.log(`Mode: ${args.apply ? 'apply' : 'dry-run'}`);

  const migrationsDir = new URL('../migrations/', import.meta.url);
  const migrations = await loadMigrationFiles(migrationsDir);

  if (!args.apply) {
    console.log('\nDry run: no changes will be made.');
    if (migrations.length === 0) {
      console.log('No migrations found.');
      return;
    }
    console.log('Migrations that would be applied:');
    for (const migration of migrations) {
      console.log(`  ${migration.filename}`);
    }
    return;
  }

  const clientConfig: ClientConfig = {
    connectionString,
    ssl: shouldUseSsl(connectionString, args.test)
      ? { rejectUnauthorized: false }
      : false,
  };
  const client = new Client(clientConfig);

  try {
    await client.connect();

    // Test database: start with a clean slate every time
    if (args.test) {
      await client.query('DROP SCHEMA IF EXISTS app CASCADE');
      await client.query('DROP TABLE IF EXISTS public.schema_migrations');
      console.log('Test database cleared.');
    }

    await ensureSchemaMigrationsTable(client);
    const applied = await getAppliedMigrations(client);

    const plan = buildPlan(migrations, applied);

    for (const skipped of plan.skipped) {
      console.log(`Skipping ${skipped.filename} (already applied).`);
    }

    for (const error of plan.errors) {
      throw new Error(
        `ERROR: ${error.filename}: ${error.message}. Stopping.`
      );
    }

    for (const migration of plan.toApply) {
      console.log(`Applying ${migration.filename}...`);
      try {
        await applyMigration(client, migration);
        console.log(`Applied ${migration.filename}.`);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Migration ${migration.filename} failed: ${redactSecrets(message)}`
        );
      }
    }

    // Set app_user password (Supabase mode only)
    if (!args.test) {
      const password = process.env.APP_USER_PASSWORD;
      if (password) {
        try {
          await setAppUserPassword(client, password);
          console.log('app_user password set.');
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(
            `Failed to set app_user password: ${redactSecrets(message)}`
          );
        }
      } else {
        console.log('APP_USER_PASSWORD not set; skipping password update.');
      }
    }

    // Run check queries
    await runCheckQueries(client);
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  try {
    const args = parseArgs(process.argv.slice(2));
    await runMigrate(args);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Fatal: ${redactSecrets(message)}`);
    process.exit(1);
  }
}

void main();
