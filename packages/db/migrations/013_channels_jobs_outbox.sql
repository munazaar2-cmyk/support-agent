ALTER TABLE app.tickets
  ADD COLUMN channel text NOT NULL DEFAULT 'api'
    CHECK (channel IN ('widget', 'email', 'api', 'dashboard')),
  ADD COLUMN identity_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN email_matched boolean NOT NULL DEFAULT false,
  ADD COLUMN external_thread_id text;

-- Replies auto-sent by the agent mark the ticket 'answered' (plan 7.6).
ALTER TABLE app.tickets DROP CONSTRAINT tickets_status_check;
ALTER TABLE app.tickets
  ADD CONSTRAINT tickets_status_check
  CHECK (status IN ('open', 'waiting_approval', 'answered', 'resolved', 'handed_off'));

CREATE UNIQUE INDEX tickets_thread_idx
  ON app.tickets (tenant_id, channel, external_thread_id)
  WHERE external_thread_id IS NOT NULL;

ALTER TABLE app.messages
  ADD COLUMN external_message_id text,
  ADD COLUMN direction text NOT NULL DEFAULT 'inbound'
    CHECK (direction IN ('inbound', 'outbound', 'internal')),
  ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(metadata) = 'object');

CREATE UNIQUE INDEX messages_external_idx
  ON app.messages (tenant_id, external_message_id)
  WHERE external_message_id IS NOT NULL;

CREATE TABLE app.tenant_channels (
  tenant_id                 uuid PRIMARY KEY REFERENCES app.tenants(id) ON DELETE CASCADE,
  widget_public_key         text NOT NULL UNIQUE,
  widget_secret_hash        bytea,
  widget_secret_enc         bytea,
  allowed_origins           text[] NOT NULL DEFAULT '{}',
  inbound_email_token       text NOT NULL UNIQUE,
  inbound_email_secret_hash bytea,
  from_name                 text,
  reply_to_domain           text,
  auto_send_answers         boolean NOT NULL DEFAULT false,
  notify_email              text,
  settings                  jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(settings) = 'object'),
  updated_at                timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.jobs (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('run_ticket', 'send_message', 'ingest_docs')),
  ticket_id    uuid REFERENCES app.tickets(id) ON DELETE CASCADE,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(payload) = 'object'),
  status       text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  run_after    timestamptz NOT NULL DEFAULT now(),
  locked_at    timestamptz,
  locked_by    text,
  last_error   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz
);

CREATE INDEX jobs_claim_idx ON app.jobs (status, run_after) WHERE status = 'queued';
CREATE UNIQUE INDEX jobs_one_active_run
  ON app.jobs (ticket_id) WHERE kind = 'run_ticket' AND status IN ('queued', 'running');

CREATE TABLE app.outbound_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  ticket_id           uuid NOT NULL REFERENCES app.tickets(id) ON DELETE CASCADE,
  run_id              uuid REFERENCES app.runs(id),
  channel             text NOT NULL CHECK (channel IN ('widget', 'email')),
  to_address          text,
  subject             text,
  body                text NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  status              text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'sent', 'failed', 'rejected')),
  approved_by         uuid,
  provider_message_id text,
  in_reply_to         text,
  "references"        text[] NOT NULL DEFAULT '{}',
  error               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  approved_at         timestamptz,
  sent_at             timestamptz
);

ALTER TABLE app.tenant_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.tenant_channels FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_channels_tenant_isolation ON app.tenant_channels
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE app.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY jobs_tenant_isolation ON app.jobs
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE app.outbound_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.outbound_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY outbound_messages_tenant_isolation ON app.outbound_messages
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON app.tenant_channels TO app_user;
GRANT SELECT, INSERT, UPDATE ON app.jobs TO app_user;
GRANT SELECT, INSERT, UPDATE ON app.outbound_messages TO app_user;

-- Widget endpoints identify the tenant from the public key before any tenant
-- context exists. Returns only what session setup needs.
CREATE OR REPLACE FUNCTION app.resolve_widget_key(p_key text)
RETURNS TABLE (
  tenant_id uuid,
  allowed_origins text[],
  widget_secret_enc bytea,
  settings jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT c.tenant_id, c.allowed_origins, c.widget_secret_enc, c.settings
  FROM app.tenant_channels c
  WHERE c.widget_public_key = p_key
$$;

REVOKE ALL ON FUNCTION app.resolve_widget_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_widget_key(text) TO app_user;

-- Inbound email identifies the tenant from the webhook path token.
CREATE OR REPLACE FUNCTION app.resolve_inbound_token(p_token text)
RETURNS TABLE (
  tenant_id uuid,
  inbound_email_secret_hash bytea,
  settings jsonb,
  from_name text,
  reply_to_domain text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  SELECT c.tenant_id, c.inbound_email_secret_hash, c.settings,
         c.from_name, c.reply_to_domain
  FROM app.tenant_channels c
  WHERE c.inbound_email_token = p_token
$$;

REVOKE ALL ON FUNCTION app.resolve_inbound_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_inbound_token(text) TO app_user;

-- The worker claims one job across all tenants. Returns only the claimed
-- row's routing fields; all further work happens inside withTenant.
-- Fairness: a tenant may have at most 3 running jobs at once.
CREATE OR REPLACE FUNCTION app.claim_next_job(p_worker text)
RETURNS TABLE (
  job_id uuid,
  tenant_id uuid,
  ticket_id uuid,
  kind text,
  payload jsonb,
  attempts integer,
  max_attempts integer
)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
  WITH next AS (
    SELECT c.id
    FROM app.jobs c
    WHERE (
        (c.status = 'queued' AND c.run_after <= now())
        OR (c.status = 'running' AND c.locked_at < now() - interval '5 minutes')
      )
      AND c.tenant_id NOT IN (
        SELECT r.tenant_id
        FROM app.jobs r
        WHERE r.status = 'running'
        GROUP BY r.tenant_id
        HAVING count(*) >= 3
      )
    ORDER BY c.run_after, c.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  UPDATE app.jobs j
  SET status = 'running',
      locked_at = now(),
      locked_by = p_worker,
      attempts = j.attempts + 1
  FROM next
  WHERE j.id = next.id
  RETURNING j.id, j.tenant_id, j.ticket_id, j.kind, j.payload,
            j.attempts, j.max_attempts
$$;

REVOKE ALL ON FUNCTION app.claim_next_job(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_next_job(text) TO app_user;
