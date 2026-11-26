# Progress Log

## Current status

Step 1 docs done. Step 2 monorepo scaffold done and committed. Step 2b (database setup: Supabase for dev/prod, Docker pgvector for tests) done and committed. No product features built yet. Next step: Step 3 — database schema, migrations, RLS, pgvector.

## Steps

- [x] Step 1: docs (CLAUDE.md, PROJECT.md, PROGRESS.md, .gitignore, .env.example) — done and committed
- [x] Step 2: monorepo scaffold (pnpm workspace, packages/core/db/agent/mcp/executors, apps/api, tooling, CI) — done and committed
- [x] Step 2b: database setup (Supabase for dev/prod, Docker pgvector for tests, TEST_DATABASE_URL guard, env loader additions) — done and committed
- [ ] Database schema (Postgres, migrations, RLS, pgvector) — placeholder (Step 3, next)
- [ ] Core types and state machine — placeholder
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
- RLS decision: the app must connect as a non-superuser role so row-level security is enforced (to be implemented in the schema step).
- Old prototype folders deleted.

## Git state

- Repo at C:\dev\support-agent
- Commit 1: `docs: project spec and progress log` (Step 1 files)
- Commit 2: `chore: remove old prototype folders` (Step 2 scaffold + cleanup)
- Commit 3: `docs: record full Step 2 progress and Step 3 plan`
- Working tree clean after Step 2 commit
