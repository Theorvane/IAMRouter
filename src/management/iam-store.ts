import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { BuiltinManagementActor } from '../gateway/builtin-management-operations.ts';
import {
  hashManagementPassword,
  validManagementPassword,
} from '../identity/builtin-management-password.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import type { ConditionContext } from '../policy/conditions.ts';
import { evaluate, evaluateAnyAllowed } from '../policy/evaluate.ts';
import { evaluateAttachments } from '../policy/evaluate-attachments.ts';
import { MANAGED_POLICIES, MANAGED_POLICY_IDS } from '../policy/managed-policies.ts';
import { getPolicyCatalog } from '../policy/policy-catalog.ts';
import {
  evaluateTrustPolicy,
  InvalidPolicyDocumentError,
  type PolicyDocument,
  parsePolicyDocument,
  parseStoredStatements,
  parseTrustPolicyDocument,
  statementsToPolicyDocument,
  type TrustPolicyDocument,
} from '../policy/policy-document.ts';
import {
  createDetailedPostgresPolicySimulator,
  InvalidPolicySimulationInput,
} from '../policy/postgres-policy-simulator.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/u;
const durableAuditCondition = `current_setting('synchronous_commit') <> 'off' AND EXISTS (
  SELECT 1 FROM pg_class WHERE oid='iam_management_audit'::regclass
  AND relkind='r' AND relpersistence='p'
)`;

export type IamStoreResult =
  | { readonly status: 'ok'; readonly httpStatus?: number; readonly body: unknown }
  | { readonly status: 'invalid'; readonly errors?: readonly string[] }
  | { readonly status: 'denied' }
  | { readonly status: 'not_found' }
  | { readonly status: 'conflict'; readonly code?: string }
  | { readonly status: 'unavailable' };

function validId(value: unknown, max = 128): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    identifierPattern.test(value)
  );
}

function validDescription(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 512) {
    throw new InvalidPolicyDocumentError(['Description must be at most 512 characters']);
  }
  return value.trim();
}

function validStringList(value: unknown, max = 64): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) {
    throw new InvalidPolicyDocumentError(['Expected an array of identifiers']);
  }
  const out: string[] = [];
  for (const entry of value) {
    if (!validId(entry)) throw new InvalidPolicyDocumentError(['Invalid identifier in list']);
    out.push(entry);
  }
  return [...new Set(out)];
}

export function canReadIam(actor: BuiltinManagementActor): boolean {
  return (
    evaluateAnyAllowed({
      principalActive: true,
      principalId: actor.id,
      statements: actor.statements,
      checks: [
        { action: 'iam:Read', resource: 'arn:iamrouter::iam/settings' },
        { action: 'iam:Write', resource: 'arn:iamrouter::iam/settings' },
        { action: 'iam:Manage', resource: 'arn:iamrouter::iam/settings' },
      ],
    }).effect === 'Allow'
  );
}

export function canWriteIam(
  actor: BuiltinManagementActor,
  resource = 'arn:iamrouter::iam/settings',
): boolean {
  return (
    evaluateAnyAllowed({
      principalActive: true,
      principalId: actor.id,
      statements: actor.statements,
      checks: [
        { action: 'iam:Write', resource },
        { action: 'iam:Manage', resource },
      ],
    }).effect === 'Allow'
  );
}

function assertWritePermission(actor: BuiltinManagementActor, resource: string): void {
  if (!canWriteIam(actor, resource)) {
    throw new DeniedError();
  }
}

async function acquireAdminMutationLock(tx: MigrationTransaction): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(1172, 1)', []);
}

class LastAdminLockoutError extends Error {}
class ConflictError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
class NotFoundError extends Error {}
class DeniedError extends Error {}
class DurableAuditError extends Error {}

async function appendAudit(
  client: Pick<MigrationTransaction, 'query'>,
  now: number,
  entry: {
    readonly requestId: string;
    readonly actorId: string;
    readonly operation: string;
    readonly targetKind: 'user' | 'group' | 'role' | 'policy' | 'simulation' | 'role-session';
    readonly targetId: string;
    readonly outcome: 'allowed' | 'denied' | 'conflict' | 'invalid';
    readonly policyVersions: readonly { readonly id: string; readonly version: string }[];
    readonly summary?: Record<string, unknown>;
  },
): Promise<void> {
  const result = await client.query(
    `INSERT INTO iam_management_audit
       (occurred_at_ms, request_id, actor_id, operation, target_kind, target_id, outcome, policy_versions, summary)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb
     WHERE ${durableAuditCondition}
     RETURNING event_id`,
    [
      now,
      entry.requestId,
      entry.actorId,
      entry.operation,
      entry.targetKind,
      entry.targetId,
      entry.outcome,
      JSON.stringify(entry.policyVersions),
      JSON.stringify(entry.summary ?? {}),
    ],
  );
  if (result.rows.length !== 1) throw new DurableAuditError();
}

async function ensureManagedPoliciesInTx(tx: MigrationTransaction, now: number): Promise<void> {
  for (const policy of MANAGED_POLICIES) {
    await tx.query(
      `INSERT INTO iam_policies (policy_id, version, statements, kind, description, default_version)
       VALUES ($1, $2, $3::jsonb, 'managed', $4, 1)
       ON CONFLICT (policy_id) DO NOTHING`,
      [policy.id, policy.version, JSON.stringify(policy.document.Statement), policy.description],
    );
    await tx.query(
      `INSERT INTO iam_policy_versions (policy_id, version_number, version_label, document, created_by, created_at_ms)
       VALUES ($1, 1, $2, $3::jsonb, 'system:managed', $4)
       ON CONFLICT (policy_id, version_number) DO NOTHING`,
      [policy.id, policy.version, JSON.stringify(policy.document), now],
    );
  }
}

async function countActiveHumanAdmins(
  client: Pick<MigrationTransaction, 'query'>,
): Promise<number> {
  const humans = await client.query(
    "SELECT principal_id FROM iam_principals WHERE kind = 'human' AND active = true ORDER BY principal_id",
    [],
  );
  const snapshots = createPostgresIdentitySnapshotStore(client);
  let count = 0;
  for (const row of humans.rows as { principal_id: string }[]) {
    try {
      const snap = await snapshots.loadSnapshot(row.principal_id);
      if (!snap || !snap.principal.active) continue;
      const decision = evaluateAttachments({
        principal: snap.principal,
        ...(snap.groups === undefined ? {} : { groups: snap.groups }),
        roles: snap.roles,
        policies: snap.policies,
        action: 'iam:Write',
        resource: 'arn:iamrouter::iam/settings',
      });
      if (decision.effect === 'Allow') count++;
    } catch {
      // Unparseable or unresolved snapshot cannot count as a valid admin.
    }
  }
  return count;
}

async function assertAtLeastOneHumanAdmin(tx: MigrationTransaction): Promise<void> {
  await acquireAdminMutationLock(tx);
  if ((await countActiveHumanAdmins(tx)) < 1) {
    throw new LastAdminLockoutError();
  }
}

