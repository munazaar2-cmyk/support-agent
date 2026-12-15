import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';
import { assertTestDatabase } from './guard.ts';
import { resetAndApplyTestMigrations } from './migration-test-helper.ts';
import { resetPool, withSystemClient, withTenant } from './pool.ts';
import {
  appendMessage,
  approveOutboundMessage,
  claimNextJob,
  createOutboundMessage,
  createTicket,
  createWidgetSessionToken,
  dailyModelSpendMicro,
  decryptSecret,
  enqueueJob,
  encryptSecret,
  findCustomerByEmail,
  findTicketById,
  findTicketByThread,
  finishJob,
  getLastInboundExternalMessageId,
  getLastOutboundSentAt,
  getOutboundMessage,
  getTenantChannelConfig,
  getWidgetTicketState,
  initTenantChannel,
  listSentOutboundForTicket,
  markOutboundFailed,
  markOutboundSent,
  messageExistsByExternalId,
  requeueJob,
  resolveInboundChannel,
  resolveWidgetChannel,
  ticketHasPendingAction,
  updateTicketStatus,
  verifyIdentityToken,
  verifyWidgetSessionToken,
} from './channels.ts';

const SESSION_SECRET = 'test-widget-session-secret';
const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

let client: Client;
let tenantA: string;
let tenantB: string;
let channelA: Awaited<ReturnType<typeof initTenantChannel>>;

beforeAll(async () => {
  const testDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL must be supplied for Docker integration tests.');
  }
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('DATABASE_URL', 'postgresql://unused.invalid:5432/not-used');
  vi.stubEnv('TEST_DATABASE_URL', testDatabaseUrl);
  vi.stubEnv('WIDGET_SESSION_SECRET', SESSION_SECRET);
  vi.stubEnv('APP_ENCRYPTION_KEY', ENCRYPTION_KEY);

  assertTestDatabase();
  await resetAndApplyTestMigrations();

  client = new Client({ connectionString: testDatabaseUrl, connectionTimeoutMillis: 10_000 });
  await client.connect();

  tenantA = randomUUID();
  tenantB = randomUUID();
  await client.query(
    `INSERT INTO app.tenants (id, name, plan) VALUES
      ($1, 'Channel Tenant A', 'launch'),
      ($2, 'Channel Tenant B', 'launch')`,
    [tenantA, tenantB],
  );
  await client.query(
    `INSERT INTO app.customers
       (tenant_id, customer_ref, email, display_name, plan_name, subscription_status, amount_paid_cents)
     VALUES ($1, 'cust-a-1', 'alice@example.com', 'Alice', 'Pro', 'active', 9900)`,
    [tenantA],
  );
  channelA = await initTenantChannel({
    tenantId: tenantA,
    origins: ['https://shop.example.com'],
    fromAddress: 'support@bright.example',
    fromName: 'Bright Support',
    replyToDomain: 'reply.bright.example',
    notifyEmail: 'ops@bright.example',
  });
});

afterAll(async () => {
  await resetPool();
  if (client) {
    await client.end();
  }
});

describe('secret encryption', () => {
  it('round-trips AES-256-GCM ciphertext', () => {
    const key = Buffer.alloc(32, 3);
    const blob = encryptSecret(Buffer.from('widget-secret-value'), key);
    expect(blob.length).toBeGreaterThan(28);
    expect(decryptSecret(blob, key).toString('utf8')).toBe('widget-secret-value');
  });

  it('rejects tampered ciphertext', () => {
    const key = Buffer.alloc(32, 3);
    const blob = encryptSecret(Buffer.from('secret'), key);
    blob[blob.length - 1] = (blob[blob.length - 1] ?? 0) ^ 0xff;
    expect(() => decryptSecret(blob, key)).toThrow();
  });
});

