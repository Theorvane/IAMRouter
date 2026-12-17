export const NUMERIC_CONDITION_OPERATORS = [
  'NumericEquals',
  'NumericNotEquals',
  'NumericLessThan',
  'NumericLessThanEquals',
  'NumericGreaterThan',
  'NumericGreaterThanEquals',
] as const;

export const STRING_CONDITION_OPERATORS = [
  'StringEquals',
  'StringNotEquals',
  'StringLike',
  'StringNotLike',
] as const;

export const BOOL_CONDITION_OPERATORS = ['Bool'] as const;

export const IP_CONDITION_OPERATORS = ['IpAddress', 'NotIpAddress'] as const;

export const SUPPORTED_CONDITION_OPERATORS = [
  ...NUMERIC_CONDITION_OPERATORS,
  ...STRING_CONDITION_OPERATORS,
  ...BOOL_CONDITION_OPERATORS,
  ...IP_CONDITION_OPERATORS,
] as const;

export type ConditionOperator = (typeof SUPPORTED_CONDITION_OPERATORS)[number];
export type ConditionScalar = string | number | boolean;
export type ConditionOperand = ConditionScalar | readonly ConditionScalar[];
export type PolicyConditionBlock = Readonly<
  Partial<Record<ConditionOperator, Readonly<Record<string, ConditionOperand>>>>
>;

export type ConditionContextValue = string | number | boolean | null | undefined;
export type ConditionContext = Readonly<Record<string, ConditionContextValue>>;

export type ConditionEvaluationOutcome = 'matched' | 'failed' | 'missing';

const numericOps = new Set<string>(NUMERIC_CONDITION_OPERATORS);
const stringOps = new Set<string>(STRING_CONDITION_OPERATORS);
const boolOps = new Set<string>(BOOL_CONDITION_OPERATORS);
const ipOps = new Set<string>(IP_CONDITION_OPERATORS);
const allOps = new Set<string>(SUPPORTED_CONDITION_OPERATORS);

const conditionKeyPattern = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/u;

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim().length > 0 && value.length <= 64) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function parseStrictBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

function parseIpv4ToBigInt(address: string): bigint | undefined {
  if (!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/u.test(address)) return undefined;
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0n;
  for (const part of parts) {
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return undefined;
    value = (value << 8n) | BigInt(octet);
  }
  return value;
}

function parseIpv6ToBigInt(address: string): bigint | undefined {
  if (!address.includes(':') || address.length > 45 || /[^0-9a-fA-F:.]/u.test(address)) {
    return undefined;
  }
  const lower = address.toLowerCase();
  const doubleColon = lower.split('::');
  if (doubleColon.length > 2) return undefined;

  const parseSegment = (segment: string, allowIpv4Tail: boolean): number[] | undefined => {
    if (segment === '') return [];
    const pieces = segment.split(':');
    const out: number[] = [];
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index] ?? '';
      if (piece.includes('.')) {
        if (!allowIpv4Tail || index !== pieces.length - 1) return undefined;
        const v4 = parseIpv4ToBigInt(piece);
        if (v4 === undefined) return undefined;
        out.push(Number((v4 >> 16n) & 0xffffn), Number(v4 & 0xffffn));
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(piece)) return undefined;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };

  const hasDoubleColon = doubleColon.length === 2;
  const left = parseSegment(doubleColon[0] ?? '', !hasDoubleColon);
  const right = hasDoubleColon ? parseSegment(doubleColon[1] ?? '', true) : [];
  if (!left || !right) return undefined;
  const missing = hasDoubleColon ? 8 - (left.length + right.length) : 0;
  // RFC 4291: '::' must compress at least one 16-bit group.
  if (hasDoubleColon ? missing <= 0 : left.length !== 8) return undefined;
  const groups = [...left, ...Array.from({ length: missing }, () => 0), ...right];
  if (groups.length !== 8) return undefined;
  let value = 0n;
  for (const group of groups) {
    value = (value << 16n) | BigInt(group);
  }
  return value;
}

function detectIpFamily(address: string): 0 | 4 | 6 {
  if (parseIpv4ToBigInt(address) !== undefined) return 4;
  if (parseIpv6ToBigInt(address) !== undefined) return 6;
  return 0;
}

interface ParsedCidr {
  readonly family: 4 | 6;
  readonly bits: 32 | 128;
  readonly network: bigint;
  readonly prefix: number;
}

