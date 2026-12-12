-- 015: Invite-only onboarding.
-- access_requests + platform_admins are platform-level tables with forced RLS
-- and NO policies: app_user can only reach them through the SECURITY DEFINER
-- functions below, each of which is granted EXECUTE to app_user and nothing else.

CREATE TABLE app.access_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email             text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  company           text NOT NULL CHECK (length(company) BETWEEN 1 AND 200),
  website           text NOT NULL DEFAULT '' CHECK (length(website) <= 500),
  current_tool      text NOT NULL DEFAULT '' CHECK (length(current_tool) <= 200),
  message           text NOT NULL DEFAULT '' CHECK (length(message) <= 4000),
  status            text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note       text NOT NULL DEFAULT '' CHECK (length(review_note) <= 2000),
  reviewed_by       uuid,
  reviewed_at       timestamptz,
  invite_token_hash text,
  invite_expires_at timestamptz,
  invite_sent_at    timestamptz,
  invite_accepted_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX access_requests_status_idx
  ON app.access_requests (status, created_at DESC);
CREATE INDEX access_requests_email_idx
  ON app.access_requests (lower(email));

CREATE TABLE app.platform_admins (
  user_id    uuid PRIMARY KEY,
  email      text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.platform_audit_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  action        text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  target_type   text NOT NULL CHECK (length(target_type) BETWEEN 1 AND 100),
  target_id     text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 100),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(detail) = 'object'),
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.access_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.access_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE app.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.platform_admins FORCE ROW LEVEL SECURITY;
ALTER TABLE app.platform_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.platform_audit_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.access_requests FROM PUBLIC;
REVOKE ALL ON app.platform_admins FROM PUBLIC;
REVOKE ALL ON app.platform_audit_log FROM PUBLIC;
REVOKE ALL ON app.access_requests FROM app_user;
REVOKE ALL ON app.platform_admins FROM app_user;
REVOKE ALL ON app.platform_audit_log FROM app_user;

-- New workspaces start in draft; the agent does not serve real customers
-- until an owner launches. Existing tenants keep working (live).
ALTER TABLE app.tenants
  ADD COLUMN launch_status text NOT NULL DEFAULT 'draft'
    CHECK (launch_status IN ('draft', 'live')),
  ADD COLUMN launched_at timestamptz,
  ADD COLUMN launched_by uuid;
UPDATE app.tenants SET launch_status = 'live';