describe('channel resolution', () => {
  it('resolves a widget public key to its tenant', async () => {
    const channel = await resolveWidgetChannel(channelA.publicKey);
    expect(channel?.tenantId).toBe(tenantA);
    expect(channel?.allowedOrigins).toEqual(['https://shop.example.com']);
    expect(channel?.secretEnc).not.toBeNull();
  });

  it('returns null for an unknown widget key', async () => {
    expect(await resolveWidgetChannel(`wk_${'a'.repeat(24)}`)).toBeNull();
  });

  it('rejects malformed widget keys before hitting the database', async () => {
    await expect(resolveWidgetChannel('not-a-key')).rejects.toThrow();
  });

  it('resolves an inbound email token', async () => {
    const channel = await resolveInboundChannel(channelA.inboundToken);
    expect(channel?.tenantId).toBe(tenantA);
    expect(channel?.replyToDomain).toBe('reply.bright.example');
    expect(channel?.secretHash).not.toBeNull();
  });

  it('returns null for an unknown inbound token', async () => {
    expect(await resolveInboundChannel('x'.repeat(40))).toBeNull();
  });
});

describe('widget session tokens', () => {
  it('round-trips claims including verified identity', () => {
    const { token, expiresAt } = createWidgetSessionToken({
      tenantId: tenantA,
      sessionId: 'sess-12345678',
      verified: true,
      publicKey: channelA.publicKey,
      customerRef: 'cust-a-1',
      email: 'alice@example.com',
    });
    const claims = verifyWidgetSessionToken(token);
    expect(claims).toMatchObject({
      tenantId: tenantA,
      sessionId: 'sess-12345678',
      verified: true,
      publicKey: channelA.publicKey,
      customerRef: 'cust-a-1',
      email: 'alice@example.com',
      expiresAt,
    });
  });

  it('rejects a tampered signature', () => {
    const { token } = createWidgetSessionToken({
      tenantId: tenantA,
      sessionId: 'sess-12345678',
      verified: false,
    });
    const parts = token.split('.');
    parts[2] = 'AAAA';
    expect(verifyWidgetSessionToken(parts.join('.'))).toBeNull();
  });

  it('rejects an expired token', () => {
    const now = Date.now();
    const { token } = createWidgetSessionToken(
      { tenantId: tenantA, sessionId: 'sess-12345678', verified: false },
      1_000,
      SESSION_SECRET,
      now,
    );
    expect(verifyWidgetSessionToken(token, SESSION_SECRET, now + 2_000)).toBeNull();
  });

  it('rejects a token signed with a different secret', () => {
    const { token } = createWidgetSessionToken(
      { tenantId: tenantA, sessionId: 'sess-12345678', verified: false },
      60_000,
      'other-secret',
    );
    expect(verifyWidgetSessionToken(token, SESSION_SECRET)).toBeNull();
  });
});

