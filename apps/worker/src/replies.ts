import type { AgentDecision } from '@support-agent/agent';
import type { TicketRecord, TenantChannelConfig } from '@support-agent/db';

export const HOLDING_REPLY =
  "Thanks for reaching out — I've passed your request to our team and we'll confirm shortly.";

export const HANDOFF_ACK_REPLY =
  'A teammate will look at this and reply soon.';

// Defence-in-depth deny-list: customer-facing text must never claim an
// account action already happened while the action is still pending.
const DONE_CLAIM_PATTERN =
  /\b(?:refund(?:ed)?|cancel(?:led|ed|lation)?|plan(?:\s+change)?|password reset|credit)\b[^.\n]{0,80}\b(?:done|complete(?:d)?|processed|issued|sent|applied|changed|refunded|cancelled|canceled|reset)\b|\b(?:done|complete(?:d)?|processed|issued|applied|changed|refunded|cancelled|canceled)\b[^.\n]{0,80}\b(?:refund|plan|password|credit|cancel)\b/i;

export function containsCompletionClaim(text: string): boolean {
  return DONE_CLAIM_PATTERN.test(text);
}

export interface ReplyChannelConfig {
  autoSendAnswers: boolean;
  autoSendMinConfidence: number;
  notifyEmail: string | null;
  handoffAcknowledgement: boolean;
  fromAddress: string | null;
  replyToDomain: string | null;
  inboundEmailToken: string | null;
  fromName: string | null;
}

export function toReplyChannelConfig(config: TenantChannelConfig | null): ReplyChannelConfig {
  return {
    autoSendAnswers: config?.autoSendAnswers ?? false,
    autoSendMinConfidence: config?.autoSendMinConfidence ?? 0.8,
    notifyEmail: config?.notifyEmail ?? null,
    handoffAcknowledgement: config?.handoffAcknowledgement ?? false,
    fromAddress: config?.fromAddress ?? null,
    replyToDomain: config?.replyToDomain ?? null,
    inboundEmailToken: config?.inboundEmailToken ?? null,
    fromName: config?.fromName ?? null,
  };
}

export interface ReplyStore {
  findTicket(tenantId: string, ticketId: string): Promise<TicketRecord | null>;
  channelConfig(tenantId: string): Promise<TenantChannelConfig | null>;
  createOutbound(input: {
    tenantId: string;
    ticketId: string;
    runId: string;
    channel: 'widget' | 'email';
    toAddress: string | null;
    subject: string | null;
    body: string;
    status: 'pending_approval' | 'approved';
    inReplyTo?: string | null;
    references?: readonly string[];
  }): Promise<{ id: string }>;
  enqueueSend(tenantId: string, outboundId: string): Promise<unknown>;
  appendInternalNote(tenantId: string, ticketId: string, body: string): Promise<unknown>;
  setTicketStatus(
    tenantId: string,
    ticketId: string,
    status: 'open' | 'waiting_approval' | 'answered' | 'resolved' | 'handed_off',
  ): Promise<void>;
  lastInboundMessageId(tenantId: string, ticketId: string): Promise<string | null>;
  hasPendingAction?(tenantId: string, ticketId: string): Promise<boolean>;
}

export interface HandleRunResultInput {
  tenantId: string;
  ticketId: string;
  runId: string;
  decision: AgentDecision;
}

export interface HandleRunResultOutput {
  outboundId: string | null;
  autoSent: boolean;
}

async function queueCustomerReply(
  store: ReplyStore,
  input: HandleRunResultInput,
  ticket: TicketRecord,
  config: ReplyChannelConfig,
  body: string,
  autoSend: boolean,
): Promise<{ outboundId: string; autoSent: boolean }> {
  const channel = ticket.channel === 'email' ? 'email' : 'widget';
  const isEmail = channel === 'email';
  const lastInbound = isEmail ? await store.lastInboundMessageId(input.tenantId, input.ticketId) : null;
  const outbound = await store.createOutbound({
    tenantId: input.tenantId,
    ticketId: input.ticketId,
    runId: input.runId,
    channel,
    toAddress: isEmail ? ticket.customerEmail : null,
    subject: isEmail ? `Re: ${ticket.subject}`.slice(0, 500) : null,
    body,
    status: autoSend ? 'approved' : 'pending_approval',
    ...(lastInbound === null ? {} : { inReplyTo: lastInbound, references: [lastInbound] }),
  });
  if (autoSend) {
    await store.enqueueSend(input.tenantId, outbound.id);
  }
  await store.setTicketStatus(
    input.tenantId,
    input.ticketId,
    autoSend ? 'answered' : 'waiting_approval',
  );
  return { outboundId: outbound.id, autoSent: autoSend };
}

