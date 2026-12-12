'use server';

import { z } from 'zod';
import { createAuthUser, withSystemClient } from '@support-agent/db';

const SignUpSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
});

export interface SignUpState {
  ok: boolean;
  error: string | null;
}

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

  // Accounts are created directly in auth.users (pre-confirmed, no email) so
  // sign-up works without an SMTP provider. A new account has no workspace
  // access until a tenant_members row is added by an admin.
  try {
    await withSystemClient(async client => {
      await client.query('BEGIN');
      try {
        await createAuthUser(client, parsed.data.email, parsed.data.password);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('already exists')) {
      return { ok: false, error: 'An account with this email already exists. Try signing in.' };
    }
    return { ok: false, error: 'Account creation failed. Please try again.' };
  }

  return { ok: true, error: null };
}
