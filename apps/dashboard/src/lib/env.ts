import { z } from 'zod';

const DashboardEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  // Public origin used for CSRF Origin checks; falls back to request host.
  DASHBOARD_ORIGIN: z.string().url().optional(),
  // Public base URL of the support API (where /widget.js is served). Shown in
  // the Channels embed snippet so customers can paste it verbatim.
  PUBLIC_API_URL: z.string().url().optional(),
  // 'invite_only' is the only supported mode today: accounts come from
  // approved access requests or the users:create CLI. 'open' self-signup is
  // refused unless an SMTP sender is configured (see lib/signup-mode.ts).
  SIGNUP_MODE: z.enum(['invite_only', 'open']).default('invite_only'),
  // SMTP sender for Supabase Auth emails; required before SIGNUP_MODE=open.
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  SMTP_FROM: z.string().min(1).optional(),
});

export type DashboardEnv = z.infer<typeof DashboardEnvSchema>;

let cached: DashboardEnv | null = null;

export function dashboardEnv(): DashboardEnv {
  if (cached) return cached;
  cached = DashboardEnvSchema.parse({
    NODE_ENV: process.env.NODE_ENV,
    SUPABASE_URL: process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    DASHBOARD_ORIGIN: process.env.DASHBOARD_ORIGIN,
    PUBLIC_API_URL: process.env.PUBLIC_API_URL,
    SIGNUP_MODE: process.env.SIGNUP_MODE,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASSWORD: process.env.SMTP_PASSWORD,
    SMTP_FROM: process.env.SMTP_FROM,
  });
  return cached;
}

export function resetDashboardEnvCache(): void {
  cached = null;
}