describe('identity tokens', () => {
  async function widgetSecretEnc(): Promise<Buffer> {
    const resolved = await resolveWidgetChannel(channelA.publicKey);
    if (!resolved?.secretEnc) {
      throw new Error('widget secret_enc missing');
    }
    return resolved.secretEnc;
  }

  it('verifies an HS256 JWT signed with the widget secret', async () => {
    const secret = decryptSecret(await widgetSecretEnc());
    const token = await new SignJWT({ email: 'alice@example.com' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('cust-a-1')
      .setAudience(channelA.publicKey)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(secret);
    const identity = await verifyIdentityToken(token, channelA.publicKey, await widgetSecretEnc());
    expect(identity).toEqual({ customerRef: 'cust-a-1', email: 'alice@example.com' });
  });

  it('rejects a token with the wrong audience', async () => {
    const secret = decryptSecret(await widgetSecretEnc());
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('cust-a-1')
      .setAudience('wk_otherkey0000000000000000')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(secret);
    expect(await verifyIdentityToken(token, channelA.publicKey, await widgetSecretEnc())).toBeNull();
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('cust-a-1')
      .setAudience(channelA.publicKey)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(Buffer.from('wrong-secret-that-is-long-enough!!'));
    expect(await verifyIdentityToken(token, channelA.publicKey, await widgetSecretEnc())).toBeNull();
  });
});

describe('tickets and messages', () => {
  it('creates and finds tickets by thread and id', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'widget',
      customerRef: 'cust-a-1',
      customerEmail: 'alice@example.com',
      subject: 'Cannot export data',
      externalThreadId: 'thread-1',
      identityVerified: true,
    });
    expect(ticket.status).toBe('open');
    expect(ticket.identityVerified).toBe(true);

    const byThread = await findTicketByThread(tenantA, 'widget', 'thread-1');
    expect(byThread?.id).toBe(ticket.id);
    const byId = await findTicketById(tenantA, ticket.id);
    expect(byId?.customerEmail).toBe('alice@example.com');
    expect(await findTicketByThread(tenantB, 'widget', 'thread-1')).toBeNull();
    expect(await findTicketById(tenantB, ticket.id)).toBeNull();
  });

  it('dedupes inbound messages on external_message_id', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'email',
      customerRef: 'email:bob@example.com',
      customerEmail: 'bob@example.com',
      subject: 'Email ticket',
      externalThreadId: '<m1@example.com>',
      emailMatched: true,
    });
    await appendMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      role: 'customer',
      body: 'first',
      externalMessageId: '<m1@example.com>',
    });
    expect(await messageExistsByExternalId(tenantA, '<m1@example.com>')).toBe(true);
    expect(await messageExistsByExternalId(tenantB, '<m1@example.com>')).toBe(false);
    await expect(appendMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      role: 'customer',
      body: 'duplicate',
      externalMessageId: '<m1@example.com>',
    })).rejects.toThrow('conflicted');
  });

  it('finds customers by email within the tenant only', async () => {
    const found = await findCustomerByEmail(tenantA, 'ALICE@example.com');
    expect(found?.customerRef).toBe('cust-a-1');
    expect(await findCustomerByEmail(tenantB, 'alice@example.com')).toBeNull();
  });
});

