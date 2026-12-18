import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });

import { randomUUID } from 'node:crypto';
import {
  GeminiEmbedder,
  FakeEmbedder,
  claimNextJob,
  createSupportToolRegistry,
  DbAccountProvider,
  finishJob,
  ingestPublicUrls,
  requeueJob,
  resetPool,
  type Embedder,
} from '@support-agent/db';
import {
  FakeModelClient,
  GeminiModelClient,
  runAgent,
  type ModelClient,
} from '@support-agent/agent';
import {
  createLogger,
  ToolExecutionError,
  loadEnv,
} from '@support-agent/core';
import {
  FakeExecutor,
  type Executor,
  type ExecutorInput,
  type ExecutorResult,
} from '@support-agent/executors';
import { startWorker } from './loop.ts';
import {
  executeIngestDocsJob,
  executeRunTicketJob,
  executeSendMessageJob,
} from './jobs.ts';
import { createEmailSender, type MessageSender } from './senders.ts';

const logger = createLogger('worker');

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

function createModelClient(env: ReturnType<typeof loadEnv>): ModelClient {
  if (env.GEMINI_API_KEY && env.GEMINI_MODEL) {
    return new GeminiModelClient(env.GEMINI_API_KEY, env.GEMINI_MODEL);
  }
  // Without Gemini credentials the worker only knows how to hand off.
  return new FakeModelClient('fake-model', [{
    parts: [{
      type: 'text' as const,
      text: JSON.stringify({
        kind: 'handoff',
        reply: 'The support agent is not configured with a model on this worker.',
        confidence: 0,
        citations: [],
        tag: 'none',
        reason: 'model_not_configured',
      }),
    }],
    inputTokens: 0,
    outputTokens: 0,
  }]);
}

function createEmbedder(env: ReturnType<typeof loadEnv>): Embedder {
  if (env.GEMINI_API_KEY && env.GEMINI_EMBEDDING_MODEL) {
    return new GeminiEmbedder({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_EMBEDDING_MODEL,
    });
  }
  return new FakeEmbedder();
}

async function main(): Promise<void> {
  const env = loadEnv();
  const liveModel = Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL);
  const modelClient = createModelClient(env);
  const embedder = createEmbedder(env);
  const sender: MessageSender = createEmailSender(env);
  const registries = new Map<string, ReturnType<typeof createSupportToolRegistry>>();
  const registryFor = (tenantId: string) => {
    let registry = registries.get(tenantId);
    if (!registry) {
      registry = createSupportToolRegistry({
        accountProvider: new DbAccountProvider({ tenantId }),
        // EXECUTOR_MODE=fake forces the simulated executor (demos/tests);
        // otherwise live-model runs get unavailableExecutor since no real
        // account integrations exist yet.
        executor:
          env.EXECUTOR_MODE === 'fake' || !liveModel ? new FakeExecutor() : unavailableExecutor(),
        embedder,
      });
      registries.set(tenantId, registry);
    }
    return registry;
  };

  const workerId = `worker-${randomUUID().slice(0, 8)}`;
  const concurrency = Number(process.env.WORKER_CONCURRENCY ?? '2');
  const worker = startWorker({
    workerId,
    concurrency: Number.isFinite(concurrency) && concurrency > 0 ? concurrency : 2,
    pollIntervalMs: (() => {
      const parsed = Number(process.env.WORKER_POLL_INTERVAL_MS ?? '1000');
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
    })(),
    claimNextJob,
    finishJob,
    requeueJob,
    log: event => logger.info(event, 'worker event'),
    handlers: {
      runTicket: job => executeRunTicketJob({
        runAgentFn: async ({ ticketId }) => runAgent({
          ticketId,
          modelClient,
          async invokeTool({ tenantId: toolTenant, name, input, allowProposal }) {
            return registryFor(toolTenant).call({
              tenantId: toolTenant,
              actor: 'agent',
              allowedTools: allowProposal
                ? [
                  'get_account_status',
                  'get_policy',
                  'search_docs',
                  'list_tickets',
                  'propose_action',
                ]
                : ['get_account_status', 'get_policy', 'search_docs', 'list_tickets'],
            }, name, input);
          },
        }),
      }, job),
      sendMessage: job => executeSendMessageJob({ sender }, job),
      ingestDocs: job => executeIngestDocsJob({
        ingest: input => ingestPublicUrls({ ...input, embedder }),
      }, job),
    },
  });

  logger.info(
    { workerId, concurrency, liveModel, emailConfigured: Boolean(env.POSTMARK_SERVER_TOKEN) },
    'worker started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal, workerId }, 'worker shutting down');
    await worker.stop();
    await resetPool();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((error: unknown) => {
  logger.error({ err: error }, 'worker failed to start');
  process.exitCode = 1;
});
