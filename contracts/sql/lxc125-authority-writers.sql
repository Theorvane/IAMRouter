-- Explicit operator installation; these are capability roles, never inference members.
CREATE ROLE iamrouter_lxc125_approval_writer NOLOGIN NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE iamrouter_lxc125_status_writer NOLOGIN NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE iamrouter_lxc125_billing_writer NOLOGIN NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO iamrouter_lxc125_approval_writer,
  iamrouter_lxc125_status_writer, iamrouter_lxc125_billing_writer;
GRANT SELECT ON iam_principals, iam_roles, iam_policies, iam_principal_policies,
  iam_principal_roles, iam_role_policies, iam_groups, iam_group_members,
  iam_group_policies, iam_inline_policies, iam_role_sessions
  TO iamrouter_lxc125_approval_writer;
GRANT SELECT, INSERT, UPDATE ON live_gateway_runtime_approvals
  TO iamrouter_lxc125_approval_writer;
GRANT SELECT, INSERT, UPDATE ON live_gateway_health_status
  TO iamrouter_lxc125_status_writer;
GRANT INSERT ON live_gateway_settlement_evidence TO iamrouter_lxc125_billing_writer;
-- No billing UPDATE/DELETE, accounting reads/writes, credential access, inference
-- membership or login defaults. Provenance/correlation comes from approved writers.
