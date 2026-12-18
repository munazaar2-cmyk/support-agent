import { z } from 'zod';
import {
  ActionStatusSchema,
  ActionTypeSchema,
  HardLimitCheckItemSchema,
  hardLimitChecks,
  PolicyFactsSchema,
  TenantIdSchema,
  verifyProposal,
  type PolicyRule,
} from '@support-agent/core';
import type { PoolClient } from 'pg';
import type { AccountProvider } from '@support-agent/executors';
import { withTenant } from './pool.ts';
import { loadActivePolicy } from './policies.ts';
import { daysSincePayment, DbAccountProvider } from './customers.ts';
import { approveOutboundMessage, enqueueJob } from './channels.ts';

const ActionRowSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  ticket_id: z.string().uuid(),
  type: ActionTypeSchema,
  params: z.record(z.string(), z.unknown()),
  amount_cents: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1),
  policy_line: z.string().nullable(),
  status: ActionStatusSchema,
  approver: z.string().nullable(),
  idempotency_key: z.string().min(1),
  created_at: z.union([z.string(), z.date()]),
  updated_at: z.union([z.string(), z.date()]),
});
export type DashboardActionRow = z.infer<typeof ActionRowSchema>;

const ActionEventRowSchema = z.object({
  id: z.string().uuid(),
  from_status: ActionStatusSchema,
  to_status: ActionStatusSchema,
  actor: z.string().min(1),
  note: z.string().nullable(),
  created_at: z.union([z.string(), z.date()]),
});
export type DashboardActionEvent = z.infer<typeof ActionEventRowSchema>;

export const PendingApprovalItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['action', 'reply']),
  ticketId: z.string().uuid(),
  ticketSubject: z.string(),
  customerRef: z.string(),
  customerDisplayName: z.string().nullable(),
  actionType: ActionTypeSchema.nullable(),
  amountCents: z.number().int().nonnegative().nullable(),
  params: z.record(z.string(), z.unknown()).nullable(),
  reason: z.string().nullable(),
  policyLine: z.string().nullable(),
  body: z.string().nullable(),
  channel: z.string().nullable(),
  status: z.string(),
  createdAt: z.string(),
  customerFacts: z
    .object({
      planName: z.string().nullable(),
      subscriptionStatus: z.string().nullable(),
      amountPaidCents: z.number().int().nullable(),
      daysSincePayment: z.number().int().nullable(),
      usageLevel: z.string().nullable(),
      priorRefundCount: z.number().int().nullable(),
    })
    .nullable(),
  customerMessage: z.string().nullable(),
  hardLimitChecks: z.array(HardLimitCheckItemSchema).nullable(),
});
export type PendingApprovalItem = z.infer<typeof PendingApprovalItemSchema>;

function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

