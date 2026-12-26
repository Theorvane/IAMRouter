-- Optional v1 discovery preferences. Provision separately; never a runtime migration.
-- Requires management-provider-accounts.sql. Old binaries can ignore this side store.
CREATE TABLE self_service_discovery_policy (
  account_id text PRIMARY KEY REFERENCES management_provider_accounts(account_id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version = 1),
  policy text NOT NULL CHECK (policy IN ('auto', 'all', 'reviewed')),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0)
);
REVOKE ALL ON self_service_discovery_policy FROM PUBLIC;
