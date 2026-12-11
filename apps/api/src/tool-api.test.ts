import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import type { ApiKeyAuth } from '@support-agent/db';
import type { ToolCallResult, ToolRegistry } from '@support-agent/core';
import { RateLimiter, createV1Router, type V1Deps } from './tool-api.ts';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const KEY_A = `sa_live_aaaaaaaa_${'b'.repeat(43)}`;
const KEY_B = `sa_live_bbbbbbbb_${'c'.repeat(43)}`;

function authFor(key: string, overrides: Partial<ApiKeyAuth> = {}): ApiKeyAuth | null {
  if (key === KEY_A) {
    return {
      keyId: 'key-a',
      tenantId: TENANT_A,
      kind: 'write',
      allowedTools: ['list_tickets', 'get_policy', 'propose_action'],
      scopes: [],
      prefix: 'aaaaaaaa',
      ...overrides,
    };
  }
  if (key === KEY_B) {
    return {
      keyId: 'key-b',
      tenantId: TENANT_B,
      kind: 'read',
      allowedTools: ['list_tickets', 'get_policy'],
      scopes: ['customers.write'],
      prefix: 'bbbbbbbb',
      ...overrides,
    };
  }
  return null;
}

const ListTicketsInput = z.object({ limit: z.number().int().min(1).max(100).default(20) }).strict();
const ListTicketsOutput = z.object({ tickets: z.array(z.object({ id: z.string() })) });

function fakeRegistry(calls: { ctx: unknown; name: string; input: unknown }[]): ToolRegistry {
  const tools = [
    {
      name: 'list_tickets',
      description: 'List tickets',
      risk: 'read' as const,
      inputSchema: ListTicketsInput,
      outputSchema: ListTicketsOutput,
    },
    {
      name: 'propose_action',
      description: 'Propose an action',
      risk: 'write' as const,
      inputSchema: z.object({ type: z.string() }).strict(),
      outputSchema: z.object({ actionId: z.string() }),
    },
    {
      name: 'approve_action',
      description: 'Approve an action',
      risk: 'write' as const,
      inputSchema: z.object({ actionId: z.string().uuid() }).strict(),
      outputSchema: z.object({ status: z.string() }),
    },
  ];
  return {
    list: () => tools,
    call: async (ctx, name, input): Promise<ToolCallResult> => {
      calls.push({ ctx, name, input });
      const tool = tools.find(candidate => candidate.name === name);
      if (!tool) {
        return { status: 'failure', error: { code: 'tool_not_found', message: 'Unknown tool.' } };
      }
      const parsed = tool.inputSchema.safeParse(input);
      if (!parsed.success) {
        return { status: 'failure', error: { code: 'invalid_input', message: 'Bad input.' } };
      }
      if (name === 'list_tickets') {
        return { status: 'success', data: { tickets: [{ id: 't-1' }] } };
      }
      return { status: 'success', data: { actionId: 'a-1', status: 'executed' } };
    },
  };
}

function buildApp(overrides: Partial<V1Deps> = {}) {
  const calls: { ctx: unknown; name: string; input: unknown }[] = [];
  const upserts: { tenantId: string; records: unknown }[] = [];
  const deps: V1Deps = {
    authenticate: async key => authFor(key ?? ''),
    registryFor: () => fakeRegistry(calls),
    upsertCustomers: async (tenantId, records) => {
      upserts.push({ tenantId, records });
      return { inserted: 1, updated: 0, unchanged: 0 };
    },
    rateLimiter: new RateLimiter(),
    ...overrides,
  };
  const app = express();
  app.use(createV1Router(deps));
  return { app, calls, upserts, deps };
}