async function computePolicyImpacts(
  client: Pick<MigrationTransaction, 'query'>,
  policyId: string,
  nextStatements: readonly ReturnType<typeof parseStoredStatements>[number][],
): Promise<string[]> {
  const humans = await client.query(
    'SELECT principal_id FROM iam_principals WHERE active = true ORDER BY principal_id LIMIT 200',
    [],
  );
  const snapshots = createPostgresIdentitySnapshotStore(client);
  const probes: readonly [string, string, string][] = [
    ['iam:Write', 'arn:iamrouter::iam/settings', 'IAM administration'],
    ['route:Invoke', 'arn:iamrouter::route/auto', 'route auto'],
    ['route:Invoke', 'arn:iamrouter::route/auto:coding', 'route auto:coding'],
    ['provider:Use', 'arn:iamrouter::provider/openrouter', 'provider openrouter'],
    ['usage:ReadAll', 'arn:iamrouter::user/*', 'organization usage'],
  ];
  const impacts: string[] = [];
  for (const row of humans.rows as { principal_id: string }[]) {
    let snap: Awaited<ReturnType<typeof snapshots.loadSnapshot>>;
    try {
      snap = await snapshots.loadSnapshot(row.principal_id);
    } catch {
      continue;
    }
    if (!snap) continue;
    const touchesPolicy = snap.policies.some((p) => p.id === policyId);
    if (!touchesPolicy) continue;
    const nextPolicies = snap.policies.map((p) =>
      p.id === policyId ? { ...p, statements: nextStatements } : p,
    );
    for (const [action, resource, label] of probes) {
      const before = evaluateAttachments({
        principal: snap.principal,
        ...(snap.groups === undefined ? {} : { groups: snap.groups }),
        roles: snap.roles,
        policies: snap.policies,
        action,
        resource,
      }).effect;
      const after = evaluateAttachments({
        principal: snap.principal,
        ...(snap.groups === undefined ? {} : { groups: snap.groups }),
        roles: snap.roles,
        policies: nextPolicies,
        action,
        resource,
      }).effect;
      if (before !== after) {
        impacts.push(`${row.principal_id}: ${label} ${before} -> ${after}`);
      }
    }
  }
  return impacts;
}

