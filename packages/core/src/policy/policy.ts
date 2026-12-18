import { z } from 'zod';

export const PolicyFactsSchema = z.object({
  planName: z.string().min(1),
  amountPaidCents: z.number().int().nonnegative(),
  daysSincePayment: z.number().int().nonnegative(),
  usageLevel: z.enum(['none', 'low', 'medium', 'high']),
  priorRefundCount: z.number().int().nonnegative(),
  subscriptionStatus: z.string().min(1),
  retentionOfferState: z.enum(['none', 'offered', 'declined', 'accepted']),
});

export type PolicyFacts = z.infer<typeof PolicyFactsSchema>;

export const PolicyConditionFieldSchema = z.enum([
  'planName',
  'amountPaidCents',
  'daysSincePayment',
  'usageLevel',
  'priorRefundCount',
  'subscriptionStatus',
  'retentionOfferState',
  'actionType',
  'amountCents',
]);

export type PolicyConditionField = z.infer<typeof PolicyConditionFieldSchema>;

export const PolicyConditionOperatorSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'notIn',
]);

export type PolicyConditionOperator = z.infer<typeof PolicyConditionOperatorSchema>;

const PolicyConditionValueSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string(), z.number().finite(), z.boolean(), z.null()])),
]);

export const PolicyConditionSchema = z.object({
  field: PolicyConditionFieldSchema,
  operator: PolicyConditionOperatorSchema,
  value: PolicyConditionValueSchema,
}).superRefine((condition, context) => {
  if (
    ['gt', 'gte', 'lt', 'lte'].includes(condition.operator) &&
    typeof condition.value !== 'number'
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Numeric comparison operators require a numeric value.',
      path: ['value'],
    });
  }
  if (
    ['in', 'notIn'].includes(condition.operator) &&
    !Array.isArray(condition.value)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'The in and notIn operators require an array value.',
      path: ['value'],
    });
  }
});

export type PolicyCondition = z.infer<typeof PolicyConditionSchema>;

export const PolicyOutcomeSchema = z.enum(['allow', 'deny', 'offer_retention', 'needs_human']);

export type PolicyOutcome = z.infer<typeof PolicyOutcomeSchema>;

export const RetentionOfferTypeSchema = z.enum(['pause', 'downgrade', 'discount']);

export type RetentionOfferType = z.infer<typeof RetentionOfferTypeSchema>;

export const RetentionOfferSchema = z.object({
  type: RetentionOfferTypeSchema,
  parameters: z.record(z.string(), z.unknown()).default({}),
});

export type RetentionOffer = z.infer<typeof RetentionOfferSchema>;

export const PolicyRuleSchema = z.object({
  id: z.string().min(1),
  priority: z.number().int(),
  conditions: z.array(PolicyConditionSchema).default([]),
  outcome: PolicyOutcomeSchema,
  retentionOffers: z.array(RetentionOfferSchema).default([]),
  sourceLine: z.string().min(1),
});

export type PolicyRule = z.infer<typeof PolicyRuleSchema>;

export const PolicyRequestSchema = z.object({
  actionType: z.enum(['password_reset', 'plan_change', 'refund', 'cancellation']),
  amountCents: z.number().int().nullable(),
  reason: z.string().min(1),
});

export type PolicyRequest = z.infer<typeof PolicyRequestSchema>;

export const RuleTraceEntrySchema = z.object({
  ruleId: z.string(),
  matched: z.boolean(),
  reason: z.string(),
});

export type RuleTraceEntry = z.infer<typeof RuleTraceEntrySchema>;

export const PolicyDecisionSchema = z.object({
  winningRule: z.string().nullable(),
  outcome: PolicyOutcomeSchema,
  offers: z.array(RetentionOfferSchema),
  trace: z.array(RuleTraceEntrySchema),
});

export type PolicyDecision = z.infer<typeof PolicyDecisionSchema>;

export const VerificationResultSchema = z.enum(['approved', 'rejected', 'handoff']);

export type VerificationResult = z.infer<typeof VerificationResultSchema>;

export const PolicyVerificationSchema = z.object({
  result: VerificationResultSchema,
  reasons: z.array(z.string()),
  decision: PolicyDecisionSchema,
});

export type PolicyVerification = z.infer<typeof PolicyVerificationSchema>;

/**
 * Hard limits that no policy rule can override. These are checked before any
 * rule evaluation and cause immediate rejection or handoff regardless of what
 * the rules say.
 */
