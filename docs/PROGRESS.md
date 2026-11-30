# Progress Log

## Current status

Steps 1, 2, 2b, 3, 3b, 4, 5, 6, and 7 are complete. Next: Step 8 — eval harness.

## Steps

- [x] Step 1: docs (CLAUDE.md, PROJECT.md, PROGRESS.md, .gitignore, .env.example) — done and committed
- [x] Step 2: monorepo scaffold (pnpm workspace, packages/core/db/agent/mcp/executors, apps/api, tooling, CI) — done and committed
- [x] Step 2b: database setup (Supabase for dev/prod, Docker pgvector for tests, TEST_DATABASE_URL guard, env loader additions) — done and committed
- [x] Step 3: database foundation — `app` schema, migrations, tenant tables, forced RLS, `app_user`, action-state triggers, append-only audit log, typed core contracts, and Docker integration tests
- [x] Step 3b: migration runner — dry run by default, ordered transactional migrations, checksums, and Docker-only test mode
- [x] Step 4: policy engine — deterministic evaluator, hard limits, versioned policies, default SaaS policy, forced RLS, and activation/archive repository
- [x] Step 5: tool registry, executors, and autonomy levels — typed registry, tenant-scoped support tools, fake providers, and forced-RLS autonomy settings
- [x] Step 6: docs ingestion and `search_docs` — migration 008, fake/Gemini embedders, local/public ingestion, tenant-scoped semantic search, and injection-safe result formatting
- [x] Step 7: agent loop — migration 009, tenant-scoped run/tool-call persistence, Gemini and fake clients, fixed tool allow-list, validated decision/repair, handoff policy, token/step caps, CLI, and injection defenses
- [ ] Step 8: eval harness
- [ ] MCP server — planned after Step 8

## Decisions and notes

