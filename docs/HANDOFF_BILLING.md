# Handoff: billing step (post-MVP)

This document is the complete brief for the billing build. **Nothing in this
file has been implemented** — per the MVP plan, billing, Stripe packages,
metering and trial logic were deliberately left out. Do not start until the
human approves and supplies the keys listed at the bottom.

## What exists now

A working multi-tenant AI support agent MVP on branch `mvp` (tag
`mvp-pre-billing`). All gates green: typecheck, lint, 621 tests, `next build`,
mock eval 36/36.

### Run each piece locally

Prereqs: Node 24, pnpm 12, Docker (`pnpm db:up` for the test DB), a `.env`
with `DATABASE_URL`/`TEST_DATABASE_URL`/`APP_USER_PASSWORD` (see
`.env.example`; secrets never committed).

| Piece | Command | Notes |
|---|---|---|
| API | `pnpm dev` | Express on `PORT`; `/health`, `/v1/*`, `/mcp`, `/v1/widget/*`, `/v1/inbound/email/:token`, `/widget.js` |
| Worker | `pnpm worker` | Polls `app.jobs`; needs `DATABASE_URL`, `WIDGET_SESSION_SECRET`, `APP_ENCRYPTION_KEY`, Gemini vars; `POSTMARK_SERVER_TOKEN` optional (email queues without it) |
| Widget bundle | `pnpm --filter @support-agent/widget build` | Produces the IIFE served at `/widget.js` |
| Dashboard | `pnpm --filter @support-agent/dashboard dev` | Next.js on :3000; needs `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `NEXT_PUBLIC_*` pair, `DATABASE_URL`, `DASHBOARD_ORIGIN`; login via Supabase Auth + `pnpm members:add` for workspace access |
| MCP | — | Served by the API at `/mcp`; point an MCP client at it with `Authorization: Bearer <sa_live_…>` (see `docs/MCP.md`) |
| Eval | `pnpm eval --mock` / `pnpm eval --live [--limit N]` | Golden-ticket harness in `evals/`; results in `evals/results/` |
| Compare evals | `pnpm eval:compare <a.json> <b.json>` | Diff two reports |
| CLIs | `pnpm db:seed-tenant --apply`, `pnpm db:seed-ticket --apply`, `pnpm agent:run --ticket <uuid> [--live]`, `pnpm docs:ingest --tenant <uuid> --path <dir> [--live]`, `pnpm customers:import --tenant <uuid> --file <f> [--apply]`, `pnpm keys:create|list|revoke`, `pnpm channels:init --tenant <uuid> --origin <url>…`, `pnpm members:add|list` | All documented in `CLAUDE.md` Commands |
| DB migrations | `pnpm db:migrate` (dry list) / `pnpm db:migrate --apply` (Supabase) / `pnpm db:migrate:test --apply` (Docker) | **Blocked on Supabase**: checksum mismatch on applied `001_app_schema_and_role.sql` — see `docs/MANUAL_STEPS.md`; 011–014 pending until reconciled |

## Open human tasks

Copy of the open items in `docs/MANUAL_STEPS.md`:

- **BLOCKED**: Supabase migration apply fails on the `001` checksum mismatch
  (stored `035e99bb…` vs file `ff990ef8…`, changed in commit `90ba7b6`).
  Fix per `docs/MANUAL_STEPS.md` (update stored checksum if the diff is a
  no-op, then re-run `pnpm db:migrate --apply` to apply 011–014).
- Import 3 fake customers for the dev tenant (`customers:import` dry-run then `--apply`).
- Create the first API key (`pnpm keys:create … --kind read …`).
- Generate `WIDGET_SESSION_SECRET` and `APP_ENCRYPTION_KEY` into `.env`.
- `pnpm channels:init` per tenant; embed `<script src="…/widget.js" data-key="wk_…">`;
  optional `window.SupportAgent.identityToken` JWT for verified identity.
- Postmark account/server, verified sending domain, inbound webhook →
  `/v1/inbound/email/<token>` (Basic auth = inbound secret), catch-all on
  `reply_to_domain`.
- Run `pnpm worker` wherever the API runs.
- Dashboard: Supabase Auth email provider + redirect URLs, first user,
  `pnpm members:add --role owner`, env vars, per-screen smoke test.
- (This step) Stripe keys/product/price ids/portal config — see below.

## What the billing step must build

Do NOT build any of this now. When approved:

### Stripe Billing shape

- One product, one price: **$99/month including 100 resolved tickets**, plus
  a **metered price of $0.80 per extra resolved ticket**, **3-day free trial**,
  **no money-back guarantee**, card required at trial start (confirm this
  decision with the human).
- Keys/ids needed from the human: `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, product id, both price ids (licensed + metered),
  and a Stripe customer portal configuration.

