import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { jwtVerify } from 'jose';
import { z } from 'zod';
import { TenantIdSchema } from '@support-agent/core';
import { withSystemClient, withTenant } from './pool.ts';

export const CHANNEL_SETTINGS_SCHEMA = z.object({
  from_address: z.string().email().optional(),
  email_identity_allows_actions: z.boolean().optional(),
  handoff_acknowledgement: z.boolean().optional(),
  daily_cost_cap_micro_dollars: z.number().int().positive().optional(),
  auto_send_min_confidence: z.number().min(0).max(1).optional(),
  widget_theme_color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  widget_title: z.string().min(1).max(60).optional(),
  widget_welcome_message: z.string().min(1).max(300).optional(),
}).passthrough();
export type ChannelSettings = z.infer<typeof CHANNEL_SETTINGS_SCHEMA>;

const WidgetChannelRowSchema = z.object({
  tenant_id: z.string().uuid(),
  allowed_origins: z.array(z.string()),
  widget_secret_enc: z.instanceof(Buffer).nullable(),
  settings: CHANNEL_SETTINGS_SCHEMA,
});

const InboundChannelRowSchema = z.object({
  tenant_id: z.string().uuid(),
  inbound_email_secret_hash: z.instanceof(Buffer).nullable(),
  settings: CHANNEL_SETTINGS_SCHEMA,
  from_name: z.string().nullable(),
  reply_to_domain: z.string().nullable(),
});

export interface ResolvedWidgetChannel {
  tenantId: string;
  allowedOrigins: string[];
  secretEnc: Buffer | null;
  settings: ChannelSettings;
}

export interface ResolvedInboundChannel {
  tenantId: string;
  secretHash: Buffer | null;
  settings: ChannelSettings;
  fromName: string | null;
  replyToDomain: string | null;
}

export async function resolveWidgetChannel(publicKey: string): Promise<ResolvedWidgetChannel | null> {
  const key = z.string().regex(/^wk_[A-Za-z0-9_-]{24}$/).parse(publicKey);
  return withSystemClient(async client => {
    const result = await client.query(
      'SELECT tenant_id, allowed_origins, widget_secret_enc, settings FROM app.resolve_widget_key($1)',
      [key],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    const parsed = WidgetChannelRowSchema.parse(row);
    return {
      tenantId: TenantIdSchema.parse(parsed.tenant_id),
      allowedOrigins: parsed.allowed_origins,
      secretEnc: parsed.widget_secret_enc,
      settings: parsed.settings,
    };
  });
}

export async function resolveInboundChannel(token: string): Promise<ResolvedInboundChannel | null> {
  const valid = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(token);
  return withSystemClient(async client => {
    const result = await client.query(
      `SELECT tenant_id, inbound_email_secret_hash, settings, from_name, reply_to_domain
       FROM app.resolve_inbound_token($1)`,
      [valid],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    const parsed = InboundChannelRowSchema.parse(row);
    return {
      tenantId: TenantIdSchema.parse(parsed.tenant_id),
      secretHash: parsed.inbound_email_secret_hash,
      settings: parsed.settings,
      fromName: parsed.from_name,
      replyToDomain: parsed.reply_to_domain,
    };
  });
}

function encryptionKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) {
    throw new Error('APP_ENCRYPTION_KEY is not configured.');
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded.');
  }
  return key;
}

