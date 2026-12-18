# Final report — Quillion Agents (pre-demo state)

Date: 2026-12-16 · Branch: `fix/everything` (PR #1 → `mvp`) · Product name: Quillion Agents (`PRODUCT_NAME` in `apps/dashboard/src/lib/product.ts`)

## What the product does today

Multi-tenant AI support agent: widget/email ticket in → doc search → account facts → plain-English policy → proposed account action (password reset, plan change, refund, cancellation) → drafted reply. Model proposes, code acts: hard limits in code, model never gets `approve_action`, every action audited. New since the last report: **invite-only onboarding** — public landing page, access-request intake, platform-admin approval, one-time invite links, 8-step onboarding wizard, draft→live launch gating.

## Verified working — real browser, not API calls

`pnpm test:e2e` (Playwright, real Chrome) **passes end-to-end (~1.2 min)**:
landing page → request access → platform admin approves → invite link → set password → onboarding (company, doc upload+embedding, policy test panel, customers CSV, extra docs, live test chat, channels) → launch → embedded widget answers "How do I reset my password?" with a doc-grounded reply.

Also verified live this session: widget greeting, cited answers, auto-sent replies, mobile layout (390px, zero horizontal overflow on all 13 authed routes), dark mode, logout on all screens.

## Gates

- `pnpm typecheck` PASS · `pnpm lint` PASS · `pnpm test` 665+ tests / 52 files PASS (Docker test DB only) · `next build` PASS · bundle-secrets scan PASS · `pnpm test:e2e` PASS.

## Database (Supabase)

Migrations 001–019 applied; all post-apply checks PASS (RLS forced on all tables, `app_user` unprivileged). 017 = auto-send default, 018 = invite channel-key format fix, 019 = invite acceptance without Supabase mailer.

## Fixed this round (real-browser-driven)

- Dashboard CSP blocked **all** JavaScript (nonce + strict-dynamic can never work on static routes) — login/forms/nav were dead while HTML looked fine.
- Widget reply pagination used random-UUID cursor — replies randomly never appeared.
- `accept_invite` generated unusable widget keys (018) and depended on Supabase `signUp` whose confirmation email hit the built-in mailer rate limit (019 — auth user now created in DB, session via password grant).
- Worker/API crashed on transient pg connection errors; async Express errors could crash the process.
- Mobile horizontal overflow on 6 pages; missing mobile nav.
- CSV formula-injection neutralization; e2e secrets moved to env; request-access IP limit raised (was silently dropping submissions).

## Honest gaps — NOT done

- **No real email sending** (Postmark not configured; invites are copied by hand).
- **Account actions are simulated** — `EXECUTOR_MODE=fake` completes them for demos; no real integrations exist.
- **All localhost** — nothing is deployed or internet-accessible.
- Rate limits are in-memory per process; cost-cap checks non-atomic under concurrency.
- Widget CSP uses `'unsafe-inline'` (nonce approach abandoned — documented in SECURITY.md, revisit before public deploy).
- English-only injection detection; citation matching is exact-equality.
- **Test accounts still exist on Supabase** — `scripts/cleanup-test-data.sql` has the exact deletion script; run it before any deploy (it removes devin-*/e2e-*/probe-* users, E2E tenants, and the devin-mvp-test platform admin).
- Eval suite is stale relative to recent agent changes (last full live run predates tool-filtering/prompt changes; mock evals still pass).

## How to run the demo

```powershell
cd C:\dev\support-agent
pnpm demo        # API :3333 + worker + dashboard :3000 (prod build)
```

Then: http://localhost:3000 (sign in), http://localhost:3333/widget-demo?key=<tenant widget key> for the chat widget. Full details: `docs/MANUAL_STEPS.md`.
