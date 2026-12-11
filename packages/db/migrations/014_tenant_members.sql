CREATE TABLE app.tenant_members (
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL,
  email      text NOT NULL,
  role       text NOT NULL CHECK (role IN ('owner','admin','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE INDEX tenant_members_user_id_idx ON app.tenant_members (user_id);

ALTER TABLE app.tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenant_members FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_members_tenant_isolation ON app.tenant_members
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.tenant_members TO app_user;

CREATE OR REPLACE FUNCTION app.list_memberships(p_user_id uuid)
RETURNS TABLE (tenant_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT m.tenant_id, m.role
  FROM app.tenant_members m
  WHERE m.user_id = p_user_id
$$;

REVOKE ALL ON FUNCTION app.list_memberships(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_memberships(uuid) TO app_user;
