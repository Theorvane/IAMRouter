-- Explicit operator install only, after migrations and all four optional contracts.
-- Existing deployment database/schema owner executes this; inference never does.
-- This NOLOGIN capability role must not own objects or inherit any other role.
CREATE ROLE iamrouter_lxc125_inference NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO iamrouter_lxc125_inference;
GRANT SELECT ON schema_migrations,
  iam_principals, iam_roles, iam_policies, iam_principal_policies,
  iam_principal_roles, iam_role_policies, iam_groups, iam_group_members,
  iam_group_policies, iam_inline_policies,
  proxy_credentials, owned_configuration_revisions, owned_configuration_publication,
  provider_credential_envelopes, management_provider_accounts, management_jev_config,
  live_gateway_runtime_approvals, live_gateway_health_status,
  live_gateway_settlement_evidence
  TO iamrouter_lxc125_inference;
-- Evidence tables are read-only for base inference. Self-service-enabled LXC
-- deployments apply self-service-model-grants.sql with the effective runtime role
-- mapped to iamrouter_lxc125_inference; that template adds only quota INSERT and
-- UPDATE(remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms), never
-- price/benchmark writes or DELETE.
GRANT SELECT ON self_service_jev_prices, self_service_jev_benchmarks, self_service_jev_quota
  TO iamrouter_lxc125_inference;
GRANT SELECT, INSERT ON usage_records, routing_reservations,
  routing_reservation_attempts, live_gateway_settlement_resolutions
  TO iamrouter_lxc125_inference;
GRANT SELECT ON reservation_principals TO iamrouter_lxc125_inference;
GRANT SELECT (alias) ON catalog_models TO iamrouter_lxc125_inference;
GRANT UPDATE (blocked) ON reservation_principals TO iamrouter_lxc125_inference;
GRANT UPDATE (owner_token) ON routing_reservations TO iamrouter_lxc125_inference;
GRANT UPDATE (attempt_id, started_at_ms, handed_off, allow_fallback, debit, evidence)
  ON routing_reservation_attempts TO iamrouter_lxc125_inference;
GRANT INSERT ON gateway_audit_events, live_gateway_authority_audit
  TO iamrouter_lxc125_inference;
GRANT SELECT (event_id) ON gateway_audit_events, live_gateway_authority_audit
  TO iamrouter_lxc125_inference;
-- Structural history validation executes SELECT FROM ... LIMIT 0. Give one
-- non-content column per protected relation rather than reading imported bodies.
GRANT SELECT (event_id) ON owned_configuration_audit TO iamrouter_lxc125_inference;
GRANT SELECT (audit_id) ON protected_import_audit TO iamrouter_lxc125_inference;
GRANT SELECT (namespace) ON protected_import_namespaces TO iamrouter_lxc125_inference;
GRANT SELECT (import_id) ON protected_import_snapshots, protected_import_rows
  TO iamrouter_lxc125_inference;
GRANT USAGE ON SEQUENCE gateway_audit_events_event_id_seq,
  live_gateway_authority_audit_event_id_seq TO iamrouter_lxc125_inference;
-- No ALL TABLES/ALL SEQUENCES, source writes, credential writes, DELETE/TRUNCATE,
-- schema CREATE, role membership, default privileges, migration or management grants.
-- Do not mutate PUBLIC grants on a shared database here: validate effective privileges
-- and isolate the schema/role instead of disrupting FreeLLMAPI or existing management.
-- Startup also requires no effective database TEMP (including PUBLIC). A per-role
-- REVOKE cannot override PUBLIC TEMP. Infra must review and preserve other workload
-- grants before an explicit database-level PUBLIC change, or use an isolated DB.
-- Optional shared modality metadata table (contracts/sql/self-service-model-metadata.sql).
DO $$
BEGIN
  IF to_regclass('self_service_model_metadata') IS NOT NULL THEN
    GRANT SELECT ON self_service_model_metadata TO iamrouter_lxc125_inference;
  END IF;
END
$$;
