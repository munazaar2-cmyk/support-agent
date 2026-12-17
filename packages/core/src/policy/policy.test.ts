import { describe, expect, it } from 'vitest';
import {
  PolicyConditionSchema,
  checkHardLimits,
  compareValues,
  evaluateCondition,
  evaluatePolicy,
  hardLimitChecks,
  verifyProposal,
  type PolicyCondition,
  type PolicyConditionOperator,
  type PolicyFacts,
  type PolicyOutcome,
  type PolicyRequest,
  type PolicyRule,
  type RetentionOfferType,
} from './policy.ts';
import { DEFAULT_POLICY_RULES } from './default-policy.ts';

const defaultFacts: PolicyFacts = {
  planName: 'launch',
  amountPaidCents: 9900,
  daysSincePayment: 5,
  usageLevel: 'low',
  priorRefundCount: 0,
  subscriptionStatus: 'active',
  retentionOfferState: 'none',
};

const defaultRequest: PolicyRequest = {
  actionType: 'refund',
  amountCents: 5000,
  reason: 'Test refund',
};

function rule(
  id: string,
  priority: number,
  conditions: PolicyCondition[] = [],
  outcome: PolicyOutcome = 'allow',
  retentionOffers: Array<{ type: RetentionOfferType; parameters?: Record<string, unknown> }> = [],
): PolicyRule {
  return {
    id,
    priority,
    conditions,
    outcome,
    retentionOffers: retentionOffers.map(o => ({ type: o.type, parameters: o.parameters ?? {} })),
    sourceLine: `Test rule ${id}`,
  };
}

function condition(
  field: PolicyCondition['field'],
  operator: PolicyConditionOperator,
  value: PolicyCondition['value'],
): PolicyCondition {
  return { field, operator, value };
}

