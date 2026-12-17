import type {
  ConditionOperand,
  ConditionOperator,
  ConditionScalar,
  PolicyConditionBlock,
} from '../../../policy/conditions.ts';
import { IAM_CONDITION_OPERATORS } from '../../../policy/policy-catalog.ts';

export interface MutableConditionRow {
  readonly op: ConditionOperator;
  readonly key: string;
  readonly val: string;
  readonly raw?: ConditionOperand;
  readonly wasArray?: boolean;
  readonly edited?: boolean;
}

export interface ShadcnSessionPermissions {
  readonly isAdmin?: boolean;
  readonly iamRead?: boolean;
  readonly routingRead?: boolean;
}

export function canViewShadcnNavItem(id: string, permissions: ShadcnSessionPermissions): boolean {
  if (id === 'iam') return Boolean(permissions.isAdmin || permissions.iamRead);
  if (id === 'routing') return Boolean(permissions.isAdmin || permissions.routingRead);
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

export function buildConditionBlock(
  rows: readonly MutableConditionRow[],
): PolicyConditionBlock | undefined {
  if (rows.length === 0) return undefined;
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
  return out as PolicyConditionBlock;
}