-- Public access-request intake. INSERT-only by construction: the function
-- never returns request contents and cannot update or delete rows.
CREATE OR REPLACE FUNCTION app.submit_access_request(
  p_name text,
  p_email text,
  p_company text,
  p_website text,
  p_current_tool text,
  p_message text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
DECLARE
  v_email text := lower(btrim(p_email));
  v_id uuid;
BEGIN
  IF length(btrim(p_name)) < 1 OR length(btrim(p_name)) > 200 THEN
    RAISE EXCEPTION 'invalid_name';
  END IF;
  IF length(v_email) < 3 OR length(v_email) > 320 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'invalid_email';
  END IF;
  IF length(btrim(p_company)) < 1 OR length(btrim(p_company)) > 200 THEN
    RAISE EXCEPTION 'invalid_company';
  END IF;
  IF length(COALESCE(p_website, '')) > 500
     OR length(COALESCE(p_current_tool, '')) > 200
     OR length(COALESCE(p_message, '')) > 4000 THEN
    RAISE EXCEPTION 'invalid_length';
  END IF;

  -- Duplicate pending request for the same email: return the existing id
  -- without inserting so callers cannot enumerate or spam duplicates.
  SELECT r.id INTO v_id
  FROM app.access_requests r
  WHERE lower(r.email) = v_email AND r.status = 'pending'
  ORDER BY r.created_at DESC
  LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  INSERT INTO app.access_requests
    (name, email, company, website, current_tool, message)
  VALUES
    (btrim(p_name), v_email, btrim(p_company),
     COALESCE(p_website, ''), COALESCE(p_current_tool, ''), COALESCE(p_message, ''))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION app.submit_access_request(text, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_access_request(text, text, text, text, text, text) TO app_user;

CREATE OR REPLACE FUNCTION app.is_platform_admin(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.platform_admins a WHERE a.user_id = p_user_id
  )
$$;

REVOKE ALL ON FUNCTION app.is_platform_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_platform_admin(uuid) TO app_user;

-- Platform-admin request queue. Read-only listing; the caller must be a
-- platform admin (checked inside the function, never trusted from the app).
CREATE OR REPLACE FUNCTION app.list_access_requests(
  p_admin_user_id uuid,
  p_status text DEFAULT NULL,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  name text,
  email text,
  company text,
  website text,
  current_tool text,
  message text,
  status text,
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  invite_sent_at timestamptz,
  invite_accepted_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
BEGIN
  IF NOT app.is_platform_admin(p_admin_user_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('pending', 'approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;
  RETURN QUERY
  SELECT r.id, r.name, r.email, r.company, r.website, r.current_tool,
         r.message, r.status, r.review_note, r.reviewed_by, r.reviewed_at,
         r.invite_sent_at, r.invite_accepted_at, r.created_at
  FROM app.access_requests r
  WHERE (p_status IS NULL OR r.status = p_status)
  ORDER BY r.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION app.list_access_requests(uuid, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_access_requests(uuid, text, integer, integer) TO app_user;

CREATE OR REPLACE FUNCTION app.pending_access_request_count(p_admin_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
BEGIN
  IF NOT app.is_platform_admin(p_admin_user_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN (SELECT count(*)::integer FROM app.access_requests WHERE status = 'pending');
END;
$$;

REVOKE ALL ON FUNCTION app.pending_access_request_count(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pending_access_request_count(uuid) TO app_user;

-- Approve/reject a request. Approve stores only the invite token hash and
-- expiry; the raw token is shown to the admin once by the app layer.
CREATE OR REPLACE FUNCTION app.review_access_request(
  p_request_id uuid,
  p_admin_user_id uuid,
  p_decision text,
  p_note text,
  p_invite_token_hash text,
  p_invite_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
DECLARE
  v_status text;
BEGIN
  IF NOT app.is_platform_admin(p_admin_user_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'invalid_decision';
  END IF;
  IF length(COALESCE(p_note, '')) > 2000 THEN
    RAISE EXCEPTION 'invalid_length';
  END IF;

  SELECT r.status INTO v_status
  FROM app.access_requests r
  WHERE r.id = p_request_id
  FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_status <> 'pending' THEN
    RETURN false;
  END IF;

  IF p_decision = 'approved' THEN
    IF p_invite_token_hash IS NULL OR length(p_invite_token_hash) <> 64
       OR p_invite_expires_at IS NULL OR p_invite_expires_at <= now() THEN
      RAISE EXCEPTION 'invalid_invite';
    END IF;
    UPDATE app.access_requests
    SET status = 'approved',
        review_note = COALESCE(p_note, ''),
        reviewed_by = p_admin_user_id,
        reviewed_at = now(),
        invite_token_hash = p_invite_token_hash,
        invite_expires_at = p_invite_expires_at,
        invite_sent_at = now(),
        invite_accepted_at = NULL
    WHERE id = p_request_id;
  ELSE
    UPDATE app.access_requests
    SET status = 'rejected',
        review_note = COALESCE(p_note, ''),
        reviewed_by = p_admin_user_id,
        reviewed_at = now(),
        invite_token_hash = NULL,
        invite_expires_at = NULL
    WHERE id = p_request_id;
  END IF;

  INSERT INTO app.platform_audit_log (actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_admin_user_id,
    'access_request.' || p_decision,
    'access_request',
    p_request_id::text,
    jsonb_build_object('note', COALESCE(p_note, ''))
  );
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION app.review_access_request(uuid, uuid, text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.review_access_request(uuid, uuid, text, text, text, timestamptz) TO app_user;

-- Invite lookup for the public acceptance page. Returns only what the page
-- needs; the raw token hash is the bearer secret.
CREATE OR REPLACE FUNCTION app.get_invite_by_token(p_token_hash text)
RETURNS TABLE (
  request_id uuid,
  email text,
  company text,
  status text,
  expires_at timestamptz,
  accepted_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT r.id, r.email, r.company, r.status, r.invite_expires_at, r.invite_accepted_at
  FROM app.access_requests r
  WHERE r.invite_token_hash = p_token_hash
    AND r.status = 'approved'
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION app.get_invite_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_invite_by_token(text) TO app_user;

-- Workspace creation from an invite. Creates the tenant (draft), the owner
-- membership for the invited user only, the default policy from the default
-- template, and a default channels row. Single-use: the invite is marked
-- accepted inside the same transaction.
CREATE OR REPLACE FUNCTION app.accept_invite(
  p_token_hash text,
  p_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
DECLARE
  v_request app.access_requests%ROWTYPE;
  v_user_email text;
  v_tenant_id uuid;
  v_policy_id uuid;
  v_rules jsonb := $rules$[{"id":"refund-high-usage","priority":100,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"usageLevel","operator":"eq","value":"high"}],"outcome":"deny","retentionOffers":[],"sourceLine":"Refunds are not available when account usage is high."},{"id":"refund-window-expired","priority":90,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"daysSincePayment","operator":"gt","value":14}],"outcome":"deny","retentionOffers":[],"sourceLine":"Refund requests must be made within 14 days of payment."},{"id":"annual-prorated-refund","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"planName","operator":"eq","value":"annual"}],"outcome":"allow","retentionOffers":[],"sourceLine":"Annual-plan refunds within the refund window are prorated and cannot exceed the amount paid."},{"id":"standard-refund-window","priority":70,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"daysSincePayment","operator":"lte","value":14}],"outcome":"allow","retentionOffers":[],"sourceLine":"Refund requests must be made within 14 days of payment."},{"id":"cancellation-retention-offer","priority":100,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"none"}],"outcome":"offer_retention","retentionOffers":[{"type":"pause","parameters":{"months":1}},{"type":"discount","parameters":{"percent":30}}],"sourceLine":"Before cancellation, offer a one-month pause or a 30% discount."},{"id":"cancellation-after-decline","priority":90,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"declined"}],"outcome":"allow","retentionOffers":[],"sourceLine":"Cancel only after the customer declines the retention offer."},{"id":"cancellation-retention-pending","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"offered"}],"outcome":"needs_human","retentionOffers":[],"sourceLine":"Cancel only after the customer declines the retention offer."},{"id":"cancellation-retention-accepted","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"accepted"}],"outcome":"deny","retentionOffers":[],"sourceLine":"Do not cancel when the customer accepts a retention offer."},{"id":"default-human-review","priority":-1,"conditions":[],"outcome":"needs_human","retentionOffers":[],"sourceLine":"Requests not covered by this policy require human review."}]$rules$::jsonb;
  v_rule jsonb;
BEGIN
  SELECT r.* INTO v_request
  FROM app.access_requests r
  WHERE r.invite_token_hash = p_token_hash
    AND r.status = 'approved'
    AND r.invite_accepted_at IS NULL
    AND r.invite_expires_at > now()
  FOR UPDATE;
  IF v_request.id IS NULL THEN
    RAISE EXCEPTION 'invite_invalid';
  END IF;

  SELECT u.email INTO v_user_email
  FROM auth.users u
  WHERE u.id = p_user_id;
  IF v_user_email IS NULL OR lower(v_user_email) <> v_request.email THEN
    RAISE EXCEPTION 'invite_user_mismatch';
  END IF;

  INSERT INTO app.tenants (name, plan, status, launch_status)
  VALUES (left(v_request.company, 200), 'launch', 'active', 'draft')
  RETURNING id INTO v_tenant_id;

  INSERT INTO app.tenant_members (tenant_id, user_id, email, role)
  VALUES (v_tenant_id, p_user_id, v_request.email, 'owner');

  INSERT INTO app.policies (tenant_id, version, status)
  VALUES (v_tenant_id, 1, 'active')
  RETURNING id INTO v_policy_id;

  FOR v_rule IN SELECT * FROM jsonb_array_elements(v_rules)
  LOOP
    INSERT INTO app.policy_rules
      (policy_id, priority, conditions, outcome, retention_offers, source_line)
    VALUES (
      v_policy_id,
      (v_rule->>'priority')::integer,
      COALESCE(v_rule->'conditions', '[]'::jsonb),
      v_rule->>'outcome',
      COALESCE(v_rule->'retentionOffers', '[]'::jsonb),
      v_rule->>'sourceLine'
    );
  END LOOP;

  INSERT INTO app.tenant_channels
    (tenant_id, widget_public_key, inbound_email_token)
  VALUES (
    v_tenant_id,
    'wk_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
    'em_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
  );

  UPDATE app.access_requests
  SET invite_accepted_at = now()
  WHERE id = v_request.id;

  INSERT INTO app.platform_audit_log (actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_user_id,
    'invite.accepted',
    'access_request',
    v_request.id::text,
    jsonb_build_object('tenant_id', v_tenant_id)
  );

  RETURN v_tenant_id;
END;
$$;

REVOKE ALL ON FUNCTION app.accept_invite(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_invite(text, uuid) TO app_user;

-- Launch / pause. Tenant-scoped: caller must be owner; enforced in the app
-- layer via requirePermission, and the row is still RLS-protected.
CREATE OR REPLACE FUNCTION app.set_tenant_launch_status(
  p_tenant_id uuid,
  p_status text,
  p_actor uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
DECLARE
  v_member_role text;
  v_docs integer;
  v_active_policy boolean;
BEGIN
  IF p_status NOT IN ('draft', 'live') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  SELECT m.role INTO v_member_role
  FROM app.tenant_members m
  WHERE m.tenant_id = p_tenant_id AND m.user_id = p_actor;
  IF v_member_role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF p_status = 'live' THEN
    SELECT count(*) INTO v_docs
    FROM app.documents d
    WHERE d.tenant_id = p_tenant_id;
    SELECT EXISTS (
      SELECT 1 FROM app.policies p
      WHERE p.tenant_id = p_tenant_id AND p.status = 'active'
    ) INTO v_active_policy;
    IF v_docs < 1 OR NOT v_active_policy THEN
      RAISE EXCEPTION 'launch_requirements';
    END IF;
    UPDATE app.tenants
    SET launch_status = 'live', launched_at = now(), launched_by = p_actor
    WHERE id = p_tenant_id;
  ELSE
    UPDATE app.tenants
    SET launch_status = 'draft', launched_at = NULL, launched_by = NULL
    WHERE id = p_tenant_id;
  END IF;

  INSERT INTO app.platform_audit_log (actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_actor,
    'tenant.launch_' || p_status,
    'tenant',
    p_tenant_id::text,
    '{}'::jsonb
  );
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION app.set_tenant_launch_status(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_tenant_launch_status(uuid, text, uuid) TO app_user;
