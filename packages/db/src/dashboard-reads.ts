import { z } from 'zod';
import {
  ActionStatusSchema,
  ActionTypeSchema,
  TicketStatusSchema,
  TicketTagSchema,
  TenantIdSchema,
} from '@support-agent/core';
import { withTenant } from './pool.ts';
import { createOutboundMessage, enqueueJob, getTenantChannelConfig, type TenantChannelConfig } from './channels.ts';

const iso = z.union([z.string(), z.date()]);
function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

// --- Tickets ---

export const TicketListItemSchema = z.object({
  id: z.string().uuid(),
  subject: z.string(),
  status: TicketStatusSchema,
  tag: TicketTagSchema,
  channel: z.string(),
  customerRef: z.string(),
  customerEmail: z.string(),
  customerDisplayName: z.string().nullable(),
  createdAt: z.string(),
  lastActivityAt: z.string(),
});
export type TicketListItem = z.infer<typeof TicketListItemSchema>;

export interface TicketListFilter {
  status?: string;
  tag?: string;
  channel?: string;
  q?: string;
  cursor?: string;
}

const TicketRowSchema = z.object({
  id: z.string().uuid(),
  subject: z.string(),
  status: TicketStatusSchema,
  tag: TicketTagSchema,
  channel: z.string(),
  customer_ref: z.string(),
  customer_email: z.string(),
  display_name: z.string().nullable(),
  created_at: iso,
  last_activity_at: iso,
});

export async function listTickets(
  tenantId: string,
  filter: TicketListFilter = {},
  limit = 25,
): Promise<{ items: TicketListItem[]; nextCursor: string | null }> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const pageSize = Math.min(Math.max(limit, 1), 100);
  const status = TicketStatusSchema.optional().parse(filter.status);
  const tag = TicketTagSchema.optional().parse(filter.tag);
  const channel = z.enum(['widget', 'email', 'api', 'dashboard']).optional().parse(filter.channel);
  const q = z.string().max(200).optional().parse(filter.q);
  const cursor = filter.cursor
    ? z.object({ createdAt: z.string().datetime(), id: z.string().uuid() }).parse(
        JSON.parse(Buffer.from(filter.cursor, 'base64url').toString('utf8')),
      )
    : null;
  return withTenant(validTenant, async client => {
    const result = await client.query<z.infer<typeof TicketRowSchema>>(
      `SELECT t.id, t.subject, t.status, t.tag, t.channel, t.customer_ref,
              t.customer_email, c.display_name, t.created_at,
              GREATEST(t.created_at, COALESCE(MAX(m.created_at), t.created_at)) AS last_activity_at
       FROM app.tickets t
       LEFT JOIN app.customers c
         ON c.tenant_id = t.tenant_id AND c.customer_ref = t.customer_ref
       LEFT JOIN app.messages m ON m.ticket_id = t.id AND m.tenant_id = t.tenant_id
       WHERE t.tenant_id = $1
         AND ($2::text IS NULL OR t.status = $2)
         AND ($3::text IS NULL OR t.tag = $3)
         AND ($4::text IS NULL OR t.channel = $4)
         AND ($5::text IS NULL OR t.subject ILIKE '%' || $5 || '%'
              OR t.customer_email ILIKE '%' || $5 || '%'
              OR t.customer_ref ILIKE '%' || $5 || '%'
              OR c.display_name ILIKE '%' || $5 || '%')
         AND ($6::timestamptz IS NULL OR (t.created_at, t.id) < ($6::timestamptz, $7::uuid))
       GROUP BY t.id, c.display_name
       ORDER BY t.created_at DESC, t.id DESC
       LIMIT $8`,
      [
        validTenant,
        status ?? null,
        tag ?? null,
        channel ?? null,
        q ?? null,
        cursor?.createdAt ?? null,
        cursor?.id ?? null,
        pageSize + 1,
      ],
    );
    const rows = result.rows.slice(0, pageSize);
    const last = rows[rows.length - 1];
    const nextCursor =
      result.rows.length > pageSize && last
        ? Buffer.from(
            JSON.stringify({ createdAt: toIso(last.created_at), id: last.id }),
          ).toString('base64url')
        : null;
    return {
      items: rows.map(row =>
        TicketListItemSchema.parse({
          id: row.id,
          subject: row.subject,
          status: row.status,
          tag: row.tag,
          channel: row.channel,
          customerRef: row.customer_ref,
          customerEmail: row.customer_email,
          customerDisplayName: row.display_name,
          createdAt: toIso(row.created_at),
          lastActivityAt: toIso(row.last_activity_at),
        }),
      ),
      nextCursor,
    };
  });
}

export const TicketStatusCountsSchema = z.object({
  open: z.number().int().nonnegative(),
  waiting_approval: z.number().int().nonnegative(),
  answered: z.number().int().nonnegative(),
  resolved: z.number().int().nonnegative(),
  handed_off: z.number().int().nonnegative(),
});
export type TicketStatusCounts = z.infer<typeof TicketStatusCountsSchema>;

