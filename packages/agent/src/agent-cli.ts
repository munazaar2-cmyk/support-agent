import { z } from 'zod';
import {
  createSupportToolRegistry,
  FakeEmbedder,
  GeminiEmbedder,
  loadDbCliEnv,
  resetPool,
} from '@support-agent/db';
import { ToolExecutionError } from '@support-agent/core';
import {
  FakeAccountProvider,
  FakeExecutor,
  type Executor,
  type ExecutorInput,
  type ExecutorResult,
} from '@support-agent/executors';
import { GeminiModelClient, FakeModelClient } from './model-client.ts';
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
  const env = loadDbCliEnv();
  const modelClient = args.live
    ? new GeminiModelClient(
      z.string().min(1).parse(env.GEMINI_API_KEY),
      z.string().trim().min(1).parse(env.GEMINI_MODEL),
    )
    : new FakeModelClient('fake-model', [createDemoDecision()]);
  const embedder = args.live
    ? new GeminiEmbedder({
      apiKey: z.string().min(1).parse(env.GEMINI_API_KEY),
      model: z.string().trim().min(1).parse(env.GEMINI_EMBEDDING_MODEL),
    })
    : new FakeEmbedder();
  const accountProvider = args.live
    ? new FakeAccountProvider()
    : new FakeAccountProvider({
    sample_customer: {
      planName: 'monthly',
      amountPaidCents: 5000,
      daysSincePayment: 3,
      usageLevel: 'low',
      priorRefundCount: 0,
      subscriptionStatus: 'active',
      retentionOfferState: 'none',
    },
  });
  const toolRegistry = createSupportToolRegistry({
    accountProvider,
    embedder,
    executor: args.live ? unavailableExecutor() : new FakeExecutor(),
  });

  try {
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
    console.log(JSON.stringify(result, null, 2));
    if (args.live) {
      console.log('Live Gemini only; account lookup and action execution remain fail-closed local adapters.');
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
