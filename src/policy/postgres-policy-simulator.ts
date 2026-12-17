import {
  createPostgresIdentitySnapshotStore,
  type IdentitySnapshotSqlClient,
} from '../identity/postgres-snapshots.ts';
import type { ConditionContext } from './conditions.ts';
import type { DecisionReason, StatementTraceEntry } from './evaluate.ts';
import {
  type AttachmentDecision,
  evaluateAttachments,
  evaluateAttachmentsWithTrace,
  type PolicyVersion,
  type VersionedPolicy,
} from './evaluate-attachments.ts';
import {
  evaluateTrustPolicy,
  parseStoredStatements,
  parseTrustPolicyDocument,
} from './policy-document.ts';

export interface PolicySimulationInput {
  readonly principalId: string;
  readonly action: string;
  readonly resource: string;
  readonly context?: ConditionContext;
  readonly authMethod?: 'standard' | 'sso' | 'service';
}

export interface DetailedPolicySimulationResult {
  readonly principalId: string;
  readonly principalKind: 'human' | 'service' | 'role';
  readonly principalActive: boolean;
  readonly action: string;
  readonly resource: string;
  readonly effect: 'Allow' | 'Deny';
  readonly reason: DecisionReason | 'unresolved-attachment' | 'trust-denied';
  readonly policyVersions: readonly PolicyVersion[];
  readonly decidingStatement?: StatementTraceEntry;
  readonly statements: readonly StatementTraceEntry[];
}

export class InvalidPolicySimulationInput extends Error {
  constructor() {
    super('Invalid policy simulation input');
    this.name = 'InvalidPolicySimulationInput';
  }
}

export class PolicySimulationUnavailable extends Error {
  constructor() {
    super('Policy simulation unavailable');
    this.name = 'PolicySimulationUnavailable';
  }
}

function validText(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function validContext(value: unknown): value is ConditionContext | undefined {
  if (value === undefined) return true;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > 64) return false;
  for (const [key, item] of entries) {
    if (!validText(key, 128)) return false;
    if (
      item !== null &&
      item !== undefined &&
      typeof item !== 'string' &&
      typeof item !== 'number' &&
      typeof item !== 'boolean'
    ) {
      return false;
    }
    if (typeof item === 'string' && item.length > 512) return false;
    if (typeof item === 'number' && !Number.isFinite(item)) return false;
  }
  return true;
}

function validInput(value: unknown): value is PolicySimulationInput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  if (
    input.authMethod !== undefined &&
    input.authMethod !== 'standard' &&
    input.authMethod !== 'sso' &&
    input.authMethod !== 'service'
  ) {
    return false;
  }
  return (
    validText(input.principalId, 256) &&
    validText(input.action, 512) &&
    validText(input.resource, 512) &&
    validContext(input.context)
  );
}

const ROLE_SNAPSHOT_SQL = `
  SELECT jsonb_build_object(
    'id', r.role_id,
    'policyIds', COALESCE((
      SELECT jsonb_agg(rp.policy_id ORDER BY rp.policy_id)
      FROM iam_role_policies rp WHERE rp.role_id = r.role_id
    ), '[]'::jsonb),
    'inlinePolicies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('name', ip.name, 'document', ip.document) ORDER BY ip.name)
      FROM iam_inline_policies ip WHERE ip.owner_kind = 'role' AND ip.owner_id = r.role_id
    ), '[]'::jsonb),
    'policies', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', pol.policy_id, 'version', pol.version, 'statements', pol.statements) ORDER BY pol.policy_id)
      FROM iam_policies pol
      WHERE pol.policy_id IN (SELECT rp.policy_id FROM iam_role_policies rp WHERE rp.role_id = r.role_id)
    ), '[]'::jsonb)
  ) AS snapshot
  FROM iam_roles r
  WHERE r.role_id = $1`;

function extractTargetRoleId(resource: string): string | undefined {
  if (resource.startsWith('arn:iamrouter::role/')) {
    const id = resource.slice('arn:iamrouter::role/'.length);
    return id.length > 0 && !id.includes('*') ? id : undefined;
  }
  if (resource.startsWith('role:')) {
    const id = resource.slice('role:'.length);
    return id.length > 0 && !id.includes('*') ? id : undefined;
  }
  return undefined;
}

/** Trusted internal diagnostic: caller restricts access; a simulated Allow never grants execution. */
export function createPostgresPolicySimulator(
  client: IdentitySnapshotSqlClient,
): (input: PolicySimulationInput) => Promise<AttachmentDecision | undefined> {
  const identities = createPostgresIdentitySnapshotStore(client);
  return async (input) => {
    if (!validInput(input)) throw new InvalidPolicySimulationInput();
    const { principalId, action, resource, context } = input;
    try {
      const snapshot = await identities.loadSnapshot(principalId);
      if (!snapshot) return undefined;
      return evaluateAttachments({
        principal: snapshot.principal,
        ...(snapshot.groups === undefined ? {} : { groups: snapshot.groups }),
        roles: snapshot.roles,
        policies: snapshot.policies,
        action,
        resource,
        ...(context === undefined ? {} : { context }),
      });
    } catch {
      throw new PolicySimulationUnavailable();
    }
  };
}