export function parseCidr(raw: string): ParsedCidr | undefined {
  if (raw.length === 0 || raw.length > 64 || hasControlChars(raw)) return undefined;
  const slash = raw.indexOf('/');
  const ipPart = slash < 0 ? raw : raw.slice(0, slash);
  const prefixPart = slash < 0 ? undefined : raw.slice(slash + 1);
  const family = detectIpFamily(ipPart);
  if (family !== 4 && family !== 6) return undefined;
  const bits = family === 4 ? 32 : 128;
  let prefix = bits;
  if (prefixPart !== undefined) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(prefixPart)) return undefined;
    prefix = Number(prefixPart);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) return undefined;
  }
  const value = family === 4 ? parseIpv4ToBigInt(ipPart) : parseIpv6ToBigInt(ipPart);
  if (value === undefined) return undefined;
  return { family, bits, network: value, prefix };
}

function ipMatchesCidr(candidateIp: string, cidrRaw: string): boolean {
  const cidr = parseCidr(cidrRaw);
  if (!cidr) return false;
  const family = detectIpFamily(candidateIp);
  if (family !== cidr.family) return false;
  const value = family === 4 ? parseIpv4ToBigInt(candidateIp) : parseIpv6ToBigInt(candidateIp);
  if (value === undefined) return false;
  if (cidr.prefix === 0) return true;
  const shift = BigInt(cidr.bits - cidr.prefix);
  return value >> shift === cidr.network >> shift;
}

