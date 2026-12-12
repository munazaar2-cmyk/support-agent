import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler, type Express } from 'express';
import { createLogger } from '@support-agent/core';
import { checkConnection } from '@support-agent/db';
import { createMcpRouter, type McpDeps } from '@support-agent/mcp';
import { pinoHttp } from 'pino-http';
import { defaultV1Deps, mountV1Routes, type V1Deps } from './tool-api.ts';
import { defaultWidgetDeps, mountWidgetRoutes, type WidgetDeps } from './widget-api.ts';
import {
  defaultInboundEmailDeps,
  mountInboundEmailRoutes,
  type InboundEmailDeps,
} from './inbound-email.ts';

const logger = createLogger('api');

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  logger.error(err, 'unhandled error');
  res.status(500).json({ error: 'internal server error' });
};

export { errorHandler };

export interface AppDeps {
  v1Deps?: V1Deps;
  mcpDeps?: McpDeps;
  widgetDeps?: WidgetDeps;
  inboundEmailDeps?: InboundEmailDeps;
}

export function createApp(deps: AppDeps = {}): Express {
  const app = express();

  app.use(pinoHttp({ logger }));

  app.use((req, res, next) => {
    const id =
      (typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : undefined) ??
      crypto.randomUUID();
    res.setHeader('X-Request-Id', id);
    next();
  });

  app.get('/health', async (_req, res) => {
    const version = (process.env.npm_package_version as string | undefined) ?? '0.1.0';
    let database = false;
    try {
      database = await checkConnection();
    } catch {
      database = false;
    }
    const status = database ? 'ok' : 'degraded';
    res.status(database ? 200 : 503).json({ status, version, database });
  });

  const apiDeps = deps.v1Deps ?? defaultV1Deps();
  // Channel intake routers mount before /v1 so the API-key auth middleware
  // does not intercept unauthenticated widget/email traffic.
  mountWidgetRoutes(app, deps.widgetDeps ?? defaultWidgetDeps());
  mountInboundEmailRoutes(app, deps.inboundEmailDeps ?? defaultInboundEmailDeps());
  mountV1Routes(app, apiDeps);
  app.use('/mcp', createMcpRouter(deps.mcpDeps ?? {
    authenticate: apiDeps.authenticate,
    registryFor: apiDeps.registryFor,
  }));

  app.use(express.json());

  const widgetBundle = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../widget/dist/widget.js',
  );
  app.get('/widget.js', (_req, res) => {
    if (!existsSync(widgetBundle)) {
      res.status(404).json({ error: 'widget bundle not built' });
      return;
    }
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.sendFile(widgetBundle);
  });

  // Minimal widget host page for local testing/e2e: serves an HTML page that
  // loads /widget.js with the key from ?key=. Same-origin, so the page origin
  // is the API origin — add it to the tenant's allowed origins to use it.
  app.get('/widget-demo', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html><head><meta charset="utf-8"><title>Widget demo</title></head>
<body style="font-family:system-ui;margin:2rem">
<h1>Widget demo</h1>
<p>Use the bubble in the corner to chat with the support agent.</p>
<script>
  const key = new URLSearchParams(location.search).get('key') || '';
  const s = document.createElement('script');
  s.src = '/widget.js';
  s.dataset.key = key;
  document.body.appendChild(s);
</script>
</body></html>`);
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use(errorHandler);

  return app;
}
