import { resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import { requiresSeedApply } from './cli-args.ts';
import { seedDevelopmentTenant } from './seed-tenant.ts';

async function main(): Promise<void> {
  if (!requiresSeedApply(process.argv.slice(2))) {
    throw new Error('Tenant seeding requires --apply.');
  }
  loadDbCliEnv();
  try {
    const tenantId = await seedDevelopmentTenant();
    console.log(`Development tenant created: ${tenantId}`);
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Tenant seeding failed: ${message}`);
  process.exitCode = 1;
});
