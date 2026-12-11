import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'apps/widget/src/**/*.test.ts',
      'evals/src/**/*.test.ts',
    ],
    setupFiles: ['./vitest.setup.ts'],
    // Docker-DB integration files drop and recreate the app schema; run files
    // sequentially so parallel workers cannot deadlock each other.
    fileParallelism: false,
  },
});
