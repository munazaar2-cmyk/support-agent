import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import {
  appendMessage,
  createTicket,
  enqueueJob,
  findCustomerByEmail,
  findTicketById,
  findTicketByThread,
  getTenantLaunchStatus,
  messageExistsByExternalId,
  resolveInboundChannel,
  type ResolvedInboundChannel,
  type TicketRecord,
} from '@support-agent/db';
import { parseInboundEmail, type ParsedInboundEmail } from './email-parse.ts';

const NOREPLY_SENDER = /^(?:no-?reply|do-?not-?reply|mailer-?daemon|postmaster)@/i;
const THREAD_REF_PATTERN = /<ticket-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-[^>@\s]*@/i;

export interface InboundEmailDeps {
  resolveChannel(token: string): Promise<ResolvedInboundChannel | null>;
  secretMatches(provided: string, secretHash: Buffer | null): boolean;
  findTicketByThread(tenantId: string, threadId: string): Promise<TicketRecord | null>;
  findTicketById(tenantId: string, ticketId: string): Promise<TicketRecord | null>;
  findCustomerByEmail(tenantId: string, email: string): Promise<{ customerRef: string } | null>;
  messageExists(tenantId: string, externalMessageId: string): Promise<boolean>;
  createTicket(input: {
    tenantId: string;
    channel: 'email';
    customerRef: string;
    customerEmail: string;
    subject: string;
    externalThreadId: string;
    identityVerified: boolean;
    emailMatched: boolean;
  }): Promise<TicketRecord>;
  appendMessage(input: {
    tenantId: string;
    ticketId: string;
    role: 'customer';
    body: string;
    direction: 'inbound';
    externalMessageId: string;
    metadata: Record<string, unknown>;
  }): Promise<string>;
  enqueueRun(tenantId: string, ticketId: string): Promise<unknown>;
  launchStatus(tenantId: string): Promise<'draft' | 'live'>;
  appendInternalNote(input: {
    tenantId: string;
    ticketId: string;
    body: string;
  }): Promise<unknown>;
}

function apiError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function extractThreadTicketId(value: string | null): string | null {
  if (!value) {
    return null;
  }
  const match = THREAD_REF_PATTERN.exec(value);
  return match?.[1] ?? null;
}

function providedSecret(req: Request): string | null {
  const header = req.headers['x-inbound-secret'];
  if (typeof header === 'string' && header.length > 0) {
    return header;
  }
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(auth.slice('Basic '.length), 'base64').toString('utf8');
      const separator = decoded.indexOf(':');
      if (separator >= 0) {
        return decoded.slice(separator + 1);
      }
    } catch {
      return null;
    }
  }
  return null;
}

function defaultSecretMatches(provided: string, secretHash: Buffer | null): boolean {
  if (!secretHash) {
    return false;
  }
  const digest = createHash('sha256').update(provided, 'utf8').digest();
  return digest.length === secretHash.length && timingSafeEqual(digest, secretHash);
}

async function resolveTicket(
  deps: InboundEmailDeps,
  channel: ResolvedInboundChannel,
  email: ParsedInboundEmail,
): Promise<TicketRecord> {
  const tenantId = channel.tenantId;
  const candidates = [
    email.inReplyTo,
    ...(email.references ?? '').split(/\s+/).filter(Boolean),
  ];
  // Our outbound messages carry a custom Message-ID embedding the ticket id.
  for (const candidate of candidates) {
    const ticketId = extractThreadTicketId(candidate ?? null);
    if (ticketId) {
      const ticket = await deps.findTicketById(tenantId, ticketId);
      if (ticket && ticket.channel === 'email') {
        return ticket;
      }
    }
  }
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    const ticket = await deps.findTicketByThread(tenantId, candidate);
    if (ticket) {
      return ticket;
    }
  }
  const threadId = email.inReplyTo ?? candidates.find(c => c) ??
    (email.rfcMessageId ?? `pm:${email.messageId}`);
  const customer = await deps.findCustomerByEmail(tenantId, email.fromAddress);
  const matched = customer !== null;
  return deps.createTicket({
    tenantId,
    channel: 'email',
    customerRef: matched ? customer.customerRef : `email:${email.fromAddress}`,
    customerEmail: email.fromAddress,
    subject: email.subject.slice(0, 200),
    externalThreadId: threadId,
    identityVerified: false,
    emailMatched: matched,
  });
}

// Express 4 does not catch async handler rejections — forward them to the
// error middleware so a failure returns 500 instead of crashing/hanging.
function ah(
  fn: (req: Request, res: Response) => Promise<void>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}

