import {
  type ConditionContext,
  evaluateConditionBlock,
  type PolicyConditionBlock,
  validateConditionBlock,
} from './conditions.ts';
import type { Effect, Statement } from './evaluate.ts';

export const POLICY_DOCUMENT_VERSION = '2026-12-17';
export const SUPPORTED_POLICY_VERSIONS = new Set<string>(['2026-12-17', '2012-10-17']);

export interface PolicyStatementDocument {
  readonly Sid?: string;
  readonly Effect: Effect;
  readonly Action: string | readonly string[];
  readonly Resource: string | readonly string[];
  readonly Condition?: PolicyConditionBlock;
}

export interface PolicyDocument {
  readonly Version: string;
  readonly Id?: string;
  readonly Statement: readonly PolicyStatementDocument[];
}

export interface TrustPolicyPrincipal {
  readonly IAM?: string | readonly string[];
  readonly Federated?: string | readonly string[];
}

export interface TrustPolicyStatement {
  readonly Sid?: string;
  readonly Effect: 'Allow' | 'Deny';
  readonly Principal: TrustPolicyPrincipal;
  readonly Action: string | readonly string[];
  readonly Condition?: PolicyConditionBlock;
}

export interface TrustPolicyDocument {
  readonly Version: string;
  readonly Id?: string;
  readonly Statement: readonly TrustPolicyStatement[];
}

export class InvalidPolicyDocumentError extends Error {
  readonly errors: readonly string[];
  constructor(errors: readonly string[]) {
    super(errors[0] ?? 'Invalid policy document');
    this.name = 'InvalidPolicyDocumentError';
    this.errors = Object.freeze([...errors]);
  }
}

const allowedDocumentKeys = new Set(['Version', 'Id', 'Statement']);
const allowedAwsStatementKeys = new Set(['Sid', 'Effect', 'Action', 'Resource', 'Condition']);
const allowedLegacyStatementKeys = new Set(['sid', 'effect', 'actions', 'resources', 'condition']);
const allowedTrustStatementKeys = new Set(['Sid', 'Effect', 'Principal', 'Action', 'Condition']);
const allowedTrustPrincipalKeys = new Set(['IAM', 'Federated']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validPattern(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasControlChars(value)
  );
}

function validSid(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 128 && !hasControlChars(value)
  );
}

function parsePatternList(raw: unknown, field: string, errors: string[]): string[] {
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0 || list.length > 1024) {
    errors.push(`${field}: must be a non-empty string or array of up to 1024 strings`);
    return [];
  }
  const out: string[] = [];
  for (const item of list) {
    if (!validPattern(item)) {
      errors.push(`${field}: every entry must be a non-empty string (max 512 chars)`);
      return [];
    }
    out.push(item);
  }
  return out;
}

function parseAwsStatement(
  raw: unknown,
  index: number,
  errors: string[],
): { readonly docStatement: PolicyStatementDocument; readonly statement: Statement } | undefined {
  const label = `Statement[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${label}: must be a JSON object`);
    return undefined;
  }
  for (const key of Object.keys(raw)) {
    if (!allowedAwsStatementKeys.has(key)) {
      errors.push(`${label}: unknown field "${key}"`);
    }
  }
  if (raw.Sid !== undefined && !validSid(raw.Sid)) {
    errors.push(`${label}.Sid: must be a non-empty string (max 128 chars)`);
  }
  if (raw.Effect !== 'Allow' && raw.Effect !== 'Deny') {
    errors.push(`${label}.Effect: must be "Allow" or "Deny"`);
  }
  const actions = parsePatternList(raw.Action, `${label}.Action`, errors);
  const resources = parsePatternList(raw.Resource, `${label}.Resource`, errors);
  let condition: PolicyConditionBlock | undefined;
  if (raw.Condition !== undefined) {
    const validated = validateConditionBlock(raw.Condition, `${label}.Condition`);
    if (validated.errors.length > 0) {
      errors.push(...validated.errors);
    } else {
      condition = validated.block;
    }
  }
  if (errors.length > 0) return undefined;

  const effect = raw.Effect as Effect;
  const sid = raw.Sid as string | undefined;
  const docStatement: PolicyStatementDocument = Object.freeze({
    ...(sid === undefined ? {} : { Sid: sid }),
    Effect: effect,
    Action: Array.isArray(raw.Action) ? Object.freeze([...actions]) : (actions[0] as string),
    Resource: Array.isArray(raw.Resource)
      ? Object.freeze([...resources])
      : (resources[0] as string),
    ...(condition === undefined ? {} : { Condition: condition }),
  });
  const statement: Statement = Object.freeze({
    ...(sid === undefined ? {} : { sid }),
    effect,
    actions: Object.freeze(actions),
    resources: Object.freeze(resources),
    ...(condition === undefined ? {} : { condition }),
  });
  return { docStatement, statement };
}

