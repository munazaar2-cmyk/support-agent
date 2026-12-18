import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import {
  appendMessage,
  createOutboundMessage,
  createTicket,
  createWidgetSessionToken,
  enqueueJob,
  findTicketByThread,
  getTenantLaunchStatus,
  getWidgetTicketState,
  listSentOutboundForTicket,
  resolveWidgetChannel,
  verifyIdentityToken,
  verifyWidgetSessionToken,
  type ResolvedWidgetChannel,
  type TicketRecord,
  type VerifiedIdentity,
  type WidgetSessionClaims,
} from '@support-agent/db';

const PUBLIC_KEY_PATTERN = /^wk_[A-Za-z0-9_-]{24}$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_MESSAGE_CHARS = 4000;

const SessionRequestSchema = z.object({
  publicKey: z.string().regex(PUBLIC_KEY_PATTERN),
  sessionId: z.string().regex(SESSION_ID_PATTERN),
  identityToken: z.string().min(1).max(8192).optional(),
}).strict();

const MessageRequestSchema = z.object({
  text: z.string().min(1).max(MAX_MESSAGE_CHARS),
}).strict();

const PollQuerySchema = z.object({
  after: z.string().uuid().optional(),
  key: z.string().regex(PUBLIC_KEY_PATTERN).optional(),
}).strict();

export interface WidgetDeps {
  resolveChannel(publicKey: string): Promise<ResolvedWidgetChannel | null>;
  createSessionToken(claims: Omit<WidgetSessionClaims, 'expiresAt'>): {
    token: string;
    expiresAt: number;
  };
  verifySessionToken(token: string): WidgetSessionClaims | null;
  verifyIdentity(
    identityToken: string,
    publicKey: string,
    channel: ResolvedWidgetChannel,
  ): Promise<VerifiedIdentity | null>;
  findTicket(tenantId: string, sessionId: string): Promise<TicketRecord | null>;
  createTicket(input: {
    tenantId: string;
    channel: 'widget';
    customerRef: string;
    customerEmail: string;
    subject: string;
    externalThreadId: string;
    identityVerified: boolean;
  }): Promise<TicketRecord>;
  appendMessage(input: {
    tenantId: string;
    ticketId: string;
    role: 'customer';
    body: string;
    direction: 'inbound';
    metadata: Record<string, unknown>;
  }): Promise<string>;
  enqueueRun(tenantId: string, ticketId: string): Promise<unknown>;
  launchStatus(tenantId: string): Promise<'draft' | 'live'>;
  createOutbound(input: {
    tenantId: string;
    ticketId: string;
    channel: 'widget';
    body: string;
    status: 'approved';
  }): Promise<{ id: string }>;
  enqueueSend(tenantId: string, outboundId: string): Promise<unknown>;
  listSent(tenantId: string, ticketId: string, afterId?: string): Promise<Array<{
    id: string;
    body: string;
    createdAt: string;
  }>>;
  ticketState(tenantId: string, ticketId: string): Promise<{
    status: string;
    agentBusy: boolean;
  } | null>;
  now?: () => number;
}

interface WidgetRequest extends Request {
  widgetClaims?: WidgetSessionClaims;
}

// Fixed-window counters for the widget rate rules. Keys are namespaced per
// rule; `now` is injectable for tests.
class WindowCounter {
  private readonly buckets = new Map<string, { resetAt: number; count: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  hit(key: string, limit: number, windowMs: number): { allowed: boolean; retryAfterSeconds: number } {
    const at = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || at >= bucket.resetAt) {
      bucket = { resetAt: at + windowMs, count: 0 };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count <= limit) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - at) / 1000)),
    };
  }
}

function apiError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function clientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0]?.trim() ?? 'unknown';
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function originAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (!origin) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  return allowed.some(entry => {
    try {
      return new URL(entry).origin === parsed.origin;
    } catch {
      return false;
    }
  });
}

function setCorsHeaders(res: Response, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return undefined;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : undefined;
}

// Strip C0 controls except \n and \t, plus DEL.
function stripControlChars(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const allowed = code === 0x0a || code === 0x09 || (code > 0x1f && code !== 0x7f);
    if (allowed) {
      out += ch;
    }
  }
  return out;
}

function cleanMessageText(raw: string): string | null {
  const stripped = stripControlChars(raw).trim();
  if (stripped.length === 0 || stripped.length > MAX_MESSAGE_CHARS) {
    return null;
  }
  return stripped;
}

