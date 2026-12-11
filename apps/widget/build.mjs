import { build } from 'esbuild';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const outfile = resolve(root, 'dist/widget.js');

await mkdir(dirname(outfile), { recursive: true });

await build({
  entryPoints: [resolve(root, 'src/widget.ts')],
  bundle: true,
  format: 'iife',
  minify: true,
  target: 'es2020',
  outfile,
  logLevel: 'warning',
});

console.log(`widget bundle written to ${outfile}`);
