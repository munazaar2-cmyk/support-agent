-- Company website on the tenant profile (Settings page). Additive only.
ALTER TABLE app.tenants
  ADD COLUMN IF NOT EXISTS website text NOT NULL DEFAULT ''
  CHECK (length(website) <= 500);

-- tenants UPDATE is column-granted (016); include the new column.
GRANT UPDATE (website) ON app.tenants TO app_user;
