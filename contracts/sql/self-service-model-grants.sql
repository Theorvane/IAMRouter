-- Optional additive grant template. Replace the three role names with the actual
-- isolated login/capability roles before applying; do not add memberships to
-- the LXC inference role, whose no-inheritance/no-membership invariant remains.
-- Existing IAM, provider envelope, gateway audit, usage and reservation grants remain required.
GRANT SELECT ON self_service_registered_models, self_service_router_configuration
  TO iamrouter_self_service_runtime;
-- Only account routing/custody metadata, never encrypted credential envelopes, is
-- shared with the management reader. Envelope access remains a runtime-only grant.
GRANT SELECT (account_id, provider_kind, auth_mechanism, origin, enabled, credential_ref,
  credential_configured, cooldown_until_ms, quota_unit, quota_limit, quota_reset_policy)
  ON management_provider_accounts
  TO iamrouter_self_service_runtime, iamrouter_self_service_reader;
GRANT SELECT ON self_service_registered_models, self_service_router_configuration
  TO iamrouter_self_service_reader;
GRANT SELECT ON self_service_jev_prices, self_service_jev_benchmarks, self_service_jev_quota
  TO iamrouter_self_service_runtime, iamrouter_self_service_reader, iamrouter_self_service_management;
GRANT SELECT (updated_at_ms) ON management_provider_accounts
  TO iamrouter_self_service_runtime;
GRANT SELECT, INSERT ON self_service_attempt_liabilities TO iamrouter_self_service_runtime;
GRANT INSERT ON self_service_jev_quota TO iamrouter_self_service_runtime;
GRANT UPDATE (remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms)
  ON self_service_jev_quota TO iamrouter_self_service_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON self_service_registered_models
  TO iamrouter_self_service_management;
GRANT INSERT, UPDATE, DELETE ON self_service_jev_prices, self_service_jev_benchmarks
  TO iamrouter_self_service_management;
GRANT DELETE ON self_service_jev_quota TO iamrouter_self_service_management;
GRANT SELECT, UPDATE ON self_service_router_configuration TO iamrouter_self_service_management;
GRANT INSERT ON self_service_management_audit TO iamrouter_self_service_management;
-- INSERT ... RETURNING event_id verifies that the durable audit was appended.
GRANT SELECT (event_id) ON self_service_management_audit TO iamrouter_self_service_management;
GRANT USAGE ON SEQUENCE self_service_management_audit_event_id_seq
  TO iamrouter_self_service_management;
-- Management live tests share the runtime execution grants, without widening runtime writes.
GRANT iamrouter_self_service_runtime TO iamrouter_self_service_management;
-- Optional shared modality metadata table (contracts/sql/self-service-model-metadata.sql).
DO $$
BEGIN
  IF to_regclass('self_service_model_metadata') IS NOT NULL THEN
    GRANT SELECT ON self_service_model_metadata
      TO iamrouter_self_service_runtime, iamrouter_self_service_reader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON self_service_model_metadata
      TO iamrouter_self_service_management;
  END IF;
END
$$;
