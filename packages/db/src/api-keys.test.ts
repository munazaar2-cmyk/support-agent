import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import {
  FakeAccountProvider,
  FakeExecutor,
} from '@support-agent/executors';
import { assertTestDatabase } from './guard.ts';
import { resetAndApplyTestMigrations } from './migration-test-helper.ts';
import { resetPool, withSystemClient, withTenant } from './pool.ts';
import {
  authenticateApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
  validateApiKeyTools,
} from './api-keys.ts';
import { createSupportToolRegistry } from './tools.ts';
import { FakeEmbedder } from './embeddings.ts';

let client: Client;
let tenantA: string;
let tenantB: string;
let ticketA: string;
let ticketB: string;

const READ_TOOLS = ['get_account_status', 'get_policy', 'list_tickets', 'search_docs'];
const WRITE_TOOLS = ['propose_action'];
const ALL_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS, 'approve_action', 'read_audit_log'];

const availableTools = ALL_TOOLS.map(name => ({
  name,
  risk: name === 'propose_action' || name === 'approve_action' ? 'write' as const : 'read' as const,
}));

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

  tenantA = randomUUID();
  tenantB = randomUUID();
  ticketA = randomUUID();
  ticketB = randomUUID();
  await client.query(
    `INSERT INTO app.tenants (id, name, plan) VALUES
      ($1, 'Key Tenant A', 'launch'),
      ($2, 'Key Tenant B', 'launch')`,
    [tenantA, tenantB],
  );
  await client.query(
    `INSERT INTO app.tickets (id, tenant_id, customer_ref, customer_email, subject) VALUES
      ($1, $2, 'customer-a', 'a@example.invalid', 'Ticket A'),
      ($3, $4, 'customer-b', 'b@example.invalid', 'Ticket B')`,
    [ticketA, tenantA, ticketB, tenantB],
  );
});

afterAll(async () => {
  await resetPool();
  if (client) {
    await client.end();
  }
});

async function createKey(
  tenantId: string,
  kind: 'read' | 'write' | 'approver',
  tools: readonly string[] = READ_TOOLS,
  extra: { scopes?: ('customers.write')[]; expiresAt?: Date | null } = {},
) {
  return createApiKey({
    tenantId,
    name: `test-${randomUUID().slice(0, 8)}`,
    kind,
    allowedTools: tools,
    scopes: extra.scopes,
    createdVia: 'cli',
    approverConfirmedByHuman: kind === 'approver',
    expiresAt: extra.expiresAt,
    availableTools,
  });
}

describe('createApiKey', () => {
  it('returns a key in sa_live_<prefix8>_<secret> format and stores only its hash', async () => {
    const created = await createKey(tenantA, 'read');
    expect(created.key).toMatch(/^sa_live_[a-z2-7]{8}_[A-Za-z0-9_-]{43}$/);
    expect(created.prefix).toBe(created.key.split('_')[2]);

    const row = await withTenant(tenantA, async tx => {
      const result = await tx.query<{ key_hash: string }>(
        "SELECT encode(key_hash, 'hex') AS key_hash FROM app.api_keys WHERE key_prefix = $1",
        [created.prefix],
      );
      return result.rows[0];
    });
    expect(row?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.key_hash).not.toContain('sa_live');

    const listed = await listApiKeys(tenantA);
    const summary = listed.find(entry => entry.prefix === created.prefix);
    expect(summary).toBeDefined();
    expect(JSON.stringify(summary)).not.toContain(created.key);
    expect(summary?.allowedTools).toEqual(expect.arrayContaining(READ_TOOLS));
  });

  it('authenticates a valid key and returns tenant, kind and tools', async () => {
    const created = await createKey(tenantB, 'write', [...READ_TOOLS, 'propose_action']);
    const auth = await authenticateApiKey(created.key);
    expect(auth).not.toBeNull();
    expect(auth?.tenantId).toBe(tenantB);
    expect(auth?.kind).toBe('write');
    expect(auth?.allowedTools).toEqual(expect.arrayContaining([...READ_TOOLS, 'propose_action']));
    expect(auth?.prefix).toBe(created.prefix);
  });

  it('rejects approver keys created via CLI without the human flag', async () => {
    await expect(createApiKey({
      tenantId: tenantA,
      name: 'sneaky',
      kind: 'approver',
      allowedTools: ['approve_action'],
      createdVia: 'cli',
      approverConfirmedByHuman: false,
      availableTools,
    })).rejects.toThrow(/human confirmation/);
  });

  it('enforces kind/tool CHECK constraints at the database level', async () => {
    await expect(withSystemClient(async tx => {
      await tx.query(
        `INSERT INTO app.api_keys
           (tenant_id, name, key_prefix, key_hash, kind, allowed_tools, scopes, created_via)
         VALUES ($1, 'bad', 'bbbbbbbb', '\\x00', 'write', ARRAY['approve_action'], '{}', 'cli')`,
        [tenantA],
      );
    })).rejects.toMatchObject({ code: '23514' });

    await expect(withSystemClient(async tx => {
      await tx.query(
        `INSERT INTO app.api_keys
           (tenant_id, name, key_prefix, key_hash, kind, allowed_tools, scopes, created_via)
         VALUES ($1, 'bad2', 'cccccccc', '\\x00', 'approver', ARRAY['list_tickets'], '{}', 'cli')`,
        [tenantA],
      );
    })).rejects.toMatchObject({ code: '23514' });
  });
});

