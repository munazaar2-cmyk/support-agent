import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DbModule from '@support-agent/db';
import type { ClaimedJob } from '@support-agent/db';
import type { AgentRunResult } from '@support-agent/agent';

const dbMocks = vi.hoisted(() => ({
  getOutboundMessage: vi.fn(),
  markOutboundSent: vi.fn(),
  markOutboundFailed: vi.fn(),
  getLastOutboundSentAt: vi.fn(),
  getTenantChannelConfig: vi.fn(),
  requeueJob: vi.fn(),
  appendMessage: vi.fn(),
  createOutboundMessage: vi.fn(),
  enqueueJob: vi.fn(),
  findTicketById: vi.fn(),
  getLastInboundExternalMessageId: vi.fn(),
  ticketHasPendingAction: vi.fn(),
  updateTicketStatus: vi.fn(),
  dailyModelSpendMicro: vi.fn(),
  getTenantLaunchStatus: vi.fn(),
}));

vi.mock('@support-agent/db', async importOriginal => {
  const actual = await importOriginal<typeof DbModule>();
  return { ...actual, ...dbMocks };
});

import { executeRunTicketJob, executeSendMessageJob } from './jobs.ts';
import { EmailNotConfiguredError, PostmarkHttpError, type MessageSender } from './senders.ts';
import type { ReplyStore } from './replies.ts';
import type { TicketRecord } from '@support-agent/db';

const TENANT = '11111111-1111-4111-8111-111111111111';
const TICKET = '33333333-3333-4333-8333-333333333333';

function job(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    jobId: 'job-1',
    tenantId: TENANT,
    ticketId: TICKET,
    kind: 'run_ticket',
    payload: {},
    attempts: 1,
    maxAttempts: 3,
    ...overrides,
  };
}

function runResult(decision: AgentRunResult['decision']): AgentRunResult {
  return {
    runId: 'run-1',
    status: 'completed',
    decision,
    tokensIn: 0,
    tokensOut: 0,
    costMicroDollars: 0,
    costCents: 0,
    latencyMs: 0,
    geminiApiAttempts: 1,
    modelUnavailable: null,
    outputDiagnostics: { validationAttempts: [] },
  } as AgentRunResult;
}

function answerDecision() {
  return {
    kind: 'answer' as const,
    reply: 'Docs say X.',
    confidence: 0.9,
    citations: [{ title: 'D', url: 'https://d', heading: 'H' }],
    tag: 'none' as const,
    reason: 'r',
  };
}

function replyStore(ticket: TicketRecord | null): ReplyStore {
  return {
    findTicket: vi.fn(async () => ticket),
    channelConfig: vi.fn(async () => null),
    createOutbound: vi.fn(async () => ({ id: 'out-1' })),
    enqueueSend: vi.fn(async () => 'job'),
    appendInternalNote: vi.fn(async () => undefined),
    setTicketStatus: vi.fn(async () => undefined),
    lastInboundMessageId: vi.fn(async () => null),
    hasPendingAction: vi.fn(async () => false),
  };
}

function widgetTicket(): TicketRecord {
  return {
    id: TICKET,
    tenantId: TENANT,
    status: 'open',
    channel: 'widget',
    identityVerified: false,
    emailMatched: false,
    customerEmail: 'a@widget.invalid',
    subject: 'Hi',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMocks.getLastOutboundSentAt.mockResolvedValue(null);
  dbMocks.getTenantChannelConfig.mockResolvedValue(null);
  dbMocks.getTenantLaunchStatus.mockResolvedValue('live');
});