function parseLegacyStatement(
  raw: unknown,
  index: number,
  errors: string[],
): Statement | undefined {
  const label = `statements[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${label}: must be a JSON object`);
    return undefined;
  }
  for (const key of Object.keys(raw)) {
    if (!allowedLegacyStatementKeys.has(key)) {
      errors.push(`${label}: unknown field "${key}"`);
    }
  }
  if (raw.sid !== undefined && !validSid(raw.sid)) {
    errors.push(`${label}.sid: must be a non-empty string (max 128 chars)`);
  }
  if (raw.effect !== 'Allow' && raw.effect !== 'Deny') {
    errors.push(`${label}.effect: must be "Allow" or "Deny"`);
  }
  if (!Array.isArray(raw.actions)) {
    errors.push(`${label}.actions: must be an array of strings`);
  }
  if (!Array.isArray(raw.resources)) {
    errors.push(`${label}.resources: must be an array of strings`);
  }
  const actions = Array.isArray(raw.actions)
    ? parsePatternList(raw.actions, `${label}.actions`, errors)
    : [];
  const resources = Array.isArray(raw.resources)
    ? parsePatternList(raw.resources, `${label}.resources`, errors)
    : [];
  let condition: PolicyConditionBlock | undefined;
  if (raw.condition !== undefined) {
    const validated = validateConditionBlock(raw.condition, `${label}.condition`);
    if (validated.errors.length > 0) {
      errors.push(...validated.errors);
    } else {
      condition = validated.block;
    }
  }
  if (errors.length > 0) return undefined;

  return Object.freeze({
    ...(raw.sid === undefined ? {} : { sid: raw.sid as string }),
    effect: raw.effect as Effect,
    actions: Object.freeze(actions),
    resources: Object.freeze(resources),
    ...(condition === undefined ? {} : { condition }),
  });
}

export type PolicyDocumentValidationResult =
  | {
      readonly valid: true;
      readonly document: PolicyDocument;
      readonly statements: readonly Statement[];
    }
  | {
      readonly valid: false;
      readonly errors: readonly string[];
    };

