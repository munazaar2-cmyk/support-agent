'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { RateLimiter } from '@support-agent/core';
import {
  acceptInviteWithPassword,
  getInviteByTokenHash,
  hashInviteToken,
} from '@support-agent/db';
import { createClient } from '../../../lib/supabase/server.ts';

const PasswordSchema = z.string().min(8).max(200);

const inviteLimiter = new RateLimiter({
  limitPerWindow: 10,
  writeLimitPerWindow: 10,
  windowMs: 60 * 60 * 1000,
});

export interface InviteAcceptState {
  ok: boolean;
  error: string | null;
}

/**
 * Invite acceptance. The invite token is single-use and expiring; only its
 * hash is stored. The password is set through Supabase Auth's normal signUp
 * API (the invited email is taken from the invite server-side, so it cannot
 * be spoofed). On success the SECURITY DEFINER function creates the tenant,
 * owner membership, default policy and channels row — and only for this
 * user and this invite.
 */
export async function acceptInviteAction(
  _prev: InviteAcceptState,
  formData: FormData,
): Promise<InviteAcceptState> {
  const token = z.string().min(10).max(200).safeParse(formData.get('token'));
  const password = PasswordSchema.safeParse(formData.get('password'));
  if (!token.success || !password.success) {
    return { ok: false, error: 'Password must be at least 8 characters.' };
  }

  const tokenHash = hashInviteToken(token.data);
  const invite = await getInviteByTokenHash(tokenHash);
  if (!invite || invite.acceptedAt || new Date(invite.expiresAt) < new Date()) {
    return { ok: false, error: 'This invite link is invalid or has expired.' };
  }

  const decision = inviteLimiter.hit(`invite:${tokenHash.slice(0, 16)}`, true);
  if (!decision.allowed) {
    return { ok: false, error: 'Too many attempts. Please try again later.' };
  }

  const supabase = await createClient();
  try {
    // Creates the auth user inside the DB function (no confirmation email),
    // then establishes the browser session with a normal password grant.
    await acceptInviteWithPassword(tokenHash, password.data);
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: invite.email,
      password: password.data,
    });
    if (signInError) {
      return {
        ok: false,
        error: 'Account created — sign in with your new password to continue.',
      };
    }
  } catch {
    return {
      ok: false,
      error: 'This invite could not be applied. It may have already been used.',
    };
  }

  redirect('/onboarding');
}
