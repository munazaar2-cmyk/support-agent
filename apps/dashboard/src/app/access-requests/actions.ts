'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  generateInviteToken,
  reviewAccessRequest,
} from '@support-agent/db';
import { requirePlatformAdmin } from '../../lib/auth.ts';

export interface ReviewResult {
  ok: boolean;
  message?: string;
  inviteUrl?: string;
}

const ReviewSchema = z.object({
  requestId: z.string().uuid(),
  note: z.string().max(2000).optional().default(''),
});

async function dashboardOrigin(): Promise<string> {
  const { dashboardEnv } = await import('../../lib/env.ts');
  const configured = dashboardEnv().DASHBOARD_ORIGIN;
  if (configured) {
    return configured;
  }
  const headerList = await headers();
  const host = headerList.get('x-forwarded-host') ?? headerList.get('host');
  const proto = headerList.get('x-forwarded-proto') ?? 'http';
  // Only a plain host[:port] may be used — anything else falls back so a
  // spoofed header cannot inject a foreign origin into invite links.
  if (host && /^[a-z0-9.-]+(:\d+)?$/i.test(host) && host.length <= 253) {
    return `${proto === 'https' ? 'https' : 'http'}://${host}`;
  }
  return 'http://localhost:3000';
}

// TODO(email): plug an outbound email sender here. Until then the admin
// copies the invite link and sends it manually.
async function sendInviteEmail(_to: string, _inviteUrl: string): Promise<boolean> {
  return false;
}

export async function approveAccessRequestAction(
  requestId: string,
  note: string,
): Promise<ReviewResult> {
  try {
    const admin = await requirePlatformAdmin();
    const input = ReviewSchema.parse({ requestId, note });
    const invite = generateInviteToken();
    const ok = await reviewAccessRequest({
      requestId: input.requestId,
      adminUserId: admin.user.id,
      decision: 'approved',
      note: input.note,
      inviteTokenHash: invite.tokenHash,
      inviteExpiresAt: invite.expiresAt,
    });
    if (!ok) {
      return { ok: false, message: 'Request is no longer pending.' };
    }
    const inviteUrl = `${await dashboardOrigin()}/invite/${invite.token}`;
    await sendInviteEmail('', inviteUrl);
    // No revalidatePath here: only the token hash is stored, so the invite
    // link can never be re-rendered. Revalidating would remount the review
    // controls and destroy the one-time link display. The client keeps the
    // result until the admin navigates away.
    return { ok: true, inviteUrl };
  } catch {
    return { ok: false, message: 'Something went wrong. Please try again.' };
  }
}

export async function rejectAccessRequestAction(
  requestId: string,
  note: string,
): Promise<ReviewResult> {
  try {
    const admin = await requirePlatformAdmin();
    const input = ReviewSchema.parse({ requestId, note });
    const ok = await reviewAccessRequest({
      requestId: input.requestId,
      adminUserId: admin.user.id,
      decision: 'rejected',
      note: input.note,
    });
    if (!ok) {
      return { ok: false, message: 'Request is no longer pending.' };
    }
    revalidatePath('/access-requests');
    return { ok: true };
  } catch {
    return { ok: false, message: 'Something went wrong. Please try again.' };
  }
}
