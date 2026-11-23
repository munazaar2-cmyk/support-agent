import express, { type ErrorRequestHandler, type Express } from 'express';
import { createLogger } from '@support-agent/core';
import { checkConnection } from '@support-agent/db';
import { pinoHttp } from 'pino-http';

const logger = createLogger('api');

const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  logger.error(err, 'unhandled error');
  res.status(500).json({ error: 'internal server error' });
};

export { errorHandler };

export function createApp(): Express {
  const app = express();

  app.use(pinoHttp({ logger }));
  app.use(express.json());

  app.use((req, res, next) => {
    const id =
      (typeof req.headers['x-request-id'] === 'string'
        ? req.headers['x-request-id']
        : undefined) ?? crypto.randomUUID();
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

  app.use((_req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  app.use(errorHandler);

  return app;
}
