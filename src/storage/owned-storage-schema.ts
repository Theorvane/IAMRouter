import { migrationExpression } from './migration-expression.ts';
import type { MigrationTransaction } from './postgres-migrations.ts';

export const CONFIGURATION_015 = '0fc59dcc29ef42edfdb8965931c881084f32e4ac26a703d8545015d84c1eabed';
export const RESERVATIONS_015 = '7426bc4403dde6b164e0adde7611ac1982b05aac509e07d2c431e9d59670531c';
export const OWNED_BRIDGE_016 = 'f522ac1bff262463475b7ff4a8b1163e7b0358806d4c57da2983db21f95bb118';

type Column = readonly [
  name: string,
  type: string,
  required: boolean,
  identity: string,
  defaultSql: string | undefined,
];
interface Table {
  readonly name: string;
  readonly columns: readonly Column[];
  readonly primary: readonly string[];
  readonly unique?: readonly (readonly string[])[];
  readonly foreign?: readonly (readonly [column: string, table: string, target: string])[];
  readonly checks: readonly string[];
}
const column = (
  name: string,
  type: string,
  required = true,
  identity = '',
  defaultSql?: string,
): Column => [name, type, required, identity, defaultSql];
const range = (name: string, lower = 0, upper = '9007199254740991') =>
  `${name} >= ${lower} AND ${name} <= ${upper}`;
const configuration: readonly Table[] = [
  {
    name: 'owned_configuration_revisions',
    columns: [
      column('revision_id', 'int8', true, 'a'),
      column('schema_version', 'int4'),
      column('configuration', 'jsonb'),
      column('provenance', 'jsonb', false),
      column('registry_version', 'text'),
      column('created_at_ms', 'int8'),
      column('principal_id', 'text'),
      column('policy_versions', 'jsonb'),
    ],
    primary: ['revision_id'],
    checks: [
      range('revision_id', 1),
      'schema_version = 1',
      "jsonb_typeof(configuration) = 'object'",
      "jsonb_typeof(provenance) = 'object'",
      range('created_at_ms'),
      "jsonb_typeof(policy_versions) = 'array'",
    ],
  },
  {
    name: 'owned_configuration_publication',
    columns: [
      column('singleton', 'bool', true, '', 'true'),
      column('revision_id', 'int8', false),
      column('generation', 'int8'),
    ],
    primary: ['singleton'],
    foreign: [['revision_id', 'owned_configuration_revisions', 'revision_id']],
    checks: ['singleton', range('generation', 0, '9007199254740990')],
  },
  {
    name: 'owned_configuration_audit',
    columns: [
      column('event_id', 'int8', true, 'a'),
      column('occurred_at_ms', 'int8'),
      column('request_id', 'text'),
      column('operation', 'text'),
      column('outcome', 'text'),
      column('principal_id', 'text', false),
      column('policy_versions', 'jsonb'),
      column('revision_id', 'int8', false),
      column('generation', 'int8', false),
      column('registry_version', 'text', false),
    ],
    primary: ['event_id'],
    checks: [
      range('occurred_at_ms'),
      'length(request_id) >= 1 AND length(request_id) <= 256',
      "operation IN ('create','read','publish','import')",
      "outcome IN ('allowed','denied','unauthenticated','unavailable','invalid','conflict','missing')",
      "jsonb_typeof(policy_versions) = 'array'",
      "principal_id IS NOT NULL OR outcome IN ('unauthenticated','unavailable')",
    ],
  },
];
const reservations: readonly Table[] = [
  {
    name: 'reservation_principals',
    columns: [
      column('principal_id', 'text'),
      column('version', 'text'),
      column('currency', 'text'),
      column('window_ms', 'int8'),
      column('request_limit', 'int8'),
      column('budget', 'numeric'),
      column('valid_until_ms', 'int8'),
      column('blocked', 'bool', true, '', 'false'),
    ],
    primary: ['principal_id'],
    checks: [
      "currency ~ '^[A-Z]{3}$'",
      'window_ms > 0',
      'request_limit >= 0',
      'budget >= 0',
      'valid_until_ms >= 0',
    ],
  },
  {
    name: 'routing_reservations',
    columns: [
      column('request_id', 'text'),
      column('principal_id', 'text'),
      column('window_start_ms', 'int8'),
      column('currency', 'text'),
      column('window_ms', 'int8'),
      column('expires_at_ms', 'int8'),
      column('owner_token', 'text', false),
      column('binding', 'jsonb'),
      column('policy_version', 'text'),
      column('policy_snapshot', 'jsonb'),
    ],
    primary: ['request_id'],
    foreign: [['principal_id', 'reservation_principals', 'principal_id']],
    checks: [],
  },
  {
    name: 'routing_reservation_attempts',
    columns: [
      column('request_id', 'text'),
      column('candidate_id', 'text'),
      column('liability', 'numeric'),
      column('attempt_id', 'text', false),
      column('started_at_ms', 'int8', false),
      column('handed_off', 'bool', true, '', 'false'),
      column('allow_fallback', 'bool', true, '', 'false'),
      column('debit', 'numeric', false),
      column('evidence', 'jsonb', false),
    ],
    primary: ['request_id', 'candidate_id'],
    unique: [['attempt_id']],
    foreign: [['request_id', 'routing_reservations', 'request_id']],
    checks: [
      'liability >= 0',
      'started_at_ms >= 0',
      'debit >= 0',
      'NOT handed_off OR attempt_id IS NOT NULL',
      '(attempt_id IS NULL) = (started_at_ms IS NULL)',
    ],
  },
];

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Incompatible owned schema');
  return value as Record<string, unknown>;
}
const sorted = (values: readonly unknown[]) => values.map((value) => JSON.stringify(value)).sort();