/** Full policy simulator with statement-level provenance, role simulation, and trust-policy checks. */
export function createDetailedPostgresPolicySimulator(
  client: IdentitySnapshotSqlClient,
): (input: PolicySimulationInput) => Promise<DetailedPolicySimulationResult | undefined> {
  const identities = createPostgresIdentitySnapshotStore(client);
  return async (input) => {
    if (!validInput(input)) throw new InvalidPolicySimulationInput();
    const { principalId, action, resource, context, authMethod } = input;
    try {
      if (principalId.startsWith('role:')) {
        const roleId = principalId.slice('role:'.length);
        if (!validText(roleId, 256)) throw new InvalidPolicySimulationInput();
        const result = await client.query(ROLE_SNAPSHOT_SQL, [roleId]);
        if (result.rows.length === 0) return undefined;
        const row = result.rows[0] as { snapshot?: Record<string, unknown> } | undefined;
        const snap = row?.snapshot;
        if (!snap || typeof snap !== 'object') throw new PolicySimulationUnavailable();
        const policyIds = (snap.policyIds as string[] | undefined) ?? [];
        const rawInline =
          (snap.inlinePolicies as { name: string; document: unknown }[] | undefined) ?? [];
        const rawPolicies =
          (snap.policies as { id: string; version: string; statements: unknown }[] | undefined) ??
          [];
        const policies: VersionedPolicy[] = rawPolicies.map((p) => ({
          id: p.id,
          version: p.version,
          statements: parseStoredStatements(p.statements),
        }));
        const inlinePolicies = rawInline.map((ip) => ({
          name: ip.name,
          statements: parseStoredStatements(ip.document),
        }));
        const traced = evaluateAttachmentsWithTrace({
          principal: {
            id: principalId,
            kind: 'service',
            active: true,
            directPolicyIds: [],
            roleIds: [roleId],
          },
          roles: [{ id: roleId, policyIds, inlinePolicies }],
          policies,
          action,
          resource,
          ...(context === undefined ? {} : { context }),
        });
        return {
          principalId,
          principalKind: 'role',
          principalActive: true,
          action,
          resource,
          effect: traced.effect,
          reason: traced.reason,
          policyVersions: traced.policyVersions,
          ...(traced.decidingStatement === undefined
            ? {}
            : { decidingStatement: traced.decidingStatement }),
          statements: traced.statements,
        };
      }

      const snapshot = await identities.loadSnapshot(principalId);
      if (!snapshot) return undefined;
      const traced = evaluateAttachmentsWithTrace({
        principal: snapshot.principal,
        ...(snapshot.groups === undefined ? {} : { groups: snapshot.groups }),
        roles: snapshot.roles,
        policies: snapshot.policies,
        action,
        resource,
        ...(context === undefined ? {} : { context }),
      });

      // For iam:AssumeRole, ALSO evaluate the target role's trust policy (even admins must be trusted!).
      if (action === 'iam:AssumeRole' && snapshot.principal.active) {
        const targetRoleId = extractTargetRoleId(resource);
        if (targetRoleId) {
          const trustRes = await client.query(
            'SELECT trust_policy FROM iam_roles WHERE role_id = $1',
            [targetRoleId],
          );
          const rawTrust = (trustRes.rows[0] as { trust_policy?: unknown } | undefined)
            ?.trust_policy;
          const trustDoc = rawTrust ? parseTrustPolicyDocument(rawTrust) : null;
          const trustResult = evaluateTrustPolicy(trustDoc, {
            principalId,
            authMethod:
              authMethod ?? (snapshot.principal.kind === 'service' ? 'service' : 'standard'),
            ...(context === undefined ? {} : { context }),
          });
          const trustTraceEntry: StatementTraceEntry = {
            source: `trust-policy:${targetRoleId}`,
            policyId: targetRoleId,
            policyVersion: 'trust',
            statementIndex: 0,
            sid: trustResult.matchedStatement?.Sid ?? 'TrustPolicy',
            effect: trustResult.allowed ? 'Allow' : 'Deny',
            match: trustResult.allowed ? 'matched' : 'condition-failed',
            statement: {
              sid: trustResult.matchedStatement?.Sid ?? 'TrustPolicy',
              effect: trustResult.allowed ? 'Allow' : 'Deny',
              actions: ['iam:AssumeRole'],
              resources: [`arn:iamrouter::role/${targetRoleId}`],
            },
          };
          if (!trustResult.allowed) {
            return {
              principalId,
              principalKind: snapshot.principal.kind,
              principalActive: true,
              action,
              resource,
              effect: 'Deny',
              reason: trustResult.reason === 'explicit-deny' ? 'explicit-deny' : 'trust-denied',
              policyVersions: traced.policyVersions,
              decidingStatement: trustTraceEntry,
              statements: [...traced.statements, trustTraceEntry],
            };
          }
          return {
            principalId,
            principalKind: snapshot.principal.kind,
            principalActive: true,
            action,
            resource,
            effect: traced.effect,
            reason: traced.reason,
            policyVersions: traced.policyVersions,
            ...(traced.decidingStatement === undefined
              ? {}
              : { decidingStatement: traced.decidingStatement }),
            statements: [...traced.statements, trustTraceEntry],
          };
        }
      }

      return {
        principalId,
        principalKind: snapshot.principal.kind,
        principalActive: snapshot.principal.active,
        action,
        resource,
        effect: traced.effect,
        reason: traced.reason,
        policyVersions: traced.policyVersions,
        ...(traced.decidingStatement === undefined
          ? {}
          : { decidingStatement: traced.decidingStatement }),
        statements: traced.statements,
      };
    } catch (error) {
      if (error instanceof InvalidPolicySimulationInput) throw error;
      throw new PolicySimulationUnavailable();
    }
  };
}
