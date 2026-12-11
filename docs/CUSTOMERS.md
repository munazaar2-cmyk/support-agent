# Customer import

The agent reads account facts from `app.customers`. Import them with:

```bash
pnpm customers:import --tenant <uuid> --file customers.csv          # dry run
pnpm customers:import --tenant <uuid> --file customers.csv --apply  # write
```

Dry run is the default: it parses and validates every row, prints counts and what would be inserted, updated, or left unchanged, and writes nothing. `--apply` upserts in transactions of 500 rows. Re-importing the same file is safe — unchanged rows are detected and skipped.

Limits: 5 MB per file, 50,000 rows. Files with duplicate `customer_ref` values are rejected.

## CSV format

Header row required. Columns:

`customer_ref,email,display_name,plan_name,billing_interval,subscription_status,amount_paid_cents,last_payment_at,usage_level,prior_refund_count,retention_offer_state`

- `customer_ref` — the reference stored on tickets (required, unique per tenant)
- `email`, `display_name` — optional
- `plan_name` — required
- `billing_interval` — `monthly` or `annual` (default `monthly`)
- `subscription_status` — `active`, `trialing`, `past_due`, `paused`, or `cancelled` (required)
- `amount_paid_cents` — integer cents (required)
- `last_payment_at` — any date format `Date.parse` accepts, e.g. `2025-01-15T10:00:00Z`
- `usage_level` — `none`, `low`, `medium`, `high` (default `low`)
- `prior_refund_count` — integer (default `0`)
- `retention_offer_state` — `none`, `offered`, `declined`, `accepted` (default `none`)

Any other column is rejected unless named with `--extra-columns a,b`, in which case it is stored under `extra` (never shown to the model). A JSON file is an array of objects with the same snake_case keys; `extra` may also be an object.

See `docs/examples/customers.example.csv` for a working example (fake data).
