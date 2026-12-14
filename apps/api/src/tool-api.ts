import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import {
  createLogger,
  RateLimiter,
  ToolExecutionError,
  type RateLimitDecision,
} from '@support-agent/core';
import type { ToolCallResult, ToolRegistry } from '@support-agent/core';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  applyCustomerImport,
  authenticateApiKey,
  createSupportToolRegistry,
  CustomerRecordSchema,
  DbAccountProvider,
  GeminiEmbedder,
  type ApiKeyAuth,
  type Embedder,
} from '@support-agent/db';
import {
  type Executor,
  type ExecutorInput,
  type ExecutorResult,
} from '@support-agent/executors';

const logger = createLogger('api.v1');

const MAX_CUSTOMERS_PER_UPSERT = 500;

export { RateLimiter };
export type { RateLimitDecision };

export interface V1Deps {
  authenticate(rawKey: string | undefined): Promise<ApiKeyAuth | null>;
  registryFor(tenantId: string): ToolRegistry;
  upsertCustomers(tenantId: string, records: unknown): Promise<{
    inserted: number;
    updated: number;
    unchanged: number;
  }>;
  rateLimiter?: RateLimiter;
  now?: () => number;
}

interface AuthedRequest extends Request {
  apiAuth?: ApiKeyAuth;
}

function apiError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ error: { code, message } });
}

function bearerToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return undefined;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : undefined;
}

function keyPrefixForLog(rawKey: string | undefined): string {
  const match = /^sa_live_([a-z2-7]{8})_/.exec(rawKey ?? '');
  return match?.[1] ?? 'malformed';
}

function toolHttpStatus(result: ToolCallResult): { status: number; code: string } {
  if (result.status === 'success') {
    return { status: 200, code: 'ok' };
  }
  const code = result.error.code;
  if (code === 'invalid_input' || code === 'invalid_context') {
    return { status: 400, code: 'invalid_input' };
  }
  if (code === 'tool_not_found') {
    return { status: 404, code: 'not_found' };
  }
  if (code === 'ticket_not_found' || code === 'action_not_found' ||
      code === 'account_not_found' || code === 'document_not_found') {
    return { status: 404, code: 'not_found' };
  }
  if (code === 'tool_not_allowed') {
    return { status: 403, code: 'forbidden_tool' };
  }
  return { status: 500, code: 'internal' };
}

const CustomersUpsertBodySchema = z.object({
  customers: z.array(z.unknown()).min(1).max(MAX_CUSTOMERS_PER_UPSERT),
}).strict();

const jsonErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  const type = (err as { type?: string }).type;
  if (type === 'entity.parse.failed' || type === 'entity.too.large' ||
      (err as { status?: number }).status === 400) {
    apiError(res, 400, 'invalid_input', 'Request body must be valid JSON within the size limit.');
    return;
  }
  next(err);
};

async function authenticateRequest(
  deps: V1Deps,
  req: AuthedRequest,
  res: Response,
): Promise<boolean> {
  const token = bearerToken(req);
  const auth = token === undefined ? null : await deps.authenticate(token);
  if (!auth) {
    logger.warn(
      { prefix: keyPrefixForLog(token), requestId: req.headers['x-request-id'] },
      'API key authentication failed',
    );
    apiError(res, 401, 'unauthorized', 'Invalid or expired API key.');
    return false;
  }
  req.apiAuth = auth;
  return true;
}

const json256kb = express.json({ limit: '256kb' });
const json1mb = express.json({ limit: '1mb' });
const CUSTOMERS_UPSERT_PATH = /^\/customers:upsert$/;