export async function countTicketsByStatus(tenantId: string): Promise<TicketStatusCounts> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM app.tickets WHERE tenant_id = $1 GROUP BY status`,
      [validTenant],
    );
    const counts: Record<string, number> = {};
    for (const row of result.rows) {
      counts[row.status] = row.n;
    }
    return TicketStatusCountsSchema.parse({
      open: counts.open ?? 0,
      waiting_approval: counts.waiting_approval ?? 0,
      answered: counts.answered ?? 0,
      resolved: counts.resolved ?? 0,
      handed_off: counts.handed_off ?? 0,
    });
  });
}

export const TicketMessageSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(['customer', 'agent', 'human']),
  direction: z.enum(['inbound', 'outbound', 'internal']),
  body: z.string(),
  createdAt: z.string(),
});
export type TicketMessage = z.infer<typeof TicketMessageSchema>;

export const TicketActionSchema = z.object({
  id: z.string().uuid(),
  type: ActionTypeSchema,
  status: ActionStatusSchema,
  amountCents: z.number().int().nonnegative().nullable(),
  reason: z.string(),
  createdAt: z.string(),
});
export type TicketAction = z.infer<typeof TicketActionSchema>;

export const RunSummarySchema = z.object({
  id: z.string().uuid(),
  status: z.string(),
  model: z.string(),
  tokensIn: z.number().int(),
  tokensOut: z.number().int(),
  costMicroDollars: z.number(),
  latencyMs: z.number().int(),
  decision: z.unknown().nullable(),
  createdAt: z.string(),
});
export type RunSummary = z.infer<typeof RunSummarySchema>;

export interface TicketDetail {
  ticket: TicketListItem;
  messages: TicketMessage[];
  actions: TicketAction[];
  runs: RunSummary[];
  customerFacts: {
    displayName: string | null;
    planName: string | null;
    subscriptionStatus: string | null;
    amountPaidCents: number | null;
    lastPaymentAt: string | null;
    usageLevel: string | null;
    priorRefundCount: number | null;
  } | null;
}

const DetailTicketRowSchema = TicketRowSchema.extend({ resolved_at: iso.nullable() });

export async function getTicketDetail(
  tenantId: string,
  ticketId: string,
): Promise<TicketDetail | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  return withTenant(validTenant, async client => {
    const ticketResult = await client.query(
      `SELECT t.id, t.subject, t.status, t.tag, t.channel, t.customer_ref,
              t.customer_email, c.display_name, t.created_at, t.resolved_at,
              GREATEST(t.created_at, COALESCE((
                SELECT MAX(m.created_at) FROM app.messages m
                WHERE m.ticket_id = t.id AND m.tenant_id = t.tenant_id
              ), t.created_at)) AS last_activity_at
       FROM app.tickets t
       LEFT JOIN app.customers c
         ON c.tenant_id = t.tenant_id AND c.customer_ref = t.customer_ref
       WHERE t.id = $1 AND t.tenant_id = $2`,
      [validTicket, validTenant],
    );
    const raw = ticketResult.rows[0];
    if (!raw) return null;
    const row = DetailTicketRowSchema.parse(raw);

    const messages = await client.query<{
      id: string;
      role: 'customer' | 'agent' | 'human';
      direction: 'inbound' | 'outbound' | 'internal';
      body: string;
      created_at: string | Date;
    }>(
      `SELECT id, role, direction, body, created_at FROM app.messages
       WHERE tenant_id = $1 AND ticket_id = $2 ORDER BY created_at`,
      [validTenant, validTicket],
    );

    const actions = await client.query<{
      id: string;
      type: z.infer<typeof ActionTypeSchema>;
      status: z.infer<typeof ActionStatusSchema>;
      amount_cents: number | null;
      reason: string;
      created_at: string | Date;
    }>(
      `SELECT id, type, status, amount_cents, reason, created_at FROM app.actions
       WHERE tenant_id = $1 AND ticket_id = $2 ORDER BY created_at`,
      [validTenant, validTicket],
    );

    const customerResult = await client.query<{
      display_name: string | null;
      plan_name: string | null;
      subscription_status: string | null;
      amount_paid_cents: number | null;
      last_payment_at: string | Date | null;
      usage_level: string | null;
      prior_refund_count: number | null;
    }>(
      `SELECT display_name, plan_name, subscription_status, amount_paid_cents,
              last_payment_at, usage_level, prior_refund_count
       FROM app.customers WHERE tenant_id = $1 AND customer_ref = $2`,
      [validTenant, row.customer_ref],
    );
    const cf = customerResult.rows[0];

    const runs = await client.query<{
      id: string;
      status: string;
      model: string;
      tokens_in: number;
      tokens_out: number;
      cost_micro_dollars: string;
      latency_ms: number;
      decision: unknown;
      created_at: string | Date;
    }>(
      `SELECT id, status, model, tokens_in, tokens_out, cost_micro_dollars,
              latency_ms, decision, created_at FROM app.runs
       WHERE tenant_id = $1 AND ticket_id = $2 ORDER BY created_at DESC LIMIT 20`,
      [validTenant, validTicket],
    );

    return {
      ticket: TicketListItemSchema.parse({
        id: row.id,
        subject: row.subject,
        status: row.status,
        tag: row.tag,
        channel: row.channel,
        customerRef: row.customer_ref,
        customerEmail: row.customer_email,
        customerDisplayName: row.display_name,
        createdAt: toIso(row.created_at),
        lastActivityAt: toIso(row.last_activity_at),
      }),
      messages: messages.rows.map(m =>
        TicketMessageSchema.parse({
          id: m.id,
          role: m.role,
          direction: m.direction,
          body: m.body,
          createdAt: toIso(m.created_at),
        }),
      ),
      actions: actions.rows.map(a =>
        TicketActionSchema.parse({
          id: a.id,
          type: a.type,
          status: a.status,
          amountCents: a.amount_cents,
          reason: a.reason,
          createdAt: toIso(a.created_at),
        }),
      ),
      runs: runs.rows.map(r =>
        RunSummarySchema.parse({
          id: r.id,
          status: r.status,
          model: r.model,
          tokensIn: r.tokens_in,
          tokensOut: r.tokens_out,
          costMicroDollars: Number(r.cost_micro_dollars),
          latencyMs: r.latency_ms,
          decision: r.decision,
          createdAt: toIso(r.created_at),
        }),
      ),
      customerFacts: cf
        ? {
            displayName: cf.display_name,
            planName: cf.plan_name,
            subscriptionStatus: cf.subscription_status,
            amountPaidCents: cf.amount_paid_cents,
            lastPaymentAt:
              cf.last_payment_at === null
                ? null
                : cf.last_payment_at instanceof Date
                  ? cf.last_payment_at.toISOString()
                  : cf.last_payment_at,
            usageLevel: cf.usage_level,
            priorRefundCount: cf.prior_refund_count,
          }
        : null,
    };
  });
}

export const ToolCallRecordSchema = z.object({
  id: z.string().uuid(),
  tool: z.string(),
  input: z.unknown(),
  output: z.unknown(),
  status: z.enum(['success', 'failure']),
  durationMs: z.number().int(),
  createdAt: z.string(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export async function listRunToolCalls(
  tenantId: string,
  runId: string,
): Promise<ToolCallRecord[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validRun = z.string().uuid().parse(runId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      tool: string;
      input: unknown;
      output: unknown;
      status: 'success' | 'failure';
      duration_ms: number;
      created_at: string | Date;
    }>(
      `SELECT id, tool, input, output, status, duration_ms, created_at
       FROM app.tool_calls WHERE tenant_id = $1 AND run_id = $2
       ORDER BY created_at`,
      [validTenant, validRun],
    );
    return result.rows.map(r =>
      ToolCallRecordSchema.parse({
        id: r.id,
        tool: r.tool,
        input: r.input,
        output: r.output,
        status: r.status,
        durationMs: r.duration_ms,
        createdAt: toIso(r.created_at),
      }),
    );
  });
}

// --- Ticket mutations ---

export async function setTicketTag(
  tenantId: string,
  ticketId: string,
  tag: z.infer<typeof TicketTagSchema>,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  const parsedTag = TicketTagSchema.parse(tag);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.tickets SET tag = $3 WHERE id = $1 AND tenant_id = $2`,
      [validTicket, validTenant, parsedTag],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

