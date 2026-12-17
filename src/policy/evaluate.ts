import {
  type ConditionContext,
  evaluateConditionBlock,
  globMatches,
  type PolicyConditionBlock,
} from './conditions.ts';

export type {
  ConditionContext,
  ConditionContextValue,
  PolicyConditionBlock,
} from './conditions.ts';

export type Effect = 'Allow' | 'Deny';

export interface Statement {
  readonly sid?: string;
  readonly effect: Effect;
  readonly actions: readonly string[];
  readonly resources: readonly string[];
  readonly condition?: PolicyConditionBlock;
}

export interface EvaluationInput {
  readonly principalActive: boolean;
  readonly principalId?: string;
  readonly action: string;
  readonly resource: string;
  readonly statements: readonly Statement[];
  readonly context?: ConditionContext;
}

export type DecisionReason = 'inactive' | 'explicit-deny' | 'allowed' | 'implicit-deny';

export interface Decision {
  readonly effect: Effect;
  readonly reason: DecisionReason;
}

export interface SourcedStatement {
  readonly source: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly statementIndex: number;
  readonly statement: Statement;
}

export type StatementMatchStatus =
  | 'matched'
  | 'condition-failed'
  | 'condition-missing'
  | 'not-applicable';

export interface StatementTraceEntry {
  readonly source: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly statementIndex: number;
  readonly sid?: string;
  readonly effect: Effect;
  readonly match: StatementMatchStatus;
  readonly statement: Statement;
}

export interface DetailedDecision extends Decision {
  readonly decidingStatement?: StatementTraceEntry;
  readonly statements: readonly StatementTraceEntry[];
}

const VARIABLE_TOKEN = '${iam:username}';

/**
 * Match a policy action/resource pattern against a candidate value without regex backtracking.
 * Splits around `${iam:username}` so principal IDs are always matched literally and cannot inject wildcards.
 */
export function matchesPattern(pattern: string, value: string, principalId?: string): boolean {
  if (!pattern.includes(VARIABLE_TOKEN)) {
    return globMatches(pattern, value, false);
  }
  if (!principalId) return false;
  // Build literal/wildcard token stream: '*' only acts as wildcard outside substituted principalId.
  const tokens: (string | null)[] = [];
  const segments = pattern.split(VARIABLE_TOKEN);
  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s] ?? '';
    for (let i = 0; i < seg.length; i++) {
      const ch = seg[i] ?? '';
      tokens.push(ch === '*' ? null : ch);
    }
    if (s < segments.length - 1) {
      for (let i = 0; i < principalId.length; i++) {
        tokens.push(principalId[i] ?? '');
      }
    }
  }
  let p = 0;
  let v = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (v < value.length) {
    if (p < tokens.length && tokens[p] !== null && tokens[p] === value[v]) {
      p++;
      v++;
    } else if (p < tokens.length && tokens[p] === null) {
      starIdx = p;
      matchIdx = v;
      p++;
    } else if (starIdx !== -1) {
      p = starIdx + 1;
      matchIdx++;
      v = matchIdx;
    } else {
      return false;
    }
  }
  while (p < tokens.length && tokens[p] === null) {
    p++;
  }
  return p === tokens.length;
}

function evaluateStatement(
  statement: Statement,
  action: string,
  resource: string,
  principalId: string | undefined,
  context: ConditionContext | undefined,
): StatementMatchStatus {
  const actionMatched = statement.actions.some((pattern) => matchesPattern(pattern, action));
  if (!actionMatched) return 'not-applicable';
  const resourceMatched = statement.resources.some((pattern) =>
    matchesPattern(pattern, resource, principalId),
  );
  if (!resourceMatched) return 'not-applicable';

  const conditionOutcome = evaluateConditionBlock(statement.condition, context);
  if (conditionOutcome === 'matched') return 'matched';
  if (conditionOutcome === 'failed') return 'condition-failed';
  // Fail closed on missing condition context: Allow does not match, Deny DOES match.
  return statement.effect === 'Deny' ? 'matched' : 'condition-missing';
}

