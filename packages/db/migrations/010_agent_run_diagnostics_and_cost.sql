ALTER TABLE app.runs
  ADD COLUMN cost_micro_dollars bigint NOT NULL DEFAULT 0
    CHECK (cost_micro_dollars >= 0),
  ADD COLUMN output_diagnostics jsonb NOT NULL
    DEFAULT '{"validationAttempts":[]}'::jsonb;

UPDATE app.runs
SET cost_micro_dollars = cost_cents::bigint * 10000;
