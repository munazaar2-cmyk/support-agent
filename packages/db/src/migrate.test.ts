import { describe, expect, it, afterEach, vi } from 'vitest';
import {
  parseArgs,
  parseConnectionInfo,
  isLocalHost,
  validateAppUserPassword,
  computeChecksum,
  filterAndSortMigrationFiles,
  buildPlan,
  validateHost,
  loadMigrateEnv,
  getRepoRootEnvPath,
  type MigrationFile,
  type ParsedArgs,
} from './migrate.ts';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from 'pg';

function migration(filename: string, checksum: string): MigrationFile {
  return { filename, content: `content of ${filename}`, checksum };
}

describe('parseArgs', () => {
  it('defaults to dry run (apply: false)', () => {
    expect(parseArgs([])).toEqual({ apply: false, test: false });
    expect(parseArgs(['--test'])).toEqual({ apply: false, test: true });
  });

  it('sets apply: true when --apply is passed', () => {
    expect(parseArgs(['--apply'])).toEqual({ apply: true, test: false });
    expect(parseArgs(['--apply', '--test'])).toEqual({ apply: true, test: true });
    expect(parseArgs(['--test', '--apply'])).toEqual({ apply: true, test: true });
  });
});

describe('parseConnectionInfo', () => {
  it('extracts host and database without credentials', () => {
    const info = parseConnectionInfo('postgresql://user:secret@db.example.com:5432/mydb');
    expect(info.host).toBe('db.example.com');
    expect(info.database).toBe('mydb');
  });

  it('does not include user or password fields', () => {
    const info = parseConnectionInfo('postgresql://user:secret@db.example.com:5432/mydb');
    expect(info).not.toHaveProperty('user');
    expect(info).not.toHaveProperty('password');
  });

  it('handles default database name', () => {
    const info = parseConnectionInfo('postgresql://user:pass@localhost:5432/');
    expect(info.database).toBe('postgres');
  });
});

describe('isLocalHost', () => {
  it('returns true for localhost variants', () => {
    expect(isLocalHost('localhost')).toBe(true);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('::1')).toBe(true);
    expect(isLocalHost('[::1]')).toBe(true);
  });

  it('returns false for remote hosts', () => {
    expect(isLocalHost('db.example.com')).toBe(false);
    expect(isLocalHost('supabase.co')).toBe(false);
    expect(isLocalHost('10.0.0.5')).toBe(false);
  });
});

describe('validateAppUserPassword', () => {
  it('rejects passwords shorter than 16 characters', () => {
    const result = validateAppUserPassword('short123');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('16');
  });

  it('rejects passwords with special characters', () => {
    const result = validateAppUserPassword('Abcdefghijklmno!');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('letters and numbers');
  });

  it('rejects passwords with spaces', () => {
    const result = validateAppUserPassword('Abcdefghijklmno ');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('letters and numbers');
  });

  it('accepts valid alphanumeric passwords of 16+ chars', () => {
    const result = validateAppUserPassword('Abcdefghijklmnop');
    expect(result.valid).toBe(true);
  });

  it('accepts exactly 16 chars', () => {
    const result = validateAppUserPassword('A'.repeat(16));
    expect(result.valid).toBe(true);
  });

  it('accepts mixed case and digits', () => {
    const result = validateAppUserPassword('aB3Cd5Ef7Gh9IjKl');
    expect(result.valid).toBe(true);
  });
});

