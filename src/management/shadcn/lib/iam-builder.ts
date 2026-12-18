import type {
  ConditionOperand,
  ConditionOperator,
  ConditionScalar,
  PolicyConditionBlock,
} from '../../../policy/conditions.ts';
import { IAM_CONDITION_KEYS, IAM_CONDITION_OPERATORS } from '../../../policy/policy-catalog.ts';

export interface MutableConditionRow {
  readonly op: ConditionOperator;
  readonly key: string;
  readonly val: string;
  readonly raw?: ConditionOperand;
  readonly wasArray?: boolean;
  readonly edited?: boolean;
}

export interface ConditionCollision {
  readonly op: ConditionOperator;
  readonly key: string;
}

export type BuildConditionResult =
  | { readonly ok: true; readonly condition: PolicyConditionBlock | undefined }
  | { readonly ok: false; readonly error: string; readonly collision: ConditionCollision };

export interface ShadcnSessionPermissions {
  readonly isAdmin?: boolean;
  readonly iamRead?: boolean;
  readonly routingRead?: boolean;
}

export function canViewShadcnNavItem(id: string, permissions: ShadcnSessionPermissions): boolean {
  if (id === 'iam') return Boolean(permissions.isAdmin || permissions.iamRead);
  if (id === 'routing' || id === 'providers')
    return Boolean(permissions.isAdmin || permissions.routingRead);
  if (id === 'playground') return true;
  return true;
}

export function flattenConditions(cond: PolicyConditionBlock | undefined): MutableConditionRow[] {
  if (!cond) return [];
  const rows: MutableConditionRow[] = [];
  for (const [op, keyMap] of Object.entries(cond)) {
    if (!keyMap) continue;
    for (const [key, value] of Object.entries(keyMap)) {
      const val = Array.isArray(value) ? value.map(String).join(', ') : String(value);
      rows.push({
        op: op as ConditionOperator,
        key,
        val,
        raw: value,
        wasArray: Array.isArray(value),
      });
    }
  }
  return rows;
}

export function findConditionCollision(
  rows: readonly MutableConditionRow[],
): ConditionCollision | undefined {
  const seen = new Set<string>();
  for (const row of rows) {
    const pairKey = `${row.op}\u0000${row.key}`;
    if (seen.has(pairKey)) {
      return { op: row.op, key: row.key };
    }
    seen.add(pairKey);
  }
  return undefined;
}

export function pickUnusedOperatorForKey(
  rows: readonly MutableConditionRow[],
  key: string,
  valueType: 'number' | 'string' | 'boolean' | 'cidr',
  excludeIdx?: number,
): ConditionOperator | undefined {
  const used = new Set<string>();
  rows.forEach((row, idx) => {
    if (idx !== excludeIdx && row.key === key) {
      used.add(row.op);
    }
  });
  const matching = IAM_CONDITION_OPERATORS.filter((o) => o.valueType === valueType);
  return matching.find((o) => !used.has(o.id))?.id;
}

export function pickNextUnusedConditionRow(
  rows: readonly MutableConditionRow[],
): MutableConditionRow | undefined {
  const usedPairs = new Set(rows.map((r) => `${r.op}\u0000${r.key}`));
  const unusedKey = IAM_CONDITION_KEYS.find((k) => !rows.some((r) => r.key === k.id));
  if (unusedKey) {
    const op = IAM_CONDITION_OPERATORS.find((o) => o.valueType === unusedKey.valueType);
    if (op) {
      return {
        op: op.id,
        key: unusedKey.id,
        val: unusedKey.placeholder,
        edited: true,
      };
    }
  }
  for (const keyMeta of IAM_CONDITION_KEYS) {
    const op = IAM_CONDITION_OPERATORS.find(
      (o) => o.valueType === keyMeta.valueType && !usedPairs.has(`${o.id}\u0000${keyMeta.id}`),
    );
    if (op) {
      return {
        op: op.id,
        key: keyMeta.id,
        val: keyMeta.placeholder,
        edited: true,
      };
    }
  }
  return undefined;
}

export function isPartialConditionDraft(
  valueType: 'number' | 'string' | 'boolean' | 'cidr',
  rawText: string,
): boolean {
  const trimmed = rawText.trim();
  if (valueType === 'number') {
    if (trimmed === '' || trimmed === '-' || trimmed === '.' || trimmed === '-.') return true;
    if (trimmed.endsWith('.') || trimmed.endsWith(',')) return true;
  }
  if (valueType === 'cidr') {
    if (trimmed === '' || trimmed.endsWith(',') || trimmed.endsWith('/')) return true;
  }
  return false;
}

export function buildConditionBlockChecked(
  rows: readonly MutableConditionRow[],
): BuildConditionResult {
  if (rows.length === 0) return { ok: true, condition: undefined };
  const collision = findConditionCollision(rows);
  if (collision) {
    return {
      ok: false,
      collision,
      error: `Condition "${collision.op}" for "${collision.key}" already exists on this statement. Edit the existing clause or choose a different operator.`,
    };
  }
  const out: Record<string, Record<string, ConditionOperand>> = {};
  for (const row of rows) {
    let finalVal: ConditionOperand;
    if (!row.edited && row.raw !== undefined) {
      finalVal = row.raw;
    } else {
      const opMeta = IAM_CONDITION_OPERATORS.find((o) => o.id === row.op);
      const vt = opMeta?.valueType ?? 'string';
      const shouldSplit = vt === 'cidr' || vt === 'number' || row.wasArray === true;
      const parts = shouldSplit
        ? row.val
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [row.val];
      const convert = (s: string): ConditionScalar => {
        if (vt === 'boolean') return s === 'true';
        if (vt === 'number') {
          const n = Number(s);
          return s !== '' && Number.isFinite(n) ? n : s;
        }
        return s;
      };
      finalVal = parts.length > 1 ? parts.map(convert) : convert(parts[0] ?? row.val);
    }
    const bucket = out[row.op] ?? {};
    bucket[row.key] = finalVal;
    out[row.op] = bucket;
  }
  return { ok: true, condition: out as PolicyConditionBlock };
}

export function buildConditionBlock(
  rows: readonly MutableConditionRow[],
): PolicyConditionBlock | undefined {
  const result = buildConditionBlockChecked(rows);
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.condition;
}
