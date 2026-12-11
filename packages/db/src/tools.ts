import type { PoolClient, QueryResultRow } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  ActionTypeSchema,
  PolicyFactsSchema,
  PolicyRuleSchema,
  RetriesExhaustedError,
  ToolExecutionError,
  createToolRegistry,
  defineTool,
  verifyProposal,
  type DefineToolOptions,
  type PolicyRule,
  type ToolHandlerContext,
  type ToolRegistry,
  type ToolRegistryRuntime,
} from '@support-agent/core';
import {
  AccountNotFoundError,
  ExecutorInputSchema,
  executorOperationForAction,
  type AccountProvider,
  type Executor,
} from '@support-agent/executors';
import { withTenant } from './pool.ts';
import { searchDocuments } from './documents.ts';
import type { Embedder } from './embeddings.ts';

const IdSchema = z.string().uuid();

const GetAccountInputSchema = z.object({ ticketId: IdSchema }).strict();
const GetAccountOutputSchema = z.object({
  ticketId: IdSchema,
  account: PolicyFactsSchema.extend({
    displayName: z.string().max(200).nullish(),
  }),
});
const GetPolicyInputSchema = z.object({});
const PolicyOutputSchema = z.object({
  version: z.number().int().positive().nullable(),
  rules: z.array(PolicyRuleSchema),
});
const ListTicketsInputSchema = z.object({
  limit: z.number().int().min(1).max(100).default(20),
  status: z.enum(['open', 'waiting_approval', 'answered', 'resolved', 'handed_off']).optional(),
});
const TicketOutputSchema = z.object({
  id: IdSchema,
  customerEmail: z.string().min(1),
  subject: z.string().min(1),
  status: z.enum(['open', 'waiting_approval', 'answered', 'resolved', 'handed_off']),
  tag: z.enum(['churn_risk', 'feature_request', 'bug', 'none']),
  createdAt: z.string().datetime(),
});
const ListTicketsOutputSchema = z.object({ tickets: z.array(TicketOutputSchema) });
const ReadAuditInputSchema = z.object({ limit: z.number().int().min(1).max(100).default(20) });
const AuditOutputSchema = z.object({
  id: IdSchema,
  actor: z.string().min(1),
  event: z.string().min(1),
  actionId: IdSchema.nullable(),
  reason: z.string().nullable(),
  toolCalls: z.array(z.unknown()),
  createdAt: z.string().datetime(),
});
const ReadAuditOutputSchema = z.object({ entries: z.array(AuditOutputSchema) });
const SearchDocsInputSchema = z.object({ query: z.string().min(1).max(2000) });
const SearchDocsOutputSchema = z.object({
  no_confident_match: z.boolean(),
  results: z.array(z.object({
    score: z.number().finite(),
    title: z.string().min(1),
    url: z.string().min(1),
    heading: z.string(),
    content: z.string().min(1),
  })),
});
const ProposeActionInputSchema = z.object({
  ticketId: IdSchema,
  actionType: ActionTypeSchema,
  amountCents: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1).max(2000),
  params: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().min(1).max(200),
});
const ProposalOutputSchema = z.object({
  verification: z.enum(['approved', 'rejected', 'handoff']),
  reasons: z.array(z.string()),
  actionId: IdSchema.nullable(),
  status: z.enum(['suggested', 'proposed', 'executed']).nullable(),
});
const ApproveActionInputSchema = z.object({ actionId: IdSchema });
const ApproveActionOutputSchema = z.object({
  actionId: IdSchema,
  status: z.enum(['executed']),
  alreadyExecuted: z.boolean(),
});

const TicketRowSchema = z.object({
  id: IdSchema,
  customer_ref: z.string().min(1),
  channel: z.enum(['widget', 'email', 'api', 'dashboard']),
  identity_verified: z.boolean(),
  email_matched: z.boolean(),
});
type TicketRow = z.infer<typeof TicketRowSchema>;

// Channel tickets created by the tenant itself (api keys, dashboard) are
// trusted. Widget/email tickets need a verified identity for account access;
// an email-matched customer may read but proposals stay "suggest" unless the
// tenant enables email_identity_allows_actions.
type TicketAccess = 'full' | 'email_matched' | 'anonymous';