describe('computeChecksum', () => {
  it('returns the same checksum for identical content', () => {
    const c1 = computeChecksum('hello world');
    const c2 = computeChecksum('hello world');
    expect(c1).toBe(c2);
  });

  it('returns different checksums for different content', () => {
    expect(computeChecksum('a')).not.toBe(computeChecksum('b'));
  });

  it('returns a 64-character lowercase hex string', () => {
    const checksum = computeChecksum('test');
    expect(checksum).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('filterAndSortMigrationFiles', () => {
  it('filters out non-migration files and sorts by name', () => {
    const files = [
      '003_zzz.sql',
      'README.md',
      '001_aaa.sql',
      '002_bbb.sql',
      'not-a-migration.txt',
      '004_ddd.sql.bak',
    ];
    expect(filterAndSortMigrationFiles(files)).toEqual([
      '001_aaa.sql',
      '002_bbb.sql',
      '003_zzz.sql',
    ]);
  });

  it('returns empty array for no matching files', () => {
    expect(filterAndSortMigrationFiles(['foo.txt', 'bar.md'])).toEqual([]);
  });
});

describe('buildPlan', () => {
  it('returns all migrations as toApply when none are applied', () => {
    const migrations = [migration('001_aaa.sql', 'abc123')];
    const plan = buildPlan(migrations, new Map());
    expect(plan.toApply).toHaveLength(1);
    expect(plan.skipped).toHaveLength(0);
    expect(plan.errors).toHaveLength(0);
  });

  it('skips migrations already applied with matching checksum', () => {
    const migrations = [migration('001_aaa.sql', 'abc123')];
    const applied = new Map([['001_aaa.sql', 'abc123']]);
    const plan = buildPlan(migrations, applied);
    expect(plan.toApply).toHaveLength(0);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]!.filename).toBe('001_aaa.sql');
    expect(plan.errors).toHaveLength(0);
  });

  it('errors when an applied migration checksum changed', () => {
    const migrations = [migration('001_aaa.sql', 'abc123')];
    const applied = new Map([['001_aaa.sql', 'def456']]);
    const plan = buildPlan(migrations, applied);
    expect(plan.toApply).toHaveLength(0);
    expect(plan.skipped).toHaveLength(0);
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0]!.filename).toBe('001_aaa.sql');
    expect(plan.errors[0]!.message).toContain('checksum');
    expect(plan.errors[0]!.message).toContain(
      'applied migrations must never be edited; add a new migration instead',
    );
  });

  it('processes migrations in sorted order regardless of input order', () => {
    const migrations = [
      migration('003_c.sql', 'c'),
      migration('001_a.sql', 'a'),
      migration('002_b.sql', 'b'),
    ];
    const plan = buildPlan(migrations, new Map());
    expect(plan.toApply.map(m => m.filename)).toEqual([
      '001_a.sql',
      '002_b.sql',
      '003_c.sql',
    ]);
  });

  it('mixes skipped and toApply correctly', () => {
    const migrations = [
      migration('001_aaa.sql', 'abc123'),
      migration('002_bbb.sql', 'def456'),
    ];
    const applied = new Map([['001_aaa.sql', 'abc123']]);
    const plan = buildPlan(migrations, applied);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.toApply).toHaveLength(1);
    expect(plan.toApply[0]!.filename).toBe('002_bbb.sql');
  });
});

describe('validateHost', () => {
  const supabaseArgs: ParsedArgs = { apply: false, test: false };
  const testArgs: ParsedArgs = { apply: false, test: true };

  it('rejects local host for Supabase mode', () => {
    const result = validateHost(supabaseArgs, 'localhost');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('Supabase only');
  });

  it('rejects local host for Supabase mode (127.0.0.1)', () => {
    const result = validateHost(supabaseArgs, '127.0.0.1');
    expect(result.valid).toBe(false);
  });

  it('accepts remote host for Supabase mode', () => {
    const result = validateHost(supabaseArgs, 'db.supabase.co');
    expect(result.valid).toBe(true);
  });

  it('rejects remote host for test mode', () => {
    const result = validateHost(testArgs, 'db.supabase.co');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('local host');
  });

  it('accepts local host for test mode', () => {
    const result = validateHost(testArgs, 'localhost');
    expect(result.valid).toBe(true);
  });
});

