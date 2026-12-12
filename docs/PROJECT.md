# SaaS Support Agent — Project Specification

Status: **Steps 1 through 8 complete.** The deterministic policy engine, support tools, autonomy settings, docs ingestion/search, policy-bound agent loop with retry resilience, and the eval harness are implemented. Next is Step 9: real customer data. Measured eval cost is about $0.00044 per ticket on the dev model (`gemini-3.5-flash-lite`, unverified pricing estimate).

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
- `packages/db` — Postgres, migrations, RLS, pgvector (**implemented**: pg pool, test-database guard, tenant transaction helper, policy storage, docs/chunks with 768-dimensional embeddings, ingestion, search, agent-run persistence, and integration tests)
- `packages/agent` — Gemini agent loop (**implemented**: model interface, fake/Gemini clients, tenant-bound tools, validated decisions, handoffs, caps, and CLI)
- `packages/mcp` — MCP server over Streamable HTTP, one Server per session, mounted at `/mcp` (**implemented**: key-authenticated sessions, per-call re-auth, registry-derived tools)
- `packages/executors` — Stripe and app-API behind an interface (**scaffolded placeholder only**)
- `apps/api` — Express (**implemented**: /health, `/v1` tool API with API-key auth, `/mcp` MCP server, `/v1/widget` sessions/messages/poll, `/v1/inbound/email/:token` Postmark webhook, `/widget.js` static bundle; no job queue — `apps/worker` polls `app.jobs` instead)
- `apps/dashboard` — Next.js App Router + Supabase Auth + Tailwind (**implemented**: approvals, tickets, policy, autonomy, action log, docs, customers, channels, API keys; per-action authorization, nonce CSP, security headers)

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
- Migration 008 adds tenant-scoped `documents` and `chunks` with forced RLS, 768-dimensional pgvector embeddings, and cosine HNSW indexing.
- Migration 009 adds tenant-scoped `runs` and append-only `tool_calls`. A restricted ticket-to-tenant resolver supports UUID-only agent CLI input without an unscoped ticket query.
- The docs CLI ingests local Markdown, text, and HTML files or public HTTP(S) URLs. Public URL ingestion validates resolved addresses and redirects, enforces robots.txt, timeouts, page limits, and response-size limits.
- `search_docs` returns tenant-filtered, score-thresholded passages. Results are labeled as untrusted document data, with embedded boundary markers escaped.
- The Gemini embedder requires an explicit `GEMINI_EMBEDDING_MODEL`; tests and default CLI ingestion use a deterministic fake and never call Gemini.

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

The agent exposes only `get_account_status`, `get_policy`, `search_docs`, `list_tickets`, and `propose_action`; it never exposes `approve_action` or `read_audit_log`. It fixes tool ticket IDs from the database record, strips identifying details from ticket-list results, and hands off on tool errors, policy rejection, low confidence, caps, legal/chargeback/fraud/abuse/threat language, prompt-injection indicators, or missing how-to evidence. Ticket and document contents are escaped and wrapped as untrusted data.

Step 7 adds `pnpm db:seed-ticket --apply` and `pnpm agent:run --ticket <uuid> [--live]`. The default CLI uses a scripted fake model and fake embeddings. `--live` requires explicit Gemini API, model, and embedding-model configuration. Only the seeded development ticket has fake account facts; other account lookups fail closed, and all live action execution is disabled until real provider integrations are implemented. The configurable token price estimates are explicitly unverified and must be checked before production use.

## Policy engine

Policy rules are versioned per tenant and include conditions, an outcome (allow, deny, offer retention, or needs human), and their plain-English source line. The deterministic evaluator applies hard limits before policy outcomes; proposal verification returns approved, rejected, or handoff. A sample SaaS refund and cancellation policy is included. Policy persistence is tenant-scoped with forced RLS; policy activation archives the previous active version in the same transaction.

## Phases

- Phase 1 — foundation, agent core, MCP, eval harness (done through Step 10)
- Phase 2 — chat widget, email forward, handoff (done through Step 11)
- Phase 3 — dashboard (done); Stripe billing remains post-MVP
- Phase 4 — billing (planned, not built)

## Pricing context

- Single Launch plan: $99/month with 100 resolved tickets; $0.80 per additional resolved ticket
- Free trial: 3 days; no money-back guarantee

## Channels (Step 11)

Three intake surfaces feed the same ticket pipeline: the embeddable chat widget (`apps/widget`, Shadow DOM, `/widget.js`, optional signed customer-identity JWT), inbound email via Postmark (`/v1/inbound/email/:token`, RFC threading, auto-reply/loop filtering), and direct API/MCP tool calls. `apps/worker` (`pnpm worker`) claims `app.jobs` (run_ticket, send_message, ingest_docs) with per-tenant fairness, a daily model-spend cap, email send throttling, and an `app.outbound_messages` outbox with `pending_approval` gating. Identity is tiered: verified widget JWT > api/dashboard channel > email-matched (read-only, actions stay "suggest" unless the tenant opts in) > anonymous (fails closed).

## Dashboard (Step 12)

`apps/dashboard` is a Next.js App Router app using Supabase Auth (email/password) for login and `app.tenant_members` roles (viewer/admin/owner) mapped to permissions in `packages/core/src/authz.ts`. Screens: Approvals (approve/reject/edit proposed actions, approve/edit replies, rerun), Tickets (list, detail with run trace, internal notes), Policy (versioned rule editor + tester + activation), Autonomy (per-action suggest/approve/automatic), Action log (filterable audit + CSV export), Docs (ingest/search), Customers (list/import), Channels (init/rotate credentials, settings), API keys (create/list/revoke). Every server action re-checks permission, Zod-validates input, and all DB access runs as `app_user` under forced RLS. Nonce-based CSP and full security headers are set in middleware; a build-time scan asserts no secrets reach client bundles.

## API surface (Steps 10–11)

| Surface | Path | Auth |
|---|---|---|
| Health | `GET /health` | none |
| Tool API | `GET /v1/tools`, `POST /v1/tools/:name`, `POST /v1/customers:upsert`, `GET /v1/health` | bearer API key (`sa_live_…`, hashed, scoped, revocable) |
| MCP | `/mcp` (Streamable HTTP) | bearer API key, re-authed per call |
| Widget | `POST /v1/widget/sessions`, `POST /v1/widget/messages`, `GET /v1/widget/messages` | widget public key + Origin, then session token |
| Inbound email | `POST /v1/inbound/email/:token` | path token + shared secret (header or Basic) |
| Static | `GET /widget.js` | none |
| Dashboard | Next.js app | Supabase session + tenant membership |

## Measured cost (live eval, gemini-3.5-flash-lite)

12-ticket live sample (2026-12-12): mean **$0.000812**/ticket, p95 $0.001744; latency p50 3.0s, p95 31.2s. Full 36-ticket live run earlier: 32/36 correct (88.9%), 0 wrong actions. Mock harness: 36/36, 0 wrong actions, 5/5 injections resisted. Pricing estimates remain unverified — confirm before production.

## Open decisions

- What counts as a resolved ticket for billing
- Which helpdesk to integrate first
- Verify current Gemini pricing before production use

## Next steps

The MVP is feature-complete through Step 12 (dashboard). Remaining pre-billing work is verification and handoff docs (Step 13): `docs/HANDOFF_BILLING.md` specifies the Stripe billing build, `docs/FINAL_REPORT.md` summarizes the MVP. Billing, real executors and deploy are explicitly out of scope until the human approves.
