import { z } from 'zod';
import { resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import {
  ApiKeyKindSchema,
  ApiKeyScopeSchema,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from './api-keys.ts';
import { createSupportToolRegistry } from './tools.ts';
import { FakeEmbedder } from './embeddings.ts';
import { FakeAccountProvider, FakeExecutor } from '@support-agent/executors';

const USAGE =
  'Usage: pnpm keys:create --tenant <uuid> --name <text> --kind read|write|approver ' +
  '--tools a,b,c [--scopes customers.write] [--expires-days N] [--i-am-a-human] | ' +
  'pnpm keys:list --tenant <uuid> | pnpm keys:revoke --tenant <uuid> --prefix <8chars>';

interface ParsedArgs {
  command: 'create' | 'list' | 'revoke';
  tenantId: string;
  name?: string;
  kind?: z.infer<typeof ApiKeyKindSchema>;
  tools: string[];
  scopes: z.infer<typeof ApiKeyScopeSchema>[];
  expiresDays?: number;
  prefix?: string;
  humanConfirmed: boolean;
}

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const [command, ...rest] = argv;
  if (command !== 'create' && command !== 'list' && command !== 'revoke') {
    throw new Error(USAGE);
  }
  const parsed: ParsedArgs = {
    command,
    tenantId: '',
    tools: [],
    scopes: [],
    humanConfirmed: false,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    switch (arg) {
      case '--tenant':
        parsed.tenantId = takeValue(rest, index, arg);
        index += 1;
        break;
      case '--name':
        parsed.name = takeValue(rest, index, arg);
        index += 1;
        break;
      case '--kind':
        parsed.kind = ApiKeyKindSchema.parse(takeValue(rest, index, arg));
        index += 1;
        break;
      case '--tools':
        parsed.tools = takeValue(rest, index, arg).split(',').map(t => t.trim()).filter(Boolean);
        index += 1;
        break;
      case '--scopes':
        parsed.scopes = takeValue(rest, index, arg)
          .split(',')
          .map(s => ApiKeyScopeSchema.parse(s.trim()))
          .filter(Boolean);
        index += 1;
        break;
      case '--expires-days': {
        const value = Number(takeValue(rest, index, arg));
        if (!Number.isInteger(value) || value < 1 || value > 3650) {
          throw new Error('--expires-days must be an integer between 1 and 3650.');
        }
        parsed.expiresDays = value;
        index += 1;
        break;
      }
      case '--prefix':
        parsed.prefix = takeValue(rest, index, arg);
        index += 1;
        break;
      case '--i-am-a-human':
        parsed.humanConfirmed = true;
        break;
      default:
        throw new Error(USAGE);
    }
  }
  z.string().uuid().parse(parsed.tenantId);
  if (command === 'create') {
    z.string().min(1).max(100).parse(parsed.name);
    ApiKeyKindSchema.parse(parsed.kind);
    if (parsed.tools.length === 0) {
      throw new Error('--tools requires at least one tool name.');
    }
  }
  if (command === 'revoke') {
    z.string().regex(/^[a-z2-7]{8}$/).parse(parsed.prefix);
  }
  return parsed;
}

function availableTools() {
  const registry = createSupportToolRegistry({
    accountProvider: new FakeAccountProvider(),
    executor: new FakeExecutor(),
    embedder: new FakeEmbedder(),
  });
  return registry.list();
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  loadDbCliEnv();
  try {
    if (args.command === 'create') {
      const expiresAt = args.expiresDays === undefined
        ? null
        : new Date(Date.now() + args.expiresDays * 86_400_000);
      const created = await createApiKey({
        tenantId: args.tenantId,
        name: args.name as string,
        kind: args.kind as z.infer<typeof ApiKeyKindSchema>,
        allowedTools: args.tools,
        scopes: args.scopes,
        createdVia: 'cli',
        approverConfirmedByHuman: args.humanConfirmed,
        expiresAt,
        availableTools: availableTools(),
      });
      console.log(`API key created (prefix ${created.prefix}).`);
      console.log('Store this key now — it is shown exactly once and cannot be retrieved later:');
      console.log(created.key);
      return;
    }
    if (args.command === 'list') {
      const keys = await listApiKeys(args.tenantId);
      if (keys.length === 0) {
        console.log('No API keys for this tenant.');
        return;
      }
      for (const key of keys) {
        const status = key.revokedAt ? 'revoked' : key.expiresAt && key.expiresAt < new Date() ? 'expired' : 'active';
        console.log(
          `${key.prefix}  ${key.name}  kind=${key.kind}  tools=${key.allowedTools.join(',')}  ` +
            `scopes=${key.scopes.join(',') || '-'}  status=${status}  ` +
            `created=${key.createdAt.toISOString()}  last_used=${key.lastUsedAt?.toISOString() ?? '-'}`,
        );
      }
      return;
    }
    const revoked = await revokeApiKey(args.tenantId, args.prefix as string);
    console.log(revoked ? `Key ${args.prefix} revoked.` : `Key ${args.prefix} not found or already revoked.`);
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`API key command failed: ${message}`);
  process.exitCode = 1;
});
