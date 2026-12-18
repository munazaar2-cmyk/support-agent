'use server';

import { headers } from 'next/headers';
import { z } from 'zod';
import { RateLimiter } from '@support-agent/core';
import { submitAccessRequest } from '@support-agent/db';

const AccessRequestSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320),
  company: z.string().trim().min(1).max(200),
  website: z.string().trim().max(500).optional().default(''),
  currentTool: z.string().trim().max(200).optional().default(''),
  message: z.string().trim().max(4000).optional().default(''),
  // Honeypot: invisible to humans, tempting to bots. Must stay empty — any
  // value is parsed here and then silently dropped below.
  fax: z.string().max(500).optional(),
});

const ipLimiter = new RateLimiter({
  // Offices/NAT share one IP; 5/hour was exhausted by a few e2e runs and
  // would block real evaluators. Still tight enough to blunt spam.
  limitPerWindow: 20,
  writeLimitPerWindow: 20,
  windowMs: 60 * 60 * 1000,
});
const emailLimiter = new RateLimiter({
  limitPerWindow: 3,
  writeLimitPerWindow: 3,
  windowMs: 60 * 60 * 1000,
});

export interface AccessRequestState {
  ok: boolean;
  error: string | null;
}

const SUCCESS: AccessRequestState = {
  ok: true,
  error: null,
};

export async function submitAccessRequestAction(
  _prev: AccessRequestState,
  formData: FormData,
): Promise<AccessRequestState> {
  const parsed = AccessRequestSchema.safeParse({
    name: formData.get('name'),
    email: formData.get('email'),
    company: formData.get('company'),
    website: formData.get('website') ?? '',
    currentTool: formData.get('currentTool') ?? '',
    message: formData.get('message') ?? '',
    fax: formData.get('fax') ?? '',
  });
  if (!parsed.success) {
    return { ok: false, error: 'Please fill in name, a valid work email, and company.' };
  }
  const input = parsed.data;

  // Honeypot hit or rate limit: report the same success without storing, so
  // bots learn nothing and legitimate duplicates are not enumerable.
  if (input.fax) {
    return SUCCESS;
  }

  const headerList = await headers();
  const forwarded = headerList.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim() || 'unknown';
  const ipDecision = ipLimiter.hit(`ip:${ip}`, true);
  const emailDecision = emailLimiter.hit(`email:${input.email.toLowerCase()}`, true);
  if (!ipDecision.allowed || !emailDecision.allowed) {
    return SUCCESS;
  }

  try {
    await submitAccessRequest({
      name: input.name,
      email: input.email,
      company: input.company,
      website: input.website,
      currentTool: input.currentTool,
      message: input.message,
    });
  } catch (error) {
    // Log enough to diagnose (pg errors never include the password) while the
    // visitor still sees a generic message.
    console.error(
      'submitAccessRequest failed:',
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    return { ok: false, error: 'Something went wrong. Please try again.' };
  }
  return SUCCESS;
}
