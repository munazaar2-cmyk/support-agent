import dotenv from 'dotenv';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client, escapeLiteral, type ClientConfig } from 'pg';
import { z } from 'zod';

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
  'policies',
  'policy_rules',
  'autonomy_settings',
  'documents',
  'chunks',
  'runs',
  'tool_calls',
  'customers',
  'api_keys',
  'tenant_channels',
  'jobs',
  'outbound_messages',
  'tenant_members',
] as const;

const MIGRATE_ENV_SCHEMA = z.object({
  DATABASE_URL: z.string().url(),
  APP_USER_PASSWORD: z.string().optional(),
});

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
          message: `checksum mismatch for already-applied migration: stored ${existing}, current ${migration.checksum}. applied migrations must never be edited; add a new migration instead.`,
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

export function getRepoRootEnvPath(): URL {
  // import.meta.url is file:///C:/dev/support-agent/packages/db/src/migrate.ts
  // Go up three levels: src -> db -> packages -> repo root
  return new URL('../../../.env', import.meta.url);
}

export function loadMigrateEnv(envPath?: URL): {
  DATABASE_URL: string;
  APP_USER_PASSWORD?: string;
} {
  const path = envPath ?? getRepoRootEnvPath();
  dotenv.config({ path });

  const input: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      input[key] = value;
    }
  }

  const result = MIGRATE_ENV_SCHEMA.safeParse(input);
  if (!result.success) {
    const missing = result.error.issues
      .filter(issue => issue.code === 'invalid_type' && issue.received === 'undefined')
      .map(issue => issue.path.join('.'));
    if (missing.length > 0) {
      throw new Error(`Missing required variables: ${missing.join(', ')}`);
    }
    throw new Error(`Invalid variables: ${result.error.issues.map(i => i.path.join('.')).join(', ')}`);
  }

  return result.data;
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
  console.log(`  RLS forced on all ${REQUIRED_TABLES.length} tables: ${rlsOk ? 'PASS' : 'FAIL'}`);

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

export async function setAppUserPassword(client: Client, password: string): Promise<void> {
  const validation = validateAppUserPassword(password);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  // ALTER ROLE ... PASSWORD does not accept bind parameters, so we must
  // interpolate the value. escapeLiteral() properly quotes the password as a
  // SQL literal (doubling any internal single quotes), making it safe against
  // SQL injection. The password is never logged or included in error messages.
  const quotedPassword = escapeLiteral(password);
  await client.query(`ALTER ROLE app_user WITH PASSWORD ${quotedPassword}`);
}

export async function runMigrate(args: ParsedArgs): Promise<void> {
  const env = loadMigrateEnv();

  const connectionString = args.test
    ? process.env.TEST_DATABASE_URL
    : env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(args.test ? 'TEST_DATABASE_URL is required.' : 'DATABASE_URL is required.');
  }

  // Safety: DATABASE_URL must not equal TEST_DATABASE_URL (Supabase mode only;
  // test mode intentionally uses the test database for both)
  if (
    !args.test &&
    process.env.TEST_DATABASE_URL &&
    env.DATABASE_URL === process.env.TEST_DATABASE_URL
  ) {
    throw new Error('DATABASE_URL must not equal TEST_DATABASE_URL.');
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

  // APP_USER_PASSWORD is required for --apply (Supabase mode only)
  if (!args.test) {
    if (!env.APP_USER_PASSWORD) {
      throw new Error('APP_USER_PASSWORD is required.');
    }
    const passwordValidation = validateAppUserPassword(env.APP_USER_PASSWORD);
    if (!passwordValidation.valid) {
      throw new Error(passwordValidation.error);
    }
  }

  const clientConfig: ClientConfig = {
    connectionString,
    ssl: shouldUseSsl(connectionString, args.test) ? true : false,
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
      try {
        await setAppUserPassword(client, env.APP_USER_PASSWORD!);
        console.log('app_user password set.');
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `Failed to set app_user password: ${redactSecrets(message)}`
        );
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

const entryPath = process.argv[1];
if (entryPath && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  void main();
}