export async function listPendingApprovals(
  tenantId: string,
): Promise<PendingApprovalItem[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  return withTenant(validTenant, async client => {
    const actions = await client.query<z.infer<typeof ActionRowSchema> & {
      subject: string;
      customer_ref: string;
      display_name: string | null;
      plan_name: string | null;
      subscription_status: string | null;
      amount_paid_cents: number | null;
      last_payment_at: string | Date | null;
      usage_level: string | null;
      prior_refund_count: number | null;
      customer_message: string | null;
    }>(
      `SELECT a.id, a.tenant_id, a.ticket_id, a.type, a.params, a.amount_cents,
              a.reason, a.policy_line, a.status, a.approver, a.idempotency_key,
              a.created_at, a.updated_at,
              t.subject, t.customer_ref, c.display_name, c.plan_name,
              c.subscription_status, c.amount_paid_cents, c.last_payment_at,
              c.usage_level, c.prior_refund_count,
              (SELECT m.body FROM app.messages m
               WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
                 AND m.role = 'customer'
               ORDER BY m.created_at DESC LIMIT 1) AS customer_message
       FROM app.actions a
       JOIN app.tickets t ON t.id = a.ticket_id AND t.tenant_id = a.tenant_id
       LEFT JOIN app.customers c ON c.tenant_id = t.tenant_id AND c.customer_ref = t.customer_ref
       WHERE a.tenant_id = $1 AND a.status = 'proposed'
       ORDER BY a.created_at`,
      [validTenant],
    );
    const replies = await client.query<{
      id: string;
      ticket_id: string;
      channel: string;
      body: string;
      status: string;
      created_at: string | Date;
      subject: string;
      customer_ref: string;
      display_name: string | null;
      customer_message: string | null;
    }>(
      `SELECT o.id, o.ticket_id, o.channel, o.body, o.status, o.created_at,
              t.subject, t.customer_ref, c.display_name,
              (SELECT m.body FROM app.messages m
               WHERE m.tenant_id = t.tenant_id AND m.ticket_id = t.id
                 AND m.role = 'customer'
               ORDER BY m.created_at DESC LIMIT 1) AS customer_message
       FROM app.outbound_messages o
       JOIN app.tickets t ON t.id = o.ticket_id AND t.tenant_id = o.tenant_id
       LEFT JOIN app.customers c ON c.tenant_id = t.tenant_id AND c.customer_ref = t.customer_ref
       WHERE o.tenant_id = $1 AND o.status = 'pending_approval'
       ORDER BY o.created_at`,
      [validTenant],
    );
    const items: PendingApprovalItem[] = [];
    for (const row of actions.rows) {
      const parsed = ActionRowSchema.parse(row);
      items.push(
        PendingApprovalItemSchema.parse({
          id: parsed.id,
          kind: 'action',
          ticketId: parsed.ticket_id,
          ticketSubject: row.subject,
          customerRef: row.customer_ref,
          customerDisplayName: row.display_name,
          actionType: parsed.type,
          amountCents: parsed.amount_cents,
          params: parsed.params,
          reason: parsed.reason,
          policyLine: parsed.policy_line,
          body: null,
          channel: null,
          status: parsed.status,
          createdAt: toIso(parsed.created_at),
          customerFacts:
            row.plan_name !== null || row.subscription_status !== null
              ? {
                  planName: row.plan_name,
                  subscriptionStatus: row.subscription_status,
                  amountPaidCents: row.amount_paid_cents,
                  daysSincePayment:
                    row.last_payment_at === null
                      ? null
                      : daysSincePayment(
                          row.last_payment_at instanceof Date
                            ? row.last_payment_at.toISOString()
                            : row.last_payment_at,
                          new Date(),
                        ),
                  usageLevel: row.usage_level,
                  priorRefundCount: row.prior_refund_count,
                }
              : null,
          customerMessage: row.customer_message,
          hardLimitChecks:
            parsed.type !== null &&
            row.subscription_status !== null &&
            row.amount_paid_cents !== null &&
            row.prior_refund_count !== null
              ? hardLimitChecks(
                  {
                    subscriptionStatus: row.subscription_status,
                    amountPaidCents: row.amount_paid_cents,
                    priorRefundCount: row.prior_refund_count,
                  },
                  { actionType: parsed.type, amountCents: parsed.amount_cents },
                )
              : null,
        }),
      );
    }
    for (const row of replies.rows) {
      items.push(
        PendingApprovalItemSchema.parse({
          id: row.id,
          kind: 'reply',
          ticketId: row.ticket_id,
          ticketSubject: row.subject,
          customerRef: row.customer_ref,
          customerDisplayName: row.display_name,
          actionType: null,
          amountCents: null,
          params: null,
          reason: null,
          policyLine: null,
          body: row.body,
          channel: row.channel,
          status: row.status,
          createdAt: toIso(row.created_at),
          customerFacts: null,
          customerMessage: row.customer_message,
          hardLimitChecks: null,
        }),
      );
    }
    items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return items;
  });
}

export interface PendingReply {
  id: string;
  body: string;
  channel: string;
  createdAt: string;
}

export async function listPendingRepliesForTicket(
  tenantId: string,
  ticketId: string,
): Promise<PendingReply[]> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  return withTenant(validTenant, async client => {
    const result = await client.query<{
      id: string;
      body: string;
      channel: string;
      created_at: string | Date;
    }>(
      `SELECT id, body, channel, created_at
       FROM app.outbound_messages
       WHERE tenant_id = $1 AND ticket_id = $2 AND status = 'pending_approval'
       ORDER BY created_at`,
      [validTenant, validTicket],
    );
    return result.rows.map(row => ({
      id: row.id,
      body: row.body,
      channel: row.channel,
      createdAt: toIso(row.created_at),
    }));
  });
}

