export const PROTECTED_IMPORT_017 =
  '157110c0c1a690df68b6dfd43d6cd0fa67b483015e9ee526d47283856861013e';

import { isDeepStrictEqual } from 'node:util';
import type { MigrationTransaction } from './postgres-migrations.ts';

const tables = [
  'protected_import_namespaces',
  'protected_import_snapshots',
  'protected_import_rows',
  'protected_import_audit',
] as const;

type ProtectedImportTable = (typeof tables)[number];
export const protectedImportSchemaChecks = [
  'namespaces',
  'snapshots',
  'rows',
  'audit',
  'snapshots-import-id',
  'audit-id',
] as const;
export type ProtectedImportSchemaCheck = (typeof protectedImportSchemaChecks)[number];

export interface ProtectedImportSchemaValidationOptions {
  /** Optional diagnostic-only progress hook; normal validation has no observer. */
  readonly onCheck?: (check: ProtectedImportSchemaCheck) => void;
}

const tableChecks: Record<ProtectedImportTable, ProtectedImportSchemaCheck> = {
  protected_import_namespaces: 'namespaces',
  protected_import_snapshots: 'snapshots',
  protected_import_rows: 'rows',
  protected_import_audit: 'audit',
};

const sequenceChecks = [
  ['protected_import_snapshots', 'import_id', 'snapshots-import-id'],
  ['protected_import_audit', 'audit_id', 'audit-id'],
] as const satisfies readonly (readonly [
  ProtectedImportTable,
  string,
  ProtectedImportSchemaCheck,
])[];
type ProtectedImportColumn = readonly [
  name: string,
  type: string,
  catalogType: boolean,
  typeModifier: number,
  notNull: boolean,
  identity: string,
  generated: string,
  defaultCollation: boolean,
  defaultExpression: string | null,
];

interface ProtectedImportSchemaDescriptor {
  readonly kind: 'r';
  readonly plain: true;
  readonly columns: readonly ProtectedImportColumn[];
  readonly constraints: readonly string[];
  readonly persistence: 'p';
  readonly public_access: false;
  readonly public_schema_create: false;
  readonly same_namespace: true;
  readonly safe_constraints: true;
}

interface CanonicalProtectedImportSchemaDescriptor
  extends Omit<ProtectedImportSchemaDescriptor, 'constraints'> {
  readonly constraints: readonly string[];
}

/** Catalog descriptors, not constraint names or caller-supplied SQL. Unsupported shapes deny. */
export async function protectedImportSchemaDescriptor(
  tx: MigrationTransaction,
  name: ProtectedImportTable,
): Promise<unknown> {
  if (!tables.includes(name)) throw new Error('Protected inventory schema unavailable');
  // Hold AccessShareLock without retrieving rows or requiring table-wide SELECT.
  await tx.exec(`SELECT FROM ${name} LIMIT 0`);
  const result = await tx.query(
    `SELECT jsonb_build_object(
    'kind',c.relkind,'persistence',c.relpersistence,
    'same_namespace',c.relnamespace=(SELECT relnamespace FROM pg_class WHERE oid='schema_migrations'::regclass),
    'plain',NOT c.relispartition AND c.reloftype=0 AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity
      AND NOT EXISTS(SELECT 1 FROM pg_inherits WHERE inhrelid=c.oid OR inhparent=c.oid)
      AND NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
      AND NOT EXISTS(SELECT 1 FROM pg_rewrite WHERE ev_class=c.oid),
    'public_access',EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee=0)
      OR EXISTS(SELECT 1 FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) acl WHERE a.attrelid=c.oid AND acl.grantee=0),
    'public_schema_create',EXISTS(SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl
      WHERE n.oid=c.relnamespace AND acl.grantee=0 AND acl.privilege_type='CREATE'),
    'columns',(SELECT jsonb_agg(jsonb_build_array(a.attname,t.typname,t.typnamespace='pg_catalog'::regnamespace,
      a.atttypmod,a.attnotnull,a.attidentity,a.attgenerated,a.attcollation=t.typcollation,pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
      FROM pg_attribute a JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
      WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
    'constraints',(SELECT coalesce(jsonb_agg(pg_get_constraintdef(k.oid,false) ORDER BY pg_get_constraintdef(k.oid,false)),'[]'::jsonb)
      FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype<>'n'),
    'safe_constraints',NOT EXISTS(SELECT 1 FROM pg_constraint k LEFT JOIN pg_class r ON r.oid=k.confrelid
      LEFT JOIN pg_index i ON i.indexrelid=k.conindid WHERE k.conrelid=c.oid AND (
        k.contype NOT IN ('p','u','f','c','n') OR NOT k.convalidated OR k.condeferrable OR k.condeferred
        OR (k.contype='f' AND r.relnamespace<>c.relnamespace)
        OR (k.contype IN ('p','u') AND (NOT i.indisvalid OR NOT i.indisready OR NOT i.indisunique OR i.indnullsnotdistinct))
        OR EXISTS(SELECT 1 FROM pg_depend dep LEFT JOIN pg_proc p ON dep.refclassid='pg_proc'::regclass AND p.oid=dep.refobjid
          LEFT JOIN pg_operator o ON dep.refclassid='pg_operator'::regclass AND o.oid=dep.refobjid
          WHERE dep.classid='pg_constraint'::regclass AND dep.objid=k.oid
          AND (p.pronamespace<>'pg_catalog'::regnamespace OR o.oprnamespace<>'pg_catalog'::regnamespace))))) AS descriptor
    FROM pg_class c WHERE c.oid=$1::regclass`,
    [name],
  );
  const row = result.rows[0];
  if (result.rows.length !== 1 || typeof row !== 'object' || row === null || !('descriptor' in row))
    throw new Error('Protected inventory schema unavailable');
  return row.descriptor;
}

