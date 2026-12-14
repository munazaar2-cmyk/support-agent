import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { ResolvedInboundChannel, TicketRecord } from '@support-agent/db';
import { createInboundEmailRouter, type InboundEmailDeps } from './inbound-email.ts';

const TENANT = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'a'.repeat(43);
const SECRET = 's3cr3t-inbound-secret';
const SECRET_HASH = createHash('sha256').update(SECRET, 'utf8').digest();

function channel(overrides: Partial<ResolvedInboundChannel> = {}): ResolvedInboundChannel {
  return {
    tenantId: TENANT,
    secretHash: SECRET_HASH,
    settings: { from_address: 'support@bright.example' },
    fromName: 'Bright Support',
    replyToDomain: 'reply.bright.example',
    ...overrides,
  };
}

function ticket(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: TENANT,
    status: 'open',
    channel: 'email',
    identityVerified: false,
    emailMatched: false,
    customerEmail: 'customer@example.com',
    subject: 'Help',
    ...overrides,
  };
}

interface Harness {
  app: express.Express;
  created: Array<Record<string, unknown>>;
  appended: Array<Record<string, unknown>>;
  enqueued: Array<{ tenantId: string; ticketId: string }>;
  existingMessages: Set<string>;
  ticketsByThread: Map<string, TicketRecord>;
  ticketsById: Map<string, TicketRecord>;
  customers: Map<string, { customerRef: string }>;
  notes: Array<Record<string, unknown>>;
}

function buildApp(options: {
  resolved?: ResolvedInboundChannel | null;
  appendThrows?: boolean;
  appendThrowsGeneric?: boolean;
  launch?: 'draft' | 'live';
} = {}): Harness {
  const resolved = options.resolved === undefined ? channel() : options.resolved;
  const created: Array<Record<string, unknown>> = [];
  const appended: Array<Record<string, unknown>> = [];
  const enqueued: Array<{ tenantId: string; ticketId: string }> = [];
  const existingMessages = new Set<string>();
  const ticketsByThread = new Map<string, TicketRecord>();
  const ticketsById = new Map<string, TicketRecord>();
  const customers = new Map<string, { customerRef: string }>();
  const notes: Array<Record<string, unknown>> = [];
  let counter = 0;

  const deps: InboundEmailDeps = {
    resolveChannel: vi.fn(async () => resolved),
    secretMatches: (provided, hash) =>
      hash !== null && createHash('sha256').update(provided, 'utf8').digest().equals(hash),
    findTicketByThread: vi.fn(async (_t, threadId) => ticketsByThread.get(threadId) ?? null),
    findTicketById: vi.fn(async (_t, id) => ticketsById.get(id) ?? null),
    findCustomerByEmail: vi.fn(async (_t, email) => customers.get(email.toLowerCase()) ?? null),
    messageExists: vi.fn(async (_t, id) => existingMessages.has(id)),
    createTicket: vi.fn(async input => {
      counter += 1;
      const t = ticket({
        id: `44444444-4444-4444-8444-${String(counter).padStart(12, '0')}`,
        tenantId: input.tenantId,
        channel: 'email',
        identityVerified: input.identityVerified,
        emailMatched: input.emailMatched,
        customerEmail: input.customerEmail,
        subject: input.subject,
      });
      created.push(input as unknown as Record<string, unknown>);
      ticketsByThread.set(input.externalThreadId, t);
      ticketsById.set(t.id, t);
      return t;
    }),
    appendMessage: vi.fn(async input => {
      if (options.appendThrows) {
        throw Object.assign(new Error('duplicate key'), { code: '23505' });
      }
      if (options.appendThrowsGeneric) {
        throw new Error('connection reset');
      }
      appended.push(input as unknown as Record<string, unknown>);
      existingMessages.add(input.externalMessageId);
      return `msg-${appended.length}`;
    }),
    enqueueRun: vi.fn(async (tenantId, ticketId) => {
      enqueued.push({ tenantId, ticketId });
      return 'job-1';
    }),
    launchStatus: vi.fn(async () => options.launch ?? ('live' as const)),
    appendInternalNote: vi.fn(async input => {
      notes.push(input as unknown as Record<string, unknown>);
      return undefined;
    }),
  };
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/v1/inbound/email', createInboundEmailRouter(deps));
  return { app, created, appended, enqueued, existingMessages, ticketsByThread, ticketsById, customers, notes };
}

function postmarkPayload(overrides: Record<string, unknown> = {}) {
  return {
    From: 'Customer Name <customer@example.com>',
    FromName: 'Customer Name',
    To: 'support+token@reply.bright.example',
    Subject: 'Help with billing',
    MessageID: 'pm-message-1',
    TextBody: 'I need help with my invoice.',
    ...overrides,
  };
}

function post(app: express.Express, body: unknown, auth?: string) {
  const req = request(app).post(`/v1/inbound/email/${TOKEN}`);
  if (auth !== undefined) {
    req.set('Authorization', auth);
  }
  return req.send(body as object);
}