export interface ActionDetail {
  action: {
    id: string;
    ticketId: string;
    type: string;
    params: Record<string, unknown>;
    amountCents: number | null;
    reason: string;
    policyLine: string | null;
    status: string;
    approver: string | null;
    createdAt: string;
  };
  ticket: { id: string; subject: string; customerRef: string; status: string };
  events: { fromStatus: string; toStatus: string; actor: string; note: string | null; createdAt: string }[];
  customerFacts: Record<string, unknown> | null;
}

export async function getActionDetail(
  tenantId: string,
  actionId: string,
): Promise<ActionDetail | null> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  return withTenant(validTenant, async client => {
    const result = await client.query<z.infer<typeof ActionRowSchema> & {
      subject: string;
      ticket_status: string;
      customer_ref: string;
    }>(
      `SELECT a.id, a.tenant_id, a.ticket_id, a.type, a.params, a.amount_cents,
              a.reason, a.policy_line, a.status, a.approver, a.idempotency_key,
              a.created_at, a.updated_at,
              t.subject, t.status AS ticket_status, t.customer_ref
       FROM app.actions a
       JOIN app.tickets t ON t.id = a.ticket_id AND t.tenant_id = a.tenant_id
       WHERE a.id = $1 AND a.tenant_id = $2`,
      [validAction, validTenant],
    );
    const row = result.rows[0];
    if (!row) return null;
    const parsed = ActionRowSchema.parse(row);
    const events = await client.query(
      `SELECT id, from_status, to_status, actor, note, created_at
       FROM app.action_events
       WHERE tenant_id = $1 AND action_id = $2 ORDER BY created_at`,
      [validTenant, validAction],
    );
    return {
      action: {
        id: parsed.id,
        ticketId: parsed.ticket_id,
        type: parsed.type,
        params: parsed.params,
        amountCents: parsed.amount_cents,
        reason: parsed.reason,
        policyLine: parsed.policy_line,
        status: parsed.status,
        approver: parsed.approver,
        createdAt: toIso(parsed.created_at),
      },
      ticket: {
        id: parsed.ticket_id,
        subject: row.subject,
        customerRef: row.customer_ref,
        status: row.ticket_status,
      },
      events: events.rows.map(e => {
        const ev = ActionEventRowSchema.parse(e);
        return {
          fromStatus: ev.from_status,
          toStatus: ev.to_status,
          actor: ev.actor,
          note: ev.note,
          createdAt: toIso(ev.created_at),
        };
      }),
      customerFacts: null,
    };
  });
}

async function setActor(client: PoolClient, actor: string, note?: string): Promise<void> {
  await client.query("SELECT set_config('app.actor', $1, true)", [actor]);
  if (note !== undefined) {
    await client.query("SELECT set_config('app.action_note', $1, true)", [note]);
  }
}

export type ActionMutationResult =
  | { ok: true; status: string }
  | { ok: false; code: string; message: string };

export async function approveActionManual(
  tenantId: string,
  actionId: string,
  approverEmail: string,
): Promise<ActionMutationResult> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  const email = z.string().email().parse(approverEmail);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ status: string }>(
      `SELECT status FROM app.actions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [validAction, validTenant],
    );
    const row = result.rows[0];
    if (!row) return { ok: false, code: 'not_found', message: 'Action not found.' };
    if (row.status === 'approved' || row.status === 'executed') {
      return { ok: true, status: row.status };
    }
    if (row.status !== 'proposed') {
      return { ok: false, code: 'invalid_state', message: `Action is ${row.status}.` };
    }
    await setActor(client, `human:${email}`, 'approved via dashboard');
    await client.query(
      `UPDATE app.actions SET status = 'approved', approver = $3
       WHERE id = $1 AND tenant_id = $2`,
      [validAction, validTenant, `human:${email}`],
    );
    return { ok: true, status: 'approved' };
  });
}

export async function rejectAction(
  tenantId: string,
  actionId: string,
  actorEmail: string,
  reason: string,
): Promise<ActionMutationResult> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  const email = z.string().email().parse(actorEmail);
  const note = z.string().min(1).max(1000).parse(reason);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ status: string }>(
      `SELECT status FROM app.actions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [validAction, validTenant],
    );
    const row = result.rows[0];
    if (!row) return { ok: false, code: 'not_found', message: 'Action not found.' };
    if (row.status === 'rejected') return { ok: true, status: 'rejected' };
    if (row.status !== 'proposed' && row.status !== 'approved') {
      return { ok: false, code: 'invalid_state', message: `Action is ${row.status}.` };
    }
    await setActor(client, `human:${email}`, `rejected: ${note}`);
    await client.query(
      `UPDATE app.actions SET status = 'rejected', approver = $3
       WHERE id = $1 AND tenant_id = $2`,
      [validAction, validTenant, `human:${email}`],
    );
    return { ok: true, status: 'rejected' };
  });
}

