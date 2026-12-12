'use server';

import { z } from 'zod';
import { signupMode } from '../../lib/signup-mode.ts';

const SignUpSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
});

export interface SignUpState {
  ok: boolean;
  error: string | null;
}

/**
 * Self-signup endpoint. Access is invite-only: accounts are created from
 * approved access requests (/invite/<token>) or the users:create CLI.
 * SIGNUP_MODE=open is a documented future option and is refused at runtime
 * unless an SMTP sender is configured — see lib/signup-mode.ts.
 */
export async function signUpWithPassword(
  _prev: SignUpState,
  formData: FormData,
): Promise<SignUpState> {
  const parsed = SignUpSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });
  if (!parsed.success) {
    return { ok: false, error: 'Enter a valid email and a password of at least 8 characters.' };
  }
  let mode: 'invite_only' | 'open';
  try {
    mode = signupMode();
  } catch {
    return { ok: false, error: 'Self-signup is not available yet.' };
  }
  if (mode !== 'open') {
    return {
      ok: false,
      error: 'Sign-up is invite-only. Use your invite link or request access.',
    };
  }
  // Open self-signup is not implemented yet; reaching here means SMTP is
  // configured but the flow still needs Supabase Auth signUp wiring.
  return { ok: false, error: 'Self-signup is not available yet.' };
}
