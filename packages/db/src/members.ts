import { z } from 'zod';
import { TenantIdSchema } from '@support-agent/core';
import { withSystemClient, withTenant } from './pool.ts';

export const MemberRoleSchema = z.enum(['owner', 'admin', 'viewer']);
export type MemberRole = z.infer<typeof MemberRoleSchema>;

export const MembershipSchema = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  role: MemberRoleSchema,
});
export type Membership = z.infer<typeof MembershipSchema>;

export const MemberRecordSchema = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().uuid(),
  email: z.string().min(1),
  role: MemberRoleSchema,
  createdAt: z.string(),
});
export type MemberRecord = z.infer<typeof MemberRecordSchema>;

const MembershipRowSchema = z.object({
  tenant_id: z.string().uuid(),
  role: MemberRoleSchema,
});

const MemberRowSchema = z.object({
  tenant_id: z.string().uuid(),
  user_id: z.string().uuid(),
  email: z.string().min(1),
  role: MemberRoleSchema,
  created_at: z.union([z.string(), z.date()]),
});

export async function listMemberships(userId: string): Promise<Membership[]> {
  const validUserId = z.string().uuid().parse(userId);
  return withSystemClient(async client => {
    const result = await client.query(
      'SELECT tenant_id, role FROM app.list_memberships($1)',
      [validUserId],
    );
    return result.rows.map(row => {
      const parsed = MembershipRowSchema.parse(row);
      return MembershipSchema.parse({
        tenantId: parsed.tenant_id,
        userId: validUserId,
        role: parsed.role,
      });
    });
  });
}

export async function getMembership(
  tenantId: string,
  userId: string,
): Promise<Membership | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validUserId = z.string().uuid().parse(userId);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `SELECT tenant_id, role FROM app.tenant_members
       WHERE tenant_id = $1 AND user_id = $2`,
      [validTenant, validUserId],
    );
    const row = result.rows[0];
    if (!row) return null;
    const parsed = MembershipRowSchema.parse(row);
    return MembershipSchema.parse({
      tenantId: parsed.tenant_id,
      userId: validUserId,
      role: parsed.role,
    });
  });
}

export interface AddMemberInput {
  userId: string;
  email: string;
  role: MemberRole;
}

export async function addMember(
  tenantId: string,
  input: AddMemberInput,
): Promise<MemberRecord> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const parsed = z
    .object({
      userId: z.string().uuid(),
      email: z.string().email().max(320),
      role: MemberRoleSchema,
    })
    .parse(input);
  return withTenant(validTenant, async client => {
    const result = await client.query<z.infer<typeof MemberRowSchema>>(
      `INSERT INTO app.tenant_members (tenant_id, user_id, email, role)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, user_id)
       DO UPDATE SET email = EXCLUDED.email, role = EXCLUDED.role
       RETURNING tenant_id, user_id, email, role, created_at`,
      [validTenant, parsed.userId, parsed.email, parsed.role],
    );
    const row = MemberRowSchema.parse(result.rows[0]);
    return MemberRecordSchema.parse({
      tenantId: row.tenant_id,
      userId: row.user_id,
      email: row.email,
      role: row.role,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
    });
  });
}

export async function listMembers(tenantId: string): Promise<MemberRecord[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<z.infer<typeof MemberRowSchema>>(
      `SELECT tenant_id, user_id, email, role, created_at
       FROM app.tenant_members WHERE tenant_id = $1 ORDER BY created_at`,
      [validTenant],
    );
    return result.rows.map(row =>
      MemberRecordSchema.parse({
        tenantId: row.tenant_id,
        userId: row.user_id,
        email: row.email,
        role: row.role,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      }),
    );
  });
}

export async function updateMemberRole(
  tenantId: string,
  userId: string,
  role: MemberRole,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validUserId = z.string().uuid().parse(userId);
  const parsedRole = MemberRoleSchema.parse(role);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.tenant_members SET role = $3
       WHERE tenant_id = $1 AND user_id = $2`,
      [validTenant, validUserId, parsedRole],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

export async function removeMember(tenantId: string, userId: string): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validUserId = z.string().uuid().parse(userId);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `DELETE FROM app.tenant_members WHERE tenant_id = $1 AND user_id = $2`,
      [validTenant, validUserId],
    );
    return (result.rowCount ?? 0) > 0;
  });
}
