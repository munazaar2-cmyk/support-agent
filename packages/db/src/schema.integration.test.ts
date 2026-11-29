import { randomUUID } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ACTION_STATUSES,
  DEFAULT_POLICY_RULES,
  canTransition,
  loadEnv,
  type ActionStatus,
} from '@support-agent/core';
import { resetPool, withTenant } from './index.ts';
import { assertTestDatabase } from './guard.ts';
import { resetAndApplyTestMigrations } from './migration-test-helper.ts';
import { Client } from 'pg';
import { activatePolicy, createDraftPolicy, loadActivePolicy } from './policies.ts';

type TenantTable =
  | 'tenants'
  | 'tickets'
  | 'messages'
  | 'actions'
  | 'action_events'
  | 'audit_log'
  | 'policies'
  | 'policy_rules';

interface RoleFlags extends QueryResultRow {
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
}

interface AuditPrivileges extends QueryResultRow {
  can_update: boolean;
  can_delete: boolean;
}

interface RoleNameRow extends QueryResultRow {
  rolname: string;
}

let client: Client | undefined;
let tenantA = '';
let tenantB = '';
let ticketA = '';
let ticketB = '';
let messageA = '';
let messageB = '';
let actionA = '';
let actionB = '';
let eventA = '';
let eventB = '';
let auditA = '';
let auditB = '';

const ACTION_STATUS_PATHS: Record<ActionStatus, readonly ActionStatus[]> = {
  proposed: [],
  approved: ['approved'],
  executing: ['approved', 'executing'],
  executed: ['approved', 'executing', 'executed'],
  failed: ['approved', 'executing', 'failed'],
  rejected: ['rejected'],
  expired: ['expired'],
};

function getClient(): Client {
  if (!client) {
    throw new Error('Test database client is not initialized.');
  }
  return client;
}

async function inAppUser<T>(tenantId: string | undefined, fn: () => Promise<T>): Promise<T> {
  const db = getClient();
  await db.query('BEGIN');
  let transactionStarted = true;
  try {
    await db.query('SET LOCAL ROLE app_user');
    if (tenantId) {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    }
    const result = await fn();
    await db.query('COMMIT');
    transactionStarted = false;
    return result;
  } catch (error: unknown) {
    if (transactionStarted) {
      await db.query('ROLLBACK');
    }
    throw error;
  }
}

async function insertAction(
  tenantId: string,
  ticketId: string,
  status: (typeof ACTION_STATUSES)[number],
  idempotencyKey: string,
  amountCents: number | null = null
): Promise<string> {
  const id = randomUUID();
  await getClient().query(
    `INSERT INTO app.actions
      (id, tenant_id, ticket_id, type, params, amount_cents, reason, status, idempotency_key)
     VALUES ($1, $2, $3, 'refund', '{}'::jsonb, $4, 'test action', $5, $6)`,
    [id, tenantId, ticketId, amountCents, status, idempotencyKey]
  );
  return id;
}

async function insertActionAtStatus(
  tenantId: string,
  ticketId: string,
  status: ActionStatus,
  idempotencyKey: string
): Promise<string> {
  const actionId = await insertAction(tenantId, ticketId, 'proposed', idempotencyKey);
  for (const nextStatus of ACTION_STATUS_PATHS[status]) {
    await getClient().query('UPDATE app.actions SET status = $1 WHERE id = $2', [
      nextStatus,
      actionId,
    ]);
  }
  return actionId;
}

async function expectDatabaseError(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code });
}

