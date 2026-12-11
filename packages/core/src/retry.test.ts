import { describe, expect, it } from 'vitest';
import {
  classifyGeminiError,
  RetriesExhaustedError,
  withRetry,
} from './retry.ts';

function httpError(status: number, extras: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`provider said ${status}`), { status, ...extras });
}

function networkError(code: string): Error {
  return Object.assign(new Error('socket hang up'), { code });
}

const instantSleep = async (): Promise<void> => undefined;

describe('classifyGeminiError', () => {
  it.each([
    [429, 'rate_limit'],
    [500, 'server'],
    [503, 'server'],
    [504, 'server'],
  ] as const)('classifies HTTP %i as retryable %s', (status, kind) => {
    expect(classifyGeminiError(httpError(status))).toEqual({
      retryable: true,
      status,
      kind,
    });
  });

  it.each([400, 401, 403, 404])('classifies HTTP %i as a non-retryable client error', status => {
    expect(classifyGeminiError(httpError(status))).toEqual({
      retryable: false,
      status,
      kind: 'client',
    });
  });

  it('classifies an unlisted HTTP status as unknown and non-retryable', () => {
    expect(classifyGeminiError(httpError(418))).toEqual({
      retryable: false,
      status: 418,
      kind: 'unknown',
    });
  });

  it.each(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN'])(
    'classifies network code %s as retryable',
    code => {
      expect(classifyGeminiError(networkError(code))).toEqual({
        retryable: true,
        kind: 'network',
      });
    },
  );

  it('finds a retryable network code through the cause chain', () => {
    const cause = networkError('ECONNRESET');
    const wrapped = new Error('fetch failed', { cause });
    expect(classifyGeminiError(wrapped)).toEqual({ retryable: true, kind: 'network' });
  });

  it('classifies a fetch failed TypeError as retryable', () => {
    expect(classifyGeminiError(new TypeError('fetch failed'))).toEqual({
      retryable: true,
      kind: 'network',
    });
  });

  it.each(['AbortError', 'TimeoutError'])('classifies %s as a retryable network error', name => {
    const error = new Error('timed out');
    error.name = name;
    expect(classifyGeminiError(error)).toEqual({ retryable: true, kind: 'network' });
  });

  it('does not retry an unknown error', () => {
    expect(classifyGeminiError(new Error('programming bug'))).toEqual({
      retryable: false,
      kind: 'unknown',
    });
    expect(classifyGeminiError('not an error')).toEqual({
      retryable: false,
      kind: 'unknown',
    });
  });

  it('parses a Retry-After header in seconds', () => {
    const error = httpError(503, { headers: { 'Retry-After': '2' } });
    expect(classifyGeminiError(error).retryAfterMs).toBe(2_000);
  });

  it('parses a Retry-After header as an HTTP date', () => {
    const retryAt = new Date(Date.now() + 5_000).toUTCString();
    const error = httpError(429, { headers: { 'retry-after': retryAt } });
    const retryAfterMs = classifyGeminiError(error).retryAfterMs;
    expect(retryAfterMs).toBeDefined();
    expect(retryAfterMs ?? 0).toBeGreaterThan(0);
    expect(retryAfterMs ?? 0).toBeLessThanOrEqual(5_000);
  });

  it('parses retry-after-ms and a message-body retryDelay detail', () => {
    const withMillis = httpError(503, { headers: { 'retry-after-ms': '250' } });
    expect(classifyGeminiError(withMillis).retryAfterMs).toBe(250);
    const withDetail = httpError(429, {
      message: JSON.stringify({
        error: { status: 'RESOURCE_EXHAUSTED', details: [{ retryDelay: '1.5s' }] },
      }),
    });
    expect(classifyGeminiError(withDetail).retryAfterMs).toBe(1_500);
  });
});

