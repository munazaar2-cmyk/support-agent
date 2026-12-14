// Starts the full local demo stack: API (:3333), worker, and dashboard (:3000).
// Usage: pnpm demo
/* global setTimeout */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
const pnpm = isWindows ? 'pnpm.cmd' : 'pnpm';

const procs = [];
function start(name, args, cwd = root) {
  const proc = spawn(pnpm, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: isWindows,
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const tag = `[${name}]`;
  proc.stdout.on('data', d => process.stdout.write(`${tag} ${d}`));
  proc.stderr.on('data', d => process.stderr.write(`${tag} ${d}`));
  proc.on('exit', code => {
    console.log(`${tag} exited (${code})`);
    shutdown(code ?? 0);
  });
  procs.push(proc);
  return proc;
}

function shutdown(code) {
  for (const p of procs) {
    try { p.kill('SIGTERM'); } catch { /* already dead */ }
  }
  setTimeout(() => process.exit(code), 500);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('Starting Quillion Agents demo stack...');
console.log('  Widget demo:  http://localhost:3333/widget-demo?key=<your widget key>');
console.log('  Dashboard:    http://localhost:3000');
console.log('  API health:   http://localhost:3333/health');
console.log('');

// Non-watch tsx: `tsx watch` restarts can hit EADDRINUSE and kill the API.
start('api', ['--filter', '@support-agent/api', 'exec', 'tsx', 'src/index.ts']);
start('worker', ['--filter', '@support-agent/worker', 'worker']);

const dashboardDir = resolve(root, 'apps/dashboard');
const hasBuild = existsSync(resolve(dashboardDir, '.next/BUILD_ID'));
if (hasBuild) {
  start('dashboard', ['--filter', '@support-agent/dashboard', 'start']);
} else {
  console.log('[dashboard] no production build found — run `pnpm --filter @support-agent/dashboard build` first, or use `pnpm --filter @support-agent/dashboard dev` for development.');
  start('dashboard', ['--filter', '@support-agent/dashboard', 'dev']);
}