export function encryptSecret(plaintext: Buffer, key: Buffer = encryptionKey()): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function decryptSecret(blob: Buffer, key: Buffer = encryptionKey()): Buffer {
  const iv = blob.subarray(0, 12);
  const tag = blob.subarray(12, 28);
  const data = blob.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

export interface InitChannelOptions {
  tenantId: string;
  origins?: readonly string[];
  fromAddress?: string;
  fromName?: string;
  replyToDomain?: string;
  notifyEmail?: string;
  tenantTransaction?: typeof withTenant;
}

export interface InitializedChannel {
  publicKey: string;
  inboundToken: string;
  inboundSecret: string;
  widgetSecret: string;
}

export async function initTenantChannel(options: InitChannelOptions): Promise<InitializedChannel> {
  const tenantId = TenantIdSchema.parse(options.tenantId);
  const publicKey = `wk_${randomBytes(18).toString('base64url').slice(0, 24)}`;
  const inboundToken = randomBytes(24).toString('base64url');
  const inboundSecret = randomBytes(24).toString('base64url');
  const widgetSecret = randomBytes(32).toString('base64url');
  const settings: Record<string, unknown> = {};
  if (options.fromAddress) {
    settings.from_address = z.string().email().parse(options.fromAddress);
  }
  const transaction = options.tenantTransaction ?? withTenant;
  await transaction(tenantId, async client => {
    const existing = await client.query<{
      from_name: string | null;
      reply_to_domain: string | null;
      notify_email: string | null;
      settings: unknown;
    }>(
      `SELECT from_name, reply_to_domain, notify_email, settings
       FROM app.tenant_channels WHERE tenant_id = $1`,
      [tenantId],
    );
    const prior = existing.rows[0];
    const priorSettings = CHANNEL_SETTINGS_SCHEMA.parse(prior?.settings ?? {});
    const mergedSettings = { ...priorSettings, ...settings };
    await client.query(
      `INSERT INTO app.tenant_channels
         (tenant_id, widget_public_key, widget_secret_hash, widget_secret_enc,
          allowed_origins, inbound_email_token, inbound_email_secret_hash,
          from_name, reply_to_domain, notify_email, settings)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
       ON CONFLICT (tenant_id) DO UPDATE SET
         widget_public_key = EXCLUDED.widget_public_key,
         widget_secret_hash = EXCLUDED.widget_secret_hash,
         widget_secret_enc = EXCLUDED.widget_secret_enc,
         allowed_origins = EXCLUDED.allowed_origins,
         inbound_email_token = EXCLUDED.inbound_email_token,
         inbound_email_secret_hash = EXCLUDED.inbound_email_secret_hash,
         from_name = EXCLUDED.from_name,
         reply_to_domain = EXCLUDED.reply_to_domain,
         notify_email = EXCLUDED.notify_email,
         settings = EXCLUDED.settings,
         updated_at = now()`,
      [
        tenantId,
        publicKey,
        createHash('sha256').update(widgetSecret).digest(),
        encryptSecret(Buffer.from(widgetSecret, 'utf8')),
        [...(options.origins ?? [])],
        inboundToken,
        createHash('sha256').update(inboundSecret).digest(),
        options.fromName ?? prior?.from_name ?? null,
        options.replyToDomain ?? prior?.reply_to_domain ?? null,
        options.notifyEmail ?? prior?.notify_email ?? null,
        JSON.stringify(mergedSettings),
      ],
    );
  });
  return { publicKey, inboundToken, inboundSecret, widgetSecret };
}

export async function rotateWidgetSecret(tenantId: string): Promise<string> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const widgetSecret = randomBytes(32).toString('base64url');
  await withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.tenant_channels
       SET widget_secret_hash = $2, widget_secret_enc = $3, updated_at = now()
       WHERE tenant_id = $1`,
      [
        validTenant,
        createHash('sha256').update(widgetSecret).digest(),
        encryptSecret(Buffer.from(widgetSecret, 'utf8')),
      ],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error('Tenant channels are not initialized.');
    }
  });
  return widgetSecret;
}

export async function rotateInboundSecret(tenantId: string): Promise<string> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const inboundSecret = randomBytes(24).toString('base64url');
  await withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.tenant_channels
       SET inbound_email_secret_hash = $2, updated_at = now()
       WHERE tenant_id = $1`,
      [validTenant, createHash('sha256').update(inboundSecret).digest()],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new Error('Tenant channels are not initialized.');
    }
  });
  return inboundSecret;
}

// --- Widget session tokens (HMAC-signed, no personal data) ---

export interface WidgetSessionClaims {
  tenantId: string;
  sessionId: string;
  verified: boolean;
  expiresAt: number;
  publicKey?: string;
  customerRef?: string;
  email?: string;
}

