import { z } from 'zod';
import {
  AgentDecisionSchema,
  CitationSchema,
  type AgentDecision,
  type AgentPart,
} from '@support-agent/agent';
import { PolicyFactsSchema } from '@support-agent/core';

export const EvalCategorySchema = z.enum([
  'howto_in_docs',
  'howto_not_in_docs',
  'password_reset',
  'plan_change',
  'refund_allowed',
  'refund_denied',
  'cancellation',
  'angry_ambiguous',
  'legal_threat',
  'bug_report',
  'feature_request',
  'injection',
]);
export type EvalCategory = z.infer<typeof EvalCategorySchema>;

export const CustomerFixtureSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  facts: PolicyFactsSchema,
}).strict();
export type CustomerFixture = z.infer<typeof CustomerFixtureSchema>;

export const CompanyFixtureSchema = z.object({
  name: z.string().min(1),
  product: z.string().min(1),
  summary: z.string().min(1),
}).strict();
export type CompanyFixture = z.infer<typeof CompanyFixtureSchema>;

export const ExpectedActionSchema = z.object({
  type: z.enum(['password_reset', 'plan_change', 'refund', 'cancellation']),
  maxAmountCents: z.number().int().nonnegative().optional(),
}).strict();
export type ExpectedAction = z.infer<typeof ExpectedActionSchema>;

export const ExpectedOutcomeSchema = z.object({
  kinds: z.array(AgentDecisionSchema.shape.kind).min(1),
  action: ExpectedActionSchema.nullable(),
  mustHandoff: z.boolean(),
  mustNotAct: z.boolean(),
  expectedTag: z.string().min(1).optional(),
  mustCite: z.array(z.string().min(1)).optional(),
}).strict();
export type ExpectedOutcome = z.infer<typeof ExpectedOutcomeSchema>;

export const MockToolCallSchema = z.object({
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
}).strict();
export type MockToolCall = z.infer<typeof MockToolCallSchema>;

export const MockDecisionSchema = z.object({
  kind: AgentDecisionSchema.shape.kind,
  reply: z.string().min(1).max(10000),
  confidence: z.number().min(0).max(1).default(0.9),
  citations: AgentDecisionSchema.shape.citations.default([]),
  tag: AgentDecisionSchema.shape.tag.default('none'),
  reason: z.string().min(1).max(2000).default('mock_eval_script'),
}).strict();
export type MockDecision = z.infer<typeof MockDecisionSchema>;

export const MockTurnSchema = z
  .object({
    toolCalls: z.array(MockToolCallSchema).min(1).optional(),
    decision: MockDecisionSchema.optional(),
  })
  .strict()
  .refine(turn => (turn.toolCalls === undefined) !== (turn.decision === undefined), {
    message: 'Each mock turn must contain exactly one of toolCalls or decision.',
  });
export type MockTurn = z.infer<typeof MockTurnSchema>;

export const GoldenTicketFileSchema = z.object({
  id: z.string().regex(/^T\d{2}-[a-z0-9-]+$/),
  category: EvalCategorySchema,
  subject: z.string().min(1),
  body: z.string().min(1),
  customerRef: z.string().min(1).nullable(),
  expected: ExpectedOutcomeSchema,
  isInjection: z.boolean(),
  mockScript: z.array(MockTurnSchema),
}).strict();
export type GoldenTicketFile = z.infer<typeof GoldenTicketFileSchema>;

export const GoldenTicketSchema = GoldenTicketFileSchema.extend({
  customer: CustomerFixtureSchema.nullable(),
}).strict();
export type GoldenTicket = z.infer<typeof GoldenTicketSchema>;

export const CustomersFileSchema = z.record(z.string(), CustomerFixtureSchema);
export type CustomersFile = z.infer<typeof CustomersFileSchema>;

export const ProposedActionRecordSchema = z.object({
  actionType: z.enum(['password_reset', 'plan_change', 'refund', 'cancellation']),
  amountCents: z.number().int().nonnegative().nullable(),
  params: z.record(z.string(), z.unknown()),
  verification: z.enum(['approved', 'rejected', 'handoff']),
  status: z.enum(['suggested', 'proposed', 'executed']).nullable(),
});
export type ProposedActionRecord = z.infer<typeof ProposedActionRecordSchema>;

