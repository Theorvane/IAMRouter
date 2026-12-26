-- Optional, operator-applied contract; deliberately outside migrations 001..021.
-- Old chat readers never query these tables. Apply only in an isolated approved rollout.
CREATE TABLE IF NOT EXISTS self_service_embedding_models (
  account_id text PRIMARY KEY REFERENCES management_provider_accounts(account_id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS self_service_embedding_routing (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  definition jsonb NOT NULL
);
INSERT INTO self_service_embedding_routing(singleton,definition)
VALUES(true,'{"candidates":[],"maxAttempts":1,"totalTimeoutMs":10000,"liabilityCeilingUsd":"0.1"}')
ON CONFLICT DO NOTHING;
-- Console role: SELECT/INSERT/UPDATE on embedding_models, SELECT/UPDATE on routing.
-- Gateway role: SELECT only on both. Existing identity, reservation, audit, usage,
-- provider-account and liability grants remain necessary. No grants to PUBLIC.
