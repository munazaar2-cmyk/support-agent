import pino from 'pino';
import type { Logger } from 'pino';
export type { Logger };

const SECRET_PATHS = [
  'authorization',
  'apiKey',
  'api_key',
  'GEMINI_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'MCP_APPROVER_KEY',
  'SUPABASE_URL',
  'SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
  'DATABASE_URL',
  'TEST_DATABASE_URL',
  'password',
  'token',
  'req.headers.authorization',
  'req.headers.apikey',
];

export function createLogger(name: string): Logger {
  return pino({
    name,
    level: (process.env.LOG_LEVEL ?? 'info') as
      'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent',
    redact: {
      paths: SECRET_PATHS,
      remove: true,
    },
  });
}
