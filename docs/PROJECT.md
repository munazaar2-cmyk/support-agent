# SaaS Support Agent — Project Specification

Status: **planned, not built.** This document is the source of truth. No application code exists yet.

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

pnpm TypeScript monorepo. All items below are **planned, not built**.

- `packages/core` — types, state machine, policy engine, tool registry (planned, not built)
- `packages/db` — Postgres, migrations, RLS, pgvector (planned, not built)
- `packages/agent` — Gemini agent loop (planned, not built)
- `packages/mcp` — MCP server over Streamable HTTP, one Server per session (planned, not built)
- `packages/executors` — Stripe and app-API behind an interface (planned, not built)
- `apps/api` — Express, pg-boss jobs (planned, not built)
- `apps/dashboard` — Next.js, later (planned, not built)

## The 7 tools

| Tool | Access | Purpose |
|------|--------|---------|
| `search_docs` | Read | Searches the company's help center and docs |
| `get_account_status` | Read | Plan, usage and payment state for one customer |
| `list_tickets` | Read | Tickets with status and tag |
| `get_policy` | Read | Reads the current policy for the tenant |
| `read_audit_log` | Read | Actions with tool calls and the policy line used |
| `propose_action` | Write (queued for approval) | Proposes a reset, plan change, refund or cancellation with its reason |
| `approve_action` | Write (needs approver key) | Approves or rejects a queued action |

## Policy engine

Policy is plain-English text, versioned per tenant, turned into typed rules: conditions, an outcome (allow, deny, offer retention, or needs human), and the source policy line. The agent proposes, and the engine independently verifies against real account data. If they disagree, hand off to a person.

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
