import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

// Supabase pooler TLS: webServer children inherit this process env. Prefer an
// explicit NODE_EXTRA_CA_CERTS / E2E_SUPABASE_CA, else the known local copy.
if (!process.env.NODE_EXTRA_CA_CERTS) {
  const candidates = [
    process.env.E2E_SUPABASE_CA,
    'C:\\Users\\munaz\\Downloads\\prod-ca-2021.crt',
    '/mnt/c/Users/munaz/Downloads/prod-ca-2021.crt',
  ].filter((p): p is string => Boolean(p));
  const found = candidates.find(p => existsSync(p));
  if (found) process.env.NODE_EXTRA_CA_CERTS = found;
}

const DASHBOARD_URL = 'http://localhost:3000';
const API_URL = 'http://localhost:3333';

// Some machines block the Playwright-bundled browser binaries (Device Guard /
// WDAC). Prefer an explicitly installed channel when one is present.
function browserChannel(): 'chrome' | 'msedge' | undefined {
  if (process.env.PLAYWRIGHT_CHANNEL === 'chrome' || process.env.PLAYWRIGHT_CHANNEL === 'msedge') {
    return process.env.PLAYWRIGHT_CHANNEL;
  }
  const candidates: [string, 'chrome' | 'msedge'][] = [
    ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'chrome'],
    ['C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'chrome'],
    ['/mnt/c/Program Files/Google/Chrome/Application/chrome.exe', 'chrome'],
    ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'],
    ['C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'msedge'],
    ['/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'msedge'],
    ['/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe', 'msedge'],
  ];
  for (const [path, channel] of candidates) {
    if (existsSync(path)) return channel;
  }
  return undefined;
}

export default defineConfig({
  testDir: './tests',
  timeout: 5 * 60 * 1000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: DASHBOARD_URL,
    channel: browserChannel(),
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      // API + background worker in one process group; /health proves the API
      // is up and the worker shares the same env.
      command: 'node ../scripts/e2e-backend.mjs',
      url: `${API_URL}/health`,
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: 'pnpm -C ../apps/dashboard dev',
      url: `${DASHBOARD_URL}/login`,
      reuseExistingServer: true,
      timeout: 180_000,
    },
  ],
});