export function createInboundEmailRouter(deps: InboundEmailDeps): Router {
  const router = express.Router();

  router.post('/:token', express.json({ limit: '2mb' }), ah(async (req: Request, res: Response) => {
    const token = req.params.token;
    if (typeof token !== 'string' || token.length === 0) {
      apiError(res, 404, 'not_found', 'Unknown inbound address.');
      return;
    }
    const channel = await deps.resolveChannel(token);
    if (!channel) {
      apiError(res, 404, 'not_found', 'Unknown inbound address.');
      return;
    }
    const secret = providedSecret(req);
    if (secret === null || !deps.secretMatches(secret, channel.secretHash)) {
      apiError(res, 401, 'unauthorized', 'Invalid inbound credentials.');
      return;
    }

    const parsed = parseInboundEmail(req.body);
    if ('error' in parsed) {
      apiError(res, 400, 'invalid_input', 'Request body is not a valid inbound email payload.');
      return;
    }
    const email = parsed;

    // Dedupe on the RFC Message-ID when present (that is what mail clients
    // reference); fall back to Postmark's own MessageID.
    const externalId = email.rfcMessageId ?? `pm:${email.messageId}`;
    if (await deps.messageExists(channel.tenantId, externalId)) {
      res.json({ ok: true, duplicate: true });
      return;
    }

    const fromAddressSetting = channel.settings.from_address?.toLowerCase();
    const ownAddress = fromAddressSetting !== undefined &&
      email.fromAddress === fromAddressSetting;
    if (
      email.hasAutoReplyHeaders ||
      ownAddress ||
      NOREPLY_SENDER.test(email.fromAddress)
    ) {
      res.json({ ok: true, ignored: true });
      return;
    }

    const ticket = await resolveTicket(deps, channel, email);
    try {
      await deps.appendMessage({
        tenantId: channel.tenantId,
        ticketId: ticket.id,
        role: 'customer',
        body: email.body,
        direction: 'inbound',
        externalMessageId: externalId,
        metadata: {
          channel: 'email',
          from: email.fromAddress,
          fromName: email.fromName,
          inReplyTo: email.inReplyTo,
          references: email.references,
          autoSubmitted: email.autoSubmitted,
          attachments: email.attachments,
        },
      });
    } catch (error) {
      // Only a unique violation on external_message_id means a concurrent
      // duplicate; anything else is a real failure and must surface.
      if ((error as { code?: string }).code === '23505') {
        res.json({ ok: true, duplicate: true });
        return;
      }
      throw error;
    }
    // Draft workspaces do not run the agent: the email is still ticketed for
    // a human with an internal note explaining why nothing was sent back.
    if ((await deps.launchStatus(channel.tenantId)) === 'draft') {
      await deps.appendInternalNote({
        tenantId: channel.tenantId,
        ticketId: ticket.id,
        body: 'Workspace is in draft mode — the agent did not reply. Reply manually from the dashboard.',
      });
    } else {
      await deps.enqueueRun(channel.tenantId, ticket.id);
    }
    res.json({ ok: true, ticketId: ticket.id });
  }));

  return router;
}

export function defaultInboundEmailDeps(): InboundEmailDeps {
  return {
    resolveChannel: token => resolveInboundChannel(token),
    secretMatches: defaultSecretMatches,
    findTicketByThread: (tenantId, threadId) => findTicketByThread(tenantId, 'email', threadId),
    findTicketById: (tenantId, ticketId) => findTicketById(tenantId, ticketId),
    findCustomerByEmail: (tenantId, email) => findCustomerByEmail(tenantId, email),
    messageExists: (tenantId, externalMessageId) =>
      messageExistsByExternalId(tenantId, externalMessageId),
    createTicket: input => createTicket(input),
    appendMessage: input => appendMessage(input),
    enqueueRun: (tenantId, ticketId) =>
      enqueueJob(tenantId, 'run_ticket', { reason: 'email_message' }, ticketId),
    launchStatus: tenantId => getTenantLaunchStatus(tenantId),
    appendInternalNote: input =>
      appendMessage({
        tenantId: input.tenantId,
        ticketId: input.ticketId,
        role: 'human',
        body: input.body,
        direction: 'internal',
        metadata: { source: 'inbound-email' },
      }),
  };
}

export function mountInboundEmailRoutes(
  app: express.Express,
  deps: InboundEmailDeps = defaultInboundEmailDeps(),
): void {
  app.use('/v1/inbound/email', createInboundEmailRouter(deps));
}
