-- Optional offline storage contract for global and per-account Free-plan controls
-- and observed model price classes. Deliberately NOT registered in runtime migrations
-- 001..021 so existing migration history digests remain intact. Apply separately to
-- databases that opt into Free-plan management.
--
-- Requires contracts/sql/management-provider-accounts.sql. Old binaries can ignore
-- this side store; all tables remain outside core router definitions and execution
-- authority until a later release explicitly enables runtime enforcement.
CREATE TABLE IF NOT EXISTS self_service_free_plan (
  id integer PRIMARY KEY CHECK (id = 1),
  default_on boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at_ms bigint NOT NULL DEFAULT 0 CHECK (updated_at_ms >= 0)
);
INSERT INTO self_service_free_plan(id, default_on, revision, updated_at_ms)
VALUES (1, false, 0, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS self_service_free_plan_override (
  account_id text PRIMARY KEY REFERENCES management_provider_accounts(account_id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0)
);

CREATE TABLE IF NOT EXISTS self_service_model_price (
  account_id text NOT NULL REFERENCES management_provider_accounts(account_id) ON DELETE CASCADE,
  upstream_model_id text NOT NULL CHECK (length(upstream_model_id) BETWEEN 1 AND 256),
  price_class text NOT NULL CHECK (price_class IN ('free', 'paid', 'unknown')),
  observed_at_ms bigint NOT NULL CHECK (observed_at_ms >= 0),
  PRIMARY KEY (account_id, upstream_model_id)
);

REVOKE ALL ON self_service_free_plan FROM PUBLIC;
REVOKE ALL ON self_service_free_plan_override FROM PUBLIC;
REVOKE ALL ON self_service_model_price FROM PUBLIC;

-- Least-privilege deployment grants (replace role names with the deployed roles):
--
-- Gateway runtime and management reader roles may read all three tables:
--   GRANT SELECT ON self_service_free_plan, self_service_free_plan_override,
--     self_service_model_price
--     TO iamrouter_self_service_runtime, iamrouter_self_service_reader;
--
-- IMPORTANT billing_tier gap: Free-plan account eligibility requires reading
-- management_provider_accounts.billing_tier. The existing column-level grant in
-- contracts/sql/self-service-model-grants.sql:9-12 grants account metadata to the
-- runtime and reader roles WITHOUT billing_tier. Deployments enabling eligibility
-- must additionally apply:
--   GRANT SELECT (billing_tier) ON management_provider_accounts
--     TO iamrouter_self_service_runtime, iamrouter_self_service_reader;
--
-- The management writer owns free-plan state and observed price classes. Saves use
-- the existing durable self_service_management_audit table (INSERT plus
-- SELECT(event_id) and sequence usage already granted by
-- contracts/sql/self-service-model-grants.sql:19-23), so no new audit table is
-- needed:
--   GRANT SELECT, UPDATE ON self_service_free_plan
--     TO iamrouter_self_service_management;
--   GRANT SELECT, INSERT, UPDATE, DELETE ON self_service_free_plan_override,
--     self_service_model_price
--     TO iamrouter_self_service_management;
--   GRANT INSERT ON self_service_management_audit
--     TO iamrouter_self_service_management;
--   GRANT SELECT (event_id) ON self_service_management_audit
--     TO iamrouter_self_service_management;
--   GRANT USAGE ON SEQUENCE self_service_management_audit_event_id_seq
--     TO iamrouter_self_service_management;
--
-- Runtime and reader roles remain SELECT-only. A role with only SELECT receives the
-- select-only state and explicit saves fail closed with HTTP 503.