// Verified from module-owned017 DDL on PostgreSQL17.12 and embedded18.3.
// PG18 NOT NULL constraints are checked through attnotnull, not expression names.
// Other deparser forms conservatively fail closed; no universal equivalence claim.
const expected: Record<ProtectedImportTable, ProtectedImportSchemaDescriptor> = {
  protected_import_namespaces: {
    kind: 'r',
    plain: true,
    columns: [['namespace', 'text', true, -1, true, '', '', true, null]],
    constraints: ['PRIMARY KEY (namespace)'],
    persistence: 'p',
    public_access: false,
    public_schema_create: false,
    same_namespace: true,
    safe_constraints: true,
  },
  protected_import_snapshots: {
    kind: 'r',
    plain: true,
    columns: [
      ['import_id', 'int8', true, -1, true, 'a', '', true, null],
      ['namespace', 'text', true, -1, true, '', '', true, null],
      ['snapshot_id', 'text', true, -1, true, '', '', true, null],
      ['generation', 'int8', true, -1, true, '', '', true, null],
      ['manifest_digest', 'text', true, -1, true, '', '', true, null],
      ['manifest', 'jsonb', true, -1, true, '', '', true, null],
      ['state', 'text', true, -1, true, '', '', true, null],
    ],
    constraints: [
      "CHECK (((generation > 0) AND (generation <= '9007199254740991'::bigint)))",
      "CHECK (((jsonb_typeof(manifest) = 'object'::text) AND (manifest @> '{\"effectiveEnabled\": false}'::jsonb) AND (manifest ?& ARRAY['snapshotId'::text, 'exportGeneration'::text]) AND ((manifest ->> 'snapshotId'::text) = snapshot_id) AND ((manifest ->> 'exportGeneration'::text) = (generation)::text)))",
      "CHECK ((manifest_digest ~ '^[a-f0-9]{64}$'::text))",
      "CHECK ((state = ANY (ARRAY['applied'::text, 'rolled-back'::text])))",
      'FOREIGN KEY (namespace) REFERENCES protected_import_namespaces(namespace)',
      'PRIMARY KEY (import_id)',
      'UNIQUE (namespace, snapshot_id, generation)',
    ],
    persistence: 'p',
    public_access: false,
    public_schema_create: false,
    same_namespace: true,
    safe_constraints: true,
  },
  protected_import_rows: {
    kind: 'r',
    plain: true,
    columns: [
      ['import_id', 'int8', true, -1, true, '', '', true, null],
      ['source_kind', 'text', true, -1, true, '', '', true, null],
      ['source_id', 'text', true, -1, true, '', '', true, null],
      ['source_row_digest', 'text', true, -1, true, '', '', true, null],
      ['effective_enabled', 'bool', true, -1, true, '', '', true, null],
      ['payload', 'jsonb', true, -1, true, '', '', true, null],
    ],
    constraints: [
      "CHECK (((jsonb_typeof(payload) = 'object'::text) AND (payload @> '{\"effectiveEnabled\": false}'::jsonb) AND (payload ?& ARRAY['sourceKind'::text, 'sourceId'::text, 'sourceRowDigest'::text]) AND ((payload ->> 'sourceKind'::text) = source_kind) AND ((payload ->> 'sourceId'::text) = source_id) AND ((payload ->> 'sourceRowDigest'::text) = source_row_digest)))",
      'CHECK ((NOT effective_enabled))',
      "CHECK ((source_row_digest ~ '^[a-f0-9]{64}$'::text))",
      'FOREIGN KEY (import_id) REFERENCES protected_import_snapshots(import_id)',
      'PRIMARY KEY (import_id, source_kind, source_id)',
    ],
    persistence: 'p',
    public_access: false,
    public_schema_create: false,
    same_namespace: true,
    safe_constraints: true,
  },
  protected_import_audit: {
    kind: 'r',
    plain: true,
    columns: [
      ['audit_id', 'int8', true, -1, true, 'a', '', true, null],
      ['namespace', 'text', true, -1, true, '', '', true, null],
      ['request_id', 'text', true, -1, true, '', '', true, null],
      ['principal_id', 'text', true, -1, false, '', '', true, null],
      ['policy_versions', 'jsonb', true, -1, true, '', '', true, null],
      ['operation', 'text', true, -1, true, '', '', true, null],
      ['outcome', 'text', true, -1, true, '', '', true, null],
      ['manifest_digest', 'text', true, -1, false, '', '', true, null],
      ['row_count', 'int8', true, -1, false, '', '', true, null],
      ['at_ms', 'int8', true, -1, true, '', '', true, null],
    ],
    constraints: [
      "CHECK (((at_ms >= 0) AND (at_ms <= '9007199254740991'::bigint)))",
      'CHECK (((row_count >= 0) AND (row_count <= 65536)))',
      "CHECK ((jsonb_typeof(policy_versions) = 'array'::text))",
      "CHECK ((manifest_digest ~ '^[a-f0-9]{64}$'::text))",
      "CHECK ((operation = ANY (ARRAY['dry-run'::text, 'apply'::text, 'rollback'::text])))",
      "CHECK ((outcome = ANY (ARRAY['denied'::text, 'planned'::text, 'applied'::text, 'existing'::text, 'rolled-back'::text, 'conflict'::text])))",
      'FOREIGN KEY (namespace) REFERENCES protected_import_namespaces(namespace)',
      'PRIMARY KEY (audit_id)',
    ],
    persistence: 'p',
    public_access: false,
    public_schema_create: false,
    same_namespace: true,
    safe_constraints: true,
  },
};

