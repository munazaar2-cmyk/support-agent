import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  activatePolicy,
  createDraftPolicy,
  ingestLocalDirectory,
  resetPool,
  withTenant,
  type Embedder,
} from '@support-agent/db';
import { BRIGHTLANE_POLICY_RULES } from '../fixtures/policy.ts';
import { DOCS_DIR } from './load.ts';
import type { GoldenTicket } from './schema.ts';

export interface EvalSeedResult {
  tenantId: string;
  ticketDbIds: Map<string, string>;
}

const ANONYMOUS_CUSTOMER_REF = 'anonymous';
const ANONYMOUS_EMAIL = 'anonymous@brightlane-eval.example';

/**
 * Creates a throwaway eval tenant in the Docker test database, activates the
 * Brightlane policy, ingests the fixture docs and inserts one ticket per
 * golden ticket. The tenant is intentionally left in place afterwards: the
 * test database is disposable (`pnpm db:reset` clears it) and audit tables
 * are append-only.
 */
export async function seedEvalTenant(options: {
  tickets: readonly GoldenTicket[];
  embedder: Embedder;
  docsDir?: string;
  tenantTransaction?: typeof withTenant;
}): Promise<EvalSeedResult> {
  const tenantTransaction = options.tenantTransaction ?? withTenant;
  const tenantId = randomUUID();
  const runTag = new Date().toISOString().replace(/[:.]/g, '-');

  await tenantTransaction(tenantId, async client => {
    await client.query(
      `INSERT INTO app.tenants (id, name, plan)
       VALUES ($1, $2, 'launch')`,
      [tenantId, `Eval tenant ${runTag}`],
    );
  });

  const policy = await createDraftPolicy(tenantId, {
    version: 1,
    rules: BRIGHTLANE_POLICY_RULES,
  });
  await activatePolicy(tenantId, policy.id);

  await ingestLocalDirectory({
    tenantId,
    directory: options.docsDir ?? DOCS_DIR,
    embedder: options.embedder,
    tenantTransaction,
  });

  const ticketDbIds = new Map<string, string>();
  for (const ticket of options.tickets) {
    const dbId = await tenantTransaction(tenantId, async client => {
      const ticketResult = await client.query<{ id: string }>(
        `INSERT INTO app.tickets
           (tenant_id, customer_ref, customer_email, subject)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [
          tenantId,
          ticket.customerRef ?? ANONYMOUS_CUSTOMER_REF,
          ticket.customer?.email ?? ANONYMOUS_EMAIL,
          ticket.subject,
        ],
      );
      const row = ticketResult.rows[0];
      const id = z.string().uuid().parse(row?.id);
      await client.query(
        `INSERT INTO app.messages (tenant_id, ticket_id, role, body)
         VALUES ($1, $2, 'customer', $3)`,
        [tenantId, id, ticket.body],
      );
      return id;
    });
    ticketDbIds.set(ticket.id, dbId);
  }

  return { tenantId, ticketDbIds };
}

export async function closeEvalDatabase(): Promise<void> {
  await resetPool();
}
