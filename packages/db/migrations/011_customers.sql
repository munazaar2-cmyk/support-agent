CREATE TABLE app.customers (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  customer_ref          text NOT NULL CHECK (length(customer_ref) BETWEEN 1 AND 200),
  email                 text CHECK (email IS NULL OR length(email) <= 320),
  display_name          text CHECK (display_name IS NULL OR length(display_name) <= 200),
  plan_name             text NOT NULL CHECK (length(plan_name) BETWEEN 1 AND 100),
  billing_interval      text NOT NULL DEFAULT 'monthly'
    CHECK (billing_interval IN ('monthly', 'annual')),
  subscription_status   text NOT NULL
    CHECK (subscription_status IN ('active', 'trialing', 'past_due', 'paused', 'cancelled')),
  amount_paid_cents     integer NOT NULL CHECK (amount_paid_cents >= 0),
  last_payment_at       timestamptz,
  usage_level           text NOT NULL DEFAULT 'low'
    CHECK (usage_level IN ('none', 'low', 'medium', 'high')),
  prior_refund_count    integer NOT NULL DEFAULT 0 CHECK (prior_refund_count >= 0),
  retention_offer_state text NOT NULL DEFAULT 'none'
    CHECK (retention_offer_state IN ('none', 'offered', 'declined', 'accepted')),
  extra                 jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_column_size(extra) <= 8192),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, customer_ref)
);

CREATE INDEX customers_tenant_email_idx
  ON app.customers (tenant_id, lower(email));

ALTER TABLE app.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.customers FORCE ROW LEVEL SECURITY;
CREATE POLICY customers_tenant_isolation ON app.customers
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TRIGGER customers_set_updated_at
  BEFORE UPDATE ON app.customers
  FOR EACH ROW
  EXECUTE FUNCTION app.set_action_updated_at();

GRANT SELECT, INSERT, UPDATE ON app.customers TO app_user;
