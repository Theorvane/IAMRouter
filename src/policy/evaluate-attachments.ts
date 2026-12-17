import {
  type ConditionContext,
  type DecisionReason,
  type Effect,
  evaluateSourcedWithTrace,
  type SourcedStatement,
  type Statement,
  type StatementTraceEntry,
} from './evaluate.ts';

export interface InlinePolicySnapshot {
  readonly name: string;
  readonly statements: readonly Statement[];
}

export interface PrincipalSnapshot {
  readonly id: string;
  readonly kind: 'human' | 'service';
  readonly active: boolean;
  readonly directPolicyIds: readonly string[];
  readonly groupIds?: readonly string[];
  readonly roleIds: readonly string[];
  readonly inlinePolicies?: readonly InlinePolicySnapshot[];
}

export interface GroupSnapshot {
  readonly id: string;
  readonly policyIds: readonly string[];
  readonly inlinePolicies?: readonly InlinePolicySnapshot[];
}

export interface RoleSnapshot {
  readonly id: string;
  readonly policyIds: readonly string[];
  readonly inlinePolicies?: readonly InlinePolicySnapshot[];
}

export interface VersionedPolicy {
  readonly id: string;
  readonly version: string;
  readonly statements: readonly Statement[];
}

export interface AttachmentInput {
  readonly principal: PrincipalSnapshot;
  readonly groups?: readonly GroupSnapshot[];
  readonly roles: readonly RoleSnapshot[];
  readonly policies: readonly VersionedPolicy[];
  readonly action: string;
  readonly resource: string;
  readonly context?: ConditionContext;
}

export interface PolicyVersion {
  readonly id: string;
  readonly version: string;
}

export interface AttachmentDecision {
  readonly effect: Effect;
  readonly reason: DecisionReason | 'unresolved-attachment';
  readonly policyVersions: readonly PolicyVersion[];
}

export interface AttachmentDecisionWithTrace extends AttachmentDecision {
  readonly decidingStatement?: StatementTraceEntry;
  readonly statements: readonly StatementTraceEntry[];
}

export interface ResolvedAttachments {
  readonly statements: readonly Statement[];
  readonly sourcedStatements: readonly SourcedStatement[];
  readonly policyVersions: readonly PolicyVersion[];
}

function oneRecord<T extends { readonly id: string }>(records: readonly T[], id: string): T | null {
  if (id.length === 0) return null;
  let found: T | null = null;
  for (const record of records) {
    if (record.id !== id) continue;
    if (found !== null) return null;
    found = record;
  }
  return found;
}

const unresolved: AttachmentDecision = {
  effect: 'Deny',
  reason: 'unresolved-attachment',
  policyVersions: [],
};

const unresolvedTrace: AttachmentDecisionWithTrace = {
  ...unresolved,
  statements: [],
};

/** Resolve a complete trusted snapshot once, without applying an action-specific decision. */
export function resolvePolicyAttachments(
  snapshot: Pick<AttachmentInput, 'principal' | 'groups' | 'roles' | 'policies'>,
): ResolvedAttachments | undefined {
  if (!snapshot.principal.active) return undefined;

  const sourcedPolicyRefs: { readonly policyId: string; readonly source: string }[] = [];
  for (const policyId of snapshot.principal.directPolicyIds) {
    sourcedPolicyRefs.push({ policyId, source: 'direct' });
  }

  const groups = snapshot.groups ?? [];
  const groupIds = snapshot.principal.groupIds ?? [];
  const resolvedGroups: GroupSnapshot[] = [];
  for (const groupId of new Set(groupIds)) {
    const group = oneRecord(groups, groupId);
    if (group === null) return undefined;
    resolvedGroups.push(group);
    for (const policyId of group.policyIds) {
      sourcedPolicyRefs.push({ policyId, source: `group:${group.id}` });
    }
  }

  const resolvedRoles: RoleSnapshot[] = [];
  for (const roleId of new Set(snapshot.principal.roleIds)) {
    const role = oneRecord(snapshot.roles, roleId);
    if (role === null) return undefined;
    resolvedRoles.push(role);
    for (const policyId of role.policyIds) {
      sourcedPolicyRefs.push({ policyId, source: `role:${role.id}` });
    }
  }

  const seenPolicies = new Map<string, VersionedPolicy>();
  const sourcedStatements: SourcedStatement[] = [];
  const policyOrder: VersionedPolicy[] = [];

  for (const ref of sourcedPolicyRefs) {
    let policy = seenPolicies.get(ref.policyId);
    if (!policy) {
      const found = oneRecord(snapshot.policies, ref.policyId);
      if (found === null || found.version.length === 0) return undefined;
      policy = found;
      seenPolicies.set(ref.policyId, policy);
      policyOrder.push(policy);
    }
    policy.statements.forEach((statement, statementIndex) => {
      sourcedStatements.push({
        source: ref.source,
        policyId: policy.id,
        policyVersion: policy.version,
        statementIndex,
        statement,
      });
    });
  }

  // Inline policies on principal, groups, and roles
  for (const inline of snapshot.principal.inlinePolicies ?? []) {
    inline.statements.forEach((statement, statementIndex) => {
      sourcedStatements.push({
        source: `inline:${inline.name}`,
        policyId: inline.name,
        policyVersion: 'inline',
        statementIndex,
        statement,
      });
    });
  }
  for (const group of resolvedGroups) {
    for (const inline of group.inlinePolicies ?? []) {
      inline.statements.forEach((statement, statementIndex) => {
        sourcedStatements.push({
          source: `group:${group.id}/inline:${inline.name}`,
          policyId: inline.name,
          policyVersion: 'inline',
          statementIndex,
          statement,
        });
      });
    }
  }
  for (const role of resolvedRoles) {
    for (const inline of role.inlinePolicies ?? []) {
      inline.statements.forEach((statement, statementIndex) => {
        sourcedStatements.push({
          source: `role:${role.id}/inline:${inline.name}`,
          policyId: inline.name,
          policyVersion: 'inline',
          statementIndex,
          statement,
        });
      });
    }
  }

  return {
    statements: sourcedStatements.map((entry) => entry.statement),
    sourcedStatements,
    policyVersions: policyOrder.map(({ id, version }) => ({ id, version })),
  };
}

/** Evaluate a trusted attachment snapshot and return exact policy/statement provenance. */
export function evaluateAttachmentsWithTrace(input: AttachmentInput): AttachmentDecisionWithTrace {
  if (!input.principal.active) {
    return {
      effect: 'Deny',
      reason: 'inactive',
      policyVersions: [],
      statements: [],
    };
  }

  const resolved = resolvePolicyAttachments(input);
  if (!resolved) return unresolvedTrace;

  const decision = evaluateSourcedWithTrace({
    principalActive: true,
    principalId: input.principal.id,
    action: input.action,
    resource: input.resource,
    statements: resolved.sourcedStatements,
    ...(input.context === undefined ? {} : { context: input.context }),
  });
  return {
    ...decision,
    policyVersions: resolved.policyVersions,
  };
}

/** Evaluate a trusted attachment snapshot; authentication must happen before this call. */
export function evaluateAttachments(input: AttachmentInput): AttachmentDecision {
  const traced = evaluateAttachmentsWithTrace(input);
  return {
    effect: traced.effect,
    reason: traced.reason,
    policyVersions: traced.policyVersions,
  };
}