beforeEach(() => {
  vi.stubEnv('LOG_LEVEL', 'silent');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('authentication', () => {
  it('rejects missing, malformed and unknown keys with identical 401 shapes', async () => {
    const { app } = buildApp();
    const responses = await Promise.all([
      request(app).get('/tools'),
      request(app).get('/tools').set('Authorization', 'Bearer garbage'),
      request(app).get('/tools').set('Authorization', `Bearer ${KEY_A.slice(0, -1)}x`),
      request(app).get('/tools').set('Authorization', 'Basic abc'),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: { code: 'unauthorized', message: 'Invalid or expired API key.' },
      });
    }
  });

  it('requires auth on /health inside the v1 router', async () => {
    const { app } = buildApp();
    const unauth = await request(app).get('/health');
    expect(unauth.status).toBe(401);
    const authed = await request(app).get('/health').set('Authorization', `Bearer ${KEY_A}`);
    expect(authed.status).toBe(200);
    expect(authed.body).toEqual({ status: 'ok' });
  });
});

describe('GET /tools', () => {
  it('lists only tools the key may call, with JSON schemas', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/tools').set('Authorization', `Bearer ${KEY_B}`);
    expect(res.status).toBe(200);
    const names = res.body.tools.map((tool: { name: string }) => tool.name);
    expect(names).toEqual(['list_tickets']);
    expect(res.body.tools[0].inputSchema).toMatchObject({ type: 'object' });
  });
});

describe('POST /tools/:name', () => {
  it('calls an allowed tool with tenant and actor from the key only', async () => {
    const { app, calls } = buildApp();
    const res = await request(app)
      .post('/tools/list_tickets')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { limit: 5 }, tenantId: TENANT_B });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { tickets: [{ id: 't-1' }] } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.ctx).toMatchObject({
      tenantId: TENANT_A,
      actor: 'mcp',
      allowedTools: ['list_tickets', 'get_policy', 'propose_action'],
      keyPrefix: 'aaaaaaaa',
    });
  });

  it('returns 403 for tools outside allowed_tools', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/tools/approve_action')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { actionId: '33333333-3333-4333-8333-333333333333' } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden_tool');
  });

  it('returns 403 when a read key calls a write tool', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/tools/propose_action')
      .set('Authorization', `Bearer ${KEY_B}`)
      .send({ input: { type: 'refund' } });
    expect(res.status).toBe(403);
  });

  it('returns 403 when a write key calls approve_action', async () => {
    const { app } = buildApp({
      authenticate: async key => authFor(key ?? '', {
        kind: 'write',
        allowedTools: ['list_tickets', 'approve_action'],
      }),
    });
    const res = await request(app)
      .post('/tools/approve_action')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { actionId: '33333333-3333-4333-8333-333333333333' } });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden_tool');
  });

  it('allows an approver key to call approve_action', async () => {
    const { app, calls } = buildApp({
      authenticate: async key => authFor(key ?? '', {
        kind: 'approver',
        allowedTools: ['approve_action'],
      }),
    });
    const res = await request(app)
      .post('/tools/approve_action')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { actionId: '33333333-3333-4333-8333-333333333333' } });
    expect(res.status).toBe(200);
    expect(calls[0]?.ctx).toMatchObject({ actor: 'mcp' });
  });

  it('returns 404 for unknown tools and 400 for bad input', async () => {
    const { app } = buildApp();
    const unknown = await request(app)
      .post('/tools/nope')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: {} });
    expect(unknown.status).toBe(404);

    const badJson = await request(app)
      .post('/tools/list_tickets')
      .set('Authorization', `Bearer ${KEY_A}`)
      .set('Content-Type', 'application/json')
      .send('{"input":');
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.code).toBe('invalid_input');

    const missingInput = await request(app)
      .post('/tools/list_tickets')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({});
    expect(missingInput.status).toBe(400);

    const wrongType = await request(app)
      .post('/tools/list_tickets')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { limit: 'lots' } });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.error.code).toBe('invalid_input');
  });

  it('rejects oversized bodies', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/tools/list_tickets')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ input: { padding: 'x'.repeat(300 * 1024) } });
    expect(res.status).toBe(400);
  });
});

