import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const ACTIONS_PATH = join(SRC, 'app', '(app)', 'actions.ts');

// Every exported server action must resolve a permission-checked tenant
// context before touching data. This is a source-level guard so a future
// action cannot accidentally skip authorization.
describe('server actions authorization', () => {
  const source = readFileSync(ACTIONS_PATH, 'utf8');
  const exports = [...source.matchAll(/export async function (\w+)/g)].map(m => m[1]);

  it('finds the expected actions', () => {
    expect(exports.length).toBeGreaterThan(15);
    expect(exports).toContain('approveActionAction');
    expect(exports).toContain('setAutonomyAction');
  });

  for (const name of exports ?? []) {
    it(`${name} checks permissions`, () => {
      const start = source.indexOf(`export async function ${name}`);
      const next = source.indexOf('export async function', start + 1);
      const body = source.slice(start, next === -1 ? undefined : next);
      const guarded =
        body.includes('await ctx(') ||
        body.includes('requirePermissionOrThrow') ||
        body.includes('requireSession') ||
        // Session/tenant plumbing actions authenticate but need no permission.
        name === 'switchTenantAction' ||
        name === 'signOutAction';
      expect(guarded, `${name} must call ctx()/requireSession`).toBe(true);
    });
  }
});
