// Launches the API and the background worker for Playwright e2e runs.
/* global setTimeout */
// Playwright kills this process when the run ends; we propagate the signal
// to both children (process-group kill on POSIX, taskkill /T on Windows).
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const isWin = process.platform === 'win32';
const pnpm = isWin ? 'pnpm.cmd' : 'pnpm';

const spawnOpts = { cwd: root, stdio: 'inherit', env: process.env, shell: true };
const children = [
  spawn(pnpm, ['--dir', 'apps/api', 'exec', 'tsx', 'src/index.ts'], {
    ...spawnOpts,
    detached: !isWin,
  }),
  spawn(pnpm, ['--dir', 'apps/worker', 'exec', 'tsx', 'src/index.ts'], {
    ...spawnOpts,
    detached: !isWin,
  }),
];

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (child.pid === undefined) continue;
    try {
      if (isWin) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(-child.pid, 'SIGTERM');
      }
    } catch {
      child.kill('SIGKILL');
    }
  }
  setTimeout(() => process.exit(code), 500).unref();
}

for (const child of children) {
  child.on('exit', code => {
    if (!shuttingDown) {
      console.error(`e2e-backend child exited early (code ${code})`);
      shutdown(code ?? 1);
    }
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGHUP', () => shutdown(0));
