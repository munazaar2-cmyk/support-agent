# Run Step 3 migrations in Supabase

These migrations are applied manually in the Supabase SQL Editor. Do not run the test migration helper against Supabase; it is guarded for the local Docker test database.

Run each file in this exact order:

1. `packages/db/migrations/001_app_schema_and_role.sql` — creates the `app` schema, enables pgvector, and creates the passwordless, non-superuser `app_user` role.
2. `packages/db/migrations/002_tenant_tables.sql` — creates tenants, tickets, messages, actions, action events, audit log, constraints, foreign keys, and indexes.
3. `packages/db/migrations/003_rls_and_grants.sql` — revokes public/client-role access, grants least privilege to `app_user`, and enables/forces tenant RLS.
4. `packages/db/migrations/004_integrity_triggers.sql` — enforces action transitions and append-only audit-log behavior.

After applying all four migrations, set the `app_user` password in the SQL Editor. Replace the placeholder with your own password containing letters and numbers only. Do not save or share the password:

```sql
ALTER ROLE app_user WITH PASSWORD 'ReplaceThisPlaceholderWithYourOwnPassword123';
```

Configure the API's `DATABASE_URL` locally with the Supabase connection credentials for `app_user` before serving tenant traffic, so forced RLS is effective. Do not use a privileged/admin connection for normal API requests, and do not put the password in repository files.

Run these checks in the SQL Editor:

```sql
-- Every application table must have row security enabled and forced.
SELECT n.nspname AS schema_name, c.relname AS table_name,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class AS c
JOIN pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = 'app' AND c.relkind = 'r'
ORDER BY c.relname;

-- app_user must be a login role without elevated privileges.
SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
FROM pg_roles
WHERE rolname = 'app_user';

-- app_user must not be able to mutate or delete audit entries.
SELECT has_table_privilege('app_user', 'app.audit_log', 'UPDATE') AS can_update_audit,
       has_table_privilege('app_user', 'app.audit_log', 'DELETE') AS can_delete_audit;

-- Inspect the tenant policies installed on the app tables.
SELECT schemaname, tablename, policyname, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'app'
ORDER BY tablename, policyname;

-- If anon/authenticated exist, both schema usage and table reads should be false.
SELECT rolname,
       has_schema_privilege(rolname, 'app', 'USAGE') AS can_use_app_schema,
       has_table_privilege(rolname, 'app.tickets', 'SELECT') AS can_read_tickets
FROM pg_roles
WHERE rolname IN ('anon', 'authenticated')
ORDER BY rolname;
```

Expected results: every table reports `rls_enabled = true` and `rls_forced = true`; `app_user` reports `rolcanlogin = true` and all four elevated-privilege flags as `false`; both audit mutation privileges are `false`; and any `anon`/`authenticated` rows report both access checks as `false`.
