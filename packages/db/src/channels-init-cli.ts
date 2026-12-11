import { z } from 'zod';
import { resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import { initTenantChannel } from './channels.ts';

const USAGE =
  'Usage: pnpm channels:init --tenant <uuid> [--origin <origin>]... ' +
  '[--from <email>] [--from-name <name>] [--reply-to-domain <domain>] ' +
  '[--notify <email>]';

interface ParsedArgs {
  tenantId: string;
  origins: string[];
  fromAddress?: string;
  fromName?: string;
  replyToDomain?: string;
  notifyEmail?: string;
}

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { tenantId: '', origins: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    switch (arg) {
      case '--tenant':
        parsed.tenantId = takeValue(argv, index, arg);
        index += 1;
        break;
      case '--origin': {
        const origin = takeValue(argv, index, arg);
        const url = new URL(origin);
        if (url.protocol !== 'https:' && url.hostname !== 'localhost') {
          throw new Error('--origin must be an https origin (http allowed only for localhost).');
        }
        parsed.origins.push(url.origin);
        index += 1;
        break;
      }
      case '--from':
        parsed.fromAddress = z.string().email().parse(takeValue(argv, index, arg));
        index += 1;
        break;
      case '--from-name':
        parsed.fromName = takeValue(argv, index, arg);
        index += 1;
        break;
      case '--reply-to-domain':
        parsed.replyToDomain = takeValue(argv, index, arg);
        index += 1;
        break;
      case '--notify':
        parsed.notifyEmail = z.string().email().parse(takeValue(argv, index, arg));
        index += 1;
        break;
      default:
        throw new Error(USAGE);
    }
  }
  z.string().uuid().parse(parsed.tenantId);
  return parsed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  loadDbCliEnv();
  try {
    const channel = await initTenantChannel({
      tenantId: args.tenantId,
      origins: args.origins,
      ...(args.fromAddress === undefined ? {} : { fromAddress: args.fromAddress }),
      ...(args.fromName === undefined ? {} : { fromName: args.fromName }),
      ...(args.replyToDomain === undefined ? {} : { replyToDomain: args.replyToDomain }),
      ...(args.notifyEmail === undefined ? {} : { notifyEmail: args.notifyEmail }),
    });
    console.log('Channel initialized (or rotated). Store these secrets now — they are shown once:');
    console.log(`  widget public key : ${channel.publicKey}`);
    console.log(`  widget secret     : ${channel.widgetSecret}`);
    console.log(`  inbound webhook   : /v1/inbound/email/${channel.inboundToken}`);
    console.log(`  inbound secret    : ${channel.inboundSecret}`);
    console.log('Embed the widget with:');
    console.log(`  <script src="https://<api-host>/widget.js" data-key="${channel.publicKey}" async></script>`);
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`channels:init failed: ${message}`);
  process.exitCode = 1;
});