describe('loadMigrateEnv', () => {
  const originalCwd = process.cwd();
  const originalDbUrl = process.env.DATABASE_URL;
  const originalAppUserPassword = process.env.APP_USER_PASSWORD;

  afterEach(() => {
    process.chdir(originalCwd);
    if (originalDbUrl !== undefined) {
      process.env.DATABASE_URL = originalDbUrl;
    } else {
      delete process.env.DATABASE_URL;
    }
    if (originalAppUserPassword !== undefined) {
      process.env.APP_USER_PASSWORD = originalAppUserPassword;
    } else {
      delete process.env.APP_USER_PASSWORD;
    }
  });

  it('loads an explicitly supplied env file regardless of current working directory', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'support-agent-env-'));
    const envPath = pathToFileURL(join(tempDir, '.env'));
    const testDatabaseUrl = 'postgresql://dev:dev@localhost:5432/test';
    await writeFile(envPath, `DATABASE_URL=${testDatabaseUrl}\n`);
    delete process.env.DATABASE_URL;
    process.chdir(tmpdir());
    try {
      const env = loadMigrateEnv(envPath);
      expect(env.DATABASE_URL).toBe(testDatabaseUrl);
    } finally {
      if (originalDbUrl !== undefined) {
        process.env.DATABASE_URL = originalDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('throws names-only error when DATABASE_URL is missing', async () => {
    const tempDir = tmpdir();
    const envPath = pathToFileURL(join(tempDir, '.env'));
    await writeFile(envPath, '');

    delete process.env.DATABASE_URL;

    try {
      expect(() => loadMigrateEnv(envPath)).toThrow(/DATABASE_URL/);
    } finally {
      if (originalDbUrl !== undefined) {
        process.env.DATABASE_URL = originalDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
    }
  });

  it('does not print secret values in error messages', async () => {
    const tempDir = tmpdir();
    const envPath = pathToFileURL(join(tempDir, '.env'));
    await writeFile(envPath, '');

    delete process.env.DATABASE_URL;

    try {
      try {
        loadMigrateEnv(envPath);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).toContain('DATABASE_URL');
        expect(message).not.toContain('postgresql');
        expect(message).not.toContain('://');
        expect(message).not.toContain('@');
        return;
      }
      throw new Error('Expected loadMigrateEnv to throw');
    } finally {
      if (originalDbUrl !== undefined) {
        process.env.DATABASE_URL = originalDbUrl;
      } else {
        delete process.env.DATABASE_URL;
      }
    }
  });

  it('computes repo root env path from file location', () => {
    const envPath = getRepoRootEnvPath();
    expect(envPath.pathname.endsWith('.env')).toBe(true);
    expect(envPath.pathname).toContain('support-agent');
  });
});

describe('validateAppUserPassword edge cases', () => {
  it('rejects a password containing a single quote', () => {
    const result = validateAppUserPassword("Abcdefghijklmno'");
    expect(result.valid).toBe(false);
    expect(result.error).toContain('letters and numbers');
  });

  it('rejects a password containing a double quote', () => {
    const result = validateAppUserPassword('Abcdefghijklmno"');
    expect(result.valid).toBe(false);
    expect(result.error).toContain('letters and numbers');
  });

  it('error message does not contain the password value', () => {
    const result = validateAppUserPassword('secretPassword123456');
    expect(result.valid).toBe(true);
    const badResult = validateAppUserPassword('short');
    expect(badResult.valid).toBe(false);
    expect(badResult.error).not.toContain('short');
  });
});

describe('migrate runner against Docker test DB', () => {
  const originalDbUrl = process.env.DATABASE_URL;
  const originalTestDbUrl = process.env.TEST_DATABASE_URL;
  const originalAppUserPassword = process.env.APP_USER_PASSWORD;

  afterEach(async () => {
    process.env.DATABASE_URL = originalDbUrl ?? '';
    process.env.TEST_DATABASE_URL = originalTestDbUrl ?? '';
    if (originalAppUserPassword !== undefined) {
      process.env.APP_USER_PASSWORD = originalAppUserPassword;
    } else {
      delete process.env.APP_USER_PASSWORD;
    }
  });

  it('sets app_user password and app_user can log in with it', async () => {
    const testDbUrl = process.env.TEST_DATABASE_URL;
    if (!testDbUrl) {
      throw new Error('TEST_DATABASE_URL must be set for this test');
    }

    // Connect as superuser to set up app_user role
    const adminClient = new Client({ connectionString: testDbUrl, ssl: false });
    try {
      await adminClient.connect();
      await adminClient.query(
        "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN CREATE ROLE app_user LOGIN; END IF; END $$;"
      );
    } finally {
      await adminClient.end();
    }

    process.env.DATABASE_URL = testDbUrl;
    process.env.APP_USER_PASSWORD = 'Abcdefghijklmnopqrst12';

    const { setAppUserPassword } = await import('./migrate.ts');
    const client = new Client({ connectionString: testDbUrl, ssl: false });
    try {
      await client.connect();
      await setAppUserPassword(client, 'Abcdefghijklmnopqrst12');
    } finally {
      await client.end();
    }

    // Verify app_user can connect with the password
    const info = parseConnectionInfo(testDbUrl);
    const appUserUrl = `postgresql://app_user:Abcdefghijklmnopqrst12@${info.host}:5432/support_agent_test`;
    const appUserClient = new Client({ connectionString: appUserUrl, ssl: false });
    try {
      await appUserClient.connect();
      const result = await appUserClient.query('SELECT current_user');
      expect(result.rows[0]?.current_user).toBe('app_user');
    } finally {
      await appUserClient.end();
    }
  });

  it('does not print the password in any output', async () => {
    const testDbUrl = process.env.TEST_DATABASE_URL;
    if (!testDbUrl) {
      throw new Error('TEST_DATABASE_URL must be set for this test');
    }

    // Connect as superuser to set up app_user role
    const adminClient = new Client({ connectionString: testDbUrl, ssl: false });
    try {
      await adminClient.connect();
      await adminClient.query(
        "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user_password_test') THEN CREATE ROLE app_user_password_test LOGIN; END IF; END $$;"
      );
    } finally {
      await adminClient.end();
    }

    process.env.DATABASE_URL = testDbUrl;
    process.env.APP_USER_PASSWORD = 'Abcdefghijklmnopqrst12';

    const { setAppUserPassword } = await import('./migrate.ts');
    const client = new Client({ connectionString: testDbUrl, ssl: false });

    const logSpy = vi.spyOn(console, 'log');
    const errorSpy = vi.spyOn(console, 'error');

    try {
      await client.connect();
      await setAppUserPassword(client, 'Abcdefghijklmnopqrst12');
    } finally {
      await client.end();
    }

    const allOutput = [...logSpy.mock.calls, ...errorSpy.mock.calls]
      .map(call => call.join(' '))
      .join(' ');
    expect(allOutput).not.toContain('Abcdefghijklmnopqrst12');

    logSpy.mockRestore();
    errorSpy.mockRestore();
  });
});