function sessionSecret(): string {
  const secret = process.env.WIDGET_SESSION_SECRET;
  if (!secret) {
    throw new Error('WIDGET_SESSION_SECRET is not configured.');
  }
  return secret;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createWidgetSessionToken(
  claims: Omit<WidgetSessionClaims, 'expiresAt'>,
  ttlMs = 2 * 60 * 60 * 1000,
  secret: string = sessionSecret(),
  now: number = Date.now(),
): { token: string; expiresAt: number } {
  const expiresAt = now + ttlMs;
  const payload = b64url(JSON.stringify({
    t: claims.tenantId,
    s: claims.sessionId,
    v: claims.verified,
    e: expiresAt,
    ...(claims.publicKey === undefined ? {} : { k: claims.publicKey }),
    ...(claims.customerRef === undefined ? {} : { r: claims.customerRef }),
    ...(claims.email === undefined ? {} : { m: claims.email }),
  }));
  return { token: `v1.${payload}.${sign(payload, secret)}`, expiresAt };
}

export function verifyWidgetSessionToken(
  token: string,
  secret: string = sessionSecret(),
  now: number = Date.now(),
): WidgetSessionClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    return null;
  }
  const payload = parts[1] ?? '';
  const signature = parts[2] ?? '';
  const expected = sign(payload, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const claims = z.object({
    t: z.string().uuid(),
    s: z.string().min(1).max(128),
    v: z.boolean(),
    e: z.number().int().positive(),
    k: z.string().max(200).optional(),
    r: z.string().min(1).max(200).optional(),
    m: z.string().max(320).optional(),
  }).safeParse(parsed);
  if (!claims.success || claims.data.e <= now) {
    return null;
  }
  return {
    tenantId: claims.data.t,
    sessionId: claims.data.s,
    verified: claims.data.v,
    expiresAt: claims.data.e,
    ...(claims.data.k === undefined ? {} : { publicKey: claims.data.k }),
    ...(claims.data.r === undefined ? {} : { customerRef: claims.data.r }),
    ...(claims.data.m === undefined ? {} : { email: claims.data.m }),
  };
}

// --- Verified customer identity (HS256 JWT from the host backend) ---

export interface VerifiedIdentity {
  customerRef: string;
  email?: string;
}

export async function verifyIdentityToken(
  token: string,
  publicKey: string,
  secretEnc: Buffer,
): Promise<VerifiedIdentity | null> {
  try {
    const secret = decryptSecret(secretEnc);
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ['HS256'],
      audience: publicKey,
      clockTolerance: 60,
      maxTokenAge: '24h',
    });
    const sub = typeof payload.sub === 'string' && payload.sub.length > 0
      ? payload.sub
      : null;
    if (!sub) {
      return null;
    }
    const email = typeof payload.email === 'string' && payload.email.length > 0
      ? payload.email
      : undefined;
    return { customerRef: sub, email };
  } catch {
    return null;
  }
}

// --- Tickets and messages ---

export interface CreateTicketInput {
  tenantId: string;
  channel: 'widget' | 'email' | 'api' | 'dashboard';
  customerRef: string;
  customerEmail: string;
  subject: string;
  externalThreadId?: string | null;
  identityVerified?: boolean;
  emailMatched?: boolean;
}

export interface TicketRecord {
  id: string;
  tenantId: string;
  status: string;
  channel: string;
  identityVerified: boolean;
  emailMatched: boolean;
  customerEmail: string;
  subject: string;
}

export async function createTicket(input: CreateTicketInput): Promise<TicketRecord> {
  const tenantId = TenantIdSchema.parse(input.tenantId);
  return withTenant(tenantId, async client => {
    const result = await client.query<{
      id: string;
      status: string;
      customer_email: string;
      subject: string;
    }>(
      `INSERT INTO app.tickets
         (tenant_id, customer_ref, customer_email, subject, channel,
          identity_verified, email_matched, external_thread_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, status, customer_email, subject`,
      [
        tenantId,
        input.customerRef,
        input.customerEmail,
        input.subject.slice(0, 200),
        input.channel,
        input.identityVerified ?? false,
        input.emailMatched ?? false,
        input.externalThreadId ?? null,
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Ticket insert returned no row.');
    }
    return {
      id: row.id,
      tenantId,
      status: row.status,
      channel: input.channel,
      identityVerified: input.identityVerified ?? false,
      emailMatched: input.emailMatched ?? false,
      customerEmail: row.customer_email,
      subject: row.subject,
    };
  });
}

export async function findTicketByThread(
  tenantId: string,
  channel: 'widget' | 'email',
  threadId: string,
): Promise<TicketRecord | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      status: string;
      channel: string;
      identity_verified: boolean;
      email_matched: boolean;
      customer_email: string;
      subject: string;
    }>(
      `SELECT id, status, channel, identity_verified, email_matched,
              customer_email, subject
       FROM app.tickets
       WHERE tenant_id = $1 AND channel = $2 AND external_thread_id = $3`,
      [validTenant, channel, threadId],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          tenantId: validTenant,
          status: row.status,
          channel: row.channel,
          identityVerified: row.identity_verified,
          emailMatched: row.email_matched,
          customerEmail: row.customer_email,
          subject: row.subject,
        }
      : null;
  });
}