export async function setTicketStatus(
  tenantId: string,
  ticketId: string,
  status: 'open' | 'waiting_approval' | 'answered' | 'resolved' | 'handed_off',
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  const parsed = z
    .enum(['open', 'waiting_approval', 'answered', 'resolved', 'handed_off'])
    .parse(status);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.tickets SET status = $3
       WHERE id = $1 AND tenant_id = $2 AND status <> 'resolved'`,
      [validTicket, validTenant, parsed],
    );
    return (result.rowCount ?? 0) > 0;
  });
}

export async function appendManualReply(
  tenantId: string,
  ticketId: string,
  body: string,
  authorEmail: string,
): Promise<string | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  const text = z.string().min(1).max(10000).parse(body);
  const email = z.string().email().parse(authorEmail);
  return withTenant(validTenant, async client => {
    const ticket = await client.query<{ id: string }>(
      `SELECT id FROM app.tickets WHERE id = $1 AND tenant_id = $2`,
      [validTicket, validTenant],
    );
    if (!ticket.rows[0]) return null;
    const result = await client.query<{ id: string }>(
      `INSERT INTO app.messages (tenant_id, ticket_id, role, body, direction)
       VALUES ($1, $2, 'human', $3, 'internal') RETURNING id`,
      [validTenant, validTicket, `[${email}] ${text}`],
    );
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, ticket_id, actor, event, reason)
       VALUES ($1, $2, $3, 'manual_note', 'internal note added via dashboard')`,
      [validTenant, validTicket, `human:${email}`],
    );
    return result.rows[0]?.id ?? null;
  });
}