export async function markActionDone(
  tenantId: string,
  actionId: string,
  actorEmail: string,
): Promise<ActionMutationResult> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  const email = z.string().email().parse(actorEmail);
  return withTenant(validTenant, async client => {
    const result = await client.query<{ status: string }>(
      `SELECT status FROM app.actions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [validAction, validTenant],
    );
    const row = result.rows[0];
    if (!row) return { ok: false, code: 'not_found', message: 'Action not found.' };
    if (row.status === 'executed') return { ok: true, status: 'executed' };
    if (row.status !== 'approved') {
      return { ok: false, code: 'invalid_state', message: 'Only approved actions can be marked done.' };
    }
    await setActor(client, `human:${email}`, 'marked done manually via dashboard');
    await client.query(
      `UPDATE app.actions SET status = 'executing' WHERE id = $1 AND tenant_id = $2`,
      [validAction, validTenant],
    );
    await client.query(
      `UPDATE app.actions SET status = 'executed' WHERE id = $1 AND tenant_id = $2`,
      [validAction, validTenant],
    );
    return { ok: true, status: 'executed' };
  });
}

export interface ActionEdit {
  amountCents?: number;
  planTarget?: string;
}

export async function editProposedAction(
  tenantId: string,
  actionId: string,
  edit: ActionEdit,
  actorEmail: string,
  accountProvider?: AccountProvider,
): Promise<ActionMutationResult> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validAction = z.string().uuid().parse(actionId);
  const email = z.string().email().parse(actorEmail);
  const parsedEdit = z
    .object({
      amountCents: z.number().int().nonnegative().optional(),
      planTarget: z.string().min(1).max(100).optional(),
    })
    .refine(e => e.amountCents !== undefined || e.planTarget !== undefined)
    .parse(edit);

  const detail = await getActionDetail(validTenant, validAction);
  if (!detail) return { ok: false, code: 'not_found', message: 'Action not found.' };
  if (detail.action.status !== 'proposed') {
    return { ok: false, code: 'invalid_state', message: 'Only proposed actions can be edited.' };
  }

  const currentAmount = detail.action.amountCents;
  const newAmount = parsedEdit.amountCents ?? currentAmount;
  if (parsedEdit.amountCents !== undefined) {
    if (currentAmount !== null && parsedEdit.amountCents > currentAmount) {
      return { ok: false, code: 'amount_increase', message: 'Amount can only be lowered.' };
    }
  }

  const newParams = { ...detail.action.params };
  if (parsedEdit.planTarget !== undefined) {
    if (detail.action.type !== 'plan_change') {
      return { ok: false, code: 'invalid_edit', message: 'Plan target only applies to plan changes.' };
    }
    const allowed = await allowedPlanTargets(
      validTenant,
      detail.ticket.customerRef,
      accountProvider ?? new DbAccountProvider({ tenantId: validTenant }),
    );
    if (!allowed.includes(parsedEdit.planTarget)) {
      return { ok: false, code: 'plan_not_allowed', message: 'Target plan is not allowed.' };
    }
    newParams.plan = parsedEdit.planTarget;
    newParams.targetPlan = parsedEdit.planTarget;
  }

  // Re-verify the edited proposal against hard limits and policy before saving.
  const activePolicy = await loadActivePolicy(validTenant);
  if (!activePolicy) {
    return { ok: false, code: 'no_policy', message: 'No active policy to verify against.' };
  }
  const facts = await loadCustomerFacts(
    detail.ticket.customerRef,
    accountProvider ?? new DbAccountProvider({ tenantId: validTenant }),
  );
  if (!facts) {
    return { ok: false, code: 'account_not_found', message: 'Customer account facts unavailable.' };
  }
  const verification = verifyProposal(
    {
      actionType: detail.action.type as 'password_reset' | 'plan_change' | 'refund' | 'cancellation',
      amountCents: newAmount ?? 0,
      reason: detail.action.reason,
    },
    facts,
    activePolicy.rules,
  );
  if (verification.result !== 'approved') {
    return {
      ok: false,
      code: 'verification_failed',
      message: `Edited proposal no longer passes policy (${verification.result}).`,
    };
  }

  return withTenant(validTenant, async client => {
    await setActor(client, `human:${email}`, 'action edited via dashboard');
    const update = await client.query(
      `UPDATE app.actions SET amount_cents = $3, params = $4::jsonb
       WHERE id = $1 AND tenant_id = $2 AND status = 'proposed'`,
      [validAction, validTenant, newAmount, JSON.stringify(newParams)],
    );
    if ((update.rowCount ?? 0) === 0) {
      return { ok: false, code: 'invalid_state', message: 'Action is no longer proposed.' };
    }
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, action_id, actor, event, reason)
       VALUES ($1, $2, $3, 'action_edited', $4)`,
      [
        validTenant,
        validAction,
        `human:${email}`,
        JSON.stringify({ amountCents: newAmount, params: newParams }),
      ],
    );
    return { ok: true, status: 'proposed' };
  });
}

