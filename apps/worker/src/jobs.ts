import type { AgentRunResult } from '@support-agent/agent';
import type { ClaimedJob } from '@support-agent/db';
import {
  appendMessage,
  createOutboundMessage,
  dailyModelSpendMicro,
  enqueueJob,
  findTicketById,
  getLastInboundExternalMessageId,
  getLastOutboundSentAt,
  getOutboundMessage,
  getTenantChannelConfig,
  getTenantLaunchStatus,
  markOutboundFailed,
  markOutboundSent,
  requeueJob,
  ticketHasPendingAction,
  updateTicketStatus,
} from '@support-agent/db';
import type { JobOutcome } from './loop.ts';
import {
  handleAgentRunResult,
  type ReplyStore,
} from './replies.ts';
import type { MessageSender, OutboundEmail } from './senders.ts';
import { EmailNotConfiguredError, PostmarkHttpError } from './senders.ts';

const NOREPLY_SENDER = /^(?:no-?reply|do-?not-?reply|mailer-?daemon|postmaster)@/i;
const DEFAULT_DAILY_COST_CAP_MICRO = 5_000_000;
const SEND_MIN_INTERVAL_MS = 2 * 60 * 1000;
const EMAIL_NOT_CONFIGURED_RETRY_MS = 30 * 60 * 1000;

export const defaultReplyStore: ReplyStore = {
  findTicket: (tenantId, ticketId) => findTicketById(tenantId, ticketId),
  channelConfig: tenantId => getTenantChannelConfig(tenantId),
  createOutbound: input => createOutboundMessage(input),
  enqueueSend: (tenantId, outboundId) =>
    enqueueJob(tenantId, 'send_message', { outboundMessageId: outboundId }, null),
  appendInternalNote: (tenantId, ticketId, body) =>
    appendMessage({
      tenantId,
      ticketId,
      role: 'human',
      body,
      direction: 'internal',
      metadata: { source: 'worker' },
    }).then(() => undefined),
  setTicketStatus: (tenantId, ticketId, status) => updateTicketStatus(tenantId, ticketId, status),
  lastInboundMessageId: (tenantId, ticketId) =>
    getLastInboundExternalMessageId(tenantId, ticketId),
  hasPendingAction: (tenantId, ticketId) => ticketHasPendingAction(tenantId, ticketId),
};

export interface RunTicketJobDeps {
  replyStore?: ReplyStore;
  runAgentFn: (input: {
    tenantId: string;
    ticketId: string;
  }) => Promise<AgentRunResult>;
  dailySpendMicro?: (tenantId: string) => Promise<number>;
  channelConfig?: (tenantId: string) => Promise<{
    dailyCostCapMicro?: number | null;
  } | null>;
  launchStatus?: (tenantId: string) => Promise<'draft' | 'live'>;
  now?: () => number;
}

export async function executeRunTicketJob(
  deps: RunTicketJobDeps,
  job: ClaimedJob,
): Promise<JobOutcome> {
  if (!job.ticketId) {
    return 'done';
  }
  const tenantId = job.tenantId;
  const ticketId = job.ticketId;
  const store = deps.replyStore ?? defaultReplyStore;
  const ticket = await store.findTicket(tenantId, ticketId);
  if (!ticket) {
    return 'done';
  }

  // Draft workspaces never run the agent for real customers, even if a job
  // was queued before a pause or enqueued through another path.
  const launch = await (deps.launchStatus ?? getTenantLaunchStatus)(tenantId);
  if (launch === 'draft') {
    await store.appendInternalNote(
      tenantId,
      ticketId,
      'Run skipped: workspace is in draft mode. The agent only runs after launch.',
    );
    return 'done';
  }

  const config = deps.channelConfig
    ? await deps.channelConfig(tenantId)
    : await getTenantChannelConfig(tenantId);
  const costCap = config?.dailyCostCapMicro ?? DEFAULT_DAILY_COST_CAP_MICRO;
  if (costCap > 0) {
    const spend = await (deps.dailySpendMicro ?? dailyModelSpendMicro)(tenantId);
    if (spend >= costCap) {
      await store.appendInternalNote(
        tenantId,
        ticketId,
        `Run skipped: daily model spend cap reached (${spend} >= ${costCap} micro-dollars).`,
      );
      await store.setTicketStatus(tenantId, ticketId, 'handed_off');
      return 'done';
    }
  }

  const result = await deps.runAgentFn({ tenantId, ticketId });
  await handleAgentRunResult(store, {
    tenantId,
    ticketId,
    runId: result.runId,
    decision: result.decision,
  });
  return 'done';
}

