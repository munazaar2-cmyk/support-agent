-- 016: Document kind. 'primary' docs are the tenant's help content;
-- 'extra' docs are optional onboarding uploads (FAQ/policy notes) that are
-- still searchable but labelled separately in the dashboard.
ALTER TABLE app.documents
  ADD COLUMN kind text NOT NULL DEFAULT 'primary'
    CHECK (kind IN ('primary', 'extra'));

-- launch_status must only change through app.set_tenant_launch_status
-- (owner check + launch requirements + audit). app_user keeps UPDATE on the
-- ordinary tenant columns but loses it on the launch columns.
REVOKE UPDATE ON app.tenants FROM app_user;
GRANT UPDATE (name, plan, status) ON app.tenants TO app_user;
