CREATE TABLE app.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) > 0),
  plan text NOT NULL CHECK (plan IN ('launch', 'growth')),
  status text NOT NULL DEFAULT 'active' CHECK (length(status) > 0),
  stripe_customer_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  customer_ref text NOT NULL CHECK (length(customer_ref) > 0),
  customer_email text NOT NULL CHECK (length(customer_email) > 0),
  subject text NOT NULL CHECK (length(subject) > 0),
  status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'waiting_approval', 'resolved', 'handed_off')),
  tag text NOT NULL DEFAULT 'none'
    CHECK (tag IN ('churn_risk', 'feature_request', 'bug', 'none')),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE app.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  ticket_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('customer', 'agent', 'human')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES app.tickets(tenant_id, id)
);

CREATE TABLE app.actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  ticket_id uuid NOT NULL,
  type text NOT NULL
    CHECK (type IN ('password_reset', 'plan_change', 'refund', 'cancellation')),
  params jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(params) = 'object'),
  amount_cents integer CHECK (amount_cents IS NULL OR amount_cents >= 0),
  reason text NOT NULL CHECK (length(reason) > 0),
  policy_line text,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'approved', 'executing', 'executed', 'failed', 'rejected', 'expired')),
  approver text,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES app.tickets(tenant_id, id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE app.action_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  action_id uuid NOT NULL,
  from_status text NOT NULL
    CHECK (from_status IN ('proposed', 'approved', 'executing', 'executed', 'failed', 'rejected', 'expired')),
  to_status text NOT NULL
    CHECK (to_status IN ('proposed', 'approved', 'executing', 'executed', 'failed', 'rejected', 'expired')),
  actor text NOT NULL CHECK (length(actor) > 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, action_id) REFERENCES app.actions(tenant_id, id)
);

CREATE TABLE app.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  ticket_id uuid,
  action_id uuid,
  actor text NOT NULL CHECK (length(actor) > 0),
  event text NOT NULL CHECK (length(event) > 0),
  tool_calls jsonb NOT NULL DEFAULT '[]'::jsonb,
  policy_line text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, ticket_id) REFERENCES app.tickets(tenant_id, id),
  FOREIGN KEY (tenant_id, action_id) REFERENCES app.actions(tenant_id, id)
);

CREATE INDEX tickets_tenant_created_idx ON app.tickets (tenant_id, created_at DESC);
CREATE INDEX messages_tenant_ticket_created_idx ON app.messages (tenant_id, ticket_id, created_at);
CREATE INDEX actions_tenant_status_created_idx ON app.actions (tenant_id, status, created_at DESC);
CREATE INDEX action_events_tenant_action_created_idx ON app.action_events (tenant_id, action_id, created_at);
CREATE INDEX audit_log_tenant_created_idx ON app.audit_log (tenant_id, created_at DESC);
