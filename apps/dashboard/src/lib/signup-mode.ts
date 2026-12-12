import { dashboardEnv } from './env.ts';

/**
 * Self-signup is invite-only. The 'open' mode is a documented future option
 * and is refused at runtime unless an SMTP sender is configured, because
 * Supabase Auth cannot verify emails without one.
 */
export function signupMode(): 'invite_only' | 'open' {
  const env = dashboardEnv();
  if (env.SIGNUP_MODE === 'open') {
    const smtpConfigured = Boolean(
      env.SMTP_HOST && env.SMTP_PORT && env.SMTP_USER && env.SMTP_PASSWORD && env.SMTP_FROM,
    );
    if (!smtpConfigured) {
      throw new Error(
        'SIGNUP_MODE=open requires SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD and SMTP_FROM.',
      );
    }
    return 'open';
  }
  return 'invite_only';
}
