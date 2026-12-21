-- Optional THE-215 authority storage. Install explicitly; no approvals or evidence seeded.
-- Writers are independent administrator/status/billing roles, never the inference role.
CREATE TABLE live_gateway_runtime_approvals (
  principal_id text PRIMARY KEY REFERENCES iam_principals,
  decision text NOT NULL CHECK (decision IN ('approved', 'denied')),
  identity jsonb NOT NULL CHECK (jsonb_typeof(identity) = 'object'),
  approval jsonb NOT NULL CHECK (jsonb_typeof(approval) = 'object')
);
CREATE TABLE live_gateway_health_status (
  destination_id text PRIMARY KEY,
  destination jsonb NOT NULL CHECK (jsonb_typeof(destination) = 'object'),
  policy_version text NOT NULL,
  observed_at_ms bigint NOT NULL CHECK (observed_at_ms BETWEEN 0 AND 9007199254740991),
  state text NOT NULL CHECK (state IN ('operational', 'degraded', 'unavailable'))
);
CREATE TABLE live_gateway_settlement_evidence (
  evidence_id text PRIMARY KEY,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object')
);
-- Durable resolution pins fence receipt/attempt reuse across processes and restarts.
CREATE TABLE live_gateway_settlement_resolutions (
  evidence_id text PRIMARY KEY REFERENCES live_gateway_settlement_evidence,
  attempt_id text NOT NULL UNIQUE REFERENCES routing_reservation_attempts(attempt_id),
  authority text NOT NULL,
  receipt_id text NOT NULL,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
  UNIQUE(authority, receipt_id)
);
CREATE TABLE live_gateway_authority_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms BETWEEN 0 AND 9007199254740991),
  kind text NOT NULL CHECK (kind IN ('snapshot', 'settlement')),
  reference text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied'))
);