export async function queueHumanReply(
  tenantId: string,
  ticketId: string,
  body: string,
  actorEmail: string,
): Promise<{ ok: true; outboundId: string } | { ok: false; message: string }> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  const text = z.string().trim().min(1).max(10000).parse(body);
  const email = z.string().email().parse(actorEmail);
  const ticket = await withTenant(validTenant, async client => {
    const result = await client.query<{ channel: string; customer_email: string }>(
      `SELECT channel, customer_email FROM app.tickets WHERE id = $1 AND tenant_id = $2`,
      [validTicket, validTenant],
    );
    return result.rows[0] ?? null;
  });
  if (!ticket) return { ok: false, message: 'Ticket not found.' };
  const channel = ticket.channel === 'email' ? 'email' : 'widget';
  const outbound = await createOutboundMessage({
    tenantId: validTenant,
    ticketId: validTicket,
    channel,
    toAddress: channel === 'email' ? ticket.customer_email : null,
    body: text,
    status: 'approved',
  });
  await enqueueJob(validTenant, 'send_message', { outboundMessageId: outbound.id });
  await withTenant(validTenant, async client => {
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, ticket_id, actor, event, reason)
       VALUES ($1, $2, $3, 'human_reply_sent', 'reply sent by team member via dashboard')`,
      [validTenant, validTicket, `human:${email}`],
    );
  });
  return { ok: true, outboundId: outbound.id };
}

// --- Actions (action log) ---

export const ActionLogItemSchema = z.object({
  id: z.string().uuid(),
  ticketId: z.string().uuid(),
  ticketSubject: z.string(),
  type: ActionTypeSchema,
  amountCents: z.number().int().nonnegative().nullable(),
  status: ActionStatusSchema,
  approver: z.string().nullable(),
  policyLine: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ActionLogItem = z.infer<typeof ActionLogItemSchema>;

export async function listActions(
  tenantId: string,
  options: { status?: string; limit?: number; cursor?: string } = {},
): Promise<{ items: ActionLogItem[]; nextCursor: string | null }> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const status = options.status ? ActionStatusSchema.parse(options.status) : null;
  const cursor = options.cursor ? z.string().uuid().parse(options.cursor) : null;
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      ticket_id: string;
      ticket_subject: string;
      type: string;
      amount_cents: number | null;
      status: string;
      approver: string | null;
      policy_line: string | null;
      created_at: string | Date;
      updated_at: string | Date;
    }>(
      `SELECT a.id, a.ticket_id, t.subject AS ticket_subject, a.type, a.amount_cents,
              a.status, a.approver, a.policy_line, a.created_at, a.updated_at
       FROM app.actions a
       JOIN app.tickets t ON t.id = a.ticket_id AND t.tenant_id = a.tenant_id
       WHERE a.tenant_id = $1
         AND ($2::text IS NULL OR a.status = $2)
         AND ($3::uuid IS NULL OR (a.created_at, a.id) <
              (SELECT created_at, id FROM app.actions WHERE id = $3 AND tenant_id = $1))
       ORDER BY a.created_at DESC, a.id DESC LIMIT $4`,
      [validTenant, status, cursor, limit + 1],
    );
    const rows = result.rows.slice(0, limit);
    const last = rows[rows.length - 1];
    const nextCursor = result.rows.length > limit && last ? last.id : null;
    return {
      items: rows.map(r =>
        ActionLogItemSchema.parse({
          id: r.id,
          ticketId: r.ticket_id,
          ticketSubject: r.ticket_subject,
          type: r.type,
          amountCents: r.amount_cents,
          status: r.status,
          approver: r.approver,
          policyLine: r.policy_line,
          createdAt: toIso(r.created_at),
          updatedAt: toIso(r.updated_at),
        }),
      ),
      nextCursor,
    };
  });
}

export const ActionEventViewSchema = z.object({
  fromStatus: ActionStatusSchema,
  toStatus: ActionStatusSchema,
  actor: z.string(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type ActionEventView = z.infer<typeof ActionEventViewSchema>;

export async function listActionEvents(
  tenantId: string,
  actionId: string,
): Promise<ActionEventView[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      from_status: string;
      to_status: string;
      actor: string;
      note: string | null;
      created_at: string | Date;
    }>(
      `SELECT from_status, to_status, actor, note, created_at
       FROM app.action_events
       WHERE tenant_id = $1 AND action_id = $2 ORDER BY created_at`,
      [validTenant, validAction],
    );
    return result.rows.map(r =>
      ActionEventViewSchema.parse({
        fromStatus: r.from_status,
        toStatus: r.to_status,
        actor: r.actor,
        note: r.note,
        createdAt: toIso(r.created_at),
      }),
    );
  });
}

// --- Audit log ---

export const AuditEntrySchema = z.object({
  id: z.string().uuid(),
  ticketId: z.string().uuid().nullable(),
  actionId: z.string().uuid().nullable(),
  actor: z.string(),
  event: z.string(),
  toolCalls: z.unknown(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export async function listAuditLog(
  tenantId: string,
  options: { limit?: number; actor?: string; event?: string } = {},
): Promise<AuditEntry[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const actor = z.string().max(200).optional().parse(options.actor);
  const event = z.string().max(200).optional().parse(options.event);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      ticket_id: string | null;
      action_id: string | null;
      actor: string;
      event: string;
      tool_calls: unknown;
      reason: string | null;
      created_at: string | Date;
    }>(
      `SELECT id, ticket_id, action_id, actor, event, tool_calls, reason, created_at
       FROM app.audit_log
       WHERE tenant_id = $1
         AND ($2::text IS NULL OR actor ILIKE '%' || $2 || '%')
         AND ($3::text IS NULL OR event ILIKE '%' || $3 || '%')
       ORDER BY created_at DESC LIMIT $4`,
      [validTenant, actor ?? null, event ?? null, limit],
    );
    return result.rows.map(r =>
      AuditEntrySchema.parse({
        id: r.id,
        ticketId: r.ticket_id,
        actionId: r.action_id,
        actor: r.actor,
        event: r.event,
        toolCalls: r.tool_calls,
        reason: r.reason,
        createdAt: toIso(r.created_at),
      }),
    );
  });
}

export async function exportAuditCsv(
  tenantId: string,
  options: { actor?: string; event?: string } = {},
): Promise<string> {
  const entries = await listAuditLog(tenantId, { ...options, limit: 10_000 });
  const header = 'created_at,ticket_id,action_id,actor,event,reason';
  const esc = (v: string | null) => {
    let s = v ?? '';
    // Neutralize spreadsheet formula injection: cells opening with =, +, -, @,
    // tab or CR are prefixed with a single quote.
    if (/^[=+\-@\t\r]/.test(s)) {
      s = `'${s}`;
    }
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = entries.map(e =>
    [e.createdAt, e.ticketId ?? '', e.actionId ?? '', e.actor, e.event, e.reason ?? '']
      .map(v => esc(String(v)))
      .join(','),
  );
  return [header, ...lines].join('\n');
}

