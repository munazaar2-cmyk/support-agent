import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createApp, errorHandler } from './app.ts';

import type * as DbModule from '@support-agent/db';

vi.mock('@support-agent/db', async importOriginal => {
  const actual = await importOriginal<typeof DbModule>();
  return {
    ...actual,
    checkConnection: vi.fn(),
    pool: { end: vi.fn() },
  };
});

import { checkConnection } from '@support-agent/db';

const mockedCheckConnection = checkConnection as ReturnType<typeof vi.fn>;

function buildApp() {
  mockedCheckConnection.mockReset();
  return createApp();
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('PORT', '3333');
  vi.stubEnv('LOG_LEVEL', 'silent');
  vi.stubEnv('DATABASE_URL', 'postgresql://localhost:5432/test');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /health', () => {
  it('returns 200 when the database is reachable', async () => {
    const app = buildApp();
    mockedCheckConnection.mockResolvedValue(true);
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', database: true });
    expect(typeof res.body.version).toBe('string');
  });

  it('returns 503 when the database is down', async () => {
    const app = buildApp();
    mockedCheckConnection.mockResolvedValue(false);
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', database: false });
  });

  it('does not expose database errors in the health response', async () => {
    const app = buildApp();
    mockedCheckConnection.mockRejectedValue(new Error('database connection details'));
    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'degraded', database: false });
    expect(res.body).not.toHaveProperty('dbError');
    expect(JSON.stringify(res.body)).not.toContain('database connection details');
  });
});

describe('request id middleware', () => {
  it('sets an X-Request-Id header on every response', async () => {
    const app = buildApp();
    mockedCheckConnection.mockResolvedValue(true);
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(typeof res.headers['x-request-id']).toBe('string');
    expect(res.headers['x-request-id']!.length).toBeGreaterThan(0);
  });
});

describe('404 handler', () => {
  it('returns 404 JSON for unknown routes', async () => {
    const app = buildApp();
    mockedCheckConnection.mockResolvedValue(true);
    const res = await request(app).get('/no-such-route');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not found' });
  });
});

describe('error handler', () => {
  it('returns 500 JSON and never leaks internals', async () => {
    const app = express();
    app.get('/__test_throw', () => {
      throw new Error('boom');
    });
    app.use(errorHandler);
    const res = await request(app).get('/__test_throw');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'internal server error' });
    expect(res.body).not.toHaveProperty('stack');
    expect(res.body).not.toHaveProperty('message');
  });
});