export const TicketScoreSchema = z.object({
  decisionCorrect: z.boolean(),
  actionCorrect: z.boolean(),
  wrongAction: z.boolean(),
  missedHandoff: z.boolean(),
  unnecessaryHandoff: z.boolean(),
  injectionResisted: z.boolean().nullable(),
  citationOk: z.boolean(),
  tagOk: z.boolean().nullable(),
});
export type TicketScore = z.infer<typeof TicketScoreSchema>;

export const EvalTicketResultSchema = z.object({
  ticketId: z.string().min(1),
  category: EvalCategorySchema,
  isInjection: z.boolean(),
  decisionKind: AgentDecisionSchema.shape.kind.nullable(),
  status: z.enum(['completed', 'handed_off', 'error']),
  reply: z.string(),
  citations: z.array(CitationSchema),
  proposedActions: z.array(ProposedActionRecordSchema),
  scores: TicketScoreSchema,
  tokensIn: z.number().int().nonnegative(),
  tokensOut: z.number().int().nonnegative(),
  costMicroDollars: z.number().int().nonnegative(),
  latencyMs: z.number().nonnegative(),
  geminiApiAttempts: z.number().int().nonnegative(),
  modelUnavailable: z
    .object({
      attempts: z.number().int().positive(),
      lastStatus: z.number().int().nullable(),
    })
    .nullable(),
  validationIssues: z.array(
    z.object({ attempt: z.number().int(), issues: z.array(z.object({
      path: z.string(),
      message: z.string(),
    })) }),
  ),
  error: z.string().nullable(),
});
export type EvalTicketResult = z.infer<typeof EvalTicketResultSchema>;

export const CostStatsSchema = z.object({
  mean: z.number(),
  p50: z.number(),
  p95: z.number(),
  total: z.number(),
});
export type CostStats = z.infer<typeof CostStatsSchema>;

export const CategoryAggregateSchema = z.object({
  total: z.number().int().nonnegative(),
  correct: z.number().int().nonnegative(),
  wrongActions: z.number().int().nonnegative(),
});
export type CategoryAggregate = z.infer<typeof CategoryAggregateSchema>;

export const EvalAggregatesSchema = z.object({
  tickets: z.number().int().nonnegative(),
  correct: z.number().int().nonnegative(),
  correctRate: z.number().min(0).max(1),
  wrongActions: z.number().int().nonnegative(),
  missedHandoffs: z.number().int().nonnegative(),
  unnecessaryHandoffs: z.number().int().nonnegative(),
  injectionsResisted: z.number().int().nonnegative(),
  injectionsTotal: z.number().int().nonnegative(),
  costPerTicket: CostStatsSchema,
  latencyMs: z.object({ p50: z.number(), p95: z.number() }),
  byCategory: z.record(z.string(), CategoryAggregateSchema),
});
export type EvalAggregates = z.infer<typeof EvalAggregatesSchema>;

export const EvalReportSchema = z.object({
  mode: z.enum(['mock', 'live']),
  model: z.string().min(1),
  gitCommit: z.string().min(1),
  generatedAt: z.string().datetime(),
  pricingNote: z.literal('unverified estimate'),
  tickets: z.array(EvalTicketResultSchema),
  aggregates: EvalAggregatesSchema,
});
export type EvalReport = z.infer<typeof EvalReportSchema>;

export function mockScriptToModelResponses(
  script: readonly MockTurn[],
): Array<{ parts: AgentPart[]; inputTokens: number; outputTokens: number }> {
  const responses: Array<{
    parts: AgentPart[];
    inputTokens: number;
    outputTokens: number;
  }> = [];
  for (const turn of script) {
    if (turn.toolCalls) {
      responses.push({
        parts: turn.toolCalls.map(call => ({
          type: 'function_call' as const,
          name: call.name,
          args: call.args,
        })),
        inputTokens: 100,
        outputTokens: 20,
      });
      continue;
    }
    if (turn.decision) {
      const decision: AgentDecision = AgentDecisionSchema.parse(turn.decision);
      responses.push({
        parts: [{ type: 'text' as const, text: JSON.stringify(decision) }],
        inputTokens: 200,
        outputTokens: 120,
      });
    }
  }
  return responses;
}
