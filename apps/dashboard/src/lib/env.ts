import { z } from 'zod';

const DashboardEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  // Public origin used for CSRF Origin checks; falls back to request host.
  DASHBOARD_ORIGIN: z.string().url().optional(),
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
  });
  return cached;
}

export function resetDashboardEnvCache(): void {
  cached = null;
}