export function createIamManagementStore(ports: {
  readonly reader: MigrationConnection;
  readonly writer?: MigrationConnection;
  readonly now: () => number;
}) {
  const auditClient = ports.writer ?? ports.reader;

  async function recordDenial(
    actor: BuiltinManagementActor,
    requestId: string,
    operation: string,
    targetKind: 'user' | 'group' | 'role' | 'policy' | 'simulation' | 'role-session',
    targetId: string,
    outcome: 'denied' | 'conflict' | 'invalid' = 'denied',
  ): Promise<boolean> {
    try {
      await auditClient.transaction(async (tx) => {
        await appendAudit(tx, ports.now(), {
          requestId,
          actorId: actor.id,
          operation,
          targetKind,
          targetId,
          outcome,
          policyVersions: actor.policyVersions,
        });
      });
      return true;
    } catch {
      return false;
    }
  }

  return {
    get writesEnabled(): boolean {
      return ports.writer !== undefined;
    },

    async listUsers(actor: BuiltinManagementActor, requestId: string): Promise<IamStoreResult> {
      if (!canReadIam(actor)) {
        const ok = await recordDenial(actor, requestId, 'iam:list-users', 'user', '*');
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      try {
        const result = await ports.reader.transaction(async (tx) => {
          const rows = await tx.query(
            `SELECT
               p.principal_id,
               p.kind,
               p.active,
               COALESCE((SELECT jsonb_agg(gm.group_id ORDER BY gm.group_id) FROM iam_group_members gm WHERE gm.principal_id = p.principal_id), '[]'::jsonb) AS groups,
               COALESCE((SELECT jsonb_agg(pr.role_id ORDER BY pr.role_id) FROM iam_principal_roles pr JOIN iam_roles r ON r.role_id = pr.role_id WHERE pr.principal_id = p.principal_id AND r.trust_policy IS NULL), '[]'::jsonb) AS legacy_roles,
               COALESCE((SELECT jsonb_agg(pp.policy_id ORDER BY pp.policy_id) FROM iam_principal_policies pp WHERE pp.principal_id = p.principal_id), '[]'::jsonb) AS direct_policies,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('name', ip.name, 'document', ip.document) ORDER BY ip.name) FROM iam_inline_policies ip WHERE ip.owner_kind = 'user' AND ip.owner_id = p.principal_id), '[]'::jsonb) AS inline_policies,
               (SELECT jsonb_build_object('requestLimit', rp.request_limit, 'budget', rp.budget::text, 'currency', rp.currency, 'windowMs', rp.window_ms, 'validUntil', rp.valid_until_ms, 'blocked', rp.blocked)
                FROM reservation_principals rp WHERE rp.principal_id = p.principal_id AND rp.valid_until_ms > $1) AS quota,
               EXISTS (SELECT 1 FROM management_credentials mc WHERE mc.principal_id = p.principal_id AND mc.enabled = true) AS has_local_password
             FROM iam_principals p
             ORDER BY p.principal_id`,
            [ports.now()],
          );
          const snapshots = createPostgresIdentitySnapshotStore(tx);
          const users = [];
          for (const raw of rows.rows as Record<string, unknown>[]) {
            const principalId = String(raw.principal_id);
            let isAdmin = false;
            try {
              const snap = await snapshots.loadSnapshot(principalId);
              if (snap && snap.principal.active) {
                isAdmin =
                  evaluateAttachments({
                    principal: snap.principal,
                    ...(snap.groups === undefined ? {} : { groups: snap.groups }),
                    roles: snap.roles,
                    policies: snap.policies,
                    action: 'iam:Write',
                    resource: 'arn:iamrouter::iam/settings',
                  }).effect === 'Allow';
              }
            } catch {
              isAdmin = false;
            }
            const legacyRoleIds = (raw.legacy_roles as string[]) ?? [];
            users.push({
              principalId,
              kind: raw.kind as 'human' | 'service',
              active: Boolean(raw.active),
              groups: (raw.groups as string[]) ?? [],
              ...(legacyRoleIds.length > 0 ? { legacyRoleIds } : {}),
              directPolicyIds: (raw.direct_policies as string[]) ?? [],
              inlinePolicies:
                (raw.inline_policies as { name: string; document: PolicyDocument }[]) ?? [],
              quota: raw.quota ?? null,
              hasLocalPassword: Boolean(raw.has_local_password),
              isAdmin,
            });
          }
          return users;
        });
        return { status: 'ok', httpStatus: 200, body: { object: 'list', data: result } };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async listGroups(actor: BuiltinManagementActor, requestId: string): Promise<IamStoreResult> {
      if (!canReadIam(actor)) {
        const ok = await recordDenial(actor, requestId, 'iam:list-groups', 'group', '*');
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      try {
        const rows = await ports.reader.transaction(async (tx) => {
          const res = await tx.query(
            `SELECT
               g.group_id,
               g.description,
               COALESCE((SELECT jsonb_agg(gm.principal_id ORDER BY gm.principal_id) FROM iam_group_members gm WHERE gm.group_id = g.group_id), '[]'::jsonb) AS members,
               COALESCE((SELECT jsonb_agg(gp.policy_id ORDER BY gp.policy_id) FROM iam_group_policies gp WHERE gp.group_id = g.group_id), '[]'::jsonb) AS policy_ids,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('name', ip.name, 'document', ip.document) ORDER BY ip.name) FROM iam_inline_policies ip WHERE ip.owner_kind = 'group' AND ip.owner_id = g.group_id), '[]'::jsonb) AS inline_policies
             FROM iam_groups g
             ORDER BY g.group_id`,
            [],
          );
          return (res.rows as Record<string, unknown>[]).map((r) => ({
            groupId: String(r.group_id),
            description: String(r.description ?? ''),
            members: (r.members as string[]) ?? [],
            policyIds: (r.policy_ids as string[]) ?? [],
            inlinePolicies:
              (r.inline_policies as { name: string; document: PolicyDocument }[]) ?? [],
          }));
        });
        return { status: 'ok', httpStatus: 200, body: { object: 'list', data: rows } };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async listRoles(actor: BuiltinManagementActor, requestId: string): Promise<IamStoreResult> {
      if (!canReadIam(actor)) {
        const ok = await recordDenial(actor, requestId, 'iam:list-roles', 'role', '*');
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      try {
        const now = ports.now();
        const rows = await ports.reader.transaction(async (tx) => {
          const res = await tx.query(
            `SELECT
               r.role_id,
               r.description,
               r.trust_policy,
               r.max_session_seconds,
               COALESCE((SELECT jsonb_agg(rp.policy_id ORDER BY rp.policy_id) FROM iam_role_policies rp WHERE rp.role_id = r.role_id), '[]'::jsonb) AS policy_ids,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('name', ip.name, 'document', ip.document) ORDER BY ip.name) FROM iam_inline_policies ip WHERE ip.owner_kind = 'role' AND ip.owner_id = r.role_id), '[]'::jsonb) AS inline_policies,
               (SELECT count(*)::int FROM iam_role_sessions s WHERE s.role_id = r.role_id AND s.revoked = false AND s.expires_at_ms > $1) AS active_sessions
             FROM iam_roles r
             ORDER BY r.role_id`,
            [now],
          );
          return (res.rows as Record<string, unknown>[]).map((r) => ({
            roleId: String(r.role_id),
            description: String(r.description ?? ''),
            trustPolicy: (r.trust_policy as TrustPolicyDocument | null) ?? null,
            maxSessionSeconds: Number(r.max_session_seconds ?? 3600),
            policyIds: (r.policy_ids as string[]) ?? [],
            inlinePolicies:
              (r.inline_policies as { name: string; document: PolicyDocument }[]) ?? [],
            activeSessions: Number(r.active_sessions ?? 0),
          }));
        });
        return { status: 'ok', httpStatus: 200, body: { object: 'list', data: rows } };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async listPolicies(actor: BuiltinManagementActor, requestId: string): Promise<IamStoreResult> {
      if (!canReadIam(actor)) {
        const ok = await recordDenial(actor, requestId, 'iam:list-policies', 'policy', '*');
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      try {
        const rows = await ports.reader.transaction(async (tx) => {
          const res = await tx.query(
            `SELECT
               p.policy_id,
               p.kind,
               p.description,
               p.version,
               p.default_version,
               p.statements,
               COALESCE((SELECT jsonb_agg(jsonb_build_object(
                 'versionNumber', v.version_number,
                 'versionLabel', v.version_label,
                 'document', v.document,
                 'createdBy', v.created_by,
                 'createdAtMs', v.created_at_ms
               ) ORDER BY v.version_number DESC) FROM iam_policy_versions v WHERE v.policy_id = p.policy_id), '[]'::jsonb) AS versions,
               COALESCE((SELECT jsonb_agg(pp.principal_id ORDER BY pp.principal_id) FROM iam_principal_policies pp WHERE pp.policy_id = p.policy_id), '[]'::jsonb) AS attached_users,
               COALESCE((SELECT jsonb_agg(gp.group_id ORDER BY gp.group_id) FROM iam_group_policies gp WHERE gp.policy_id = p.policy_id), '[]'::jsonb) AS attached_groups,
               COALESCE((SELECT jsonb_agg(rp.role_id ORDER BY rp.role_id) FROM iam_role_policies rp WHERE rp.policy_id = p.policy_id), '[]'::jsonb) AS attached_roles
             FROM iam_policies p
             ORDER BY p.kind DESC, p.policy_id`,
            [],
          );
          const stored = (res.rows as Record<string, unknown>[]).map((r) => {
            const versions =
              (r.versions as {
                versionNumber: number;
                versionLabel: string;
                document: PolicyDocument;
                createdBy: string;
                createdAtMs: number;
              }[]) ?? [];
            const defaultVer = Number(r.default_version ?? 1);
            const activeDoc =
              versions.find((v) => v.versionNumber === defaultVer)?.document ??
              statementsToPolicyDocument(parseStoredStatements(r.statements));
            return {
              policyId: String(r.policy_id),
              kind: (r.kind as 'managed' | 'custom') ?? 'custom',
              description: String(r.description ?? ''),
              version: String(r.version),
              defaultVersion: defaultVer,
              document: activeDoc,
              versions,
              attachedTo: {
                users: (r.attached_users as string[]) ?? [],
                groups: (r.attached_groups as string[]) ?? [],
                roles: (r.attached_roles as string[]) ?? [],
              },
            };
          });
          // Ensure built-in managed policies are always visible even before first write
          const seen = new Set(stored.map((p) => p.policyId));
          for (const managed of MANAGED_POLICIES) {
            if (!seen.has(managed.id)) {
              stored.unshift({
                policyId: managed.id,
                kind: 'managed',
                description: managed.description,
                version: managed.version,
                defaultVersion: 1,
                document: managed.document,
                versions: [
                  {
                    versionNumber: 1,
                    versionLabel: managed.version,
                    document: managed.document,
                    createdBy: 'system:managed',
                    createdAtMs: 0,
                  },
                ],
                attachedTo: { users: [], groups: [], roles: [] },
              });
            }
          }
          return stored;
        });
        return { status: 'ok', httpStatus: 200, body: { object: 'list', data: rows } };
      } catch {
        return { status: 'unavailable' };
      }
    },

    async writeUser(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const action = typeof input.action === 'string' ? input.action : '';
      const principalId = validId(input.principalId) ? input.principalId : '';
      if (
        !canWriteIam(
          actor,
          principalId ? `arn:iamrouter::user/${principalId}` : 'arn:iamrouter::user/*',
        )
      ) {
        const ok = await recordDenial(
          actor,
          requestId,
          `iam:user:${action || 'unknown'}`,
          'user',
          principalId || '*',
        );
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      if (!principalId) return { status: 'invalid', errors: ['Valid principalId required'] };
      const now = ports.now();
      try {
        if (action === 'reset-password') {
          // Password reset grants complete identity takeover; require full IAM administrator
          // authority (arn:iamrouter::iam/settings) in addition to target user write permission.
          assertWritePermission(actor, 'arn:iamrouter::iam/settings');
          if (
            Object.keys(input).some((k) => !['action', 'principalId', 'newPassword'].includes(k)) ||
            typeof input.newPassword !== 'string' ||
            !validManagementPassword(input.newPassword)
          ) {
            throw new InvalidPolicyDocumentError([
              'New password must be 12 to 1024 UTF-8 bytes without NUL characters',
            ]);
          }
          await ports.reader.transaction(async (tx) => {
            const targetRes = await tx.query(
              'SELECT principal_id, kind FROM iam_principals WHERE principal_id = $1',
              [principalId],
            );
            const target = targetRes.rows[0] as { principal_id: string; kind: string } | undefined;
            if (!target) throw new NotFoundError();
            if (target.kind !== 'human') {
              throw new InvalidPolicyDocumentError([
                'Service accounts do not have local management passwords',
              ]);
            }
            const credCheck = await tx.query(
              'SELECT 1 FROM management_credentials WHERE principal_id = $1 AND enabled = true LIMIT 1',
              [principalId],
            );
            if (credCheck.rows.length === 0) {
              throw new InvalidPolicyDocumentError([
                'User does not have an enabled local password credential',
              ]);
            }
          });
          const passwordRecord = await hashManagementPassword(input.newPassword);
          const nextRevision = randomUUID();
          return await ports.writer.transaction(async (tx) => {
            await acquireAdminMutationLock(tx);
            const targetRes = await tx.query(
              'SELECT principal_id, kind FROM iam_principals WHERE principal_id = $1',
              [principalId],
            );
            const target = targetRes.rows[0] as { principal_id: string; kind: string } | undefined;
            if (!target) throw new NotFoundError();
            if (target.kind !== 'human') {
              throw new InvalidPolicyDocumentError([
                'Service accounts do not have local management passwords',
              ]);
            }
            const updated = await tx.query(
              `UPDATE management_credentials
               SET password_record = $1, revision = $2
               WHERE principal_id = $3 AND enabled = true
               RETURNING account_name`,
              [passwordRecord, nextRevision, principalId],
            );
            if (updated.rows.length === 0) {
              throw new InvalidPolicyDocumentError([
                'User does not have an enabled local password credential',
              ]);
            }
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:user:reset-password',
              targetKind: 'user',
              targetId: principalId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { accountsReset: updated.rows.length },
            });
            return {
              status: 'ok',
              httpStatus: 200,
              body: { principalId, action: 'reset-password', accountsReset: updated.rows.length },
            } as const;
          });
        }
        return await ports.writer.transaction(async (tx) => {
          await ensureManagedPoliciesInTx(tx, now);
          if (action === 'create') {
            const kind = input.kind;
            if (kind !== 'human' && kind !== 'service') {
              throw new InvalidPolicyDocumentError(['kind must be human or service']);
            }
            const active = input.active === undefined ? true : Boolean(input.active);
            const groupIds = validStringList(input.groupIds);
            const policyIds = validStringList(input.policyIds);
            for (const g of groupIds) assertWritePermission(actor, `arn:iamrouter::group/${g}`);
            for (const p of policyIds) assertWritePermission(actor, `arn:iamrouter::policy/${p}`);
            const exists = await tx.query('SELECT 1 FROM iam_principals WHERE principal_id = $1', [
              principalId,
            ]);
            if (exists.rows.length > 0) throw new ConflictError('principal_exists');
            await tx.query(
              'INSERT INTO iam_principals (principal_id, kind, active) VALUES ($1, $2, $3)',
              [principalId, kind, active],
            );
            for (const g of groupIds) {
              await tx.query(
                'INSERT INTO iam_group_members (group_id, principal_id) VALUES ($1, $2)',
                [g, principalId],
              );
            }
            for (const p of policyIds) {
              await tx.query(
                'INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ($1, $2)',
                [principalId, p],
              );
            }
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:user:create',
              targetKind: 'user',
              targetId: principalId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { kind, active, groupIds, policyIds },
            });
            return { status: 'ok', httpStatus: 201, body: { principalId, kind, active } } as const;
          }

          const existing = await tx.query(
            'SELECT principal_id FROM iam_principals WHERE principal_id = $1',
            [principalId],
          );
          if (existing.rows.length === 0) throw new NotFoundError();

          if (action === 'set-active') {
            if (typeof input.active !== 'boolean')
              throw new InvalidPolicyDocumentError(['active must be boolean']);
            if (!input.active) await acquireAdminMutationLock(tx);
            await tx.query('UPDATE iam_principals SET active = $2 WHERE principal_id = $1', [
              principalId,
              input.active,
            ]);
            if (!input.active) await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'set-groups') {
            const groupIds = validStringList(input.groupIds);
            await acquireAdminMutationLock(tx);
            const currentGroupsRes = await tx.query(
              'SELECT group_id FROM iam_group_members WHERE principal_id = $1',
              [principalId],
            );
            const currentGroups = new Set(
              (currentGroupsRes.rows as { group_id: string }[]).map((row) => row.group_id),
            );
            const nextGroups = new Set(groupIds);
            for (const g of nextGroups) {
              if (!currentGroups.has(g)) assertWritePermission(actor, `arn:iamrouter::group/${g}`);
            }
            for (const g of currentGroups) {
              if (!nextGroups.has(g)) assertWritePermission(actor, `arn:iamrouter::group/${g}`);
            }
            await tx.query('DELETE FROM iam_group_members WHERE principal_id = $1', [principalId]);
            for (const g of groupIds) {
              await tx.query(
                'INSERT INTO iam_group_members (group_id, principal_id) VALUES ($1, $2)',
                [g, principalId],
              );
            }
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'attach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query(
              'INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [principalId, input.policyId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'detach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query(
              'DELETE FROM iam_principal_policies WHERE principal_id = $1 AND policy_id = $2',
              [principalId, input.policyId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'put-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            const parsed = parsePolicyDocument(input.document);
            await acquireAdminMutationLock(tx);
            await tx.query(
              `INSERT INTO iam_inline_policies (owner_kind, owner_id, name, document, updated_by, updated_at_ms)
               VALUES ('user', $1, $2, $3::jsonb, $4, $5)
               ON CONFLICT (owner_kind, owner_id, name) DO UPDATE
               SET document = EXCLUDED.document, updated_by = EXCLUDED.updated_by, updated_at_ms = EXCLUDED.updated_at_ms`,
              [principalId, input.name, JSON.stringify(parsed.document), actor.id, now],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'delete-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            await acquireAdminMutationLock(tx);
            await tx.query(
              "DELETE FROM iam_inline_policies WHERE owner_kind = 'user' AND owner_id = $1 AND name = $2",
              [principalId, input.name],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'clear-quota') {
            const refs = await tx.query(
              'SELECT 1 FROM routing_reservations WHERE principal_id = $1 LIMIT 1',
              [principalId],
            );
            if (refs.rows.length === 0) {
              await tx.query('DELETE FROM reservation_principals WHERE principal_id = $1', [
                principalId,
              ]);
            } else {
              await tx.query(
                'UPDATE reservation_principals SET valid_until_ms = 0, blocked = false WHERE principal_id = $1',
                [principalId],
              );
            }
          } else if (action === 'set-quota') {
            if (
              typeof input.requestLimit !== 'number' ||
              !Number.isSafeInteger(input.requestLimit) ||
              input.requestLimit < 0
            ) {
              throw new InvalidPolicyDocumentError(['Invalid quota fields']);
            }
            const requestLimit = input.requestLimit;
            const budget =
              typeof input.budget === 'number'
                ? Number.isFinite(input.budget) && input.budget >= 0
                  ? String(input.budget)
                  : ''
                : typeof input.budget === 'string'
                  ? input.budget
                  : '';
            if (
              input.currency !== undefined &&
              (typeof input.currency !== 'string' || !/^[A-Z]{3}$/u.test(input.currency))
            ) {
              throw new InvalidPolicyDocumentError(['Invalid quota fields']);
            }
            const currency = input.currency ?? 'USD';
            if (
              input.windowMs !== undefined &&
              (typeof input.windowMs !== 'number' ||
                !Number.isSafeInteger(input.windowMs) ||
                input.windowMs < 60_000)
            ) {
              throw new InvalidPolicyDocumentError(['Invalid quota fields']);
            }
            const windowMs = input.windowMs ?? 86_400_000;
            if (input.blocked !== undefined && typeof input.blocked !== 'boolean') {
              throw new InvalidPolicyDocumentError(['Invalid quota fields']);
            }
            const blocked = input.blocked ?? false;
            if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,8})?$/u.test(budget)) {
              throw new InvalidPolicyDocumentError(['Invalid quota fields']);
            }
            const validUntilMs = now + 365 * 86_400_000;
            await tx.query(
              `INSERT INTO reservation_principals (principal_id, version, currency, window_ms, request_limit, budget, valid_until_ms, blocked)
               VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8)
               ON CONFLICT (principal_id) DO UPDATE
               SET version = EXCLUDED.version, currency = EXCLUDED.currency, window_ms = EXCLUDED.window_ms,
                   request_limit = EXCLUDED.request_limit, budget = EXCLUDED.budget,
                   valid_until_ms = EXCLUDED.valid_until_ms, blocked = EXCLUDED.blocked`,
              [
                principalId,
                `v-${now}`,
                currency,
                windowMs,
                requestLimit,
                budget,
                validUntilMs,
                blocked,
              ],
            );
          } else {
            throw new InvalidPolicyDocumentError([`Unsupported user action "${action}"`]);
          }

          await appendAudit(tx, now, {
            requestId,
            actorId: actor.id,
            operation: `iam:user:${action}`,
            targetKind: 'user',
            targetId: principalId,
            outcome: 'allowed',
            policyVersions: actor.policyVersions,
          });
          return { status: 'ok', httpStatus: 200, body: { principalId, action } } as const;
        });
      } catch (error) {
        if (error instanceof DeniedError) {
          const ok = await recordDenial(
            actor,
            requestId,
            `iam:user:${action}`,
            'user',
            principalId,
          );
          return ok ? { status: 'denied' } : { status: 'unavailable' };
        }
        if (error instanceof LastAdminLockoutError) {
          await recordDenial(
            actor,
            requestId,
            `iam:user:${action}`,
            'user',
            principalId,
            'conflict',
          );
          return { status: 'conflict', code: 'last_admin_protected' };
        }
        if (error instanceof ConflictError) return { status: 'conflict', code: error.code };
        if (error instanceof NotFoundError) return { status: 'not_found' };
        if (error instanceof InvalidPolicyDocumentError)
          return { status: 'invalid', errors: error.errors };
        return { status: 'unavailable' };
      }
    },

    async writeGroup(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const action = typeof input.action === 'string' ? input.action : '';
      const groupId = validId(input.groupId) ? input.groupId : '';
      if (
        !canWriteIam(actor, groupId ? `arn:iamrouter::group/${groupId}` : 'arn:iamrouter::group/*')
      ) {
        const ok = await recordDenial(
          actor,
          requestId,
          `iam:group:${action || 'unknown'}`,
          'group',
          groupId || '*',
        );
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      if (!groupId) return { status: 'invalid', errors: ['Valid groupId required'] };
      const now = ports.now();
      try {
        return await ports.writer.transaction(async (tx) => {
          await ensureManagedPoliciesInTx(tx, now);
          if (action === 'create') {
            const description = validDescription(input.description);
            const policyIds = validStringList(input.policyIds);
            const memberIds = validStringList(input.memberIds);
            for (const p of policyIds) assertWritePermission(actor, `arn:iamrouter::policy/${p}`);
            for (const m of memberIds) assertWritePermission(actor, `arn:iamrouter::user/${m}`);
            const exists = await tx.query('SELECT 1 FROM iam_groups WHERE group_id = $1', [
              groupId,
            ]);
            if (exists.rows.length > 0) throw new ConflictError('group_exists');
            await tx.query('INSERT INTO iam_groups (group_id, description) VALUES ($1, $2)', [
              groupId,
              description,
            ]);
            for (const p of policyIds) {
              await tx.query(
                'INSERT INTO iam_group_policies (group_id, policy_id) VALUES ($1, $2)',
                [groupId, p],
              );
            }
            for (const m of memberIds) {
              await tx.query(
                'INSERT INTO iam_group_members (group_id, principal_id) VALUES ($1, $2)',
                [groupId, m],
              );
            }
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:group:create',
              targetKind: 'group',
              targetId: groupId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { policyIds, memberIds },
            });
            return { status: 'ok', httpStatus: 201, body: { groupId, description } } as const;
          }

          const existing = await tx.query('SELECT group_id FROM iam_groups WHERE group_id = $1', [
            groupId,
          ]);
          if (existing.rows.length === 0) throw new NotFoundError();

          if (action === 'update') {
            const description = validDescription(input.description);
            await tx.query('UPDATE iam_groups SET description = $2 WHERE group_id = $1', [
              groupId,
              description,
            ]);
          } else if (action === 'delete') {
            await acquireAdminMutationLock(tx);
            await tx.query('DELETE FROM iam_groups WHERE group_id = $1', [groupId]);
            await tx.query(
              "DELETE FROM iam_inline_policies WHERE owner_kind = 'group' AND owner_id = $1",
              [groupId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'set-members') {
            const memberIds = validStringList(input.memberIds);
            await acquireAdminMutationLock(tx);
            const currentMembersRes = await tx.query(
              'SELECT principal_id FROM iam_group_members WHERE group_id = $1',
              [groupId],
            );
            const currentMembers = new Set(
              (currentMembersRes.rows as { principal_id: string }[]).map((row) => row.principal_id),
            );
            const nextMembers = new Set(memberIds);
            for (const m of nextMembers) {
              if (!currentMembers.has(m)) assertWritePermission(actor, `arn:iamrouter::user/${m}`);
            }
            for (const m of currentMembers) {
              if (!nextMembers.has(m)) assertWritePermission(actor, `arn:iamrouter::user/${m}`);
            }
            await tx.query('DELETE FROM iam_group_members WHERE group_id = $1', [groupId]);
            for (const m of memberIds) {
              await tx.query(
                'INSERT INTO iam_group_members (group_id, principal_id) VALUES ($1, $2)',
                [groupId, m],
              );
            }
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'attach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query(
              'INSERT INTO iam_group_policies (group_id, policy_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [groupId, input.policyId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'detach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query(
              'DELETE FROM iam_group_policies WHERE group_id = $1 AND policy_id = $2',
              [groupId, input.policyId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'put-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            const parsed = parsePolicyDocument(input.document);
            await acquireAdminMutationLock(tx);
            await tx.query(
              `INSERT INTO iam_inline_policies (owner_kind, owner_id, name, document, updated_by, updated_at_ms)
               VALUES ('group', $1, $2, $3::jsonb, $4, $5)
               ON CONFLICT (owner_kind, owner_id, name) DO UPDATE
               SET document = EXCLUDED.document, updated_by = EXCLUDED.updated_by, updated_at_ms = EXCLUDED.updated_at_ms`,
              [groupId, input.name, JSON.stringify(parsed.document), actor.id, now],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'delete-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            await acquireAdminMutationLock(tx);
            await tx.query(
              "DELETE FROM iam_inline_policies WHERE owner_kind = 'group' AND owner_id = $1 AND name = $2",
              [groupId, input.name],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else {
            throw new InvalidPolicyDocumentError([`Unsupported group action "${action}"`]);
          }

          await appendAudit(tx, now, {
            requestId,
            actorId: actor.id,
            operation: `iam:group:${action}`,
            targetKind: 'group',
            targetId: groupId,
            outcome: 'allowed',
            policyVersions: actor.policyVersions,
          });
          return { status: 'ok', httpStatus: 200, body: { groupId, action } } as const;
        });
      } catch (error) {
        if (error instanceof DeniedError) {
          const ok = await recordDenial(actor, requestId, `iam:group:${action}`, 'group', groupId);
          return ok ? { status: 'denied' } : { status: 'unavailable' };
        }
        if (error instanceof LastAdminLockoutError) {
          await recordDenial(actor, requestId, `iam:group:${action}`, 'group', groupId, 'conflict');
          return { status: 'conflict', code: 'last_admin_protected' };
        }
        if (error instanceof ConflictError) return { status: 'conflict', code: error.code };
        if (error instanceof NotFoundError) return { status: 'not_found' };
        if (error instanceof InvalidPolicyDocumentError)
          return { status: 'invalid', errors: error.errors };
        return { status: 'unavailable' };
      }
    },

    async writeRole(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const action = typeof input.action === 'string' ? input.action : '';
      const roleId = validId(input.roleId) ? input.roleId : '';
      if (!canWriteIam(actor, roleId ? `arn:iamrouter::role/${roleId}` : 'arn:iamrouter::role/*')) {
        const ok = await recordDenial(
          actor,
          requestId,
          `iam:role:${action || 'unknown'}`,
          'role',
          roleId || '*',
        );
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      if (!roleId) return { status: 'invalid', errors: ['Valid roleId required'] };
      const now = ports.now();
      try {
        return await ports.writer.transaction(async (tx) => {
          await ensureManagedPoliciesInTx(tx, now);
          if (action === 'create') {
            const description = validDescription(input.description);
            if (
              input.maxSessionSeconds !== undefined &&
              (typeof input.maxSessionSeconds !== 'number' ||
                !Number.isSafeInteger(input.maxSessionSeconds) ||
                input.maxSessionSeconds < 900 ||
                input.maxSessionSeconds > 43200)
            ) {
              throw new InvalidPolicyDocumentError([
                'maxSessionSeconds must be between 900 and 43200',
              ]);
            }
            const maxSessionSeconds = input.maxSessionSeconds ?? 3600;
            const trustPolicy = parseTrustPolicyDocument(input.trustPolicy);
            const policyIds = validStringList(input.policyIds);
            for (const p of policyIds) assertWritePermission(actor, `arn:iamrouter::policy/${p}`);
            const exists = await tx.query('SELECT 1 FROM iam_roles WHERE role_id = $1', [roleId]);
            if (exists.rows.length > 0) throw new ConflictError('role_exists');
            await tx.query(
              'INSERT INTO iam_roles (role_id, description, trust_policy, max_session_seconds) VALUES ($1, $2, $3::jsonb, $4)',
              [roleId, description, JSON.stringify(trustPolicy), maxSessionSeconds],
            );
            for (const p of policyIds) {
              await tx.query('INSERT INTO iam_role_policies (role_id, policy_id) VALUES ($1, $2)', [
                roleId,
                p,
              ]);
            }
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:role:create',
              targetKind: 'role',
              targetId: roleId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { maxSessionSeconds, policyIds },
            });
            return {
              status: 'ok',
              httpStatus: 201,
              body: { roleId, description, maxSessionSeconds },
            } as const;
          }

          const existing = await tx.query('SELECT role_id FROM iam_roles WHERE role_id = $1', [
            roleId,
          ]);
          if (existing.rows.length === 0) throw new NotFoundError();

          if (action === 'update') {
            if (input.description !== undefined) {
              await tx.query('UPDATE iam_roles SET description = $2 WHERE role_id = $1', [
                roleId,
                validDescription(input.description),
              ]);
            }
            if (input.trustPolicy !== undefined) {
              const trustPolicy = parseTrustPolicyDocument(input.trustPolicy);
              await tx.query('UPDATE iam_roles SET trust_policy = $2::jsonb WHERE role_id = $1', [
                roleId,
                JSON.stringify(trustPolicy),
              ]);
            }
            if (input.maxSessionSeconds !== undefined) {
              if (
                typeof input.maxSessionSeconds !== 'number' ||
                !Number.isSafeInteger(input.maxSessionSeconds) ||
                input.maxSessionSeconds < 900 ||
                input.maxSessionSeconds > 43200
              ) {
                throw new InvalidPolicyDocumentError([
                  'maxSessionSeconds must be between 900 and 43200',
                ]);
              }
              await tx.query('UPDATE iam_roles SET max_session_seconds = $2 WHERE role_id = $1', [
                roleId,
                input.maxSessionSeconds,
              ]);
            }
          } else if (action === 'delete') {
            await acquireAdminMutationLock(tx);
            await tx.query('DELETE FROM iam_principal_roles WHERE role_id = $1', [roleId]);
            await tx.query('DELETE FROM iam_role_policies WHERE role_id = $1', [roleId]);
            await tx.query(
              "DELETE FROM iam_inline_policies WHERE owner_kind = 'role' AND owner_id = $1",
              [roleId],
            );
            await tx.query('DELETE FROM iam_roles WHERE role_id = $1', [roleId]);
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'attach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query(
              'INSERT INTO iam_role_policies (role_id, policy_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
              [roleId, input.policyId],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'detach-policy') {
            if (!validId(input.policyId))
              throw new InvalidPolicyDocumentError(['Valid policyId required']);
            assertWritePermission(actor, `arn:iamrouter::policy/${input.policyId}`);
            await acquireAdminMutationLock(tx);
            await tx.query('DELETE FROM iam_role_policies WHERE role_id = $1 AND policy_id = $2', [
              roleId,
              input.policyId,
            ]);
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'put-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            const parsed = parsePolicyDocument(input.document);
            await acquireAdminMutationLock(tx);
            await tx.query(
              `INSERT INTO iam_inline_policies (owner_kind, owner_id, name, document, updated_by, updated_at_ms)
               VALUES ('role', $1, $2, $3::jsonb, $4, $5)
               ON CONFLICT (owner_kind, owner_id, name) DO UPDATE
               SET document = EXCLUDED.document, updated_by = EXCLUDED.updated_by, updated_at_ms = EXCLUDED.updated_at_ms`,
              [roleId, input.name, JSON.stringify(parsed.document), actor.id, now],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else if (action === 'delete-inline-policy') {
            if (!validId(input.name, 128))
              throw new InvalidPolicyDocumentError(['Valid inline policy name required']);
            assertWritePermission(actor, 'arn:iamrouter::policy/*');
            await acquireAdminMutationLock(tx);
            await tx.query(
              "DELETE FROM iam_inline_policies WHERE owner_kind = 'role' AND owner_id = $1 AND name = $2",
              [roleId, input.name],
            );
            await assertAtLeastOneHumanAdmin(tx);
          } else {
            throw new InvalidPolicyDocumentError([`Unsupported role action "${action}"`]);
          }

          await appendAudit(tx, now, {
            requestId,
            actorId: actor.id,
            operation: `iam:role:${action}`,
            targetKind: 'role',
            targetId: roleId,
            outcome: 'allowed',
            policyVersions: actor.policyVersions,
          });
          return { status: 'ok', httpStatus: 200, body: { roleId, action } } as const;
        });
      } catch (error) {
        if (error instanceof DeniedError) {
          const ok = await recordDenial(actor, requestId, `iam:role:${action}`, 'role', roleId);
          return ok ? { status: 'denied' } : { status: 'unavailable' };
        }
        if (error instanceof LastAdminLockoutError) {
          await recordDenial(actor, requestId, `iam:role:${action}`, 'role', roleId, 'conflict');
          return { status: 'conflict', code: 'last_admin_protected' };
        }
        if (error instanceof ConflictError) return { status: 'conflict', code: error.code };
        if (error instanceof NotFoundError) return { status: 'not_found' };
        if (error instanceof InvalidPolicyDocumentError)
          return { status: 'invalid', errors: error.errors };
        return { status: 'unavailable' };
      }
    },

    async assumeRole(
      actor: BuiltinManagementActor,
      authMethod: 'standard' | 'sso',
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const roleId = validId(input.roleId) ? input.roleId : '';
      if (!roleId) return { status: 'invalid', errors: ['Valid roleId required'] };
      if (input.context !== undefined) {
        return {
          status: 'invalid',
          errors: ['Caller-supplied context is not allowed on role assumption'],
        };
      }
      const now = ports.now();

      // Derive condition context strictly from server-verified session/actor attributes.
      const trustedContext: ConditionContext = Object.freeze({
        'iam:principalId': actor.id,
        'iam:authMethod': authMethod,
      });
      const callerPerm = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'iam:AssumeRole',
        resource: `arn:iamrouter::role/${roleId}`,
        context: trustedContext,
      });
      if (callerPerm.effect !== 'Allow') {
        const ok = await recordDenial(actor, requestId, 'iam:role:assume', 'role-session', roleId);
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }

      try {
        return await ports.writer.transaction(async (tx) => {
          const res = await tx.query(
            'SELECT trust_policy, max_session_seconds FROM iam_roles WHERE role_id = $1',
            [roleId],
          );
          if (res.rows.length === 0) throw new NotFoundError();
          const row = res.rows[0] as { trust_policy: unknown; max_session_seconds: number };
          const trustDoc = row.trust_policy ? parseTrustPolicyDocument(row.trust_policy) : null;
          const trustCheck = evaluateTrustPolicy(trustDoc, {
            principalId: actor.id,
            authMethod,
            context: trustedContext,
          });
          if (!trustCheck.allowed) throw new DeniedError();

          const maxSeconds = Number(row.max_session_seconds ?? 3600);
          if (
            input.durationSeconds !== undefined &&
            (typeof input.durationSeconds !== 'number' ||
              !Number.isSafeInteger(input.durationSeconds) ||
              input.durationSeconds < 900 ||
              input.durationSeconds > maxSeconds)
          ) {
            throw new InvalidPolicyDocumentError([
              `durationSeconds must be between 900 and ${maxSeconds}`,
            ]);
          }
          const requestedSeconds = input.durationSeconds ?? maxSeconds;
          const sessionToken = `iamr_sts_${randomBytes(24).toString('base64url')}`;
          const sessionHash = createHash('sha256').update(sessionToken, 'utf8').digest('hex');
          const expiresAt = now + requestedSeconds * 1000;
          await tx.query(
            `INSERT INTO iam_role_sessions (session_hash, role_id, principal_id, issued_at_ms, expires_at_ms)
             VALUES ($1, $2, $3, $4, $5)`,
            [sessionHash, roleId, actor.id, now, expiresAt],
          );
          await appendAudit(tx, now, {
            requestId,
            actorId: actor.id,
            operation: 'iam:role:assume',
            targetKind: 'role-session',
            targetId: roleId,
            outcome: 'allowed',
            policyVersions: actor.policyVersions,
            summary: { durationSeconds: requestedSeconds, expiresAt },
          });
          return {
            status: 'ok',
            httpStatus: 201,
            body: {
              sessionToken,
              roleId,
              principalId: actor.id,
              issuedAt: now,
              expiresAt,
            },
          } as const;
        });
      } catch (error) {
        if (error instanceof DeniedError) {
          const ok = await recordDenial(
            actor,
            requestId,
            'iam:role:assume',
            'role-session',
            roleId,
          );
          return ok ? { status: 'denied' } : { status: 'unavailable' };
        }
        if (error instanceof NotFoundError) return { status: 'not_found' };
        if (error instanceof InvalidPolicyDocumentError)
          return { status: 'invalid', errors: error.errors };
        return { status: 'unavailable' };
      }
    },

    async writePolicy(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const action = typeof input.action === 'string' ? input.action : '';
      const policyId = validId(input.policyId) ? input.policyId : '';
      if (
        !canWriteIam(
          actor,
          policyId ? `arn:iamrouter::policy/${policyId}` : 'arn:iamrouter::policy/*',
        )
      ) {
        const ok = await recordDenial(
          actor,
          requestId,
          `iam:policy:${action || 'unknown'}`,
          'policy',
          policyId || '*',
        );
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      if (!policyId) return { status: 'invalid', errors: ['Valid policyId required'] };
      const now = ports.now();
      try {
        return await ports.writer.transaction(async (tx) => {
          await ensureManagedPoliciesInTx(tx, now);
          if (action === 'create') {
            if (MANAGED_POLICY_IDS.has(policyId))
              throw new ConflictError('managed_policy_reserved');
            const description = validDescription(input.description);
            const parsed = parsePolicyDocument(input.document);
            const exists = await tx.query('SELECT 1 FROM iam_policies WHERE policy_id = $1', [
              policyId,
            ]);
            if (exists.rows.length > 0) throw new ConflictError('policy_exists');
            await tx.query(
              `INSERT INTO iam_policies (policy_id, version, statements, kind, description, default_version)
               VALUES ($1, 'v1', $2::jsonb, 'custom', $3, 1)`,
              [policyId, JSON.stringify(parsed.document.Statement), description],
            );
            await tx.query(
              `INSERT INTO iam_policy_versions (policy_id, version_number, version_label, document, created_by, created_at_ms)
               VALUES ($1, 1, 'v1', $2::jsonb, $3, $4)`,
              [policyId, JSON.stringify(parsed.document), actor.id, now],
            );
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:policy:create',
              targetKind: 'policy',
              targetId: policyId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { version: 'v1' },
            });
            return {
              status: 'ok',
              httpStatus: 201,
              body: { policyId, version: 'v1', defaultVersion: 1, document: parsed.document },
            } as const;
          }

          if (input.dryRun !== true && (action === 'create-version' || action === 'set-default')) {
            await acquireAdminMutationLock(tx);
          }
          const existingRes = await tx.query(
            'SELECT policy_id, kind, default_version FROM iam_policies WHERE policy_id = $1 FOR UPDATE',
            [policyId],
          );
          if (existingRes.rows.length === 0) throw new NotFoundError();
          const existing = existingRes.rows[0] as { kind: string; default_version: number };
          if (existing.kind === 'managed' || MANAGED_POLICY_IDS.has(policyId)) {
            throw new ConflictError('managed_policy_readonly');
          }

          if (action === 'create-version') {
            const parsed = parsePolicyDocument(input.document);
            const impacts = await computePolicyImpacts(tx, policyId, parsed.statements);
            if (input.dryRun === true) {
              return {
                status: 'ok',
                httpStatus: 200,
                body: { dryRun: true, policyId, impacts },
              } as const;
            }
            const setAsDefault = input.setAsDefault !== false;
            if (setAsDefault) await acquireAdminMutationLock(tx);
            const nextRes = await tx.query(
              'SELECT COALESCE(MAX(version_number), 0)::int + 1 AS next_version FROM iam_policy_versions WHERE policy_id = $1',
              [policyId],
            );
            const nextVersion = Number((nextRes.rows[0] as { next_version: number }).next_version);
            const versionLabel = `v${nextVersion}`;
            await tx.query(
              `INSERT INTO iam_policy_versions (policy_id, version_number, version_label, document, created_by, created_at_ms)
               VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
              [policyId, nextVersion, versionLabel, JSON.stringify(parsed.document), actor.id, now],
            );
            if (setAsDefault) {
              await tx.query(
                `UPDATE iam_policies SET version = $2, statements = $3::jsonb, default_version = $4 WHERE policy_id = $1`,
                [policyId, versionLabel, JSON.stringify(parsed.document.Statement), nextVersion],
              );
              await assertAtLeastOneHumanAdmin(tx);
            }
            if (input.description !== undefined) {
              await tx.query('UPDATE iam_policies SET description = $2 WHERE policy_id = $1', [
                policyId,
                validDescription(input.description),
              ]);
            }
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:policy:create-version',
              targetKind: 'policy',
              targetId: policyId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { versionNumber: nextVersion, setAsDefault, impactCount: impacts.length },
            });
            return {
              status: 'ok',
              httpStatus: 200,
              body: {
                policyId,
                versionNumber: nextVersion,
                version: versionLabel,
                setAsDefault,
                impacts,
              },
            } as const;
          }

          if (action === 'set-default') {
            if (
              typeof input.versionNumber !== 'number' ||
              !Number.isSafeInteger(input.versionNumber) ||
              input.versionNumber < 1
            ) {
              throw new InvalidPolicyDocumentError(['Valid versionNumber required']);
            }
            const versionNumber = input.versionNumber;
            const verRes = await tx.query(
              'SELECT version_label, document FROM iam_policy_versions WHERE policy_id = $1 AND version_number = $2',
              [policyId, versionNumber],
            );
            if (verRes.rows.length === 0) throw new NotFoundError();
            const ver = verRes.rows[0] as { version_label: string; document: unknown };
            const parsed = parsePolicyDocument(ver.document);
            const impacts = await computePolicyImpacts(tx, policyId, parsed.statements);
            if (input.dryRun === true) {
              return {
                status: 'ok',
                httpStatus: 200,
                body: { dryRun: true, policyId, versionNumber, impacts },
              } as const;
            }
            await acquireAdminMutationLock(tx);
            await tx.query(
              'UPDATE iam_policies SET version = $2, statements = $3::jsonb, default_version = $4 WHERE policy_id = $1',
              [
                policyId,
                ver.version_label,
                JSON.stringify(parsed.document.Statement),
                versionNumber,
              ],
            );
            await assertAtLeastOneHumanAdmin(tx);
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:policy:set-default',
              targetKind: 'policy',
              targetId: policyId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: { versionNumber, impactCount: impacts.length },
            });
            return {
              status: 'ok',
              httpStatus: 200,
              body: { policyId, versionNumber, version: ver.version_label, impacts },
            } as const;
          }

          if (action === 'delete') {
            const refs = await tx.query(
              `SELECT
                 EXISTS(SELECT 1 FROM iam_principal_policies WHERE policy_id = $1) OR
                 EXISTS(SELECT 1 FROM iam_group_policies WHERE policy_id = $1) OR
                 EXISTS(SELECT 1 FROM iam_role_policies WHERE policy_id = $1) AS attached`,
              [policyId],
            );
            if ((refs.rows[0] as { attached?: boolean } | undefined)?.attached) {
              throw new ConflictError('policy_attached');
            }
            await tx.query('DELETE FROM iam_policies WHERE policy_id = $1', [policyId]);
            await appendAudit(tx, now, {
              requestId,
              actorId: actor.id,
              operation: 'iam:policy:delete',
              targetKind: 'policy',
              targetId: policyId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
            });
            return { status: 'ok', httpStatus: 200, body: { policyId, deleted: true } } as const;
          }

          throw new InvalidPolicyDocumentError([`Unsupported policy action "${action}"`]);
        });
      } catch (error) {
        if (error instanceof LastAdminLockoutError) {
          await recordDenial(
            actor,
            requestId,
            `iam:policy:${action}`,
            'policy',
            policyId,
            'conflict',
          );
          return { status: 'conflict', code: 'last_admin_protected' };
        }
        if (error instanceof ConflictError) return { status: 'conflict', code: error.code };
        if (error instanceof NotFoundError) return { status: 'not_found' };
        if (error instanceof InvalidPolicyDocumentError)
          return { status: 'invalid', errors: error.errors };
        return { status: 'unavailable' };
      }
    },

    async recordDomainDenial(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: string,
      targetId = actor.id,
    ): Promise<boolean> {
      return recordDenial(actor, requestId, operation, 'user', targetId, 'denied');
    },

    async recordDomainAudit(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: string,
      targetKind: 'user' | 'group' | 'role' | 'policy' | 'simulation' | 'role-session',
      targetId: string,
      outcome: 'allowed' | 'denied' | 'conflict' | 'invalid',
      summary?: Record<string, unknown>,
    ): Promise<boolean> {
      try {
        await auditClient.transaction(async (tx) => {
          await appendAudit(tx, ports.now(), {
            requestId,
            actorId: actor.id,
            operation,
            targetKind,
            targetId,
            outcome,
            policyVersions: actor.policyVersions,
            ...(summary ? { summary } : {}),
          });
        });
        return true;
      } catch {
        return false;
      }
    },

    async getCatalog(actor: BuiltinManagementActor, requestId: string): Promise<IamStoreResult> {
      if (!canReadIam(actor)) {
        const ok = await recordDenial(actor, requestId, 'iam.catalog.read', 'policy', '*');
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      return { status: 'ok', httpStatus: 200, body: getPolicyCatalog() };
    },

    async recordAccountAudit(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'account:password-change' | 'account:session-revoke',
      outcome: 'allowed' | 'denied' | 'invalid',
      summary?: Record<string, unknown>,
    ): Promise<boolean> {
      try {
        await auditClient.transaction(async (tx) => {
          await appendAudit(tx, ports.now(), {
            requestId,
            actorId: actor.id,
            operation,
            targetKind: 'user',
            targetId: actor.id,
            outcome,
            policyVersions: actor.policyVersions,
            ...(summary ? { summary } : {}),
          });
        });
        return true;
      } catch {
        return false;
      }
    },

    async changeOwnPassword(input: {
      readonly actor: BuiltinManagementActor;
      readonly requestId: string;
      readonly account: string;
      readonly expectedPasswordRecord: string;
      readonly expectedRevision: string;
      readonly nextPasswordRecord: string;
      readonly nextRevision: string;
      readonly revokedOtherSessions: number;
    }): Promise<IamStoreResult> {
      if (!ports.writer) return { status: 'not_found' };
      const now = ports.now();
      try {
        return await ports.writer.transaction(async (tx) => {
          const updated = await tx.query(
            `UPDATE management_credentials
             SET password_record = $1, revision = $2
             WHERE account_name = $3
               AND principal_id = $4
               AND enabled = true
               AND password_record = $5
               AND revision = $6
               AND EXISTS (
                 SELECT 1 FROM iam_principals
                 WHERE principal_id = $4 AND kind = 'human' AND active = true
               )
             RETURNING account_name`,
            [
              input.nextPasswordRecord,
              input.nextRevision,
              input.account,
              input.actor.id,
              input.expectedPasswordRecord,
              input.expectedRevision,
            ],
          );
          if (updated.rows.length !== 1) throw new ConflictError('credential_changed');
          await appendAudit(tx, now, {
            requestId: input.requestId,
            actorId: input.actor.id,
            operation: 'account:password-change',
            targetKind: 'user',
            targetId: input.actor.id,
            outcome: 'allowed',
            policyVersions: input.actor.policyVersions,
            summary: {
              revokedOtherSessions: input.revokedOtherSessions,
              rotatedCurrentSession: true,
            },
          });
          return { status: 'ok', httpStatus: 200, body: { changed: true } } as const;
        });
      } catch (error) {
        if (error instanceof ConflictError) return { status: 'conflict', code: error.code };
        return { status: 'unavailable' };
      }
    },

    async simulate(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<IamStoreResult> {
      const targetPrincipalId = typeof input.principalId === 'string' ? input.principalId : '*';
      if (!canReadIam(actor)) {
        const ok = await recordDenial(
          actor,
          requestId,
          'iam:simulate',
          'simulation',
          targetPrincipalId,
        );
        return ok ? { status: 'denied' } : { status: 'unavailable' };
      }
      try {
        const result = await ports.reader.transaction(async (tx) => {
          const simulator = createDetailedPostgresPolicySimulator(tx);
          return simulator({
            principalId: input.principalId as string,
            action: input.action as string,
            resource: input.resource as string,
            ...(input.context === undefined ? {} : { context: input.context as ConditionContext }),
            ...(input.authMethod === undefined
              ? {}
              : { authMethod: input.authMethod as 'standard' | 'sso' | 'service' }),
          });
        });
        if (!result) return { status: 'not_found' };
        // Audit simulation durably when writer/audit connection is available
        try {
          await auditClient.transaction(async (tx) => {
            await appendAudit(tx, ports.now(), {
              requestId,
              actorId: actor.id,
              operation: 'iam:simulate',
              targetKind: 'simulation',
              targetId: result.principalId,
              outcome: 'allowed',
              policyVersions: actor.policyVersions,
              summary: {
                action: result.action,
                resource: result.resource,
                effect: result.effect,
                reason: result.reason,
              },
            });
          });
        } catch {
          return { status: 'unavailable' };
        }
        return { status: 'ok', httpStatus: 200, body: result };
      } catch (error) {
        if (error instanceof InvalidPolicySimulationInput) {
          return { status: 'invalid', errors: ['Invalid simulation input'] };
        }
        return { status: 'unavailable' };
      }
    },
  };
}