type ConstraintTokenKind = 'word' | 'quoted' | 'symbol';

interface ConstraintToken {
  readonly kind: ConstraintTokenKind;
  readonly value: string;
}

const supportedSymbols = [
  '->>',
  '::',
  '?&',
  '@>',
  '>=',
  '<=',
  '<>',
  '!=',
  '(',
  ')',
  '[',
  ']',
  ',',
  '=',
  '>',
  '<',
  '~',
] as const;

/**
 * Compare only supported PostgreSQL deparser variation: ASCII formatting and
 * redundant CHECK wrappers have no authority, while lexical tokens stay exact.
 */
function canonicalConstraintDefinition(value: string): string | undefined {
  const tokens: ConstraintToken[] = [];
  for (let offset = 0; offset < value.length; ) {
    const character = value[offset];
    if (!character) return undefined;
    if (/[ \t\r\n]/u.test(character)) {
      offset += 1;
      continue;
    }
    if (character === "'") {
      let token = character;
      offset += 1;
      let closed = false;
      while (offset < value.length) {
        const next = value[offset];
        if (!next) return undefined;
        token += next;
        offset += 1;
        if (next !== "'") continue;
        if (value[offset] === "'") {
          token += "'";
          offset += 1;
          continue;
        }
        closed = true;
        break;
      }
      if (!closed) return undefined;
      tokens.push({ kind: 'quoted', value: token });
      continue;
    }
    if (/[A-Za-z_]/u.test(character)) {
      let token = character;
      offset += 1;
      while (offset < value.length && /[A-Za-z0-9_]/u.test(value[offset] ?? '')) {
        token += value[offset];
        offset += 1;
      }
      tokens.push({ kind: 'word', value: token });
      continue;
    }
    if (/[0-9]/u.test(character)) {
      let token = character;
      offset += 1;
      while (offset < value.length && /[0-9]/u.test(value[offset] ?? '')) {
        token += value[offset];
        offset += 1;
      }
      if (/[A-Za-z_]/u.test(value[offset] ?? '')) return undefined;
      tokens.push({ kind: 'word', value: token });
      continue;
    }
    const symbol = supportedSymbols.find((candidate) => value.startsWith(candidate, offset));
    if (!symbol) return undefined;
    tokens.push({ kind: 'symbol', value: symbol });
    offset += symbol.length;
  }
  if (
    tokens[0]?.kind !== 'word' ||
    tokens[0].value !== 'CHECK' ||
    tokens[1]?.value !== '(' ||
    tokens.at(-1)?.value !== ')'
  )
    return constraintTokenKey(tokens);
  let expression = tokens.slice(2, -1);
  while (expression[0]?.value === '(' && expression.at(-1)?.value === ')' && wrapsAll(expression))
    expression = expression.slice(1, -1);
  return constraintTokenKey([
    { kind: 'word', value: 'CHECK' },
    { kind: 'symbol', value: '(' },
    ...expression,
    { kind: 'symbol', value: ')' },
  ]);
}

