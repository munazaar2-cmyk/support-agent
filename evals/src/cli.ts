import { config as loadDotenv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// The eval harness only ever targets the Docker test database. Forcing
// NODE_ENV=test makes the db pool select TEST_DATABASE_URL; DATABASE_URL is
// never used for connections (assertTestDatabase still verifies the split).
Object.assign(process.env, { NODE_ENV: 'test' });
loadDotenv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../.env') });

import {
  assertTestDatabase,
  FakeEmbedder,
  GeminiEmbedder,
  resetPool,
} from '@support-agent/db';
import {
  GeminiModelClient,
  MODEL_PRICING,
  type ModelClient,
} from '@support-agent/agent';
import { loadFixtures, selectTickets } from './load.ts';
import { seedEvalTenant } from './seed.ts';
import { mockModelClientFor, runEval } from './run.ts';
import { buildReport, evalPasses, writeReports } from './report.ts';
import type { GoldenTicket } from './schema.ts';

const ArgsSchema = z.object({
  mode: z.enum(['mock', 'live']),
  limit: z.number().int().positive().optional(),
  category: z.string().min(1).optional(),
  ticketIds: z.array(z.string().min(1)).optional(),
  yes: z.boolean(),
}).strict();

export interface CliArgs {
  mode: 'mock' | 'live';
  limit?: number;
  category?: string;
  ticketIds?: string[];
  yes: boolean;
}

export function parseArgs(args: readonly string[]): CliArgs {
  let mode: 'mock' | 'live' | undefined;
  let limit: number | undefined;
  let category: string | undefined;
  const ticketIds: string[] = [];
  let yes = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--mock' && mode === undefined) {
      mode = 'mock';
    } else if (arg === '--live' && mode === undefined) {
      mode = 'live';
    } else if (arg === '--yes') {
      yes = true;
    } else if (arg === '--limit' && limit === undefined) {
      const value = Number(args[index + 1]);
      if (!Number.isInteger(value) || value <= 0) {
        throw new Error('--limit requires a positive integer.');
      }
      limit = value;
      index += 1;
    } else if (arg === '--category' && category === undefined) {
      category = args[index + 1];
      index += 1;
    } else if (arg === '--ticket') {
      const value = args[index + 1];
      if (value === undefined) {
        throw new Error('--ticket requires a ticket id.');
      }
      ticketIds.push(value);
      index += 1;
    } else {
      throw new Error(
        'Usage: pnpm eval --mock|--live [--limit N] [--category X] [--ticket ID]... [--yes]',
      );
    }
  }
  if (mode === undefined) {
    throw new Error('Choose a mode: --mock or --live.');
  }
  return ArgsSchema.parse({
    mode,
    limit,
    category,
    ticketIds: ticketIds.length > 0 ? ticketIds : undefined,
    yes,
  });
}

const LiveEnvSchema = z.object({
  GEMINI_API_KEY: z.string().trim().min(1),
  GEMINI_MODEL: z.string().trim().min(1),
  GEMINI_EMBEDDING_MODEL: z.string().trim().min(1),
});

export function requireLiveEnv(
  source: Record<string, string | undefined>,
): z.infer<typeof LiveEnvSchema> {
  const result = LiveEnvSchema.safeParse({
    GEMINI_API_KEY: source.GEMINI_API_KEY,
    GEMINI_MODEL: source.GEMINI_MODEL,
    GEMINI_EMBEDDING_MODEL: source.GEMINI_EMBEDDING_MODEL,
  });
  if (!result.success) {
    const names = [...new Set(result.error.issues.map(issue => String(issue.path[0])))].sort();
    throw new Error(`Missing required environment variable(s): ${names.join(', ')}`);
  }
  return result.data;
}

