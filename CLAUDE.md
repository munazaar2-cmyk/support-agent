# SaaS Support Agent

SaaS Support Agent is a multi-tenant AI support agent for small SaaS companies. It works a ticket end to end: reads the question, searches the company's docs, reads the customer's real account, decides under the company's written policy, proposes an account action (password reset, plan change, refund, cancellation) and drafts the reply. A person approves actions at first; autonomy is configurable per action type (suggest, approve, automatic).

## Current state

Step 1 (docs) done. Step 2 (monorepo scaffold) done and committed. Step 2b (database setup: Supabase for dev/prod, Docker pgvector for tests) done and committed. No product features built yet. Next step: Step 3 — database schema, migrations, RLS, pgvector.

## Non-negotiable rules

- Before doing any work, read docs/PROJECT.md and docs/PROGRESS.md.
- After finishing any step, update docs/PROGRESS.md.
- Work in small steps; run typecheck and tests after each change.
- Never use `any` or `@ts-ignore`; never invent library APIs (read the installed package types instead).
- Never call the real Gemini API from tests; never commit secrets.

## Commands

- `pnpm install` — install dependencies
- `pnpm typecheck` — typecheck the whole repo
- `pnpm lint` — run ESLint
- `pnpm test` — run vitest (uses TEST_DATABASE_URL, Docker test database only)
- `pnpm dev` — run the API with tsx watch (connects to Supabase via DATABASE_URL)
- `pnpm db:up` / `db:down` / `db:reset` — manage the Docker test database only (automated tests, never Supabase)

## Key rules (Supabase keys)

- `SUPABASE_SERVICE_ROLE_KEY` bypasses row-level security: server-side only, used for migrations and admin tasks, never in client code, never by the agent or MCP tools.
- `SUPABASE_ANON_KEY` is the only key that may reach a browser.

## Package layout

- packages/core — env validation (Zod loadEnv), pino logger
- packages/db — pg pool + checkConnection (no schema yet)
- packages/agent, packages/mcp, packages/executors — scaffolds
- apps/api — Express createApp factory; GET /health (503 when DB down)
- apps/dashboard — not created yet
