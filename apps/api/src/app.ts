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

  // Widget host page for demos: a help-center-looking page that loads
  // /widget.js with the key from ?key=. Same-origin, so the page origin is the
  // API origin — add it to the tenant's allowed origins to use it.
  app.get('/widget-demo', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>Acme Analytics — Help Center</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;margin:0;background:#f6f7f9;color:#111827}
  header{background:#4f46e5;color:#fff;padding:1.25rem 1.5rem}
  header h1{margin:0;font-size:1.25rem}
  header p{margin:.25rem 0 0;opacity:.85;font-size:.9rem}
  main{max-width:720px;margin:2rem auto;padding:0 1rem}
  .card{background:#fff;border:1px solid #e5e7eb;border-radius:.75rem;padding:1.25rem;margin-bottom:1rem}
  .card h2{margin:0 0 .5rem;font-size:1rem}
  .card p{margin:0;color:#4b5563;font-size:.9rem;line-height:1.5}
  .chips{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:.75rem}
  .chip{background:#eef2ff;color:#4f46e5;border:1px solid #c7d2fe;border-radius:999px;padding:.3rem .8rem;font-size:.8rem}
</style></head>
<body>
<header><h1>Acme Analytics — Help Center</h1><p>Answers powered by our AI support agent. Try the chat bubble in the corner.</p></header>
<main>
  <div class="card"><h2>Popular questions</h2><p>Click the chat bubble below and ask anything — the agent searches our docs and answers with citations.</p>
    <div class="chips"><span class="chip">How do I reset my password?</span><span class="chip">Can I get a refund?</span><span class="chip">How do I change my plan?</span><span class="chip">How do I cancel?</span></div>
  </div>
  <div class="card"><h2>Still stuck?</h2><p>Ask in the chat and a specialist can jump in if needed.</p></div>
</main>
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
