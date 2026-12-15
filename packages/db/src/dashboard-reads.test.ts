import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { assertTestDatabase } from './guard.ts';
import { resetAndApplyTestMigrations } from './migration-test-helper.ts';
import { resetPool, withTenant } from './pool.ts';
import { exportAuditCsv } from './dashboard-reads.ts';

let client: Client;
let tenantId: string;

beforeAll(async () => {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL must be supplied for Docker integration tests.');
  }
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('DATABASE_URL', 'postgresql://unused.invalid:5432/not-used');
  vi.stubEnv('TEST_DATABASE_URL', testDatabaseUrl);

  assertTestDatabase();
  await resetAndApplyTestMigrations();

  client = new Client({ connectionString: testDatabaseUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();

  tenantId = randomUUID();
  await client.query(
    `INSERT INTO app.tenants (id, name, plan) VALUES ($1, 'CSV Tenant', 'launch')`,
    [tenantId],
  );
});

afterAll(async () => {
  await resetPool();
  if (client) {
    await client.end();
  }
});

describe('exportAuditCsv', () => {
  it('neutralizes spreadsheet formula injection in exported cells', async () => {
    const dangerous = [
      '=HYPERLINK("http://evil.example")',
      '+cmd|"/c calc"!A1',
      '-2+3+cmd|"/c calc"!A1',
      '@SUM(1+1)',
      '\t=1+1',
      '\r=cmd',
    ];
    for (const [i, reason] of dangerous.entries()) {
      await withTenant(tenantId, async tx => {
        await tx.query(
          `INSERT INTO app.audit_log (tenant_id, actor, event, reason)
           VALUES ($1, 'tester', 'csv_probe', $2)`,
          [tenantId, `${reason}#${i}`],
        );
      });
    }
    const csv = await exportAuditCsv(tenantId, { event: 'csv_probe' });
    const lines = csv.trim().split('\n').slice(1);
    expect(lines).toHaveLength(dangerous.length);
    for (const line of lines) {
      const cells = line.split(',');
      const reasonCell = (cells[cells.length - 1] ?? '').replace(/^"/, '');
      // Every dangerous payload must be single-quote prefixed (inside any
      // surrounding CSV quotes).
      expect(reasonCell.startsWith("'")).toBe(true);
    }
    // A benign reason is untouched.
    await withTenant(tenantId, async tx => {
      await tx.query(
        `INSERT INTO app.audit_log (tenant_id, actor, event, reason)
         VALUES ($1, 'tester', 'csv_probe', 'ordinary reason')`,
        [tenantId],
      );
    });
    const csv2 = await exportAuditCsv(tenantId, { event: 'csv_probe' });
    expect(csv2).toContain('ordinary reason');
    expect(csv2).not.toContain("'ordinary reason");
  });
});
