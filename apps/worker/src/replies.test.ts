import { describe, expect, it, vi } from 'vitest';
import type { AgentDecision } from '@support-agent/agent';
import type { TicketRecord, TenantChannelConfig } from '@support-agent/db';
import {
  containsCompletionClaim,
  handleAgentRunResult,
  HOLDING_REPLY,
  type ReplyStore,
} from './replies.ts';

const TENANT = '11111111-1111-4111-8111-111111111111';
const TICKET = '33333333-3333-4333-8333-333333333333';
const RUN = '66666666-6666-4666-8666-666666666666';

function ticket(overrides: Partial<TicketRecord> = {}): TicketRecord {
  return {
    id: TICKET,
    tenantId: TENANT,
    status: 'open',
    channel: 'widget',
    identityVerified: false,
    emailMatched: false,
    customerEmail: 'anon-s@widget.invalid',
    subject: 'Help me',
    ...overrides,
  };
}

function config(overrides: Partial<TenantChannelConfig> = {}): TenantChannelConfig {
  return {
    autoSendAnswers: false,
    notifyEmail: null,
    fromName: null,
    replyToDomain: null,
    fromAddress: null,
    inboundEmailToken: null,
    dailyCostCapMicro: null,
    handoffAcknowledgement: false,
    emailIdentityAllowsActions: false,
    autoSendMinConfidence: 0.8,
    widgetThemeColor: null,
    widgetTitle: null,
    widgetWelcomeMessage: null,
    ...overrides,
  };
}

function decision(overrides: Partial<AgentDecision> = {}): AgentDecision {
  return {
    kind: 'answer',
    reply: 'Here is the answer from the docs.',
    confidence: 0.9,
    citations: [{ title: 'Doc', url: 'https://docs.example.com/x', heading: 'X' }],
    tag: 'none',
    reason: 'answered from docs',
    ...overrides,
  };
}

interface Harness {
  store: ReplyStore;
  outbounds: Array<Record<string, unknown>>;
  notes: string[];
  statuses: string[];
  sends: Array<{ tenantId: string; outboundId: string }>;
}

function buildStore(options: {
  ticket?: TicketRecord | null;
  config?: TenantChannelConfig | null;
  pendingAction?: boolean;
  lastInbound?: string | null;
} = {}): Harness {
  const outbounds: Array<Record<string, unknown>> = [];
  const notes: string[] = [];
  const statuses: string[] = [];
  const sends: Array<{ tenantId: string; outboundId: string }> = [];
  let counter = 0;
  const t = options.ticket === undefined ? ticket() : options.ticket;
  const store: ReplyStore = {
    findTicket: vi.fn(async () => t),
    channelConfig: vi.fn(async () => options.config === undefined ? config() : options.config),
    createOutbound: vi.fn(async input => {
      counter += 1;
      outbounds.push({ ...input, id: `out-${counter}` });
      return { id: `out-${counter}` };
    }),
    enqueueSend: vi.fn(async (tenantId, outboundId) => {
      sends.push({ tenantId, outboundId });
      return 'job';
    }),
    appendInternalNote: vi.fn(async (_t, _id, body) => {
      notes.push(body);
    }),
    setTicketStatus: vi.fn(async (_t, _id, status) => {
      statuses.push(status);
    }),
    lastInboundMessageId: vi.fn(async () => options.lastInbound ?? null),
    hasPendingAction: vi.fn(async () => options.pendingAction ?? false),
  };
  return { store, outbounds, notes, statuses, sends };
}

const input = { tenantId: TENANT, ticketId: TICKET, runId: RUN };

describe('containsCompletionClaim', () => {
  it('flags claims that an action already happened', () => {
    expect(containsCompletionClaim('Your refund has been processed.')).toBe(true);
    expect(containsCompletionClaim('I cancelled your plan.')).toBe(true);
    expect(containsCompletionClaim('The password reset is done.')).toBe(true);
  });

  it('does not flag neutral or future-tense text', () => {
    expect(containsCompletionClaim('I can help you request a refund.')).toBe(false);
    expect(containsCompletionClaim('A teammate will review the cancellation request.')).toBe(false);
    expect(containsCompletionClaim(HOLDING_REPLY)).toBe(false);
  });
});

