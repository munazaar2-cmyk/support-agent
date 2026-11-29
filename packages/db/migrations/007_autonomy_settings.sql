CREATE TABLE app.autonomy_settings (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  action_type text NOT NULL
    CHECK (action_type IN ('password_reset', 'plan_change', 'refund', 'cancellation')),
  mode text NOT NULL DEFAULT 'approve'
    CHECK (mode IN ('suggest', 'approve', 'automatic')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, action_type)
);

ALTER TABLE app.autonomy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.autonomy_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY autonomy_settings_tenant_isolation ON app.autonomy_settings
  FOR ALL TO app_user
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.autonomy_settings TO app_user;
