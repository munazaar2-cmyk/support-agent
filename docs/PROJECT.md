# SaaS Support Agent — Project Specification

Status: **Steps 1, 2, 2b, 3, 3b, and 4 complete.** The deterministic policy engine and versioned policy storage are implemented. Next is Step 5: tool registry, executors, and autonomy levels.

## Product

SaaS Support Agent is a multi-tenant AI support agent for small SaaS companies. It works a ticket end to end:

1. reads the customer's question,
2. searches the company's docs,
3. reads the customer's real account (plan, usage, payment state),
4. decides what to do under the company's written policy,
5. proposes an account action (password reset, plan change, refund, cancellation),
6. drafts the reply.

A person approves actions at first. Autonomy is configurable per action type: `suggest`, `approve`, or `automatic`.

## The edge

Refunds and cancellations are decided from the team's own plain-English policy, not a generic script. Before any cancellation, a retention offer (pause, downgrade, discount) is made first per policy; the cancellation proceeds only if the customer declines.

## Agent-native

Every capability is a typed tool. The built-in agent, the dashboard, and customers' own agents (through an MCP server) all call the same tool registry.

## Principles

1. The model proposes and code acts; Gemini never holds credentials or executes.
2. Hard limits live in code, not prompts; a refund cannot exceed what was paid or fall outside the policy window.
3. Ticket text is untrusted input; defend against prompt injection.
4. Every action is auditable and the audit log is append-only.
5. Strict multi-tenancy with Postgres row-level security.
6. Side effects are idempotent, with an action state machine: `proposed`, `approved`, `executing`, `executed`, `failed`, plus `rejected` and `expired`; illegal transitions throw.
7. Everything behind Zod contracts.

## Planned architecture

pnpm TypeScript monorepo.

- `packages/core` — types, action state machine, Zod database schemas, policy engine, tool registry (**implemented foundation**: env validation, pino logger, action contracts, deterministic policy evaluator)
- `packages/db` — Postgres, migrations, RLS, pgvector (**implemented foundation**: pg pool, test-database guard, tenant transaction helper, schema migrations, policy storage, and integration tests)
- `packages/agent` — Gemini agent loop (**scaffolded placeholder only**)
- `packages/mcp` — MCP server over Streamable HTTP, one Server per session (**scaffolded placeholder only**)
- `packages/executors` — Stripe and app-API behind an interface (**scaffolded placeholder only**)
- `apps/api` — Express, pg-boss jobs (**scaffolded**: /health + graceful shutdown only)
- `apps/dashboard` — Next.js, later (**planned, not built**; not created yet)

## Database foundation (Step 3)

- All application tables live in the dedicated `app` schema, not `public`.
- The root tenant identity is `app.tenants.id`; every child table has a `tenant_id` foreign key to it.
- The tables are `tenants`, `tickets`, `messages`, `actions`, `action_events`, and append-only `audit_log`.
- Every tenant table has enabled and forced row-level security. Policies use transaction-local `app.tenant_id`; missing or empty tenant context sees no rows and rejects writes.
- `app_user` is a login role with no superuser, RLS bypass, database creation, or role creation privileges. It has only the required schema/table permissions; it cannot update or delete audit entries.
- Normal API traffic must authenticate as `app_user` so forced RLS is effective; use privileged credentials only for manual migrations/admin work.
- New actions must start as `proposed`; state transitions are enforced both by the database trigger and the typed state machine in `packages/core`. Each valid transition writes an `action_events` row. Audit-log update, delete, and truncate are blocked by triggers.
- `withTenant(tenantId, fn)` validates the UUID and runs its callback in a transaction with the tenant context set locally.
- Numbered migration files are in `packages/db/migrations/`. Apply them to Supabase manually in the order documented in `docs/RUN_IN_SUPABASE.md`; automated tests must use the guarded Docker test database only.

## The 7 tools

| Tool                 | Access                      | Purpose                                                               |
| -------------------- | --------------------------- | --------------------------------------------------------------------- |
| `search_docs`        | Read                        | Searches the company's help center and docs                           |
| `get_account_status` | Read                        | Plan, usage and payment state for one customer                        |
| `list_tickets`       | Read                        | Tickets with status and tag                                           |
| `get_policy`         | Read                        | Reads the current policy for the tenant                               |
| `read_audit_log`     | Read                        | Actions with tool calls and the policy line used                      |
| `propose_action`     | Write (queued for approval) | Proposes a reset, plan change, refund or cancellation with its reason |
| `approve_action`     | Write (needs approver key)  | Approves or rejects a queued action                                   |

## Policy engine

Policy rules are versioned per tenant and include conditions, an outcome (allow, deny, offer retention, or needs human), and their plain-English source line. The deterministic evaluator applies hard limits before policy outcomes; proposal verification returns approved, rejected, or handoff. A sample SaaS refund and cancellation policy is included. Policy persistence is tenant-scoped with forced RLS; policy activation archives the previous active version in the same transaction.

## Phases

- Phase 1 — foundation, agent core, MCP, eval harness (planned, not built)
- Phase 2 — chat widget, email forward, handoff (planned, not built)
- Phase 3 — dashboard and Stripe billing (planned, not built)

## Pricing context

- Launch: $99/mo with 100 resolved tickets
- Growth: $299/mo with 400 resolved tickets
- Extras: $0.80 per extra resolved ticket (Launch), $0.60 per extra resolved ticket (Growth)

## Open decisions

- Which Gemini Flash model name to use (verify the current one)
- What counts as a resolved ticket for billing
- Which helpdesk to integrate first

## Next steps

Step 5 adds the tool registry, executors, and autonomy levels. Step 6 adds tenant-scoped docs and chunks using pgvector; Step 7 adds the agent loop; Step 8 adds the eval harness. Policies and policy rules are implemented in migration 006.