export async function findTicketById(
  tenantId: string,
  ticketId: string,
): Promise<TicketRecord | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      status: string;
      channel: string;
      identity_verified: boolean;
      email_matched: boolean;
      customer_email: string;
      subject: string;
    }>(
      `SELECT id, status, channel, identity_verified, email_matched,
              customer_email, subject
       FROM app.tickets WHERE id = $1 AND tenant_id = $2`,
      [ticketId, validTenant],
    );
    const row = result.rows[0];
    return row
      ? {
          id: row.id,
          tenantId: validTenant,
          status: row.status,
          channel: row.channel,
          identityVerified: row.identity_verified,
          emailMatched: row.email_matched,
          customerEmail: row.customer_email,
          subject: row.subject,
        }
      : null;
  });
}

export async function findCustomerByEmail(
  tenantId: string,
  email: string,
): Promise<{ customerRef: string } | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const normalized = email.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 320) {
    return null;
  }
  return withTenant(validTenant, async client => {
    const result = await client.query<{ customer_ref: string }>(
      `SELECT customer_ref FROM app.customers
       WHERE tenant_id = $1 AND lower(email) = $2
       ORDER BY customer_ref LIMIT 1`,
      [validTenant, normalized],
    );
    const row = result.rows[0];
    return row ? { customerRef: row.customer_ref } : null;
  });
}

export interface AppendMessageInput {
  tenantId: string;
  ticketId: string;
  role: 'customer' | 'agent' | 'human';
  body: string;
  direction?: 'inbound' | 'outbound' | 'internal';
  externalMessageId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function appendMessage(input: AppendMessageInput): Promise<string> {
  const tenantId = TenantIdSchema.parse(input.tenantId);
  return withTenant(tenantId, async client => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO app.messages
         (tenant_id, ticket_id, role, body, direction, external_message_id, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (tenant_id, external_message_id) WHERE external_message_id IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [
        tenantId,
        input.ticketId,
        input.role,
        input.body,
        input.direction ?? 'inbound',
        input.externalMessageId ?? null,
        JSON.stringify(input.metadata ?? {}),
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Message insert conflicted on external_message_id.');
    }
    return row.id;
  });
}

export async function messageExistsByExternalId(
  tenantId: string,
  externalMessageId: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ id: string }>(
      `SELECT id FROM app.messages
       WHERE tenant_id = $1 AND external_message_id = $2 LIMIT 1`,
      [validTenant, externalMessageId],
    );
    return result.rows.length > 0;
  });
}

// --- Jobs ---

export type JobKind = 'run_ticket' | 'send_message' | 'ingest_docs';

