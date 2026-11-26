CREATE OR REPLACE FUNCTION app.enforce_action_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'proposed' THEN
      RAISE EXCEPTION 'New actions must start in proposed status'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NOT (
    (OLD.status = 'proposed' AND NEW.status IN ('approved', 'rejected', 'expired'))
    OR (OLD.status = 'approved' AND NEW.status IN ('executing', 'rejected'))
    OR (OLD.status = 'executing' AND NEW.status IN ('executed', 'failed'))
    OR (OLD.status = 'failed' AND NEW.status = 'executing')
  ) THEN
    RAISE EXCEPTION 'Illegal action transition: % -> %', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  INSERT INTO app.action_events (
    tenant_id,
    action_id,
    from_status,
    to_status,
    actor,
    note
  )
  VALUES (
    NEW.tenant_id,
    NEW.id,
    OLD.status,
    NEW.status,
    COALESCE(NULLIF(current_setting('app.actor', true), ''), current_user::text),
    NULLIF(current_setting('app.action_note', true), '')
  );

  RETURN NEW;
END
$$;

CREATE TRIGGER actions_enforce_transition
  BEFORE INSERT OR UPDATE OF status ON app.actions
  FOR EACH ROW
  EXECUTE FUNCTION app.enforce_action_transition();

CREATE OR REPLACE FUNCTION app.set_action_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END
$$;

CREATE TRIGGER actions_set_updated_at
  BEFORE UPDATE ON app.actions
  FOR EACH ROW
  EXECUTE FUNCTION app.set_action_updated_at();

CREATE OR REPLACE FUNCTION app.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only'
    USING ERRCODE = '55000';
END
$$;

CREATE TRIGGER audit_log_reject_update_delete
  BEFORE UPDATE OR DELETE ON app.audit_log
  FOR EACH ROW
  EXECUTE FUNCTION app.prevent_audit_log_mutation();

CREATE TRIGGER audit_log_reject_truncate
  BEFORE TRUNCATE ON app.audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION app.prevent_audit_log_mutation();
