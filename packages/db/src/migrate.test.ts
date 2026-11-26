import { describe, expect, it } from 'vitest';
import {
  parseArgs,
  parseConnectionInfo,
  isLocalHost,
  validateAppUserPassword,
  computeChecksum,
  filterAndSortMigrationFiles,
  buildPlan,
  validateHost,
  type MigrationFile,
  type ParsedArgs,
} from './migrate.ts';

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