beforeAll(async () => {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL must be supplied for Docker integration tests.');
  }

  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('PORT', process.env.PORT ?? '3333');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('DATABASE_URL', 'postgresql://unused.invalid:5432/not-used');
  vi.stubEnv('TEST_DATABASE_URL', testDatabaseUrl);

  assertTestDatabase();
  await resetAndApplyTestMigrations();

  const env = loadEnv();
  if (!env.TEST_DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL is required for Docker integration tests.');
  }
  client = new Client({
    connectionString: env.TEST_DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'unknown';
    throw new Error(`Could not connect to the guarded Docker test database (pg code: ${code}).`);
  }

  tenantA = randomUUID();
  tenantB = randomUUID();
  ticketA = randomUUID();
  ticketB = randomUUID();
  messageA = randomUUID();
  messageB = randomUUID();
  actionA = randomUUID();
  actionB = randomUUID();
  eventA = randomUUID();
  eventB = randomUUID();
  auditA = randomUUID();
  auditB = randomUUID();

  await client.query(
    `INSERT INTO app.tenants (id, name, plan) VALUES
      ($1, 'Tenant A', 'launch'),
      ($2, 'Tenant B', 'launch')`,
    [tenantA, tenantB]
  );
  await client.query(
    `INSERT INTO app.tickets (id, tenant_id, customer_ref, customer_email, subject) VALUES
      ($1, $2, 'customer-a', 'a@example.invalid', 'Ticket A'),
      ($3, $4, 'customer-b', 'b@example.invalid', 'Ticket B')`,
    [ticketA, tenantA, ticketB, tenantB]
  );
  await client.query(
    `INSERT INTO app.messages (id, tenant_id, ticket_id, role, body) VALUES
      ($1, $2, $3, 'customer', 'Message A'),
      ($4, $5, $6, 'customer', 'Message B')`,
    [messageA, tenantA, ticketA, messageB, tenantB, ticketB]
  );
  await client.query(
    `INSERT INTO app.actions
      (id, tenant_id, ticket_id, type, reason, status, idempotency_key) VALUES
      ($1, $2, $3, 'refund', 'Seed action A', 'proposed', 'seed-a'),
      ($4, $5, $6, 'refund', 'Seed action B', 'proposed', 'seed-b')`,
    [actionA, tenantA, ticketA, actionB, tenantB, ticketB]
  );
  await client.query(
    `INSERT INTO app.action_events
      (id, tenant_id, action_id, from_status, to_status, actor) VALUES
      ($1, $2, $3, 'proposed', 'approved', 'seed'),
      ($4, $5, $6, 'proposed', 'approved', 'seed')`,
    [eventA, tenantA, actionA, eventB, tenantB, actionB]
  );
  await client.query(
    `INSERT INTO app.audit_log
      (id, tenant_id, ticket_id, action_id, actor, event) VALUES
      ($1, $2, $3, $4, 'seed', 'seed event A'),
      ($5, $6, $7, $8, 'seed', 'seed event B')`,
    [auditA, tenantA, ticketA, actionA, auditB, tenantB, ticketB, actionB]
  );
});

afterAll(async () => {
  await resetPool();
  if (client) {
    await client.end();
    client = undefined;
  }
  vi.unstubAllEnvs();
});

describe('tenant row-level security', () => {
  it('prevents either tenant from reading the other tenant’s rows', async () => {
    const rows: ReadonlyArray<readonly [TenantTable, string, string]> = [
      ['tickets', ticketA, ticketB],
      ['messages', messageA, messageB],
      ['actions', actionA, actionB],
      ['action_events', eventA, eventB],
      ['audit_log', auditA, auditB],
    ];

    for (const [table, idA, idB] of rows) {
      for (const [tenantId, hiddenId] of [
        [tenantA, idB],
        [tenantB, idA],
      ] as const) {
        const visibleRows = await inAppUser(tenantId, async () => {
          const result = await getClient().query(`SELECT id FROM app.${table} WHERE id = $1`, [
            hiddenId,
          ]);
          return result.rowCount ?? 0;
        });
        expect(visibleRows).toBe(0);
      }
    }
  });

  it('returns zero rows from every tenant table when no tenant is set', async () => {
    const tables: readonly TenantTable[] = [
      'tenants',
      'tickets',
      'messages',
      'actions',
      'action_events',
      'audit_log',
      'policies',
      'policy_rules',
    ];

    const visibleRows = await inAppUser(undefined, async () => {
      const counts: number[] = [];
      for (const table of tables) {
        const result = await getClient().query(`SELECT id FROM app.${table}`);
        counts.push(result.rowCount ?? 0);
      }
      return counts;
    });

    expect(visibleRows).toEqual(tables.map(() => 0));
  });

  it('blocks cross-tenant inserts and updates', async () => {
    await expectDatabaseError(
      inAppUser(tenantA, () =>
        getClient().query(
          `INSERT INTO app.tickets (tenant_id, customer_ref, customer_email, subject)
           VALUES ($1, 'cross-tenant', 'cross@example.invalid', 'Denied')`,
          [tenantB]
        )
      ),
      '42501'
    );

    await expectDatabaseError(
      inAppUser(tenantA, () =>
        getClient().query('UPDATE app.tickets SET tenant_id = $1 WHERE id = $2', [tenantB, ticketA])
      ),
      '42501'
    );
  });

  it('provides a transaction-scoped tenant context through withTenant', async () => {
    const visibleRows = await withTenant(tenantA, async tenantClient => {
      await tenantClient.query('SET LOCAL ROLE app_user');
      const result = await tenantClient.query('SELECT id FROM app.tickets');
      return result.rowCount ?? 0;
    });

    expect(visibleRows).toBe(1);
  });
});