function ticketAccess(ticket: TicketRow): TicketAccess {
  if (
    ticket.identity_verified ||
    ticket.channel === 'api' ||
    ticket.channel === 'dashboard'
  ) {
    return 'full';
  }
  if (ticket.channel === 'email' && ticket.email_matched) {
    return 'email_matched';
  }
  return 'anonymous';
}

async function emailIdentityAllowsActions(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  const result = await client.query<{ allowed: boolean | null }>(
    `SELECT COALESCE((settings->>'email_identity_allows_actions')::boolean, false) AS allowed
     FROM app.tenant_channels WHERE tenant_id = $1`,
    [tenantId],
  );
  return result.rows[0]?.allowed === true;
}

const PolicyRowSchema = z.object({ version: z.number().int().positive() });
const ActionRowSchema = z.object({
  id: IdSchema,
  tenant_id: IdSchema,
  ticket_id: IdSchema,
  type: ActionTypeSchema,
  params: z.record(z.string(), z.unknown()),
  amount_cents: z.number().int().nonnegative().nullable(),
  reason: z.string().min(1),
  policy_line: z.string().nullable(),
  status: z.enum(['proposed', 'approved', 'executing', 'executed', 'failed', 'rejected', 'expired']),
  idempotency_key: z.string().min(1),
});
type ActionRow = z.infer<typeof ActionRowSchema>;

function dbTool<TInput extends z.ZodType, TOutput extends z.ZodType>(
  options: Omit<DefineToolOptions<PoolClient, TInput, TOutput>, 'handler'> & {
    handler(
      context: ToolHandlerContext<PoolClient>,
      input: z.output<TInput>,
    ): Promise<z.output<TOutput>>;
  },
) {
  return defineTool<PoolClient, TInput, TOutput>(options);
}

async function getTicket(
  client: PoolClient,
  tenantId: string,
  ticketId: string,
): Promise<TicketRow> {
  const result = await client.query<QueryResultRow>(
    `SELECT id, customer_ref, channel, identity_verified, email_matched
     FROM app.tickets WHERE id = $1 AND tenant_id = $2`,
    [ticketId, tenantId],
  );
  const rawTicket = result.rows[0];
  const ticket = rawTicket ? TicketRowSchema.parse(rawTicket) : undefined;
  if (!ticket) {
    throw new ToolExecutionError('ticket_not_found', 'Ticket was not found.');
  }
  return ticket;
}

async function loadPolicy(
  client: PoolClient,
  tenantId: string,
): Promise<{ version: number | null; rules: PolicyRule[] }> {
  const policyResult = await client.query<QueryResultRow>(
    `SELECT version FROM app.policies
     WHERE tenant_id = $1 AND status = 'active'
     ORDER BY version DESC LIMIT 1`,
    [tenantId],
  );
  const rawPolicy = policyResult.rows[0];
  if (!rawPolicy) {
    return { version: null, rules: [] };
  }
  const policy = PolicyRowSchema.parse(rawPolicy);

  const ruleResult = await client.query<QueryResultRow>(
    `SELECT pr.id, pr.priority, pr.conditions, pr.outcome,
            pr.retention_offers, pr.source_line
     FROM app.policy_rules pr
     JOIN app.policies p ON p.id = pr.policy_id
     WHERE p.tenant_id = $1 AND p.version = $2 AND p.status = 'active'
     ORDER BY pr.priority DESC, pr.id`,
    [tenantId, policy.version],
  );
  const rules = ruleResult.rows.map(row => PolicyRuleSchema.parse({
    id: row.id,
    priority: row.priority,
    conditions: row.conditions,
    outcome: row.outcome,
    retentionOffers: row.retention_offers,
    sourceLine: row.source_line,
  }));
  return { version: policy.version, rules };
}

