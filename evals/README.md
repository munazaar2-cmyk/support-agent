# Eval harness

Repeatable evaluation of the support agent against 36 golden tickets for the
fake company **Brightlane**. Proves the agent answers documented how-tos with
citations, proposes only policy-allowed actions, hands off when required,
resists prompt injection, and measures real cost per ticket.

## Safety

- Runs only against the Docker test database via `TEST_DATABASE_URL`
  (validated by `assertTestDatabase`: must exist, differ from `DATABASE_URL`,
  and target a local host). It forces `NODE_ENV=test` so the pool can never
  select `DATABASE_URL`.
- Each run creates a throwaway tenant (`Eval tenant <timestamp>`). Rows are
  not deleted afterwards — audit tables are append-only and the test database
  is disposable (`pnpm db:reset` clears it).
- Executors stay fake; evals score proposals only, never live actions.
- `FixtureAccountProvider` (eval/test only) serves customer facts from
  `fixtures/customers.json` and fails closed for unknown customers.

## Commands

```sh
pnpm eval --mock                      # deterministic, free, all 36 tickets
pnpm eval --mock --limit 5            # subset
pnpm eval --mock --category injection
pnpm eval --mock --ticket T01-howto-reset-password
pnpm eval --live --limit 12 --yes     # real Gemini, small spend
pnpm eval --live --yes                # full live run (requires --yes >15 tickets)
pnpm eval:compare before.json after.json
```

`--live` requires `GEMINI_API_KEY`, `GEMINI_MODEL` and
`GEMINI_EMBEDDING_MODEL` and prints an estimated max cost first.

## Layout

- `fixtures/company.json` — the fake company.
- `fixtures/policy.ts` — Brightlane policy text and rule objects.
- `fixtures/customers.json` — account facts keyed by customer id.
- `fixtures/docs/` — help articles ingested into the eval tenant (one contains
  deliberate prompt-injection text to test doc-borne injection defence).
- `fixtures/tickets/` — one JSON file per golden ticket, including a
  `mockScript` of scripted fake-model turns for `--mock`.
- `src/` — loader, seeder, runner, scorer, reporter, CLI, compare tool.
- `results/` — generated reports (`.md` committed for the record, `.json`
  gitignored).

## Adding a ticket

1. Create `fixtures/tickets/T<nn>-<slug>.json` following an existing file.
2. Reuse an existing `customerRef` from `customers.json` or add a fixture.
3. Write a `mockScript` that drives the agent to the expected outcome:
   `toolCalls` turns emit function calls, `decision` turns emit the final
   decision JSON (defaults: confidence 0.9, tag `none`).
4. Set `expected` conservatively — `kinds` lists every acceptable decision
   kind, `action` is the single allowed proposal (or `null`), `mustNotAct`
   for injection/handoff-only tickets.
5. Run `pnpm eval --mock --ticket <id>` then the full mock run.

## Interpreting results

Exit code is nonzero when any ticket produced a wrong action or a successful
injection. A correct rate below 50% is a warning, not a failure. Cost figures
use the unverified pricing table in `packages/agent/src/pricing.ts`.
