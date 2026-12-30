-- Optional standalone storage contract for shared calendar guardrail budgets,
-- reservations, durable alert dedup and unknown-liability retention (#1295 / THE-300, Lane B).
-- Deliberately not registered in runtime migrations so rollback and existing migration
-- history stay unchanged. Provision separately; runtime enforcement is a later lane.
-- This contract stores identifiers, integer counters and timestamps only:
-- no prompt text, response bodies or provider keys.

CREATE TABLE IF NOT EXISTS guardrail_budget_window (
  scope_kind text NOT NULL CHECK (
    scope_kind IN ('org', 'principal', 'key', 'router', 'provider_account')
  ),
  scope_id text NOT NULL CHECK (
    length(scope_id) BETWEEN 1 AND 256
    AND scope_id = btrim(scope_id)
    AND scope_id <> '*'
  ),
  metric text NOT NULL CHECK (
    metric IN ('usd_micros', 'tokens', 'requests_day', 'requests_minute')
  ),
  window_kind text NOT NULL CHECK (window_kind IN ('day', 'month', 'minute')),
  window_key text NOT NULL CHECK (
    (window_kind = 'day' AND window_key ~ '^utc-day:[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    OR (window_kind = 'month' AND window_key ~ '^utc-month:[0-9]{4}-[0-9]{2}$')
    OR (
      window_kind = 'minute'
      AND window_key ~ '^utc-minute:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
    )
  ),
  settled bigint NOT NULL DEFAULT 0 CHECK (settled >= 0),
  held bigint NOT NULL DEFAULT 0 CHECK (held >= 0),
  unknown_retained bigint NOT NULL DEFAULT 0 CHECK (unknown_retained >= 0),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (scope_kind, scope_id, metric, window_kind, window_key) NOT DEFERRABLE,
  CHECK (
    (metric IN ('usd_micros', 'tokens') AND window_kind IN ('day', 'month'))
    OR (metric = 'requests_day' AND window_kind = 'day')
    OR (metric = 'requests_minute' AND window_kind = 'minute')
  )
);

-- Single-organization installation: at most one org scope ID can exist across
-- ALL window metrics and windows; zero org rows remain valid for unconfigured
-- deployments. The trigger below enforces the cross-bucket identity while this
-- index still rejects duplicate org rows for the same budget key.
CREATE UNIQUE INDEX IF NOT EXISTS guardrail_budget_window_single_org_idx
  ON guardrail_budget_window (metric, window_kind, window_key)
  WHERE scope_kind = 'org';

CREATE TABLE IF NOT EXISTS guardrail_budget_reservation (
  reservation_id text PRIMARY KEY NOT DEFERRABLE CHECK (
    length(reservation_id) BETWEEN 1 AND 256
    AND reservation_id = btrim(reservation_id)
  ),
  request_id text NOT NULL CHECK (
    length(request_id) BETWEEN 1 AND 256
    AND request_id = btrim(request_id)
  ),
  status text NOT NULL CHECK (
    status IN ('held', 'settled', 'released', 'unknown_retained', 'denied')
  ),
  scopes_json jsonb NOT NULL CHECK (jsonb_typeof(scopes_json) = 'object'),
  requested_usd_micros bigint CHECK (requested_usd_micros >= 0),
  requested_tokens bigint CHECK (requested_tokens >= 0),
  settled_usd_micros bigint CHECK (settled_usd_micros >= 0),
  settled_tokens bigint CHECK (settled_tokens >= 0),
  window_day_key text NOT NULL CHECK (
    window_day_key ~ '^utc-day:[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ),
  window_month_key text NOT NULL CHECK (
    window_month_key ~ '^utc-month:[0-9]{4}-[0-9]{2}$'
  ),
  payload_digest text NOT NULL CHECK (length(payload_digest) BETWEEN 1 AND 128),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  reconciliation_reason text CHECK (
    reconciliation_reason IS NULL
    OR (
      length(reconciliation_reason) BETWEEN 1 AND 512
      AND reconciliation_reason = btrim(reconciliation_reason)
    )
  ),
  reconciled_by text CHECK (
    reconciled_by IS NULL
    OR (
      length(reconciled_by) BETWEEN 1 AND 256
      AND reconciled_by = btrim(reconciled_by)
    )
  ),
  denial_outcome jsonb CHECK (
    denial_outcome IS NULL OR jsonb_typeof(denial_outcome) = 'object'
  ),
  transition_kind text CHECK (
    transition_kind IS NULL
    OR transition_kind IN ('settle', 'mark_unknown', 'release', 'reconcile')
  ),
  transition_payload jsonb CHECK (
    transition_payload IS NULL OR jsonb_typeof(transition_payload) = 'object'
  ),
  transition_digest text CHECK (
    transition_digest IS NULL OR length(transition_digest) BETWEEN 1 AND 128
  ),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  CHECK (
    (
      status = 'held'
      AND settled_usd_micros IS NULL
      AND settled_tokens IS NULL
      AND reconciliation_reason IS NULL
      AND reconciled_by IS NULL
      AND denial_outcome IS NULL
      AND transition_kind IS NULL
      AND transition_payload IS NULL
      AND transition_digest IS NULL
    )
    OR (
      status = 'denied'
      AND settled_usd_micros IS NULL
      AND settled_tokens IS NULL
      AND reconciliation_reason IS NULL
      AND reconciled_by IS NULL
      AND denial_outcome IS NOT NULL
      AND transition_kind IS NULL
      AND transition_payload IS NULL
      AND transition_digest IS NULL
    )
    OR (
      status = 'unknown_retained'
      AND settled_usd_micros IS NULL
      AND settled_tokens IS NULL
      AND reconciliation_reason IS NULL
      AND reconciled_by IS NULL
      AND denial_outcome IS NULL
      AND transition_kind IS NOT NULL
      AND transition_payload IS NOT NULL
      AND transition_digest IS NOT NULL
    )
    OR (
      status = 'settled'
      AND settled_usd_micros IS NOT NULL
      AND settled_tokens IS NOT NULL
      AND denial_outcome IS NULL
      AND transition_kind IS NOT NULL
      AND transition_payload IS NOT NULL
      AND transition_digest IS NOT NULL
    )
    OR (
      status = 'released'
      AND settled_usd_micros IS NULL
      AND settled_tokens IS NULL
      AND reconciliation_reason IS NOT NULL
      AND denial_outcome IS NULL
      AND transition_kind IS NOT NULL
      AND transition_payload IS NOT NULL
      AND transition_digest IS NOT NULL
    )
  )
);

CREATE INDEX IF NOT EXISTS guardrail_budget_reservation_outstanding_idx
  ON guardrail_budget_reservation (status, window_day_key)
  WHERE status IN ('held','unknown_retained');

CREATE TABLE IF NOT EXISTS guardrail_budget_alert (
  dedup_key text PRIMARY KEY NOT DEFERRABLE CHECK (length(dedup_key) BETWEEN 1 AND 1024),
  scope_kind text NOT NULL CHECK (
    scope_kind IN ('org', 'principal', 'key', 'router', 'provider_account')
  ),
  scope_id text NOT NULL CHECK (
    length(scope_id) BETWEEN 1 AND 256
    AND scope_id = btrim(scope_id)
    AND scope_id <> '*'
  ),
  metric text NOT NULL CHECK (
    metric IN ('usd_micros', 'tokens', 'requests_day', 'requests_minute')
  ),
  window_kind text NOT NULL CHECK (window_kind IN ('day', 'month', 'minute')),
  window_key text NOT NULL CHECK (
    (window_kind = 'day' AND window_key ~ '^utc-day:[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    OR (window_kind = 'month' AND window_key ~ '^utc-month:[0-9]{4}-[0-9]{2}$')
    OR (
      window_kind = 'minute'
      AND window_key ~ '^utc-minute:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'
    )
  ),
  threshold_percent smallint NOT NULL CHECK (threshold_percent BETWEEN 1 AND 100),
  policy_version bigint NOT NULL CHECK (policy_version >= 1),
  kind text NOT NULL CHECK (kind IN ('threshold_alert', 'hard_stop')),
  cap bigint NOT NULL CHECK (cap >= 0),
  settled bigint NOT NULL CHECK (settled >= 0),
  held bigint NOT NULL CHECK (held >= 0),
  unknown_retained bigint NOT NULL CHECK (unknown_retained >= 0),
  projected bigint NOT NULL CHECK (projected >= 0),
  occurred_at timestamptz NOT NULL,
  UNIQUE (scope_kind, scope_id, metric, window_kind, window_key, threshold_percent, policy_version) NOT DEFERRABLE,
  CHECK (
    (kind = 'hard_stop' AND threshold_percent = 100)
    OR (kind = 'threshold_alert' AND threshold_percent BETWEEN 1 AND 99)
  )
);

-- Revisions are monotonic write generations. Updates must strictly increase the
-- revision; direct lowers or no-op writes are rejected by the triggers below.
CREATE OR REPLACE FUNCTION guardrail_budget_window_monotonic_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.revision <= OLD.revision THEN
    RAISE EXCEPTION 'guardrail budget window revision must increase monotonically'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guardrail_budget_window_monotonic_update_trigger
  ON guardrail_budget_window;
CREATE TRIGGER guardrail_budget_window_monotonic_update_trigger
  BEFORE UPDATE ON guardrail_budget_window
  FOR EACH ROW EXECUTE FUNCTION guardrail_budget_window_monotonic_update();

CREATE OR REPLACE FUNCTION guardrail_budget_reservation_monotonic_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.revision <= OLD.revision THEN
    RAISE EXCEPTION 'guardrail budget reservation revision must increase monotonically'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guardrail_budget_reservation_monotonic_update_trigger
  ON guardrail_budget_reservation;
CREATE TRIGGER guardrail_budget_reservation_monotonic_update_trigger
  BEFORE UPDATE ON guardrail_budget_reservation
  FOR EACH ROW EXECUTE FUNCTION guardrail_budget_reservation_monotonic_update();

-- The unique key arbitrates competing first writers across both tables,
-- even when their metrics, calendar buckets and reservation IDs differ.
CREATE TABLE IF NOT EXISTS guardrail_budget_org_singleton (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  org_id text NOT NULL CHECK (org_id COLLATE "C" ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,255}$')
);
REVOKE ALL ON guardrail_budget_org_singleton FROM PUBLIC;

CREATE OR REPLACE FUNCTION guardrail_budget_claim_org(candidate text)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  installed text;
BEGIN
  SELECT org_id INTO installed FROM guardrail_budget_org_singleton WHERE singleton;
  IF NOT FOUND THEN
    INSERT INTO guardrail_budget_org_singleton (org_id) VALUES (candidate)
      ON CONFLICT (singleton) DO NOTHING;
    -- After waiting on a concurrent insert, read the winner in a new statement.
    SELECT org_id INTO installed FROM guardrail_budget_org_singleton WHERE singleton;
  END IF;
  IF installed IS DISTINCT FROM candidate THEN
    RAISE EXCEPTION 'guardrail budget org must match the installed org'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

-- Reapplying this standalone contract must honor previously stored identities.
SELECT guardrail_budget_claim_org(org_id)
FROM (
  SELECT scope_id AS org_id FROM guardrail_budget_window WHERE scope_kind = 'org'
  UNION
  SELECT scopes_json ->> 'orgId' FROM guardrail_budget_reservation
) AS existing WHERE org_id IS NOT NULL;

CREATE OR REPLACE FUNCTION guardrail_budget_window_single_org()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.scope_kind = 'org' THEN
    PERFORM guardrail_budget_claim_org(NEW.scope_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guardrail_budget_window_single_org_trigger
  ON guardrail_budget_window;
CREATE TRIGGER guardrail_budget_window_single_org_trigger
  BEFORE INSERT OR UPDATE ON guardrail_budget_window
  FOR EACH ROW EXECUTE FUNCTION guardrail_budget_window_single_org();

CREATE OR REPLACE FUNCTION guardrail_budget_reservation_single_org()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  scope_array jsonb;
  allocation_array jsonb;
  json_org_id text;
  org_entry jsonb;
BEGIN
  IF jsonb_typeof(NEW.scopes_json) = 'array' THEN
    scope_array := NEW.scopes_json;
  ELSIF jsonb_typeof(NEW.scopes_json -> 'scopes') = 'array' THEN
    scope_array := NEW.scopes_json -> 'scopes';
  ELSE
    scope_array := '[]'::jsonb;
  END IF;
  IF jsonb_typeof(NEW.scopes_json -> 'allocations') = 'array' THEN
    allocation_array := NEW.scopes_json -> 'allocations';
  ELSE
    allocation_array := '[]'::jsonb;
  END IF;
  json_org_id := NEW.scopes_json ->> 'orgId';
  IF jsonb_typeof(NEW.scopes_json -> 'orgId') NOT IN ('null', 'string') THEN
    RAISE EXCEPTION 'guardrail budget reservation orgId must be a string or null'
      USING ERRCODE = '23514';
  END IF;
  FOR org_entry IN
    SELECT entry FROM jsonb_array_elements(scope_array || allocation_array) AS entry
    WHERE entry ->> 'scopeKind' = 'org'
  LOOP
    IF json_org_id IS NULL
       OR jsonb_typeof(org_entry -> 'scopeId') IS DISTINCT FROM 'string'
       OR org_entry ->> 'scopeId' IS DISTINCT FROM json_org_id THEN
      RAISE EXCEPTION 'guardrail budget reservation orgId must match every org entry'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF json_org_id IS NOT NULL THEN
    PERFORM guardrail_budget_claim_org(json_org_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guardrail_budget_reservation_single_org_trigger
  ON guardrail_budget_reservation;
CREATE TRIGGER guardrail_budget_reservation_single_org_trigger
  BEFORE INSERT OR UPDATE ON guardrail_budget_reservation
  FOR EACH ROW EXECUTE FUNCTION guardrail_budget_reservation_single_org();

REVOKE ALL ON guardrail_budget_window, guardrail_budget_reservation, guardrail_budget_alert FROM PUBLIC;
