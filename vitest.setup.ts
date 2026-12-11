import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Vitest does not populate process.env from .env files. Load the repo-root
// .env once per worker so tests see the same environment as the CLIs.
// Existing process variables always win; values are never printed.
// jsdom environments rewrite import.meta.url to an http URL; skip loading
// .env there — browser-side tests do not need it.
const envUrl = new URL('.env', import.meta.url);
const envPath = envUrl.protocol === 'file:' ? fileURLToPath(envUrl) : null;
if (envPath !== null && existsSync(envPath)) {
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) {
      continue;
    }
    const key = match[1];
    if (key === undefined || process.env[key] !== undefined) {
      continue;
    }
    let value = (match[2] ?? '').trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
