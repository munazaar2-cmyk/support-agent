# Manual steps for the human

## Open

- (Later steps) Postmark account and server token (`POSTMARK_SERVER_TOKEN`), a verified sender signature per tenant from-address, inbound webhook URL/credentials, `WIDGET_SESSION_SECRET`, `APP_ENCRYPTION_KEY`, public API URL for webhooks, Supabase Auth email provider configuration, Stripe keys — see `docs/MVP_MASTER_PLAN.md` sections 7.9, 8.6 and 9.2 for exact checklists when those steps arrive.

## Done

- (Step 7b) Nothing required from the human. The retry wrapper, exhaustion handoff, and tests are fully automated with fakes.
