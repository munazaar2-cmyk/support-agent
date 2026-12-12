import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

export async function createAuthUser(
  client: PoolClient,
  email: string,
  password: string,
): Promise<string> {
  const userId = randomUUID();
  const existing = await client.query<{ id: string }>(
    'SELECT id FROM auth.users WHERE email = $1',
    [email],
  );
  if (existing.rows.length > 0) {
    throw new Error(`A user with email ${email} already exists.`);
  }
  await client.query(
    `INSERT INTO auth.users (
       instance_id, id, aud, role, email, encrypted_password,
       email_confirmed_at, created_at, updated_at,
       raw_app_meta_data, raw_user_meta_data,
       confirmation_token, recovery_token, email_change_token_new, email_change
     ) VALUES (
       '00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated',
       $2, crypt($3, gen_salt('bf')),
       now(), now(), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
       '', '', '', ''
     )`,
    [userId, email, password],
  );
  await client.query(
    `INSERT INTO auth.identities (
       id, user_id, provider_id, identity_data, provider,
       last_sign_in_at, created_at, updated_at
     ) VALUES (
       gen_random_uuid(), $1::uuid, $2::text,
       jsonb_build_object('sub', $2::text, 'email', $3::text, 'email_verified', true),
       'email', now(), now(), now()
     )`,
    [userId, userId, email],
  );
  return userId;
}
