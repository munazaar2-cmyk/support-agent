# SaaS Support Agent

SaaS Support Agent is a multi-tenant AI support agent for small SaaS companies. It works a ticket end to end: reads the question, searches the company's docs, reads the customer's real account, decides under the company's written policy, proposes an account action (password reset, plan change, refund, cancellation) and drafts the reply. A person approves actions at first; autonomy is configurable per action type (suggest, approve, automatic).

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
- `pnpm test` — run vitest
- `pnpm dev` — run the API with tsx watch
- `pnpm db:up` / `db:down` / `db:reset` — docker compose Postgres (pgvector)

## Package layout

- packages/core — env validation (Zod), pino logger
- packages/db — pg pool + checkConnection (no schema yet)
- packages/agent, packages/mcp, packages/executors — scaffolds
- apps/api — Express app; GET /health
