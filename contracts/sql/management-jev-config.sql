-- Optional offline storage contract for built-in management Jev Choice routing configuration and durable audit.
-- Deliberately not registered in runtime migrations. Requires contracts/sql/encrypted-provider-storage.sql.
CREATE TABLE IF NOT EXISTS management_jev_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton = true),
  enabled boolean NOT NULL DEFAULT false,
  endpoint_url text NOT NULL CHECK (length(endpoint_url) BETWEEN 1 AND 2048),
  model text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 256),
  timeout_ms integer NOT NULL DEFAULT 3000 CHECK (timeout_ms BETWEEN 500 AND 30000),
  default_share_prompt boolean NOT NULL DEFAULT false,
  credential_ref text NOT NULL UNIQUE CHECK (length(credential_ref) BETWEEN 1 AND 256),
  token_configured boolean NOT NULL DEFAULT false,
  token_key_version text CHECK (
    token_key_version IS NULL OR token_key_version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
  ),
  token_updated_at_ms bigint CHECK (token_updated_at_ms IS NULL OR token_updated_at_ms >= 0),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0),
  CHECK (
    (token_configured = false AND token_key_version IS NULL AND token_updated_at_ms IS NULL)
    OR (token_configured = true AND token_key_version IS NOT NULL AND token_updated_at_ms IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS management_jev_config_audit (
  event_id bigserial PRIMARY KEY,
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms >= 0),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 256),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 256),
  policy_versions jsonb NOT NULL CHECK (jsonb_typeof(policy_versions) = 'array'),
  operation text NOT NULL CHECK (operation IN ('read', 'write', 'delete', 'test')),
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'invalid', 'unavailable', 'error')),
  token_rotated boolean NOT NULL DEFAULT false,
  token_cleared boolean NOT NULL DEFAULT false,
  key_version text CHECK (key_version IS NULL OR length(key_version) BETWEEN 1 AND 64)
);

REVOKE ALL ON management_jev_config FROM PUBLIC;
REVOKE ALL ON management_jev_config_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE management_jev_config_audit_event_id_seq FROM PUBLIC;

-- #1202 rollout: add CHECK (credential_ref = 'jev-routing:default') only after
-- inspecting and repairing existing rows through an approved operator procedure.
-- CREATE TABLE IF NOT EXISTS does not constrain existing installations; plan an
-- explicit validated ALTER TABLE migration rather than silently changing this DDL.
-- Runtime token reads already reject every other reference before envelope access.
