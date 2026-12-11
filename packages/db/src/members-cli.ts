import { z } from 'zod';
import { resetPool } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import { addMember, listMembers, MemberRoleSchema } from './members.ts';

const USAGE =
  'Usage: pnpm members:add --tenant <uuid> --email <email> --role owner|admin|viewer --user-id <uuid> | ' +
  'pnpm members:list --tenant <uuid>';

interface ParsedArgs {
  command: 'add' | 'list';
  tenantId: string;
  email?: string;
  role?: z.infer<typeof MemberRoleSchema>;
  userId?: string;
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
  if (command !== 'add' && command !== 'list') {
    throw new Error(USAGE);
  }
  const parsed: ParsedArgs = { command, tenantId: '' };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    switch (arg) {
      case '--tenant':
        parsed.tenantId = takeValue(rest, index, arg);
        index += 1;
        break;
      case '--email':
        parsed.email = takeValue(rest, index, arg);
        index += 1;
        break;
      case '--role':
        parsed.role = MemberRoleSchema.parse(takeValue(rest, index, arg));
        index += 1;
        break;
      case '--user-id':
        parsed.userId = takeValue(rest, index, arg);
        index += 1;
        break;
      default:
        throw new Error(USAGE);
    }
  }
  z.string().uuid().parse(parsed.tenantId);
  if (command === 'add') {
    z.string().email().max(320).parse(parsed.email);
    MemberRoleSchema.parse(parsed.role);
    z.string().uuid().parse(parsed.userId);
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  loadDbCliEnv();
  try {
    if (args.command === 'add') {
      const member = await addMember(args.tenantId, {
        userId: args.userId as string,
        email: args.email as string,
        role: args.role as z.infer<typeof MemberRoleSchema>,
      });
      console.log(
        `Member added: ${member.email} (${member.userId}) role=${member.role} tenant=${member.tenantId}`,
      );
      return;
    }
    const members = await listMembers(args.tenantId);
    if (members.length === 0) {
      console.log('No members for this tenant.');
      return;
    }
    for (const member of members) {
      console.log(`${member.email}  ${member.userId}  role=${member.role}`);
    }
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Members command failed: ${message}`);
  process.exitCode = 1;
});