describe('application database role', () => {
  it('is not superuser or bypass-RLS and cannot update or delete audit rows', async () => {
    await inAppUser(tenantA, async () => {
      const roleResult = await getClient().query<RoleFlags>(
        `SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
         FROM pg_roles WHERE rolname = current_user`
      );
      const flags = roleResult.rows[0];
      expect(flags).toBeDefined();
      expect(flags).toMatchObject({
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
      });

      const privilegeResult = await getClient().query<AuditPrivileges>(
        `SELECT
           has_table_privilege(current_user, 'app.audit_log', 'UPDATE') AS can_update,
           has_table_privilege(current_user, 'app.audit_log', 'DELETE') AS can_delete`
      );
      expect(privilegeResult.rows[0]).toEqual({ can_update: false, can_delete: false });
    });
  });

  it('revokes anon and authenticated access when those roles exist', async () => {
    const roleResult = await getClient().query<RoleNameRow>(
      `SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`
    );
    if (roleResult.rows.length === 0) {
      console.info('Skipped anon/authenticated access checks: roles do not exist in this database.');
      return;
    }

    const privileges = await inAppUser(undefined, () =>
      getClient().query<RoleNameRow & { can_use_schema: boolean; can_select_tickets: boolean }>(
        `SELECT
           roles.rolname,
           has_schema_privilege(roles.rolname, 'app', 'USAGE') AS can_use_schema,
           has_table_privilege(roles.rolname, 'app.tickets', 'SELECT') AS can_select_tickets
         FROM pg_roles AS roles
         WHERE roles.rolname IN ('anon', 'authenticated')`
      )
    );
    expect(privileges.rows).toHaveLength(roleResult.rows.length);
    for (const privilege of privileges.rows) {
      expect(privilege.can_use_schema).toBe(false);
      expect(privilege.can_select_tickets).toBe(false);
    }
  });
});

