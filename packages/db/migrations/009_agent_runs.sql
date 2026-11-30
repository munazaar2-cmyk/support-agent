CREATE TABLE app.runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  ticket_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'completed', 'handed_off', 'failed')),
  model text NOT NULL CHECK (length(model) > 0),
  tokens_in integer NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out integer NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  cost_cents integer NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
  latency_ms integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  decision jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES app.tickets(tenant_id, id)
);

CREATE TABLE app.tool_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  run_id uuid NOT NULL,
  tool text NOT NULL CHECK (length(tool) > 0),
  input jsonb NOT NULL,
  output jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('success', 'failure')),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES app.runs(tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX runs_tenant_ticket_created_idx
  ON app.runs (tenant_id, ticket_id, created_at DESC);
CREATE INDEX tool_calls_tenant_run_created_idx
  ON app.tool_calls (tenant_id, run_id, created_at);

ALTER TABLE app.runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.runs FORCE ROW LEVEL SECURITY;
CREATE POLICY runs_tenant_isolation ON app.runs
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE app.tool_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tool_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY tool_calls_tenant_isolation ON app.tool_calls
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION app.prevent_tool_call_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  RAISE EXCEPTION 'tool_calls is append-only'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER tool_calls_reject_update_delete
  BEFORE UPDATE OR DELETE ON app.tool_calls
  FOR EACH ROW
  EXECUTE FUNCTION app.prevent_tool_call_mutation();

CREATE TRIGGER tool_calls_reject_truncate
  BEFORE TRUNCATE ON app.tool_calls
  FOR EACH STATEMENT
  EXECUTE FUNCTION app.prevent_tool_call_mutation();

GRANT SELECT, INSERT, UPDATE ON app.runs TO app_user;
GRANT SELECT, INSERT ON app.tool_calls TO app_user;

CREATE OR REPLACE FUNCTION app.resolve_ticket_tenant(ticket_uuid uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT tenant_id FROM app.tickets WHERE id = ticket_uuid
$$;

REVOKE ALL ON FUNCTION app.resolve_ticket_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_ticket_tenant(uuid) TO app_user;
