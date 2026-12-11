import { randomUUID } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  createLogger,
  type PublicToolInfo,
  type ToolCallContext,
  type ToolCallResult,
} from '@support-agent/core';
import type { ApiKeyAuth } from '@support-agent/db';

const logger = createLogger('mcp');

const DEFAULT_SESSION_TTL_MS = 30 * 60_000;
const DEFAULT_MAX_SESSIONS_PER_KEY = 5;
const DEFAULT_MAX_SESSIONS_TOTAL = 500;
const SWEEP_INTERVAL_MS = 60_000;

export interface McpToolRegistry {
  list(): readonly PublicToolInfo[];
  call(context: ToolCallContext, name: string, input: unknown): Promise<ToolCallResult>;
}

export interface McpDeps {
  authenticate(rawKey: string | undefined): Promise<ApiKeyAuth | null>;
  registryFor(tenantId: string): McpToolRegistry;
  now?: () => number;
  sessionTtlMs?: number;
  maxSessionsPerKey?: number;
  maxSessionsTotal?: number;
  serverInfo?: { name: string; version: string };
}

interface McpSession {
  id: string;
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  rawKey: string;
  keyId: string;
  tenantId: string;
  lastSeenAt: number;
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

function toolResultToMcp(result: ToolCallResult): CallToolResult {
  if (result.status === 'success') {
    return {
      content: [{ type: 'text', text: JSON.stringify(result.data) }],
      structuredContent: result.data as Record<string, unknown>,
    };
  }
  return {
    content: [{
      type: 'text',
      text: `${result.error.code}: ${result.error.message}`,
    }],
    isError: true,
  };
}

function kindAllowsCall(auth: ApiKeyAuth, tool: PublicToolInfo): boolean {
  if (auth.kind === 'read' && tool.risk !== 'read') {
    return false;
  }
  if (tool.name === 'approve_action' && auth.kind !== 'approver') {
    return false;
  }
  return true;
}

function buildServer(
  deps: McpDeps,
  session: { rawKey: string; auth: ApiKeyAuth },
): McpServer {
  const server = new McpServer(
    deps.serverInfo ?? { name: 'support-agent-mcp', version: '0.1.0' },
  );
  const registry = deps.registryFor(session.auth.tenantId);
  const tools = registry
    .list()
    .filter(tool => session.auth.allowedTools.includes(tool.name) &&
      kindAllowsCall(session.auth, tool));

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: {
          readOnlyHint: tool.risk === 'read',
        },
      },
      async (args: unknown): Promise<CallToolResult> => {
        const freshAuth = await deps.authenticate(session.rawKey);
        if (!freshAuth) {
          return {
            content: [{ type: 'text', text: 'unauthorized: API key is revoked or expired.' }],
            isError: true,
          };
        }
        if (!freshAuth.allowedTools.includes(tool.name) ||
            !kindAllowsCall(freshAuth, tool)) {
          return {
            content: [{ type: 'text', text: 'forbidden_tool: This key cannot call that tool.' }],
            isError: true,
          };
        }
        const result = await registry.call(
          {
            tenantId: freshAuth.tenantId,
            actor: 'mcp',
            allowedTools: freshAuth.allowedTools,
            keyPrefix: freshAuth.prefix,
          },
          tool.name,
          args,
        );
        return toolResultToMcp(result);
      },
    );
  }
  return server;
}

export function createMcpRouter(deps: McpDeps): Router {
  const router = express.Router();
  const now = deps.now ?? (() => Date.now());
  const ttlMs = deps.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const maxPerKey = deps.maxSessionsPerKey ?? DEFAULT_MAX_SESSIONS_PER_KEY;
  const maxTotal = deps.maxSessionsTotal ?? DEFAULT_MAX_SESSIONS_TOTAL;
  const sessions = new Map<string, McpSession>();

  const sweep = setInterval(() => {
    const cutoff = now() - ttlMs;
    for (const [id, session] of sessions) {
      if (session.lastSeenAt < cutoff) {
        void session.transport.close();
        void session.server.close();
        sessions.delete(id);
      }
    }
  }, SWEEP_INTERVAL_MS);
  sweep.unref();

  function evictForKey(keyId: string): void {
    const mine = [...sessions.values()].filter(s => s.keyId === keyId);
    if (mine.length < maxPerKey) {
      return;
    }
    mine.sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    const oldest = mine[0];
    if (oldest) {
      sessions.delete(oldest.id);
      void oldest.transport.close();
      void oldest.server.close();
    }
  }

  async function createSession(req: Request, res: Response): Promise<void> {
    const rawKey = bearerToken(req);
    const auth = rawKey === undefined ? null : await deps.authenticate(rawKey);
    if (!auth || rawKey === undefined) {
      logger.warn({ prefix: 'unknown' }, 'MCP session auth failed');
      apiError(res, 401, 'unauthorized', 'Invalid or expired API key.');
      return;
    }
    if (sessions.size >= maxTotal) {
      apiError(res, 429, 'rate_limited', 'Too many active MCP sessions.');
      return;
    }
    evictForKey(auth.keyId);

    const sessionId = randomUUID();
    const server = buildServer(deps, { rawKey, auth });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => sessionId,
    });
    const session: McpSession = {
      id: sessionId,
      server,
      transport,
      rawKey,
      keyId: auth.keyId,
      tenantId: auth.tenantId,
      lastSeenAt: now(),
    };
    transport.onclose = () => {
      sessions.delete(sessionId);
    };
    await server.connect(transport);
    sessions.set(sessionId, session);
    await transport.handleRequest(req, res, req.body);
  }

  router.use(express.json({ limit: '256kb' }));

  router.use((req: Request, res: Response, next) => {
    const sessionId = req.headers['mcp-session-id'];
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      createSession(req, res).catch(error => next(error));
      return;
    }
    const session = sessions.get(sessionId);
    if (!session) {
      apiError(res, 404, 'not_found', 'Unknown or expired MCP session.');
      return;
    }
    session.lastSeenAt = now();
    session.transport.handleRequest(req, res, req.method === 'POST' ? req.body : undefined)
      .catch(error => next(error));
  });

  return router;
}
