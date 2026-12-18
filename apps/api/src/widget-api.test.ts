import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type {
  ResolvedWidgetChannel,
  TicketRecord,
  VerifiedIdentity,
  WidgetSessionClaims,
} from '@support-agent/db';
import { createWidgetRouter, type WidgetDeps } from './widget-api.ts';

const TENANT = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const PUBLIC_KEY = `wk_${'a'.repeat(24)}`;
const ORIGIN = 'https://shop.example.com';

function channel(overrides: Partial<ResolvedWidgetChannel> = {}): ResolvedWidgetChannel {
  return {
    tenantId: TENANT,
    allowedOrigins: [ORIGIN],
    secretEnc: Buffer.alloc(32, 1),
    settings: {},
    ...overrides,
  };
}

function ticket(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: TENANT,
    status: 'open',
    channel: 'widget',
    identityVerified: false,
    emailMatched: false,
    customerEmail: 'anon-s@widget.invalid',
    subject: 'Hello',
    ...overrides,
  };
}

interface Harness {
  app: express.Express;
  deps: WidgetDeps;
  sessions: WidgetSessionClaims[];
  tickets: Map<string, TicketRecord>;
  messages: Array<Record<string, unknown>>;
  enqueued: Array<{ tenantId: string; ticketId: string }>;
  sent: Array<{ id: string; body: string; createdAt: string }>;
  verifyIdentity: ReturnType<typeof vi.fn>;
}

function buildApp(options: {
  resolvedChannel?: ResolvedWidgetChannel | null;
  claims?: WidgetSessionClaims | null;
  identity?: VerifiedIdentity | null;
  launch?: 'draft' | 'live';
} = {}): Harness {
  const sessions: WidgetSessionClaims[] = [];
  const tickets = new Map<string, TicketRecord>();
  const messages: Array<Record<string, unknown>> = [];
  const enqueued: Array<{ tenantId: string; ticketId: string }> = [];
  const sent: Array<{ id: string; body: string; createdAt: string }> = [];
  const verifyIdentity = vi.fn(async () => options.identity ?? null);
  let ticketCounter = 0;

  const resolved = options.resolvedChannel === undefined ? channel() : options.resolvedChannel;
  const deps: WidgetDeps = {
    resolveChannel: vi.fn(async () => resolved),
    createSessionToken: claims => {
      sessions.push({ ...claims, expiresAt: 1 });
      return { token: `sess-${sessions.length}`, expiresAt: Date.now() + 3_600_000 };
    },
    verifySessionToken: token => {
      if (options.claims === null) {
        return null;
      }
      if (options.claims) {
        return token === 'good-token' ? options.claims : null;
      }
      // Default: accept any 'sess-*' token issued above.
      const index = Number(token.replace('sess-', '')) - 1;
      const session = sessions[index];
      return session ? { ...session, expiresAt: Date.now() + 3_600_000 } : null;
    },
    verifyIdentity,
    findTicket: vi.fn(async (tenantId, sessionId) => {
      for (const t of tickets.values()) {
        if (t.tenantId === tenantId && t.subject === `thread:${sessionId}`) {
          return t;
        }
      }
      return null;
    }),
    createTicket: vi.fn(async input => {
      ticketCounter += 1;
      const t = ticket({
        id: `44444444-4444-4444-8444-${String(ticketCounter).padStart(12, '0')}`,
        tenantId: input.tenantId,
        channel: 'widget',
        identityVerified: input.identityVerified,
        customerEmail: input.customerEmail,
        subject: `thread:${input.externalThreadId ?? input.subject}`,
      });
      tickets.set(t.id, t);
      return t;
    }),
    appendMessage: vi.fn(async input => {
      messages.push(input as unknown as Record<string, unknown>);
      return `msg-${messages.length}`;
    }),
    enqueueRun: vi.fn(async (tenantId, ticketId) => {
      enqueued.push({ tenantId, ticketId });
      return 'job-1';
    }),
    launchStatus: vi.fn(async () => options.launch ?? ('live' as const)),
    createOutbound: vi.fn(async input => ({ id: `out-${input.ticketId}` })),
    enqueueSend: vi.fn(async () => 'send-job-1'),
    listSent: vi.fn(async () => sent),
    ticketState: vi.fn(async () => ({ status: 'open', agentBusy: false })),
  };
  const app = express();
  app.use(express.json());
  app.use('/v1/widget', createWidgetRouter(deps));
  return { app, deps, sessions, tickets, messages, enqueued, sent, verifyIdentity };
}

function sessionBody(overrides: Record<string, unknown> = {}) {
  return { publicKey: PUBLIC_KEY, sessionId: 'sess-abcdefgh', ...overrides };
}

describe('POST /v1/widget/sessions', () => {
  it('issues a session token for a known key and allowed origin', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    expect(res.status).toBe(200);
    expect(res.body.sessionToken).toBe('sess-1');
    expect(res.body.verified).toBe(false);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('rejects a malformed public key', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody({ publicKey: 'bad' }));
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown key', async () => {
    const { app } = buildApp({ resolvedChannel: null });
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    expect(res.status).toBe(404);
  });

  it('rejects a disallowed origin with 403 and no CORS grant', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', 'https://evil.example.com')
      .send(sessionBody());
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rate limits session creation per IP', async () => {
    const { app } = buildApp();
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/v1/widget/sessions')
        .set('Origin', ORIGIN)
        .send(sessionBody({ sessionId: `sess-limit-${i}` }));
      expect(res.status).toBe(200);
    }
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody({ sessionId: 'sess-limit-x' }));
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('verifies an identity token and marks the session verified', async () => {
    const { app, sessions } = buildApp({ identity: { customerRef: 'cust-1', email: 'a@b.com' } });
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody({ identityToken: 'jwt-token' }));
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(true);
    expect(sessions[0]).toMatchObject({
      verified: true,
      customerRef: 'cust-1',
      email: 'a@b.com',
      publicKey: PUBLIC_KEY,
    });
  });

  it('treats an invalid identity token as anonymous', async () => {
    const { app } = buildApp({ identity: null });
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody({ identityToken: 'bad-jwt' }));
    expect(res.status).toBe(200);
    expect(res.body.verified).toBe(false);
  });
});

