import { z } from 'zod';
import { resetPool, withSystemClient } from './pool.ts';
import { loadDbCliEnv } from './cli-env.ts';

const USAGE =
  'Usage: pnpm platform-admins:add --email <email> [--user-id <uuid>] | ' +
  'pnpm platform-admins:list | pnpm platform-admins:remove --user-id <uuid>';

type Command = 'add' | 'list' | 'remove';

function takeValue(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

function parseArgs(argv: readonly string[]): {
  command: Command;
  email?: string;
  userId?: string;
} {
  const [command, ...rest] = argv;
  if (command !== 'add' && command !== 'list' && command !== 'remove') {
    throw new Error(USAGE);
  }
  const parsed: { command: Command; email?: string; userId?: string } = {
    command,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === '--email') {
      parsed.email = z.string().email().max(320).parse(takeValue(rest, index, arg));
      index += 1;
    } else if (arg === '--user-id') {
      parsed.userId = z.string().uuid().parse(takeValue(rest, index, arg));
      index += 1;
    } else {
      throw new Error(USAGE);
    }
  }
  if (command === 'add' && !parsed.email) {
    throw new Error(USAGE);
  }
  if (command === 'remove' && !parsed.userId) {
    throw new Error(USAGE);
  }
  return parsed;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  loadDbCliEnv();
  try {
    await withSystemClient(async client => {
      if (args.command === 'add') {
        const user = await client.query<{ id: string; email: string }>(
          args.userId
            ? 'SELECT id, email FROM auth.users WHERE id = $1'
            : 'SELECT id, email FROM auth.users WHERE lower(email) = lower($1)',
          [args.userId ?? args.email],
        );
        if (user.rows.length === 0) {
          throw new Error(
            args.userId
              ? `No auth user with id ${args.userId}.`
              : `No auth user with email ${args.email}. Run pnpm users:create first.`,
          );
        }
        if (user.rows.length > 1) {
          throw new Error(`Multiple auth users match ${args.email}; pass --user-id.`);
        }
        const resolved = user.rows[0];
        if (!resolved) {
          throw new Error('Auth user lookup returned no row.');
        }
        await client.query(
          `INSERT INTO app.platform_admins (user_id, email)
           VALUES ($1, $2)
           ON CONFLICT (user_id) DO UPDATE SET email = EXCLUDED.email`,
          [resolved.id, args.email ?? resolved.email],
        );
        console.log(`Platform admin added: ${args.email} (${resolved.id})`);
        return;
      }
      if (args.command === 'remove') {
        const result = await client.query(
          'DELETE FROM app.platform_admins WHERE user_id = $1',
          [args.userId],
        );
        console.log(
          result.rowCount
            ? `Platform admin removed: ${args.userId}`
            : `No platform admin with id ${args.userId}.`,
        );
        return;
      }
      const admins = await client.query<{ user_id: string; email: string; created_at: Date }>(
        'SELECT user_id, email, created_at FROM app.platform_admins ORDER BY created_at',
      );
      if (admins.rows.length === 0) {
        console.log('No platform admins.');
        return;
      }
      for (const admin of admins.rows) {
        console.log(`${admin.email}  ${admin.user_id}  since ${admin.created_at.toISOString()}`);
      }
    });
  } finally {
    await resetPool();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown failure.';
  console.error(`Platform admins command failed: ${message}`);
  process.exitCode = 1;
});