/** Validate in the same transaction as the bridge/history insertion, or on reopen.
 * Names/OIDs/deparser spelling are not schema authority. Catalog structure and a
 * bounded semantic form of the required expressions establish compatibility.
 */
export async function validateOwnedStorageSchema(
  tx: MigrationTransaction,
  lineage: 'configuration' | 'reservations' | 'both',
): Promise<void> {
  const tables =
    lineage === 'configuration'
      ? configuration
      : lineage === 'reservations'
        ? reservations
        : [...configuration, ...reservations];
  for (const table of tables) {
    // Fixed names only. A zero-row SELECT holds AccessShareLock until transaction end,
    // like LOCK TABLE ACCESS SHARE, but accepts SELECT on any one user column.
    await tx.exec(`SELECT FROM ${table.name} LIMIT 0`);
    const result = await tx.query(
      `SELECT c.relkind, c.relpersistence,
      c.relnamespace = (SELECT relnamespace FROM pg_catalog.pg_class WHERE oid = 'schema_migrations'::regclass) AS same_namespace,
      (SELECT jsonb_agg(jsonb_build_object('name', a.attname, 'type', t.typname,
        'builtin', t.typnamespace = 'pg_catalog'::regnamespace, 'typmod', a.atttypmod,
        'required', a.attnotnull, 'identity', a.attidentity, 'generated', a.attgenerated,
        'collation', a.attcollation = t.typcollation,
        'default', pg_catalog.pg_get_expr(d.adbin, d.adrelid)) ORDER BY a.attnum)
       FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
       LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped) AS columns,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', k.contype,
        'columns', (SELECT jsonb_agg(a.attname ORDER BY ord) FROM unnest(k.conkey) WITH ORDINALITY keys(num,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attnum = keys.num),
        'reference', r.relname, 'same_namespace', r.relnamespace = c.relnamespace,
        'targets', (SELECT jsonb_agg(a.attname ORDER BY ord) FROM unnest(k.confkey) WITH ORDINALITY keys(num,ord) JOIN pg_catalog.pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = keys.num),
        'update', k.confupdtype, 'delete', k.confdeltype, 'match', k.confmatchtype,
        'deferrable', k.condeferrable, 'deferred', k.condeferred, 'validated', k.convalidated,
        'valid_index', i.indisvalid AND i.indisready AND i.indisunique AND NOT i.indnullsnotdistinct,
        'trusted_dependencies', NOT EXISTS (
          SELECT 1 FROM pg_catalog.pg_depend dep
          LEFT JOIN pg_catalog.pg_proc proc ON dep.refclassid = 'pg_catalog.pg_proc'::regclass AND proc.oid = dep.refobjid
          LEFT JOIN pg_catalog.pg_operator op ON dep.refclassid = 'pg_catalog.pg_operator'::regclass AND op.oid = dep.refobjid
          WHERE dep.classid = 'pg_catalog.pg_constraint'::regclass AND dep.objid = k.oid
          AND (proc.pronamespace <> 'pg_catalog'::regnamespace OR op.oprnamespace <> 'pg_catalog'::regnamespace)),
        'expression', pg_catalog.pg_get_expr(k.conbin, k.conrelid))), '[]'::jsonb)
       FROM pg_catalog.pg_constraint k LEFT JOIN pg_catalog.pg_class r ON r.oid = k.confrelid
       LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = k.conindid
       WHERE k.conrelid = c.oid AND k.contype IN ('p','u','f','c')) AS constraints
      FROM pg_catalog.pg_class c WHERE c.oid = $1::regclass`,
      [table.name],
    );
    const row = object(result.rows[0]);
    if (
      row.relkind !== 'r' ||
      row.relpersistence !== 'p' ||
      row.same_namespace !== true ||
      !Array.isArray(row.columns) ||
      !Array.isArray(row.constraints)
    )
      throw new Error('Incompatible owned schema');
    const actualColumns = row.columns.map((entry: unknown) => {
      const item = object(entry);
      if (
        item.builtin !== true ||
        item.typmod !== -1 ||
        item.generated !== '' ||
        item.collation !== true
      )
        throw new Error('Incompatible owned schema');
      return [
        item.name,
        item.type,
        item.required,
        item.identity,
        item.default === null ? null : migrationExpression(String(item.default)),
      ];
    });
    const expectedColumns = table.columns.map(([name, type, required, identity, defaultSql]) => [
      name,
      type,
      required,
      identity ?? '',
      defaultSql === undefined ? null : migrationExpression(defaultSql),
    ]);
    if (!equal(actualColumns, expectedColumns)) throw new Error('Incompatible owned schema');
    const keys: unknown[] = [];
    const checks: string[] = [];
    const foreign: unknown[] = [];
    for (const entry of row.constraints) {
      const item = object(entry);
      if (item.deferrable !== false || item.deferred !== false || item.validated !== true)
        throw new Error('Incompatible owned schema');
      if (item.trusted_dependencies !== true) throw new Error('Incompatible owned schema');
      if (item.kind === 'c') checks.push(migrationExpression(String(item.expression)));
      else if (item.kind === 'p' || item.kind === 'u') {
        if (item.valid_index !== true) throw new Error('Incompatible owned schema');
        keys.push([item.kind, item.columns]);
      } else if (item.kind === 'f') {
        if (
          item.same_namespace !== true ||
          item.update !== 'a' ||
          item.delete !== 'a' ||
          item.match !== 's'
        )
          throw new Error('Incompatible owned schema');
        foreign.push([item.columns, item.reference, item.targets]);
      } else throw new Error('Incompatible owned schema');
    }
    if (
      !equal(
        sorted(keys),
        sorted([['p', table.primary], ...(table.unique ?? []).map((columns) => ['u', columns])]),
      ) ||
      !equal(checks.sort(), table.checks.map(migrationExpression).sort()) ||
      !equal(
        sorted(foreign),
        sorted(
          (table.foreign ?? []).map(([name, target, columnName]) => [[name], target, [columnName]]),
        ),
      )
    )
      throw new Error('Incompatible owned schema');
  }
}