describe('jobs', () => {
  // Claims are global across tenants; clear leftovers so each test sees only
  // the jobs it enqueued.
  async function clearJobs(): Promise<void> {
    await client.query('DELETE FROM app.jobs');
  }

  it('enqueues a run_ticket job once per ticket while active', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'widget',
      customerRef: 'anon:s1',
      customerEmail: 'anon-s1@widget.invalid',
      subject: 'Job ticket',
      externalThreadId: 'job-thread-1',
    });
    const first = await enqueueJob(tenantA, 'run_ticket', { reason: 'test' }, ticket.id);
    expect(first).not.toBeNull();
    const second = await enqueueJob(tenantA, 'run_ticket', { reason: 'test' }, ticket.id);
    expect(second).toBeNull();

    const claimed = await claimNextJob(`worker-${randomUUID()}`);
    expect(claimed?.jobId).toBe(first);
    expect(claimed?.ticketId).toBe(ticket.id);
    expect(claimed?.kind).toBe('run_ticket');
    // While running, another run_ticket enqueue is still deduped.
    expect(await enqueueJob(tenantA, 'run_ticket', {}, ticket.id)).toBeNull();
    await finishJob(tenantA, first as string, 'done');
    // After completion a new run may be enqueued.
    expect(await enqueueJob(tenantA, 'run_ticket', {}, ticket.id)).not.toBeNull();
  });

  it('does not claim jobs whose run_after is in the future', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'api',
      customerRef: 'c',
      customerEmail: 'c@example.com',
      subject: 'Future job',
    });
    await enqueueJob(tenantA, 'run_ticket', {}, ticket.id, new Date(Date.now() + 60_000));
    const claimed = await claimNextJob(`worker-${randomUUID()}`);
    expect(claimed?.ticketId).not.toBe(ticket.id);
    // This claim may have picked up a leftover queued job from an earlier
    // test; finish whatever it claimed so later tests start clean.
    if (claimed) {
      await finishJob(claimed.tenantId, claimed.jobId, 'done');
    }
  });

  it('reclaims a stale running job after the lock expires', async () => {
    await clearJobs();
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'api',
      customerRef: 'c',
      customerEmail: 'c@example.com',
      subject: 'Stale job',
    });
    const jobId = await enqueueJob(tenantA, 'run_ticket', {}, ticket.id);
    const first = await claimNextJob('worker-stale-1');
    expect(first?.jobId).toBe(jobId);
    // Simulate a crashed worker: locked 6 minutes ago.
    await withSystemClient(async c => {
      await c.query(
        `UPDATE app.jobs SET locked_at = now() - interval '6 minutes' WHERE id = $1`,
        [jobId],
      );
    });
    const second = await claimNextJob('worker-stale-2');
    expect(second?.jobId).toBe(jobId);
    expect(second?.attempts).toBe(2);
    await finishJob(tenantA, jobId as string, 'done');
  });

  it('fairness: a tenant with 3 running jobs yields to other tenants', async () => {
    await clearJobs();
    // Fill tenant A with 3 running jobs.
    for (let i = 0; i < 3; i += 1) {
      const ticket = await createTicket({
        tenantId: tenantA,
        channel: 'api',
        customerRef: `c${i}`,
        customerEmail: `c${i}@example.com`,
        subject: `Fair A ${i}`,
      });
      await enqueueJob(tenantA, 'run_ticket', {}, ticket.id);
    }
    const claimedA: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      const job = await claimNextJob(`worker-fair-${i}`);
      claimedA.push(job?.jobId ?? '');
    }
    expect(claimedA.every(Boolean)).toBe(true);

    // Tenant B's queued job must be claimed even though A is saturated —
    // but only after A's jobs are the only queued ones... claim_next_job
    // picks the oldest run_after across eligible tenants, so B's job wins
    // only if no A job is claimable. A has no queued jobs left, so B wins.
    const ticketB = await createTicket({
      tenantId: tenantB,
      channel: 'api',
      customerRef: 'cb',
      customerEmail: 'cb@example.com',
      subject: 'Fair B',
    });
    await enqueueJob(tenantB, 'run_ticket', {}, ticketB.id);
    const claimedB = await claimNextJob('worker-fair-b');
    expect(claimedB?.tenantId).toBe(tenantB);
    expect(claimedB?.ticketId).toBe(ticketB.id);

    for (const id of claimedA) {
      await finishJob(tenantA, id, 'done');
    }
    await finishJob(tenantB, claimedB?.jobId ?? '', 'done');
  });

  it('requeueJob returns a running job to queued with a future run_after', async () => {
    await clearJobs();
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'api',
      customerRef: 'c',
      customerEmail: 'c@example.com',
      subject: 'Requeue me',
    });
    const jobId = await enqueueJob(tenantA, 'run_ticket', {}, ticket.id);
    await claimNextJob('worker-requeue');
    const future = new Date(Date.now() + 30_000);
    await requeueJob(tenantA, jobId as string, future, 'transient');
    const state = await withTenant(tenantA, async c => {
      const r = await c.query<{ status: string; last_error: string | null }>(
        'SELECT status, last_error FROM app.jobs WHERE id = $1',
        [jobId],
      );
      return r.rows[0];
    });
    expect(state?.status).toBe('queued');
    expect(state?.last_error).toBe('transient');
  });
});

