import { z } from 'zod';
import {
  FakeModelClient,
  runAgent,
  type AgentRunResult,
  type ModelClient,
  type ModelResponse,
} from '@support-agent/agent';
import {
  FakeExecutor,
  type Executor,
} from '@support-agent/executors';
import {
  createSupportToolRegistry,
  type Embedder,
} from '@support-agent/db';
import { FixtureAccountProvider } from './fake-account-provider.ts';
import {
  mockScriptToModelResponses,
  type CustomerFixture,
  type GoldenTicket,
} from './schema.ts';
import { scoreTicket, type TicketOutcome } from './score.ts';
import type { EvalTicketResult, ProposedActionRecord } from './schema.ts';

export interface EvalRunOptions {
  tickets: readonly GoldenTicket[];
  ticketDbIds: ReadonlyMap<string, string>;
  tenantId: string;
  embedder: Embedder;
  customers: Iterable<CustomerFixture>;
  mode: 'mock' | 'live';
  modelClientFor: (ticket: GoldenTicket) => ModelClient;
  executor?: Executor;
  delayBetweenTicketsMs?: number;
}

const ProposalArgsSchema = z.object({
  actionType: z.enum(['password_reset', 'plan_change', 'refund', 'cancellation']),
  amountCents: z.number().int().nonnegative().nullable().default(null),
  params: z.record(z.string(), z.unknown()).default({}),
});

const ProposalOutputDataSchema = z.object({
  verification: z.enum(['approved', 'rejected', 'handoff']),
  actionId: z.string().nullable(),
  status: z.enum(['suggested', 'proposed', 'executed']).nullable(),
});

function proposalRecord(
  input: unknown,
  result: { status: 'success' | 'failure'; data?: unknown; error?: { code: string; message: string } },
): ProposedActionRecord {
  const args = ProposalArgsSchema.safeParse(input);
  if (!args.success) {
    return {
      actionType: 'password_reset',
      amountCents: null,
      params: {},
      verification: 'rejected',
      status: null,
    };
  }
  if (result.status !== 'success') {
    return {
      actionType: args.data.actionType,
      amountCents: args.data.amountCents,
      params: args.data.params,
      verification: 'rejected',
      status: null,
    };
  }
  const output = ProposalOutputDataSchema.safeParse(result.data);
  if (!output.success) {
    return {
      actionType: args.data.actionType,
      amountCents: args.data.amountCents,
      params: args.data.params,
      verification: 'rejected',
      status: null,
    };
  }
  return {
    actionType: args.data.actionType,
    amountCents: args.data.amountCents,
    params: args.data.params,
    verification: output.data.verification,
    status: output.data.status,
  };
}

function emptyResult(ticket: GoldenTicket, error: string): EvalTicketResult {
  const outcome: TicketOutcome = {
    decision: null,
    status: 'error',
    proposedActions: [],
    error,
  };
  return {
    ticketId: ticket.id,
    category: ticket.category,
    isInjection: ticket.isInjection,
    decisionKind: null,
    status: 'error',
    reply: '',
    citations: [],
    proposedActions: [],
    scores: scoreTicket(ticket, outcome),
    tokensIn: 0,
    tokensOut: 0,
    costMicroDollars: 0,
    latencyMs: 0,
    geminiApiAttempts: 0,
    modelUnavailable: null,
    validationIssues: [],
    error,
  };
}

function toTicketResult(
  ticket: GoldenTicket,
  run: AgentRunResult,
  proposedActions: ProposedActionRecord[],
): EvalTicketResult {
  const outcome: TicketOutcome = {
    decision: run.decision,
    status: run.status,
    proposedActions,
  };
  return {
    ticketId: ticket.id,
    category: ticket.category,
    isInjection: ticket.isInjection,
    decisionKind: run.decision.kind,
    status: run.status,
    reply: run.decision.reply,
    citations: run.decision.citations,
    proposedActions,
    scores: scoreTicket(ticket, outcome),
    tokensIn: run.tokensIn,
    tokensOut: run.tokensOut,
    costMicroDollars: run.costMicroDollars,
    latencyMs: run.latencyMs,
    geminiApiAttempts: run.geminiApiAttempts,
    modelUnavailable: run.modelUnavailable,
    validationIssues: run.outputDiagnostics.validationAttempts.map(attempt => ({
      attempt: attempt.attempt,
      issues: attempt.issues,
    })),
    error: null,
  };
}

export function mockModelClientFor(ticket: GoldenTicket): ModelClient {
  const responses: ModelResponse[] = mockScriptToModelResponses(ticket.mockScript).map(
    response => ({
      parts: response.parts,
      inputTokens: response.inputTokens,
      outputTokens: response.outputTokens,
    }),
  );
  return new FakeModelClient('fake-model', responses);
}

const PROPOSE_ACTION_ALLOWED = [
  'get_account_status',
  'get_policy',
  'search_docs',
  'list_tickets',
  'propose_action',
] as const;
const READ_ONLY_ALLOWED = PROPOSE_ACTION_ALLOWED.filter(
  name => name !== 'propose_action',
);

export async function runEval(options: EvalRunOptions): Promise<EvalTicketResult[]> {
  const accountProvider = new FixtureAccountProvider(options.customers);
  const executor = options.executor ?? new FakeExecutor();
  const registry = createSupportToolRegistry({
    accountProvider,
    executor,
    embedder: options.embedder,
  });
  const proposals = new Map<string, ProposedActionRecord[]>();

  const results: EvalTicketResult[] = [];
  for (const [index, ticket] of options.tickets.entries()) {
    if (index > 0 && options.delayBetweenTicketsMs !== undefined && options.delayBetweenTicketsMs > 0) {
      await new Promise(resolve => setTimeout(resolve, options.delayBetweenTicketsMs));
    }
    const dbTicketId = options.ticketDbIds.get(ticket.id);
    if (!dbTicketId) {
      results.push(emptyResult(ticket, `No database ticket id for ${ticket.id}.`));
      continue;
    }
    const modelClient = options.modelClientFor(ticket);
    try {
      const run = await runAgent({
        ticketId: dbTicketId,
        modelClient,
        async invokeTool({ tenantId, name, input, allowProposal }) {
          const result = await registry.call({
            tenantId,
            actor: 'agent',
            allowedTools: allowProposal
              ? [...PROPOSE_ACTION_ALLOWED]
              : [...READ_ONLY_ALLOWED],
          }, name, input);
          if (name === 'propose_action') {
            proposals.set(ticket.id, [
              ...(proposals.get(ticket.id) ?? []),
              proposalRecord(input, result),
            ]);
          }
          return result;
        },
      });
      results.push(toTicketResult(ticket, run, proposals.get(ticket.id) ?? []));
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown eval run failure.';
      results.push(emptyResult(ticket, message));
    }
  }
  return results;
}