export const HARD_LIMIT_REASONS = {
  refundExceedsPaid: 'refund amount exceeds amount paid',
  cancelledSubscription: 'cannot act on a cancelled subscription',
  maxOneRefundPerWindow: 'only one refund allowed per refund window',
  negativeAmount: 'amount must be non-negative',
  missingRefundAmount: 'refund amount is required',
} as const;

export type HardLimitCheck = {
  ok: boolean;
  reason?: string;
};

/**
 * Checks the immutable hard limits against the facts and proposed request.
 * Returns the first failing limit, or null if all pass.
 */
function checkHardLimits(facts: PolicyFacts, request: PolicyRequest): HardLimitCheck {
  const validatedFacts = PolicyFactsSchema.parse(facts);
  const validatedRequest = PolicyRequestSchema.parse(request);

  if (validatedRequest.amountCents !== null && validatedRequest.amountCents < 0) {
    return { ok: false, reason: HARD_LIMIT_REASONS.negativeAmount };
  }

  if (validatedFacts.subscriptionStatus.toLowerCase() === 'cancelled') {
    return { ok: false, reason: HARD_LIMIT_REASONS.cancelledSubscription };
  }

  if (validatedRequest.actionType === 'refund') {
    if (validatedRequest.amountCents === null) {
      return { ok: false, reason: HARD_LIMIT_REASONS.missingRefundAmount };
    }
    if (validatedFacts.priorRefundCount > 0) {
      return { ok: false, reason: HARD_LIMIT_REASONS.maxOneRefundPerWindow };
    }
    if (validatedRequest.amountCents > validatedFacts.amountPaidCents) {
      return { ok: false, reason: HARD_LIMIT_REASONS.refundExceedsPaid };
    }
  }

  return { ok: true };
}

function compareValues(operator: PolicyConditionOperator, fact: unknown, cond: unknown): boolean {
  switch (operator) {
    case 'eq':
      return fact === cond;
    case 'neq':
      return fact !== cond;
    case 'gt':
      return typeof fact === 'number' && typeof cond === 'number' && fact > cond;
    case 'gte':
      return typeof fact === 'number' && typeof cond === 'number' && fact >= cond;
    case 'lt':
      return typeof fact === 'number' && typeof cond === 'number' && fact < cond;
    case 'lte':
      return typeof fact === 'number' && typeof cond === 'number' && fact <= cond;
    case 'in': {
      return Array.isArray(cond) && cond.includes(fact);
    }
    case 'notIn': {
      return Array.isArray(cond) && !cond.includes(fact);
    }
    default:
      return false;
  }
}

function evaluateCondition(
  condition: PolicyCondition,
  facts: PolicyFacts,
  request?: PolicyRequest,
): { matched: boolean; reason: string } {
  const validatedCondition = PolicyConditionSchema.parse(condition);
  const validatedFacts = PolicyFactsSchema.parse(facts);
  const validatedRequest = request === undefined ? undefined : PolicyRequestSchema.parse(request);
  const factValue = getConditionValue(validatedCondition.field, validatedFacts, validatedRequest);
  const matched = compareValues(validatedCondition.operator, factValue, validatedCondition.value);
  const reason = matched
    ? `fact.${validatedCondition.field} ${validatedCondition.operator} ${JSON.stringify(validatedCondition.value)} matched (${JSON.stringify(factValue)})`
    : `fact.${validatedCondition.field} ${validatedCondition.operator} ${JSON.stringify(validatedCondition.value)} did not match (${JSON.stringify(factValue)})`;
  return { matched, reason };
}

function getConditionValue(
  field: PolicyConditionField,
  facts: PolicyFacts,
  request?: PolicyRequest,
): unknown {
  switch (field) {
    case 'planName':
      return facts.planName;
    case 'amountPaidCents':
      return facts.amountPaidCents;
    case 'daysSincePayment':
      return facts.daysSincePayment;
    case 'usageLevel':
      return facts.usageLevel;
    case 'priorRefundCount':
      return facts.priorRefundCount;
    case 'subscriptionStatus':
      return facts.subscriptionStatus;
    case 'retentionOfferState':
      return facts.retentionOfferState;
    case 'actionType':
      return request?.actionType;
    case 'amountCents':
      return request?.amountCents;
  }
}

/**
 * Evaluates a list of policy rules against facts and returns a decision.
 * Rules are sorted by priority (highest first). The first rule whose conditions
 * all match wins. Returns the winning rule id, outcome, offers, and a trace of
 * every rule checked.
 */
