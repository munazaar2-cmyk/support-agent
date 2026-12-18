import { config as loadEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { Client } from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnv({ path: resolve(root, '.env') });

let client: Client | null = null;

async function db(): Promise<Client> {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is required for e2e helpers.');
    client = new Client({ connectionString: url });
    await client.connect();
  }
  return client;
}

/**
 * Confirms an auth user's email the way Supabase Auth would once SMTP is
 * configured. Test-harness only — product code must never write auth.users.
 */
export async function confirmAuthEmail(email: string): Promise<void> {
  const c = await db();
  const result = await c.query(
    `UPDATE auth.users
        SET email_confirmed_at = COALESCE(email_confirmed_at, now()),
            confirmation_token = '',
            confirmation_sent_at = NULL
      WHERE email = $1`,
    [email],
  );
  if (result.rowCount !== 1) {
    throw new Error(`confirmAuthEmail: expected 1 auth user for ${email}, got ${result.rowCount}`);
  }
}

/** Returns the widget public key for the tenant with the given name. */
export async function widgetKeyForTenant(tenantName: string): Promise<string> {
  const c = await db();
  const result = await c.query<{ widget_public_key: string }>(
    `SELECT ch.widget_public_key
       FROM app.tenant_channels ch
       JOIN app.tenants t ON t.id = ch.tenant_id
      WHERE t.name = $1
      LIMIT 1`,
    [tenantName],
  );
  const key = result.rows[0]?.widget_public_key;
  if (!key) throw new Error(`widgetKeyForTenant: no channel for tenant "${tenantName}"`);
  return key;
}

/** Returns the newest ticket id for the named tenant, or null. */
export async function latestTicketId(tenantName: string): Promise<string | null> {
  const c = await db();
  const result = await c.query<{ id: string }>(
    `SELECT t.id
       FROM app.tickets t
       JOIN app.tenants tn ON tn.id = t.tenant_id
      WHERE tn.name = $1
      ORDER BY t.created_at DESC
      LIMIT 1`,
    [tenantName],
  );
  return result.rows[0]?.id ?? null;
}

