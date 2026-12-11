import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const STATIC_DIR = join(APP_DIR, '.next', 'static');
const SCRIPT = join(APP_DIR, 'scripts', 'check-client-secrets.mjs');

describe('client bundle contains no secrets', () => {
  it('scans .next/static for forbidden strings', () => {
    if (!existsSync(STATIC_DIR)) {
      // No production build in this environment — the check still runs in CI
      // after `next build`. Skip loudly rather than silently passing.
      console.warn('SKIP: .next/static not found — run `pnpm --filter @support-agent/dashboard build` first.');
      return;
    }
    expect(() =>
      execFileSync(process.execPath, [SCRIPT], { stdio: 'pipe' }),
    ).not.toThrow();
  });
});