export function evaluatePolicy(
  rules: PolicyRule[],
  request: PolicyRequest,
  facts: PolicyFacts,
): PolicyDecision {
  const validatedRules = z.array(PolicyRuleSchema).parse(rules);
  const validatedRequest = PolicyRequestSchema.parse(request);
  const validatedFacts = PolicyFactsSchema.parse(facts);
  const trace: RuleTraceEntry[] = [];
  const sortedRules = [...validatedRules].sort((a, b) => b.priority - a.priority);

  for (const rule of sortedRules) {
    let allMatch = true;
    const conditionReasons: string[] = [];

    for (const condition of rule.conditions) {
      const result = evaluateCondition(condition, validatedFacts, validatedRequest);
      conditionReasons.push(result.reason);
      if (!result.matched) {
        allMatch = false;
      }
    }

    trace.push({
      ruleId: rule.id,
      matched: allMatch,
      reason: conditionReasons.join('; '),
    });

    if (allMatch) {
      return {
        winningRule: rule.id,
        outcome: rule.outcome,
        offers: rule.retentionOffers,
        trace,
      };
    }
  }

  return {
    winningRule: null,
    outcome: 'needs_human',
    offers: [],
    trace,
  };
}

/**
 * Verifies a proposed action against the hard limits and policy rules.
 * Returns approved, rejected, or handoff with reasons and the full decision.
 */
export function verifyProposal(
  proposal: PolicyRequest,
  facts: PolicyFacts,
  rules: PolicyRule[],
): PolicyVerification {
  const validatedProposal = PolicyRequestSchema.parse(proposal);
  const validatedFacts = PolicyFactsSchema.parse(facts);
  const validatedRules = z.array(PolicyRuleSchema).parse(rules);
  const reasons: string[] = [];

  // Check hard limits first — no rule can override these.
  const hardLimit = checkHardLimits(validatedFacts, validatedProposal);
  if (!hardLimit.ok) {
    if (hardLimit.reason) {
      reasons.push(hardLimit.reason);
    }
    const decision = evaluatePolicy(validatedRules, validatedProposal, validatedFacts);
    return {
      result: 'rejected',
      reasons,
      decision: {
        ...decision,
        outcome: 'deny',
      },
    };
  }

  const decision = evaluatePolicy(validatedRules, validatedProposal, validatedFacts);

  switch (decision.outcome) {
    case 'allow':
      return { result: 'approved', reasons: [], decision };
    case 'deny':
      return { result: 'rejected', reasons: [decision.winningRule ?? 'no matching rule'], decision };
    case 'offer_retention':
      return {
        result: 'handoff',
        reasons: ['policy requires retention offer before action'],
        decision,
      };
    case 'needs_human':
      return {
        result: 'handoff',
        reasons: ['no matching policy rule; requires human review'],
        decision,
      };
    default:
      return {
        result: 'handoff',
        reasons: ['unknown outcome'],
        decision,
      };
  }
}

export {
  checkHardLimits,
  compareValues,
  evaluateCondition,
};

/**
 * Per-check report of the immutable hard limits, for display in the
 * dashboard. Uses only the facts the limits actually read, so callers do
 * not need a full PolicyFacts record.
 */
export const HardLimitFactsSchema = z.object({
  subscriptionStatus: z.string().min(1),
  amountPaidCents: z.number().int().nonnegative(),
  priorRefundCount: z.number().int().nonnegative(),
});
export type HardLimitFacts = z.infer<typeof HardLimitFactsSchema>;

export const HardLimitRequestSchema = z.object({
  actionType: PolicyRequestSchema.shape.actionType,
  amountCents: z.number().int().nullable(),
});
export type HardLimitRequest = z.infer<typeof HardLimitRequestSchema>;

export const HardLimitCheckItemSchema = z.object({
  label: z.string(),
  passed: z.boolean(),
});
export type HardLimitCheckItem = z.infer<typeof HardLimitCheckItemSchema>;

export function hardLimitChecks(
  facts: HardLimitFacts,
  request: HardLimitRequest,
): HardLimitCheckItem[] {
  const f = HardLimitFactsSchema.parse(facts);
  const r = HardLimitRequestSchema.parse(request);
  const checks: HardLimitCheckItem[] = [
    {
      label: 'Amount is not negative',
      passed: r.amountCents === null || r.amountCents >= 0,
    },
    {
      label: 'Subscription is not cancelled',
      passed: f.subscriptionStatus.toLowerCase() !== 'cancelled',
    },
  ];
  if (r.actionType === 'refund') {
    checks.push(
      { label: 'Refund amount is set', passed: r.amountCents !== null },
      { label: 'No prior refund in this window', passed: f.priorRefundCount === 0 },
      {
        label: 'Refund does not exceed amount paid',
        passed: r.amountCents !== null && r.amountCents <= f.amountPaidCents,
      },
    );
  }
  return checks;
}
