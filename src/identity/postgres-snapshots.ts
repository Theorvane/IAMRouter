import type { IdentityAttachmentSnapshot } from '../gateway/attachment-authenticator.ts';
import {
  type GroupSnapshot,
  type InlinePolicySnapshot,
  type PrincipalSnapshot,
  type RoleSnapshot,
  resolvePolicyAttachments,
  type VersionedPolicy,
} from '../policy/evaluate-attachments.ts';
import { parseStoredStatements } from '../policy/policy-document.ts';

export interface IdentitySnapshotSqlClient {
  readonly query: (
    sql: string,
    params: readonly unknown[],
  ) => Promise<{ readonly rows: readonly unknown[] }>;
}

export class IdentitySnapshotUnavailable extends Error {
  constructor() {
    super('Identity attachment snapshot unavailable');
    this.name = 'IdentitySnapshotUnavailable';
  }
}

const SNAPSHOT_SQL_V1 = `
  SELECT jsonb_build_object(
    'principal', jsonb_build_object(
      'id', p.principal_id,
      'kind', p.kind,
      'active', p.active,
      'directPolicyIds', COALESCE((
        SELECT jsonb_agg(pp.policy_id ORDER BY pp.policy_id)
        FROM iam_principal_policies pp WHERE pp.principal_id = p.principal_id
      ), '[]'::jsonb),
      'roleIds', COALESCE((
        SELECT jsonb_agg(pr.role_id ORDER BY pr.role_id)
        FROM iam_principal_roles pr WHERE pr.principal_id = p.principal_id
      ), '[]'::jsonb)
    ),
    'roles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.role_id,
        'policyIds', COALESCE((
          SELECT jsonb_agg(rp.policy_id ORDER BY rp.policy_id)
          FROM iam_role_policies rp WHERE rp.role_id = r.role_id
        ), '[]'::jsonb)
      ) ORDER BY r.role_id)
      FROM iam_principal_roles pr
      JOIN iam_roles r ON r.role_id = pr.role_id
      WHERE pr.principal_id = p.principal_id
    ), '[]'::jsonb),
    'policies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', pol.policy_id,
        'version', pol.version,
        'statements', pol.statements
      ) ORDER BY pol.policy_id)
      FROM iam_policies pol
      WHERE pol.policy_id IN (
        SELECT pp.policy_id FROM iam_principal_policies pp
        WHERE pp.principal_id = p.principal_id
        UNION
        SELECT rp.policy_id FROM iam_role_policies rp
        JOIN iam_principal_roles pr ON pr.role_id = rp.role_id
        WHERE pr.principal_id = p.principal_id
      )
    ), '[]'::jsonb)
  ) AS snapshot
  FROM iam_principals p
  WHERE p.principal_id = $1`;