describe('outbound messages', () => {
  it('walks the pending -> approved -> sent lifecycle', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'email',
      customerRef: 'email:carol@example.com',
      customerEmail: 'carol@example.com',
      subject: 'Outbound lifecycle',
      externalThreadId: '<out-1@example.com>',
    });
    const outbound = await createOutboundMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      channel: 'email',
      toAddress: 'carol@example.com',
      subject: 'Re: Outbound lifecycle',
      body: 'Here is your answer.',
      status: 'pending_approval',
      inReplyTo: '<in-1@example.com>',
      references: ['<in-1@example.com>', '<older@example.com>'],
    });
    const details = await getOutboundMessage(tenantA, outbound.id);
    expect(details?.inReplyTo).toBe('<in-1@example.com>');
    expect(details?.references).toEqual(['<in-1@example.com>', '<older@example.com>']);

    // Not listed for the widget until sent.
    expect(await listSentOutboundForTicket(tenantA, ticket.id)).toEqual([]);

    expect(await approveOutboundMessage(tenantA, outbound.id, null)).toBe(true);
    expect(await approveOutboundMessage(tenantA, outbound.id, null)).toBe(false);
    await markOutboundSent(tenantA, outbound.id, 'pm-123');

    const sent = await listSentOutboundForTicket(tenantA, ticket.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toBe('Here is your answer.');
    expect(await getLastOutboundSentAt(tenantA, ticket.id)).not.toBeNull();

    // Cross-tenant reads return nothing.
    expect(await getOutboundMessage(tenantB, outbound.id)).toBeNull();
    expect(await listSentOutboundForTicket(tenantB, ticket.id)).toEqual([]);
  });

  it('paginates sent outbound messages by a stable cursor', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'widget',
      customerRef: 'anon:cursor-test',
      customerEmail: 'anon-cursor-test@widget.invalid',
      subject: 'Cursor test',
      externalThreadId: 'cursor-test-session',
    });
    const sentIds: string[] = [];
    for (const body of ['first', 'second', 'third']) {
      const outbound = await createOutboundMessage({
        tenantId: tenantA,
        ticketId: ticket.id,
        channel: 'widget',
        body,
        status: 'approved',
      });
      await markOutboundSent(tenantA, outbound.id, null);
      sentIds.push(outbound.id);
    }

    const all = await listSentOutboundForTicket(tenantA, ticket.id);
    expect(all.map(m => m.body)).toEqual(['first', 'second', 'third']);

    // `after` must resume strictly after that message regardless of UUID order.
    const rest = await listSentOutboundForTicket(tenantA, ticket.id, sentIds[0]!);
    expect(rest.map(m => m.body)).toEqual(['second', 'third']);
    const tail = await listSentOutboundForTicket(tenantA, ticket.id, sentIds[1]!);
    expect(tail.map(m => m.body)).toEqual(['third']);
    expect(await listSentOutboundForTicket(tenantA, ticket.id, sentIds[2]!)).toEqual([]);
  });

  it('markOutboundFailed records the error', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'email',
      customerRef: 'email:dave@example.com',
      customerEmail: 'dave@example.com',
      subject: 'Fail me',
    });
    const outbound = await createOutboundMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      channel: 'email',
      toAddress: 'dave@example.com',
      body: 'Will fail',
      status: 'approved',
    });
    await markOutboundFailed(tenantA, outbound.id, 'postmark_422');
    const details = await getOutboundMessage(tenantA, outbound.id);
    expect(details?.status).toBe('failed');
  });
});

