# Progress Log

## Current status

Step 1 docs done. Step 2 monorepo scaffold done: pnpm workspace, packages/core (env validation + pino logger), packages/db (pg pool + checkConnection), packages/agent/mcp/executors (placeholders), apps/api (Express /health + graceful shutdown), ESLint/Prettier/Vitest, docker-compose (pgvector), CI workflow. No product features built yet.

## Steps

- [x] Step 1: docs (CLAUDE.md, PROJECT.md, PROGRESS.md, .gitignore, .env.example) — done
- [x] Step 2: monorepo scaffold (pnpm workspace, packages/core/db/agent/mcp/executors, apps/api, tooling, CI) — done
- [ ] Database schema (Postgres, migrations, RLS, pgvector) — placeholder
- [ ] Core types and state machine — placeholder
- [ ] Policy engine — placeholder
- [ ] Tool registry (7 tools) — placeholder
- [ ] Docs ingestion — placeholder
- [ ] Agent loop — placeholder
- [ ] MCP server — placeholder
- [ ] Eval harness — placeholder

## Decisions and notes

- packageManager: pnpm@12.23.0, Node 20+ (engines), .nvmrc pins 24.19.0
- TypeScript: strict ESM, module/moduleResolution NodeNext, noUncheckedIndexedAccess, verbatimModuleSyntax
- Env loader: Zod `loadEnv()` in packages/core; required NODE_ENV, PORT, DATABASE_URL; others optional; fail fast naming bad variable, never printing secrets
- Logger: pino in packages/core, redacts secrets/tokens by key name
- Tests: Vitest workspace; supertest for API; one trivial test in core
- Database: pgvector image, named volume, dev + test databases; checkConnection runs `select 1`
- API: Express `createApp()` factory separate from server start; GET /health (503 when DB down); request id, logging, 404, error handler, graceful shutdown
- Docker is not available in this environment, so `db:up`/DB integration test could not be run locally (verified in CI via pgvector service container)