// --- Autonomy ---

export const AutonomyRowSchema = z.object({
  actionType: ActionTypeSchema,
  mode: z.enum(['suggest', 'approve', 'automatic']),
});
export type AutonomyRow = z.infer<typeof AutonomyRowSchema>;

export async function listAutonomySettings(tenantId: string): Promise<AutonomyRow[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const allTypes = ActionTypeSchema.options;
  return withTenant(validTenant, async client => {
    const result = await client.query<{ action_type: string; mode: string }>(
      `SELECT action_type, mode FROM app.autonomy_settings WHERE tenant_id = $1`,
      [validTenant],
    );
    const map = new Map(result.rows.map(r => [r.action_type, r.mode]));
    return allTypes.map(type =>
      AutonomyRowSchema.parse({
        actionType: type,
        mode: z.enum(['suggest', 'approve', 'automatic']).catch('approve').parse(map.get(type)),
      }),
    );
  });
}

export async function setAutonomyMode(
  tenantId: string,
  actionType: z.infer<typeof ActionTypeSchema>,
  mode: 'suggest' | 'approve' | 'automatic',
  actorEmail: string,
): Promise<void> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const type = ActionTypeSchema.parse(actionType);
  const parsedMode = z.enum(['suggest', 'approve', 'automatic']).parse(mode);
  const email = z.string().email().parse(actorEmail);
  await withTenant(validTenant, async client => {
    await client.query(
      `INSERT INTO app.autonomy_settings (tenant_id, action_type, mode)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, action_type) DO UPDATE SET mode = EXCLUDED.mode, updated_at = now()`,
      [validTenant, type, parsedMode],
    );
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, actor, event, reason)
       VALUES ($1, $2, 'autonomy_changed', $3)`,
      [validTenant, `human:${email}`, `${type} -> ${parsedMode}`],
    );
  });
}

// --- Policies ---

export const PolicySummarySchema = z.object({
  id: z.string().uuid(),
  version: z.number().int(),
  status: z.enum(['draft', 'active', 'archived']),
  ruleCount: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PolicySummary = z.infer<typeof PolicySummarySchema>;

export async function listPolicies(tenantId: string): Promise<PolicySummary[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      version: number;
      status: 'draft' | 'active' | 'archived';
      created_at: string | Date;
      updated_at: string | Date;
      rule_count: string;
    }>(
      `SELECT p.id, p.version, p.status, p.created_at, p.updated_at,
              (SELECT count(*) FROM app.policy_rules pr WHERE pr.policy_id = p.id)::text AS rule_count
       FROM app.policies p WHERE p.tenant_id = $1 ORDER BY p.version DESC`,
      [validTenant],
    );
    return result.rows.map(r =>
      PolicySummarySchema.parse({
        id: r.id,
        version: r.version,
        status: r.status,
        ruleCount: Number(r.rule_count),
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at),
      }),
    );
  });
}

export interface PolicyRuleView {
  id: string;
  priority: number;
  conditions: unknown;
  outcome: string;
  retentionOffers: unknown;
  sourceLine: string;
}

export async function getPolicyRules(
  tenantId: string,
  policyId: string,
): Promise<PolicyRuleView[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validPolicy = z.string().uuid().parse(policyId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      priority: number;
      conditions: unknown;
      outcome: string;
      retention_offers: unknown;
      source_line: string;
    }>(
      `SELECT pr.id, pr.priority, pr.conditions, pr.outcome, pr.retention_offers, pr.source_line
       FROM app.policy_rules pr
       JOIN app.policies p ON p.id = pr.policy_id
       WHERE p.id = $1 AND p.tenant_id = $2 ORDER BY pr.priority DESC, pr.id`,
      [validPolicy, validTenant],
    );
    return result.rows.map(r => ({
      id: r.id,
      priority: r.priority,
      conditions: r.conditions,
      outcome: r.outcome,
      retentionOffers: r.retention_offers,
      sourceLine: r.source_line,
    }));
  });
}

// --- Documents ---

export const DocumentSummarySchema = z.object({
  id: z.string().uuid(),
  source: z.enum(['file', 'url']),
  kind: z.enum(['primary', 'extra']),
  urlOrPath: z.string(),
  title: z.string(),
  chunkCount: z.number().int(),
  updatedAt: z.string(),
});
export type DocumentSummary = z.infer<typeof DocumentSummarySchema>;

export async function listDocuments(tenantId: string): Promise<DocumentSummary[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      source: 'file' | 'url';
      kind: string;
      url_or_path: string;
      title: string;
      chunk_count: string;
      updated_at: string | Date;
    }>(
      `SELECT d.id, d.source, d.kind, d.url_or_path, d.title, d.updated_at,
              (SELECT count(*) FROM app.chunks ch WHERE ch.document_id = d.id)::text AS chunk_count
       FROM app.documents d WHERE d.tenant_id = $1 ORDER BY d.updated_at DESC LIMIT 200`,
      [validTenant],
    );
    return result.rows.map(r =>
      DocumentSummarySchema.parse({
        id: r.id,
        source: r.source,
        kind: r.kind,
        urlOrPath: r.url_or_path,
        title: r.title,
        chunkCount: Number(r.chunk_count),
        updatedAt: toIso(r.updated_at),
      }),
    );
  });
}

export const IngestJobSummarySchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['queued', 'running', 'done', 'failed']),
  urls: z.array(z.string()),
  docKind: z.string().nullable(),
  lastError: z.string().nullable(),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type IngestJobSummary = z.infer<typeof IngestJobSummarySchema>;

export async function listRecentIngestJobs(
  tenantId: string,
  limit = 10,
): Promise<IngestJobSummary[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      status: 'queued' | 'running' | 'done' | 'failed';
      payload: { urls?: unknown; kind?: unknown };
      last_error: string | null;
      created_at: string | Date;
      finished_at: string | Date | null;
    }>(
      `SELECT id, status, payload, last_error, created_at, finished_at
       FROM app.jobs
       WHERE tenant_id = $1 AND kind = 'ingest_docs'
       ORDER BY created_at DESC
       LIMIT $2`,
      [validTenant, limit],
    );
    return result.rows.map(r =>
      IngestJobSummarySchema.parse({
        id: r.id,
        status: r.status,
        urls: Array.isArray(r.payload.urls)
          ? r.payload.urls.filter((u): u is string => typeof u === 'string')
          : [],
        docKind: typeof r.payload.kind === 'string' ? r.payload.kind : null,
        lastError: r.last_error,
        createdAt: toIso(r.created_at),
        finishedAt: r.finished_at === null ? null : toIso(r.finished_at),
      }),
    );
  });
}

// --- Customers ---

export const CustomerListItemSchema = z.object({
  id: z.string().uuid(),
  customerRef: z.string(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  planName: z.string().nullable(),
  subscriptionStatus: z.string().nullable(),
  amountPaidCents: z.number().int().nullable(),
  lastPaymentAt: z.string().nullable(),
  daysSincePayment: z.number().int().nullable(),
  priorRefundCount: z.number().int().nullable(),
  updatedAt: z.string(),
});
export type CustomerListItem = z.infer<typeof CustomerListItemSchema>;

export async function listCustomers(
  tenantId: string,
  options: { q?: string; limit?: number } = {},
): Promise<CustomerListItem[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const limit = Math.min(Math.max(options.limit ?? 100, 1), 500);
  const q = z.string().max(200).optional().parse(options.q);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      customer_ref: string;
      email: string | null;
      display_name: string | null;
      plan_name: string | null;
      subscription_status: string | null;
      amount_paid_cents: number | null;
      last_payment_at: string | Date | null;
      prior_refund_count: number | null;
      updated_at: string | Date;
    }>(
      `SELECT id, customer_ref, email, display_name, plan_name, subscription_status,
              amount_paid_cents, last_payment_at, prior_refund_count, updated_at
       FROM app.customers
       WHERE tenant_id = $1
         AND ($2::text IS NULL OR customer_ref ILIKE '%' || $2 || '%'
              OR email ILIKE '%' || $2 || '%'
              OR display_name ILIKE '%' || $2 || '%')
       ORDER BY customer_ref LIMIT $3`,
      [validTenant, q ?? null, limit],
    );
    return result.rows.map(r =>
      CustomerListItemSchema.parse({
        id: r.id,
        customerRef: r.customer_ref,
        email: r.email,
        displayName: r.display_name,
        planName: r.plan_name,
        subscriptionStatus: r.subscription_status,
        amountPaidCents: r.amount_paid_cents,
        lastPaymentAt:
          r.last_payment_at === null
            ? null
            : r.last_payment_at instanceof Date
              ? r.last_payment_at.toISOString()
              : r.last_payment_at,
        daysSincePayment:
          r.last_payment_at === null
            ? null
            : Math.max(
                0,
                Math.floor(
                  (Date.now() -
                    (r.last_payment_at instanceof Date
                      ? r.last_payment_at.getTime()
                      : new Date(r.last_payment_at).getTime())) /
                    86_400_000,
                ),
              ),
        priorRefundCount: r.prior_refund_count,
        updatedAt: toIso(r.updated_at),
      }),
    );
  });
}

// --- Channels ---

export interface ChannelDashboardView {
  configured: boolean;
  publicKey: string | null;
  allowedOrigins: string[];
  fromName: string | null;
  fromAddress: string | null;
  replyToDomain: string | null;
  notifyEmail: string | null;
  inboundEmailToken: string | null;
  autoSendAnswers: boolean;
  autoSendMinConfidence: number;
  handoffAcknowledgement: boolean;
  emailIdentityAllowsActions: boolean;
  dailyCostCapMicro: number | null;
  widgetThemeColor: string | null;
  widgetTitle: string | null;
  widgetWelcomeMessage: string | null;
}

export async function getChannelDashboard(
  tenantId: string,
): Promise<ChannelDashboardView> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      widget_public_key: string;
      allowed_origins: string[];
      from_name: string | null;
      reply_to_domain: string | null;
      notify_email: string | null;
      inbound_email_token: string;
      auto_send_answers: boolean;
      settings: unknown;
    }>(
      `SELECT widget_public_key, allowed_origins, from_name, reply_to_domain,
              notify_email, inbound_email_token, auto_send_answers, settings
       FROM app.tenant_channels WHERE tenant_id = $1`,
      [validTenant],
    );
    const row = result.rows[0];
    const config = await getTenantChannelConfig(validTenant);
    if (!row || !config) {
      return {
        configured: false,
        publicKey: null,
        allowedOrigins: [],
        fromName: null,
        fromAddress: null,
        replyToDomain: null,
        notifyEmail: null,
        inboundEmailToken: null,
        autoSendAnswers: false,
        autoSendMinConfidence: 0.8,
        handoffAcknowledgement: false,
        emailIdentityAllowsActions: false,
        dailyCostCapMicro: null,
        widgetThemeColor: null,
        widgetTitle: null,
        widgetWelcomeMessage: null,
      };
    }
    return {
      configured: true,
      publicKey: row.widget_public_key,
      allowedOrigins: row.allowed_origins,
      fromName: row.from_name,
      fromAddress: config.fromAddress,
      replyToDomain: row.reply_to_domain,
      notifyEmail: row.notify_email,
      inboundEmailToken: row.inbound_email_token,
      autoSendAnswers: row.auto_send_answers,
      autoSendMinConfidence: config.autoSendMinConfidence,
      handoffAcknowledgement: config.handoffAcknowledgement,
      emailIdentityAllowsActions: config.emailIdentityAllowsActions,
      dailyCostCapMicro: config.dailyCostCapMicro,
      widgetThemeColor: config.widgetThemeColor,
      widgetTitle: config.widgetTitle,
      widgetWelcomeMessage: config.widgetWelcomeMessage,
    };
  });
}

export interface ChannelSettingsUpdate {
  allowedOrigins?: string[];
  fromName?: string | null;
  fromAddress?: string | null;
  replyToDomain?: string | null;
  notifyEmail?: string | null;
  autoSendAnswers?: boolean;
  autoSendMinConfidence?: number;
  handoffAcknowledgement?: boolean;
  emailIdentityAllowsActions?: boolean;
  dailyCostCapMicro?: number | null;
  widgetThemeColor?: string | null;
  widgetTitle?: string | null;
  widgetWelcomeMessage?: string | null;
}

export async function updateChannelSettings(
  tenantId: string,
  update: ChannelSettingsUpdate,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const parsed = z
    .object({
      allowedOrigins: z.array(z.string().url().max(500)).max(20).optional(),
      fromName: z.string().max(100).nullable().optional(),
      fromAddress: z.string().email().nullable().optional(),
      replyToDomain: z.string().max(200).nullable().optional(),
      notifyEmail: z.string().email().nullable().optional(),
      autoSendAnswers: z.boolean().optional(),
      autoSendMinConfidence: z.number().min(0).max(1).optional(),
      handoffAcknowledgement: z.boolean().optional(),
      emailIdentityAllowsActions: z.boolean().optional(),
      dailyCostCapMicro: z.number().int().positive().nullable().optional(),
      widgetThemeColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
      widgetTitle: z.string().min(1).max(60).nullable().optional(),
      widgetWelcomeMessage: z.string().min(1).max(300).nullable().optional(),
    })
    .parse(update);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      allowed_origins: string[];
      from_name: string | null;
      reply_to_domain: string | null;
      notify_email: string | null;
      auto_send_answers: boolean;
      settings: unknown;
    }>(
      `SELECT allowed_origins, from_name, reply_to_domain, notify_email,
              auto_send_answers, settings
       FROM app.tenant_channels WHERE tenant_id = $1 FOR UPDATE`,
      [validTenant],
    );
    const row = result.rows[0];
    if (!row) return false;
    const settings = { ...((row.settings ?? {}) as Record<string, unknown>) };
    if (parsed.fromAddress !== undefined) {
      if (parsed.fromAddress === null) delete settings.from_address;
      else settings.from_address = parsed.fromAddress;
    }
    if (parsed.autoSendMinConfidence !== undefined) {
      settings.auto_send_min_confidence = parsed.autoSendMinConfidence;
    }
    if (parsed.handoffAcknowledgement !== undefined) {
      settings.handoff_acknowledgement = parsed.handoffAcknowledgement;
    }
    if (parsed.emailIdentityAllowsActions !== undefined) {
      settings.email_identity_allows_actions = parsed.emailIdentityAllowsActions;
    }
    if (parsed.dailyCostCapMicro !== undefined) {
      if (parsed.dailyCostCapMicro === null) {
        delete settings.daily_cost_cap_micro_dollars;
      } else {
        settings.daily_cost_cap_micro_dollars = parsed.dailyCostCapMicro;
      }
    }
    if (parsed.widgetThemeColor !== undefined) {
      if (parsed.widgetThemeColor === null) delete settings.widget_theme_color;
      else settings.widget_theme_color = parsed.widgetThemeColor;
    }
    if (parsed.widgetTitle !== undefined) {
      if (parsed.widgetTitle === null) delete settings.widget_title;
      else settings.widget_title = parsed.widgetTitle;
    }
    if (parsed.widgetWelcomeMessage !== undefined) {
      if (parsed.widgetWelcomeMessage === null) delete settings.widget_welcome_message;
      else settings.widget_welcome_message = parsed.widgetWelcomeMessage;
    }
    await client.query(
      `UPDATE app.tenant_channels SET
         allowed_origins = $2,
         from_name = $3,
         reply_to_domain = $4,
         notify_email = $5,
         auto_send_answers = $6,
         settings = $7::jsonb,
         updated_at = now()
       WHERE tenant_id = $1`,
      [
        validTenant,
        parsed.allowedOrigins ?? row.allowed_origins,
        parsed.fromName !== undefined ? parsed.fromName : row.from_name,
        parsed.replyToDomain !== undefined ? parsed.replyToDomain : row.reply_to_domain,
        parsed.notifyEmail !== undefined ? parsed.notifyEmail : row.notify_email,
        parsed.autoSendAnswers ?? row.auto_send_answers,
        JSON.stringify(settings),
      ],
    );
    return true;
  });
}

export async function deleteDocument(
  tenantId: string,
  documentId: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validDoc = z.string().uuid().parse(documentId);
  return withTenant(validTenant, async client => {
    await client.query('DELETE FROM app.chunks WHERE tenant_id = $1 AND document_id = $2', [
      validTenant,
      validDoc,
    ]);
    const result = await client.query('DELETE FROM app.documents WHERE id = $1 AND tenant_id = $2', [
      validDoc,
      validTenant,
    ]);
    return (result.rowCount ?? 0) > 0;
  });
}

export async function reingestDocumentUrl(
  tenantId: string,
  documentId: string,
): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validDoc = z.string().uuid().parse(documentId);
  const doc = await withTenant(validTenant, async client => {
    const result = await client.query<{ source: string; url_or_path: string; kind: string }>(
      `SELECT source, url_or_path, kind FROM app.documents WHERE id = $1 AND tenant_id = $2`,
      [validDoc, validTenant],
    );
    return result.rows[0] ?? null;
  });
  if (!doc) return { ok: false, message: 'Document not found.' };
  if (doc.source !== 'url') {
    return { ok: false, message: 'Only web documents can be re-ingested — re-upload the file instead.' };
  }
  await enqueueJob(validTenant, 'ingest_docs', {
    urls: [doc.url_or_path],
    kind: doc.kind === 'extra' ? 'extra' : 'primary',
  });
  return { ok: true, url: doc.url_or_path };
}

export { getTenantChannelConfig };
export type { TenantChannelConfig };

export interface TodayOverview {
  ticketsHandled: number;
  answeredAutomatically: number;
  handedToHuman: number;
  avgResponseMs: number | null;
  spendMicroToday: number;
  failedJobsToday: number;
  widgetSeen: boolean;
  workerLastSeenAt: string | null;
}

export async function getTodayOverview(tenantId: string): Promise<TodayOverview> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const runs = await client.query<{
      status: string;
      n: string;
      avg_ms: string | null;
      spend: string | null;
    }>(
      `SELECT status, count(*) AS n,
              avg(latency_ms) AS avg_ms,
              sum(cost_micro_dollars) AS spend
       FROM app.runs
       WHERE created_at >= date_trunc('day', now())
       GROUP BY status`,
    );
    let answered = 0;
    let handed = 0;
    let avgSum = 0;
    let avgCount = 0;
    let spend = 0;
    for (const r of runs.rows) {
      const n = Number(r.n);
      spend += Number(r.spend ?? 0);
      if (r.status === 'completed') answered += n;
      if (r.status === 'handed_off') handed += n;
      if (r.avg_ms !== null) {
        avgSum += Number(r.avg_ms) * n;
        avgCount += n;
      }
    }
    const handled = await client.query<{ n: string }>(
      `SELECT count(DISTINCT ticket_id) AS n FROM app.runs
       WHERE created_at >= date_trunc('day', now())`,
    );
    const failed = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.jobs
       WHERE status = 'failed' AND finished_at >= date_trunc('day', now())`,
    );
    const widget = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.tickets WHERE channel = 'widget'`,
    );
    const worker = await client.query<{ last: string | null }>(
      `SELECT NULLIF(max(GREATEST(COALESCE(locked_at, 'epoch'::timestamptz),
                          COALESCE(finished_at, 'epoch'::timestamptz))),
                    'epoch'::timestamptz) AS last
       FROM app.jobs`,
    );
    return {
      ticketsHandled: Number(handled.rows[0]?.n ?? 0),
      answeredAutomatically: answered,
      handedToHuman: handed,
      avgResponseMs: avgCount > 0 ? Math.round(avgSum / avgCount) : null,
      spendMicroToday: spend,
      failedJobsToday: Number(failed.rows[0]?.n ?? 0),
      widgetSeen: Number(widget.rows[0]?.n ?? 0) > 0,
      workerLastSeenAt: worker.rows[0]?.last ?? null,
    };
  });
}
