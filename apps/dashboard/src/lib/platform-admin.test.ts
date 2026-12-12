import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DbModule from '@support-agent/db';

const getUser = vi.hoisted(() => vi.fn());
const isPlatformAdmin = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));

vi.mock('./supabase/server.ts', () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

vi.mock('@support-agent/db', async importOriginal => {
  const actual = await importOriginal<typeof DbModule>();
  return { ...actual, isPlatformAdmin };
});

import { requirePlatformAdmin } from './auth.ts';

const USER_ID = '11111111-1111-4111-8111-111111111111';

describe('requirePlatformAdmin', () => {
  beforeEach(() => {
    getUser.mockReset();
    isPlatformAdmin.mockReset();
  });

  it('redirects signed-out visitors to login', async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(requirePlatformAdmin()).rejects.toThrow('redirect:/login');
    expect(isPlatformAdmin).not.toHaveBeenCalled();
  });

  it('redirects tenant members who are not platform admins', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: USER_ID, email: 'owner@example.com' } },
    });
    isPlatformAdmin.mockResolvedValue(false);
    await expect(requirePlatformAdmin()).rejects.toThrow('redirect:/');
  });

  it('returns the admin context for platform admins', async () => {
    getUser.mockResolvedValue({
      data: { user: { id: USER_ID, email: 'admin@example.com' } },
    });
    isPlatformAdmin.mockResolvedValue(true);
    const ctx = await requirePlatformAdmin();
    expect(ctx.user.id).toBe(USER_ID);
    expect(ctx.user.email).toBe('admin@example.com');
    expect(isPlatformAdmin).toHaveBeenCalledWith(USER_ID);
  });
});
