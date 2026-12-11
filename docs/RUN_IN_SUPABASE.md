# Running schema migrations in Supabase

The **preferred** way to apply the schema is the migration runner:

```bash
pnpm db:migrate --apply
```

With `--apply`, the runner connects to `DATABASE_URL`, applies all pending migration files in order, tracks them in `public.schema_migrations`, sets the `app_user` password from `APP_USER_PASSWORD`, and runs verification check queries. Do not paste migration 001 into the Supabase SQL Editor: its `ALTER ROLE` statement can fail there with `permission denied to alter role`. Use the runner for migration 001. It applies all pending migrations, not only 001.

The default dry run does not connect to the database. It lists migration files in the repository, so it cannot identify which ones have already been applied. To check recorded migrations without changing anything, run this query in the Supabase SQL Editor:

```sql
select * from public.schema_migrations order by 1;
```

Never edit migration 001. Its checksum is locked to the version already applied.

Manual SQL Editor steps are kept below as a fallback for migrations other than 001. Do not paste 001 into the SQL Editor; use the runner above. The runner applies all pending migrations in order, not only 001.

## Migration runner (`pnpm db:migrate`)

| Command | Behavior |
|---------|----------|
| `pnpm db:migrate` | Offline dry run: lists repository migration files; does not connect or determine applied status |
| `pnpm db:migrate --apply` | Applies migrations to `DATABASE_URL` (Supabase) in order |
| `pnpm db:migrate:test` | Offline dry run: lists repository migration files; does not connect or determine applied status |
| `pnpm db:migrate:test --apply` | Resets and applies migrations to `TEST_DATABASE_URL` (Docker, local host only) |

The dry run prints the configured target host and database name (never the user or password), but does not connect. With `--apply`, the runner refuses to run if `DATABASE_URL` equals `TEST_DATABASE_URL` or if the host is local.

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

For a manual fallback, paste the applicable migration files into the Supabase SQL Editor **in this exact order**, one at a time. Do not paste migration 001: its `ALTER ROLE` can fail with `permission denied to alter role`. Use `pnpm db:migrate --apply` for migration 001; it applies every pending migration in order. Then set the `app_user` password and run the check queries.

### Migration order

| Order | File | What it does |
|-------|------|-------------|
| 1 | `packages/db/migrations/001_app_schema_and_role.sql` | Creates the `pgvector` extension and `app` schema, revokes public access, creates `app_user` if missing, then alters its LOGIN, CREATEDB, and CREATEROLE attributes. Do not paste this migration into the SQL Editor; use the migration runner as described above. |
| 2 | `packages/db/migrations/002_tenant_tables.sql` | Creates the `tenants`, `tickets`, `messages`, `actions`, `action_events`, and `audit_log` tables in the `app` schema with check constraints and indexes. |
| 3 | `packages/db/migrations/003_rls_and_grants.sql` | Grants table privileges to `app_user`, enables row-level security (RLS) with `FORCE ROW LEVEL SECURITY` on all tables, and adds tenant-isolation policies keyed on `app.tenant_id`. Revokes all access from `anon` and `authenticated`. |
| 4 | `packages/db/migrations/004_integrity_triggers.sql` | Adds the action state-machine trigger (legal transitions only), `updated_at` auto-update trigger, and append-only `audit_log` trigger. |
| 5 | `packages/db/migrations/005_tenants_launch_only.sql` | Restricts tenant plans to the currently supported `launch` plan. |
| 6 | `packages/db/migrations/006_policies.sql` | Adds versioned tenant policies and rules with forced RLS and one-active-policy-per-tenant enforcement. |
| 7 | `packages/db/migrations/007_autonomy_settings.sql` | Adds per-tenant, per-action autonomy modes with forced RLS; defaults to `approve`. |
| 8 | `packages/db/migrations/008_documents_and_chunks.sql` | Adds tenant-scoped documents and 768-dimensional pgvector chunks with cosine HNSW search and forced RLS. |
| 9 | `packages/db/migrations/009_agent_runs.sql` | Adds tenant-scoped agent runs and append-only tool-call records with forced RLS. |
| 10 | `packages/db/migrations/010_agent_run_diagnostics_and_cost.sql` | Adds bounded model-output diagnostics and micro-dollar run-cost storage. |
| 11 | `packages/db/migrations/011_customers.sql` | Adds tenant-scoped customer account facts with forced RLS; `app_user` gets SELECT/INSERT/UPDATE only (no DELETE). |
| 12 | `packages/db/migrations/012_api_keys.sql` | Adds tenant-scoped API keys with forced RLS and a `SECURITY DEFINER` prefix resolver for pre-tenant authentication; `app_user` gets SELECT/INSERT/UPDATE only (no DELETE). |
| 13 | `packages/db/migrations/013_channels_jobs_outbox.sql` | Adds tenant channels (widget/email), jobs and outbound_messages with forced RLS, ticket/message channel columns, and `SECURITY DEFINER` resolvers plus `claim_next_job` for the worker. |
| 14 | `packages/db/migrations/014_tenant_members.sql` | Adds tenant-scoped `tenant_members` (viewer/admin/owner roles) with forced RLS plus a `SECURITY DEFINER` `list_memberships` function used for workspace resolution at login. |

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

Expected: `rls_enabled = true` and `rls_forced = true` for all 13 application tables: `tenants`, `tickets`, `messages`, `actions`, `action_events`, `audit_log`, `policies`, `policy_rules`, `autonomy_settings`, `documents`, `chunks`, `runs`, and `tool_calls`.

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

Migration 001 contains `ALTER ROLE app_user WITH LOGIN NOCREATEDB NOCREATEROLE`; it does not set the `SUPERUSER` or `BYPASSRLS` attributes. The manual SQL Editor path can fail with `permission denied to alter role` on Supabase. Use the runner as described above, and never edit migration 001 because its checksum is locked to the version already applied. If the role check shows `is_superuser` or `bypasses_rls` is true, stop rather than altering or dropping the role manually.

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
- Migration 009 adds tenant-scoped `runs` and append-only `tool_calls`; migration 010 adds run diagnostics and micro-dollar costs.
- Migrations 001-005 were previously applied on Supabase. Migrations 006-010 have been validated only against the guarded local Docker pgvector database and still need to be applied to Supabase.
- Migration 005 (`packages/db/migrations/005_tenants_launch_only.sql`) restricts `tenants.plan` to `'launch'` only and is applied by the runner after 004.