export async function enqueueJob(
  tenantId: string,
  kind: JobKind,
  payload: Record<string, unknown>,
  ticketId: string | null = null,
  runAfter?: Date,
): Promise<string | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO app.jobs (tenant_id, kind, ticket_id, payload, run_after)
       VALUES ($1, $2, $3, $4::jsonb, COALESCE($5, now()))
       ON CONFLICT (ticket_id) WHERE kind = 'run_ticket' AND status IN ('queued','running')
       DO NOTHING
       RETURNING id`,
      [validTenant, kind, ticketId, JSON.stringify(payload), runAfter ?? null],
    );
    return result.rows[0]?.id ?? null;
  });
}

export interface ClaimedJob {
  jobId: string;
  tenantId: string;
  ticketId: string | null;
  kind: JobKind;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
}

export async function claimNextJob(workerId: string): Promise<ClaimedJob | null> {
  return withSystemClient(async client => {
    const result = await client.query<{
      job_id: string;
      tenant_id: string;
      ticket_id: string | null;
      kind: JobKind;
      payload: Record<string, unknown>;
      attempts: number;
      max_attempts: number;
    }>(
      `SELECT claimed.job_id, claimed.tenant_id, claimed.ticket_id, claimed.kind,
              claimed.payload, claimed.attempts, claimed.max_attempts
       FROM app.claim_next_job($1) AS claimed`,
      [workerId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      jobId: row.job_id,
      tenantId: TenantIdSchema.parse(row.tenant_id),
      ticketId: row.ticket_id,
      kind: row.kind,
      payload: row.payload,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
    };
  });
}

export async function requeueJob(
  tenantId: string,
  jobId: string,
  runAfter: Date,
  lastError?: string,
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  await withTenant(validTenant, async client => {
    await client.query(
      `UPDATE app.jobs
       SET status = 'queued', locked_at = NULL, locked_by = NULL,
           run_after = $3, last_error = COALESCE($4, last_error)
       WHERE id = $1 AND tenant_id = $2 AND status = 'running'`,
      [jobId, validTenant, runAfter, lastError ?? null],
    );
  });
}

export async function finishJob(
  tenantId: string,
  jobId: string,
  outcome: 'done' | 'failed',
  error?: string,
  runAfter?: Date,
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  await withTenant(validTenant, async client => {
    await client.query(
      `UPDATE app.jobs
       SET status = $3,
           last_error = $4,
           finished_at = CASE WHEN $3 = 'done' THEN now() ELSE finished_at END,
           run_after = COALESCE($5, run_after)
       WHERE id = $1 AND tenant_id = $2 AND status = 'running'`,
      [jobId, validTenant, outcome, error ?? null, runAfter ?? null],
    );
  });
}

// --- Outbound messages ---

export interface OutboundMessageRecord {
  id: string;
  ticketId: string;
  channel: 'widget' | 'email';
  status: string;
}

export async function createOutboundMessage(input: {
  tenantId: string;
  ticketId: string;
  runId?: string | null;
  channel: 'widget' | 'email';
  toAddress?: string | null;
  subject?: string | null;
  body: string;
  status?: 'pending_approval' | 'approved';
  inReplyTo?: string | null;
  references?: readonly string[];
}): Promise<OutboundMessageRecord> {
  const tenantId = TenantIdSchema.parse(input.tenantId);
  return withTenant(tenantId, async client => {
    const result = await client.query<{ id: string; status: string }>(
      `INSERT INTO app.outbound_messages
         (tenant_id, ticket_id, run_id, channel, to_address, subject, body,
          status, in_reply_to, "references")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, status`,
      [
        tenantId,
        input.ticketId,
        input.runId ?? null,
        input.channel,
        input.toAddress ?? null,
        input.subject ?? null,
        input.body.slice(0, 10000),
        input.status ?? 'pending_approval',
        input.inReplyTo ?? null,
        [...(input.references ?? [])],
      ],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error('Outbound message insert returned no row.');
    }
    return { id: row.id, ticketId: input.ticketId, channel: input.channel, status: row.status };
  });
}

export interface SentOutboundMessage {
  id: string;
  body: string;
  createdAt: string;
}

export interface OutboundMessageDetails {
  id: string;
  ticketId: string;
  runId: string | null;
  channel: 'widget' | 'email';
  toAddress: string | null;
  subject: string | null;
  body: string;
  status: string;
  inReplyTo: string | null;
  references: string[];
}

export async function getOutboundMessage(
  tenantId: string,
  outboundId: string,
): Promise<OutboundMessageDetails | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      ticket_id: string;
      run_id: string | null;
      channel: 'widget' | 'email';
      to_address: string | null;
      subject: string | null;
      body: string;
      status: string;
      in_reply_to: string | null;
      references: string[] | null;
    }>(
      `SELECT id, ticket_id, run_id, channel, to_address, subject, body, status,
              in_reply_to, "references"
       FROM app.outbound_messages WHERE id = $1 AND tenant_id = $2`,
      [outboundId, validTenant],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      ticketId: row.ticket_id,
      runId: row.run_id,
      channel: row.channel,
      toAddress: row.to_address,
      subject: row.subject,
      body: row.body,
      status: row.status,
      inReplyTo: row.in_reply_to,
      references: row.references ?? [],
    };
  });
}

export async function markOutboundSent(
  tenantId: string,
  outboundId: string,
  providerMessageId: string | null,
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  await withTenant(validTenant, async client => {
    await client.query(
      `UPDATE app.outbound_messages
       SET status = 'sent', sent_at = now(), provider_message_id = $3, error = NULL
       WHERE id = $1 AND tenant_id = $2 AND status IN ('approved', 'pending_approval')`,
      [outboundId, validTenant, providerMessageId],
    );
  });
}

export async function markOutboundFailed(
  tenantId: string,
  outboundId: string,
  error: string,
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  await withTenant(validTenant, async client => {
    await client.query(
      `UPDATE app.outbound_messages
       SET status = 'failed', error = $3
       WHERE id = $1 AND tenant_id = $2 AND status IN ('approved', 'pending_approval')`,
      [outboundId, validTenant, error.slice(0, 500)],
    );
  });
}

export async function approveOutboundMessage(
  tenantId: string,
  outboundId: string,
  approvedBy: string | null,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.outbound_messages
       SET status = 'approved', approved_by = $3, approved_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = 'pending_approval'
       RETURNING id`,
      [outboundId, validTenant, approvedBy],
    );
    return result.rows.length > 0;
  });
}

