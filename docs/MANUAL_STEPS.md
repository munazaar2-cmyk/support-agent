# Manual steps for the human

## Open

- (Steps 9–11) BLOCKED — Supabase migration apply fails with a checksum mismatch on `001_app_schema_and_role.sql`: stored `035e99bb…`, current file `ff990ef8…`. The runner correctly stops. The stored checksum was recorded when 001 was first applied; the file was later changed (commit `90ba7b6` "restore applied migration 001 checksum" added 2 lines) without updating Supabase's `public.schema_migrations`. Options: (a) if the 2 added lines are comment/no-op, update the stored checksum in `public.schema_migrations` to `ff990ef883666150490877f2c4b35cb787f743bbe824abe1db68a5596fa158d4` via the Supabase SQL editor, then re-run `pnpm db:migrate --apply`; or (b) reconcile manually per `docs/RUN_IN_SUPABASE.md`. Do NOT edit the migration file. Until resolved, `pnpm db:migrate --apply` cannot apply 011–013. Dry run (`pnpm db:migrate`) lists all files and does not connect, so it cannot show real pending status — use the read-only status query in the runbook. Then import 3 fake customers for the dev tenant so smoke tests have data:
  1. Create the dev tenant if needed: `pnpm db:seed-tenant --apply` (note the printed tenant UUID).
  2. Save `docs/examples/customers.example.csv` (already fake data) and run `pnpm customers:import --tenant <uuid> --file docs/examples/customers.example.csv` to preview, then again with `--apply`.
- (Step 10) Create the first API key against Supabase, e.g. `pnpm keys:create --tenant <uuid> --name "dev" --kind read --tools list_tickets,get_policy,search_docs,get_account_status` — store the printed key in your secret store; it is shown once.
- (Step 10) To smoke-test MCP locally: run `pnpm dev` (connects to Supabase), point a client at `http://localhost:<PORT>/mcp` with `Authorization: Bearer <key>` — see `docs/MCP.md`.
- (Step 11) Generate the two new secrets and add them to `.env` (never commit them):
  - `WIDGET_SESSION_SECRET` — any long random string, e.g. `openssl rand -base64 48`.
  - `APP_ENCRYPTION_KEY` — exactly 32 random bytes, base64: `openssl rand -base64 32`.
- (Step 11) Initialize a tenant's chat/email channels: `pnpm channels:init --tenant <uuid> --origin https://your-site.example [--origin ...] [--from support@your-domain.com] [--from-name "Support"] [--reply-to-domain replies.your-domain.com] [--notify ops@your-domain.com]`. It prints the widget public key plus one-time secrets (widget secret, inbound webhook path + secret) — store them all in your secret store; re-running rotates them.
- (Step 11) Embed the widget on your site: `<script src="https://<api-host>/widget.js" data-key="wk_..." async></script>`. For a logged-in customer identity, set `window.SupportAgent = { identityToken: '<HS256 JWT>' }` before the script loads — the JWT must be signed with the widget secret, use `aud` = the `wk_` public key, `sub` = customer ref, and may carry `email`.
- (Step 11) Postmark setup (only when ready to receive real email):
  1. Create a Postmark account + server; put the server API token in `POSTMARK_SERVER_TOKEN`.
  2. Verify your sending domain/signature in Postmark for the tenant `from_address`.
  3. Configure the inbound webhook to POST to `https://<api-host>/v1/inbound/email/<inbound-token>` (printed by `channels:init`) with HTTP Basic auth — any username, password = the inbound secret (or send it as `X-Inbound-Secret`).
  4. Set up a catch-all/inbound address on `reply_to_domain` that forwards to Postmark inbound (e.g. `support+<token>@reply.your-domain.com`).
- (Step 11) Run the background worker wherever the API runs: `pnpm worker` (needs `DATABASE_URL`, `POSTMARK_SERVER_TOKEN`, `WIDGET_SESSION_SECRET`, `APP_ENCRYPTION_KEY`, Gemini vars; `WORKER_CONCURRENCY` optional, default 2). Without `POSTMARK_SERVER_TOKEN`, email sends stay queued and retry every 30 minutes — widget replies still work.
- (Step 11) Local webhook smoke test: expose the API publicly (e.g. `cloudflared tunnel --url http://localhost:<PORT>` or ngrok), point Postmark's inbound webhook at the tunnel URL, send a real email, and watch `pnpm worker` logs + the ticket in the DB.
- (Step 12) Dashboard (apps/dashboard) setup:
  1. Apply migrations 011–014 to Supabase first (blocked by the 001 checksum issue above — resolve that first).
  2. In Supabase Auth settings: enable the Email provider, set the Site URL to your dashboard origin, and add redirect URLs for `https://<dashboard>/auth/callback` and `http://localhost:3000/auth/callback` for local dev.
  3. Create the first login user in Supabase Auth (Authentication → Users → Add user). Copy its `auth.users.id` UUID.
  4. Grant workspace membership: `pnpm members:add --tenant <uuid> --email <email> --role owner --user-id <uuid>` (roles: viewer < admin < owner; see `pnpm members:list`). Without a membership row the user lands on `/no-workspace`.
  5. Set dashboard env vars in `apps/dashboard/.env.local` (or the shell env): `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `DATABASE_URL` (the app_user connection string — server-side only), `DASHBOARD_ORIGIN` (e.g. `http://localhost:3000`). `pnpm --filter @support-agent/dashboard dev` to run on :3000.
  6. Smoke test each screen once against Supabase (login, approvals, tickets, policy, autonomy, actions, docs, customers, channels, api-keys). Automated coverage exists for authz, headers, CSP, XSS, a11y and client-bundle secrets; a Playwright end-to-end smoke was skipped because no browsers are installed — install Playwright browsers if you want that layer.
- (Later steps) Stripe keys (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) — billing is explicitly post-MVP; see `docs/MVP_MASTER_PLAN.md` section 9.2 and the upcoming `docs/HANDOFF_BILLING.md`.

## Done

- (Step 7b) Nothing required from the human. The retry wrapper, exhaustion handoff, and tests are fully automated with fakes.