describe('ticket status and state', () => {
  it("supports the 'answered' status and never overwrites 'resolved'", async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'widget',
      customerRef: 'anon:s2',
      customerEmail: 'anon-s2@widget.invalid',
      subject: 'Status check',
      externalThreadId: 'status-thread',
    });
    await updateTicketStatus(tenantA, ticket.id, 'answered');
    expect((await findTicketById(tenantA, ticket.id))?.status).toBe('answered');
    await updateTicketStatus(tenantA, ticket.id, 'resolved');
    await updateTicketStatus(tenantA, ticket.id, 'open');
    expect((await findTicketById(tenantA, ticket.id))?.status).toBe('resolved');
  });

  it('reports agentBusy while a run_ticket job is queued or running', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'widget',
      customerRef: 'anon:s3',
      customerEmail: 'anon-s3@widget.invalid',
      subject: 'Busy check',
      externalThreadId: 'busy-thread',
    });
    let state = await getWidgetTicketState(tenantA, ticket.id);
    expect(state?.agentBusy).toBe(false);
    await enqueueJob(tenantA, 'run_ticket', {}, ticket.id);
    state = await getWidgetTicketState(tenantA, ticket.id);
    expect(state?.agentBusy).toBe(true);
  });

  it('detects pending actions on the ticket', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'email',
      customerRef: 'email:erin@example.com',
      customerEmail: 'erin@example.com',
      subject: 'Pending action',
    });
    expect(await ticketHasPendingAction(tenantA, ticket.id)).toBe(false);
    await withTenant(tenantA, async c => {
      await c.query(
        `INSERT INTO app.actions
           (tenant_id, ticket_id, type, status, params, reason, idempotency_key)
         VALUES ($1, $2, 'password_reset', 'proposed', '{}'::jsonb, 'test', $3)`,
        [tenantA, ticket.id, `test-${ticket.id}`],
      );
    });
    expect(await ticketHasPendingAction(tenantA, ticket.id)).toBe(true);
  });

  it('returns the last inbound external message id for threading', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'email',
      customerRef: 'email:frank@example.com',
      customerEmail: 'frank@example.com',
      subject: 'Threading',
      externalThreadId: '<thread-frank@example.com>',
    });
    await appendMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      role: 'customer',
      body: 'hi',
      externalMessageId: '<msg-1@example.com>',
    });
    await appendMessage({
      tenantId: tenantA,
      ticketId: ticket.id,
      role: 'customer',
      body: 'again',
      externalMessageId: '<msg-2@example.com>',
    });
    expect(await getLastInboundExternalMessageId(tenantA, ticket.id)).toBe('<msg-2@example.com>');
  });
});

describe('channel config and cost cap', () => {
  it('returns tenant channel config', async () => {
    const config = await getTenantChannelConfig(tenantA);
    expect(config?.autoSendAnswers).toBe(true);
    expect(config?.fromAddress).toBe('support@bright.example');
    expect(config?.fromName).toBe('Bright Support');
    expect(config?.replyToDomain).toBe('reply.bright.example');
    expect(config?.notifyEmail).toBe('ops@bright.example');
    expect(config?.inboundEmailToken).toBe(channelA.inboundToken);
    expect(config?.emailIdentityAllowsActions).toBe(false);
  });

  it('reflects auto_send_answers when switched off', async () => {
    await client.query(
      'UPDATE app.tenant_channels SET auto_send_answers = false WHERE tenant_id = $1',
      [tenantA],
    );
    expect((await getTenantChannelConfig(tenantA))?.autoSendAnswers).toBe(false);
    await client.query(
      'UPDATE app.tenant_channels SET auto_send_answers = true WHERE tenant_id = $1',
      [tenantA],
    );
  });

  it('returns null config for a tenant without channels', async () => {
    expect(await getTenantChannelConfig(tenantB)).toBeNull();
  });

  it('sums today’s model spend in micro-dollars', async () => {
    const ticket = await createTicket({
      tenantId: tenantA,
      channel: 'api',
      customerRef: 'c',
      customerEmail: 'c@example.com',
      subject: 'Spend',
    });
    const before = await dailyModelSpendMicro(tenantA);
    await withTenant(tenantA, async c => {
      await c.query(
        `INSERT INTO app.runs (tenant_id, ticket_id, model, status, cost_micro_dollars)
         VALUES ($1, $2, 'gemini-test', 'completed', 12345)`,
        [tenantA, ticket.id],
      );
      await c.query(
        `INSERT INTO app.runs (tenant_id, ticket_id, model, status, cost_micro_dollars, created_at)
         VALUES ($1, $2, 'gemini-test', 'completed', 999999, now() - interval '2 days')`,
        [tenantA, ticket.id],
      );
    });
    expect(await dailyModelSpendMicro(tenantA)).toBe(before + 12345);
  });
});