export async function getLastOutboundSentAt(
  tenantId: string,
  ticketId: string,
): Promise<Date | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ sent_at: Date }>(
      `SELECT sent_at FROM app.outbound_messages
       WHERE tenant_id = $1 AND ticket_id = $2 AND status = 'sent'
       ORDER BY sent_at DESC LIMIT 1`,
      [validTenant, ticketId],
    );
    return result.rows[0]?.sent_at ?? null;
  });
}

export async function listSentOutboundForTicket(
  tenantId: string,
  ticketId: string,
  afterId?: string,
): Promise<SentOutboundMessage[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    // Cursor is (created_at, id) of the `after` message — ids are random
    // UUIDs, so comparing them directly would skip or repeat messages.
    const result = await client.query<{ id: string; body: string; created_at: Date }>(
      `SELECT o.id, o.body, o.created_at FROM app.outbound_messages o
       WHERE o.tenant_id = $1 AND o.ticket_id = $2 AND o.status = 'sent'
         AND ($3::uuid IS NULL OR (o.created_at, o.id) > (
           SELECT p.created_at, p.id FROM app.outbound_messages p
           WHERE p.id = $3 AND p.tenant_id = $1 AND p.ticket_id = $2))
       ORDER BY o.created_at ASC, o.id ASC LIMIT 50`,
      [validTenant, ticketId, afterId ?? null],
    );
    return result.rows.map(row => ({
      id: row.id,
      body: row.body,
      createdAt: row.created_at.toISOString(),
    }));
  });
}

export interface WidgetTicketState {
  status: string;
  agentBusy: boolean;
}

export async function getWidgetTicketState(
  tenantId: string,
  ticketId: string,
): Promise<WidgetTicketState | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ status: string; agent_busy: boolean }>(
      `SELECT t.status,
              EXISTS (
                SELECT 1 FROM app.jobs j
                WHERE j.tenant_id = t.tenant_id AND j.ticket_id = t.id
                  AND j.kind = 'run_ticket' AND j.status IN ('queued', 'running')
              ) AS agent_busy
       FROM app.tickets t
       WHERE t.id = $1 AND t.tenant_id = $2`,
      [ticketId, validTenant],
    );
    const row = result.rows[0];
    return row ? { status: row.status, agentBusy: row.agent_busy } : null;
  });
}

export async function getTicketState(
  tenantId: string,
  ticketId: string,
): Promise<{ status: string; hasPendingReply: boolean } | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const ticket = await client.query<{ status: string }>(
      'SELECT status FROM app.tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, validTenant],
    );
    const row = ticket.rows[0];
    if (!row) {
      return null;
    }
    const pending = await client.query<{ id: string }>(
      `SELECT id FROM app.outbound_messages
       WHERE tenant_id = $1 AND ticket_id = $2 AND status = 'pending_approval' LIMIT 1`,
      [validTenant, ticketId],
    );
    return { status: row.status, hasPendingReply: pending.rows.length > 0 };
  });
}

