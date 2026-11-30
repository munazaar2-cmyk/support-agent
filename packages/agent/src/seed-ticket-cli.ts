import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  loadDbCliEnv,
  resetPool,
  seedDevelopmentTenant,
  withTenant,
} from '@support-agent/db';
import { DEV_SAMPLE_CUSTOMER_REF } from './development-fixtures.ts';

async function main(): Promise<void> {
  if (process.argv.length !== 3 || process.argv[2] !== '--apply') {
    throw new Error('Ticket seeding requires: pnpm db:seed-ticket --apply');
  }
  loadDbCliEnv();
  try {
    const tenantId = await seedDevelopmentTenant();
    const ticketId = z.string().uuid().parse(randomUUID());
    await withTenant(tenantId, async client => {
      await client.query(
        `INSERT INTO app.tickets
           (id, tenant_id, customer_ref, customer_email, subject, tag)
         VALUES ($1, $2, $3, 'sample@example.test',
                 'How do I change my plan?', 'feature_request')`,
        [ticketId, tenantId, DEV_SAMPLE_CUSTOMER_REF],
      );
      await client.query(
        `INSERT INTO app.messages (tenant_id, ticket_id, role, body)
         VALUES ($1, $2, 'customer', 'How can I change my plan?')`,
        [tenantId, ticketId],
      );
    });
    console.log(`Development tenant: ${tenantId}`);
    console.log(`Sample ticket: ${ticketId}`);
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Ticket seeding failed: ${message}`);
  process.exitCode = 1;
});