describe('executeRunTicketJob', () => {
  it('skips the run and hands off when the daily cost cap is reached', async () => {
    const store = replyStore(widgetTicket());
    const runAgentFn = vi.fn();
    const outcome = await executeRunTicketJob({
      replyStore: store,
      runAgentFn,
      dailySpendMicro: async () => 10_000_000,
      channelConfig: async () => ({ dailyCostCapMicro: 5_000_000 }),
    }, job());
    expect(outcome).toBe('done');
    expect(runAgentFn).not.toHaveBeenCalled();
    expect(store.appendInternalNote).toHaveBeenCalledWith(
      TENANT, TICKET, expect.stringContaining('spend cap'),
    );
    expect(store.setTicketStatus).toHaveBeenCalledWith(TENANT, TICKET, 'handed_off');
  });

  it('runs the agent and handles the result under the cap', async () => {
    const store = replyStore(widgetTicket());
    const runAgentFn = vi.fn(async () => runResult(answerDecision()));
    const outcome = await executeRunTicketJob({
      replyStore: store,
      runAgentFn,
      dailySpendMicro: async () => 100,
      channelConfig: async () => ({ dailyCostCapMicro: 5_000_000 }),
    }, job());
    expect(outcome).toBe('done');
    expect(runAgentFn).toHaveBeenCalledWith({ tenantId: TENANT, ticketId: TICKET });
    expect(store.createOutbound).toHaveBeenCalled();
  });

  it('treats a zero cap as unlimited', async () => {
    const store = replyStore(widgetTicket());
    const runAgentFn = vi.fn(async () => runResult(answerDecision()));
    await executeRunTicketJob({
      replyStore: store,
      runAgentFn,
      dailySpendMicro: async () => 999_999_999,
      channelConfig: async () => ({ dailyCostCapMicro: 0 }),
    }, job());
    expect(runAgentFn).toHaveBeenCalled();
  });

  it('skips the agent entirely while the workspace is in draft', async () => {
    const store = replyStore(widgetTicket());
    const runAgentFn = vi.fn();
    dbMocks.getTenantLaunchStatus.mockResolvedValue('draft');
    const outcome = await executeRunTicketJob({
      replyStore: store,
      runAgentFn,
      dailySpendMicro: async () => 0,
      channelConfig: async () => ({ dailyCostCapMicro: 0 }),
    }, job());
    expect(outcome).toBe('done');
    expect(runAgentFn).not.toHaveBeenCalled();
    expect(store.createOutbound).not.toHaveBeenCalled();
    expect(store.appendInternalNote).toHaveBeenCalledWith(
      TENANT, TICKET, expect.stringContaining('draft'),
    );
  });

  it('completes immediately when the ticket is gone', async () => {
    const store = replyStore(null);
    const runAgentFn = vi.fn();
    const outcome = await executeRunTicketJob({ replyStore: store, runAgentFn }, job());
    expect(outcome).toBe('done');
    expect(runAgentFn).not.toHaveBeenCalled();
  });
});

