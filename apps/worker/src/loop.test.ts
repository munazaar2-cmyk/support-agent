import { describe, expect, it, vi } from 'vitest';
import type { ClaimedJob } from '@support-agent/db';
import { startWorker, type JobOutcome } from './loop.ts';

function claimed(overrides: Partial<ClaimedJob> = {}): ClaimedJob {
  return {
    jobId: 'job-1',
    tenantId: '11111111-1111-4111-8111-111111111111',
    ticketId: '33333333-3333-4333-8333-333333333333',
    kind: 'run_ticket',
    payload: {},
    attempts: 1,
    maxAttempts: 3,
    ...overrides,
  };
}

interface Harness {
  claimNextJob: ReturnType<typeof vi.fn>;
  finishJob: ReturnType<typeof vi.fn>;
  requeueJob: ReturnType<typeof vi.fn>;
  handlers: {
    runTicket: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
    ingestDocs: ReturnType<typeof vi.fn>;
  };
}

function buildHarness(jobs: ClaimedJob[], handlerResults: Partial<Record<string, JobOutcome | Error>> = {}): Harness {
  const queue = [...jobs];
  const claimNextJob = vi.fn(async () => queue.shift() ?? null);
  const finishJob = vi.fn(async () => undefined);
  const requeueJob = vi.fn(async () => undefined);
  const make = (kind: string) => vi.fn(async () => {
    const result = handlerResults[kind];
    if (result instanceof Error) {
      throw result;
    }
    return result ?? 'done';
  });
  return {
    claimNextJob,
    finishJob,
    requeueJob,
    handlers: {
      runTicket: make('run_ticket'),
      sendMessage: make('send_message'),
      ingestDocs: make('ingest_docs'),
    },
  };
}

async function runOnce(h: Harness, workerId = 'w1'): Promise<ReturnType<typeof startWorker>> {
  const handle = startWorker({
    claimNextJob: h.claimNextJob,
    finishJob: h.finishJob,
    requeueJob: h.requeueJob,
    handlers: h.handlers,
    workerId,
    concurrency: 1,
    pollIntervalMs: 1,
    sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 5))),
  });
  // Wait until the queue drains and one empty poll happens.
  await vi.waitFor(() => {
    expect(h.claimNextJob.mock.calls.length).toBeGreaterThanOrEqual(2);
  }, { timeout: 2_000 });
  await handle.stop();
  return handle;
}

describe('startWorker', () => {
  it('claims and finishes a successful job', async () => {
    const h = buildHarness([claimed()]);
    const handle = await runOnce(h);
    expect(handle.workerId).toBe('w1');
    expect(h.handlers.runTicket).toHaveBeenCalledTimes(1);
    expect(h.finishJob).toHaveBeenCalledWith(
      claimed().tenantId, 'job-1', 'done',
    );
  });

  it('routes each job kind to its handler', async () => {
    const h = buildHarness([
      claimed({ jobId: 'j1', kind: 'run_ticket' }),
      claimed({ jobId: 'j2', kind: 'send_message', ticketId: null }),
      claimed({ jobId: 'j3', kind: 'ingest_docs', ticketId: null }),
    ]);
    await runOnce(h);
    expect(h.handlers.runTicket).toHaveBeenCalledTimes(1);
    expect(h.handlers.sendMessage).toHaveBeenCalledTimes(1);
    expect(h.handlers.ingestDocs).toHaveBeenCalledTimes(1);
    expect(h.finishJob).toHaveBeenCalledTimes(3);
  });

  it('requeues a failed job with backoff below max attempts', async () => {
    const h = buildHarness([claimed({ attempts: 1, maxAttempts: 3 })], {
      run_ticket: new Error('transient boom'),
    });
    await runOnce(h);
    expect(h.finishJob).not.toHaveBeenCalled();
    expect(h.requeueJob).toHaveBeenCalledWith(
      claimed().tenantId,
      'job-1',
      expect.any(Date),
      expect.stringContaining('transient boom'),
    );
    const runAfter = h.requeueJob.mock.calls[0]?.[2] as Date;
    expect(runAfter.getTime()).toBeGreaterThan(Date.now());
  });

  it('marks the job failed once attempts are exhausted', async () => {
    const h = buildHarness([claimed({ attempts: 3, maxAttempts: 3 })], {
      run_ticket: new Error('permanent'),
    });
    await runOnce(h);
    expect(h.requeueJob).not.toHaveBeenCalled();
    expect(h.finishJob).toHaveBeenCalledWith(
      claimed().tenantId, 'job-1', 'failed', expect.stringContaining('permanent'),
    );
  });

  it('does not finish a job the handler requeued itself', async () => {
    const h = buildHarness([claimed()], { run_ticket: 'requeued' });
    await runOnce(h);
    expect(h.finishJob).not.toHaveBeenCalled();
    expect(h.requeueJob).not.toHaveBeenCalled();
  });

  it('keeps claiming after a claim error', async () => {
    const queue = [claimed()];
    let calls = 0;
    const claimNextJob = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('db down');
      }
      return queue.shift() ?? null;
    });
    const finishJob = vi.fn(async () => undefined);
    const handle = startWorker({
      claimNextJob,
      finishJob,
      requeueJob: vi.fn(async () => undefined),
      handlers: {
        runTicket: vi.fn(async () => 'done' as JobOutcome),
        sendMessage: vi.fn(async () => 'done' as JobOutcome),
        ingestDocs: vi.fn(async () => 'done' as JobOutcome),
      },
      workerId: 'w2',
      concurrency: 1,
      pollIntervalMs: 1,
      sleep: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, Math.min(ms, 5))),
    });
    await vi.waitFor(() => {
      expect(finishJob).toHaveBeenCalled();
    }, { timeout: 2_000 });
    await handle.stop();
    expect(finishJob).toHaveBeenCalledTimes(1);
  });
});
