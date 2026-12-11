CREATE TABLE app.api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  key_prefix      text NOT NULL UNIQUE CHECK (length(key_prefix) = 8),
  key_hash        bytea NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('read', 'write', 'approver')),
  allowed_tools   text[] NOT NULL CHECK (cardinality(allowed_tools) BETWEEN 1 AND 20),
  scopes          text[] NOT NULL DEFAULT '{}'::text[],
  created_by      uuid,
  created_via     text NOT NULL CHECK (created_via IN ('cli', 'dashboard')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  expires_at      timestamptz,
  CHECK (kind <> 'approver' OR 'approve_action' = ANY(allowed_tools)),
  CHECK ('approve_action' <> ALL(allowed_tools) OR kind = 'approver')
);

ALTER TABLE app.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.api_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY api_keys_tenant_isolation ON app.api_keys
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON app.api_keys TO app_user;

CREATE OR REPLACE FUNCTION app.resolve_api_key(p_key_prefix text)
RETURNS TABLE (
  id uuid,
  tenant_id uuid,
  key_hash bytea,
  kind text,
  allowed_tools text[],
  scopes text[],
  revoked_at timestamptz,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT k.id, k.tenant_id, k.key_hash, k.kind, k.allowed_tools, k.scopes,
         k.revoked_at, k.expires_at
  FROM app.api_keys k
  WHERE k.key_prefix = p_key_prefix
$$;

REVOKE ALL ON FUNCTION app.resolve_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_api_key(text) TO app_user;
