# Manual steps for the human

## Open

- (Step 9) Apply migration 011 to Supabase: `pnpm db:migrate --apply` (after migrations 006-010 are also applied — apply all pending in order). Then import 3 fake customers for the dev tenant so smoke tests have data:
  1. Create the dev tenant if needed: `pnpm db:seed-tenant --apply` (note the printed tenant UUID).
  2. Save `docs/examples/customers.example.csv` (already fake data) and run `pnpm customers:import --tenant <uuid> --file docs/examples/customers.example.csv` to preview, then again with `--apply`.
- (Step 10) Apply migration 012 to Supabase: `pnpm db:migrate --apply`. Then create the first API key against Supabase, e.g. `pnpm keys:create --tenant <uuid> --name "dev" --kind read --tools list_tickets,get_policy,search_docs,get_account_status` — store the printed key in your secret store; it is shown once.
- (Step 10) To smoke-test MCP locally: run `pnpm dev` (connects to Supabase), point a client at `http://localhost:<PORT>/mcp` with `Authorization: Bearer <key>` — see `docs/MCP.md`.
- (Later steps) Postmark account and server token (`POSTMARK_SERVER_TOKEN`), a verified sender signature per tenant from-address, inbound webhook URL/credentials, `WIDGET_SESSION_SECRET`, `APP_ENCRYPTION_KEY`, public API URL for webhooks, Supabase Auth email provider configuration, Stripe keys — see `docs/MVP_MASTER_PLAN.md` sections 7.9, 8.6 and 9.2 for exact checklists when those steps arrive.

## Done

- (Step 7b) Nothing required from the human. The retry wrapper, exhaustion handoff, and tests are fully automated with fakes.
