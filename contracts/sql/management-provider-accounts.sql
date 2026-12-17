-- Optional offline storage contract for built-in management provider accounts and durable audit.
-- Deliberately not registered in runtime migrations. Requires contracts/sql/encrypted-provider-storage.sql.
CREATE TABLE management_provider_accounts (
  account_id text PRIMARY KEY CHECK (account_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  provider_kind text NOT NULL CHECK (provider_kind IN ('openai', 'anthropic', 'google', 'openrouter')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 128),
  origin text NOT NULL CHECK (length(origin) BETWEEN 1 AND 2048),
  enabled boolean NOT NULL DEFAULT true,
  credential_ref text NOT NULL UNIQUE CHECK (length(credential_ref) BETWEEN 1 AND 256),
  credential_configured boolean NOT NULL DEFAULT false,
  credential_key_version text CHECK (
    credential_key_version IS NULL OR credential_key_version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
  ),
  credential_updated_at_ms bigint CHECK (credential_updated_at_ms IS NULL OR credential_updated_at_ms >= 0),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0)
);

CREATE TABLE management_provider_account_audit (
  event_id bigserial PRIMARY KEY,
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms >= 0),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 256),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 256),
  policy_versions jsonb NOT NULL CHECK (jsonb_typeof(policy_versions) = 'array'),
  operation text NOT NULL CHECK (operation IN ('list', 'write', 'create', 'update', 'rotate-credential', 'set-enabled')),
  account_id text CHECK (account_id IS NULL OR length(account_id) BETWEEN 1 AND 64),
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'conflict', 'not_found', 'invalid', 'unavailable')),
  key_version text CHECK (key_version IS NULL OR length(key_version) BETWEEN 1 AND 64)
);

REVOKE ALL ON management_provider_accounts FROM PUBLIC;
REVOKE ALL ON management_provider_account_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE management_provider_account_audit_event_id_seq FROM PUBLIC;