export interface SendMessageJobDeps {
  sender: MessageSender;
  now?: () => number;
}

function messageIdDomain(config: { replyToDomain: string | null } | null): string {
  const domain = config?.replyToDomain;
  if (domain && /^[a-z0-9.-]+$/i.test(domain)) {
    return domain;
  }
  return 'support.local';
}

export async function executeSendMessageJob(
  deps: SendMessageJobDeps,
  job: ClaimedJob,
): Promise<JobOutcome> {
  const outboundId = typeof job.payload.outboundMessageId === 'string'
    ? job.payload.outboundMessageId
    : null;
  if (!outboundId) {
    return 'done';
  }
  const tenantId = job.tenantId;
  const outbound = await getOutboundMessage(tenantId, outboundId);
  if (!outbound || outbound.status !== 'approved') {
    return 'done';
  }

  if (outbound.channel === 'widget') {
    await markOutboundSent(tenantId, outboundId, null);
    return 'done';
  }

  // Email channel.
  const toAddress = outbound.toAddress;
  if (!toAddress) {
    await markOutboundFailed(tenantId, outboundId, 'missing_recipient');
    return 'done';
  }
  if (NOREPLY_SENDER.test(toAddress)) {
    await markOutboundFailed(tenantId, outboundId, 'noreply_recipient');
    return 'done';
  }

  const lastSent = await getLastOutboundSentAt(tenantId, outbound.ticketId);
  const now = deps.now?.() ?? Date.now();
  if (lastSent && now - lastSent.getTime() < SEND_MIN_INTERVAL_MS) {
    // One outbound email per ticket per 2 minutes: stay queued.
    await requeueJob(
      tenantId,
      job.jobId,
      new Date(lastSent.getTime() + SEND_MIN_INTERVAL_MS),
    );
    return 'requeued';
  }

  const config = await getTenantChannelConfig(tenantId);
  if (!config?.fromAddress) {
    await markOutboundFailed(tenantId, outboundId, 'from_address_not_configured');
    return 'done';
  }

  const replyTo = config.replyToDomain && config.inboundEmailToken
    ? `support+${config.inboundEmailToken}@${config.replyToDomain}`
    : null;
  const messageId = `<ticket-${outbound.ticketId}-${outboundId}@${messageIdDomain(config)}>`;
  const email: OutboundEmail = {
    to: toAddress,
    from: config.fromAddress,
    fromName: config.fromName,
    replyTo,
    subject: outbound.subject ?? 'Support reply',
    textBody: outbound.body,
    inReplyTo: outbound.inReplyTo,
    references: outbound.references,
    messageId,
  };

  try {
    const result = await deps.sender.send(email);
    await markOutboundSent(tenantId, outboundId, result.providerMessageId);
    return 'done';
  } catch (error: unknown) {
    if (error instanceof EmailNotConfiguredError) {
      await requeueJob(
        tenantId,
        job.jobId,
        new Date(now + EMAIL_NOT_CONFIGURED_RETRY_MS),
        'email_not_configured',
      );
      return 'requeued';
    }
    if (error instanceof PostmarkHttpError && !error.retryable) {
      await markOutboundFailed(tenantId, outboundId, error.message.slice(0, 400));
      return 'done';
    }
    throw error;
  }
}

export interface IngestDocsJobDeps {
  ingest?: (input: {
    tenantId: string;
    urls: string[];
    kind?: 'primary' | 'extra';
  }) => Promise<unknown>;
}

export async function executeIngestDocsJob(
  deps: IngestDocsJobDeps,
  job: ClaimedJob,
): Promise<JobOutcome> {
  const urls = Array.isArray(job.payload.urls)
    ? job.payload.urls.filter((u): u is string => typeof u === 'string')
    : [];
  if (urls.length === 0) {
    return 'done';
  }
  const kind = job.payload.kind === 'extra' ? 'extra' : 'primary';
  const ingest =
    deps.ingest ??
    (async () => {
      throw new Error('docs_ingest_not_configured');
    });
  try {
    await ingest({ tenantId: job.tenantId, urls: urls.slice(0, 20), kind });
    return 'done';
  } catch {
    // Individual URL failures are reported inside the summary; a thrown error
    // means the whole batch failed — mark the job failed for retry.
    throw new Error('docs_ingest_failed');
  }
}
