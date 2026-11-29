# Running schema migrations in Supabase

The **preferred** way to apply the schema is the migration runner:

```bash
pnpm db:migrate --apply
```

This applies the migration files in order, tracks them in `public.schema_migrations`, sets the `app_user` password from `APP_USER_PASSWORD`, and runs verification check queries. It is a dry run by default (no `--apply`) and refuses to run against a local host, because it is for Supabase only.

Manual SQL Editor steps are kept below as a fallback.

## Migration runner (`pnpm db:migrate`)

| Command | Behavior |
|---------|----------|
| `pnpm db:migrate` | Dry run: lists migrations that would be applied, changes nothing |
| `pnpm db:migrate --apply` | Applies migrations to `DATABASE_URL` (Supabase) in order |
| `pnpm db:migrate:test` | Dry run: lists migrations for the Docker test database |
| `pnpm db:migrate:test --apply` | Applies migrations to `TEST_DATABASE_URL` (Docker, local host only) |

Before applying, the runner prints the target host and database name (never the user or password). It refuses to run if `DATABASE_URL` equals `TEST_DATABASE_URL` or if the host is local.

After applying, the runner reads `APP_USER_PASSWORD` from the environment (must be at least 16 characters, letters and numbers only), runs `ALTER ROLE app_user WITH PASSWORD` using safe quoting, and runs the three check queries below.

## Step 6 docs ingestion

Before live ingestion, add `GEMINI_API_KEY` and `GEMINI_EMBEDDING_MODEL` to the local `.env` by hand. The supported model verified for this implementation is `gemini-embedding-2`; the embedder requests 768 output dimensions. Never put the API key in source control or use it in tests.

After migration 008 has been applied and the application `DATABASE_URL` authenticates as `app_user`:

```bash
pnpm db:seed-tenant --apply
pnpm docs:ingest --tenant <printed-tenant-uuid> --path <local-help-docs-folder> --live
```

The seed command prints the tenant UUID and creates the default policy. Without `--live`, `docs:ingest` uses `FakeEmbedder`; automated tests always use fakes and the guarded Docker test database. Public URLs can be provided with repeated `--url <https-url>` arguments; they are subject to SSRF checks and robots.txt.

## Manual fallback: paste into Supabase SQL Editor

Paste these migration files into the Supabase SQL Editor **in this exact order**, one at a time. Then set the `app_user` password and run the check queries.

### Migration order

| Order | File | What it does |
|-------|------|-------------|
| 1 | `packages/db/migrations/001_app_schema_and_role.sql` | Creates the `pgvector` extension, the `app` schema, revokes public access, and creates `app_user` only if it does not exist. It does not alter an existing role. |
| 2 | `packages/db/migrations/002_tenant_tables.sql` | Creates the `tenants`, `tickets`, `messages`, `actions`, `action_events`, and `audit_log` tables in the `app` schema with check constraints and indexes. |
| 3 | `packages/db/migrations/003_rls_and_grants.sql` | Grants table privileges to `app_user`, enables row-level security (RLS) with `FORCE ROW LEVEL SECURITY` on all tables, and adds tenant-isolation policies keyed on `app.tenant_id`. Revokes all access from `anon` and `authenticated`. |
| 4 | `packages/db/migrations/004_integrity_triggers.sql` | Adds the action state-machine trigger (legal transitions only), `updated_at` auto-update trigger, and append-only `audit_log` trigger. |
| 5 | `packages/db/migrations/005_tenants_launch_only.sql` | Restricts tenant plans to the currently supported `launch` plan. |
| 6 | `packages/db/migrations/006_policies.sql` | Adds versioned tenant policies and rules with forced RLS and one-active-policy-per-tenant enforcement. |
| 7 | `packages/db/migrations/007_autonomy_settings.sql` | Adds per-tenant, per-action autonomy modes with forced RLS; defaults to `approve`. |
| 8 | `packages/db/migrations/008_documents_and_chunks.sql` | Adds tenant-scoped documents and 768-dimensional pgvector chunks with cosine HNSW search and forced RLS. |

### Set the app_user password

Run this in the SQL Editor after the migrations. Replace `CHANGEME123` with a strong password (letters and numbers only — no special characters, since Supabase connection strings may need URL-encoding otherwise):

```sql
ALTER ROLE app_user WITH PASSWORD 'CHANGEME123';
```

### Check queries

Run these in the SQL Editor to confirm the setup is correct.

**Confirm RLS is forced on all application tables:**

```sql
SELECT relname AS table_name,
       relrowsecurity AS rls_enabled,
       relforcerowsecurity AS rls_forced
FROM pg_class
JOIN pg_namespace ON pg_namespace.oid = pg_class.relnamespace
WHERE nspname = 'app'
  AND relkind = 'r'
ORDER BY relname;
```

Expected: `rls_enabled = true` and `rls_forced = true` for all 11 application tables: `tenants`, `tickets`, `messages`, `actions`, `action_events`, `audit_log`, `policies`, `policy_rules`, `autonomy_settings`, `documents`, and `chunks`.

**Confirm app_user is not a superuser and has no BYPASSRLS:**

```sql
SELECT rolname,
       rolsuper AS is_superuser,
       rolbypassrls AS bypasses_rls,
       rolcreatedb AS can_create_db,
       rolcreaterole AS can_create_role
FROM pg_roles
WHERE rolname = 'app_user';
```

Expected: `is_superuser = false`, `bypasses_rls = false`, `can_create_db = false`, `can_create_role = false`.

Migration 001 intentionally does not run `ALTER ROLE` to reset role attributes: Supabase's `postgres` role is not a PostgreSQL superuser and cannot alter the superuser attribute of a role. If an earlier copy of migration 001 failed with `permission denied to alter role`, use the current migration file and rerun it. Then run the role check above before continuing. If `app_user` already exists and either `is_superuser` or `bypasses_rls` is true, stop rather than altering or dropping it.

**Confirm the app schema is not exposed to anon:**

```sql
SELECT rolname,
       has_schema_privilege(rolname, 'app', 'USAGE') AS can_use_schema,
       has_table_privilege(rolname, 'app.tickets', 'SELECT') AS can_select_tickets
FROM pg_roles
WHERE rolname IN ('anon', 'authenticated');
```

Expected: `can_use_schema = false` and `can_select_tickets = false` for both roles (or zero rows if the roles do not exist in your Supabase project).

## Notes

- The app connects as `app_user`, so RLS is enforced on every query. Tenant context is set via `SET LOCAL ROLE app_user` and `SELECT set_config('app.tenant_id', $1, true)` within a transaction.
- `app_user` has `SELECT, INSERT, UPDATE` on `tenants`, `tickets`, `messages`, `actions` and `SELECT, INSERT` on `action_events`, `audit_log`. The `audit_log` trigger rejects UPDATE, DELETE, and TRUNCATE regardless of grants.
- Migration 007 grants `app_user` access to tenant-scoped `autonomy_settings`; each action type defaults to `approve` unless the tenant configures another mode.
- Migration 008 grants `app_user` tenant-scoped access to `documents` and `chunks`; vectors use 768 dimensions and cosine distance.
- Migrations 001-005 were previously applied on Supabase. Migrations 006-008 have been validated only against the guarded local Docker pgvector database and still need to be applied to Supabase.
- Migration 005 (`packages/db/migrations/005_tenants_launch_only.sql`) restricts `tenants.plan` to `'launch'` only and is applied by the runner after 004.