const SNAPSHOT_SQL_V2 = `
  SELECT jsonb_build_object(
    'principal', jsonb_build_object(
      'id', p.principal_id,
      'kind', p.kind,
      'active', p.active,
      'directPolicyIds', COALESCE((
        SELECT jsonb_agg(pp.policy_id ORDER BY pp.policy_id)
        FROM iam_principal_policies pp WHERE pp.principal_id = p.principal_id
      ), '[]'::jsonb),
      'groupIds', COALESCE((
        SELECT jsonb_agg(gm.group_id ORDER BY gm.group_id)
        FROM iam_group_members gm WHERE gm.principal_id = p.principal_id
      ), '[]'::jsonb),
      'roleIds', COALESCE((
        SELECT jsonb_agg(pr.role_id ORDER BY pr.role_id)
        FROM iam_principal_roles pr
        JOIN iam_roles r ON r.role_id = pr.role_id
        WHERE pr.principal_id = p.principal_id AND r.trust_policy IS NULL
      ), '[]'::jsonb),
      'inlinePolicies', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'name', ip.name,
          'document', ip.document
        ) ORDER BY ip.name)
        FROM iam_inline_policies ip
        WHERE ip.owner_kind = 'user' AND ip.owner_id = p.principal_id
      ), '[]'::jsonb)
    ),
    'groups', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', g.group_id,
        'policyIds', COALESCE((
          SELECT jsonb_agg(gp.policy_id ORDER BY gp.policy_id)
          FROM iam_group_policies gp WHERE gp.group_id = g.group_id
        ), '[]'::jsonb),
        'inlinePolicies', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'name', ip.name,
            'document', ip.document
          ) ORDER BY ip.name)
          FROM iam_inline_policies ip
          WHERE ip.owner_kind = 'group' AND ip.owner_id = g.group_id
        ), '[]'::jsonb)
      ) ORDER BY g.group_id)
      FROM iam_group_members gm
      JOIN iam_groups g ON g.group_id = gm.group_id
      WHERE gm.principal_id = p.principal_id
    ), '[]'::jsonb),
    'roles', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', r.role_id,
        'policyIds', COALESCE((
          SELECT jsonb_agg(rp.policy_id ORDER BY rp.policy_id)
          FROM iam_role_policies rp WHERE rp.role_id = r.role_id
        ), '[]'::jsonb),
        'inlinePolicies', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'name', ip.name,
            'document', ip.document
          ) ORDER BY ip.name)
          FROM iam_inline_policies ip
          WHERE ip.owner_kind = 'role' AND ip.owner_id = r.role_id
        ), '[]'::jsonb)
      ) ORDER BY r.role_id)
      FROM iam_principal_roles pr
      JOIN iam_roles r ON r.role_id = pr.role_id
      WHERE pr.principal_id = p.principal_id AND r.trust_policy IS NULL
    ), '[]'::jsonb),
    'policies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', pol.policy_id,
        'version', pol.version,
        'statements', pol.statements
      ) ORDER BY pol.policy_id)
      FROM iam_policies pol
      WHERE pol.policy_id IN (
        SELECT pp.policy_id FROM iam_principal_policies pp
        WHERE pp.principal_id = p.principal_id
        UNION
        SELECT gp.policy_id FROM iam_group_policies gp
        JOIN iam_group_members gm ON gm.group_id = gp.group_id
        WHERE gm.principal_id = p.principal_id
        UNION
        SELECT rp.policy_id FROM iam_role_policies rp
        JOIN iam_principal_roles pr ON pr.role_id = rp.role_id
        JOIN iam_roles r ON r.role_id = pr.role_id
        WHERE pr.principal_id = p.principal_id AND r.trust_policy IS NULL
      )
    ), '[]'::jsonb)
  ) AS snapshot
  FROM iam_principals p
  WHERE p.principal_id = $1`;

const allowedSnapshotKeys = new Set(['principal', 'groups', 'roles', 'policies']);
const allowedPrincipalKeys = new Set([
  'id',
  'kind',
  'active',
  'directPolicyIds',
  'groupIds',
  'roleIds',
  'inlinePolicies',
]);
const allowedCollectionKeys = new Set(['id', 'policyIds', 'inlinePolicies']);
const allowedPolicyKeys = new Set(['id', 'version', 'statements']);
const allowedInlineKeys = new Set(['name', 'document', 'statements']);

function record(value: unknown, allowedKeys?: ReadonlySet<string>): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new IdentitySnapshotUnavailable();
  }
  const obj = value as Record<string, unknown>;
  if (allowedKeys) {
    for (const key of Object.keys(obj)) {
      if (!allowedKeys.has(key)) throw new IdentitySnapshotUnavailable();
    }
  }
  return obj;
}

function id(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new IdentitySnapshotUnavailable();
  }
  return value;
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 1024) throw new IdentitySnapshotUnavailable();
  const values = value.map(id);
  if (new Set(values).size !== values.length) throw new IdentitySnapshotUnavailable();
  return values;
}

function parseInlinePolicies(value: unknown): readonly InlinePolicySnapshot[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 128) throw new IdentitySnapshotUnavailable();
  const seen = new Set<string>();
  return value.map((entry: unknown) => {
    const inline = record(entry, allowedInlineKeys);
    const name = id(inline.name);
    if (seen.has(name)) throw new IdentitySnapshotUnavailable();
    seen.add(name);
    const raw = inline.document !== undefined ? inline.document : inline.statements;
    if (raw === undefined) throw new IdentitySnapshotUnavailable();
    try {
      return { name, statements: parseStoredStatements(raw) };
    } catch {
      throw new IdentitySnapshotUnavailable();
    }
  });
}

