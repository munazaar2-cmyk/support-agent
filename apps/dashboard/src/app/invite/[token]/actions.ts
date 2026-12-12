'use server';

import { redirect } from 'next/navigation';
import { z } from 'zod';
import { RateLimiter } from '@support-agent/core';
import {
  acceptInvite,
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
  const { data, error } = await supabase.auth.signUp({
    email: invite.email,
    password: password.data,
  });
  const userId = data.user?.id ?? null;
  if (error || !userId) {
    return {
      ok: false,
      error:
        'Could not create the account. If you already have one, sign in instead — or ask for a new invite.',
    };
  }

  try {
    await acceptInvite(tokenHash, userId);
  } catch {
    return {
      ok: false,
      error: 'This invite could not be applied. It may have already been used.',
    };
  }

  redirect('/onboarding');
}
