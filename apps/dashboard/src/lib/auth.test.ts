import { describe, expect, it } from 'vitest';
import {
  AuthError,
  requirePermission,
  resolveTenantContext,
  type AuthDeps,
} from './auth.ts';
import type { Membership } from '@support-agent/db';

const USER = { id: '11111111-1111-4111-8111-111111111111', email: 'a@example.com' };
const TENANT_A = '22222222-2222-4222-8222-222222222222';
const TENANT_B = '33333333-3333-4333-8333-333333333333';

function membership(tenantId: string, role: Membership['role']): Membership {
  return { tenantId, userId: USER.id, role };
}

function deps(overrides: Partial<AuthDeps> = {}): AuthDeps {
  return {
    getUser: async () => USER,
    listMemberships: async () => [membership(TENANT_A, 'admin')],
    getMembership: async (tenantId, userId) =>
      tenantId === TENANT_A && userId === USER.id
        ? membership(TENANT_A, 'admin')
        : null,
    ...overrides,
  };
}

describe('resolveTenantContext', () => {
  it('rejects unauthenticated users', async () => {
    await expect(
      resolveTenantContext(deps({ getUser: async () => null })),
    ).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('rejects users with no memberships and returns no data', async () => {
    await expect(
      resolveTenantContext(deps({ listMemberships: async () => [] })),
    ).rejects.toMatchObject({ code: 'no_membership' });
  });

  it('resolves the first membership when no preference is set', async () => {
    const ctx = await resolveTenantContext(deps());
    expect(ctx.tenantId).toBe(TENANT_A);
    expect(ctx.role).toBe('admin');
    expect(ctx.user.id).toBe(USER.id);
  });

  it('honours a preferred tenant that is a membership', async () => {
    const ctx = await resolveTenantContext(
      deps({
        listMemberships: async () => [
          membership(TENANT_A, 'viewer'),
          membership(TENANT_B, 'owner'),
        ],
        getMembership: async (tenantId, userId) =>
          tenantId === TENANT_B && userId === USER.id ? membership(TENANT_B, 'owner') : null,
        preferredTenantId: async () => TENANT_B,
      }),
    );
    expect(ctx.tenantId).toBe(TENANT_B);
    expect(ctx.role).toBe('owner');
  });

  it('ignores a preferred tenant the user is not a member of', async () => {
    const ctx = await resolveTenantContext(
      deps({
        preferredTenantId: async () => '44444444-4444-4444-8444-444444444444',
      }),
    );
    // Falls back to first membership rather than trusting the cookie.
    expect(ctx.tenantId).toBe(TENANT_A);
  });

  it('rejects when the membership cannot be confirmed under RLS', async () => {
    await expect(
      resolveTenantContext(deps({ getMembership: async () => null })),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});

describe('requirePermission', () => {
  const ctx = {
    user: USER,
    tenantId: TENANT_A,
    role: 'viewer' as const,
    memberships: [membership(TENANT_A, 'viewer')],
  };

  it('allows read permissions for viewers', () => {
    expect(() => requirePermission(ctx, 'tickets.read')).not.toThrow();
  });

  it('denies writes for viewers', () => {
    expect(() => requirePermission(ctx, 'approvals.decide')).toThrow(AuthError);
    expect(() => requirePermission(ctx, 'policy.activate')).toThrow(AuthError);
  });
});
