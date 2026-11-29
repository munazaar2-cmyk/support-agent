import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_POLICY_RULES, PolicyRuleSchema, TenantIdSchema } from '@support-agent/core';
import { withTenant } from './pool.ts';

export async function seedDevelopmentTenant(
  tenantTransaction: typeof withTenant = withTenant,
): Promise<string> {
  const tenantId = TenantIdSchema.parse(randomUUID());
  await tenantTransaction(tenantId, async client => {
    await client.query(
      `INSERT INTO app.tenants (id, name, plan)
       VALUES ($1, 'Development tenant', 'launch')`,
      [tenantId],
    );
    const policyResult = await client.query<{ id: string }>(
      `INSERT INTO app.policies (tenant_id, version, status)
       VALUES ($1, 1, 'active')
       RETURNING id`,
      [tenantId],
    );
    const policyId = z.string().uuid().parse(policyResult.rows[0]?.id);
    for (const rawRule of DEFAULT_POLICY_RULES) {
      const rule = PolicyRuleSchema.parse(rawRule);
      await client.query(
        `INSERT INTO app.policy_rules
           (policy_id, priority, conditions, outcome, retention_offers, source_line)
         VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6)`,
        [
          policyId,
          rule.priority,
          JSON.stringify(rule.conditions),
          rule.outcome,
          JSON.stringify(rule.retentionOffers),
          rule.sourceLine,
        ],
      );
    }
  });
  return tenantId;
}