async function loadCustomerFacts(
  customerRef: string,
  accountProvider: AccountProvider,
): Promise<z.infer<typeof PolicyFactsSchema> | null> {
  try {
    const account = await accountProvider.getAccount(customerRef);
    return PolicyFactsSchema.parse(account);
  } catch {
    return null;
  }
}

async function allowedPlanTargets(
  tenantId: string,
  customerRef: string,
  accountProvider: AccountProvider,
): Promise<string[]> {
  const targets = new Set<string>();
  const activePolicy = await loadActivePolicy(tenantId);
  const collect = (rules: readonly PolicyRule[]) => {
    for (const rule of rules) {
      for (const condition of rule.conditions) {
        if (condition.field === 'planName' && typeof condition.value === 'string') {
          targets.add(condition.value);
        }
      }
    }
  };
  if (activePolicy) collect(activePolicy.rules);
  try {
    const account = await accountProvider.getAccount(customerRef);
    if (account && typeof account.planName === 'string') targets.add(account.planName);
  } catch {
    // Unknown customer: only policy-derived plans are allowed.
  }
  return [...targets];
}

export async function approveReply(
  tenantId: string,
  outboundId: string,
  userId: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validOutbound = z.string().uuid().parse(outboundId);
  const validUser = z.string().uuid().parse(userId);
  const approved = await approveOutboundMessage(validTenant, validOutbound, validUser);
  if (approved) {
    await withTenant(validTenant, async client => {
      const row = await client.query<{ ticket_id: string }>(
        `SELECT ticket_id FROM app.outbound_messages WHERE id = $1 AND tenant_id = $2`,
        [validOutbound, validTenant],
      );
      const ticketId = row.rows[0]?.ticket_id;
      if (ticketId) {
        await client.query(
          `INSERT INTO app.audit_log (tenant_id, ticket_id, actor, event)
           VALUES ($1, $2, $3, 'reply_approved')`,
          [validTenant, ticketId, `human:${validUser}`],
        );
      }
    });
    await enqueueJob(validTenant, 'send_message', { outboundMessageId: validOutbound });
  }
  return approved;
}

