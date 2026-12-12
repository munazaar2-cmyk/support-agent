import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.10' }),
}));

const submitAccessRequest = vi.hoisted(() => vi.fn(async () => 'req-id'));
vi.mock('@support-agent/db', () => ({ submitAccessRequest }));

import { submitAccessRequestAction } from './public-actions.ts';
import { signUpWithPassword } from './login/actions.ts';

vi.stubEnv('SUPABASE_URL', 'https://test.supabase.co');
vi.stubEnv('SUPABASE_ANON_KEY', 'test-anon-key');

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    fd.set(k, v);
  }
  return fd;
}

const valid = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  company: 'Analytical Engines',
  website: 'https://example.com',
  currentTool: 'Zendesk',
  message: 'We get 200 tickets a week.',
};

const initial = { ok: false, error: null };

describe('submitAccessRequestAction', () => {
  beforeEach(() => {
    submitAccessRequest.mockClear();
  });

  it('accepts a valid request and stores it', async () => {
    const res = await submitAccessRequestAction(initial, form(valid));
    expect(res.ok).toBe(true);
    expect(submitAccessRequest).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ada@example.com', company: 'Analytical Engines' }),
    );
  });

  it('rejects invalid input without touching the database', async () => {
    const res = await submitAccessRequestAction(
      initial,
      form({ ...valid, email: 'not-an-email' }),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    expect(submitAccessRequest).not.toHaveBeenCalled();
  });

  it('silently accepts honeypot submissions without storing them', async () => {
    const res = await submitAccessRequestAction(initial, form({ ...valid, fax: '555-1234' }));
    expect(res.ok).toBe(true);
    expect(submitAccessRequest).not.toHaveBeenCalled();
  });

  it('shows the same success for duplicates (no enumeration)', async () => {
    submitAccessRequest.mockResolvedValueOnce('first-id');
    const first = await submitAccessRequestAction(initial, form(valid));
    submitAccessRequest.mockResolvedValueOnce('first-id');
    const second = await submitAccessRequestAction(initial, form(valid));
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(second).toEqual(first);
  });

  it('rate limits repeated submissions per IP but still reports success', async () => {
    // ipLimiter allows 5 writes/hour from one IP; the email limiter allows 3,
    // so use unique emails and count database calls.
    for (let i = 0; i < 5; i += 1) {
      const res = await submitAccessRequestAction(
        initial,
        form({ ...valid, email: `user${i}@example.com` }),
      );
      expect(res.ok).toBe(true);
    }
    const callsAfterFive = submitAccessRequest.mock.calls.length;
    const res = await submitAccessRequestAction(
      initial,
      form({ ...valid, email: 'user5@example.com' }),
    );
    expect(res.ok).toBe(true);
    expect(submitAccessRequest.mock.calls.length).toBe(callsAfterFive);
  });
});

describe('signUpWithPassword', () => {
  it('refuses self-signup in invite_only mode', async () => {
    const res = await signUpWithPassword(
      { ok: false, error: null },
      form({ email: 'new@example.com', password: 'password123' }),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('invite-only');
  });

  it('refuses invalid input before checking the mode', async () => {
    const res = await signUpWithPassword(
      { ok: false, error: null },
      form({ email: 'bad', password: 'short' }),
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('valid email');
  });
});