describe('handleAgentRunResult — answer', () => {
  it('queues the answer for approval when auto_send_answers is off', async () => {
    const h = buildStore({ config: config({ autoSendAnswers: false }) });
    const result = await handleAgentRunResult(h.store, { ...input, decision: decision() });
    expect(result.autoSent).toBe(false);
    expect(h.outbounds).toHaveLength(1);
    expect(h.outbounds[0]).toMatchObject({ status: 'pending_approval', channel: 'widget' });
    expect(h.sends).toHaveLength(0);
    expect(h.statuses).toEqual(['waiting_approval']);
  });

  it('auto-sends the answer without approval when auto_send_answers is on', async () => {
    const h = buildStore({ config: config({ autoSendAnswers: true }) });
    const result = await handleAgentRunResult(h.store, { ...input, decision: decision() });
    expect(result.autoSent).toBe(true);
    expect(h.outbounds).toHaveLength(1);
    expect(h.outbounds[0]).toMatchObject({ status: 'approved', channel: 'widget' });
    expect(h.sends).toHaveLength(1);
    expect(h.statuses).toEqual(['answered']);
  });

  it('auto-sends regardless of confidence or citation count', async () => {
    const h = buildStore({ config: config({ autoSendAnswers: true }) });
    await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ confidence: 0.5 }),
    });
    expect(h.outbounds[0]).toMatchObject({ status: 'approved' });
    expect(h.statuses).toEqual(['answered']);

    const h2 = buildStore({ config: config({ autoSendAnswers: true }) });
    await handleAgentRunResult(h2.store, {
      ...input,
      decision: decision({ citations: [] }),
    });
    expect(h2.outbounds[0]).toMatchObject({ status: 'approved' });
  });

  it('threads email replies to the last inbound message id', async () => {
    const h = buildStore({
      ticket: ticket({ channel: 'email', customerEmail: 'c@example.com', subject: 'Billing' }),
      config: config({ autoSendAnswers: true }),
      lastInbound: '<inbound-1@example.com>',
    });
    await handleAgentRunResult(h.store, { ...input, decision: decision() });
    expect(h.outbounds[0]).toMatchObject({
      channel: 'email',
      toAddress: 'c@example.com',
      subject: 'Re: Billing',
      inReplyTo: '<inbound-1@example.com>',
      references: ['<inbound-1@example.com>'],
    });
  });
});

describe('handleAgentRunResult — propose_action', () => {
  it('sends the fixed holding reply without approval while the action waits', async () => {
    // The holding template is fixed and safe — it sends even when the
    // tenant has auto_send_answers off.
    const h = buildStore({ config: config({ autoSendAnswers: false }) });
    const result = await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ kind: 'propose_action' }),
    });
    expect(result.autoSent).toBe(true);
    expect(h.outbounds[0]).toMatchObject({
      status: 'approved',
      body: HOLDING_REPLY,
    });
    expect(h.sends).toHaveLength(1);
    expect(h.statuses).toEqual(['answered']);
  });

  it('suppresses the holding reply for unreachable channels', async () => {
    const h = buildStore({
      ticket: ticket({ channel: 'api' }),
      config: config(),
    });
    const result = await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ kind: 'propose_action' }),
    });
    expect(result.outboundId).toBeNull();
    expect(h.outbounds).toHaveLength(0);
    expect(h.notes).toHaveLength(1);
    expect(h.statuses).toEqual(['waiting_approval']);
  });
});

describe('handleAgentRunResult — handoff', () => {
  it('notes the handoff, marks handed_off, and notifies ops', async () => {
    const h = buildStore({
      config: config({ notifyEmail: 'ops@example.com' }),
    });
    const result = await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ kind: 'handoff', reason: 'policy_requires_human', reply: 'Escalating.' }),
    });
    expect(result.outboundId).toBeNull();
    expect(h.notes[0]).toContain('policy_requires_human');
    expect(h.statuses[0]).toBe('handed_off');
    // Notification email goes out approved + enqueued.
    const notice = h.outbounds.find(o => o.toAddress === 'ops@example.com');
    expect(notice).toMatchObject({ channel: 'email', status: 'approved' });
    expect(h.sends).toHaveLength(1);
  });

  it('sends a customer acknowledgement when configured', async () => {
    const h = buildStore({
      config: config({ handoffAcknowledgement: true }),
    });
    await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ kind: 'handoff', reason: 'r', reply: 'x' }),
    });
    const ack = h.outbounds.find(o => o.channel === 'widget');
    expect(ack).toMatchObject({ status: 'approved' });
    expect(String(ack?.body)).toContain('teammate');
  });
});

describe('handleAgentRunResult — completion-claim guard', () => {
  it('replaces a done-claim with the holding reply while an action is pending', async () => {
    const h = buildStore({
      config: config({ autoSendAnswers: true }),
      pendingAction: true,
    });
    const result = await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ reply: 'Your refund has been processed and sent.' }),
    });
    expect(result.autoSent).toBe(true);
    expect(h.outbounds[0]).toMatchObject({
      status: 'approved',
      body: HOLDING_REPLY,
    });
    expect(h.statuses).toEqual(['answered']);
  });

  it('lets the same text through when no action is pending', async () => {
    const h = buildStore({
      config: config({ autoSendAnswers: true }),
      pendingAction: false,
    });
    await handleAgentRunResult(h.store, {
      ...input,
      decision: decision({ reply: 'Your refund has been processed and sent.' }),
    });
    expect(h.outbounds[0]).toMatchObject({
      status: 'approved',
      body: 'Your refund has been processed and sent.',
    });
  });

  it('notes the decision instead of replying for unreachable channels', async () => {
    const h = buildStore({
      ticket: ticket({ channel: 'api' }),
      config: config({ autoSendAnswers: true }),
    });
    const result = await handleAgentRunResult(h.store, { ...input, decision: decision() });
    expect(result.outboundId).toBeNull();
    expect(h.outbounds).toHaveLength(0);
    expect(h.notes[0]).toContain('confidence');
    expect(h.statuses).toEqual(['answered']);
  });
});