export async function rejectReply(
  tenantId: string,
  outboundId: string,
  actorEmail: string,
  reason: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validOutbound = z.string().uuid().parse(outboundId);
  const email = z.string().email().parse(actorEmail);
  const note = z.string().min(1).max(1000).parse(reason);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.outbound_messages SET status = 'rejected', error = $3
       WHERE id = $1 AND tenant_id = $2 AND status = 'pending_approval'
       RETURNING ticket_id`,
      [validOutbound, validTenant, note],
    );
    const row = result.rows[0] as { ticket_id: string } | undefined;
    if (!row) return false;
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, ticket_id, actor, event, reason)
       VALUES ($1, $2, $3, 'reply_rejected', $4)`,
      [validTenant, row.ticket_id, `human:${email}`, note],
    );
    return true;
  });
}

export async function updateCustomerRecord(
  tenantId: string,
  customerRef: string,
  record: {
    email?: string | null;
    displayName?: string | null;
    planName?: string;
    subscriptionStatus?: string;
    amountPaidCents?: number;
    usageLevel?: string;
    priorRefundCount?: number;
  },
  actorEmail: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const ref = z.string().min(1).max(200).parse(customerRef);
  const email = z.string().email().parse(actorEmail);
  const parsed = z
    .object({
      email: z.string().email().max(320).nullable().optional(),
      displayName: z.string().max(200).nullable().optional(),
      planName: z.string().min(1).max(100).optional(),
      subscriptionStatus: z
        .enum(['active', 'trialing', 'past_due', 'paused', 'cancelled'])
        .optional(),
      amountPaidCents: z.number().int().nonnegative().optional(),
      usageLevel: z.enum(['none', 'low', 'medium', 'high']).optional(),
      priorRefundCount: z.number().int().nonnegative().optional(),
    })
    .parse(record);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.customers SET
         email = COALESCE($3, email),
         display_name = COALESCE($4, display_name),
         plan_name = COALESCE($5, plan_name),
         subscription_status = COALESCE($6, subscription_status),
         amount_paid_cents = COALESCE($7, amount_paid_cents),
         usage_level = COALESCE($8, usage_level),
         prior_refund_count = COALESCE($9, prior_refund_count)
       WHERE tenant_id = $1 AND customer_ref = $2`,
      [
        validTenant,
        ref,
        parsed.email ?? null,
        parsed.displayName ?? null,
        parsed.planName ?? null,
        parsed.subscriptionStatus ?? null,
        parsed.amountPaidCents ?? null,
        parsed.usageLevel ?? null,
        parsed.priorRefundCount ?? null,
      ],
    );
    if ((result.rowCount ?? 0) === 0) return false;
    await client.query(
      `INSERT INTO app.audit_log (tenant_id, actor, event, reason)
       VALUES ($1, $2, 'customer_edited', $3)`,
      [validTenant, `human:${email}`, `customer_ref=${ref}`],
    );
    return true;
  });
}

export async function updatePendingReplyBody(
  tenantId: string,
  outboundId: string,
  body: string,
): Promise<boolean> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validOutbound = z.string().uuid().parse(outboundId);
  const text = z.string().min(1).max(10000).parse(body);
  return withTenant(validTenant, async client => {
    const result = await client.query(
      `UPDATE app.outbound_messages SET body = $3
       WHERE id = $1 AND tenant_id = $2 AND status = 'pending_approval'
       RETURNING id`,
      [validOutbound, validTenant, text],
    );
    return result.rows.length > 0;
  });
}

export async function rerunTicketAgent(
  tenantId: string,
  ticketId: string,
): Promise<{ ok: boolean; code?: string; jobId?: string | null }> {
  const validTenant = TenantIdSchema.parse(tenantId);
  const validTicket = z.string().uuid().parse(ticketId);
  // Limit: 3 run_ticket jobs per ticket per day.
  const count = await withTenant(validTenant, async client => {
    const result = await client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM app.jobs
       WHERE tenant_id = $1 AND ticket_id = $2 AND kind = 'run_ticket'
         AND created_at > now() - interval '24 hours'`,
      [validTenant, validTicket],
    );
    return Number(result.rows[0]?.n ?? '0');
  });
  if (count >= 3) {
    return { ok: false, code: 'rerun_limit' };
  }
  const jobId = await enqueueJob(validTenant, 'run_ticket', {}, validTicket);
  return jobId ? { ok: true, jobId } : { ok: false, code: 'duplicate_active_run' };
}
