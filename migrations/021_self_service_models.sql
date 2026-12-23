-- Explicit self-service authority; existing attested routes are never converted.
CREATE TABLE self_service_registered_models (
  model_id text PRIMARY KEY CHECK (length(model_id) BETWEEN 1 AND 256),
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0)
);
CREATE TABLE self_service_router_configuration (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  routers jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(routers) = 'array')
);
INSERT INTO self_service_router_configuration(singleton) VALUES (true);
CREATE TABLE self_service_management_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms >= 0),
  request_id text NOT NULL,
  actor_id text NOT NULL,
  policy_versions jsonb NOT NULL,
  operation text NOT NULL,
  resource_id text,
  outcome text NOT NULL CHECK (outcome IN ('allowed','denied','invalid','conflict','not_found','unavailable'))
);
CREATE TABLE self_service_attempt_liabilities (
  attempt_id text PRIMARY KEY,
  request_id text NOT NULL,
  principal_id text NOT NULL,
  model_id text NOT NULL,
  provider_id text NOT NULL,
  ceiling_usd numeric NOT NULL CHECK (ceiling_usd > 0),
  quota_units bigint NOT NULL DEFAULT 1 CHECK (quota_units > 0),
  billing_status text NOT NULL DEFAULT 'unverified' CHECK (billing_status = 'unverified'),
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms >= 0)
);
CREATE INDEX self_service_attempt_provider_window ON self_service_attempt_liabilities(provider_id, occurred_at_ms);