/** Validate an AWS-style composable JSON policy document fail-closed. */
export function validatePolicyDocument(raw: unknown): PolicyDocumentValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { valid: false, errors: ['Policy document must be a JSON object'] };
  }
  for (const key of Object.keys(raw)) {
    if (!allowedDocumentKeys.has(key)) {
      errors.push(`Unknown policy field "${key}"`);
    }
  }
  if (typeof raw.Version !== 'string' || !SUPPORTED_POLICY_VERSIONS.has(raw.Version)) {
    errors.push(`Version must be "${POLICY_DOCUMENT_VERSION}" or "2012-10-17"`);
  }
  if (raw.Id !== undefined && !validSid(raw.Id)) {
    errors.push('Id must be a non-empty string (max 128 chars)');
  }
  if (!Array.isArray(raw.Statement) || raw.Statement.length === 0 || raw.Statement.length > 256) {
    errors.push('Statement must be a non-empty array of up to 256 statements');
    return { valid: false, errors };
  }

  const docStatements: PolicyStatementDocument[] = [];
  const statements: Statement[] = [];
  for (let index = 0; index < raw.Statement.length; index++) {
    const stmtErrors: string[] = [];
    const parsed = parseAwsStatement(raw.Statement[index], index, stmtErrors);
    if (stmtErrors.length > 0 || !parsed) {
      errors.push(...stmtErrors);
    } else {
      docStatements.push(parsed.docStatement);
      statements.push(parsed.statement);
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const document: PolicyDocument = Object.freeze({
    Version: raw.Version as string,
    ...(raw.Id === undefined ? {} : { Id: raw.Id as string }),
    Statement: Object.freeze(docStatements),
  });
  return { valid: true, document, statements: Object.freeze(statements) };
}

/** Parse an AWS-style JSON policy document or throw InvalidPolicyDocumentError. */
export function parsePolicyDocument(raw: unknown): {
  readonly document: PolicyDocument;
  readonly statements: readonly Statement[];
} {
  const result = validatePolicyDocument(raw);
  if (!result.valid) {
    throw new InvalidPolicyDocumentError(result.errors);
  }
  return { document: result.document, statements: result.statements };
}

/** Convert canonical statements into an AWS-style JSON policy document. */
export function statementsToPolicyDocument(statements: readonly Statement[]): PolicyDocument {
  return Object.freeze({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: Object.freeze(
      statements.map((statement) =>
        Object.freeze({
          ...(statement.sid === undefined ? {} : { Sid: statement.sid }),
          Effect: statement.effect,
          Action:
            statement.actions.length === 1
              ? (statement.actions[0] as string)
              : Object.freeze([...statement.actions]),
          Resource:
            statement.resources.length === 1
              ? (statement.resources[0] as string)
              : Object.freeze([...statement.resources]),
          ...(statement.condition === undefined ? {} : { Condition: statement.condition }),
        }),
      ),
    ),
  });
}

/**
 * Parse stored policy JSON (either an AWS-style PolicyDocument, an AWS statement array,
 * or a legacy statement array). Strictly rejects unknown fields on every format.
 */
export function parseStoredStatements(raw: unknown): readonly Statement[] {
  if (isPlainObject(raw)) {
    return parsePolicyDocument(raw).statements;
  }
  if (!Array.isArray(raw) || raw.length > 1024) {
    throw new InvalidPolicyDocumentError(['Stored policy statements must be an array or document']);
  }
  const statements: Statement[] = [];
  for (let index = 0; index < raw.length; index++) {
    const entry = raw[index];
    const errors: string[] = [];
    if (!isPlainObject(entry)) {
      throw new InvalidPolicyDocumentError([`statements[${index}]: must be an object`]);
    }
    const looksAws =
      'Effect' in entry ||
      'Action' in entry ||
      'Resource' in entry ||
      'Sid' in entry ||
      'Condition' in entry;
    if (looksAws) {
      const parsed = parseAwsStatement(entry, index, errors);
      if (errors.length > 0 || !parsed) throw new InvalidPolicyDocumentError(errors);
      statements.push(parsed.statement);
    } else {
      const parsed = parseLegacyStatement(entry, index, errors);
      if (errors.length > 0 || !parsed) throw new InvalidPolicyDocumentError(errors);
      statements.push(parsed);
    }
  }
  return Object.freeze(statements);
}

/** Strictly parse and validate a Role trust policy document fail-closed. */
export function parseTrustPolicyDocument(raw: unknown): TrustPolicyDocument {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    throw new InvalidPolicyDocumentError(['Trust policy must be a JSON object']);
  }
  for (const key of Object.keys(raw)) {
    if (!allowedDocumentKeys.has(key)) {
      errors.push(`Trust policy: unknown field "${key}"`);
    }
  }
  if (typeof raw.Version !== 'string' || !SUPPORTED_POLICY_VERSIONS.has(raw.Version)) {
    errors.push(`Trust policy: Version must be "${POLICY_DOCUMENT_VERSION}" or "2012-10-17"`);
  }
  if (raw.Id !== undefined && !validSid(raw.Id)) {
    errors.push('Trust policy: Id must be a non-empty string (max 128 chars)');
  }
  if (!Array.isArray(raw.Statement) || raw.Statement.length === 0 || raw.Statement.length > 64) {
    throw new InvalidPolicyDocumentError([
      ...errors,
      'Trust policy: Statement must be a non-empty array',
    ]);
  }

  const parsedStatements: TrustPolicyStatement[] = [];
  for (let index = 0; index < raw.Statement.length; index++) {
    const entry = raw.Statement[index];
    const label = `TrustPolicy.Statement[${index}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${label}: must be an object`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!allowedTrustStatementKeys.has(key)) {
        errors.push(`${label}: unknown field "${key}"`);
      }
    }
    if (entry.Sid !== undefined && !validSid(entry.Sid)) {
      errors.push(`${label}.Sid: invalid`);
    }
    if (entry.Effect !== 'Allow' && entry.Effect !== 'Deny') {
      errors.push(`${label}.Effect: must be Allow or Deny`);
    }
    if (!isPlainObject(entry.Principal)) {
      errors.push(`${label}.Principal: must be an object`);
    } else {
      const principalKeys = Object.keys(entry.Principal);
      if (principalKeys.length === 0) {
        errors.push(`${label}.Principal: must specify IAM or Federated`);
      }
      for (const key of principalKeys) {
        if (!allowedTrustPrincipalKeys.has(key)) {
          errors.push(`${label}.Principal: unknown key "${key}"`);
        }
      }
    }
    const iamPrincipals =
      isPlainObject(entry.Principal) && entry.Principal.IAM !== undefined
        ? parsePatternList(entry.Principal.IAM, `${label}.Principal.IAM`, errors)
        : undefined;
    const federatedPrincipals =
      isPlainObject(entry.Principal) && entry.Principal.Federated !== undefined
        ? parsePatternList(entry.Principal.Federated, `${label}.Principal.Federated`, errors)
        : undefined;
    const actions = parsePatternList(entry.Action, `${label}.Action`, errors);
    if (actions.some((action) => action !== 'iam:AssumeRole')) {
      errors.push(`${label}.Action: trust policy only supports "iam:AssumeRole"`);
    }
    let condition: PolicyConditionBlock | undefined;
    if (entry.Condition !== undefined) {
      const validated = validateConditionBlock(entry.Condition, `${label}.Condition`);
      if (validated.errors.length > 0) errors.push(...validated.errors);
      else condition = validated.block;
    }
    if (errors.length === 0) {
      const principal: TrustPolicyPrincipal = Object.freeze({
        ...(iamPrincipals === undefined
          ? {}
          : {
              IAM: Array.isArray((entry.Principal as Record<string, unknown>).IAM)
                ? Object.freeze(iamPrincipals)
                : (iamPrincipals[0] as string),
            }),
        ...(federatedPrincipals === undefined
          ? {}
          : {
              Federated: Array.isArray((entry.Principal as Record<string, unknown>).Federated)
                ? Object.freeze(federatedPrincipals)
                : (federatedPrincipals[0] as string),
            }),
      });
      parsedStatements.push(
        Object.freeze({
          ...(entry.Sid === undefined ? {} : { Sid: entry.Sid as string }),
          Effect: entry.Effect as 'Allow' | 'Deny',
          Principal: principal,
          Action: Array.isArray(entry.Action) ? Object.freeze(actions) : (actions[0] as string),
          ...(condition === undefined ? {} : { Condition: condition }),
        }),
      );
    }
  }
  if (errors.length > 0) {
    throw new InvalidPolicyDocumentError(errors);
  }
  return Object.freeze({
    Version: raw.Version as string,
    ...(raw.Id === undefined ? {} : { Id: raw.Id as string }),
    Statement: Object.freeze(parsedStatements),
  });
}