/** Decrypts a tenant_channels.widget_secret_enc blob (AES-256-GCM). */
function decryptChannelSecret(blob: Buffer): string {
  const keyB64 = process.env.APP_ENCRYPTION_KEY;
  if (!keyB64) throw new Error('APP_ENCRYPTION_KEY is required for e2e helpers.');
  const key = Buffer.from(keyB64, 'base64');
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const data = blob.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** Returns the tenant id + decrypted widget secret for a public key. */
export async function widgetSecretForKey(
  publicKey: string,
): Promise<{ tenantId: string; secret: string }> {
  const c = await db();
  const result = await c.query<{ tenant_id: string; widget_secret_enc: Buffer }>(
    `SELECT tenant_id, widget_secret_enc FROM app.tenant_channels WHERE widget_public_key = $1`,
    [publicKey],
  );
  const row = result.rows[0];
  if (!row?.widget_secret_enc) {
    throw new Error(`widgetSecretForKey: no channel for key ${publicKey.slice(0, 10)}…`);
  }
  return { tenantId: row.tenant_id, secret: decryptChannelSecret(row.widget_secret_enc) };
}

/** Mints the HS256 identity JWT a host backend would sign for the widget. */
export function mintIdentityToken(input: {
  secret: string;
  publicKey: string;
  customerRef: string;
  email?: string;
}): string {
  const b64 = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64(
    JSON.stringify({
      sub: input.customerRef,
      aud: input.publicKey,
      iat: now,
      exp: now + 3600,
      ...(input.email === undefined ? {} : { email: input.email }),
    }),
  );
  const signature = createHmac('sha256', input.secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/** Upserts a customer record so a verified widget identity has account facts. */
export async function ensureCustomer(
  tenantId: string,
  customer: {
    customerRef: string;
    email?: string;
    displayName?: string;
    planName?: string;
    amountPaidCents?: number;
    subscriptionStatus?: string;
  },
): Promise<void> {
  const c = await db();
  await c.query(
    `INSERT INTO app.customers
       (tenant_id, customer_ref, email, display_name, plan_name, subscription_status,
        amount_paid_cents, last_payment_at, usage_level, prior_refund_count,
        retention_offer_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() - interval '5 days', 'low', 0, 'none')
     ON CONFLICT (tenant_id, customer_ref) DO UPDATE SET
       email = EXCLUDED.email,
       plan_name = EXCLUDED.plan_name,
       subscription_status = EXCLUDED.subscription_status,
       amount_paid_cents = EXCLUDED.amount_paid_cents`,
    [
      tenantId,
      customer.customerRef,
      customer.email ?? null,
      customer.displayName ?? null,
      customer.planName ?? 'pro',
      customer.subscriptionStatus ?? 'active',
      customer.amountPaidCents ?? 9900,
    ],
  );
}

/** Forces an autonomy mode for a tenant (test harness writes directly). */
export async function setAutonomy(tenantId: string, actionType: string, mode: string): Promise<void> {
  const c = await db();
  await c.query(
    `INSERT INTO app.autonomy_settings (tenant_id, action_type, mode)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, action_type) DO UPDATE SET mode = EXCLUDED.mode, updated_at = now()`,
    [tenantId, actionType, mode],
  );
}

/** Tenant display name for a tenant id (for run/action lookups). */
export async function tenantNameForId(tenantId: string): Promise<string> {
  const c = await db();
  const result = await c.query<{ name: string }>(
    `SELECT name FROM app.tenants WHERE id = $1`,
    [tenantId],
  );
  const name = result.rows[0]?.name;
  if (!name) throw new Error(`tenantNameForId: no tenant ${tenantId}`);
  return name;
}

/** Citation count on the newest run for the tenant's newest ticket. */
export async function latestRunCitations(tenantName: string): Promise<number> {
  const c = await db();
  const result = await c.query<{ citations: unknown }>(
    `SELECT r.decision->'citations' AS citations
       FROM app.runs r
       JOIN app.tickets t ON t.id = r.ticket_id
       JOIN app.tenants tn ON tn.id = t.tenant_id
      WHERE tn.name = $1
      ORDER BY r.created_at DESC
      LIMIT 1`,
    [tenantName],
  );
  const citations = result.rows[0]?.citations;
  return Array.isArray(citations) ? citations.length : 0;
}

/** Newest proposed account action for the tenant, if any. */
export async function latestProposedAction(
  tenantName: string,
): Promise<{ type: string; amountCents: number | null; status: string } | null> {
  const c = await db();
  const result = await c.query<{ type: string; amount_cents: number | null; status: string }>(
    `SELECT a.type, a.amount_cents, a.status
       FROM app.actions a
       JOIN app.tenants tn ON tn.id = a.tenant_id
      WHERE tn.name = $1
      ORDER BY a.created_at DESC
      LIMIT 1`,
    [tenantName],
  );
  const row = result.rows[0];
  return row ? { type: row.type, amountCents: row.amount_cents, status: row.status } : null;
}

/** Inserts a pending_approval outbound reply for a ticket; returns its id. */
export async function insertHeldReply(
  tenantName: string,
  ticketId: string,
  body: string,
): Promise<string> {
  const c = await db();
  const result = await c.query<{ id: string }>(
    `INSERT INTO app.outbound_messages (tenant_id, ticket_id, channel, body, status)
     SELECT t.tenant_id, t.id, 'widget', $3, 'pending_approval'
       FROM app.tickets t JOIN app.tenants tn ON tn.id = t.tenant_id
      WHERE t.id = $2 AND tn.name = $1
     RETURNING id`,
    [tenantName, ticketId, body],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error(`insertHeldReply: no ticket ${ticketId} for ${tenantName}`);
  return id;
}

export async function deleteOutboundMessage(id: string): Promise<void> {
  const c = await db();
  await c.query(`DELETE FROM app.outbound_messages WHERE id = $1`, [id]);
}

/** Encrypts a channel secret in the same AES-256-GCM layout as channels.ts. */
function encryptChannelSecret(plaintext: string): Buffer {
  const keyB64 = process.env.APP_ENCRYPTION_KEY;
  if (!keyB64) throw new Error('APP_ENCRYPTION_KEY is required for e2e helpers.');
  const key = Buffer.from(keyB64, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export interface EmbedTenant {
  tenantId: string;
  tenantName: string;
  publicKey: string;
  widgetSecret: string;
}

const EMBED_POLICY_RULES = [
  { priority: 100, conditions: [{ field: 'actionType', operator: 'eq', value: 'refund' }, { field: 'usageLevel', operator: 'eq', value: 'high' }], outcome: 'deny', retentionOffers: [], sourceLine: 'Refunds are not available when account usage is high.' },
  { priority: 90, conditions: [{ field: 'actionType', operator: 'eq', value: 'refund' }, { field: 'daysSincePayment', operator: 'gt', value: 14 }], outcome: 'deny', retentionOffers: [], sourceLine: 'Refund requests must be made within 14 days of payment.' },
  { priority: 70, conditions: [{ field: 'actionType', operator: 'eq', value: 'refund' }, { field: 'daysSincePayment', operator: 'lte', value: 14 }], outcome: 'allow', retentionOffers: [], sourceLine: 'Refund requests must be made within 14 days of payment.' },
  { priority: -1, conditions: [], outcome: 'needs_human', retentionOffers: [], sourceLine: 'Requests not covered by this policy require human review.' },
];

/**
 * Creates a complete live workspace for widget-embed e2e: tenant, owner
 * membership, widget channel (key + encrypted secret + allowed origins),
 * auto_send_answers on, an active policy, and one customer. Docs are added
 * separately by running `pnpm docs:ingest` against the same database.
 */
export async function createEmbedTenant(input: {
  name: string;
  ownerUserId: string;
  ownerEmail: string;
  allowedOrigins: string[];
}): Promise<EmbedTenant> {
  const c = await db();
  const tenantName = `${input.name} ${Date.now()}`;
  const tenant = await c.query<{ id: string }>(
    `INSERT INTO app.tenants (name, plan, launch_status) VALUES ($1, 'launch', 'live') RETURNING id`,
    [tenantName],
  );
  const tenantId = tenant.rows[0]?.id;
  if (!tenantId) throw new Error('createEmbedTenant: tenant insert failed');

  await c.query(
    `INSERT INTO app.tenant_members (tenant_id, user_id, email, role) VALUES ($1, $2, $3, 'owner')`,
    [tenantId, input.ownerUserId, input.ownerEmail],
  );

  const publicKey = `wk_${randomBytes(18).toString('base64url').slice(0, 24)}`;
  const widgetSecret = randomBytes(32).toString('base64url');
  const inboundToken = randomBytes(24).toString('base64url');
  const inboundSecret = randomBytes(24).toString('base64url');
  await c.query(
    `INSERT INTO app.tenant_channels
       (tenant_id, widget_public_key, widget_secret_hash, widget_secret_enc,
        allowed_origins, inbound_email_token, inbound_email_secret_hash,
        auto_send_answers, settings)
     VALUES ($1, $2, $3, $4, $5, $6, $7, true, '{}'::jsonb)`,
    [
      tenantId,
      publicKey,
      createHash('sha256').update(widgetSecret).digest(),
      encryptChannelSecret(widgetSecret),
      input.allowedOrigins,
      inboundToken,
      createHash('sha256').update(inboundSecret).digest(),
    ],
  );

  const policy = await c.query<{ id: string }>(
    `INSERT INTO app.policies (tenant_id, version, status) VALUES ($1, 1, 'active') RETURNING id`,
    [tenantId],
  );
  const policyId = policy.rows[0]?.id;
  if (!policyId) throw new Error('createEmbedTenant: policy insert failed');
  for (const rule of EMBED_POLICY_RULES) {
    await c.query(
      `INSERT INTO app.policy_rules (policy_id, priority, conditions, outcome, retention_offers, source_line)
       VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)`,
      [
        policyId,
        rule.priority,
        JSON.stringify(rule.conditions),
        rule.outcome,
        JSON.stringify(rule.retentionOffers),
        rule.sourceLine,
      ],
    );
  }

  await ensureCustomer(tenantId, {
    customerRef: 'embed-verified',
    email: 'embed-verified@example.com',
    displayName: 'Embed Verified Customer',
    planName: 'pro',
    amountPaidCents: 9900,
  });
  await setAutonomy(tenantId, 'refund', 'approve');

  return { tenantId, tenantName, publicKey, widgetSecret };
}

/** Removes a tenant and everything cascading from it (e2e cleanup). */
export async function deleteTenant(tenantId: string): Promise<void> {
  const c = await db();
  await c.query(`DELETE FROM app.tenants WHERE id = $1`, [tenantId]);
}

/** Waits until predicate returns true or timeout (worker runs are async). */
export async function waitFor<T>(
  fn: () => Promise<T | null | false>,
  timeoutMs = 60_000,
  intervalMs = 2_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end();
    client = null;
  }
}
