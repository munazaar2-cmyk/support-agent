-- Test-data cleanup for Supabase (run ONCE, manually, before any deploy).
-- Removes every devin-*/e2e-*/probe-* artifact created during development and
-- e2e runs. Keeps munazaar2@gmail.com (real user) and tenant
-- fc7b8cdc-6384-4b6d-8080-68093e38ac0d (the demo tenant).
--
-- Run with the postgres-role DATABASE_URL, e.g.:
--   psql "$DATABASE_URL" -f scripts/cleanup-test-data.sql
-- (or paste into the Supabase SQL editor). Everything is in one transaction;
-- review the counts printed at the end before COMMITting — run with
--   \set ON_ERROR_STOP on and check output, or wrap manually.
--
-- To also remove the demo tenant and devin-mvp-test (platform admin),
-- uncomment the optional block at the bottom.

BEGIN;

-- Tenants created by tests/e2e (all "E2E Widgets ..." plus older dev tenants
-- f9effd05, 778cf55a, 666d4771 — uncomment the dev-tenant ids you want gone).
CREATE TEMP TABLE _tenants (id uuid PRIMARY KEY);
INSERT INTO _tenants (id) VALUES
  ('c2ad94cc-a983-4298-a64d-c75642822632'), -- E2E Widgets Manual
  ('88a1f2b5-40ea-418a-90de-b9f90f2971eb'), -- E2E Widgets 1797373732071
  ('f889f75c-0ad6-422f-8381-53d78ce00979'), -- E2E Widgets 1797377381614
  ('21d4fc26-270e-4d67-831c-c15bd3034c66'), -- E2E Widgets 1797377482012
  ('c07e9e56-85cd-4fd2-b2d9-74d1d84843c8'); -- E2E Widgets 1797457297437
-- Optional older "Development tenant" rows (not the demo tenant fc7b8cdc):
-- INSERT INTO _tenants (id) VALUES
--   ('f9effd05-c4e8-4c16-a265-46bc84d58278'),
--   ('778cf55a-0524-4229-a1fa-0d1bbc27c24f'),
--   ('666d4771-df19-4c23-a7eb-3249e832bdfe');

-- Test auth users (devin-* and e2e-*/probe-* mailinator accounts).
CREATE TEMP TABLE _users (id uuid PRIMARY KEY, email text);
INSERT INTO _users (id, email)
SELECT id, email FROM auth.users
WHERE email LIKE 'devin-%@mailinator.com'
   OR email LIKE 'e2e-%@mailinator.com'
   OR email LIKE 'probe-%@mailinator.com'
   OR email LIKE 'e2e-%@example.com';

-- 1. Tenant-scoped app data, children before parents.
DELETE FROM app.tool_calls        WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.action_events     WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.audit_log         WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.outbound_messages WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.messages          WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.runs              WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.actions           WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.tickets           WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.jobs              WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.documents         WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.policies          WHERE tenant_id IN (SELECT id FROM _tenants); -- rules cascade
DELETE FROM app.autonomy_settings WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.api_keys          WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.customers         WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.chunks            WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.tenant_channels   WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.tenant_members    WHERE tenant_id IN (SELECT id FROM _tenants);
DELETE FROM app.tenants           WHERE id IN (SELECT id FROM _tenants);

-- 2. Access requests created by tests (keeps munazaar2@gmail.com's real one).
DELETE FROM app.access_requests
WHERE email LIKE 'e2e-%@mailinator.com'
   OR email LIKE 'e2e-%@example.com'
   OR email LIKE 'probe-%@example.com'
   OR email LIKE 'devin-%@mailinator.com';

-- 3. Platform admin flag + audit rows for deleted test users.
DELETE FROM app.platform_admins WHERE user_id IN (SELECT id FROM _users);
DELETE FROM app.platform_audit_log WHERE actor_user_id IN (SELECT id FROM _users);

-- 4. Auth rows last.
DELETE FROM auth.identities WHERE user_id IN (SELECT id FROM _users);
DELETE FROM auth.users      WHERE id IN (SELECT id FROM _users);

-- Optional: also remove the demo tenant + devin-mvp-test platform admin.
-- First add the demo tenant to _tenants and re-run section 1, or run:
-- DELETE FROM app.tenants WHERE id = 'fc7b8cdc-6384-4b6d-8080-68093e38ac0d';
-- (child rows must be deleted first — repeat section 1 with that id.)

SELECT 'tenants left' AS check, count(*) FROM app.tenants
UNION ALL SELECT 'test users left', count(*) FROM auth.users u JOIN _users t ON t.id = u.id
UNION ALL SELECT 'e2e access requests left', count(*) FROM app.access_requests
  WHERE email LIKE 'e2e-%' OR email LIKE 'probe-%' OR email LIKE 'devin-%';

COMMIT;
