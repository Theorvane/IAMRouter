-- Optional additive grant template. Replace the two role names with the actual
-- isolated login/capability roles before applying; do not add memberships to
-- the LXC inference role, whose no-inheritance/no-membership invariant remains.
-- Existing IAM, provider envelope, gateway audit, usage and reservation grants remain required.
GRANT SELECT ON self_service_registered_models, self_service_router_configuration
  TO iamrouter_self_service_runtime;
GRANT SELECT, INSERT ON self_service_attempt_liabilities TO iamrouter_self_service_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON self_service_registered_models
  TO iamrouter_self_service_management;
GRANT SELECT, UPDATE ON self_service_router_configuration TO iamrouter_self_service_management;
GRANT INSERT ON self_service_management_audit TO iamrouter_self_service_management;
GRANT USAGE ON SEQUENCE self_service_management_audit_event_id_seq
  TO iamrouter_self_service_management;
-- Management live tests share the runtime execution grants, without widening runtime writes.
GRANT iamrouter_self_service_runtime TO iamrouter_self_service_management;
