import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Migration checksums are computed over raw working-tree bytes, so the
// .gitattributes eol pins are load-bearing: a checkout with different line
// endings produces a different checksum and the migrate runner refuses to
// continue. Every migration file must have an explicit pin, and the bytes on
// disk must match it.
const migrationsDir = fileURLToPath(new URL('../migrations', import.meta.url));
const gitAttributesPath = fileURLToPath(new URL('../../../.gitattributes', import.meta.url));

interface EolPin {
  pattern: string;
  eol: 'lf' | 'crlf';
}

function parseGitAttributes(): EolPin[] {
  const pins: EolPin[] = [];
  for (const line of readFileSync(gitAttributesPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [pattern, ...attrs] = trimmed.split(/\s+/);
    if (!pattern?.startsWith('/packages/db/migrations/')) continue;
    const eol = attrs.find(attr => attr.startsWith('eol='))?.slice(4);
    if (eol === 'lf' || eol === 'crlf') {
      pins.push({ pattern, eol });
    }
  }
  return pins;
}

// Last matching pattern wins, mirroring git's attribute resolution.
function eolFor(filename: string, pins: readonly EolPin[]): 'lf' | 'crlf' | undefined {
  let result: 'lf' | 'crlf' | undefined;
  for (const pin of pins) {
    const prefix = '/packages/db/migrations/';
    const body = pin.pattern.slice(prefix.length);
    const regex = new RegExp(
      '^' + body.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*').replaceAll('?', '.') + '$',
    );
    if (regex.test(filename)) result = pin.eol;
  }
  return result;
}

function dominantEol(bytes: Buffer): 'lf' | 'crlf' | 'mixed' {
  const text = bytes.toString('latin1');
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const loneLf = (text.match(/(?<!\r)\n/g) ?? []).length;
  const loneCr = (text.match(/\r(?!\n)/g) ?? []).length;
  if (loneCr > 0 || (crlf > 0 && loneLf > 0)) return 'mixed';
  return crlf > 0 ? 'crlf' : 'lf';
}

describe('migration line-ending pins', () => {
  const files = readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort();
  const pins = parseGitAttributes();

  it('finds migration files and .gitattributes pins', () => {
    expect(files.length).toBeGreaterThanOrEqual(14);
    expect(pins.length).toBeGreaterThan(0);
  });

  it('pins an eol for every migration file', () => {
    for (const file of files) {
      expect(eolFor(file, pins), `${file} has no .gitattributes eol pin`).toBeDefined();
    }
  });

  it('checks out bytes matching the pinned eol', () => {
    for (const file of files) {
      const pin = eolFor(file, pins);
      const bytes = readFileSync(join(migrationsDir, file));
      expect(dominantEol(bytes), `${file} on-disk eol does not match pin ${pin}`).toBe(pin);
    }
  });

  it('keeps each migration on the eol Supabase applied it with', () => {
    // Verified against public.schema_migrations stored checksums:
    // 001-004, 007-008 and 010 were applied from CRLF checkouts; 005, 006
    // and 009, 011+ from LF.
    const crlf = files.filter(file => eolFor(file, pins) === 'crlf');
    const lf = files.filter(file => eolFor(file, pins) === 'lf');
    expect(crlf).toEqual([
      '001_app_schema_and_role.sql',
      '002_tenant_tables.sql',
      '003_rls_and_grants.sql',
      '004_integrity_triggers.sql',
      '007_autonomy_settings.sql',
      '008_documents_and_chunks.sql',
      '010_agent_run_diagnostics_and_cost.sql',
    ]);
    expect(lf).toEqual(expect.arrayContaining([
      '005_tenants_launch_only.sql',
      '006_policies.sql',
    ]));
    expect(lf.length).toBe(files.length - crlf.length);
  });
});