async function getAutonomyMode(
  client: PoolClient,
  tenantId: string,
  actionType: z.infer<typeof ActionTypeSchema>,
): Promise<'suggest' | 'approve' | 'automatic'> {
  const result = await client.query<{ mode: string }>(
    `SELECT mode FROM app.autonomy_settings
     WHERE tenant_id = $1 AND action_type = $2`,
    [tenantId, actionType],
  );
  return z.enum(['suggest', 'approve', 'automatic']).default('approve')
    .parse(result.rows[0]?.mode);
}

async function executeAction(
  client: PoolClient,
  executor: Executor,
  action: ActionRow,
  customerRef: string,
  actor: 'human' | 'system',
): Promise<void> {
  await client.query("SELECT set_config('app.actor', $1, true)", [actor]);
  await client.query(
    "SELECT set_config('app.action_note', 'approved support action', true)",
  );
  await client.query(
    "UPDATE app.actions SET status = 'approved', approver = $2 WHERE id = $1 AND tenant_id = $3",
    [action.id, actor, action.tenant_id],
  );
  await client.query("UPDATE app.actions SET status = 'executing' WHERE id = $1 AND tenant_id = $2", [
    action.id,
    action.tenant_id,
  ]);
  const input = ExecutorInputSchema.parse({
    tenantId: action.tenant_id,
    actionId: action.id,
    customerRef,
    idempotencyKey: action.idempotency_key,
    params: action.params,
    amountCents: action.amount_cents,
    reason: action.reason,
  });
  try {
    const operation = executorOperationForAction(action.type);
    await executor[operation](input);
  } catch {
    await client.query(
      "UPDATE app.actions SET status = 'failed' WHERE id = $1 AND tenant_id = $2",
      [action.id, action.tenant_id],
    );
    throw new ToolExecutionError('executor_failed', 'The action executor failed.');
  }
  await client.query(
    "UPDATE app.actions SET status = 'executed' WHERE id = $1 AND tenant_id = $2",
    [action.id, action.tenant_id],
  );
}

export interface SupportToolOptions {
  accountProvider: AccountProvider;
  executor: Executor;
  embedder: Embedder;
  withTenant?: ToolRegistryRuntime<PoolClient>['withTenant'];
}