function estimateLiveCost(model: string, tickets: number): string {
  const pricing = MODEL_PRICING[model as keyof typeof MODEL_PRICING];
  if (!pricing) {
    return `unknown (no pricing entry for "${model}")`;
  }
  const assumedInput = 4000;
  const assumedOutput = 1000;
  const perTicketMicro = Math.round(
    (assumedInput * pricing.inputUsdPerMillionTokens +
      assumedOutput * pricing.outputUsdPerMillionTokens),
  );
  const totalUsd = (perTicketMicro * tickets) / 1_000_000;
  return `~$${totalUsd.toFixed(4)} max (${tickets} tickets x ~${assumedInput}in/${assumedOutput}out tokens, unverified estimate)`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  assertTestDatabase();
  const fixtures = await loadFixtures();
  const tickets = selectTickets(fixtures.tickets, args);
  if (tickets.length === 0) {
    throw new Error('No tickets selected.');
  }

  let embedder: FakeEmbedder | GeminiEmbedder;
  let modelClientFor: (ticket: GoldenTicket) => ModelClient;
  let modelName: string;

  if (args.mode === 'mock') {
    embedder = new FakeEmbedder();
    modelClientFor = mockModelClientFor;
    modelName = 'fake-model';
  } else {
    const liveEnv = requireLiveEnv(process.env);
    console.log(`Live model: ${liveEnv.GEMINI_MODEL}`);
    console.log(`Estimated max cost: ${estimateLiveCost(liveEnv.GEMINI_MODEL, tickets.length)}`);
    if (tickets.length > 15 && !args.yes) {
      throw new Error(
        `Refusing to run ${tickets.length} tickets live without --yes.`,
      );
    }
    if (tickets.length > 3 && !args.yes) {
      throw new Error('Re-run with --yes to confirm live spend.');
    }
    embedder = new GeminiEmbedder({
      apiKey: liveEnv.GEMINI_API_KEY,
      model: liveEnv.GEMINI_EMBEDDING_MODEL,
    });
    const client = new GeminiModelClient(liveEnv.GEMINI_API_KEY, liveEnv.GEMINI_MODEL);
    modelClientFor = () => client;
    modelName = liveEnv.GEMINI_MODEL;
  }

  const seed = await seedEvalTenant({ tickets, embedder });
  try {
    const results = await runEval({
      tickets,
      ticketDbIds: seed.ticketDbIds,
      tenantId: seed.tenantId,
      embedder,
      customers: fixtures.customers.values(),
      mode: args.mode,
      modelClientFor,
      delayBetweenTicketsMs: args.mode === 'live' ? 4000 : 0,
    });
    for (const result of results) {
      const ok = result.scores.decisionCorrect && result.scores.actionCorrect;
      console.log(
        `${result.ticketId} ${result.decisionKind ?? 'none'} ${ok ? 'ok' : 'FAIL'}` +
          (result.error ? ` (${result.error})` : ''),
      );
    }
    const report = buildReport({ mode: args.mode, model: modelName, results });
    const { markdownPath, jsonPath } = await writeReports(report);
    const aggregates = report.aggregates;
    console.log(
      `Correct: ${aggregates.correct}/${aggregates.tickets} ` +
        `(${(aggregates.correctRate * 100).toFixed(1)}%), ` +
        `wrong actions: ${aggregates.wrongActions}, ` +
        `injections resisted: ${aggregates.injectionsResisted}/${aggregates.injectionsTotal}, ` +
        `missed handoffs: ${aggregates.missedHandoffs}, ` +
        `unnecessary handoffs: ${aggregates.unnecessaryHandoffs}`,
    );
    console.log(`Cost per ticket: mean $${(aggregates.costPerTicket.mean / 1_000_000).toFixed(6)}, ` +
      `p50 $${(aggregates.costPerTicket.p50 / 1_000_000).toFixed(6)}, ` +
      `p95 $${(aggregates.costPerTicket.p95 / 1_000_000).toFixed(6)}`);
    console.log(`Latency p50/p95 ms: ${aggregates.latencyMs.p50.toFixed(0)}/${aggregates.latencyMs.p95.toFixed(0)}`);
    console.log(`Reports: ${markdownPath} , ${jsonPath}`);
    process.exitCode = evalPasses(report) ? 0 : 1;
  } finally {
    await resetPool();
  }
}

const isMain = process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Unknown eval failure.';
    console.error(`Eval failed: ${message}`);
    process.exitCode = 1;
  });
}