- packageManager: pnpm@12.23.0, Node 20+ (engines), .nvmrc pins 24.19.0
- TypeScript: strict ESM, module/moduleResolution NodeNext, noUncheckedIndexedAccess, verbatimModuleSyntax, allowImportingTsExtensions, esModuleInterop
- Env loader: Zod `loadEnv()` in packages/core; required NODE_ENV, PORT, DATABASE_URL; optional TEST_DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, GEMINI_API_KEY, GEMINI_MODEL, GEMINI_EMBEDDING_MODEL, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, MCP_APPROVER_KEY; fail fast naming bad variable, never printing secrets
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
- Verification: workspace typecheck and lint passed; the Step 4 implementation passed `pnpm test` with all 207 tests across 9 files, including policy RLS and activation integration tests on the guarded local pgvector Docker database. `anon`/`authenticated` checks skipped because those roles are absent in the Docker database.
- Migration runner: `packages/db/src/migrate.ts` implements `pnpm db:migrate` (Supabase/DATABASE_URL) and `pnpm db:migrate:test` (Docker/TEST_DATABASE_URL). Dry run by default; `--apply` to apply. Loads repo-root `.env` by absolute path from file location (not cwd), validates only DATABASE_URL and APP_USER_PASSWORD with a small Zod schema, validates APP_USER_PASSWORD before connecting, tracks applied migrations in `public.schema_migrations` with checksums, sets app_user password via pg escapeLiteral (safe literal quoting, no bind parameters), runs post-apply check queries even when nothing is pending. Documented in `docs/RUN_IN_SUPABASE.md` as the preferred way (manual SQL Editor steps kept as fallback).
- Migration 005 restricts `tenants.plan` to `'launch'` only (single $99/mo plan); earlier migration files were not edited.
- Migration 001 is restored byte-for-byte from commit `426c467`, the version matching the applied checksum on Supabase. With Windows `core.autocrlf=true`, its runner-equivalent CRLF SHA-256 begins `035e99bb`. Do not edit an applied migration; add a new numbered migration instead.
- Migration 006 adds versioned policies and policy rules with forced tenant RLS. It has been validated only on the guarded Docker test database and must be applied to Supabase manually through the documented migration process.
- Step 4 policy coverage: the evaluator rejects refunds above the amount paid, refunds outside the 14-day window, high-usage refunds, repeat refunds, and actions on cancelled subscriptions; cancellations require a retention offer and customer decline. The policy repository stores rules, loads the active version, and archives the former active version transactionally.
- Step 5 support tools use customer references read from tenant-scoped ticket rows; tests verify model-supplied customer references are rejected. Proposals are checked against the active policy before action creation, and automatic actions execute as the system actor. Agent approvals are denied and logged; repeated approvals are idempotent; all calls are audited by input hash. Migration 007 was validated on the guarded Docker database but not applied to Supabase.
- Step 6 adds migration 008 for `documents` and `chunks`, forced RLS, `vector(768)`, and cosine HNSW indexing. The embedding model and supported dimensions were checked against [Google's embeddings documentation](https://ai.google.dev/gemini-api/docs/embeddings) and the installed `@google/genai` types; the embedder explicitly requests 768 output dimensions and requires `GEMINI_EMBEDDING_MODEL` with no hardcoded default.
- Step 6 ingestion supports local `.md`, `.txt`, `.html`, and `.htm` files plus public HTTP(S) pages. URL fetching blocks non-public addresses, pins validated DNS results, revalidates redirects, honors robots.txt, and enforces timeouts and page/response-size limits. Unchanged documents do no embedding work; changed documents reuse identical chunk embeddings. Search is tenant-scoped, ranks with cosine similarity, applies a minimum score, and marks results as untrusted data while escaping embedded delimiters.
- Step 6 CLI commands: `pnpm docs:ingest --tenant <uuid> --path <folder>` uses `FakeEmbedder`; `--live` requires `GEMINI_API_KEY` and `GEMINI_EMBEDDING_MODEL`. `pnpm db:seed-tenant --apply` creates a development tenant and default policy. Neither command was run against Supabase during implementation.
- Step 6 verification: Docker guard accepted the local test database; workspace typecheck and lint passed; full `pnpm test` passed with 259 tests across 15 files. Integration tests applied migration 008 only to the guarded Docker database. No real Gemini API calls or Supabase connections were made. Nonsense queries return `no_confident_match`; an unchanged document generates zero embeddings, and a one-chunk edit re-embeds only that chunk.
- Step 7 adds migration 009 for tenant-RLS `runs` and append-only `tool_calls`. A `SECURITY DEFINER` ticket-to-tenant resolver exposes only the tenant UUID needed to start a ticket-ID-only run; ordinary ticket reads and writes remain tenant-scoped.
- Migration 009 is pinned to LF in `.gitattributes` so its runner checksum is stable on Windows and Unix; applied migrations remain immutable.
- Step 7 agent behavior: Gemini receives only `get_account_status`, `get_policy`, `search_docs`, `list_tickets`, and `propose_action`; `approve_action` is never declared. Tool ticket IDs and idempotency keys are application-bound, proposals are limited to one attempt per run, and ticket-list outputs omit customer-identifying fields. Ticket/document text is escaped and nonce-delimited as untrusted data.
- Gemini `generateContent` response parts are retained as SDK `Part` values and replayed unchanged in model history, including `thoughtSignature` metadata on text and function-call parts; internal parsed calls remain separate for tool execution. The field name and optional type are verified in installed `@google/genai` 2.32.0 declarations, and replay guidance was checked against [Google's thought-signature documentation](https://aistudio.google.com/docs/thought-signatures).
- Step 7 handoff conditions include low confidence, no confident match for how-to requests, policy rejection/handoff, tool errors, invalid final output after one repair, step/token caps, legal/chargeback/fraud/abuse/threat indicators, prompt-injection indicators, and high-value refund requests. Final decisions use a strict Zod schema and citations must match retrieved documents.
- Step 7 CLI: `pnpm db:seed-ticket --apply` creates a development tenant, default policy, and sample ticket; `pnpm agent:run --ticket <uuid>` uses a scripted fake. `--live` requires explicit `GEMINI_API_KEY`, `GEMINI_MODEL`, and `GEMINI_EMBEDDING_MODEL`; no model default is set. Only the explicitly seeded development ticket receives fake account facts; all other lookups fail closed, and live action execution is disabled, so live mode makes no real account-side changes.
- Agent CLI environment validation projects only `DATABASE_URL` and, for `--live`, the Gemini API, model, and embedding-model settings. Other process variables are ignored; fake mode needs no Gemini settings, blank optional Gemini settings are treated as unset, and validation errors name variables without values. The docs-ingest, seed-tenant, seed-ticket, and migration CLIs do not use strict validation against the full environment.
- Step 7 model research: installed `@google/genai` 2.32.0 types verify the `generateContent`, tool declaration/call, and token-usage APIs. Google model documentation reviewed lists Gemini 4 Carbon/Neon/Hydrogen/Argon, Gemini 3.8 Flash and Live variants, Gemini 3.6 Flash, Gemini 3.5 Flash-Lite, and Gemini 3.1 Flash-Lite among current names. Recommended low-cost development choice: `gemini-3.5-flash-lite`. The editable per-million-token prices in `packages/agent/src/pricing.ts` are explicitly unverified estimates.
- Step 7 verification: workspace typecheck and lint passed. The full guarded suite passed with 304 tests across 18 files, including 34 agent loop fake-client tests, 3 agent CLI environment tests, and Docker integration coverage for migration 009, run persistence, forced RLS, append-only tool-call records, and tenant resolution. Signature replay tests cover signed text/function-call parts, missing signatures, parallel calls, and multi-step history order. No Gemini API calls or Supabase database connections were made. Migration 009 was applied only to the guarded local Docker test database by the integration tests; it has not been applied to Supabase.
- SSL: migration runner uses `ssl: true` for remote (Supabase) connections instead of `{ rejectUnauthorized: false }`.
- Supabase runbook: `docs/RUN_IN_SUPABASE.md` documents the migration runner as preferred, manual steps as fallback, the `ALTER ROLE app_user WITH PASSWORD` command, and check queries. Migrations 001-005 were applied to Supabase; the password and post-apply checks still need a rerun via `pnpm db:migrate --apply`.
- Old prototype folders deleted.

## Git state

- Repo at C:\dev\support-agent
- Commit 1: `docs: project spec and progress log` (Step 1 files)
- Commit 2: `chore: remove old prototype folders` (Step 2 scaffold + cleanup)
- Commit 3: `docs: record full Step 2 progress and Step 3 plan`
- Step 3 implementation and documentation have passed validation; see git history for the corresponding commits.
