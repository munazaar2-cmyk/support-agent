# MVP pre-billing: final report

Date: 2026-12-12 · Branch: `mvp` · Tag: `mvp-pre-billing` · Commit: (this commit)

## Built (per step)

- **7b retry wrapper**: done — `withRetry`/`classifyGeminiError`/`RetriesExhaustedError` in `packages/core/src/retry.ts`; wired into Gemini model client, embedder, `search_docs` tool and `runAgent` (model-unavailable handoff); SDK retries disabled.
- **8 eval harness**: done — 36 golden tickets in `evals/`; mock **36/36 correct, 0 wrong actions, 5/5 injections resisted**; live full run **32/36 (88.9%), 0 wrong actions**; live re-check after later agent changes: 11/12 on first-12 sample (91.7%), 0 wrong actions, mean **$0.000812**/ticket, p95 $0.001744, latency p50 3.0s p95 31.2s, model `gemini-3.5-flash-lite`.
- **9 customer data**: done — migration 011 `app.customers`, `DbAccountProvider`, `pnpm customers:import` (CSV/JSON, diff-based upsert, dry-run default).
- **10 API keys, HTTP, MCP**: done — migration 012 `app.api_keys` (hash-only, `sa_live_` format, scopes, kind gating, approver human flag), `/v1/tools`, `/v1/tools/:name`, `/v1/customers:upsert`, `/v1/health`, MCP server at `/mcp` (Streamable HTTP, per-call re-auth).
- **11 intake and replies**: done — migration 013 channels/jobs/outbox, chat widget (`apps/widget`, `/widget.js`), Postmark inbound email (`/v1/inbound/email/:token`), `apps/worker` job runner with daily cost cap and send throttling, tiered customer identity.
- **12 dashboard**: done — migration 014 `app.tenant_members` + `list_memberships`, `apps/dashboard` Next.js app (Supabase Auth, viewer/admin/owner → permissions, nonce CSP, security headers) with Approvals, Tickets, Policy, Autonomy, Action log, Docs, Customers, Channels, API keys screens.
- **13 verification**: done — see below.

## Tests

**621 tests in 46 files; gates: typecheck PASS, lint PASS, test PASS, `next build` PASS, `pnpm eval --mock` PASS.**

Safety properties verified by named tests — full table in `docs/PROGRESS.md` (agent cannot approve; refund hard limits; retention-before-cancel; untrusted-text escaping + 5/5 injection evals; anonymous/email-matched identity guard — 5 new tests added in Step 13; cross-tenant isolation across all 18 tenant tables; API-key hash/scope/revoke/approver rules; no secrets in logs/repo/client bundle; model outage → handoff; daily cost cap).

## Supabase

- Migrations applied historically through 010 (dates in git history). **011–014 are NOT applied** — `pnpm db:migrate --apply` stops on a checksum mismatch for already-applied `001_app_schema_and_role.sql` (stored `035e99bb…` vs current `ff990ef8…`, file changed in commit `90ba7b6`). Reconciliation steps in `docs/MANUAL_STEPS.md`.
- Post-apply checks for 011+: not run (blocked). Table count target after apply: see `docs/RUN_IN_SUPABASE.md` (18 tenant tables + `tenant_members`).
- Live smoke tests run: live eval only (mock + live against Docker test DB). Live Gemini calls this build: ~52 (36-ticket run + 4-ticket rerun + 12-ticket re-check); approximate spend < $0.10.

## Fresh-clone verification

Clean `git clone` → `pnpm install` → `pnpm typecheck` → `pnpm lint` → `pnpm test` (621/621) → `pnpm --filter @support-agent/dashboard build` + bundle-secrets scan: **all PASS**. `pnpm db:up` collided on port 5432 with the already-running test container (environmental, not a repo defect); tests ran against the existing Docker DB. Nothing depended on local state; `.env` had to be copied in (gitignored by design).

## Human tasks still open (from MANUAL_STEPS.md)

1. **BLOCKED**: reconcile the `001` checksum mismatch, then `pnpm db:migrate --apply` for 011–014.
2. Import sample customers; create first API key.
3. Generate `WIDGET_SESSION_SECRET` + `APP_ENCRYPTION_KEY`.
4. `channels:init` per tenant, embed widget, configure identity JWT signing.
5. Postmark account/domain/webhook/catch-all setup.
6. Run `pnpm worker` in production-like environment.
7. Dashboard: Supabase Auth provider + redirect URLs, first user, `members:add --role owner`, env vars, per-screen smoke test.
8. Billing keys/ids (next step — see HANDOFF_BILLING.md).

## Known gaps and risks (candid)

- **Nothing is verified against real Supabase yet** — all DB work is Docker-test-only until the checksum blocker is resolved.
- Live eval ~89–92% correct; occasional unnecessary handoffs (safe direction); 0 wrong actions in ~52 live tickets but the sample is small.
- Gemini pricing unverified; confirm before fixing the $0.80 overage price.
- Email identity is forgeable — money actions need verified widget identity or explicit opt-in; email-matched customers still get account reads.
- `APP_ENCRYPTION_KEY` rotation has no re-encryption path.
- No browser-level E2E tests (Playwright skipped — no browsers); dashboard verified by unit/a11y/header tests + `next build` only.
- Rate limits in-memory per process; worker fairness/cost caps untested at volume.
- `pnpm audit`: 20 findings — all dev-only (vitest/vite/tinypool, surfaces unused) except zod <4.6.6 (no 3.x patch; zod 4 migration deferred; bodies already size-capped). Decisions recorded in PROGRESS.md.
- `.env.example` documents all vars; `STRIPE_*` intentionally absent.

## What I did not do on purpose

Billing, Stripe SDK/packages, billing tables, metering/trial logic, real executors, deploy work, marketing pages. See `docs/HANDOFF_BILLING.md` for the exact billing brief.

## Next step

Billing: see `docs/HANDOFF_BILLING.md`. HARD STOP — waiting for the human.

---

## Update — fix/everything branch (pre-demo hardening)

Everything above describes `mvp` at `mvp-pre-billing`. The `fix/everything` branch adds the invite-only onboarding package, the Quillion Agents dashboard, and a full pre-demo audit. Current verified state:

- **Migrations**: 001–018 ALL applied to Supabase (post-apply checks PASS). 018 fixes invite-created widget keys.
- **Real-browser verified** (Playwright/Chrome, not API calls): landing → request access → admin approve → invite link → set password → onboarding (company, doc upload+embed, policy test, customers CSV, test chat with live agent, launch) → widget answers with doc citation. The only unverified link is the invite *signUp* step itself, blocked by Supabase's built-in email rate limit while "Confirm email" is ON — flip it OFF per MANUAL_STEPS or the full `pnpm test:e2e` passes.
- **Critical fixes this branch**: dashboard CSP blocked ALL JavaScript (nonce+strict-dynamic incompatible with static routes — every button was dead in real browsers); widget reply pagination used random-UUID ordering (replies randomly never appeared); worker/API crashed on transient pg connection errors; invite tenants got unusable widget keys; corrupted dashboard `.env.local` broke doc ingestion; mobile layout had no nav and horizontal overflow on 6 pages.
- **Autonomy**: answers/clarifying/holding/handoff-ack auto-send (per-tenant `auto_send_answers` switch, default ON); account actions follow per-action autonomy (suggest/approve/automatic), hard limits in code, `EXECUTOR_MODE=fake` enables the simulated executor for demos.
- **Honest gaps**: no real email sending (Postmark unset), no real account executors, localhost-only, CSP uses `unsafe-inline` scripts (nonce coverage incomplete — revisit before public deploy), in-memory rate limiter is single-process.