export async function handleAgentRunResult(
  store: ReplyStore,
  input: HandleRunResultInput,
): Promise<HandleRunResultOutput> {
  const [ticket, configRow] = await Promise.all([
    store.findTicket(input.tenantId, input.ticketId),
    store.channelConfig(input.tenantId),
  ]);
  if (!ticket) {
    return { outboundId: null, autoSent: false };
  }
  const config = toReplyChannelConfig(configRow);
  const decision = input.decision;
  const reachable = ticket.channel === 'widget' || ticket.channel === 'email';

  if (decision.kind === 'handoff') {
    await store.appendInternalNote(
      input.tenantId,
      input.ticketId,
      `Agent handoff (${decision.reason}): ${decision.reply}`,
    );
    await store.setTicketStatus(input.tenantId, input.ticketId, 'handed_off');
    if (config.notifyEmail) {
      const notice = await store.createOutbound({
        tenantId: input.tenantId,
        ticketId: input.ticketId,
        runId: input.runId,
        channel: 'email',
        toAddress: config.notifyEmail,
        subject: `[Support] Ticket needs a human: ${ticket.subject}`.slice(0, 500),
        body: [
          'A support ticket was handed off by the agent.',
          '',
          `Ticket: ${input.ticketId}`,
          `Subject: ${ticket.subject}`,
          `Reason: ${decision.reason}`,
          '',
          decision.reply,
        ].join('\n'),
        status: 'approved',
      });
      await store.enqueueSend(input.tenantId, notice.id);
    }
    if (config.handoffAcknowledgement && reachable) {
      const body = containsCompletionClaim(HANDOFF_ACK_REPLY)
        ? 'A teammate will follow up.'
        : HANDOFF_ACK_REPLY;
      await queueCustomerReply(store, input, ticket, config, body, true);
      // queueCustomerReply marks the ticket 'answered'; a handed-off ticket
      // must keep its handoff state.
      await store.setTicketStatus(input.tenantId, input.ticketId, 'handed_off');
    }
    return { outboundId: null, autoSent: false };
  }

  if (decision.kind === 'propose_action') {
    // The action row already exists as 'proposed'; the customer gets a fixed
    // holding reply that never claims the action happened.
    const body = containsCompletionClaim(HOLDING_REPLY)
      ? "Thanks — I've sent your request to our team for review."
      : HOLDING_REPLY;
    if (!reachable) {
      await store.appendInternalNote(
        input.tenantId,
        input.ticketId,
        `Agent proposed an action; holding reply suppressed (channel ${ticket.channel}).`,
      );
      await store.setTicketStatus(input.tenantId, input.ticketId, 'waiting_approval');
      return { outboundId: null, autoSent: false };
    }
    // The fixed holding message is customer-facing text, not an account
    // action — it sends without approval. Only the action itself waits.
    const queued = await queueCustomerReply(store, input, ticket, config, body, true);
    return queued;
  }

  // answer | needs_clarification — customer-facing replies send without
  // approval when the tenant's auto_send_answers switch is on (the default
  // for new tenants). If an account action is still pending and the reply
  // claims it already happened, fall back to the fixed holding reply
  // (also safe to send) — defence in depth.
  let body = decision.reply;
  const pendingAction = store.hasPendingAction
    ? await store.hasPendingAction(input.tenantId, input.ticketId)
    : false;
  if (pendingAction && containsCompletionClaim(decision.reply)) {
    body = containsCompletionClaim(HOLDING_REPLY)
      ? "Thanks — I've sent your request to our team for review."
      : HOLDING_REPLY;
  }
  if (!reachable) {
    await store.appendInternalNote(
      input.tenantId,
      input.ticketId,
      `Agent ${decision.kind} (confidence ${decision.confidence.toFixed(2)}): ${decision.reply}`,
    );
    await store.setTicketStatus(input.tenantId, input.ticketId, 'answered');
    return { outboundId: null, autoSent: false };
  }
  return queueCustomerReply(store, input, ticket, config, body, config.autoSendAnswers);
}
