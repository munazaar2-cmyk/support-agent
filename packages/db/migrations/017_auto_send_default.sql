-- 017: Auto-send agent replies by default. Customer-facing text (answers
-- and clarifying questions) sends without approval unless the tenant opts
-- out via tenant_channels.auto_send_answers = false. Account actions are
-- unaffected — they always follow the per-action autonomy setting.
ALTER TABLE app.tenant_channels
  ALTER COLUMN auto_send_answers SET DEFAULT true;
