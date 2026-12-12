# SaaS Support Agent

SaaS Support Agent is a multi-tenant AI support agent for small SaaS companies. It works a ticket end to end: reads the question, searches the company's docs, reads the customer's real account, decides under the company's written policy, proposes an account action (password reset, plan change, refund, cancellation) and drafts the reply. A person approves actions at first; autonomy is configurable per action type (suggest, approve, automatic).

Pricing is one $99/month plan with 100 resolved tickets, $0.80 per extra ticket, and a 3-day free trial with no money-back guarantee.

## Current state

Steps 1 through 12 are complete. The tenant database foundation, policy engine, support tools, docs ingestion/search, policy-bound agent loop with Gemini transient-error retry/resilience, the eval harness (mock + live, `pnpm eval`), real customer data (`app.customers`, `DbAccountProvider`, `pnpm customers:import`), the external surface (API keys, `/v1` tool API, `/v1/customers:upsert`, MCP server at `/mcp`), channels (widget, inbound email, worker, `pnpm channels:init`), and the dashboard (`apps/dashboard`, Next.js + Supabase Auth) are implemented. Apply migrations to Supabase manually by following `docs/RUN_IN_SUPABASE.md`; automated tests use only the guarded Docker database. Next: Step 13 — final verification, HANDOFF_BILLING.md, FINAL_REPORT.md.

## Non-negotiable rules

- Before doing any work, read docs/PROJECT.md and docs/PROGRESS.md.
- After finishing any step, update docs/PROGRESS.md.
- Work in small steps; run typecheck and tests after each change.
- Never use `any` or `@ts-ignore`; never invent library APIs (read the installed package types instead).
- Never call the real Gemini API from tests; never commit secrets.
- applied migrations must never be edited; add a new migration instead.
- Never connect automated tests to Supabase; use the guarded Docker test database only.
- Never put an `app_user` password or Supabase key in a file. Apply Supabase migrations manually.
- `APP_USER_PASSWORD` is used only by the migration runner; never put its value in any file.
- Normal API database traffic must authenticate as `app_user` so forced RLS applies; use privileged credentials only for manual migrations/admin work.

## Commands

- `pnpm install` — install dependencies
- `pnpm typecheck` — typecheck the whole repo
- `pnpm lint` — run ESLint
- `pnpm test` — run vitest (uses TEST_DATABASE_URL, Docker test database only)
- `pnpm dev` — run the API with tsx watch (connects to Supabase via DATABASE_URL)
- `pnpm db:up` / `db:down` / `db:reset` — manage the Docker test database only (automated tests, never Supabase)
- `pnpm db:seed-ticket --apply` — create a development tenant, default policy, and sample ticket
- `pnpm agent:run --ticket <uuid> [--live]` — run the fake demo model or configured live Gemini model
- `pnpm keys:create|list|revoke` — manage tenant API keys (`--i-am-a-human` required for approver keys)
- `pnpm eval --mock|--live [--limit N] [--category X] [--ticket ID]...` — run the golden-ticket eval harness against the guarded Docker database (`evals/`)
- `pnpm eval:compare <a.json> <b.json>` — diff two eval reports
- `pnpm customers:import --tenant <uuid> --file <path.csv|json> [--apply]` — dry-run by default; see `docs/CUSTOMERS.md`
- `pnpm worker` — run the background job worker (widget/email replies, docs ingest, run_ticket jobs)
- `pnpm db:migrate [--apply]` / `pnpm db:migrate:test [--apply]` — Supabase / Docker-test migration runner
- `pnpm db:seed-tenant --apply` — create a development tenant with the default policy
- `pnpm docs:ingest --tenant <uuid> --path <dir> [--live]` — ingest documentation into pgvector
- `pnpm channels:init --tenant <uuid> --origin <url>...` — create/rotate widget + inbound-email channel credentials (prints secrets once)
- `pnpm members:add|list` — manage dashboard workspace memberships (`--tenant --email --role --user-id`)
- `pnpm --filter @support-agent/dashboard dev|build` — run/build the Next.js dashboard
- `pnpm --filter @support-agent/widget build` — build the embeddable widget bundle (`/widget.js`)

## Key rules (Supabase keys)

- `SUPABASE_SERVICE_ROLE_KEY` bypasses row-level security: server-side only, used for migrations and admin tasks, never in client code, never by the agent or MCP tools.
- `SUPABASE_ANON_KEY` is the only key that may reach a browser.

## Package layout

- packages/core — env validation (Zod loadEnv), pino logger
- packages/db — pg pool, migrations, RLS, tenant transactions, and Docker-only integration tests
- packages/agent — ticket-bound agent loop, Gemini/fake model clients, guarded support-tool calls
- packages/mcp — MCP server over Streamable HTTP at `/mcp` (key-authenticated sessions, per-call re-auth)
- packages/executors — scaffolds; live account and action integrations are not configured
- apps/api — Express createApp factory; GET /health (503 when DB down), /v1 tool API, /mcp MCP server
- apps/dashboard — Next.js App Router dashboard (Supabase Auth, per-action authorization, approvals/tickets/policy/autonomy/action log/docs/customers/channels/API keys)
