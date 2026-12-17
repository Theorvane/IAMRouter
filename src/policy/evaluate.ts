import {
  type ConditionContext,
  evaluateConditionBlock,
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

function escapeRegexLiteral(value: string): string {
  return value.replace(/[|\\{}()[\]^$+?.]/g, '\\$&').replace(/\*/g, '\\*');
}

function patternToRegex(pattern: string, principalId?: string): RegExp {
  // Split around ${iam:username} before converting '*' so a principalId can never inject wildcards.
  if (pattern.includes(VARIABLE_TOKEN)) {
    if (!principalId) {
      // Unresolvable variable fails closed: never match.
      return /^$/u;
    }
    const literalPrincipal = escapeRegexLiteral(principalId);
    const segments = pattern
      .split(VARIABLE_TOKEN)
      .map((segment) => segment.replace(/[|\\{}()[\]^$+?.]/g, '\\$&').replace(/\*/g, '.*'));
    return new RegExp(`^${segments.join(literalPrincipal)}$`, 'u');
  }
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'u');
}

export function matchesPattern(pattern: string, value: string, principalId?: string): boolean {
  if (pattern.includes(VARIABLE_TOKEN) && !principalId) return false;
  return patternToRegex(pattern, principalId).test(value);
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
