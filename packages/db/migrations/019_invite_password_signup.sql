-- Invite acceptance without Supabase Auth signUp. signUp sends a confirmation
-- email, which fails whenever the built-in mailer is rate-limited or
-- "Confirm email" is enabled — blocking every invite. This function creates
-- the auth user directly (same shape as packages/db users:create), then
-- delegates workspace creation to accept_invite. Only a valid, unused,
-- unexpired invite can create a user, and the email always comes from the
-- invite row — never from client input.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE OR REPLACE FUNCTION app.accept_invite_with_password(
  p_token_hash text,
  p_password text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public, extensions
SET row_security = off
AS $$
DECLARE
  v_email text;
  v_user_id uuid := gen_random_uuid();
BEGIN
  IF p_password IS NULL OR length(p_password) < 8 OR length(p_password) > 200 THEN
    RAISE EXCEPTION 'invite_password_invalid';
  END IF;

  SELECT r.email INTO v_email
  FROM app.access_requests r
  WHERE r.invite_token_hash = p_token_hash
    AND r.status = 'approved'
    AND r.invite_accepted_at IS NULL
    AND r.invite_expires_at > now()
  FOR UPDATE;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'invite_invalid';
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = lower(v_email)) THEN
    RAISE EXCEPTION 'invite_user_exists';
  END IF;

  INSERT INTO auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, created_at, updated_at,
    raw_app_meta_data, raw_user_meta_data,
    confirmation_token, recovery_token, email_change_token_new, email_change
  ) VALUES (
    '00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated',
    v_email, crypt(p_password, gen_salt('bf')),
    now(), now(), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
    '', '', '', ''
  );

  INSERT INTO auth.identities (
    id, user_id, provider_id, identity_data, provider,
    last_sign_in_at, created_at, updated_at
  ) VALUES (
    gen_random_uuid(), v_user_id, v_user_id::text,
    jsonb_build_object('sub', v_user_id::text, 'email', v_email, 'email_verified', true),
    'email', now(), now(), now()
  );

  RETURN app.accept_invite(p_token_hash, v_user_id);
END;
$$;

REVOKE ALL ON FUNCTION app.accept_invite_with_password(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_invite_with_password(text, text) TO app_user;