describe('rate limiting', () => {
  it('returns 429 with Retry-After after 60 requests per minute', async () => {
    const { app } = buildApp();
    let lastStatus = 0;
    let lastHeaders: Record<string, unknown> = {};
    let lastBody: { error?: { code?: string } } = {};
    for (let index = 0; index < 61; index += 1) {
      const res = await request(app)
        .post('/tools/list_tickets')
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({ input: {} });
      lastStatus = res.status;
      lastHeaders = res.headers;
      lastBody = res.body;
    }
    expect(lastStatus).toBe(429);
    expect(lastHeaders['retry-after']).toBeDefined();
    expect(lastBody.error?.code).toBe('rate_limited');
  });

  it('applies a separate 10-per-minute limit to write tools', async () => {
    const { app } = buildApp();
    let lastStatus = 0;
    for (let index = 0; index < 11; index += 1) {
      const res = await request(app)
        .post('/tools/propose_action')
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({ input: { type: 'refund' } });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});

describe('POST /customers:upsert', () => {
  const customer = {
    customerRef: 'cust-1',
    email: 'c@example.com',
    displayName: 'Customer One',
    planName: 'team',
    billingInterval: 'monthly',
    subscriptionStatus: 'active',
    amountPaidCents: 4900,
    lastPaymentAt: '2025-01-15T10:00:00Z',
    usageLevel: 'low',
    priorRefundCount: 0,
    retentionOfferState: 'none',
  };

  it('upserts customers for a key with customers.write scope', async () => {
    const { app, upserts } = buildApp();
    const res = await request(app)
      .post('/customers:upsert')
      .set('Authorization', `Bearer ${KEY_B}`)
      .send({ customers: [customer] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ inserted: 1, updated: 0, unchanged: 0 });
    expect(upserts[0]?.tenantId).toBe(TENANT_B);
  });

  it('rejects keys without the customers.write scope', async () => {
    const { app, upserts } = buildApp();
    const res = await request(app)
      .post('/customers:upsert')
      .set('Authorization', `Bearer ${KEY_A}`)
      .send({ customers: [customer] });
    expect(res.status).toBe(403);
    expect(upserts).toHaveLength(0);
  });

  it('validates the body and rejects duplicate customer refs', async () => {
    const { app } = buildApp();
    const empty = await request(app)
      .post('/customers:upsert')
      .set('Authorization', `Bearer ${KEY_B}`)
      .send({ customers: [] });
    expect(empty.status).toBe(400);

    const badRow = await request(app)
      .post('/customers:upsert')
      .set('Authorization', `Bearer ${KEY_B}`)
      .send({ customers: [{ customerRef: 'x' }] });
    expect(badRow.status).toBe(400);

    const dup = await request(app)
      .post('/customers:upsert')
      .set('Authorization', `Bearer ${KEY_B}`)
      .send({ customers: [customer, customer] });
    expect(dup.status).toBe(400);
    expect(dup.body.error.code).toBe('invalid_input');
  });
});

describe('log safety', () => {
  it('never writes the API key to captured log output during a full call', async () => {
    const chunks: string[] = [];
    const originalWriteSync = fs.writeSync;
    const spy = vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, chunk: unknown) => {
      if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
        chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      }
      return originalWriteSync(fd, chunk as never);
    }) as typeof fs.writeSync);
    try {
      const { app } = buildApp();
      await request(app).get('/tools').set('Authorization', `Bearer ${KEY_A}`);
      await request(app).get('/tools').set('Authorization', 'Bearer totally-invalid');
      await new Promise(resolve => setTimeout(resolve, 150));
    } finally {
      spy.mockRestore();
    }
    const output = chunks.join('');
    expect(output).not.toContain(KEY_A);
    expect(output).not.toContain('sa_live_');
  });
});

describe('GET /tools schema sanity', () => {
  it('returns schemas that describe an object input for every tool', async () => {
    const { app } = buildApp();
    const res = await request(app).get('/tools').set('Authorization', `Bearer ${KEY_A}`);
    expect(res.status).toBe(200);
    for (const tool of res.body.tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(typeof tool.description).toBe('string');
      expect(['read', 'write']).toContain(tool.risk);
    }
  });
});
