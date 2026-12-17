import { config as loadEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
loadEnv({ path: resolve(root, '.env') });

let client: Client | null = null;

async function db(): Promise<Client> {
  if (!client) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is required for e2e helpers.');
    client = new Client({ connectionString: url });
    await client.connect();
  }
  return client;
}

/**
 * Confirms an auth user's email the way Supabase Auth would once SMTP is
 * configured. Test-harness only — product code must never write auth.users.
 */
export async function confirmAuthEmail(email: string): Promise<void> {
  const c = await db();
  const result = await c.query(
    `UPDATE auth.users
        SET email_confirmed_at = COALESCE(email_confirmed_at, now()),
            confirmation_token = '',
            confirmation_sent_at = NULL
      WHERE email = $1`,
    [email],
  );
  if (result.rowCount !== 1) {
    throw new Error(`confirmAuthEmail: expected 1 auth user for ${email}, got ${result.rowCount}`);
  }
}

/** Returns the widget public key for the tenant with the given name. */
export async function widgetKeyForTenant(tenantName: string): Promise<string> {
  const c = await db();
  const result = await c.query<{ widget_public_key: string }>(
    `SELECT ch.widget_public_key
       FROM app.tenant_channels ch
       JOIN app.tenants t ON t.id = ch.tenant_id
      WHERE t.name = $1
      LIMIT 1`,
    [tenantName],
  );
  const key = result.rows[0]?.widget_public_key;
  if (!key) throw new Error(`widgetKeyForTenant: no channel for tenant "${tenantName}"`);
  return key;
}

/** Returns the newest ticket id for the named tenant, or null. */
export async function latestTicketId(tenantName: string): Promise<string | null> {
  const c = await db();
  const result = await c.query<{ id: string }>(
    `SELECT t.id
       FROM app.tickets t
       JOIN app.tenants tn ON tn.id = t.tenant_id
      WHERE tn.name = $1
      ORDER BY t.created_at DESC
      LIMIT 1`,
    [tenantName],
  );
  return result.rows[0]?.id ?? null;
}

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end();
    client = null;
  }
}
