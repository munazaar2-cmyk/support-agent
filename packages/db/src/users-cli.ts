import { z } from 'zod';
import { resetPool, withSystemClient } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';
import { createAuthUser } from './auth-users.ts';
import { addMember, MemberRoleSchema } from './members.ts';

const USAGE =
  'Usage: pnpm users:create --email <email> --password <password> ' +
  '[--tenant <uuid> --role owner|admin|viewer]';

const ArgsSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
  tenantId: z.string().uuid().optional(),
  role: MemberRoleSchema.optional(),
});

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'create') {
    throw new Error(USAGE);
  }
  const parsed: Record<string, string> = {};
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (!['--email', '--password', '--tenant', '--role'].includes(arg)) {
      throw new Error(USAGE);
    }
    parsed[arg.slice(2)] = takeValue(argv, index, arg);
    index += 1;
  }
  const args = ArgsSchema.parse({
    email: parsed.email,
    password: parsed.password,
    tenantId: parsed.tenant,
    role: parsed.role,
  });
  if ((args.tenantId === undefined) !== (args.role === undefined)) {
    throw new Error('--tenant and --role must be provided together.');
  }
  loadDbCliEnv();
  try {
    let userId = '';
    await withSystemClient(async client => {
      await client.query('BEGIN');
      try {
        userId = await createAuthUser(client, args.email, args.password);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });
    console.log(`User created: ${args.email} (${userId}) — email pre-confirmed.`);
    if (args.tenantId && args.role) {
      const member = await addMember(args.tenantId, {
        userId,
        email: args.email,
        role: args.role,
      });
      console.log(
        `Member added: ${member.email} role=${member.role} tenant=${member.tenantId}`,
      );
    } else {
      console.log('No workspace access granted. Re-run members:add to attach a tenant.');
    }
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Users command failed: ${message}`);
  process.exitCode = 1;
});
