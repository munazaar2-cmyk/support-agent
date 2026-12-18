import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { TenantIdSchema } from '@support-agent/core';
import { withSystemClient, withTenant } from './pool.ts';

const Uuid = z.string().uuid();

export const AccessRequestStatusSchema = z.enum(['pending', 'approved', 'rejected']);
export type AccessRequestStatus = z.infer<typeof AccessRequestStatusSchema>;

export const AccessRequestSchema = z.object({
  id: Uuid,
  name: z.string(),
  email: z.string(),
  company: z.string(),
  website: z.string(),
  currentTool: z.string(),
  message: z.string(),
  status: AccessRequestStatusSchema,
  reviewNote: z.string(),
  reviewedBy: Uuid.nullable(),
  reviewedAt: z.string().nullable(),
  inviteSentAt: z.string().nullable(),
  inviteAcceptedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type AccessRequest = z.infer<typeof AccessRequestSchema>;

export interface AccessRequestInput {
  name: string;
  email: string;
  company: string;
  website?: string;
  currentTool?: string;
  message?: string;
}

interface AccessRequestRow {
  id: string;
  name: string;
  email: string;
  company: string;
  website: string;
  current_tool: string;
  message: string;
  status: string;
  review_note: string;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  invite_sent_at: Date | null;
  invite_accepted_at: Date | null;
  created_at: Date;
}

function toAccessRequest(row: AccessRequestRow): AccessRequest {
  return AccessRequestSchema.parse({
    id: row.id,
    name: row.name,
    email: row.email,
    company: row.company,
    website: row.website,
    currentTool: row.current_tool,
    message: row.message,
    status: row.status,
    reviewNote: row.review_note,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    inviteSentAt: row.invite_sent_at?.toISOString() ?? null,
    inviteAcceptedAt: row.invite_accepted_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
  });
}

/**
 * Public intake. Goes through the insert-only SECURITY DEFINER function;
 * duplicate pending emails return the existing request id silently.
 */
export async function submitAccessRequest(input: AccessRequestInput): Promise<string> {
  return withSystemClient(async client => {
    const result = await client.query<{ submit_access_request: string }>(
      `SELECT app.submit_access_request($1, $2, $3, $4, $5, $6) AS submit_access_request`,
      [
        input.name,
        input.email,
        input.company,
        input.website ?? '',
        input.currentTool ?? '',
        input.message ?? '',
      ],
    );
    return Uuid.parse(result.rows[0]?.submit_access_request);
  });
}

export async function isPlatformAdmin(userId: string): Promise<boolean> {
  const id = Uuid.parse(userId);
  return withSystemClient(async client => {
    const result = await client.query<{ is_platform_admin: boolean }>(
      'SELECT app.is_platform_admin($1) AS is_platform_admin',
      [id],
    );
    return result.rows[0]?.is_platform_admin === true;
  });
}

export async function listAccessRequests(
  adminUserId: string,
  options: { status?: AccessRequestStatus | null; limit?: number; offset?: number } = {},
): Promise<AccessRequest[]> {
  const adminId = Uuid.parse(adminUserId);
  return withSystemClient(async client => {
    const result = await client.query<AccessRequestRow>(
      `SELECT * FROM app.list_access_requests($1, $2, $3, $4)`,
      [
        adminId,
        options.status ?? null,
        options.limit ?? 50,
        options.offset ?? 0,
      ],
    );
    return result.rows.map(toAccessRequest);
  });
}

export async function pendingAccessRequestCount(adminUserId: string): Promise<number> {
  const adminId = Uuid.parse(adminUserId);
  return withSystemClient(async client => {
    const result = await client.query<{ pending_access_request_count: number }>(
      'SELECT app.pending_access_request_count($1) AS pending_access_request_count',
      [adminId],
    );
    return result.rows[0]?.pending_access_request_count ?? 0;
  });
}

export interface ReviewAccessRequestInput {
  requestId: string;
  adminUserId: string;
  decision: 'approved' | 'rejected';
  note?: string;
  inviteTokenHash?: string | null;
  inviteExpiresAt?: Date | null;
}

export async function reviewAccessRequest(input: ReviewAccessRequestInput): Promise<boolean> {
  return withSystemClient(async client => {
    const result = await client.query<{ review_access_request: boolean }>(
      `SELECT app.review_access_request($1, $2, $3, $4, $5, $6) AS review_access_request`,
      [
        Uuid.parse(input.requestId),
        Uuid.parse(input.adminUserId),
        input.decision,
        input.note ?? '',
        input.inviteTokenHash ?? null,
        input.inviteExpiresAt ?? null,
      ],
    );
    return result.rows[0]?.review_access_request === true;
  });
}

export interface InviteInfo {
  requestId: string;
  email: string;
  company: string;
  expiresAt: string;
  acceptedAt: string | null;
}

export async function getInviteByTokenHash(tokenHash: string): Promise<InviteInfo | null> {
  const hash = z.string().regex(/^[0-9a-f]{64}$/).parse(tokenHash);
  return withSystemClient(async client => {
    const result = await client.query<{
      request_id: string;
      email: string;
      company: string;
      expires_at: Date;
      accepted_at: Date | null;
    }>(
      `SELECT request_id, email, company, expires_at, accepted_at
       FROM app.get_invite_by_token($1)`,
      [hash],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      requestId: row.request_id,
      email: row.email,
      company: row.company,
      expiresAt: row.expires_at.toISOString(),
      acceptedAt: row.accepted_at?.toISOString() ?? null,
    };
  });
}

export interface GeneratedInvite {
  token: string;
  tokenHash: string;
  expiresAt: Date;
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function generateInviteToken(now: Date = new Date()): GeneratedInvite {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
  };
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function acceptInvite(tokenHash: string, userId: string): Promise<string> {
  return withSystemClient(async client => {
    const result = await client.query<{ accept_invite: string }>(
      'SELECT app.accept_invite($1, $2) AS accept_invite',
      [z.string().regex(/^[0-9a-f]{64}$/).parse(tokenHash), Uuid.parse(userId)],
    );
    return TenantIdSchema.parse(result.rows[0]?.accept_invite);
  });
}

/**
 * Invite acceptance that creates the Supabase auth user itself (bcrypt via
 * pgcrypto) instead of signUp, so it never depends on the mailer or the
 * "Confirm email" setting. Only a valid unused invite can reach it; the
 * account email always comes from the invite row.
 */
export async function acceptInviteWithPassword(
  tokenHash: string,
  password: string,
): Promise<string> {
  return withSystemClient(async client => {
    const result = await client.query<{ accept_invite_with_password: string }>(
      'SELECT app.accept_invite_with_password($1, $2) AS accept_invite_with_password',
      [z.string().regex(/^[0-9a-f]{64}$/).parse(tokenHash), z.string().min(8).max(200).parse(password)],
    );
    return TenantIdSchema.parse(result.rows[0]?.accept_invite_with_password);
  });
}

export type LaunchStatus = 'draft' | 'live';
export const LaunchStatusSchema = z.enum(['draft', 'live']);

export async function getTenantLaunchStatus(tenantId: string): Promise<LaunchStatus> {
  const id = TenantIdSchema.parse(tenantId);
  return withTenant(id, async client => {
    const result = await client.query<{ launch_status: string }>(
      'SELECT launch_status FROM app.tenants WHERE id = $1',
      [id],
    );
    return LaunchStatusSchema.parse(result.rows[0]?.launch_status ?? 'draft');
  });
}

export async function setTenantLaunchStatus(
  tenantId: string,
  status: LaunchStatus,
  actorUserId: string,
): Promise<boolean> {
  return withSystemClient(async client => {
    const result = await client.query<{ set_tenant_launch_status: boolean }>(
      'SELECT app.set_tenant_launch_status($1, $2, $3) AS set_tenant_launch_status',
      [TenantIdSchema.parse(tenantId), status, Uuid.parse(actorUserId)],
    );
    return result.rows[0]?.set_tenant_launch_status === true;
  });
}

export interface TenantProfile {
  name: string;
  website: string;
  launchStatus: LaunchStatus;
}

export async function getTenantProfile(tenantId: string): Promise<TenantProfile> {
  const id = TenantIdSchema.parse(tenantId);
  return withTenant(id, async client => {
    const result = await client.query<{ name: string; website: string; launch_status: string }>(
      'SELECT name, website, launch_status FROM app.tenants WHERE id = $1',
      [id],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Tenant not found.');
    }
    return {
      name: row.name,
      website: row.website,
      launchStatus: LaunchStatusSchema.parse(row.launch_status),
    };
  });
}

/** Ordinary tenant columns only; launch_status is not updatable here. */
export async function updateTenantName(tenantId: string, name: string): Promise<boolean> {
  const id = TenantIdSchema.parse(tenantId);
  const trimmed = z.string().trim().min(1).max(200).parse(name);
  return withTenant(id, async client => {
    const result = await client.query(
      'UPDATE app.tenants SET name = $2 WHERE id = $1',
      [id, trimmed],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

export async function updateTenantWebsite(tenantId: string, website: string): Promise<boolean> {
  const id = TenantIdSchema.parse(tenantId);
  const trimmed = z.string().trim().max(500).parse(website);
  return withTenant(id, async client => {
    const result = await client.query(
      'UPDATE app.tenants SET website = $2 WHERE id = $1',
      [id, trimmed],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

export async function countCustomers(tenantId: string): Promise<number> {
  const id = TenantIdSchema.parse(tenantId);
  return withTenant(id, async client => {
    const result = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM app.customers WHERE tenant_id = $1',
      [id],
    );
    return Number(result.rows[0]?.count ?? 0);
  });
}

export async function countDocuments(tenantId: string): Promise<number> {
  const id = TenantIdSchema.parse(tenantId);
  return withTenant(id, async client => {
    const result = await client.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM app.documents WHERE tenant_id = $1',
      [id],
    );
    return Number(result.rows[0]?.count ?? 0);
  });
}