/** Linear-time iterative glob matcher with no regex backtracking (ReDoS-safe). */
export function globMatches(pattern: string, value: string, allowQuestionMark = false): boolean {
  let p = 0;
  let v = 0;
  let starIdx = -1;
  let matchIdx = 0;
  while (v < value.length) {
    if (
      p < pattern.length &&
      (pattern[p] === value[v] || (allowQuestionMark && pattern[p] === '?'))
    ) {
      p++;
      v++;
    } else if (p < pattern.length && pattern[p] === '*') {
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
  while (p < pattern.length && pattern[p] === '*') {
    p++;
  }
  return p === pattern.length;
}

function wildcardMatches(pattern: string, value: string): boolean {
  return globMatches(pattern, value, true);
}

/** Strictly validate and normalize a Condition block; returns error messages on any unknown operator or bad type. */
export function validateConditionBlock(
  raw: unknown,
  prefix = 'Condition',
): { readonly block?: PolicyConditionBlock; readonly errors: readonly string[] } {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { errors: [`${prefix} must be a JSON object`] };
  }
  const entries = Object.entries(raw);
  if (entries.length === 0) {
    return { errors: [`${prefix} must contain at least one condition operator`] };
  }
  if (entries.length > 32) {
    return { errors: [`${prefix} exceeds maximum of 32 operators`] };
  }

  const normalized: Record<string, Record<string, ConditionOperand>> = {};
  for (const [operator, rawKeyMap] of entries) {
    if (!allOps.has(operator)) {
      errors.push(`${prefix}: unknown condition operator "${operator}"`);
      continue;
    }
    if (!isPlainObject(rawKeyMap)) {
      errors.push(`${prefix}.${operator}: expected an object mapping condition keys to values`);
      continue;
    }
    const keyEntries = Object.entries(rawKeyMap);
    if (keyEntries.length === 0) {
      errors.push(`${prefix}.${operator}: must contain at least one condition key`);
      continue;
    }
    if (keyEntries.length > 64) {
      errors.push(`${prefix}.${operator}: exceeds maximum of 64 keys`);
      continue;
    }

    const normalizedMap: Record<string, ConditionOperand> = {};
    for (const [key, rawOperand] of keyEntries) {
      if (!conditionKeyPattern.test(key)) {
        errors.push(`${prefix}.${operator}: invalid condition key "${key}"`);
        continue;
      }
      const isArray = Array.isArray(rawOperand);
      const list = isArray ? rawOperand : [rawOperand];
      if (list.length === 0 || list.length > 64) {
        errors.push(`${prefix}.${operator}.${key}: operand must be non-empty (max 64 values)`);
        continue;
      }

      const validatedValues: ConditionScalar[] = [];
      let validOperand = true;
      for (const item of list) {
        if (numericOps.has(operator)) {
          const parsed = parseFiniteNumber(item);
          if (parsed === undefined) {
            errors.push(`${prefix}.${operator}.${key}: value must be a finite number`);
            validOperand = false;
            break;
          }
          validatedValues.push(parsed);
        } else if (boolOps.has(operator)) {
          const parsed = parseStrictBoolean(item);
          if (parsed === undefined) {
            errors.push(`${prefix}.${operator}.${key}: value must be a boolean`);
            validOperand = false;
            break;
          }
          validatedValues.push(parsed);
        } else if (ipOps.has(operator)) {
          if (typeof item !== 'string' || !parseCidr(item)) {
            errors.push(`${prefix}.${operator}.${key}: value must be a valid IPv4/IPv6 or CIDR`);
            validOperand = false;
            break;
          }
          validatedValues.push(item);
        } else if (stringOps.has(operator)) {
          if (typeof item !== 'string' || item.length > 512 || hasControlChars(item)) {
            errors.push(`${prefix}.${operator}.${key}: value must be a valid string`);
            validOperand = false;
            break;
          }
          validatedValues.push(item);
        }
      }
      if (validOperand) {
        normalizedMap[key] = isArray
          ? Object.freeze(validatedValues)
          : (validatedValues[0] as ConditionScalar);
      }
    }
    normalized[operator] = Object.freeze(normalizedMap);
  }

  if (errors.length > 0) {
    return { errors };
  }
  return { block: Object.freeze(normalized) as PolicyConditionBlock, errors: [] };
}

type ScalarComparison = 'match' | 'no-match' | 'type-mismatch';

function compareScalar(
  operator: ConditionOperator,
  actual: ConditionContextValue,
  expected: ConditionScalar,
): ScalarComparison {
  if (numericOps.has(operator)) {
    const left = parseFiniteNumber(actual);
    const right = parseFiniteNumber(expected);
    if (left === undefined || right === undefined) return 'type-mismatch';
    switch (operator) {
      case 'NumericEquals':
      case 'NumericNotEquals':
        return left === right ? 'match' : 'no-match';
      case 'NumericLessThan':
        return left < right ? 'match' : 'no-match';
      case 'NumericLessThanEquals':
        return left <= right ? 'match' : 'no-match';
      case 'NumericGreaterThan':
        return left > right ? 'match' : 'no-match';
      case 'NumericGreaterThanEquals':
        return left >= right ? 'match' : 'no-match';
      default:
        return 'type-mismatch';
    }
  }
  if (boolOps.has(operator)) {
    const left = parseStrictBoolean(actual);
    const right = parseStrictBoolean(expected);
    if (left === undefined || right === undefined) return 'type-mismatch';
    return left === right ? 'match' : 'no-match';
  }
  if (ipOps.has(operator)) {
    if (typeof actual !== 'string' || typeof expected !== 'string') return 'type-mismatch';
    if (detectIpFamily(actual) === 0 || !parseCidr(expected)) return 'type-mismatch';
    return ipMatchesCidr(actual, expected) ? 'match' : 'no-match';
  }
  if (typeof actual !== 'string' && typeof actual !== 'number' && typeof actual !== 'boolean') {
    return 'type-mismatch';
  }
  const actualStr = String(actual);
  const expectedStr = String(expected);
  if (operator === 'StringLike' || operator === 'StringNotLike') {
    return wildcardMatches(expectedStr, actualStr) ? 'match' : 'no-match';
  }
  return actualStr === expectedStr ? 'match' : 'no-match';
}

const negatedOps = new Set<ConditionOperator>([
  'NumericNotEquals',
  'StringNotEquals',
  'StringNotLike',
  'NotIpAddress',
]);

/**
 * Evaluate a validated Condition block against request context.
 * Returns 'matched' when all clauses pass, 'failed' when any present clause fails,
 * or 'missing' when no clause explicitly failed but at least one required key is absent.
 */
export function evaluateConditionBlock(
  block: PolicyConditionBlock | undefined,
  context: ConditionContext | undefined,
): ConditionEvaluationOutcome {
  if (!block) return 'matched';
  let sawMissing = false;
  for (const [rawOp, keyMap] of Object.entries(block)) {
    if (!keyMap || !allOps.has(rawOp)) return 'failed';
    const operator = rawOp as ConditionOperator;
    for (const [key, operand] of Object.entries(keyMap)) {
      const hasOwn = context !== undefined && context !== null && Object.hasOwn(context, key);
      const actual = hasOwn ? context[key] : undefined;
      if (actual === undefined || actual === null || actual === '') {
        sawMissing = true;
        continue;
      }
      const candidates = Array.isArray(operand) ? operand : [operand];
      let anyMatched = false;
      for (const expected of candidates) {
        const cmp = compareScalar(operator, actual, expected);
        // Fail closed on type/format mismatch even for negated operators.
        if (cmp === 'type-mismatch') return 'failed';
        if (cmp === 'match') anyMatched = true;
      }
      const clausePassed = negatedOps.has(operator) ? !anyMatched : anyMatched;
      if (!clausePassed) return 'failed';
    }
  }
  return sawMissing ? 'missing' : 'matched';
}
