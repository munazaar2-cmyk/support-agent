-- 005: Restrict tenants.plan to 'launch' only (single $99/mo plan)
DO $$
DECLARE
    constraint_name text;
BEGIN
    SELECT conname INTO constraint_name
    FROM pg_constraint
    WHERE conrelid = 'app.tenants'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%plan%';

    IF constraint_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE app.tenants DROP CONSTRAINT %I', constraint_name);
    END IF;
END $$;

ALTER TABLE app.tenants ADD CONSTRAINT tenants_plan_check
    CHECK (plan IN ('launch'));