describe('authenticateApiKey', () => {
  it('returns null for missing, malformed, unknown-prefix and wrong-secret keys', async () => {
    expect(await authenticateApiKey(undefined)).toBeNull();
    expect(await authenticateApiKey('not-a-key')).toBeNull();
    expect(await authenticateApiKey('sa_live_zzzzzzzz_' + 'a'.repeat(43))).toBeNull();

    const created = await createKey(tenantA, 'read');
    const wrongSecret = created.key.replace(/.$/, created.key.endsWith('a') ? 'b' : 'a');
    expect(await authenticateApiKey(wrongSecret)).toBeNull();
  });

  it('returns null for revoked and expired keys', async () => {
    const revoked = await createKey(tenantA, 'read');
    expect(await revokeApiKey(tenantA, revoked.prefix)).toBe(true);
    expect(await authenticateApiKey(revoked.key)).toBeNull();

    const expired = await createKey(tenantA, 'read', READ_TOOLS, {
      expiresAt: new Date(Date.now() - 1000),
    });
    expect(await authenticateApiKey(expired.key)).toBeNull();
  });

  it('updates last_used_at at most once per minute', async () => {
    const created = await createKey(tenantA, 'read');
    await authenticateApiKey(created.key);
    const first = await withTenant(tenantA, async tx => {
      const result = await tx.query<{ last_used_at: Date }>(
        'SELECT last_used_at FROM app.api_keys WHERE key_prefix = $1',
        [created.prefix],
      );
      return result.rows[0]?.last_used_at ?? null;
    });
    expect(first).not.toBeNull();
    await authenticateApiKey(created.key);
    const second = await withTenant(tenantA, async tx => {
      const result = await tx.query<{ last_used_at: Date }>(
        'SELECT last_used_at FROM app.api_keys WHERE key_prefix = $1',
        [created.prefix],
      );
      return result.rows[0]?.last_used_at ?? null;
    });
    expect(second?.getTime()).toBe(first?.getTime());
  });
});

describe('app.resolve_api_key', () => {
  it('returns nothing for an unknown prefix and cannot enumerate keys', async () => {
    const result = await withSystemClient(async tx => {
      return tx.query(
        `SELECT id FROM app.resolve_api_key('zzzzzzzz')`,
      );
    });
    expect(result.rows).toHaveLength(0);

    const privilege = await withSystemClient(async tx => {
      const res = await tx.query<{ allowed: boolean }>(
        `SELECT has_function_privilege('public', 'app.resolve_api_key(text)', 'EXECUTE') AS allowed`,
      );
      return res.rows[0]?.allowed;
    });
    expect(privilege).toBe(false);
  });
});

describe('tenant isolation through authenticated keys', () => {
  it("tenant A's key only sees tenant A's tickets", async () => {
    const keyA = await createKey(tenantA, 'read');
    const auth = await authenticateApiKey(keyA.key);
    expect(auth).not.toBeNull();
    if (!auth) {
      return;
    }
    const registry = createSupportToolRegistry({
      accountProvider: new FakeAccountProvider({}),
      executor: new FakeExecutor(),
      embedder: new FakeEmbedder(),
    });
    const result = await registry.call(
      {
        tenantId: auth.tenantId,
        actor: 'mcp',
        allowedTools: auth.allowedTools,
        keyPrefix: auth.prefix,
      },
      'list_tickets',
      {},
    );
    expect(result.status).toBe('success');
    if (result.status !== 'success') {
      return;
    }
    const tickets = (result.data as { tickets: { id: string; subject: string }[] }).tickets;
    expect(tickets.map(ticket => ticket.id)).toContain(ticketA);
    expect(tickets.map(ticket => ticket.id)).not.toContain(ticketB);
    expect(tickets.every(ticket => ticket.subject === 'Ticket A')).toBe(true);
  });
});

describe('validateApiKeyTools', () => {
  it('rejects read keys holding write tools and write keys holding approve_action', () => {
    expect(() => validateApiKeyTools('read', ['list_tickets', 'propose_action'], availableTools))
      .toThrow(/write tools/);
    expect(() => validateApiKeyTools('write', ['approve_action'], availableTools))
      .toThrow(/approve_action/);
    expect(() => validateApiKeyTools('approver', ['list_tickets'], availableTools))
      .toThrow(/must include approve_action/);
    expect(() => validateApiKeyTools('read', ['list_tickets'], availableTools)).not.toThrow();
  });
});
