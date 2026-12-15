import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z
    .string()
    .transform(value => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : NaN;
    })
    .pipe(z.number().int().positive()),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url(),
  TEST_DATABASE_URL: z.string().optional(),
  GEMINI_API_KEY: z.preprocess(
    value => value === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  GEMINI_MODEL: z.string().optional(),
  GEMINI_EMBEDDING_MODEL: z.preprocess(
    value => value === '' ? undefined : value,
    z.string().min(1).optional(),
  ),
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  MCP_APPROVER_KEY: z.string().min(1).optional(),
  WIDGET_SESSION_SECRET: z.string().min(1).optional(),
  APP_ENCRYPTION_KEY: z.string().min(1).optional(),
  POSTMARK_SERVER_TOKEN: z.string().min(1).optional(),
  EXECUTOR_MODE: z.enum(['fake', 'unavailable']).optional(),
});

export type Env = z.infer<typeof envSchema>;

const REQUIRED_KEYS = ['NODE_ENV', 'PORT', 'DATABASE_URL'];

const SECRET_KEY_NAMES = new Set([
  'authorization',
  'apikey',
  'api_key',
  'gemini_api_key',
  'stripe_secret_key',
  'stripe_webhook_secret',
  'mcp_approver_key',
  'supabase_url',
  'supabase_anon_key',
  'supabase_service_role_key',
  'database_url',
  'test_database_url',
  'password',
  'token',
  'widget_session_secret',
  'app_encryption_key',
  'postmark_server_token',
]);

function isSecretKey(key: string): boolean {
  return SECRET_KEY_NAMES.has(key.toLowerCase());
}

function envInput(): Record<string, string> {
  const input: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      input[key] = value;
    }
  }
  return input;
}

export function loadEnv(): Env {
  const result = envSchema.safeParse(envInput());
  if (!result.success) {
    const problems = result.error.issues
      .map(issue => {
        const path = issue.path.join('.');
        // A required variable that is absent produces invalid_type / undefined.
        // A present-but-wrong value produces invalid_string / custom validation.
        const isMissing = issue.code === 'invalid_type' && issue.received === 'undefined';
        if (REQUIRED_KEYS.includes(path) && isMissing) {
          return `missing required variable: ${path}`;
        }
        return `invalid variable: ${path}`;
      })
      .join(', ');
    throw new Error(
      `Failed to load environment: ${problems}. Check your .env file. Secret values are never printed.`
    );
  }
  return result.data;
}

export { isSecretKey };