function constraintTokenKey(tokens: readonly ConstraintToken[]): string {
  return tokens.map((token) => `${token.kind}:${token.value}`).join('\u0000');
}

function wrapsAll(tokens: readonly ConstraintToken[]): boolean {
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.value === '(') depth += 1;
    if (token.value === ')') depth -= 1;
    if (depth === 0 && index !== tokens.length - 1) return false;
    if (depth < 0) return false;
  }
  return depth === 0;
}

function canonicalDescriptor(value: unknown): CanonicalProtectedImportSchemaDescriptor | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const descriptor = value as Record<string, unknown>;
  if (!Array.isArray(descriptor.constraints)) return undefined;
  const constraints: string[] = [];
  for (const constraint of descriptor.constraints) {
    if (typeof constraint !== 'string') return undefined;
    const canonical = canonicalConstraintDefinition(constraint);
    if (canonical === undefined) return undefined;
    constraints.push(canonical);
  }
  // SQL ORDER BY follows the database collation (glibc en_US ignores punctuation), so
  // compare the exact canonical definitions as a code-unit-sorted multiset.
  constraints.sort();
  return { ...descriptor, constraints } as unknown as CanonicalProtectedImportSchemaDescriptor;
}

const canonicalExpected: Record<ProtectedImportTable, CanonicalProtectedImportSchemaDescriptor> =
  Object.fromEntries(
    tables.map((table) => {
      const descriptor = canonicalDescriptor(expected[table]);
      if (!descriptor) throw new Error('Protected inventory schema unavailable');
      return [table, descriptor];
    }),
  ) as Record<ProtectedImportTable, CanonicalProtectedImportSchemaDescriptor>;

export async function validateProtectedImportSchema(
  tx: MigrationTransaction,
  options: ProtectedImportSchemaValidationOptions = {},
): Promise<void> {
  for (const table of tables) {
    options.onCheck?.(tableChecks[table]);
    const actual = await protectedImportSchemaDescriptor(tx, table);
    if (!isDeepStrictEqual(canonicalDescriptor(actual), canonicalExpected[table]))
      throw new Error('Protected inventory schema unavailable');
  }
  for (const [table, column, check] of sequenceChecks) {
    options.onCheck?.(check);
    const result = await tx.query(
      `SELECT c.relkind='S' AND c.relpersistence='p'
      AND c.relnamespace=(SELECT relnamespace FROM pg_class WHERE oid='schema_migrations'::regclass)
      AND NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('S',c.relowner))) a WHERE a.grantee=0) AS safe
      FROM pg_class c WHERE c.oid=pg_get_serial_sequence($1,$2)::regclass`,
      [table, column],
    );
    const row = result.rows[0];
    if (
      result.rows.length !== 1 ||
      typeof row !== 'object' ||
      row === null ||
      !('safe' in row) ||
      row.safe !== true
    )
      throw new Error('Protected inventory schema unavailable');
  }
}
