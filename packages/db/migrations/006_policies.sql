-- 006: Policies (versioned, one active per tenant) and policy rules
CREATE TABLE app.policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version)
);

-- Only one active policy per tenant
CREATE UNIQUE INDEX policies_one_active_per_tenant
  ON app.policies (tenant_id)
  WHERE status = 'active';

CREATE TABLE app.policy_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id uuid NOT NULL REFERENCES app.policies(id) ON DELETE CASCADE,
  priority integer NOT NULL DEFAULT 0,
  conditions jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(conditions) = 'array'),
  outcome text NOT NULL
    CHECK (outcome IN ('allow', 'deny', 'offer_retention', 'needs_human')),
  retention_offers jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(retention_offers) = 'array'),
  source_line text NOT NULL CHECK (length(source_line) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (policy_id, id)
);

CREATE INDEX policies_tenant_status_idx ON app.policies (tenant_id, status);
CREATE INDEX policy_rules_policy_idx ON app.policy_rules (policy_id);

ALTER TABLE app.policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.policies FORCE ROW LEVEL SECURITY;
CREATE POLICY policies_tenant_isolation ON app.policies
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE app.policy_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.policy_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY policy_rules_tenant_isolation ON app.policy_rules
  FOR ALL TO app_user
  USING (
    EXISTS (
      SELECT 1 FROM app.policies p
      WHERE p.id = policy_rules.policy_id
        AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM app.policies p
      WHERE p.id = policy_rules.policy_id
        AND p.tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    )
  );

GRANT SELECT, INSERT, UPDATE ON app.policies TO app_user;
GRANT SELECT, INSERT, UPDATE ON app.policy_rules TO app_user;