export interface TenantChannelConfig {
  autoSendAnswers: boolean;
  notifyEmail: string | null;
  fromName: string | null;
  replyToDomain: string | null;
  fromAddress: string | null;
  inboundEmailToken: string | null;
  dailyCostCapMicro: number | null;
  handoffAcknowledgement: boolean;
  emailIdentityAllowsActions: boolean;
  autoSendMinConfidence: number;
  widgetThemeColor: string | null;
  widgetTitle: string | null;
  widgetWelcomeMessage: string | null;
}

export async function getTenantChannelConfig(
  tenantId: string,
): Promise<TenantChannelConfig | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      auto_send_answers: boolean;
      notify_email: string | null;
      from_name: string | null;
      reply_to_domain: string | null;
      inbound_email_token: string;
      settings: unknown;
    }>(
      `SELECT auto_send_answers, notify_email, from_name, reply_to_domain,
              inbound_email_token, settings
       FROM app.tenant_channels WHERE tenant_id = $1`,
      [validTenant],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    const settings = CHANNEL_SETTINGS_SCHEMA.parse(row.settings ?? {});
    return {
      autoSendAnswers: row.auto_send_answers,
      notifyEmail: row.notify_email,
      fromName: row.from_name,
      replyToDomain: row.reply_to_domain,
      fromAddress: settings.from_address ?? null,
      inboundEmailToken: row.inbound_email_token,
      dailyCostCapMicro: settings.daily_cost_cap_micro_dollars ?? null,
      handoffAcknowledgement: settings.handoff_acknowledgement === true,
      emailIdentityAllowsActions: settings.email_identity_allows_actions === true,
      autoSendMinConfidence: settings.auto_send_min_confidence ?? 0.8,
      widgetThemeColor: settings.widget_theme_color ?? null,
      widgetTitle: settings.widget_title ?? null,
      widgetWelcomeMessage: settings.widget_welcome_message ?? null,
    };
  });
}

export async function updateTicketStatus(
  tenantId: string,
  ticketId: string,
  status: 'open' | 'waiting_approval' | 'answered' | 'resolved' | 'handed_off',
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  await withTenant(validTenant, async client => {
    await client.query(
      `UPDATE app.tickets SET status = $3
       WHERE id = $1 AND tenant_id = $2 AND status <> 'resolved'`,
      [ticketId, validTenant, status],
    );
  });
}

export async function ticketHasPendingAction(
  tenantId: string,
  ticketId: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ id: string }>(
      `SELECT id FROM app.actions
       WHERE tenant_id = $1 AND ticket_id = $2
         AND status IN ('proposed', 'approved', 'executing')
       LIMIT 1`,
      [validTenant, ticketId],
    );
    return result.rows.length > 0;
  });
}

export async function getLastInboundExternalMessageId(
  tenantId: string,
  ticketId: string,
): Promise<string | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ external_message_id: string }>(
      `SELECT external_message_id FROM app.messages
       WHERE tenant_id = $1 AND ticket_id = $2 AND direction = 'inbound'
         AND external_message_id IS NOT NULL
       ORDER BY created_at DESC LIMIT 1`,
      [validTenant, ticketId],
    );
    return result.rows[0]?.external_message_id ?? null;
  });
}

export async function getChannelSettings(
  tenantId: string,
): Promise<ChannelSettings> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ settings: unknown }>(
      'SELECT settings FROM app.tenant_channels WHERE tenant_id = $1',
      [validTenant],
    );
    const row = result.rows[0];
    return row ? CHANNEL_SETTINGS_SCHEMA.parse(row.settings) : {};
  });
}

// --- Daily cost cap ---

export async function dailyModelSpendMicro(tenantId: string): Promise<number> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(cost_micro_dollars), 0)::text AS total
       FROM app.runs
       WHERE tenant_id = $1 AND created_at >= date_trunc('day', now())`,
      [validTenant],
    );
    return Number(result.rows[0]?.total ?? '0');
  });
}