describe('withRetry', () => {
  it('returns the value on the first attempt without sleeping', async () => {
    let calls = 0;
    let sleeps = 0;
    const retries: number[] = [];
    const result = await withRetry(
      async attempt => {
        calls += 1;
        expect(attempt).toBe(1);
        return 'ok';
      },
      {
        sleep: async () => { sleeps += 1; },
        onRetry: info => retries.push(info.attempt),
      },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(1);
    expect(sleeps).toBe(0);
    expect(retries).toEqual([]);
  });

  it('retries a 503 once and sleeps within the base delay', async () => {
    let calls = 0;
    const delays: number[] = [];
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) {
          throw httpError(503);
        }
        return 'ok';
      },
      {
        sleep: async ms => { delays.push(ms); },
        random: () => 0.5,
      },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(2);
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeGreaterThanOrEqual(0);
    expect(delays[0]).toBeLessThanOrEqual(1_000);
  });

  it('retries two 429s with growing delays', async () => {
    let calls = 0;
    const delays: number[] = [];
    const retryInfos: Array<{ attempt: number; delayMs: number; status?: number }> = [];
    await withRetry(
      async () => {
        calls += 1;
        if (calls <= 2) {
          throw httpError(429);
        }
        return 'ok';
      },
      {
        sleep: async ms => { delays.push(ms); },
        random: () => 1,
        onRetry: info => retryInfos.push(info),
      },
    );
    expect(calls).toBe(3);
    expect(delays).toEqual([1_000, 2_000]);
    expect(delays[1]).toBeGreaterThan(delays[0] ?? 0);
    expect(retryInfos).toEqual([
      { attempt: 1, delayMs: 1_000, status: 429 },
      { attempt: 2, delayMs: 2_000, status: 429 },
    ]);
  });

  it('throws RetriesExhaustedError after three 503s without leaking the raw error', async () => {
    let calls = 0;
    let captured: unknown;
    try {
      await withRetry(
        async () => {
          calls += 1;
          throw httpError(503, { headers: { authorization: 'secret-value' } });
        },
        { sleep: instantSleep, random: () => 0.5 },
      );
    } catch (error: unknown) {
      captured = error;
    }
    expect(calls).toBe(3);
    expect(captured).toBeInstanceOf(RetriesExhaustedError);
    expect(captured).toMatchObject({
      attempts: 3,
      lastStatus: 503,
      kind: 'server',
    });
    expect((captured as Error).message).not.toContain('secret-value');
    expect((captured as Error).message).not.toContain('provider said');
  });

  it.each([400, 401, 403])('does not retry HTTP %i and rethrows the original error', async status => {
    const original = httpError(status);
    let calls = 0;
    let sleeps = 0;
    await expect(withRetry(
      async () => {
        calls += 1;
        throw original;
      },
      { sleep: async () => { sleeps += 1; } },
    )).rejects.toBe(original);
    expect(calls).toBe(1);
    expect(sleeps).toBe(0);
  });

  it('does not retry an unknown error', async () => {
    const original = new Error('programming bug');
    let calls = 0;
    await expect(withRetry(
      async () => {
        calls += 1;
        throw original;
      },
      { sleep: instantSleep },
    )).rejects.toBe(original);
    expect(calls).toBe(1);
  });

  it('honours a Retry-After of 2 seconds', async () => {
    const delays: number[] = [];
    let calls = 0;
    await expect(withRetry(
      async () => {
        calls += 1;
        throw httpError(503, { headers: { 'Retry-After': '2' } });
      },
      {
        sleep: async ms => { delays.push(ms); },
        random: () => 0,
      },
    )).rejects.toBeInstanceOf(RetriesExhaustedError);
    expect(calls).toBe(3);
    expect(delays[0]).toBeGreaterThanOrEqual(2_000);
    expect(delays[1]).toBeGreaterThanOrEqual(2_000);
  });

  it('stops retrying when Retry-After exceeds the remaining budget', async () => {
    let calls = 0;
    const delays: number[] = [];
    await expect(withRetry(
      async () => {
        calls += 1;
        throw httpError(503, { headers: { 'Retry-After': '60' } });
      },
      {
        totalBudgetMs: 30_000,
        sleep: async ms => { delays.push(ms); },
        random: () => 0,
      },
    )).rejects.toMatchObject({ attempts: 1, lastStatus: 503 });
    expect(calls).toBe(1);
    expect(delays).toEqual([]);
  });

  it('stops retrying when the total budget is exceeded', async () => {
    let current = 0;
    const delays: number[] = [];
    let calls = 0;
    await expect(withRetry(
      async () => {
        calls += 1;
        throw httpError(503);
      },
      {
        totalBudgetMs: 1_500,
        baseDelayMs: 1_000,
        random: () => 1,
        now: () => current,
        sleep: async ms => {
          delays.push(ms);
          current += ms;
        },
      },
    )).rejects.toMatchObject({ attempts: 2, lastStatus: 503 });
    expect(calls).toBe(2);
    expect(delays).toEqual([1_000]);
  });

  it('retries a network reset and an abort-by-timeout', async () => {
    for (const error of [networkError('ECONNRESET'), Object.assign(new Error('aborted'), { name: 'AbortError' })]) {
      let calls = 0;
      const result = await withRetry(
        async () => {
          calls += 1;
          if (calls === 1) {
            throw error;
          }
          return 'ok';
        },
        { sleep: instantSleep, random: () => 0.5 },
      );
      expect(result).toBe('ok');
      expect(calls).toBe(2);
    }
  });

  it('supports a custom classifier and attempt numbers', async () => {
    const attempts: number[] = [];
    const result = await withRetry(
      async attempt => {
        attempts.push(attempt);
        if (attempt === 1) {
          throw new Error('always fails');
        }
        return 'ok';
      },
      {
        classify: () => ({ retryable: true, kind: 'server' }),
        sleep: instantSleep,
        random: () => 0,
      },
    );
    expect(result).toBe('ok');
    expect(attempts).toEqual([1, 2]);
  });
});