### Metering: "resolved ticket"

Open decision — propose this default and confirm: a ticket counts as resolved
for a billing month when **no customer inbound message arrives within 72 hours
after the agent's last outbound `answer`/executed action**, or when a human
marks it resolved in the dashboard (the `resolved` status already exists and
`actions.mark_done`/ticket status updates exist). Implementation sketch:

- New migration (015+): `app.billing_accounts` (tenant_id, stripe_customer_id,
  stripe_subscription_id, status, trial_end) and `app.usage_records`
  (tenant_id, ticket_id UNIQUE for idempotent counting, resolved_at, month).
- A worker job or DB trigger marks tickets resolved on the 72h rule; count
  per tenant per UTC month; report overage to Stripe via the metered price.

### Webhooks

- Endpoint on `apps/api` (e.g. `POST /v1/billing/webhook`) with
  `stripe.webhooks.constructEvent` signature verification.
- Handle: `checkout.session.completed`, `customer.subscription.created/
  updated/deleted`, `invoice.paid`, `invoice.payment_failed`.
- Idempotency by Stripe event id (store processed ids); all handlers
  tenant-scoped and safe to replay.
- Dunning: on `invoice.payment_failed` set tenant status `past_due`; the
  worker should check tenant billing status before running `run_ticket` jobs
  and send a polite holding reply instead of agent work when unpaid/grace
  expired. Gate at job-claim or run time — decide and document.

### Trial logic

- 3-day trial starting at checkout; `trial_end` on the subscription.
- At trial end without payment method success → subscription cancelled →
  tenant status `unpaid`/`canceled` → agent pauses (same gate as dunning).
- Decide what happens to in-flight tickets (propose: finish current run,
  queue a "we'll be back" holding message, stop new runs).

### Dashboard Billing screen

- Plan name, status, trial days left, usage this period (resolved count,
  included 100, extra count × $0.80), next invoice amount, invoices list,
  "Manage billing" button linking to a Stripe customer portal session
  (portal configuration created in Stripe dashboard, link generated
  server-side with the restricted key).
- New permission likely `billing.view`/`billing.manage` in
  `packages/core/src/authz.ts` (owner only by default).

## Known gaps to schedule next

- Real executors: Stripe refunds + subscription changes via a **restricted
  key per tenant** (customers connect their own Stripe), plus a generic
  outbound-webhook executor. `packages/executors` is a scaffold only.
- Live account sync from Stripe instead of CSV/JSON imports.
- Public deploy: hosting for API/worker/dashboard, domains, TLS,
  `NODE_EXTRA_CA_CERTS` on the host, monitoring, backups.
- Status page; Redis/shared-store rate limiting if >1 API process;
  email deliverability (SPF/DKIM/DMARC for Postmark); privacy policy + terms.
- zod 4 migration (GHSA-mrhx-c7xc-m3w5); vitest 3 upgrade (dev-only
  advisories); Playwright smoke suite; pnpm audit re-run.

## Risks observed during the build (candid)

- **Supabase migrations 011–014 are NOT applied** — the `001` checksum
  mismatch blocks `db:migrate --apply`. Everything works on Docker; nothing
  is verified against the real Supabase project until the human reconciles.
- Live eval is 91.7% on a 12-ticket sample (32/36 = 88.9% on the earlier full
  run); model variance produces occasional unnecessary handoffs (safe
  direction) — no wrong actions observed, but the sample is small.
- Gemini pricing is an unverified estimate; measure real spend from
  `runs.cost_micro_dollars` before setting the $0.80 overage price in stone.
- Email identity is forgeable by design — money actions require verified
  widget identity or explicit tenant opt-in (`email_identity_allows_actions`);
  phishing a customer's email still yields read access to account facts.
- `APP_ENCRYPTION_KEY` rotation has no re-encryption path; losing it means
  re-issuing all channel secrets.
- Dashboard has no automated end-to-end browser test (Playwright skipped —
  no browsers installed); authz/headers/CSP/XSS/a11y are unit-tested only.
- Worker fairness caps at 3 running jobs/tenant and a $5/day model-spend
  default — untested at real production volume.
- Rate limits are in-memory per process; multi-instance deploys need a
  shared store.

## What was NOT done on purpose

Billing, Stripe SDK, billing tables, metering/trial logic, real executors,
deploy work, marketing pages. Tag `mvp-pre-billing` marks the hard stop.
