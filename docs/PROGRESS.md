# Progress Log

## Current status

Steps 1, 2, and 2b are done. Step 3 database foundation is implemented and verified on Docker. Next step: Step 4 — docs/chunks, policies, `api_keys`, and agent runs.

## Steps

- [x] Step 1: docs (CLAUDE.md, PROJECT.md, PROGRESS.md, .gitignore, .env.example) — done and committed
- [x] Step 2: monorepo scaffold (pnpm workspace, packages/core/db/agent/mcp/executors, apps/api, tooling, CI) — done and committed
- [x] Step 2b: database setup (Supabase for dev/prod, Docker pgvector for tests, TEST_DATABASE_URL guard, env loader additions) — done and committed
- [x] Step 3: database foundation — `app` schema, migrations, tenant tables, forced RLS, `app_user`, action-state triggers, append-only audit log, typed core contracts, and Docker integration tests
- [ ] Step 4: docs/chunks (pgvector), policies, `api_keys`, and agent runs
- [ ] Policy engine — placeholder
- [ ] Tool registry (7 tools) — placeholder
- [ ] Docs ingestion — placeholder
- [ ] Agent loop — placeholder
- [ ] MCP server — placeholder
- [ ] Eval harness — placeholder

## Decisions and notes

- packageManager: pnpm@12.23.0, Node 20+ (engines), .nvmrc pins 24.19.0
- TypeScript: strict ESM, module/moduleResolution NodeNext, noUncheckedIndexedAccess, verbatimModuleSyntax, allowImportingTsExtensions, esModuleInterop
- Env loader: Zod `loadEnv()` in packages/core; required NODE_ENV, PORT, DATABASE_URL; optional TEST_DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, GEMINI_API_KEY, GEMINI_MODEL, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, MCP_APPROVER_KEY; fail fast naming bad variable, never printing secrets
- Logger: pino in packages/core, redacts secrets/tokens by key name (authorization, apiKey, GEMINI_API_KEY, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, MCP_APPROVER_KEY, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL, TEST_DATABASE_URL, password, token)
- Tests: Vitest workspace; supertest for API; env unit tests in core; DB integration test + guard unit tests in db (21 tests total)
- Database split: Supabase (DATABASE_URL) for dev/production; Docker pgvector (TEST_DATABASE_URL) for automated tests only. Never the reverse.
- Guard: `assertTestDatabase()` in packages/db/src/guard.ts — integration tests and CI must use TEST_DATABASE_URL only; refuses if missing, equals DATABASE_URL, or points at a non-local host. Tests can never touch Supabase.
- db:up / db:down / db:reset manage the Docker test database only; CI passes its Postgres service container as TEST_DATABASE_URL.
- pg pool: lazy initialization; uses TEST_DATABASE_URL when NODE_ENV=test, DATABASE_URL otherwise; SSL is disabled for test/local hosts and enabled for remote hosts; connection failures log only the pg code and a redacted message; `resetPool()` exported for test isolation.
- API: Express `createApp()` factory separate from server start; entrypoint loads the repository-root `.env` before importing the app; GET /health returns status, version, and database only (503 when DB down), with connection failures logged by the DB package; request id, request logging, 404 handler, error handler (never leaks internals), graceful shutdown on SIGINT/SIGTERM.
- CI: GitHub Actions, push/PR, pnpm install, typecheck, lint, test, pgvector Postgres service container.
- Key rules: SUPABASE_SERVICE_ROLE_KEY bypasses row-level security — server-side only, migrations and admin tasks, never in client code, never by the agent or MCP tools. SUPABASE_ANON_KEY is the only key that may reach a browser.
- RLS decision: normal application traffic must connect as the non-superuser `app_user` role so row-level security is enforced.
- Schema decision: application tables live in `app`, not `public`; `tenants.id` is the root tenant identity and child tables reference it through `tenant_id`.
- App role: migrations create `app_user` without a password, with no superuser/BYPASSRLS/CREATEDB/CREATEROLE privileges. Set its Supabase password manually in the SQL Editor; never store the password in repository files.
- Runtime database connections must authenticate as `app_user`; privileged credentials are for manual migration/admin work only.
- Step 3 tables: `tenants`, `tickets`, `messages`, `actions`, `action_events`, and append-only `audit_log`. Every tenant table has forced RLS using transaction-local `app.tenant_id`; the policies treat missing and empty settings as no tenant.
- New actions must start as `proposed`; every later state change must follow the database and TypeScript transition tables.
- Action transitions are checked by a database trigger and the typed state machine in `packages/core`; successful transitions create action events. `withTenant` validates the tenant UUID and scopes the transaction.
- Migration order and Supabase verification SQL are documented in `docs/RUN_IN_SUPABASE.md`. Automated migrations/tests are guarded to run only against a local Docker database; Supabase is not changed by test runs.
- Verification: workspace typecheck and lint passed; `pnpm test` passed all 126 tests across 8 files, including 11 database integration tests on a disposable local pgvector Docker database. `anon`/`authenticated` checks skipped because those roles are absent in the Docker database.
- Migration runner: `packages/db/src/migrate.ts` implements `pnpm db:migrate` (Supabase/DATABASE_URL) and `pnpm db:migrate:test` (Docker/TEST_DATABASE_URL). Dry run by default; `--apply` to apply. Loads repo-root `.env` by absolute path from file location (not cwd), validates only DATABASE_URL and APP_USER_PASSWORD with a small Zod schema, validates APP_USER_PASSWORD before connecting, tracks applied migrations in `public.schema_migrations` with checksums, sets app_user password via pg escapeLiteral (safe literal quoting, no bind parameters), runs post-apply check queries even when nothing is pending. Documented in `docs/RUN_IN_SUPABASE.md` as the preferred way (manual SQL Editor steps kept as fallback).
- Migration 005 restricts `tenants.plan` to `'launch'` only (single $99/mo plan); earlier migration files were not edited.
- Migration 001 fix: removed explicit NOSUPERUSER and NOBYPASSRLS from CREATE/ALTER ROLE app_user (new roles default to these; avoids superuser-only ALTER ROLE on Supabase). Post-apply checks in the runner and docs/RUN_IN_SUPABASE.md verify app_user has rolsuper=false and rolbypassrls=false.
- SSL: migration runner uses `ssl: true` for remote (Supabase) connections instead of `{ rejectUnauthorized: false }`.
- Supabase runbook: `docs/RUN_IN_SUPABASE.md` documents the migration runner as preferred, manual steps as fallback, the `ALTER ROLE app_user WITH PASSWORD` command, and check queries. Migrations 001-005 were applied to Supabase; the password and post-apply checks still need a rerun via `pnpm db:migrate --apply`.
- Old prototype folders deleted.

## Git state

- Repo at C:\dev\support-agent
- Commit 1: `docs: project spec and progress log` (Step 1 files)
- Commit 2: `chore: remove old prototype folders` (Step 2 scaffold + cleanup)
- Commit 3: `docs: record full Step 2 progress and Step 3 plan`
- Step 3 implementation and documentation have passed validation; see git history for the corresponding commits.