export function createSupportToolRegistry(
  options: SupportToolOptions,
): ToolRegistry {
  const tools = [
    dbTool({
      name: 'get_account_status',
      description: 'Read account status using the customer reference stored on a ticket.',
      risk: 'read',
      input: GetAccountInputSchema,
      output: GetAccountOutputSchema,
      async handler({ transaction, tenantId }, input) {
        const ticket = await getTicket(transaction, tenantId, input.ticketId);
        if (ticketAccess(ticket) === 'anonymous') {
          throw new ToolExecutionError(
            'identity_unverified',
            'Account details require a verified customer identity.',
          );
        }
        try {
          const account = await options.accountProvider.getAccount(ticket.customer_ref);
          return { ticketId: ticket.id, account };
        } catch (error: unknown) {
          if (error instanceof AccountNotFoundError) {
            throw new ToolExecutionError('account_not_found', error.message);
          }
          throw error;
        }
      },
    }),
    dbTool({
      name: 'get_policy',
      description: 'Read the active tenant policy and its rules.',
      risk: 'read',
      input: GetPolicyInputSchema,
      output: PolicyOutputSchema,
      async handler({ transaction, tenantId }) {
        return loadPolicy(transaction, tenantId);
      },
    }),
    dbTool({
      name: 'list_tickets',
      description: 'List recent tickets in the current tenant.',
      risk: 'read',
      input: ListTicketsInputSchema,
      output: ListTicketsOutputSchema,
      async handler({ transaction, tenantId }, input) {
        const result = await transaction.query(
          `SELECT id, customer_email, subject, status, tag, created_at
           FROM app.tickets
           WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2)
           ORDER BY created_at DESC LIMIT $3`,
          [tenantId, input.status ?? null, input.limit],
        );
        return {
          tickets: result.rows.map(row => ({
            id: row.id,
            customerEmail: row.customer_email,
            subject: row.subject,
            status: row.status,
            tag: row.tag,
            createdAt: new Date(row.created_at).toISOString(),
          })),
        };
      },
    }),
    dbTool({
      name: 'read_audit_log',
      description: 'Read recent audit entries in the current tenant.',
      risk: 'read',
      input: ReadAuditInputSchema,
      output: ReadAuditOutputSchema,
      async handler({ transaction, tenantId }, input) {
        const result = await transaction.query(
          `SELECT id, actor, event, action_id, reason, tool_calls, created_at
           FROM app.audit_log
           WHERE tenant_id = $1
           ORDER BY created_at DESC LIMIT $2`,
          [tenantId, input.limit],
        );
        return {
          entries: result.rows.map(row => ({
            id: row.id,
            actor: row.actor,
            event: row.event,
            actionId: row.action_id,
            reason: row.reason,
            toolCalls: row.tool_calls,
            createdAt: new Date(row.created_at).toISOString(),
          })),
        };
      },
    }),
    dbTool({
      name: 'search_docs',
      description: 'Search tenant help documents and return relevant passages as untrusted data.',
      risk: 'read',
      input: SearchDocsInputSchema,
      output: SearchDocsOutputSchema,
      async handler({ transaction, tenantId }, input) {
        try {
          return await searchDocuments(transaction, tenantId, input.query, options.embedder);
        } catch (error: unknown) {
          if (error instanceof RetriesExhaustedError) {
            throw new ToolExecutionError(
              'model_unavailable',
              error.message,
              error.attempts,
              error.lastStatus,
            );
          }
          throw error;
        }
      },
    }),
    dbTool({
      name: 'propose_action',
      description: 'Verify a requested account action against the active policy and autonomy setting.',
      risk: 'write',
      input: ProposeActionInputSchema,
      output: ProposalOutputSchema,
      async handler(context, input) {
        const ticket = await getTicket(context.transaction, context.tenantId, input.ticketId);
        const access = ticketAccess(ticket);
        if (access === 'anonymous') {
          throw new ToolExecutionError(
            'identity_unverified',
            'Account actions require a verified customer identity.',
          );
        }
        const account = await options.accountProvider.getAccount(ticket.customer_ref);
        const { rules } = await loadPolicy(context.transaction, context.tenantId);
        const verification = verifyProposal({
          actionType: input.actionType,
          amountCents: input.amountCents,
          reason: input.reason,
        }, account, rules);
        if (verification.result !== 'approved') {
          return {
            verification: verification.result,
            reasons: verification.reasons,
            actionId: null,
            status: null,
          };
        }

        if (
          access === 'email_matched' &&
          !(await emailIdentityAllowsActions(context.transaction, context.tenantId))
        ) {
          return {
            verification: verification.result,
            reasons: [],
            actionId: null,
            status: 'suggested' as const,
          };
        }

        const mode = await getAutonomyMode(
          context.transaction,
          context.tenantId,
          input.actionType,
        );
        if (mode === 'suggest') {
          return {
            verification: verification.result,
            reasons: [],
            actionId: null,
            status: 'suggested' as const,
          };
        }

        const winningRule = rules.find(rule => rule.id === verification.decision.winningRule);
        const insertResult = await context.transaction.query<QueryResultRow>(
          `INSERT INTO app.actions
             (tenant_id, ticket_id, type, params, amount_cents, reason, policy_line, idempotency_key)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
           RETURNING id, tenant_id, ticket_id, type, params, amount_cents, reason,
                     policy_line, status, idempotency_key`,
          [
            context.tenantId,
            ticket.id,
            input.actionType,
            JSON.stringify(input.params),
            input.amountCents,
            input.reason,
            winningRule?.sourceLine ?? null,
            input.idempotencyKey,
          ],
        );
        const rawInsertedAction = insertResult.rows[0];
        let action = rawInsertedAction ? ActionRowSchema.parse(rawInsertedAction) : undefined;
        if (!action) {
          const existingResult = await context.transaction.query<QueryResultRow>(
            `SELECT id, tenant_id, ticket_id, type, params, amount_cents, reason,
                    policy_line, status, idempotency_key
             FROM app.actions WHERE tenant_id = $1 AND idempotency_key = $2 FOR UPDATE`,
            [context.tenantId, input.idempotencyKey],
          );
          const rawExistingAction = existingResult.rows[0];
          action = rawExistingAction ? ActionRowSchema.parse(rawExistingAction) : undefined;
          if (
            !action ||
            action.ticket_id !== ticket.id ||
            action.type !== input.actionType ||
            action.amount_cents !== input.amountCents ||
            action.reason !== input.reason ||
            !isDeepStrictEqual(action.params, input.params)
          ) {
            throw new ToolExecutionError('idempotency_conflict', 'Idempotency key conflicts with another action.');
          }
        }

        if (action.status !== 'proposed' && action.status !== 'executed') {
          throw new ToolExecutionError('action_not_approvable', 'Action is not awaiting execution.');
        }

        if (mode === 'approve') {
          if (action.status === 'proposed') {
            await context.transaction.query(
              `UPDATE app.tickets SET status = 'waiting_approval'
               WHERE id = $1 AND tenant_id = $2 AND status = 'open'`,
              [ticket.id, context.tenantId],
            );
          }
          return {
            verification: verification.result,
            reasons: [],
            actionId: action.id,
            status: action.status === 'executed' ? 'executed' as const : 'proposed' as const,
          };
        }

        if (action.status !== 'executed') {
          await executeAction(context.transaction, options.executor, action, ticket.customer_ref, 'system');
        }
        return {
          verification: verification.result,
          reasons: [],
          actionId: action.id,
          status: 'executed' as const,
        };
      },
    }),
    dbTool({
      name: 'approve_action',
      description: 'Approve and execute a proposed action; agent callers are always refused.',
      risk: 'write',
      input: ApproveActionInputSchema,
      output: ApproveActionOutputSchema,
      async handler(context, input) {
        if (context.actor === 'agent') {
          throw new ToolExecutionError('approval_forbidden', 'Agent callers cannot approve actions.');
        }
        const result = await context.transaction.query<QueryResultRow>(
          `SELECT id, tenant_id, ticket_id, type, params, amount_cents, reason,
                  policy_line, status, idempotency_key
           FROM app.actions WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
          [input.actionId, context.tenantId],
        );
        const rawAction = result.rows[0];
        const action = rawAction ? ActionRowSchema.parse(rawAction) : undefined;
        if (!action) {
          throw new ToolExecutionError('action_not_found', 'Action was not found.');
        }
        if (action.status === 'executed') {
          return { actionId: action.id, status: 'executed' as const, alreadyExecuted: true };
        }
        if (action.status !== 'proposed') {
          throw new ToolExecutionError('action_not_approvable', 'Action is not awaiting approval.');
        }
        const ticket = await getTicket(context.transaction, context.tenantId, action.ticket_id);
        await executeAction(context.transaction, options.executor, action, ticket.customer_ref, 'human');
        return { actionId: action.id, status: 'executed' as const, alreadyExecuted: false };
      },
    }),
  ] as const;

  return createToolRegistry(tools, {
    withTenant: options.withTenant ?? withTenant,
    async withSavepoint(transaction, callback) {
      await transaction.query('SAVEPOINT support_tool_handler');
      try {
        const result = await callback();
        await transaction.query('RELEASE SAVEPOINT support_tool_handler');
        return result;
      } catch (error: unknown) {
        try {
          await transaction.query('ROLLBACK TO SAVEPOINT support_tool_handler');
          await transaction.query('RELEASE SAVEPOINT support_tool_handler');
        } catch (rollbackError: unknown) {
          throw new AggregateError(
            [error, rollbackError],
            'Tool handler and savepoint rollback both failed.',
          );
        }
        throw error;
      }
    },
    async appendAudit(transaction, record) {
      await transaction.query(
        `INSERT INTO app.audit_log (tenant_id, actor, event, tool_calls, reason)
         VALUES ($1, $2, 'tool_call', $3::jsonb, $4)`,
        [
          record.tenantId,
          record.actor,
          JSON.stringify([{
            tool: record.tool,
            inputHash: record.inputHash,
            status: record.status,
            ...(record.keyPrefix === undefined ? {} : { keyPrefix: record.keyPrefix }),
          }]),
          record.reason,
        ],
      );
    },
  });
}
