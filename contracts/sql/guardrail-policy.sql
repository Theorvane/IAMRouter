-- Optional standalone storage contract for scoped guardrails and administrator-reviewed
-- retention/ZDR attestations (#1292 / THE-300, Lane A).
-- Deliberately not registered in runtime migrations so rollback and existing migration
-- history stay unchanged. Provision separately; runtime enforcement is a later lane.
-- This contract stores metadata only: no prompt text, response bodies or provider keys.

CREATE TABLE IF NOT EXISTS guardrail_policy_scope (
  scope_kind text NOT NULL CHECK (
    scope_kind IN ('org', 'principal', 'key', 'router', 'provider_account')
  ),
  scope_id text NOT NULL CHECK (
    length(scope_id) BETWEEN 1 AND 256
    AND scope_id = btrim(scope_id)
    AND scope_id <> '*'
  ),
  version bigint NOT NULL CHECK (version >= 1),
  generation bigint NOT NULL CHECK (generation >= 1),
  require_zdr boolean NOT NULL DEFAULT false,
  session_affinity_enabled boolean NOT NULL DEFAULT false,
  allowed_providers text[],
  denied_providers text[] NOT NULL DEFAULT '{}',
  allowed_models text[],
  denied_models text[] NOT NULL DEFAULT '{}',
  allowed_regions text[],
  denied_regions text[] NOT NULL DEFAULT '{}',
  daily_usd_micros bigint CHECK (daily_usd_micros IS NULL OR daily_usd_micros >= 0),
  monthly_usd_micros bigint CHECK (monthly_usd_micros IS NULL OR monthly_usd_micros >= 0),
  daily_tokens bigint CHECK (daily_tokens IS NULL OR daily_tokens >= 0),
  monthly_tokens bigint CHECK (monthly_tokens IS NULL OR monthly_tokens >= 0),
  requests_per_minute integer CHECK (requests_per_minute IS NULL OR requests_per_minute >= 1),
  requests_per_day integer CHECK (requests_per_day IS NULL OR requests_per_day >= 1),
  alert_threshold_percent smallint NOT NULL DEFAULT 80 CHECK (alert_threshold_percent BETWEEN 1 AND 99),
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 256),
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (scope_kind, scope_id) NOT DEFERRABLE
);

-- Single-organization installation: at most one org scope row, while zero org rows
-- remain valid for intentionally unconfigured deployments.
CREATE UNIQUE INDEX IF NOT EXISTS guardrail_policy_scope_single_org_idx
  ON guardrail_policy_scope ((true))
  WHERE scope_kind = 'org';

CREATE TABLE IF NOT EXISTS provider_retention_attestation (
  attestation_id text PRIMARY KEY NOT DEFERRABLE CHECK (length(attestation_id) BETWEEN 1 AND 256),
  provider_kind text NOT NULL CHECK (length(provider_kind) BETWEEN 1 AND 128),
  origin text NOT NULL CHECK (
    length(origin) <= 512
    AND origin ~ '^https://[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$'
    AND origin !~ '[.][0-9]+(:[0-9]+)?$'
    AND length(COALESCE(substring(origin from '^https://([^/?#:@]+)'), '')) <= 253
    AND COALESCE(substring(substring(origin from '^https://([^/?#:@]+)'), '[^.]*$'), '') ~ '[A-Za-z]'
  ),
  path text NOT NULL CHECK (path LIKE '/%' AND length(path) BETWEEN 1 AND 512),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 128),
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  credential_revision_kind text NOT NULL CHECK (credential_revision_kind IN ('string','number')),
  credential_revision text NOT NULL CHECK (
    (credential_revision_kind = 'string'
      AND length(credential_revision) BETWEEN 1 AND 256
      AND credential_revision = btrim(credential_revision))
    OR (credential_revision_kind = 'number' AND credential_revision ~ '^(0|[1-9][0-9]*)$')
  ),
  upstream_model_id text NOT NULL CHECK (length(upstream_model_id) BETWEEN 1 AND 512),
  model_version text,
  region text NOT NULL CHECK (length(region) BETWEEN 1 AND 128),
  tier_or_plan text NOT NULL CHECK (length(tier_or_plan) BETWEEN 1 AND 256),
  posture text NOT NULL CHECK (posture IN ('verified_zdr','retains','unknown')),
  training_policy text NOT NULL CHECK (
    training_policy IN ('no_training','may_train','unknown')
  ),
  collection_policy text NOT NULL CHECK (
    collection_policy IN ('no_collection','may_collect','unknown')
  ),
  cache_policy text NOT NULL CHECK (
    cache_policy IN ('no_persistent_cache','persistent_allowed','unknown')
  ),
  evidence_url text NOT NULL CHECK (
    length(evidence_url) <= 512
    AND evidence_url ~ '^https://[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?([.][A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?([/?#][^[:space:]]*)?$'
    AND evidence_url !~ '^https://[A-Za-z0-9.-]*[.][0-9]+(:[0-9]+)?([/?#]|$)'
    AND length(COALESCE(substring(evidence_url from '^https://([^/?#:@]+)'), '')) <= 253
    AND COALESCE(substring(substring(evidence_url from '^https://([^/?#:@]+)'), '[^.]*$'), '') ~ '[A-Za-z]'
  ),
  contract_revision text NOT NULL CHECK (length(contract_revision) BETWEEN 1 AND 256),
  reviewer text NOT NULL CHECK (length(reviewer) BETWEEN 1 AND 256),
  verified_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  generation bigint NOT NULL CHECK (generation >= 1),
  CHECK (expires_at > verified_at)
);

CREATE INDEX IF NOT EXISTS provider_retention_attestation_active_lookup_idx
  ON provider_retention_attestation (
    provider_kind, account_id, upstream_model_id, origin, path, operation
  )
  WHERE revoked_at IS NULL;

-- Versions and generations are monotonic write generations. Updates must strictly
-- increase both values; Lane B writers enforce expected-value CAS conflicts at the
-- API layer before issuing the conditional UPDATE.
CREATE OR REPLACE FUNCTION guardrail_policy_scope_monotonic_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.version <= OLD.version OR NEW.generation <= OLD.generation THEN
    RAISE EXCEPTION 'guardrail policy scope version and generation must increase monotonically'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guardrail_policy_scope_monotonic_update_trigger ON guardrail_policy_scope;
CREATE TRIGGER guardrail_policy_scope_monotonic_update_trigger
  BEFORE UPDATE ON guardrail_policy_scope
  FOR EACH ROW EXECUTE FUNCTION guardrail_policy_scope_monotonic_update();

CREATE OR REPLACE FUNCTION provider_retention_attestation_monotonic_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.generation <= OLD.generation THEN
    RAISE EXCEPTION 'provider retention attestation generation must increase monotonically'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS provider_retention_attestation_monotonic_update_trigger
  ON provider_retention_attestation;
CREATE TRIGGER provider_retention_attestation_monotonic_update_trigger
  BEFORE UPDATE ON provider_retention_attestation
  FOR EACH ROW EXECUTE FUNCTION provider_retention_attestation_monotonic_update();

REVOKE ALL ON guardrail_policy_scope, provider_retention_attestation FROM PUBLIC;
