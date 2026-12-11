#!/usr/bin/env node
// Greps the built client bundle for strings that must never reach the browser:
// server-side secrets, DB URLs, service-role keys and live API key material.
// Run after `pnpm --filter @support-agent/dashboard build`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const NEXT_DIR = fileURLToPath(new URL('../.next/', import.meta.url));
const STATIC_DIR = join(NEXT_DIR, 'static');

const FORBIDDEN = [
  { pattern: /GEMINI/, label: 'GEMINI' },
  { pattern: /DATABASE_URL/, label: 'DATABASE_URL' },
  { pattern: /service_role/i, label: 'service_role' },
  { pattern: /sa_live_[a-z2-7]{8}_[A-Za-z0-9_-]{20,}/, label: 'sa_live_ API key' },
];

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path);
    else yield path;
  }
}

let checked = 0;
const hits = [];
try {
  for (const file of walk(STATIC_DIR)) {
    if (!/\.(js|css|html|json|map)$/.test(file)) continue;
    checked += 1;
    const content = readFileSync(file, 'utf8');
    for (const { pattern, label } of FORBIDDEN) {
      if (pattern.test(content)) hits.push(`${file}: ${label}`);
    }
  }
} catch {
  console.error(`No build output at ${STATIC_DIR} — run next build first.`);
  process.exit(2);
}

if (hits.length > 0) {
  console.error('Forbidden strings found in client bundle:');
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log(`Checked ${checked} client files — no secrets found.`);