/** Evaluate policy statements with Condition support and exact provenance trace. */
export function evaluateSourcedWithTrace(input: {
  readonly principalActive: boolean;
  readonly principalId?: string;
  readonly action: string;
  readonly resource: string;
  readonly statements: readonly SourcedStatement[];
  readonly context?: ConditionContext;
}): DetailedDecision {
  if (!input.principalActive) {
    return { effect: 'Deny', reason: 'inactive', statements: [] };
  }

  const traces: StatementTraceEntry[] = [];
  let decidingDeny: StatementTraceEntry | undefined;
  let decidingAllow: StatementTraceEntry | undefined;

  for (const item of input.statements) {
    const match = evaluateStatement(
      item.statement,
      input.action,
      input.resource,
      input.principalId,
      input.context,
    );
    const entry: StatementTraceEntry = {
      source: item.source,
      policyId: item.policyId,
      policyVersion: item.policyVersion,
      statementIndex: item.statementIndex,
      ...(item.statement.sid === undefined ? {} : { sid: item.statement.sid }),
      effect: item.statement.effect,
      match,
      statement: item.statement,
    };
    traces.push(entry);
    if (match === 'matched') {
      if (item.statement.effect === 'Deny' && decidingDeny === undefined) {
        decidingDeny = entry;
      } else if (item.statement.effect === 'Allow' && decidingAllow === undefined) {
        decidingAllow = entry;
      }
    }
  }

  if (decidingDeny) {
    return {
      effect: 'Deny',
      reason: 'explicit-deny',
      decidingStatement: decidingDeny,
      statements: traces,
    };
  }
  if (decidingAllow) {
    return {
      effect: 'Allow',
      reason: 'allowed',
      decidingStatement: decidingAllow,
      statements: traces,
    };
  }
  return {
    effect: 'Deny',
    reason: 'implicit-deny',
    statements: traces,
  };
}

/** Evaluate standalone statements with trace. */
export function evaluateWithTrace(input: EvaluationInput): DetailedDecision {
  return evaluateSourcedWithTrace({
    principalActive: input.principalActive,
    ...(input.principalId === undefined ? {} : { principalId: input.principalId }),
    action: input.action,
    resource: input.resource,
    ...(input.context === undefined ? {} : { context: input.context }),
    statements: input.statements.map((statement, statementIndex) => ({
      source: 'policy',
      policyId: 'inline',
      policyVersion: 'v1',
      statementIndex,
      statement,
    })),
  });
}

/** Evaluate policy statements. Authentication happens before this call. */
export function evaluate(input: EvaluationInput): Decision {
  const detailed = evaluateWithTrace(input);
  return { effect: detailed.effect, reason: detailed.reason };
}

/**
 * Evaluate multiple alias (action, resource) candidates without bypassing Explicit Deny.
 * Returns Explicit Deny (or Inactive) if ANY candidate hits Explicit Deny, and Allow only
 * when no candidate is explicitly denied and at least one candidate is allowed.
 */
export function evaluateAnyAllowed(input: {
  readonly principalActive: boolean;
  readonly principalId?: string;
  readonly statements: readonly Statement[];
  readonly context?: ConditionContext;
  readonly checks: readonly { readonly action: string; readonly resource: string }[];
}): Decision {
  if (!input.principalActive) {
    return { effect: 'Deny', reason: 'inactive' };
  }
  let allowed = false;
  for (const check of input.checks) {
    const decision = evaluate({
      principalActive: input.principalActive,
      ...(input.principalId === undefined ? {} : { principalId: input.principalId }),
      statements: input.statements,
      ...(input.context === undefined ? {} : { context: input.context }),
      action: check.action,
      resource: check.resource,
    });
    if (decision.reason === 'inactive' || decision.reason === 'explicit-deny') {
      return decision;
    }
    if (decision.effect === 'Allow') {
      allowed = true;
    }
  }
  return allowed
    ? { effect: 'Allow', reason: 'allowed' }
    : { effect: 'Deny', reason: 'implicit-deny' };
}