describe('CORS preflight', () => {
  it('answers OPTIONS with the allowed origin when ?key= is valid', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .options('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .query({ key: PUBLIC_KEY });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('rejects preflight from a disallowed origin', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .options('/v1/widget/messages')
      .set('Origin', 'https://evil.example.com')
      .query({ key: PUBLIC_KEY });
    expect(res.status).toBe(403);
  });
});

describe('POST /v1/widget/messages', () => {
  async function makeSession(app: express.Express): Promise<string> {
    const res = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    return res.body.sessionToken as string;
  }

  it('requires a session token', async () => {
    const { app } = buildApp();
    const res = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .send({ text: 'hello' });
    expect(res.status).toBe(401);
  });

  it('rejects a token whose tenant does not match the key', async () => {
    const { app } = buildApp({
      claims: {
        tenantId: OTHER_TENANT,
        sessionId: 'sess-abcdefgh',
        verified: false,
        expiresAt: Date.now() + 60_000,
        publicKey: PUBLIC_KEY,
      },
    });
    const res = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', 'Bearer good-token')
      .send({ text: 'hello' });
    expect(res.status).toBe(401);
  });

  it('creates a ticket, appends the message and enqueues a run', async () => {
    const { app, messages, enqueued } = buildApp();
    const token = await makeSession(app);
    const res = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'My export button is broken' });
    expect(res.status).toBe(200);
    expect(res.body.ticketId).toBeDefined();
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: 'customer',
      direction: 'inbound',
      body: 'My export button is broken',
    });
    expect(enqueued).toEqual([{ tenantId: TENANT, ticketId: res.body.ticketId }]);
  });

  it('does not run the agent in draft — tickets for a human and sends a notice', async () => {
    const { app, messages, enqueued, deps } = buildApp({ launch: 'draft' });
    const token = await makeSession(app);
    const res = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'hello?' });
    expect(res.status).toBe(200);
    expect(enqueued).toHaveLength(0);
    expect(deps.createOutbound).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'widget',
        status: 'approved',
        body: expect.stringContaining("isn't available yet"),
      }),
    );
    expect(deps.enqueueSend).toHaveBeenCalled();
    expect(messages).toHaveLength(1);
  });

  it('reuses the existing ticket for the same session', async () => {
    const { app, messages } = buildApp();
    const token = await makeSession(app);
    const first = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'first message' });
    const second = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'second message' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.ticketId).toBe(first.body.ticketId);
    expect(messages).toHaveLength(2);
  });

  it('strips control characters and rejects empty/oversized text', async () => {
    const { app } = buildApp();
    const token = await makeSession(app);
    const ok = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'hello\x00world\n' });
    expect(ok.status).toBe(200);
    const empty = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: '   ' });
    expect(empty.status).toBe(400);
    const huge = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'x'.repeat(4001) });
    expect(huge.status).toBe(400);
  });

  it('rate limits messages per session', async () => {
    const { app } = buildApp();
    const token = await makeSession(app);
    for (let i = 0; i < 20; i += 1) {
      const res = await request(app)
        .post('/v1/widget/messages')
        .set('Origin', ORIGIN)
        .set('Authorization', `Bearer ${token}`)
        .send({ text: `msg ${i}` });
      expect(res.status).toBe(200);
    }
    const res = await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'one too many' });
    expect(res.status).toBe(429);
  }, 30_000);
});

describe('GET /v1/widget/messages', () => {
  it('returns sent messages after the cursor plus ticket state', async () => {
    const { app, sent } = buildApp();
    sent.push({ id: '55555555-5555-4555-8555-555555555555', body: 'agent reply', createdAt: new Date().toISOString() });
    const sessionRes = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    const token = sessionRes.body.sessionToken as string;
    // Create a ticket first via POST so findTicket resolves.
    await request(app)
      .post('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'hi' });
    const res = await request(app)
      .get('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.messages).toHaveLength(1);
    expect(res.body.state).toBe('idle');
  });

  it('returns an empty poll before any ticket exists', async () => {
    const { app } = buildApp();
    const sessionRes = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    const token = sessionRes.body.sessionToken as string;
    const res = await request(app)
      .get('/v1/widget/messages')
      .set('Origin', ORIGIN)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [], state: 'idle' });
  });

  it('allows same-origin polls that carry no Origin header', async () => {
    // Browsers omit Origin on same-origin GET requests (e.g. the widget
    // served from the API origin itself); cross-origin calls always send it.
    const { app } = buildApp();
    const sessionRes = await request(app)
      .post('/v1/widget/sessions')
      .set('Origin', ORIGIN)
      .send(sessionBody());
    const token = sessionRes.body.sessionToken as string;
    const res = await request(app)
      .get('/v1/widget/messages')
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [], state: 'idle' });
  });
});