describe('database integrity', () => {
  it('matches the core transition table for every action status pair', async () => {
    for (const from of ACTION_STATUSES) {
      for (const to of ACTION_STATUSES) {
        const actionId = await insertActionAtStatus(
          tenantA,
          ticketA,
          from,
          `transition-${from}-${to}-${randomUUID()}`
        );
        const eventsBefore = await getClient().query<{ from_status: string; to_status: string }>(
          `SELECT from_status, to_status FROM app.action_events
           WHERE action_id = $1 ORDER BY created_at, id`,
          [actionId]
        );
        const update = inAppUser(tenantA, () =>
          getClient().query('UPDATE app.actions SET status = $1 WHERE id = $2', [to, actionId])
        );

        if (canTransition(from, to)) {
          await expect(update).resolves.toMatchObject({ rowCount: 1 });
          const events = await getClient().query<{ from_status: string; to_status: string }>(
            `SELECT from_status, to_status FROM app.action_events
             WHERE action_id = $1 ORDER BY created_at, id`,
            [actionId]
          );
          expect(events.rows).toHaveLength((eventsBefore.rowCount ?? 0) + 1);
          expect(events.rows.filter(event => event.from_status === from && event.to_status === to))
            .toHaveLength(1);
        } else {
          await expectDatabaseError(update, '23514');
          const current = await getClient().query<{ status: string }>(
            'SELECT status FROM app.actions WHERE id = $1',
            [actionId]
          );
          expect(current.rows[0]?.status).toBe(from);
          const events = await getClient().query(
            `SELECT from_status, to_status FROM app.action_events
             WHERE action_id = $1 ORDER BY created_at, id`,
            [actionId]
          );
          expect(events.rows).toEqual(eventsBefore.rows);
        }
      }
    }
  });

  describe('policy persistence', () => {
    it('isolates policies and their rules between tenants', async () => {
      const policyA = randomUUID();
      const policyB = randomUUID();
      const ruleA = randomUUID();
      const ruleB = randomUUID();
      const db = getClient();

      await db.query(
        `INSERT INTO app.policies (id, tenant_id, version)
         VALUES ($1, $2, 8101), ($3, $4, 8101)`,
        [policyA, tenantA, policyB, tenantB],
      );
      await db.query(
        `INSERT INTO app.policy_rules
          (id, policy_id, priority, conditions, outcome, source_line)
         VALUES ($1, $2, 10, '[]'::jsonb, 'allow', 'Tenant A rule'),
                ($3, $4, 10, '[]'::jsonb, 'allow', 'Tenant B rule')`,
        [ruleA, policyA, ruleB, policyB],
      );

      const visible = await inAppUser(tenantA, async () => {
        const policies = await db.query<{ id: string }>(
          'SELECT id FROM app.policies WHERE id IN ($1, $2) ORDER BY id',
          [policyA, policyB],
        );
        const rules = await db.query<{ id: string }>(
          'SELECT id FROM app.policy_rules WHERE id IN ($1, $2) ORDER BY id',
          [ruleA, ruleB],
        );
        return { policies: policies.rows.map(row => row.id), rules: rules.rows.map(row => row.id) };
      });

      expect(visible.policies).toEqual([policyA]);
      expect(visible.rules).toEqual([ruleA]);
      await expectDatabaseError(
        inAppUser(tenantA, () =>
          db.query(
            `INSERT INTO app.policy_rules
              (policy_id, priority, conditions, outcome, source_line)
             VALUES ($1, 10, '[]'::jsonb, 'allow', 'Cross-tenant rule')`,
            [policyB],
          ),
        ),
        '42501',
      );
    });

    it('activates a draft policy and archives the previous active policy atomically', async () => {
      const first = await createDraftPolicy(tenantA, {
        version: 8201,
        rules: DEFAULT_POLICY_RULES,
      });
      const second = await createDraftPolicy(tenantA, {
        version: 8202,
        rules: DEFAULT_POLICY_RULES,
      });

      await activatePolicy(tenantA, first.id);
      await activatePolicy(tenantA, second.id);

      const active = await loadActivePolicy(tenantA);
      expect(active?.id).toBe(second.id);
      expect(active?.status).toBe('active');
      expect(active?.rules).toHaveLength(DEFAULT_POLICY_RULES.length);
      expect(active?.rules.map(rule => rule.sourceLine)).toEqual(
        expect.arrayContaining(DEFAULT_POLICY_RULES.map(rule => rule.sourceLine)),
      );

      const statuses = await getClient().query<{ id: string; status: string }>(
        `SELECT id, status FROM app.policies
         WHERE id IN ($1, $2) ORDER BY version`,
        [first.id, second.id],
      );
      expect(statuses.rows).toEqual([
        { id: first.id, status: 'archived' },
        { id: second.id, status: 'active' },
      ]);

      await expect(activatePolicy(tenantA, randomUUID())).rejects.toThrow('not found');
      const stillActive = await loadActivePolicy(tenantA);
      expect(stillActive?.id).toBe(second.id);
    });
  });

  it('requires new actions to start in proposed status', async () => {
    await expectDatabaseError(
      insertAction(tenantA, ticketA, 'approved', `initial-${randomUUID()}`),
      '23514'
    );
  });

  it('rejects audit-log update, delete, and truncate even when run as app_user', async () => {
    const db = getClient();
    await db.query('GRANT UPDATE, DELETE, TRUNCATE ON app.audit_log TO app_user');
    try {
      await expectDatabaseError(
        inAppUser(tenantA, () =>
          db.query('UPDATE app.audit_log SET event = $1 WHERE id = $2', ['mutated', auditA])
        ),
        '55000'
      );
      await expectDatabaseError(
        inAppUser(tenantA, () => db.query('DELETE FROM app.audit_log WHERE id = $1', [auditA])),
        '55000'
      );
      await expectDatabaseError(
        inAppUser(tenantA, () => db.query('TRUNCATE app.audit_log')),
        '55000'
      );
    } finally {
      await db.query('REVOKE UPDATE, DELETE, TRUNCATE ON app.audit_log FROM app_user');
    }
  });

  it('enforces tenant-scoped idempotency keys', async () => {
    const key = `idempotency-${randomUUID()}`;
    await inAppUser(tenantA, () => insertAction(tenantA, ticketA, 'proposed', key));
    await expectDatabaseError(
      inAppUser(tenantA, () => insertAction(tenantA, ticketA, 'proposed', key)),
      '23505'
    );
    await expect(inAppUser(tenantB, () => insertAction(tenantB, ticketB, 'proposed', key))).resolves
      .toBeDefined();
  });

  it('rejects negative amount_cents', async () => {
    await expectDatabaseError(
      inAppUser(tenantA, () =>
        insertAction(tenantA, ticketA, 'proposed', `negative-${randomUUID()}`, -1)
      ),
      '23514'
    );
  });
});