function parseSnapshot(value: unknown, principalId: string): IdentityAttachmentSnapshot {
  const snapshot = record(value, allowedSnapshotKeys);
  const rawPrincipal = record(snapshot.principal, allowedPrincipalKeys);
  if (
    rawPrincipal.id !== principalId ||
    (rawPrincipal.kind !== 'human' && rawPrincipal.kind !== 'service') ||
    typeof rawPrincipal.active !== 'boolean'
  ) {
    throw new IdentitySnapshotUnavailable();
  }
  const groupIds = rawPrincipal.groupIds === undefined ? [] : ids(rawPrincipal.groupIds);
  const inlinePolicies = parseInlinePolicies(rawPrincipal.inlinePolicies);
  const principal: PrincipalSnapshot = {
    id: id(rawPrincipal.id),
    kind: rawPrincipal.kind,
    active: rawPrincipal.active,
    directPolicyIds: ids(rawPrincipal.directPolicyIds),
    ...(rawPrincipal.groupIds === undefined ? {} : { groupIds }),
    roleIds: ids(rawPrincipal.roleIds),
    ...(inlinePolicies.length === 0 ? {} : { inlinePolicies }),
  };

  let groups: GroupSnapshot[] | undefined;
  if (snapshot.groups !== undefined) {
    if (!Array.isArray(snapshot.groups) || snapshot.groups.length > 1024) {
      throw new IdentitySnapshotUnavailable();
    }
    groups = snapshot.groups.map((entry: unknown) => {
      const group = record(entry, allowedCollectionKeys);
      const groupInline = parseInlinePolicies(group.inlinePolicies);
      return {
        id: id(group.id),
        policyIds: ids(group.policyIds),
        ...(groupInline.length === 0 ? {} : { inlinePolicies: groupInline }),
      };
    });
    if (new Set(groups.map((group) => group.id)).size !== groups.length) {
      throw new IdentitySnapshotUnavailable();
    }
  }

  if (!Array.isArray(snapshot.roles) || snapshot.roles.length > 1024) {
    throw new IdentitySnapshotUnavailable();
  }
  const roles: RoleSnapshot[] = snapshot.roles.map((entry: unknown) => {
    const role = record(entry, allowedCollectionKeys);
    const roleInline = parseInlinePolicies(role.inlinePolicies);
    return {
      id: id(role.id),
      policyIds: ids(role.policyIds),
      ...(roleInline.length === 0 ? {} : { inlinePolicies: roleInline }),
    };
  });
  if (!Array.isArray(snapshot.policies) || snapshot.policies.length > 1024) {
    throw new IdentitySnapshotUnavailable();
  }
  const policies: VersionedPolicy[] = snapshot.policies.map((entry: unknown) => {
    const policy = record(entry, allowedPolicyKeys);
    let parsedStatements: readonly ReturnType<typeof parseStoredStatements>[number][];
    try {
      parsedStatements = parseStoredStatements(policy.statements);
    } catch {
      throw new IdentitySnapshotUnavailable();
    }
    return {
      id: id(policy.id),
      version: id(policy.version),
      statements: parsedStatements,
    };
  });
  if (
    new Set(roles.map((role) => role.id)).size !== roles.length ||
    new Set(policies.map((policy) => policy.id)).size !== policies.length
  ) {
    throw new IdentitySnapshotUnavailable();
  }
  const result: IdentityAttachmentSnapshot = {
    principal,
    ...(groups === undefined ? {} : { groups }),
    roles,
    policies,
  };
  if (principal.active && !resolvePolicyAttachments(result)) {
    throw new IdentitySnapshotUnavailable();
  }
  return result;
}

function isMissingV2IamTableError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const pgError = error as { code?: unknown; message?: unknown };
  if (pgError.code !== '42P01' || typeof pgError.message !== 'string') return false;
  return (
    pgError.message.includes('iam_groups') ||
    pgError.message.includes('iam_group_members') ||
    pgError.message.includes('iam_group_policies') ||
    pgError.message.includes('iam_inline_policies')
  );
}

/** Load one consistent principal/group/role/policy view using a single SQL statement. */
export function createPostgresIdentitySnapshotStore(client: IdentitySnapshotSqlClient): {
  readonly loadSnapshot: (principalId: string) => Promise<IdentityAttachmentSnapshot | undefined>;
} {
  return {
    async loadSnapshot(principalId) {
      const targetId = id(principalId);
      try {
        let result: { readonly rows: readonly unknown[] };
        try {
          result = await client.query(SNAPSHOT_SQL_V2, [targetId]);
        } catch (error) {
          if (!isMissingV2IamTableError(error)) throw error;
          result = await client.query(SNAPSHOT_SQL_V1, [targetId]);
        }
        if (result.rows.length === 0) return undefined;
        if (result.rows.length !== 1) throw new IdentitySnapshotUnavailable();
        const row = record(result.rows[0]);
        return parseSnapshot(row.snapshot, targetId);
      } catch {
        throw new IdentitySnapshotUnavailable();
      }
    },
  };
}
