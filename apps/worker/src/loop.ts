import type { ClaimedJob } from '@support-agent/db';

export type JobOutcome = 'done' | 'requeued';

export interface JobHandlers {
  runTicket(job: ClaimedJob): Promise<JobOutcome>;
  sendMessage(job: ClaimedJob): Promise<JobOutcome>;
  ingestDocs(job: ClaimedJob): Promise<JobOutcome>;
}

export interface WorkerLoopDeps {
  claimNextJob(workerId: string): Promise<ClaimedJob | null>;
  finishJob(
    tenantId: string,
    jobId: string,
    outcome: 'done' | 'failed',
    error?: string,
  ): Promise<void>;
  requeueJob(
    tenantId: string,
    jobId: string,
    runAfter: Date,
    error?: string,
  ): Promise<void>;
  handlers: JobHandlers;
  workerId: string;
  concurrency?: number;
  pollIntervalMs?: number;
  backoffMs?: readonly number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: Record<string, unknown>) => void;
}

export interface WorkerHandle {
  stop(): Promise<void>;
  readonly workerId: string;
}

const DEFAULT_BACKOFF_MS = [30_000, 120_000, 600_000] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function startWorker(deps: WorkerLoopDeps): WorkerHandle {
  const workerId = deps.workerId;
  const concurrency = deps.concurrency ?? 2;
  const pollIntervalMs = deps.pollIntervalMs ?? 1_000;
  const backoffMs = deps.backoffMs ?? DEFAULT_BACKOFF_MS;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? defaultSleep;
  const log = deps.log ?? (() => undefined);

  let stopped = false;
  const inFlight = new Set<Promise<void>>();

  function backoffFor(attempts: number): number {
    const index = Math.min(Math.max(attempts - 1, 0), backoffMs.length - 1);
    return backoffMs[index] ?? backoffMs[backoffMs.length - 1] ?? 600_000;
  }

  async function dispatch(job: ClaimedJob): Promise<void> {
    const startedAt = now();
    let outcome: JobOutcome;
    try {
      if (job.kind === 'run_ticket') {
        outcome = await deps.handlers.runTicket(job);
      } else if (job.kind === 'send_message') {
        outcome = await deps.handlers.sendMessage(job);
      } else {
        outcome = await deps.handlers.ingestDocs(job);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message.slice(0, 300) : 'unknown_error';
      log({
        event: 'job_failed',
        jobId: job.jobId,
        tenantId: job.tenantId,
        kind: job.kind,
        attempts: job.attempts,
        error: message,
      });
      if (job.attempts >= job.maxAttempts) {
        await deps.finishJob(job.tenantId, job.jobId, 'failed', message);
      } else {
        await deps.requeueJob(
          job.tenantId,
          job.jobId,
          new Date(now() + backoffFor(job.attempts)),
          message,
        );
      }
      return;
    }
    if (outcome === 'requeued') {
      return;
    }
    await deps.finishJob(job.tenantId, job.jobId, 'done');
    log({
      event: 'job_done',
      jobId: job.jobId,
      tenantId: job.tenantId,
      kind: job.kind,
      durationMs: Math.max(0, now() - startedAt),
    });
  }

  async function slot(): Promise<void> {
    while (!stopped) {
      let job: ClaimedJob | null = null;
      try {
        job = await deps.claimNextJob(workerId);
      } catch (error: unknown) {
        log({
          event: 'claim_error',
          workerId,
          error: error instanceof Error ? error.message.slice(0, 200) : 'unknown',
        });
        await sleep(pollIntervalMs);
        continue;
      }
      if (job === null) {
        await sleep(pollIntervalMs);
        continue;
      }
      log({
        event: 'job_claimed',
        jobId: job.jobId,
        tenantId: job.tenantId,
        kind: job.kind,
        attempts: job.attempts,
      });
      const task = dispatch(job).finally(() => {
        inFlight.delete(task);
      });
      inFlight.add(task);
      await task;
    }
  }

  const slots = Array.from({ length: Math.max(1, concurrency) }, () => slot());

  return {
    workerId,
    async stop() {
      stopped = true;
      // Wait for in-flight jobs to finish; their handlers call finishJob or
      // requeueJob themselves. Jobs still 'running' after a crash are
      // reclaimed by the stale-lock path in app.claim_next_job (5 minutes).
      await Promise.all([...inFlight]);
      await Promise.all(slots);
    },
  };
}
