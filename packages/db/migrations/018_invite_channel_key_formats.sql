-- Fix invite-created channel credentials to match the formats the API
-- resolvers expect. accept_invite previously generated a 64-hex widget key
-- (resolver requires wk_ + exactly 24 base64url chars) so every invite
-- tenant's widget returned 400 on session creation, and an em_-prefixed
-- 64-hex inbound token inconsistent with initTenantChannel's 32-char token.

CREATE OR REPLACE FUNCTION app.accept_invite(
  p_token_hash text,
  p_user_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
SET row_security = off
AS $$
DECLARE
  v_request app.access_requests%ROWTYPE;
  v_user_email text;
  v_tenant_id uuid;
  v_policy_id uuid;
  v_rules jsonb := $rules$[{"id":"refund-high-usage","priority":100,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"usageLevel","operator":"eq","value":"high"}],"outcome":"deny","retentionOffers":[],"sourceLine":"Refunds are not available when account usage is high."},{"id":"refund-window-expired","priority":90,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"daysSincePayment","operator":"gt","value":14}],"outcome":"deny","retentionOffers":[],"sourceLine":"Refund requests must be made within 14 days of payment."},{"id":"annual-prorated-refund","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"planName","operator":"eq","value":"annual"}],"outcome":"allow","retentionOffers":[],"sourceLine":"Annual-plan refunds within the refund window are prorated and cannot exceed the amount paid."},{"id":"standard-refund-window","priority":70,"conditions":[{"field":"actionType","operator":"eq","value":"refund"},{"field":"daysSincePayment","operator":"lte","value":14}],"outcome":"allow","retentionOffers":[],"sourceLine":"Refund requests must be made within 14 days of payment."},{"id":"cancellation-retention-offer","priority":100,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"none"}],"outcome":"offer_retention","retentionOffers":[{"type":"pause","parameters":{"months":1}},{"type":"discount","parameters":{"percent":30}}],"sourceLine":"Before cancellation, offer a one-month pause or a 30% discount."},{"id":"cancellation-after-decline","priority":90,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"declined"}],"outcome":"allow","retentionOffers":[],"sourceLine":"Cancel only after the customer declines the retention offer."},{"id":"cancellation-retention-pending","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"offered"}],"outcome":"needs_human","retentionOffers":[],"sourceLine":"Cancel only after the customer declines the retention offer."},{"id":"cancellation-retention-accepted","priority":80,"conditions":[{"field":"actionType","operator":"eq","value":"cancellation"},{"field":"retentionOfferState","operator":"eq","value":"accepted"}],"outcome":"deny","retentionOffers":[],"sourceLine":"Do not cancel when the customer accepts a retention offer."},{"id":"default-human-review","priority":-1,"conditions":[],"outcome":"needs_human","retentionOffers":[],"sourceLine":"Requests not covered by this policy require human review."}]$rules$::jsonb;
  v_rule jsonb;
BEGIN
  SELECT r.* INTO v_request
  FROM app.access_requests r
  WHERE r.invite_token_hash = p_token_hash
    AND r.status = 'approved'
    AND r.invite_accepted_at IS NULL
    AND r.invite_expires_at > now()
  FOR UPDATE;
  IF v_request.id IS NULL THEN
    RAISE EXCEPTION 'invite_invalid';
  END IF;

  SELECT u.email INTO v_user_email
  FROM auth.users u
  WHERE u.id = p_user_id;
  IF v_user_email IS NULL OR lower(v_user_email) <> v_request.email THEN
    RAISE EXCEPTION 'invite_user_mismatch';
  END IF;

  INSERT INTO app.tenants (name, plan, status, launch_status)
  VALUES (left(v_request.company, 200), 'launch', 'active', 'draft')
  RETURNING id INTO v_tenant_id;

  INSERT INTO app.tenant_members (tenant_id, user_id, email, role)
  VALUES (v_tenant_id, p_user_id, v_request.email, 'owner');

  INSERT INTO app.policies (tenant_id, version, status)
  VALUES (v_tenant_id, 1, 'active')
  RETURNING id INTO v_policy_id;

  FOR v_rule IN SELECT * FROM jsonb_array_elements(v_rules)
  LOOP
    INSERT INTO app.policy_rules
      (policy_id, priority, conditions, outcome, retention_offers, source_line)
    VALUES (
      v_policy_id,
      (v_rule->>'priority')::integer,
      COALESCE(v_rule->'conditions', '[]'::jsonb),
      v_rule->>'outcome',
      COALESCE(v_rule->'retentionOffers', '[]'::jsonb),
      v_rule->>'sourceLine'
    );
  END LOOP;

  INSERT INTO app.tenant_channels
    (tenant_id, widget_public_key, inbound_email_token)
  VALUES (
    v_tenant_id,
    'wk_' || substr(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 1, 24),
    substr(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 1, 32)
  );

  UPDATE app.access_requests
  SET invite_accepted_at = now()
  WHERE id = v_request.id;

  INSERT INTO app.platform_audit_log (actor_user_id, action, target_type, target_id, detail)
  VALUES (
    p_user_id,
    'invite.accepted',
    'access_request',
    v_request.id::text,
    jsonb_build_object('tenant_id', v_tenant_id)
  );

  RETURN v_tenant_id;
END;
$$;


-- Repair channels rows already created with the unusable formats. The old
-- widget keys never resolved (API requires wk_ + 24 chars), so rotating them
-- breaks nothing that worked.
UPDATE app.tenant_channels
SET widget_public_key = 'wk_' || substr(
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
      1, 24
    ),
    inbound_email_token = substr(
      replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
      1, 32
    ),
    updated_at = now()
WHERE widget_public_key ~ '^wk_[0-9a-f]{64}$'
   OR inbound_email_token ~ '^em_[0-9a-f]{64}$';
