import { z } from 'zod';
import { withTenant } from './pool.ts';
import {
  PolicyConditionSchema,
  PolicyOutcomeSchema,
  PolicyRuleSchema,
  RetentionOfferSchema,
  type PolicyCondition,
  type PolicyOutcome,
  type PolicyRule,
  type RetentionOffer,
} from '@support-agent/core';

const PolicyInputSchema = z.object({
  version: z.number().int().positive().default(1),
  rules: z.array(PolicyRuleSchema),
});

export type PolicyInput = z.infer<typeof PolicyInputSchema>;

const PolicyStatusSchema = z.enum(['draft', 'active', 'archived']);

const PolicyRowSchema = z.object({
  id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  version: z.number().int(),
  status: PolicyStatusSchema,
  created_at: z.coerce.date(),
  updated_at: z.coerce.date(),
});

const PolicyRuleRowSchema = z.object({
  id: z.string().uuid(),
  policy_id: z.string().uuid(),
  priority: z.number().int(),
  conditions: z.array(PolicyConditionSchema),
  outcome: PolicyOutcomeSchema,
  retention_offers: z.array(RetentionOfferSchema),
  source_line: z.string(),
  created_at: z.coerce.date(),
});

export interface PolicyWithRules {
  id: string;
  tenant_id: string;
  version: number;
  status: z.infer<typeof PolicyStatusSchema>;
  created_at: Date;
  updated_at: Date;
  rules: PolicyRule[];
}

/**
 * Creates a draft policy with its rules for a tenant.
 * Runs inside a tenant-scoped transaction via withTenant.
 */
export async function createDraftPolicy(
  tenantId: string,
  input: PolicyInput
): Promise<PolicyWithRules> {
  const validatedInput = PolicyInputSchema.parse(input);
  return withTenant(tenantId, async client => {
    const policyResult = await client.query<{
      id: string;
      tenant_id: string;
      version: number;
      status: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `INSERT INTO app.policies (tenant_id, version, status)
       VALUES ($1, $2, 'draft')
       RETURNING id, tenant_id, version, status, created_at, updated_at`,
      [tenantId, validatedInput.version]
    );

    const policy = PolicyRowSchema.parse(policyResult.rows[0]);

    const ruleResults: Array<{
      id: string;
      policy_id: string;
      priority: number;
      conditions: PolicyCondition[];
      outcome: PolicyOutcome;
      retention_offers: RetentionOffer[];
      source_line: string;
      created_at: Date;
    }> = [];

    for (const ruleInput of validatedInput.rules) {
      const ruleResult = await client.query<{
        id: string;
        policy_id: string;
        priority: number;
        conditions: unknown;
        outcome: string;
        retention_offers: unknown;
        source_line: string;
        created_at: Date;
      }>(
        `INSERT INTO app.policy_rules (policy_id, priority, conditions, outcome, retention_offers, source_line)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, policy_id, priority, conditions, outcome, retention_offers, source_line, created_at`,
        [
          policy.id,
          ruleInput.priority,
          JSON.stringify(ruleInput.conditions),
          ruleInput.outcome,
          JSON.stringify(ruleInput.retentionOffers),
          ruleInput.sourceLine,
        ]
      );
      ruleResults.push(PolicyRuleRowSchema.parse(ruleResult.rows[0]));
    }

    return {
      id: policy.id,
      tenant_id: policy.tenant_id,
      version: policy.version,
      status: policy.status,
      created_at: policy.created_at,
      updated_at: policy.updated_at,
      rules: ruleResults.map(r => ({
        id: r.id,
        priority: r.priority,
        conditions: r.conditions,
        outcome: r.outcome,
        retentionOffers: r.retention_offers,
        sourceLine: r.source_line,
      })),
    };
  });
}

/**
 * Activates a policy for a tenant, archiving the previous active one in one transaction.
 * Runs inside a tenant-scoped transaction via withTenant.
 */
export async function activatePolicy(tenantId: string, policyId: string): Promise<void> {
  const validatedPolicyId = z.string().uuid().parse(policyId);
  await withTenant(tenantId, async client => {
    // Archive the current active policy
    await client.query(
      `UPDATE app.policies SET status = 'archived', updated_at = now()
       WHERE tenant_id = $1 AND status = 'active'`,
      [tenantId]
    );

    // Activate the target policy
    const result = await client.query<{ id: string }>(
      `UPDATE app.policies SET status = 'active', updated_at = now()
       WHERE id = $1 AND tenant_id = $2
       RETURNING id`,
      [validatedPolicyId, tenantId]
    );

    if (result.rowCount === 0) {
      throw new Error(`Policy ${policyId} not found for tenant ${tenantId}`);
    }
  });
}

/**
 * Loads the active policy for a tenant, including its rules.
 * Runs inside a tenant-scoped transaction via withTenant.
 * Returns null if no active policy exists.
 */
export async function loadActivePolicy(tenantId: string): Promise<PolicyWithRules | null> {
  return withTenant(tenantId, async client => {
    const policyResult = await client.query<{
      id: string;
      tenant_id: string;
      version: number;
      status: string;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, tenant_id, version, status, created_at, updated_at
       FROM app.policies
       WHERE tenant_id = $1 AND status = 'active'
       ORDER BY version DESC
       LIMIT 1`,
      [tenantId]
    );

    if (policyResult.rowCount === 0) {
      return null;
    }

    const policy = PolicyRowSchema.parse(policyResult.rows[0]);

    const ruleResults = await client.query<{
      id: string;
      policy_id: string;
      priority: number;
      conditions: unknown;
      outcome: string;
      retention_offers: unknown;
      source_line: string;
      created_at: Date;
    }>(
      `SELECT id, policy_id, priority, conditions, outcome, retention_offers, source_line, created_at
       FROM app.policy_rules
       WHERE policy_id = $1
       ORDER BY priority DESC, id ASC`,
      [policy.id]
    );

    return {
      id: policy.id,
      tenant_id: policy.tenant_id,
      version: policy.version,
      status: policy.status,
      created_at: policy.created_at,
      updated_at: policy.updated_at,
      rules: ruleResults.rows.map(r => PolicyRuleRowSchema.parse(r)).map(r => ({
        id: r.id,
        priority: r.priority,
        conditions: r.conditions,
        outcome: r.outcome,
        retentionOffers: r.retention_offers,
        sourceLine: r.source_line,
      })),
    };
  });
}
