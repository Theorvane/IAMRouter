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

CREATE TABLE IF NOT EXISTS provider_retention_attestation (
  attestation_id text PRIMARY KEY NOT DEFERRABLE CHECK (length(attestation_id) BETWEEN 1 AND 256),
  provider_kind text NOT NULL CHECK (length(provider_kind) BETWEEN 1 AND 128),
  origin text NOT NULL CHECK (origin LIKE 'https://%'),
  path text NOT NULL CHECK (path LIKE '/%' AND length(path) BETWEEN 1 AND 512),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 128),
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  credential_revision text NOT NULL CHECK (length(credential_revision) BETWEEN 1 AND 256),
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
  evidence_url text NOT NULL CHECK (evidence_url LIKE 'https://%'),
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

REVOKE ALL ON guardrail_policy_scope, provider_retention_attestation FROM PUBLIC;