export function createV1Router(deps: V1Deps): Router {
  const router = express.Router();
  const rateLimiter = deps.rateLimiter ?? new RateLimiter();
  const now = deps.now ?? (() => Date.now());

  // Express 4 does not catch async handler rejections — forward them to the
  // error middleware so a failure returns 500 instead of crashing/hanging.
  const ah = (
    fn: (req: AuthedRequest, res: Response) => Promise<void>,
  ): ((req: AuthedRequest, res: Response, next: NextFunction) => void) =>
    (req, res, next) => {
      fn(req, res).catch(next);
    };

  router.use((req: AuthedRequest, res, next) => {
    authenticateRequest(deps, req, res)
      .then(ok => {
        if (ok) {
          next();
        }
      })
      .catch(error => next(error));
  });

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/tools', (req: AuthedRequest, res) => {
    const auth = req.apiAuth as ApiKeyAuth;
    const registry = deps.registryFor(auth.tenantId);
    const tools = registry.list()
      .filter(tool => auth.allowedTools.includes(tool.name))
      .map(tool => ({
        name: tool.name,
        description: tool.description,
        risk: tool.risk,
        inputSchema: zodToJsonSchema(tool.inputSchema),
      }));
    res.json({ tools });
  });

  router.post('/tools/:name', json256kb, ah(async (req: AuthedRequest, res) => {
    const auth = req.apiAuth as ApiKeyAuth;
    const name = req.params.name;
    if (typeof name !== 'string' || name.length === 0) {
      apiError(res, 404, 'not_found', 'Unknown tool.');
      return;
    }
    const registry = deps.registryFor(auth.tenantId);
    const tool = registry.list().find(candidate => candidate.name === name);
    if (!tool) {
      apiError(res, 404, 'not_found', 'Unknown tool.');
      return;
    }
    if (!auth.allowedTools.includes(name)) {
      apiError(res, 403, 'forbidden_tool', 'This key cannot call that tool.');
      return;
    }
    if (auth.kind === 'read' && tool.risk !== 'read') {
      apiError(res, 403, 'forbidden_tool', 'Read keys can only call read tools.');
      return;
    }
    if (name === 'approve_action' && auth.kind !== 'approver') {
      apiError(res, 403, 'forbidden_tool', 'Only approver keys can approve actions.');
      return;
    }
    const decision = rateLimiter.hit(auth.keyId, tool.risk === 'write', now());
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      apiError(res, 429, 'rate_limited', 'Rate limit exceeded.');
      return;
    }
    const body = req.body as { input?: unknown } | undefined;
    if (body === undefined || typeof body !== 'object' || body === null || !('input' in body)) {
      apiError(res, 400, 'invalid_input', 'Body must be a JSON object with an "input" field.');
      return;
    }
    const result = await registry.call(
      {
        tenantId: auth.tenantId,
        actor: 'mcp',
        allowedTools: auth.allowedTools,
        keyPrefix: auth.prefix,
      },
      name,
      body.input,
    );
    if (result.status === 'success') {
      res.json({ data: result.data });
      return;
    }
    const mapped = toolHttpStatus(result);
    apiError(res, mapped.status, mapped.code, result.error.message);
  }));

  router.post(CUSTOMERS_UPSERT_PATH, json1mb, ah(async (req: AuthedRequest, res) => {
    const auth = req.apiAuth as ApiKeyAuth;
    if (!auth.scopes.includes('customers.write')) {
      apiError(res, 403, 'forbidden_tool', 'This key lacks the customers.write scope.');
      return;
    }
    const parsed = CustomersUpsertBodySchema.safeParse(req.body);
    if (!parsed.success) {
      apiError(res, 400, 'invalid_input', 'Body must be {"customers": [...]} with at most 500 rows.');
      return;
    }
    const records = z.array(CustomerRecordSchema).safeParse(parsed.data.customers);
    if (!records.success) {
      apiError(res, 400, 'invalid_input', 'One or more customer rows failed validation.');
      return;
    }
    const seen = new Set<string>();
    for (const record of records.data) {
      if (seen.has(record.customerRef)) {
        apiError(res, 400, 'invalid_input', 'Duplicate customer_ref in request.');
        return;
      }
      seen.add(record.customerRef);
    }
    try {
      const counts = await deps.upsertCustomers(auth.tenantId, records.data);
      res.json(counts);
    } catch (error: unknown) {
      logger.error({ err: error }, 'customers upsert failed');
      apiError(res, 500, 'internal', 'Customer upsert failed.');
    }
  }));

  router.use(jsonErrorHandler);
  return router;
}

function unavailableExecutor(): Executor {
  const unavailable = async (_input: ExecutorInput): Promise<ExecutorResult> => {
    throw new ToolExecutionError(
      'executor_unavailable',
      'No live account-action executor is configured.',
    );
  };
  return {
    resetPassword: unavailable,
    changePlan: unavailable,
    refund: unavailable,
    cancel: unavailable,
    pause: unavailable,
    applyDiscount: unavailable,
  };
}

function createEmbedder(): Embedder {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_EMBEDDING_MODEL;
  if (apiKey && model) {
    return new GeminiEmbedder({ apiKey, model });
  }
  const unavailable = async (): Promise<never> => {
    throw new Error('Embeddings are not configured on this server.');
  };
  return {
    embedDocument: unavailable,
    embedQuery: unavailable,
  };
}

export function defaultV1Deps(): V1Deps {
  const embedder = createEmbedder();
  return {
    authenticate: rawKey => authenticateApiKey(rawKey),
    registryFor: tenantId => createSupportToolRegistry({
      accountProvider: new DbAccountProvider({ tenantId }),
      executor: unavailableExecutor(),
      embedder,
    }),
    upsertCustomers: (tenantId, records) =>
      applyCustomerImport(tenantId, z.array(CustomerRecordSchema).parse(records)),
  };
}

export function mountV1Routes(app: express.Express, deps: V1Deps = defaultV1Deps()): void {
  app.use('/v1', createV1Router(deps));
}
