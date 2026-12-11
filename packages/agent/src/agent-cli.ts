import { z } from 'zod';
import {
  createSupportToolRegistry,
  DbAccountProvider,
  FakeEmbedder,
  GeminiEmbedder,
  loadAgentTicket,
  loadDbCliEnv,
  resetPool,
} from '@support-agent/db';
import { ToolExecutionError } from '@support-agent/core';
import {
  FakeExecutor,
  type Executor,
  type ExecutorInput,
  type ExecutorResult,
} from '@support-agent/executors';
import { GeminiModelClient, FakeModelClient } from './model-client.ts';
import { createDevelopmentAccountProvider } from './development-fixtures.ts';
import { parseAgentCliEnv } from './agent-cli-env.ts';
import { runAgent } from './runner.ts';

const ArgumentsSchema = z.object({
  ticketId: z.string().uuid(),
  live: z.boolean(),
}).strict();
function parseArguments(args: readonly string[]) {
  let ticketId: string | undefined;
  let live = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--ticket' && ticketId === undefined) {
      ticketId = args[index + 1];
      index += 1;
    } else if (arg === '--live' && !live) {
      live = true;
    } else {
      throw new Error('Usage: pnpm agent:run --ticket <uuid> [--live]');
    }
  }
  return ArgumentsSchema.parse({ ticketId, live });
}

function createDemoDecision() {
  return {
    parts: [{
      type: 'text' as const,
      text: JSON.stringify({
        kind: 'handoff',
        reply: 'This example run is using the fake model; a support specialist should review the ticket.',
        confidence: 1,
        citations: [],
        tag: 'none',
        reason: 'fake_model_demo',
      }),
    }],
    inputTokens: 0,
    outputTokens: 0,
  };
}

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

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  try {
    const env = loadDbCliEnv();
    const cliEnv = parseAgentCliEnv(env, args.live);
    const liveConfig = cliEnv.live ? cliEnv : null;
    const ticket = await loadAgentTicket(args.ticketId);
    if (!ticket) {
      throw new Error('Ticket was not found or is not accessible.');
    }
    const modelClient = liveConfig
      ? new GeminiModelClient(liveConfig.GEMINI_API_KEY, liveConfig.GEMINI_MODEL)
      : new FakeModelClient('fake-model', [createDemoDecision()]);
    const embedder = liveConfig
      ? new GeminiEmbedder({
        apiKey: liveConfig.GEMINI_API_KEY,
        model: liveConfig.GEMINI_EMBEDDING_MODEL,
      })
      : new FakeEmbedder();
    const toolRegistry = createSupportToolRegistry({
      accountProvider: liveConfig
        ? new DbAccountProvider({ tenantId: ticket.tenantId })
        : createDevelopmentAccountProvider(ticket),
      embedder,
      executor: liveConfig ? unavailableExecutor() : new FakeExecutor(),
    });
    const result = await runAgent({
      ticketId: args.ticketId,
      modelClient,
      async invokeTool({ tenantId, name, input, allowProposal }) {
        return toolRegistry.call({
          tenantId,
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
    });
    console.log(JSON.stringify({
      ...result,
      costUsd: (result.costMicroDollars / 1_000_000).toFixed(6),
    }, null, 2));
    if (result.modelUnavailable !== null) {
      const lastStatus = result.modelUnavailable.lastStatus === null
        ? ''
        : ` (last status ${result.modelUnavailable.lastStatus})`;
      console.log(
        `Model unavailable after ${result.modelUnavailable.attempts} attempts${lastStatus}. Ticket handed off.`,
      );
    }
    if (liveConfig) {
      console.log('Live Gemini; account facts come from app.customers. Live action execution is disabled.');
    }
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Agent run failed: ${message}`);
  process.exitCode = 1;
});