describe('policy evaluator', () => {
  describe('evaluatePolicy - no rules', () => {
    it('returns needs_human when no rules match', () => {
      const decision = evaluatePolicy([], defaultRequest, defaultFacts);
      expect(decision.winningRule).toBeNull();
      expect(decision.outcome).toBe('needs_human');
      expect(decision.trace).toEqual([]);
    });

    it('returns needs_human when no rule matches any conditions', () => {
      const rules = [
        rule('r1', 10, [condition('planName', 'eq', 'growth')], 'allow'),
        rule('r2', 5, [condition('usageLevel', 'eq', 'high')], 'deny'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBeNull();
      expect(decision.outcome).toBe('needs_human');
      expect(decision.trace).toHaveLength(2);
      for (const entry of decision.trace) {
        expect(entry.matched).toBe(false);
      }
    });

    describe('default SaaS policy', () => {
      it.each([
        ['within the refund window', { daysSincePayment: 14, usageLevel: 'low' }, 'approved'],
        ['outside the refund window', { daysSincePayment: 15, usageLevel: 'low' }, 'rejected'],
        ['with high usage', { daysSincePayment: 2, usageLevel: 'high' }, 'rejected'],
      ] as const)('handles refunds %s', (_description, factsOverride, expected) => {
        const result = verifyProposal(
          defaultRequest,
          { ...defaultFacts, ...factsOverride },
          DEFAULT_POLICY_RULES,
        );
        expect(result.result).toBe(expected);
      });

      it('offers pause and discount before cancellation', () => {
        const result = verifyProposal(
          { ...defaultRequest, actionType: 'cancellation', amountCents: null },
          defaultFacts,
          DEFAULT_POLICY_RULES,
        );
        expect(result.result).toBe('handoff');
        expect(result.decision.offers.map(offer => offer.type)).toEqual(['pause', 'discount']);
        expect(result.decision.offers[1]?.parameters).toEqual({ percent: 30 });
      });

      it('allows cancellation only after the retention offer is declined', () => {
        const result = verifyProposal(
          { ...defaultRequest, actionType: 'cancellation', amountCents: null },
          { ...defaultFacts, retentionOfferState: 'declined' },
          DEFAULT_POLICY_RULES,
        );
        expect(result.result).toBe('approved');
      });

      it('uses the prorated-refund rule for an annual plan', () => {
        const result = verifyProposal(
          defaultRequest,
          { ...defaultFacts, planName: 'annual' },
          DEFAULT_POLICY_RULES,
        );
        expect(result.result).toBe('approved');
        expect(result.decision.winningRule).toBe('annual-prorated-refund');
      });

      it('does not approve cancellation when the customer accepts an offer', () => {
        const result = verifyProposal(
          { ...defaultRequest, actionType: 'cancellation', amountCents: null },
          { ...defaultFacts, retentionOfferState: 'accepted' },
          DEFAULT_POLICY_RULES,
        );
        expect(result.result).toBe('rejected');
      });
    });
  });

  describe('evaluatePolicy - single matching rule', () => {
    it('matches a rule with all conditions true', () => {
      const rules = [
        rule('r1', 10, [condition('planName', 'eq', 'launch')], 'allow'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBe('r1');
      expect(decision.outcome).toBe('allow');
    });

    it('matches a rule with multiple conditions all true', () => {
      const rules = [
        rule('r1', 10, [
          condition('planName', 'eq', 'launch'),
          condition('usageLevel', 'eq', 'low'),
        ], 'allow'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBe('r1');
    });

    it('retains retention offers from matching rule', () => {
      const rules = [
        rule('r1', 10, [], 'offer_retention', [{ type: 'pause', parameters: { months: 1 } }]),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBe('r1');
      expect(decision.outcome).toBe('offer_retention');
      expect(decision.offers).toHaveLength(1);
      expect(decision.offers[0]!.type).toBe('pause');
    });
  });

  describe('evaluatePolicy - priority ordering', () => {
    it('picks highest priority rule when multiple match', () => {
      const rules = [
        rule('r1', 5, [condition('planName', 'eq', 'launch')], 'deny'),
        rule('r2', 10, [condition('planName', 'eq', 'launch')], 'allow'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBe('r2');
      expect(decision.outcome).toBe('allow');
    });

    it('picks lower priority rule when higher does not match', () => {
      const rules = [
        rule('r1', 10, [condition('planName', 'eq', 'growth')], 'allow'),
        rule('r2', 5, [condition('planName', 'eq', 'launch')], 'deny'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.winningRule).toBe('r2');
      expect(decision.outcome).toBe('deny');
    });
  });

  describe('evaluatePolicy - outcome types', () => {
    it('returns allow outcome', () => {
      const rules = [rule('r1', 10, [], 'allow')];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.outcome).toBe('allow');
    });

    it('returns deny outcome', () => {
      const rules = [rule('r1', 10, [], 'deny')];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.outcome).toBe('deny');
    });

    it('returns offer_retention outcome', () => {
      const rules = [rule('r1', 10, [], 'offer_retention')];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.outcome).toBe('offer_retention');
    });

    it('returns needs_human outcome', () => {
      const rules = [rule('r1', 10, [], 'needs_human')];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.outcome).toBe('needs_human');
    });
  });

  describe('evaluatePolicy - trace entries', () => {
    it('records matched and unmatched rules', () => {
      const rules = [
        rule('r1', 20, [condition('planName', 'eq', 'growth')], 'allow'),
        rule('r2', 10, [condition('planName', 'eq', 'launch')], 'deny'),
      ];
      const decision = evaluatePolicy(rules, defaultRequest, defaultFacts);
      expect(decision.trace).toHaveLength(2);
      expect(decision.trace[0]!.ruleId).toBe('r1');
      expect(decision.trace[0]!.matched).toBe(false);
      expect(decision.trace[1]!.ruleId).toBe('r2');
      expect(decision.trace[1]!.matched).toBe(true);
    });
  });

  describe('verifyProposal - hard limits', () => {
    it('rejects refund exceeding amount paid', () => {
      const facts: PolicyFacts = { ...defaultFacts, amountPaidCents: 1000 };
      const result = verifyProposal({ ...defaultRequest, amountCents: 2000 }, facts, []);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('refund amount exceeds amount paid');
    });

    it('rejects refund on cancelled subscription', () => {
      const facts: PolicyFacts = { ...defaultFacts, subscriptionStatus: 'cancelled' };
      const result = verifyProposal(defaultRequest, facts, []);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('cannot act on a cancelled subscription');
    });

    it('rejects refund when prior refund count > 0', () => {
      const facts: PolicyFacts = { ...defaultFacts, priorRefundCount: 1 };
      const result = verifyProposal(defaultRequest, facts, []);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('only one refund allowed per refund window');
    });

    it('rejects negative amount', () => {
      const result = verifyProposal({ ...defaultRequest, amountCents: -100 }, defaultFacts, []);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('amount must be non-negative');
    });

    it('rejects cancellation on cancelled subscription', () => {
      const facts: PolicyFacts = { ...defaultFacts, subscriptionStatus: 'cancelled' };
      const result = verifyProposal({ ...defaultRequest, actionType: 'cancellation' }, facts, []);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('cannot act on a cancelled subscription');
    });

    it.each(['password_reset', 'plan_change', 'refund', 'cancellation'] as const)(
      'rejects %s when the subscription is cancelled',
      actionType => {
        const facts: PolicyFacts = { ...defaultFacts, subscriptionStatus: 'cancelled' };
        const request: PolicyRequest = { ...defaultRequest, actionType };
        const result = verifyProposal(request, facts, [rule('allow-all', 10, [], 'allow')]);
        expect(result.result).toBe('rejected');
        expect(result.reasons).toContain('cannot act on a cancelled subscription');
      },
    );

    it('rejects a refund request without an amount', () => {
      const result = verifyProposal(
        { ...defaultRequest, amountCents: null },
        defaultFacts,
        [rule('allow-all', 10, [], 'allow')],
      );
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('refund amount is required');
    });

    it('allows a refund equal to the amount paid', () => {
      const result = verifyProposal(
        { ...defaultRequest, amountCents: defaultFacts.amountPaidCents },
        defaultFacts,
        [rule('allow-all', 10, [], 'allow')],
      );
      expect(result.result).toBe('approved');
    });

    it('approves refund within hard limits and matching allow rule', () => {
      const rules = [rule('r1', 10, [], 'allow')];
      const result = verifyProposal(defaultRequest, defaultFacts, rules);
      expect(result.result).toBe('approved');
      expect(result.reasons).toEqual([]);
    });

    it('rejects when rule denies', () => {
      const rules = [rule('r1', 10, [], 'deny')];
      const result = verifyProposal(defaultRequest, defaultFacts, rules);
      expect(result.result).toBe('rejected');
    });

    it('hands off when rule offers retention', () => {
      const rules = [rule('r1', 10, [], 'offer_retention')];
      const result = verifyProposal(defaultRequest, defaultFacts, rules);
      expect(result.result).toBe('handoff');
    });

    it('hands off when no matching rule', () => {
      const rules = [rule('r1', 10, [condition('planName', 'eq', 'growth')], 'allow')];
      const result = verifyProposal(defaultRequest, defaultFacts, rules);
      expect(result.result).toBe('handoff');
      expect(result.reasons[0]).toContain('no matching policy rule');
    });

    it('hard limits take precedence over allow rule', () => {
      const facts: PolicyFacts = { ...defaultFacts, amountPaidCents: 1000 };
      const rules = [rule('r1', 10, [], 'allow')];
      const result = verifyProposal({ ...defaultRequest, amountCents: 2000 }, facts, rules);
      expect(result.result).toBe('rejected');
      expect(result.reasons).toContain('refund amount exceeds amount paid');
    });
  });

  describe('verifyProposal - decision field', () => {
    it('includes full decision trace in result', () => {
      const rules = [rule('r1', 10, [condition('planName', 'eq', 'launch')], 'allow')];
      const result = verifyProposal(defaultRequest, defaultFacts, rules);
      expect(result.decision.winningRule).toBe('r1');
      expect(result.decision.trace).toHaveLength(1);
    });

    it('sets outcome to deny even when rule allows but hard limit fails', () => {
      const facts: PolicyFacts = { ...defaultFacts, amountPaidCents: 1000 };
      const rules = [rule('r1', 10, [], 'allow')];
      const result = verifyProposal({ ...defaultRequest, amountCents: 2000 }, facts, rules);
      expect(result.decision.outcome).toBe('deny');
    });
  });

  describe('compareValues - operators', () => {
    it.each([
      ['eq', 5, 5, true],
      ['eq', 5, 3, false],
      ['neq', 5, 3, true],
      ['neq', 5, 5, false],
      ['gt', 10, 5, true],
      ['gt', 5, 10, false],
      ['gte', 10, 10, true],
      ['gte', 5, 10, false],
      ['lt', 5, 10, true],
      ['lt', 10, 5, false],
      ['lte', 5, 5, true],
      ['lte', 10, 5, false],
      ['in', 'launch', ['launch', 'growth'], true],
      ['in', 'enterprise', ['launch', 'growth'], false],
      ['notIn', 'enterprise', ['launch', 'growth'], true],
      ['notIn', 'launch', ['launch', 'growth'], false],
    ])('operator %s: %s %s %s => %s', (op, left, right, expected) => {
      expect(compareValues(op as PolicyConditionOperator, left, right)).toBe(expected);
    });

    it('returns false for number comparison with non-numbers', () => {
      expect(compareValues('gt', 'hello', 5)).toBe(false);
      expect(compareValues('gte', 5, 'world')).toBe(false);
    });
  });

  describe('evaluateCondition', () => {
    it('matches when fact equals condition value', () => {
      const result = evaluateCondition(condition('planName', 'eq', 'launch'), defaultFacts);
      expect(result.matched).toBe(true);
    });

    it('does not match when fact differs', () => {
      const result = evaluateCondition(condition('planName', 'eq', 'growth'), defaultFacts);
      expect(result.matched).toBe(false);
    });

    it('includes reason string', () => {
      const result = evaluateCondition(condition('usageLevel', 'eq', 'low'), defaultFacts);
      expect(typeof result.reason).toBe('string');
      expect(result.reason.length).toBeGreaterThan(0);
    });

    it('can match request properties as well as facts', () => {
      const result = evaluateCondition(
        condition('actionType', 'eq', 'refund'),
        defaultFacts,
        defaultRequest,
      );
      expect(result.matched).toBe(true);
    });

    it('rejects unknown fact names and malformed operator values', () => {
      expect(() =>
        PolicyConditionSchema.parse({ field: 'unknown', operator: 'eq', value: 'x' }),
      ).toThrow();
      expect(() =>
        PolicyConditionSchema.parse({ field: 'amountPaidCents', operator: 'gt', value: 'x' }),
      ).toThrow();
      expect(() =>
        PolicyConditionSchema.parse({ field: 'planName', operator: 'in', value: 'launch' }),
      ).toThrow();
    });
  });

  describe('checkHardLimits', () => {
    it('returns ok for valid refund', () => {
      const result = checkHardLimits(defaultFacts, defaultRequest);
      expect(result.ok).toBe(true);
    });

    it('returns ok for valid plan_change', () => {
      const result = checkHardLimits(defaultFacts, { ...defaultRequest, actionType: 'plan_change' });
      expect(result.ok).toBe(true);
    });

    it('returns ok for valid password_reset', () => {
      const result = checkHardLimits(defaultFacts, { ...defaultRequest, actionType: 'password_reset' });
      expect(result.ok).toBe(true);
    });

    it('returns reason string when failing', () => {
      const facts: PolicyFacts = { ...defaultFacts, amountPaidCents: 100 };
      const result = checkHardLimits(facts, { ...defaultRequest, amountCents: 200 });
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('refund amount exceeds amount paid');
    });
  });

  describe('rule table - comprehensive coverage', () => {
    const refundAllowedFacts: PolicyFacts = {
      ...defaultFacts,
      subscriptionStatus: 'active',
      priorRefundCount: 0,
      amountPaidCents: 10000,
    };

    it.each([
      // [facts modifier, request, expectedResult]
      [{}, { ...defaultRequest, actionType: 'refund', amountCents: 5000 }, 'approved'],
      [{ amountPaidCents: 100 }, { ...defaultRequest, actionType: 'refund', amountCents: 200 }, 'rejected'],
      [{ subscriptionStatus: 'cancelled' }, { ...defaultRequest, actionType: 'refund' }, 'rejected'],
      [{ priorRefundCount: 1 }, { ...defaultRequest, actionType: 'refund' }, 'rejected'],
      [{}, { ...defaultRequest, amountCents: -1 }, 'rejected'],
    ])('hard limit: %j -> %s', (_factsMod, request, expected) => {
      const facts: PolicyFacts = { ...refundAllowedFacts, ..._factsMod };
      const result = verifyProposal(request as PolicyRequest, facts, [rule('r1', 10, [], 'allow')]);
      expect(result.result).toBe(expected);
    });

    it.each([
      ['launch', 'refund', 'approved'],
      ['growth', 'refund', 'approved'],
      ['launch', 'plan_change', 'approved'],
      ['growth', 'plan_change', 'approved'],
      ['launch', 'password_reset', 'approved'],
      ['growth', 'password_reset', 'approved'],
      ['launch', 'cancellation', 'approved'],
      ['growth', 'cancellation', 'approved'],
    ])('plan %s action %s -> %s', (plan, actionType, expected) => {
      const facts: PolicyFacts = { ...defaultFacts, planName: plan as PolicyFacts['planName'] };
      const request: PolicyRequest = {
        actionType: actionType as PolicyRequest['actionType'],
        amountCents: actionType === 'refund' ? 5000 : null,
        reason: 'test',
      };
      const result = verifyProposal(request, facts, [rule('r1', 10, [], 'allow')]);
      expect(result.result).toBe(expected);
    });

    it('approves when retention offer rule matches and offer_retention is outcome', () => {
      const facts: PolicyFacts = { ...defaultFacts };
      const request: PolicyRequest = { ...defaultRequest, actionType: 'cancellation' };
      const rules = [
        rule('r1', 10, [], 'offer_retention', [{ type: 'downgrade', parameters: {} }]),
      ];
      const result = verifyProposal(request, facts, rules);
      expect(result.result).toBe('handoff');
      expect(result.decision.offers).toHaveLength(1);
    });

    it('matches rule with in operator', () => {
      const facts: PolicyFacts = { ...defaultFacts, planName: 'launch' };
      const rules = [
        rule('r1', 10, [condition('planName', 'in', ['launch', 'growth'])], 'allow'),
      ];
      const result = verifyProposal(defaultRequest, facts, rules);
      expect(result.result).toBe('approved');
    });

    it('matches rule with notIn operator', () => {
      const facts: PolicyFacts = { ...defaultFacts, planName: 'enterprise' };
      const rules = [
        rule('r1', 10, [condition('planName', 'notIn', ['launch', 'growth'])], 'allow'),
      ];
      const result = verifyProposal(defaultRequest, facts, rules);
      expect(result.result).toBe('approved');
    });
  });
});

describe('hardLimitChecks', () => {
  const facts = { subscriptionStatus: 'active', amountPaidCents: 9900, priorRefundCount: 0 };

  it('passes all refund checks for a valid refund', () => {
    const checks = hardLimitChecks(facts, { actionType: 'refund', amountCents: 4900 });
    expect(checks.every(c => c.passed)).toBe(true);
    expect(checks).toHaveLength(5);
  });

  it('fails the amount-paid check when refund exceeds payment', () => {
    const checks = hardLimitChecks(facts, { actionType: 'refund', amountCents: 20000 });
    expect(checks.find(c => c.label === 'Refund does not exceed amount paid')?.passed).toBe(false);
  });

  it('fails when the subscription is cancelled', () => {
    const checks = hardLimitChecks(
      { ...facts, subscriptionStatus: 'cancelled' },
      { actionType: 'password_reset', amountCents: null },
    );
    expect(checks.find(c => c.label === 'Subscription is not cancelled')?.passed).toBe(false);
  });

  it('only reports refund checks for refunds', () => {
    const checks = hardLimitChecks(facts, { actionType: 'plan_change', amountCents: null });
    expect(checks).toHaveLength(2);
  });
});
