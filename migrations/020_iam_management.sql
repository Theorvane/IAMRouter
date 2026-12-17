-- Migration 020: AWS IAM-style groups, assumable roles, versioned JSON policies, inline policies, and durable IAM audit.

CREATE TABLE IF NOT EXISTS iam_groups (
  group_id text PRIMARY KEY CHECK (length(group_id) BETWEEN 1 AND 256),
  description text NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS iam_group_members (
  group_id text NOT NULL REFERENCES iam_groups (group_id) ON DELETE CASCADE,
  principal_id text NOT NULL REFERENCES iam_principals (principal_id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, principal_id)
);

CREATE TABLE IF NOT EXISTS iam_group_policies (
  group_id text NOT NULL REFERENCES iam_groups (group_id) ON DELETE CASCADE,
  policy_id text NOT NULL REFERENCES iam_policies (policy_id) ON DELETE RESTRICT,
  PRIMARY KEY (group_id, policy_id)
);

ALTER TABLE iam_policies
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'custom' CHECK (kind IN ('managed', 'custom')),
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS default_version integer NOT NULL DEFAULT 1 CHECK (default_version >= 1);

CREATE TABLE IF NOT EXISTS iam_policy_versions (
  policy_id text NOT NULL REFERENCES iam_policies (policy_id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number >= 1),
  version_label text NOT NULL CHECK (length(version_label) BETWEEN 1 AND 64),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  created_by text NOT NULL CHECK (length(created_by) BETWEEN 1 AND 256),
  created_at_ms bigint NOT NULL CHECK (created_at_ms >= 0),
  PRIMARY KEY (policy_id, version_number)
);

CREATE TABLE IF NOT EXISTS iam_inline_policies (
  owner_kind text NOT NULL CHECK (owner_kind IN ('user', 'group', 'role')),
  owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 256),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  document jsonb NOT NULL CHECK (jsonb_typeof(document) = 'object'),
  updated_by text NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 256),
  updated_at_ms bigint NOT NULL CHECK (updated_at_ms >= 0),
  PRIMARY KEY (owner_kind, owner_id, name)
);

ALTER TABLE iam_roles
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS trust_policy jsonb CHECK (trust_policy IS NULL OR jsonb_typeof(trust_policy) = 'object'),
  ADD COLUMN IF NOT EXISTS max_session_seconds integer NOT NULL DEFAULT 3600 CHECK (max_session_seconds BETWEEN 900 AND 43200);

CREATE TABLE IF NOT EXISTS iam_role_sessions (
  session_hash text PRIMARY KEY CHECK (session_hash ~ '^[0-9a-f]{64}$'),
  role_id text NOT NULL REFERENCES iam_roles (role_id) ON DELETE CASCADE,
  principal_id text NOT NULL REFERENCES iam_principals (principal_id) ON DELETE CASCADE,
  issued_at_ms bigint NOT NULL CHECK (issued_at_ms >= 0),
  expires_at_ms bigint NOT NULL CHECK (expires_at_ms > issued_at_ms),
  revoked boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS iam_role_sessions_principal_idx
  ON iam_role_sessions (principal_id, expires_at_ms DESC);

CREATE TABLE IF NOT EXISTS iam_management_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at_ms bigint NOT NULL CHECK (occurred_at_ms >= 0),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 256),
  actor_id text NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 256),
  operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 128),
  target_kind text NOT NULL CHECK (target_kind IN ('user', 'group', 'role', 'policy', 'simulation', 'role-session')),
  target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 256),
  outcome text NOT NULL CHECK (outcome IN ('allowed', 'denied', 'conflict', 'invalid')),
  policy_versions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(policy_versions) = 'array'),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(summary) = 'object')
);

CREATE INDEX IF NOT EXISTS iam_management_audit_time_idx
  ON iam_management_audit (occurred_at_ms DESC, event_id DESC);

REVOKE ALL ON TABLE iam_management_audit FROM PUBLIC;
REVOKE ALL ON SEQUENCE iam_management_audit_event_id_seq FROM PUBLIC;

-- Migrate legacy permanent iam_roles collections into iam_groups cleanly without losing memberships or attachments.
INSERT INTO iam_groups (group_id, description)
SELECT r.role_id, COALESCE(NULLIF(r.description, ''), 'Migrated from legacy iam_roles')
FROM iam_roles r
ON CONFLICT (group_id) DO NOTHING;

INSERT INTO iam_group_members (group_id, principal_id)
SELECT pr.role_id, pr.principal_id
FROM iam_principal_roles pr
ON CONFLICT (group_id, principal_id) DO NOTHING;

INSERT INTO iam_group_policies (group_id, policy_id)
SELECT rp.role_id, rp.policy_id
FROM iam_role_policies rp
ON CONFLICT (group_id, policy_id) DO NOTHING;

-- Retire migrated permanent iam_principal_roles bindings and legacy non-assumable iam_roles so
-- no hidden ghost permissions remain active after groups become the source of truth.
DELETE FROM iam_principal_roles;

DELETE FROM iam_role_policies
WHERE role_id IN (SELECT role_id FROM iam_roles WHERE trust_policy IS NULL);

DELETE FROM iam_roles
WHERE trust_policy IS NULL;

-- Backfill immutable v1 policy version records for any pre-existing iam_policies rows.
INSERT INTO iam_policy_versions (policy_id, version_number, version_label, document, created_by, created_at_ms)
SELECT
  p.policy_id,
  1,
  p.version,
  jsonb_build_object(
    'Version', '2026-12-17',
    'Statement', COALESCE((
      SELECT jsonb_agg(
        CASE
          WHEN elem ? 'Effect' THEN elem
          ELSE jsonb_strip_nulls(jsonb_build_object(
            'Sid', elem->'sid',
            'Effect', elem->'effect',
            'Action', elem->'actions',
            'Resource', elem->'resources',
            'Condition', elem->'condition'
          ))
        END
      )
      FROM jsonb_array_elements(p.statements) AS elem
    ), '[]'::jsonb)
  ),
  'migration:020',
  0
FROM iam_policies p
ON CONFLICT (policy_id, version_number) DO NOTHING;
