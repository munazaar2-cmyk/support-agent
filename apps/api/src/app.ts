import express, { type ErrorRequestHandler, type Express } from 'express';
import { createLogger } from '@support-agent/core';
import { checkConnection } from '@support-agent/db';
import { createMcpRouter, type McpDeps } from '@support-agent/mcp';
import { pinoHttp } from 'pino-http';
import { defaultV1Deps, mountV1Routes, type V1Deps } from './tool-api.ts';

const logger = createLogger('api');

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  logger.error(err, 'unhandled error');
  res.status(500).json({ error: 'internal server error' });
};

export { errorHandler };

export interface AppDeps {
  v1Deps?: V1Deps;
  mcpDeps?: McpDeps;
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
  mountV1Routes(app, apiDeps);
  app.use('/mcp', createMcpRouter(deps.mcpDeps ?? {
    authenticate: apiDeps.authenticate,
    registryFor: apiDeps.registryFor,
  }));

  app.use(express.json());

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use(errorHandler);

  return app;
}