describe('executeSendMessageJob', () => {
  const OUTBOUND = '77777777-7777-4777-8777-777777777777';

  function outbound(overrides: Record<string, unknown> = {}) {
    return {
      id: OUTBOUND,
      ticketId: TICKET,
      runId: null,
      channel: 'email' as const,
      toAddress: 'customer@example.com',
      subject: 'Re: Hi',
      body: 'Answer body',
      status: 'approved',
      inReplyTo: '<in-1@example.com>',
      references: ['<in-1@example.com>'],
      ...overrides,
    };
  }

  function sendJob(payload: Record<string, unknown> = { outboundMessageId: OUTBOUND }): ClaimedJob {
    return job({ kind: 'send_message', ticketId: null, payload });
  }

  function senderMock(result: { providerMessageId: string | null } = { providerMessageId: 'pm-1' }): MessageSender & { send: ReturnType<typeof vi.fn> } {
    return { send: vi.fn(async () => result) };
  }

  it('marks widget outbound messages sent without calling the sender', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound({ channel: 'widget', toAddress: null }));
    const sender = senderMock();
    const outcome = await executeSendMessageJob({ sender }, sendJob());
    expect(outcome).toBe('done');
    expect(sender.send).not.toHaveBeenCalled();
    expect(dbMocks.markOutboundSent).toHaveBeenCalledWith(TENANT, OUTBOUND, null);
  });

  it('does nothing for missing or non-approved outbound rows', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(null);
    const sender = senderMock();
    expect(await executeSendMessageJob({ sender }, sendJob())).toBe('done');
    dbMocks.getOutboundMessage.mockResolvedValue(outbound({ status: 'pending_approval' }));
    expect(await executeSendMessageJob({ sender }, sendJob())).toBe('done');
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('fails fast on a missing recipient or noreply address', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound({ toAddress: null }));
    await executeSendMessageJob({ sender: senderMock() }, sendJob());
    expect(dbMocks.markOutboundFailed).toHaveBeenCalledWith(TENANT, OUTBOUND, 'missing_recipient');

    dbMocks.getOutboundMessage.mockResolvedValue(outbound({ toAddress: 'no-reply@x.com' }));
    await executeSendMessageJob({ sender: senderMock() }, sendJob());
    expect(dbMocks.markOutboundFailed).toHaveBeenCalledWith(TENANT, OUTBOUND, 'noreply_recipient');
  });

  it('requeues when another email was sent to the ticket within 2 minutes', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound());
    dbMocks.getLastOutboundSentAt.mockResolvedValue(new Date(Date.now() - 30_000));
    const sender = senderMock();
    const outcome = await executeSendMessageJob({ sender, now: () => Date.now() }, sendJob());
    expect(outcome).toBe('requeued');
    expect(sender.send).not.toHaveBeenCalled();
    expect(dbMocks.requeueJob).toHaveBeenCalledWith(
      TENANT, 'job-1', expect.any(Date),
    );
  });

  it('fails when the tenant has no from_address configured', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound());
    dbMocks.getTenantChannelConfig.mockResolvedValue({ fromAddress: null });
    const sender = senderMock();
    const outcome = await executeSendMessageJob({ sender }, sendJob());
    expect(outcome).toBe('done');
    expect(dbMocks.markOutboundFailed).toHaveBeenCalledWith(
      TENANT, OUTBOUND, 'from_address_not_configured',
    );
    expect(sender.send).not.toHaveBeenCalled();
  });

  it('sends with threading headers and marks sent', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound());
    dbMocks.getTenantChannelConfig.mockResolvedValue({
      fromAddress: 'support@bright.example',
      fromName: 'Bright',
      replyToDomain: 'reply.bright.example',
      inboundEmailToken: 'tok123',
    });
    const sender = senderMock({ providerMessageId: 'pm-99' });
    const outcome = await executeSendMessageJob({ sender }, sendJob());
    expect(outcome).toBe('done');
    const sent = sender.send.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      to: 'customer@example.com',
      from: 'support@bright.example',
      fromName: 'Bright',
      replyTo: 'support+tok123@reply.bright.example',
      inReplyTo: '<in-1@example.com>',
      references: ['<in-1@example.com>'],
      subject: 'Re: Hi',
    });
    expect(String(sent.messageId)).toMatch(/^<ticket-33333333-3333-4333-8333-333333333333-77777777-7777-4777-8777-777777777777@reply\.bright\.example>$/);
    expect(dbMocks.markOutboundSent).toHaveBeenCalledWith(TENANT, OUTBOUND, 'pm-99');
  });

  it('requeues for 30 minutes when email is not configured', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound());
    dbMocks.getTenantChannelConfig.mockResolvedValue({ fromAddress: 'support@x.com' });
    const sender: MessageSender = { send: vi.fn(async () => { throw new EmailNotConfiguredError(); }) };
    const before = Date.now();
    const outcome = await executeSendMessageJob({ sender, now: () => before }, sendJob());
    expect(outcome).toBe('requeued');
    expect(dbMocks.requeueJob).toHaveBeenCalledWith(
      TENANT, 'job-1', new Date(before + 30 * 60 * 1000), 'email_not_configured',
    );
  });

  it('marks failed on a non-retryable provider error and rethrows retryable ones', async () => {
    dbMocks.getOutboundMessage.mockResolvedValue(outbound());
    dbMocks.getTenantChannelConfig.mockResolvedValue({ fromAddress: 'support@x.com' });
    const bad: MessageSender = {
      send: vi.fn(async () => { throw new PostmarkHttpError(422, 'bad address', null); }),
    };
    expect(await executeSendMessageJob({ sender: bad }, sendJob())).toBe('done');
    expect(dbMocks.markOutboundFailed).toHaveBeenCalledWith(
      TENANT, OUTBOUND, expect.stringContaining('422'),
    );

    const flaky: MessageSender = {
      send: vi.fn(async () => { throw new PostmarkHttpError(500, 'boom', null); }),
    };
    await expect(executeSendMessageJob({ sender: flaky }, sendJob())).rejects.toThrow('500');
  });
});
