import { z } from 'zod';
import { cookies } from 'next/headers';
import {
  authorize,
  type MemberRole,
  type Permission,
} from '@support-agent/core';
import {
  isPlatformAdmin,
  listMemberships,
  getMembership,
  MemberRoleSchema,
  type Membership,
} from '@support-agent/db';
import { redirect } from 'next/navigation';
import { createClient } from './supabase/server.ts';

export interface SessionUser {
  id: string;
  email: string | null;
}

export interface TenantContext {
  user: SessionUser;
  tenantId: string;
  role: MemberRole;
  memberships: Membership[];
}

export class AuthError extends Error {
  constructor(
    readonly code: 'unauthenticated' | 'no_membership' | 'forbidden',
    message: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface AuthDeps {
  getUser: () => Promise<SessionUser | null>;
  listMemberships: (userId: string) => Promise<Membership[]>;
  getMembership: (tenantId: string, userId: string) => Promise<Membership | null>;
  preferredTenantId?: () => Promise<string | null>;
}

/**
 * Resolves the caller's tenant context. The tenant id comes only from the
 * user's memberships (optionally narrowed by a preferred tenant that must
 * itself be a membership). Client-supplied tenant ids are never trusted.
 */
export async function resolveTenantContext(deps: AuthDeps): Promise<TenantContext> {
  const user = await deps.getUser();
  if (!user) {
    throw new AuthError('unauthenticated', 'Not signed in.');
  }
  const memberships = await deps.listMemberships(user.id);
  if (memberships.length === 0) {
    throw new AuthError('no_membership', 'This account is not a member of any workspace.');
  }
  const preferred = deps.preferredTenantId ? await deps.preferredTenantId() : null;
  const membership =
    (preferred ? memberships.find(m => m.tenantId === preferred) : undefined) ??
    memberships[0];
  if (!membership) {
    throw new AuthError('no_membership', 'Preferred workspace is not a membership.');
  }
  // Re-read through RLS to confirm the role (defence in depth).
  const confirmed = await deps.getMembership(membership.tenantId, user.id);
  if (!confirmed) {
    throw new AuthError('forbidden', 'Membership could not be confirmed.');
  }
  return {
    user,
    tenantId: confirmed.tenantId,
    role: MemberRoleSchema.parse(confirmed.role),
    memberships,
  };
}

export function requirePermission(ctx: TenantContext, permission: Permission): void {
  if (!authorize(ctx.role, permission)) {
    throw new AuthError('forbidden', `Role ${ctx.role} cannot ${permission}.`);
  }
}

export async function createDefaultAuthDeps(): Promise<AuthDeps> {
  const supabase = await createClient();
  const store = await cookies();
  return {
    listMemberships,
    getMembership,
    async getUser() {
      const { data, error } = await supabase.auth.getUser();
      if (error || !data.user) return null;
      return {
        id: z.string().uuid().parse(data.user.id),
        email: data.user.email ?? null,
      };
    },
    preferredTenantId: async () => {
      const value = store.get('sa_tenant')?.value;
      return value && z.string().uuid().safeParse(value).success ? value : null;
    },
  };
}

export async function requireSession(): Promise<TenantContext> {
  const deps = await createDefaultAuthDeps();
  try {
    return await resolveTenantContext(deps);
  } catch (error) {
    if (error instanceof AuthError && error.code === 'unauthenticated') {
      redirect('/login');
    }
    if (error instanceof AuthError && error.code === 'no_membership') {
      redirect('/no-workspace');
    }
    throw error;
  }
}

export async function requirePermissionOrThrow(permission: Permission): Promise<TenantContext> {
  const ctx = await requireSession();
  requirePermission(ctx, permission);
  return ctx;
}

export interface PlatformAdminContext {
  user: SessionUser;
}

/**
 * Platform admins are a separate flag from tenant roles (app.platform_admins,
 * seeded only via the platform-admins CLI). They see the access-request
 * queue; tenant owner/admin roles grant nothing here.
 */
export async function requirePlatformAdmin(): Promise<PlatformAdminContext> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const userId = user?.id ?? null;
  const userEmail = user?.email ?? null;
  if (!userId) {
    redirect('/login');
  }
  const admin = await isPlatformAdmin(userId);
  if (!admin) {
    redirect('/');
  }
  return {
    user: { id: userId, email: userEmail },
  };
}