describe('POST /v1/inbound/email/:token', () => {
  it('returns 404 for an unknown token', async () => {
    const { app } = buildApp({ resolved: null });
    const res = await post(app, postmarkPayload(), `Basic ${Buffer.from(`x:${SECRET}`).toString('base64')}`);
    expect(res.status).toBe(404);
  });

  it('rejects a missing or wrong secret', async () => {
    const { app } = buildApp();
    expect((await post(app, postmarkPayload())).status).toBe(401);
    expect((await post(app, postmarkPayload(), 'Basic bm90OnRoZXNlY3JldA==')).status).toBe(401);
  });

  it('accepts the secret via X-Inbound-Secret header', async () => {
    const { app, created, appended, enqueued } = buildApp();
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload());
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBeDefined();
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      channel: 'email',
      customerEmail: 'customer@example.com',
      identityVerified: false,
      emailMatched: false,
    });
    expect(appended[0]).toMatchObject({
      role: 'customer',
      direction: 'inbound',
      body: 'I need help with my invoice.',
    });
    expect(enqueued).toEqual([{ tenantId: TENANT, ticketId: res.body.ticketId }]);
  });

  it('tickets for a human without running the agent while in draft', async () => {
    const { app, created, enqueued, notes } = buildApp({ launch: 'draft' });
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload());
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBeDefined();
    expect(created).toHaveLength(1);
    expect(enqueued).toHaveLength(0);
    expect(notes).toHaveLength(1);
    expect(String(notes[0]?.body)).toContain('draft');
  });

  it('accepts HTTP Basic auth with the secret as password', async () => {
    const { app } = buildApp();
    const res = await post(
      app,
      postmarkPayload(),
      `Basic ${Buffer.from(`postmark:${SECRET}`).toString('base64')}`,
    );
    expect(res.status).toBe(200);
  });

  it('dedupes on the RFC Message-ID header', async () => {
    const { app, existingMessages } = buildApp();
    existingMessages.add('<rfc-1@example.com>');
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload({
        Headers: [{ Name: 'Message-ID', Value: '<rfc-1@example.com>' }],
      }));
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
  });

  it('treats a concurrent unique-violation as a duplicate', async () => {
    const { app } = buildApp({ appendThrows: true });
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload());
    expect(res.status).toBe(200);
    expect(res.body.duplicate).toBe(true);
  });

  it('does not mask non-duplicate append failures as duplicates', async () => {
    const { app } = buildApp({ appendThrowsGeneric: true });
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload());
    expect(res.status).toBe(500);
    expect(res.body.duplicate).toBeUndefined();
  });

  it('threads a reply onto the ticket embedded in our Message-ID', async () => {
    const ticketId = '55555555-5555-4555-8555-555555555555';
    const { app, ticketsById, appended } = buildApp();
    const existing = ticket({ id: ticketId, subject: 'Original' });
    ticketsById.set(ticketId, existing);
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload({
        Headers: [
          { Name: 'In-Reply-To', Value: `<ticket-${ticketId}-abc123@reply.bright.example>` },
          { Name: 'References', Value: `<ticket-${ticketId}-abc123@reply.bright.example>` },
        ],
      }));
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBe(ticketId);
    expect(appended).toHaveLength(1);
  });

  it('threads via References when In-Reply-To misses', async () => {
    const threadId = '<thread-root@example.com>';
    const { app, ticketsByThread, appended } = buildApp();
    const existing = ticket({ subject: 'Threaded' });
    ticketsByThread.set(threadId, existing);
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload({
        Headers: [
          { Name: 'In-Reply-To', Value: '<unknown@example.com>' },
          { Name: 'References', Value: `<older@example.com> ${threadId}` },
        ],
      }));
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBe(existing.id);
    expect(appended).toHaveLength(1);
  });

  it('marks email_matched when the sender matches a customer', async () => {
    const { app, customers, created } = buildApp();
    customers.set('customer@example.com', { customerRef: 'cust-42' });
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send(postmarkPayload());
    expect(res.status).toBe(200);
    expect(created[0]).toMatchObject({
      customerRef: 'cust-42',
      emailMatched: true,
      identityVerified: false,
    });
  });

  it('ignores auto-replies and noreply senders (loop guard)', async () => {
    const { app, appended, enqueued } = buildApp();
    for (const payload of [
      postmarkPayload({ Headers: [{ Name: 'Auto-Submitted', Value: 'auto-replied' }] }),
      postmarkPayload({ From: 'no-reply@bright.example' }),
      postmarkPayload({ From: 'mailer-daemon@example.com' }),
      postmarkPayload({ From: 'support@bright.example' }), // own from_address
    ]) {
      const res = await request(app)
        .post(`/v1/inbound/email/${TOKEN}`)
        .set('X-Inbound-Secret', SECRET)
        .send(payload);
      expect(res.status).toBe(200);
      expect(res.body.ignored).toBe(true);
    }
    expect(appended).toHaveLength(0);
    expect(enqueued).toHaveLength(0);
  });

  it('rejects an invalid payload', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post(`/v1/inbound/email/${TOKEN}`)
      .set('X-Inbound-Secret', SECRET)
      .send({ nonsense: true });
    expect(res.status).toBe(400);
  });
});
