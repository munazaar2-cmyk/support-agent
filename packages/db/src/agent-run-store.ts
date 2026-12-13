import { z } from 'zod';
import { TicketTagSchema, TenantIdSchema } from '@support-agent/core';
import { resolveTicketTenant, withTenant } from './pool.ts';

const TicketRunRowSchema = z.object({
  id: z.string().uuid(),
  tenant_id: TenantIdSchema,
  subject: z.string().min(1),
  customer_ref: z.string().min(1),
  tenant_name: z.string().min(1),
  tag: TicketTagSchema,
  channel: z.enum(['widget', 'email', 'api', 'dashboard']),
  identity_verified: z.boolean(),
  email_matched: z.boolean(),
});

export type TicketAccessLevel = 'full' | 'email_matched' | 'anonymous';

export interface AgentTicket {
  id: string;
  tenantId: string;
  tenantName: string;
  customerRef: string;
  subject: string;
  tag: z.infer<typeof TicketTagSchema>;
  customerMessages: string[];
  accessLevel: TicketAccessLevel;
}

export interface StoredAgentRun {
  tenantId: string;
  ticketId: string;
  runId: string;
  model: string;
}

export interface AgentToolCallRecord {
  tool: string;
  input: unknown;
  output: unknown;
  status: 'success' | 'failure';
  durationMs: number;
}

export const AgentOutputDiagnosticsSchema = z.object({
  validationAttempts: z.array(z.object({
    attempt: z.number().int().positive(),
    rawModelOutput: z.string().max(4000),
    issues: z.array(z.object({
      path: z.string(),
      message: z.string(),
    }).strict()).max(100),
  }).strict()).max(2),
}).strict();

export type AgentOutputDiagnostics = z.infer<typeof AgentOutputDiagnosticsSchema>;

export interface AgentRunCompletion {
  status: 'completed' | 'handed_off' | 'failed';
  tokensIn: number;
  tokensOut: number;
  costMicroDollars: number;
  latencyMs: number;
  decision: unknown;
  outputDiagnostics: AgentOutputDiagnostics;
}

export async function loadAgentTicket(ticketId: string): Promise<AgentTicket | null> {
  const validatedTicketId = z.string().uuid().parse(ticketId);
  const tenantId = await resolveTicketTenant(validatedTicketId);
  if (!tenantId) {
    return null;
  }
  return withTenant(tenantId, async client => {
    const ticketResult = await client.query(
      `SELECT ticket.id, ticket.tenant_id, left(ticket.subject, 1000) AS subject,
              ticket.customer_ref, tenant.name AS tenant_name, ticket.tag,
              ticket.channel, ticket.identity_verified, ticket.email_matched
       FROM app.tickets AS ticket
       JOIN app.tenants AS tenant ON tenant.id = ticket.tenant_id
       WHERE ticket.id = $1`,
      [validatedTicketId],
    );
    const rawTicket = ticketResult.rows[0];
    if (!rawTicket) {
      return null;
    }
    const ticket = TicketRunRowSchema.parse(rawTicket);
    const messageResult = await client.query(
      `SELECT left(body, 1500) AS body FROM app.messages
       WHERE ticket_id = $1 AND role = 'customer'
       ORDER BY created_at DESC, id DESC LIMIT 8`,
      [ticket.id],
    );
    const customerMessages = z.array(z.object({ body: z.string() }))
      .parse(messageResult.rows)
      .reverse()
      .map(row => row.body);
    const accessLevel: TicketAccessLevel =
      ticket.identity_verified ||
      ticket.channel === 'api' ||
      ticket.channel === 'dashboard'
        ? 'full'
        : ticket.channel === 'email' && ticket.email_matched
          ? 'email_matched'
          : 'anonymous';
    return {
      id: ticket.id,
      tenantId: ticket.tenant_id,
      tenantName: ticket.tenant_name,
      customerRef: ticket.customer_ref,
      subject: ticket.subject,
      tag: ticket.tag,
      customerMessages,
      accessLevel,
    };
  });
}

export async function createAgentRun(
  ticket: AgentTicket,
  model: string,
): Promise<StoredAgentRun> {
  const validated = z.object({
    ticketId: z.string().uuid(),
    tenantId: TenantIdSchema,
    model: z.string().trim().min(1).max(200),
  }).parse({ ticketId: ticket.id, tenantId: ticket.tenantId, model });
  return withTenant(validated.tenantId, async client => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO app.runs (tenant_id, ticket_id, model)
       VALUES ($1, $2, $3) RETURNING id`,
      [validated.tenantId, validated.ticketId, validated.model],
    );
    const runId = z.string().uuid().parse(result.rows[0]?.id);
    return {
      tenantId: validated.tenantId,
      ticketId: validated.ticketId,
      runId,
      model: validated.model,
    };
  });
}

export async function recordAgentToolCall(
  run: StoredAgentRun,
  record: AgentToolCallRecord,
): Promise<void> {
  const validated = z.object({
    tenantId: TenantIdSchema,
    runId: z.string().uuid(),
    tool: z.string().min(1).max(128),
    input: z.unknown(),
    output: z.unknown(),
    status: z.enum(['success', 'failure']),
    durationMs: z.number().int().nonnegative(),
  }).parse({
    ...record,
    tenantId: run.tenantId,
    runId: run.runId,
  });
  await withTenant(validated.tenantId, async client => {
    await client.query(
      `INSERT INTO app.tool_calls
         (tenant_id, run_id, tool, input, output, status, duration_ms)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
      [
        validated.tenantId,
        validated.runId,
        validated.tool,
        JSON.stringify(validated.input),
        JSON.stringify(validated.output),
        validated.status,
        validated.durationMs,
      ],
    );
  });
}

export async function completeAgentRun(
  run: StoredAgentRun,
  completion: AgentRunCompletion,
): Promise<void> {
  const validated = z.object({
    status: z.enum(['completed', 'handed_off', 'failed']),
    tokensIn: z.number().int().nonnegative(),
    tokensOut: z.number().int().nonnegative(),
    costMicroDollars: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    latencyMs: z.number().int().nonnegative(),
    decision: z.unknown(),
    outputDiagnostics: AgentOutputDiagnosticsSchema,
  }).parse(completion);
  const costCents = Math.round(validated.costMicroDollars / 10_000);
  await withTenant(run.tenantId, async client => {
    await client.query(
      `UPDATE app.runs
       SET status = $3, tokens_in = $4, tokens_out = $5, cost_cents = $6,
           cost_micro_dollars = $7, latency_ms = $8, decision = $9::jsonb,
           output_diagnostics = $10::jsonb, completed_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [
        run.tenantId,
        run.runId,
        validated.status,
        validated.tokensIn,
        validated.tokensOut,
        costCents,
        validated.costMicroDollars,
        validated.latencyMs,
        JSON.stringify(validated.decision),
        JSON.stringify(validated.outputDiagnostics),
      ],
    );
    if (validated.status === 'handed_off') {
      await client.query(
        `UPDATE app.tickets SET status = 'handed_off'
         WHERE tenant_id = $1 AND id = $2 AND status <> 'resolved'`,
        [run.tenantId, run.ticketId],
      );
    }
  });
}