export function createWidgetRouter(deps: WidgetDeps): Router {
  const router = express.Router();
  const now = deps.now ?? (() => Date.now());
  const counters = new WindowCounter(now);

  function widgetError(res: Response, status: number, code: string, message: string): void {
    apiError(res, status, code, message);
  }

  // Express 4 does not catch async handler rejections — forward them to the
  // error middleware so a failure returns 500 instead of crashing/hanging.
  function ah(
    fn: (req: WidgetRequest, res: Response) => Promise<void>,
  ): (req: WidgetRequest, res: Response, next: NextFunction) => void {
    return (req, res, next) => {
      fn(req, res).catch(next);
    };
  }

  function corsFor(res: Response, req: Request, channel: ResolvedWidgetChannel): boolean {
    const origin = req.headers.origin;
    // Same-origin embeds (e.g. a help page served next to the API) send no
    // Origin header on GET requests. Browsers always send Origin on
    // cross-origin calls, so a missing header cannot be a cross-origin
    // browser request — allow it without CORS headers.
    if (origin === undefined) {
      return true;
    }
    if (!originAllowed(origin, channel.allowedOrigins) || typeof origin !== 'string') {
      return false;
    }
    setCorsHeaders(res, origin);
    return true;
  }

  async function channelForPublicKey(
    res: Response,
    publicKey: unknown,
  ): Promise<ResolvedWidgetChannel | null> {
    if (typeof publicKey !== 'string' || !PUBLIC_KEY_PATTERN.test(publicKey)) {
      widgetError(res, 400, 'invalid_input', 'A valid widget public key is required.');
      return null;
    }
    const channel = await deps.resolveChannel(publicKey);
    if (!channel) {
      widgetError(res, 404, 'not_found', 'Unknown widget key.');
      return null;
    }
    return channel;
  }

  async function requireSession(req: WidgetRequest, res: Response): Promise<WidgetSessionClaims | null> {
    const token = bearerToken(req);
    if (!token) {
      widgetError(res, 401, 'unauthorized', 'A widget session token is required.');
      return null;
    }
    const claims = deps.verifySessionToken(token);
    if (!claims || !claims.publicKey) {
      widgetError(res, 401, 'unauthorized', 'Widget session token is invalid or expired.');
      return null;
    }
    const channel = await deps.resolveChannel(claims.publicKey);
    if (!channel || channel.tenantId !== claims.tenantId) {
      widgetError(res, 401, 'unauthorized', 'Widget session token is invalid.');
      return null;
    }
    if (!corsFor(res, req, channel)) {
      widgetError(res, 403, 'origin_forbidden', 'Origin is not allowed for this widget.');
      return null;
    }
    req.widgetClaims = claims;
    return claims;
  }

  // CORS preflight carries no body or auth headers, so the widget passes its
  // public key as a ?key= query parameter on every call, including OPTIONS.
  router.options('/*', ah(async (req: WidgetRequest, res) => {
    const key = req.query.key;
    const channel = await channelForPublicKey(res, typeof key === 'string' ? key : undefined);
    if (!channel) {
      return;
    }
    const origin = req.headers.origin;
    if (!originAllowed(origin, channel.allowedOrigins) || typeof origin !== 'string') {
      widgetError(res, 403, 'origin_forbidden', 'Origin is not allowed for this widget.');
      return;
    }
    setCorsHeaders(res, origin);
    res.status(204).end();
  }));

  router.post('/sessions', express.json({ limit: '16kb' }), ah(async (req: WidgetRequest, res) => {
    const parsed = SessionRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      widgetError(res, 400, 'invalid_input', 'Body must be { publicKey, sessionId, identityToken? }.');
      return;
    }
    const channel = await channelForPublicKey(res, parsed.data.publicKey);
    if (!channel) {
      return;
    }
    if (!corsFor(res, req, channel)) {
      widgetError(res, 403, 'origin_forbidden', 'Origin is not allowed for this widget.');
      return;
    }
    const ip = clientIp(req);
    const decision = counters.hit(`widget:sessions:${ip}`, 5, 60_000);
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      widgetError(res, 429, 'rate_limited', 'Too many sessions. Try again later.');
      return;
    }

    let verified = false;
    let identity: VerifiedIdentity | null = null;
    if (parsed.data.identityToken !== undefined) {
      identity = await deps.verifyIdentity(
        parsed.data.identityToken,
        parsed.data.publicKey,
        channel,
      );
      verified = identity !== null;
    }

    const session = deps.createSessionToken({
      tenantId: channel.tenantId,
      sessionId: parsed.data.sessionId,
      verified,
      publicKey: parsed.data.publicKey,
      ...(identity === null ? {} : {
        customerRef: identity.customerRef,
        ...(identity.email === undefined ? {} : { email: identity.email }),
      }),
    });
    res.json({
      sessionToken: session.token,
      expiresAt: session.expiresAt,
      verified,
      widget: {
        title: channel.settings.widget_title ?? null,
        welcomeMessage: channel.settings.widget_welcome_message ?? null,
        themeColor: channel.settings.widget_theme_color ?? null,
      },
    });
  }));

  router.post('/messages', express.json({ limit: '64kb' }), ah(async (req: WidgetRequest, res) => {
    const claims = await requireSession(req, res);
    if (!claims) {
      return;
    }
    const parsed = MessageRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      widgetError(res, 400, 'invalid_input', 'Body must be { text } with 1-4000 characters.');
      return;
    }
    const text = cleanMessageText(parsed.data.text);
    if (text === null) {
      widgetError(res, 400, 'invalid_input', 'Message text must be 1-4000 characters after trimming.');
      return;
    }

    const ip = clientIp(req);
    const tenantId = claims.tenantId;
    for (const [key, limit] of [
      [`widget:msg:${tenantId}:${claims.sessionId}`, 20],
      [`widget:ip:${tenantId}:${ip}`, 60],
    ] as const) {
      const decision = counters.hit(key, limit, 60 * 60 * 1000);
      if (!decision.allowed) {
        res.setHeader('Retry-After', String(decision.retryAfterSeconds));
        widgetError(res, 429, 'rate_limited', 'Too many messages. Try again later.');
        return;
      }
    }

    let ticket = await deps.findTicket(tenantId, claims.sessionId);
    if (!ticket) {
      try {
        ticket = await deps.createTicket({
          tenantId,
          channel: 'widget',
          customerRef: claims.verified && claims.customerRef
            ? claims.customerRef
            : `anon:${claims.sessionId}`,
          customerEmail: claims.verified && claims.email
            ? claims.email
            : `anon-${claims.sessionId}@widget.invalid`,
          subject: text.slice(0, 120),
          externalThreadId: claims.sessionId,
          identityVerified: claims.verified,
        });
      } catch (error) {
        // A concurrent first message can win the unique
        // (tenant, channel, external_thread_id) race — reuse its ticket.
        if ((error as { code?: string }).code !== '23505') {
          throw error;
        }
        ticket = await deps.findTicket(tenantId, claims.sessionId);
        if (!ticket) {
          throw error;
        }
      }
    }
    await deps.appendMessage({
      tenantId,
      ticketId: ticket.id,
      role: 'customer',
      body: text,
      direction: 'inbound',
      metadata: { sessionId: claims.sessionId, channel: 'widget' },
    });
    // Draft workspaces do not run the agent for real customers: the message
    // is still ticketed for a human, and the visitor gets a polite notice.
    if ((await deps.launchStatus(tenantId)) === 'draft') {
      const outbound = await deps.createOutbound({
        tenantId,
        ticketId: ticket.id,
        channel: 'widget',
        body: "Thanks for reaching out — our AI assistant isn't available yet, but we've logged your message and a member of the team will reply soon.",
        status: 'approved',
      });
      await deps.enqueueSend(tenantId, outbound.id);
    } else {
      await deps.enqueueRun(tenantId, ticket.id);
    }
    res.json({ ok: true, ticketId: ticket.id });
  }));

  router.get('/messages', ah(async (req: WidgetRequest, res) => {
    const claims = await requireSession(req, res);
    if (!claims) {
      return;
    }
    const query = PollQuerySchema.safeParse(req.query);
    if (!query.success) {
      widgetError(res, 400, 'invalid_input', 'Query must be { after?: uuid }.');
      return;
    }
    const ticket = await deps.findTicket(claims.tenantId, claims.sessionId);
    if (!ticket) {
      res.json({ messages: [], state: 'idle' });
      return;
    }
    const [messages, state] = await Promise.all([
      deps.listSent(claims.tenantId, ticket.id, query.data.after),
      deps.ticketState(claims.tenantId, ticket.id),
    ]);
    const widgetState = state?.status === 'handed_off'
      ? 'handed_off'
      : state?.agentBusy
        ? 'thinking'
        : 'idle';
    res.json({ messages, state: widgetState });
  }));

  return router;
}

