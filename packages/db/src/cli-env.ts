import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '@support-agent/core';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });

export function loadDbCliEnv() {
  return loadEnv();
}
