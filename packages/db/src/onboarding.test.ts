import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { assertTestDatabase } from './guard.ts';
import { resetAndApplyTestMigrations } from './migration-test-helper.ts';
import { resetPool } from './pool.ts';
import {
  acceptInvite,
  acceptInviteWithPassword,
  generateInviteToken,
  getInviteByTokenHash,
  getTenantLaunchStatus,
  isPlatformAdmin,
  listAccessRequests,
  pendingAccessRequestCount,
  reviewAccessRequest,
  setTenantLaunchStatus,
  submitAccessRequest,
} from './onboarding.ts';

let client: Client;
let adminUser: string;
let otherUser: string;
let invitedUser: string;
let wrongUser: string;

beforeAll(async () => {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL must be supplied for Docker integration tests.');
  }
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('DATABASE_URL', 'postgresql://unused.invalid:5432/not-used');
  vi.stubEnv('TEST_DATABASE_URL', testDatabaseUrl);

  assertTestDatabase();
  await resetAndApplyTestMigrations();

  client = new Client({ connectionString: testDatabaseUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();

  // Minimal auth.users stub: the real table only exists on Supabase. The
  // accept_invite function resolves auth.users at execution time.
  await client.query('CREATE SCHEMA IF NOT EXISTS auth');
  await client.query('DROP TABLE IF EXISTS auth.identities');
  await client.query('DROP TABLE IF EXISTS auth.users');
  await client.query(
    `CREATE TABLE auth.users (
       instance_id uuid,
       id uuid PRIMARY KEY,
       aud text,
       role text,
       email text,
       encrypted_password text,
       email_confirmed_at timestamptz,
       created_at timestamptz,
       updated_at timestamptz,
       raw_app_meta_data jsonb,
       raw_user_meta_data jsonb,
       confirmation_token text,
       recovery_token text,
       email_change_token_new text,
       email_change text
     )`,
  );
  await client.query(
    `CREATE TABLE auth.identities (
       id uuid PRIMARY KEY,
       user_id uuid,
       provider_id text,
       identity_data jsonb,
       provider text,
       last_sign_in_at timestamptz,
       created_at timestamptz,
       updated_at timestamptz
     )`,
  );

  adminUser = randomUUID();
  otherUser = randomUUID();
  invitedUser = randomUUID();
  wrongUser = randomUUID();
  await client.query(
    `INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
       ($1, 'admin@example.com', now()),
       ($2, 'other@example.com', now()),
       ($3, 'invited@example.com', now()),
       ($4, 'wrong@example.com', now())`,
    [adminUser, otherUser, invitedUser, wrongUser],
  );
  await client.query(
    'INSERT INTO app.platform_admins (user_id, email) VALUES ($1, $2)',
    [adminUser, 'admin@example.com'],
  );
});

afterAll(async () => {
  await resetPool();
  if (client) {
    await client.end();
  }
});

describe('access request intake', () => {
  it('inserts a request and returns its id', async () => {
    const id = await submitAccessRequest({
      name: 'Ada Lovelace',
      email: 'ADA@example.com',
      company: 'Analytical Engines',
      website: 'https://ae.example',
      currentTool: 'Zendesk',
      message: 'We need help.',
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const row = await client.query(
      'SELECT email, status FROM app.access_requests WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toMatchObject({ email: 'ada@example.com', status: 'pending' });
  });

  it('returns the existing id for a duplicate pending email without inserting', async () => {
    const first = await submitAccessRequest({
      name: 'First',
      email: 'dup@example.com',
      company: 'One',
    });
    const second = await submitAccessRequest({
      name: 'Second',
      email: 'DUP@example.com',
      company: 'Two',
    });
    expect(second).toBe(first);
    const count = await client.query(
      `SELECT count(*)::int AS n FROM app.access_requests WHERE lower(email) = 'dup@example.com'`,
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it('rejects invalid input at the function boundary', async () => {
    await expect(
      submitAccessRequest({ name: '', email: 'a@b.co', company: 'X' }),
    ).rejects.toThrow();
    await expect(
      submitAccessRequest({ name: 'X', email: 'not-an-email', company: 'X' }),
    ).rejects.toThrow();
  });
});

describe('insert-only enforcement', () => {
  it('denies app_user direct table access but allows the function', async () => {
    const denied = [
      'SELECT * FROM app.access_requests',
      `UPDATE app.access_requests SET status = 'rejected'`,
      'SELECT * FROM app.platform_admins',
      'SELECT * FROM app.platform_audit_log',
    ];
    for (const sql of denied) {
      await client.query('BEGIN');
      try {
        await client.query('SET LOCAL ROLE app_user');
        await expect(client.query(sql)).rejects.toThrow(/permission denied/i);
      } finally {
        await client.query('ROLLBACK');
      }
    }
    // The function path still works for app_user (EXECUTE is granted).
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL ROLE app_user');
      const result = await client.query<{ id: string }>(
        `SELECT app.submit_access_request('Role', 'rolecheck@example.com', 'RoleCo', '', '', '') AS id`,
      );
      expect(result.rows[0]?.id).toBeTruthy();
    } finally {
      await client.query('ROLLBACK');
    }
  });
});

describe('platform admin gating', () => {
  it('reports admin status only for seeded admins', async () => {
    expect(await isPlatformAdmin(adminUser)).toBe(true);
    expect(await isPlatformAdmin(otherUser)).toBe(false);
  });

  it('refuses list and review for non-admins', async () => {
    await expect(listAccessRequests(otherUser)).rejects.toThrow(/forbidden/);
    await expect(pendingAccessRequestCount(otherUser)).rejects.toThrow(/forbidden/);
    const requestId = await submitAccessRequest({
      name: 'Gate',
      email: 'gate@example.com',
      company: 'GateCo',
    });
    await expect(
      reviewAccessRequest({
        requestId,
        adminUserId: otherUser,
        decision: 'rejected',
      }),
    ).rejects.toThrow(/forbidden/);
  });

  it('lists requests for admins with pending count', async () => {
    const pending = await submitAccessRequest({
      name: 'List',
      email: 'list@example.com',
      company: 'ListCo',
    });
    const all = await listAccessRequests(adminUser, { limit: 100 });
    expect(all.some(r => r.id === pending)).toBe(true);
    const pendingOnly = await listAccessRequests(adminUser, { status: 'pending' });
    expect(pendingOnly.every(r => r.status === 'pending')).toBe(true);
    expect(await pendingAccessRequestCount(adminUser)).toBeGreaterThan(0);
  });
});

describe('review and invite', () => {
  it('approves with an invite hash, rejects cleanly, and audits both', async () => {
    const approveId = await submitAccessRequest({
      name: 'Approve',
      email: 'approve@example.com',
      company: 'ApproveCo',
    });
    const invite = generateInviteToken();
    const ok = await reviewAccessRequest({
      requestId: approveId,
      adminUserId: adminUser,
      decision: 'approved',
      note: 'Looks good',
      inviteTokenHash: invite.tokenHash,
      inviteExpiresAt: invite.expiresAt,
    });
    expect(ok).toBe(true);

    const rejectId = await submitAccessRequest({
      name: 'Reject',
      email: 'reject@example.com',
      company: 'RejectCo',
    });
    expect(
      await reviewAccessRequest({
        requestId: rejectId,
        adminUserId: adminUser,
        decision: 'rejected',
        note: 'Not a fit',
      }),
    ).toBe(true);

    // Second review of a decided request is a no-op.
    expect(
      await reviewAccessRequest({
        requestId: approveId,
        adminUserId: adminUser,
        decision: 'rejected',
      }),
    ).toBe(false);

    const audit = await client.query(
      `SELECT action FROM app.platform_audit_log
       WHERE target_type = 'access_request' ORDER BY created_at`,
    );
    expect(audit.rows.map(r => r.action)).toEqual(
      expect.arrayContaining(['access_request.approved', 'access_request.rejected']),
    );
  });

  it('requires invite fields for approval', async () => {
    const id = await submitAccessRequest({
      name: 'NoInvite',
      email: 'noinvite@example.com',
      company: 'NoInviteCo',
    });
    await expect(
      reviewAccessRequest({
        requestId: id,
        adminUserId: adminUser,
        decision: 'approved',
      }),
    ).rejects.toThrow(/invalid_invite/);
  });

  it('looks up invites by hash and hides them from wrong hashes', async () => {
    const id = await submitAccessRequest({
      name: 'Lookup',
      email: 'lookup@example.com',
      company: 'LookupCo',
    });
    const invite = generateInviteToken();
    await reviewAccessRequest({
      requestId: id,
      adminUserId: adminUser,
      decision: 'approved',
      inviteTokenHash: invite.tokenHash,
      inviteExpiresAt: invite.expiresAt,
    });
    const found = await getInviteByTokenHash(invite.tokenHash);
    expect(found).toMatchObject({
      requestId: id,
      email: 'lookup@example.com',
      company: 'LookupCo',
    });
    expect(await getInviteByTokenHash('f'.repeat(64))).toBeNull();
  });
});

describe('accept_invite workspace creation', () => {
  async function approvedInvite(email: string, company: string) {
    const requestId = await submitAccessRequest({ name: 'Invitee', email, company });
    const invite = generateInviteToken();
    await reviewAccessRequest({
      requestId,
      adminUserId: adminUser,
      decision: 'approved',
      inviteTokenHash: invite.tokenHash,
      inviteExpiresAt: invite.expiresAt,
    });
    return { requestId, invite };
  }

  it('creates a draft tenant, owner membership, default policy, and channels row', async () => {
    const { invite } = await approvedInvite('newuser@example.com', 'NewCo');
    await client.query(
      `UPDATE auth.users SET email = 'newuser@example.com' WHERE id = $1`,
      [invitedUser],
    );
    const tenantId = await acceptInvite(invite.tokenHash, invitedUser);

    const tenant = await client.query(
      'SELECT name, launch_status FROM app.tenants WHERE id = $1',
      [tenantId],
    );
    expect(tenant.rows[0]).toMatchObject({ name: 'NewCo', launch_status: 'draft' });
    expect(await getTenantLaunchStatus(tenantId)).toBe('draft');

    const member = await client.query(
      `SELECT role FROM app.tenant_members WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, invitedUser],
    );
    expect(member.rows[0]?.role).toBe('owner');

    const policy = await client.query(
      `SELECT p.status, count(r.id)::int AS rules
       FROM app.policies p
       LEFT JOIN app.policy_rules r ON r.policy_id = p.id
       WHERE p.tenant_id = $1 GROUP BY p.id`,
      [tenantId],
    );
    expect(policy.rows[0]).toMatchObject({ status: 'active', rules: 9 });

    const channel = await client.query(
      'SELECT widget_public_key, inbound_email_token FROM app.tenant_channels WHERE tenant_id = $1',
      [tenantId],
    );
    // Formats must match what the API resolvers accept, or the widget and
    // inbound email can never resolve the channel (regression: invite keys
    // were once wk_+64hex and every widget session returned 400).
    expect(channel.rows[0]?.widget_public_key).toMatch(/^wk_[A-Za-z0-9_-]{24}$/);
    expect(channel.rows[0]?.inbound_email_token).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
  });

  it('rejects a different user and a reused token', async () => {
    const { invite } = await approvedInvite('second@example.com', 'SecondCo');
    await client.query(
      `UPDATE auth.users SET email = 'second@example.com' WHERE id = $1`,
      [otherUser],
    );
    // invitedUser's email does not match the invite email.
    await expect(acceptInvite(invite.tokenHash, invitedUser)).rejects.toThrow(
      /invite_user_mismatch/,
    );
    const tenantId = await acceptInvite(invite.tokenHash, otherUser);
    expect(tenantId).toBeTruthy();
    // Token is single-use.
    await expect(acceptInvite(invite.tokenHash, otherUser)).rejects.toThrow(
      /invite_invalid/,
    );
  });

  it('rejects expired invites', async () => {
    const { requestId, invite } = await approvedInvite('expired@example.com', 'ExpiredCo');
    await client.query(
      `UPDATE auth.users SET email = 'expired@example.com' WHERE id = $1`,
      [wrongUser],
    );
    await client.query(
      `UPDATE app.access_requests SET invite_expires_at = now() - interval '1 hour' WHERE id = $1`,
      [requestId],
    );
    await expect(acceptInvite(invite.tokenHash, wrongUser)).rejects.toThrow(
      /invite_invalid/,
    );
  });
});

describe('accept_invite_with_password', () => {
  async function approvedInvite(email: string, company: string) {
    const requestId = await submitAccessRequest({ name: 'Invitee', email, company });
    const invite = generateInviteToken();
    await reviewAccessRequest({
      requestId,
      adminUserId: adminUser,
      decision: 'approved',
      inviteTokenHash: invite.tokenHash,
      inviteExpiresAt: invite.expiresAt,
    });
    return { requestId, invite };
  }

  it('creates the auth user and the workspace in one call', async () => {
    const { invite } = await approvedInvite('selfserve@example.com', 'SelfServeCo');
    const tenantId = await acceptInviteWithPassword(invite.tokenHash, 'Str0ng!Passw0rd');

    const user = await client.query<{ id: string; email: string; encrypted_password: string }>(
      `SELECT id, email, encrypted_password FROM auth.users WHERE email = 'selfserve@example.com'`,
    );
    expect(user.rows).toHaveLength(1);
    expect(user.rows[0]?.encrypted_password).toMatch(/^\$2[aby]\$/);

    const member = await client.query(
      `SELECT role FROM app.tenant_members WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, user.rows[0]?.id],
    );
    expect(member.rows[0]?.role).toBe('owner');

    // Single-use: replaying the token fails.
    await expect(acceptInviteWithPassword(invite.tokenHash, 'An0ther!Pass')).rejects.toThrow(
      /invite_invalid/,
    );
  });

  it('rejects when the invited email already has an account', async () => {
    const { invite } = await approvedInvite('admin@example.com', 'DupCo');
    await expect(acceptInviteWithPassword(invite.tokenHash, 'Str0ng!Passw0rd')).rejects.toThrow(
      /invite_user_exists/,
    );
  });

  it('rejects short passwords and invalid tokens', async () => {
    const { invite } = await approvedInvite('weak@example.com', 'WeakCo');
    await expect(acceptInviteWithPassword(invite.tokenHash, 'short')).rejects.toThrow();
    await expect(acceptInviteWithPassword('f'.repeat(64), 'Str0ng!Passw0rd')).rejects.toThrow(
      /invite_invalid/,
    );
  });
});

describe('launch gating', () => {
  it('requires owner, a document, and an active policy to launch', async () => {
    const tenantId = randomUUID();
    await client.query(
      `INSERT INTO app.tenants (id, name, plan) VALUES ($1, 'LaunchCo', 'launch')`,
      [tenantId],
    );
    await client.query(
      `INSERT INTO app.tenant_members (tenant_id, user_id, email, role) VALUES ($1, $2, 'o@x.co', 'owner')`,
      [tenantId, otherUser],
    );

    // Non-owner cannot launch.
    await expect(
      setTenantLaunchStatus(tenantId, 'live', adminUser),
    ).rejects.toThrow(/forbidden/);

    // Owner but no docs/policy yet.
    await expect(
      setTenantLaunchStatus(tenantId, 'live', otherUser),
    ).rejects.toThrow(/launch_requirements/);

    await client.query(
      `INSERT INTO app.documents (tenant_id, source, url_or_path, title, content_hash)
       VALUES ($1, 'file', 'intro.md', 'Intro', $2)`,
      [tenantId, 'a'.repeat(64)],
    );
    await expect(
      setTenantLaunchStatus(tenantId, 'live', otherUser),
    ).rejects.toThrow(/launch_requirements/);

    await client.query(
      `INSERT INTO app.policies (tenant_id, version, status) VALUES ($1, 1, 'active')`,
      [tenantId],
    );
    expect(await setTenantLaunchStatus(tenantId, 'live', otherUser)).toBe(true);
    expect(await getTenantLaunchStatus(tenantId)).toBe('live');

    expect(await setTenantLaunchStatus(tenantId, 'draft', otherUser)).toBe(true);
    expect(await getTenantLaunchStatus(tenantId)).toBe('draft');
  });
});