function asArray<T>(value: T | readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value as T];
}

function principalMatchesTrust(
  principal: TrustPolicyPrincipal,
  caller: { readonly principalId: string; readonly authMethod?: 'standard' | 'sso' | 'service' },
): boolean {
  const iamEntries = asArray(principal.IAM);
  if (
    iamEntries.some(
      (entry) =>
        entry === caller.principalId || entry === `arn:iamrouter::user/${caller.principalId}`,
    )
  ) {
    return true;
  }
  const fedEntries = asArray(principal.Federated);
  if (caller.authMethod === 'sso' && fedEntries.includes('sso')) {
    return true;
  }
  return false;
}

/** Evaluate whether a principal is trusted by a role's trust policy (Explicit Deny > Allow > Implicit Deny). */
export function evaluateTrustPolicy(
  trustPolicy: TrustPolicyDocument | null | undefined,
  caller: {
    readonly principalId: string;
    readonly authMethod?: 'standard' | 'sso' | 'service';
    readonly context?: ConditionContext;
  },
): {
  readonly allowed: boolean;
  readonly reason: 'allowed' | 'explicit-deny' | 'implicit-deny';
  readonly matchedStatement?: TrustPolicyStatement;
} {
  if (!trustPolicy) {
    return { allowed: false, reason: 'implicit-deny' };
  }
  let matchedAllow: TrustPolicyStatement | undefined;
  for (const statement of trustPolicy.Statement) {
    if (!principalMatchesTrust(statement.Principal, caller)) continue;
    const cond = evaluateConditionBlock(statement.Condition, caller.context);
    const hit = cond === 'matched' || (cond === 'missing' && statement.Effect === 'Deny');
    if (!hit) continue;
    if (statement.Effect === 'Deny') {
      return { allowed: false, reason: 'explicit-deny', matchedStatement: statement };
    }
    if (!matchedAllow) matchedAllow = statement;
  }
  if (matchedAllow) {
    return { allowed: true, reason: 'allowed', matchedStatement: matchedAllow };
  }
  return { allowed: false, reason: 'implicit-deny' };
}