export function defaultWidgetDeps(): WidgetDeps {
  return {
    resolveChannel: publicKey => resolveWidgetChannel(publicKey),
    createSessionToken: claims => createWidgetSessionToken(claims),
    verifySessionToken: token => verifyWidgetSessionToken(token),
    verifyIdentity: async (identityToken, publicKey, channel) => {
      if (!channel.secretEnc) {
        return null;
      }
      return verifyIdentityToken(identityToken, publicKey, channel.secretEnc);
    },
    findTicket: (tenantId, sessionId) => findTicketByThread(tenantId, 'widget', sessionId),
    createTicket: input => createTicket(input),
    appendMessage: input => appendMessage(input),
    enqueueRun: (tenantId, ticketId) =>
      enqueueJob(tenantId, 'run_ticket', { reason: 'widget_message' }, ticketId),
    launchStatus: tenantId => getTenantLaunchStatus(tenantId),
    createOutbound: input => createOutboundMessage(input),
    enqueueSend: (tenantId, outboundId) =>
      enqueueJob(tenantId, 'send_message', { outboundMessageId: outboundId }, null),
    listSent: (tenantId, ticketId, afterId) =>
      listSentOutboundForTicket(tenantId, ticketId, afterId),
    ticketState: (tenantId, ticketId) => getWidgetTicketState(tenantId, ticketId),
  };
}

export function mountWidgetRoutes(app: express.Express, deps: WidgetDeps = defaultWidgetDeps()): void {
  app.use('/v1/widget', createWidgetRouter(deps));
}
