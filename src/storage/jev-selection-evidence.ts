import { createHash } from 'node:crypto';
import {
  PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL,
  type ProviderAccountAuditContext,
} from '../gateway/builtin-management-provider-accounts.ts';
import { optionalModelMetadata } from '../gateway/optional-model-metadata.ts';
import { computeModelRevision, registeredModelSchema } from '../gateway/self-service-models.ts';
import { isExecutableProviderDestination } from '../providers/destination-policy.ts';
import { getProviderCatalogEntry } from '../providers/provider-catalog.ts';
import {
  QUOTA_SOURCE_HEADER_KIND,
  type QuotaScope,
  type QuotaUnit,
  resolveQuotaScope,
} from '../providers/quota-observation.ts';
import { createDurableAuditConnection } from './durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from './postgres-migrations.ts';

export type EvidenceTask = 'chat' | 'code' | 'vision' | 'reasoning';
export type EvidenceTier = 'low' | 'mid' | 'high';
export type EvidenceAvailability = 'available' | 'missing' | 'unavailable';
export type EvidenceStatus = 'current' | 'expired';

export const MAX_SAFE_EVIDENCE_INTEGER = 9007199254740991;
export const PRICE_TTL_MAX_MS = 2_592_000_000;
export const BENCHMARK_TTL_MAX_MS = 15_552_000_000;
export const QUOTA_TTL_MAX_MS = 2_678_400_000;
export const MAX_QUOTA_COALESCE_ENTRIES = 1024;
export const MAX_QUOTA_FLUSH_BATCH = 128;
export const QUOTA_FLUSH_INTERVAL_MS = 1000;
export const QUOTA_ADVISORY_LOCK_SQL =
  'SELECT pg_try_advisory_xact_lock_shared(1284, 1) AS acquired';
export const PRICE_RATE_PATTERN = /^(0|[1-9][0-9]{0,8})([.][0-9]{1,12})?$/u;
const SCALE_FACTOR = 10n ** 12n;
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const BASE_PATH_PATTERN = /^(?:\/[A-Za-z0-9_-]+)*$/u;
const UPSTREAM_MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u;
const ETAG_PATTERN = /^[0-9a-f]{64}$/u;
const EVIDENCE_TASKS = ['chat', 'code', 'vision', 'reasoning'] as const;
const EVIDENCE_TIERS = ['low', 'mid', 'high'] as const;

export interface JevEvidenceBinding {
  readonly accountId: string;
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
}

export interface JevPriceEvidenceRow {
  readonly sourceId: string;
  readonly revision: string;
  readonly currency: 'USD';
  readonly unit: 'million_tokens';
  readonly inputRate: string;
  readonly outputRate: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly status: EvidenceStatus;
}

export interface JevBenchmarkEvidenceRow {
  readonly sourceId: string;
  readonly revision: string;
  readonly task: EvidenceTask;
  readonly tier: EvidenceTier;
  readonly reviewedAtMs: number;
  readonly expiresAtMs: number;
  readonly status: EvidenceStatus;
}

export interface JevQuotaObservation {
  readonly accountId: string;
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly scope: QuotaScope;
  readonly sourceHeaderKind: 'x-ratelimit';
  readonly unit: QuotaUnit;
  readonly remaining: number;
  readonly limitUnits: number | null;
  readonly resetAtMs: number | null;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

interface PersistedPriceRow {
  readonly sourceId: string;
  readonly revision: string;
  readonly currency: 'USD';
  readonly unit: 'million_tokens';
  readonly inputRate: string;
  readonly outputRate: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

interface PersistedBenchmarkRow {
  readonly sourceId: string;
  readonly revision: string;
  readonly task: EvidenceTask;
  readonly tier: EvidenceTier;
  readonly reviewedAtMs: number;
  readonly expiresAtMs: number;
}

export interface JevRuntimeEvidenceBinding extends JevEvidenceBinding {
  readonly modelId: string;
}

export interface JevRuntimeSelectionEvidence {
  /** Current reviewed prices keyed by jevRuntimeEvidenceKey(binding). */
  readonly prices: ReadonlyMap<string, JevPriceEvidenceRow>;
  /** Current reviewed benchmark rows keyed by jevRuntimeEvidenceKey(binding). */
  readonly benchmarks: ReadonlyMap<string, readonly JevBenchmarkEvidenceRow[]>;
  /** Fresh provider quota observations for the requested account/origin pairs. */
  readonly quota: readonly JevQuotaObservation[];
}

export function jevRuntimeEvidenceKey(binding: JevEvidenceBinding): string {
  return `${binding.accountId}\0${binding.canonicalOrigin}\0${binding.basePath}\0${binding.upstreamModelId}`;
}

export interface NormalizedPriceInput {
  readonly sourceId: string;
  readonly revision: string;
  readonly inputRate: string;
  readonly outputRate: string;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface NormalizedBenchmarkInput {
  readonly sourceId: string;
  readonly revision: string;
  readonly task: EvidenceTask;
  readonly tier: EvidenceTier;
  readonly reviewedAtMs: number;
  readonly expiresAtMs: number;
}

export type EvidenceWriteMutation =
  | {
      readonly action: 'import';
      readonly modelId: string;
      readonly expectedEtag: string;
      readonly dryRun: boolean;
      readonly price?: NormalizedPriceInput | undefined;
      readonly benchmarks?: readonly NormalizedBenchmarkInput[] | undefined;
    }
  | {
      readonly action: 'clear';
      readonly modelId: string;
      readonly expectedEtag: string;
      readonly dryRun: boolean;
      readonly price: boolean;
      readonly tasks: readonly EvidenceTask[];
    };

export type ModelEvidenceReadResult =
  | {
      readonly status: 'ok';
      readonly body: {
        readonly modelId: string;
        readonly accountId: string;
        readonly canonicalOrigin: string;
        readonly basePath: string;
        readonly upstreamModelId: string;
        readonly modelRevision: string;
        readonly price: JevPriceEvidenceRow | null;
        readonly benchmarks: readonly JevBenchmarkEvidenceRow[];
        readonly etag: string;
        readonly availability: {
          readonly prices: EvidenceAvailability;
          readonly benchmarks: EvidenceAvailability;
        };
      };
    }
  | { readonly status: 'not_found' | 'invalid' | 'unavailable' };

export type ModelEvidenceWriteResult =
  | {
      readonly status: 'ok';
      readonly body: {
        readonly modelId: string;
        readonly accountId: string;
        readonly canonicalOrigin: string;
        readonly basePath: string;
        readonly upstreamModelId: string;
        readonly modelRevision: string;
        readonly price: JevPriceEvidenceRow | null;
        readonly benchmarks: readonly JevBenchmarkEvidenceRow[];
        readonly etag: string;
        readonly availability: {
          readonly prices: EvidenceAvailability;
          readonly benchmarks: EvidenceAvailability;
        };
        readonly dryRun: boolean;
        readonly action: 'import' | 'clear';
      };
    }
  | {
      readonly status: 'invalid' | 'not_found' | 'conflict' | 'unavailable';
      readonly reason?: string;
    };

export interface QuotaRecordInput {
  readonly accountId: string;
  readonly providerKind: string;
  readonly origin: string;
  readonly basePath: string;
  readonly upstreamModelId?: string | undefined;
  readonly scope?: QuotaScope | undefined;
  readonly enabled?: boolean | undefined;
  readonly updatedAtMs?: number | undefined;
  readonly accountUpdatedAtMs?: number | undefined;
  readonly unit: QuotaUnit;
  readonly remaining: number;
  readonly limitUnits?: number | null | undefined;
  readonly resetAtMs?: number | null | undefined;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export function validPriceRate(value: unknown): value is string {
  return typeof value === 'string' && PRICE_RATE_PATTERN.test(value);
}

/** Exact fixed-scale-12 integer value; never converts through JavaScript Number. */
export function scaledPriceRate(value: string): bigint | null {
  if (!validPriceRate(value)) return null;
  const [whole = '0', fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE_FACTOR + BigInt(fraction.padEnd(12, '0'));
}

function scaledRateCanonical(value: string): string {
  const scaled = scaledPriceRate(value);
  if (scaled === null) throw new Error('Invalid evidence rate');
  return scaled.toString();
}

function parseSafeInteger(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 && value <= MAX_SAFE_EVIDENCE_INTEGER
      ? value
      : null;
  }
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,15})$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= MAX_SAFE_EVIDENCE_INTEGER
    ? parsed
    : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Evidence row malformed');
  return value as Record<string, unknown>;
}

function isTask(value: unknown): value is EvidenceTask {
  return typeof value === 'string' && (EVIDENCE_TASKS as readonly string[]).includes(value);
}

function isTier(value: unknown): value is EvidenceTier {
  return typeof value === 'string' && (EVIDENCE_TIERS as readonly string[]).includes(value);
}

function statusFor(nowMs: number, startMs: number, expiresMs: number): EvidenceStatus {
  return nowMs >= startMs && nowMs < expiresMs ? 'current' : 'expired';
}

function samePriceContent(left: PersistedPriceRow, right: PersistedPriceRow): boolean {
  return (
    left.sourceId === right.sourceId &&
    left.revision === right.revision &&
    left.currency === right.currency &&
    left.unit === right.unit &&
    scaledRateCanonical(left.inputRate) === scaledRateCanonical(right.inputRate) &&
    scaledRateCanonical(left.outputRate) === scaledRateCanonical(right.outputRate) &&
    left.observedAtMs === right.observedAtMs &&
    left.expiresAtMs === right.expiresAtMs
  );
}

function sameBenchmarkContent(left: PersistedBenchmarkRow, right: PersistedBenchmarkRow): boolean {
  return (
    left.sourceId === right.sourceId &&
    left.revision === right.revision &&
    left.task === right.task &&
    left.tier === right.tier &&
    left.reviewedAtMs === right.reviewedAtMs &&
    left.expiresAtMs === right.expiresAtMs
  );
}

export function computeEvidenceEtag(input: {
  readonly binding: JevEvidenceBinding;
  readonly modelRevision: string;
  readonly price: PersistedPriceRow | null;
  readonly benchmarks: readonly PersistedBenchmarkRow[];
}): string {
  const price = input.price
    ? [
        input.price.sourceId,
        input.price.revision,
        input.price.currency,
        input.price.unit,
        scaledRateCanonical(input.price.inputRate),
        scaledRateCanonical(input.price.outputRate),
        input.price.observedAtMs,
        input.price.expiresAtMs,
      ]
    : null;
  const benchmarks = [...input.benchmarks]
    .sort((left, right) => (left.task < right.task ? -1 : left.task > right.task ? 1 : 0))
    .map((row) => [
      row.task,
      row.tier,
      row.sourceId,
      row.revision,
      row.reviewedAtMs,
      row.expiresAtMs,
    ]);
  return createHash('sha256')
    .update(
      JSON.stringify({
        binding: [
          input.binding.accountId,
          input.binding.canonicalOrigin,
          input.binding.basePath,
          input.binding.upstreamModelId,
        ],
        modelRevision: input.modelRevision,
        price,
        benchmarks,
      }),
    )
    .digest('hex');
}

function projectPrice(row: PersistedPriceRow, nowMs: number): JevPriceEvidenceRow {
  return {
    ...row,
    status: statusFor(nowMs, row.observedAtMs, row.expiresAtMs),
  };
}

function projectBenchmark(row: PersistedBenchmarkRow, nowMs: number): JevBenchmarkEvidenceRow {
  return {
    ...row,
    status: statusFor(nowMs, row.reviewedAtMs, row.expiresAtMs),
  };
}

function decodePriceRow(raw: unknown): PersistedPriceRow {
  const row = asRecord(raw);
  const sourceId = row.source_id;
  const revision = row.revision;
  if (
    typeof sourceId !== 'string' ||
    !SOURCE_ID_PATTERN.test(sourceId) ||
    typeof revision !== 'string' ||
    !REVISION_PATTERN.test(revision) ||
    row.currency !== 'USD' ||
    row.unit !== 'million_tokens' ||
    !validPriceRate(row.input_rate) ||
    !validPriceRate(row.output_rate)
  )
    throw new Error('Evidence price row malformed');
  const observedAtMs = parseSafeInteger(row.observed_at_ms);
  const expiresAtMs = parseSafeInteger(row.expires_at_ms);
  if (observedAtMs === null || expiresAtMs === null)
    throw new Error('Evidence price timestamps malformed');
  return {
    sourceId,
    revision,
    currency: 'USD',
    unit: 'million_tokens',
    inputRate: String(row.input_rate),
    outputRate: String(row.output_rate),
    observedAtMs,
    expiresAtMs,
  };
}

function decodeBenchmarkRow(raw: unknown): PersistedBenchmarkRow {
  const row = asRecord(raw);
  const sourceId = row.source_id;
  const revision = row.revision;
  if (
    typeof sourceId !== 'string' ||
    !SOURCE_ID_PATTERN.test(sourceId) ||
    typeof revision !== 'string' ||
    !REVISION_PATTERN.test(revision) ||
    !isTask(row.task) ||
    !isTier(row.tier)
  )
    throw new Error('Evidence benchmark row malformed');
  const reviewedAtMs = parseSafeInteger(row.reviewed_at_ms);
  const expiresAtMs = parseSafeInteger(row.expires_at_ms);
  if (reviewedAtMs === null || expiresAtMs === null)
    throw new Error('Evidence benchmark timestamps malformed');
  return {
    sourceId,
    revision,
    task: row.task,
    tier: row.tier,
    reviewedAtMs,
    expiresAtMs,
  };
}

function decodeQuotaRow(raw: unknown): JevQuotaObservation {
  const row = asRecord(raw);
  const accountId = row.account_id;
  const canonicalOrigin = row.canonical_origin;
  const basePath = row.base_path;
  const upstreamModelId = row.upstream_model_id;
  const scope = row.scope;
  const unit = row.unit;
  if (
    typeof accountId !== 'string' ||
    typeof canonicalOrigin !== 'string' ||
    typeof basePath !== 'string' ||
    typeof upstreamModelId !== 'string' ||
    (scope !== 'account' && scope !== 'model') ||
    (unit !== 'requests' && unit !== 'tokens') ||
    row.source_header_kind !== QUOTA_SOURCE_HEADER_KIND
  )
    throw new Error('Evidence quota row malformed');
  const remaining = parseSafeInteger(row.remaining);
  const limitUnits =
    row.limit_units === null || row.limit_units === undefined
      ? null
      : parseSafeInteger(row.limit_units);
  const resetAtMs =
    row.reset_at_ms === null || row.reset_at_ms === undefined
      ? null
      : parseSafeInteger(row.reset_at_ms);
  const observedAtMs = parseSafeInteger(row.observed_at_ms);
  const expiresAtMs = parseSafeInteger(row.expires_at_ms);
  if (
    remaining === null ||
    observedAtMs === null ||
    expiresAtMs === null ||
    (row.limit_units !== null && row.limit_units !== undefined && limitUnits === null) ||
    (row.reset_at_ms !== null && row.reset_at_ms !== undefined && resetAtMs === null)
  )
    throw new Error('Evidence quota values malformed');
  return {
    accountId,
    canonicalOrigin,
    basePath,
    upstreamModelId,
    scope,
    sourceHeaderKind: QUOTA_SOURCE_HEADER_KIND,
    unit,
    remaining,
    limitUnits,
    resetAtMs,
    observedAtMs,
    expiresAtMs,
  };
}

type EvidenceTable =
  | 'self_service_jev_prices'
  | 'self_service_jev_benchmarks'
  | 'self_service_jev_quota';

const EVIDENCE_TABLE_COLUMNS: Readonly<
  Record<EvidenceTable, readonly (readonly [string, string])[]>
> = {
  self_service_jev_prices: [
    ['account_id', 'text'],
    ['canonical_origin', 'text'],
    ['base_path', 'text'],
    ['upstream_model_id', 'text'],
    ['source_id', 'text'],
    ['revision', 'text'],
    ['currency', 'text'],
    ['unit', 'text'],
    ['input_rate', 'numeric'],
    ['output_rate', 'numeric'],
    ['observed_at_ms', 'bigint'],
    ['expires_at_ms', 'bigint'],
  ],
  self_service_jev_benchmarks: [
    ['account_id', 'text'],
    ['canonical_origin', 'text'],
    ['base_path', 'text'],
    ['upstream_model_id', 'text'],
    ['source_id', 'text'],
    ['revision', 'text'],
    ['task', 'text'],
    ['tier', 'text'],
    ['reviewed_at_ms', 'bigint'],
    ['expires_at_ms', 'bigint'],
  ],
  self_service_jev_quota: [
    ['account_id', 'text'],
    ['canonical_origin', 'text'],
    ['base_path', 'text'],
    ['upstream_model_id', 'text'],
    ['scope', 'text'],
    ['source_header_kind', 'text'],
    ['unit', 'text'],
    ['remaining', 'bigint'],
    ['limit_units', 'bigint'],
    ['reset_at_ms', 'bigint'],
    ['observed_at_ms', 'bigint'],
    ['expires_at_ms', 'bigint'],
  ],
};

type ProbeMode = 'read' | 'write' | 'quota-write';

async function probeEvidenceTable(
  tx: Pick<MigrationTransaction, 'query'>,
  table: EvidenceTable,
  mode: ProbeMode,
): Promise<EvidenceAvailability> {
  const expectedColumns = EVIDENCE_TABLE_COLUMNS[table]
    .map(([name, type]) => `('${name}','${type}'::regtype)`)
    .join(',');
  const numericUnconstrained =
    table === 'self_service_jev_prices'
      ? `CASE WHEN to_regclass('${table}') IS NOT NULL THEN (
          SELECT count(*)::int = 2 AND bool_and(a.atttypmod = -1)
          FROM pg_attribute a
          WHERE a.attrelid = to_regclass('${table}')
            AND a.attnum > 0 AND NOT a.attisdropped
            AND a.atttypid = 'numeric'::regtype
            AND a.attname IN ('input_rate','output_rate')
        ) ELSE false END`
      : 'true';
  const privileged =
    mode === 'read'
      ? `has_table_privilege(current_user, to_regclass('${table}'), 'SELECT')`
      : mode === 'write'
        ? `has_table_privilege(current_user, to_regclass('${table}'), 'SELECT')
           AND has_table_privilege(current_user, to_regclass('${table}'), 'INSERT')
           AND has_table_privilege(current_user, to_regclass('${table}'), 'UPDATE')
           AND has_table_privilege(current_user, to_regclass('${table}'), 'DELETE')`
        : `has_table_privilege(current_user, to_regclass('${table}'), 'SELECT')
           AND has_table_privilege(current_user, to_regclass('${table}'), 'INSERT')
           AND has_column_privilege(current_user, to_regclass('${table}'), 'remaining', 'UPDATE')
           AND has_column_privilege(current_user, to_regclass('${table}'), 'limit_units', 'UPDATE')
           AND has_column_privilege(current_user, to_regclass('${table}'), 'reset_at_ms', 'UPDATE')
           AND has_column_privilege(current_user, to_regclass('${table}'), 'observed_at_ms', 'UPDATE')
           AND has_column_privilege(current_user, to_regclass('${table}'), 'expires_at_ms', 'UPDATE')`;
  const result = await tx.query(
    `SELECT
      to_regclass('${table}') IS NOT NULL AS present,
      CASE WHEN to_regclass('${table}') IS NOT NULL THEN
        (SELECT c.relkind IN ('r','p') FROM pg_class c WHERE c.oid = to_regclass('${table}'))
      ELSE false END AS ordinary,
      CASE WHEN to_regclass('${table}') IS NOT NULL THEN (${privileged}) ELSE false END AS privileged,
      CASE WHEN to_regclass('${table}') IS NOT NULL THEN (
        SELECT (NOT c.relrowsecurity)
          OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
          OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
        FROM pg_class c WHERE c.oid = to_regclass('${table}')
      ) ELSE false END AS rls_usable,
      CASE WHEN to_regclass('${table}') IS NOT NULL THEN (
        SELECT count(*)::int FROM pg_attribute
        WHERE attrelid = to_regclass('${table}')
          AND attnum > 0 AND NOT attisdropped
          AND (attname, atttypid) IN (${expectedColumns})
      ) ELSE 0 END AS col_count,
      ${numericUnconstrained} AS numeric_unconstrained`,
    [],
  );
  if (result.rows.length !== 1) throw new Error('Evidence probe unavailable');
  const row = asRecord(result.rows[0]);
  if (row.present !== true) return 'missing';
  if (
    row.ordinary !== true ||
    row.privileged !== true ||
    row.rls_usable !== true ||
    Number(row.col_count) !== EVIDENCE_TABLE_COLUMNS[table].length ||
    row.numeric_unconstrained !== true
  )
    return 'unavailable';
  return 'available';
}

async function readOptionalTable<T>(
  connection: MigrationConnection,
  tx: MigrationTransaction,
  table: EvidenceTable,
  mode: ProbeMode,
  action: (tx: MigrationTransaction) => Promise<T>,
): Promise<{ readonly availability: EvidenceAvailability; readonly value?: T }> {
  const result = await optionalModelMetadata(connection, tx, async (optionalTx) => {
    const availability = await probeEvidenceTable(optionalTx, table, mode);
    if (availability !== 'available') return { availability } as const;
    const value = await action(optionalTx);
    return { availability: 'available' as const, value };
  });
  return result ?? { availability: 'unavailable' };
}

interface ResolvedModelBinding {
  readonly modelId: string;
  readonly modelRevision: string;
  readonly binding: JevEvidenceBinding;
  readonly accountUpdatedAtMs: number;
  readonly providerKind: string;
}

type ResolvedModelResult =
  | { readonly status: 'ok'; readonly value: ResolvedModelBinding }
  | { readonly status: 'not_found' | 'unavailable' };

async function resolveModelBinding(
  tx: MigrationTransaction,
  modelId: string,
): Promise<ResolvedModelResult> {
  if (typeof modelId !== 'string' || !MODEL_ID_PATTERN.test(modelId))
    return { status: 'unavailable' };
  const modelResult = await tx.query(
    'SELECT definition, updated_at_ms::text AS updated_at_ms FROM self_service_registered_models WHERE model_id=$1 FOR UPDATE',
    [modelId],
  );
  if (modelResult.rows.length === 0) return { status: 'not_found' };
  if (modelResult.rows.length !== 1) return { status: 'unavailable' };
  const modelRow = asRecord(modelResult.rows[0]);
  const parsedModel = registeredModelSchema.safeParse(modelRow.definition);
  const updatedAtMs = parseSafeInteger(modelRow.updated_at_ms);
  if (!parsedModel.success || updatedAtMs === null) return { status: 'unavailable' };
  const model = parsedModel.data;
  const accountResult = await tx.query(
    'SELECT provider_kind, origin, updated_at_ms::text AS updated_at_ms FROM management_provider_accounts WHERE account_id=$1',
    [model.accountId],
  );
  if (accountResult.rows.length !== 1) return { status: 'unavailable' };
  const account = asRecord(accountResult.rows[0]);
  const providerKind = account.provider_kind;
  const origin = account.origin;
  const accountUpdatedAtMs = parseSafeInteger(account.updated_at_ms);
  if (typeof providerKind !== 'string' || typeof origin !== 'string' || accountUpdatedAtMs === null)
    return { status: 'unavailable' };
  let canonicalOrigin: string;
  try {
    canonicalOrigin = new URL(origin).origin;
  } catch {
    return { status: 'unavailable' };
  }
  const catalog = getProviderCatalogEntry(providerKind);
  if (
    !catalog ||
    catalog.defaultOrigin !== canonicalOrigin ||
    !isExecutableProviderDestination(providerKind, canonicalOrigin) ||
    !BASE_PATH_PATTERN.test(model.basePath) ||
    model.basePath.length > 256 ||
    !UPSTREAM_MODEL_ID_PATTERN.test(model.upstreamModelId)
  )
    return { status: 'unavailable' };
  return {
    status: 'ok',
    value: {
      modelId,
      modelRevision: computeModelRevision(model, updatedAtMs),
      binding: {
        accountId: model.accountId,
        canonicalOrigin,
        basePath: model.basePath,
        upstreamModelId: model.upstreamModelId,
      },
      accountUpdatedAtMs,
      providerKind,
    },
  };
}

function validatePriceInput(input: NormalizedPriceInput, nowMs: number): boolean {
  if (
    !SOURCE_ID_PATTERN.test(input.sourceId) ||
    !REVISION_PATTERN.test(input.revision) ||
    !validPriceRate(input.inputRate) ||
    !validPriceRate(input.outputRate)
  )
    return false;
  if (
    !Number.isSafeInteger(input.observedAtMs) ||
    !Number.isSafeInteger(input.expiresAtMs) ||
    input.observedAtMs < 0 ||
    input.observedAtMs > MAX_SAFE_EVIDENCE_INTEGER ||
    input.expiresAtMs > MAX_SAFE_EVIDENCE_INTEGER ||
    input.expiresAtMs <= input.observedAtMs ||
    input.expiresAtMs > Math.min(MAX_SAFE_EVIDENCE_INTEGER, input.observedAtMs + PRICE_TTL_MAX_MS)
  )
    return false;
  return input.observedAtMs <= nowMs && nowMs < input.expiresAtMs;
}

function validateBenchmarkInput(input: NormalizedBenchmarkInput, nowMs: number): boolean {
  if (
    !SOURCE_ID_PATTERN.test(input.sourceId) ||
    !REVISION_PATTERN.test(input.revision) ||
    !isTask(input.task) ||
    !isTier(input.tier)
  )
    return false;
  if (
    !Number.isSafeInteger(input.reviewedAtMs) ||
    !Number.isSafeInteger(input.expiresAtMs) ||
    input.reviewedAtMs < 0 ||
    input.reviewedAtMs > MAX_SAFE_EVIDENCE_INTEGER ||
    input.expiresAtMs > MAX_SAFE_EVIDENCE_INTEGER ||
    input.expiresAtMs <= input.reviewedAtMs ||
    input.expiresAtMs >
      Math.min(MAX_SAFE_EVIDENCE_INTEGER, input.reviewedAtMs + BENCHMARK_TTL_MAX_MS)
  )
    return false;
  return input.reviewedAtMs <= nowMs && nowMs < input.expiresAtMs;
}

function validQuotaInput(input: QuotaRecordInput): {
  readonly key: string;
  readonly accountId: string;
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly scope: QuotaScope;
  readonly accountUpdatedAtMs: number;
  readonly unit: QuotaUnit;
  readonly remaining: number;
  readonly limitUnits: number | null;
  readonly resetAtMs: number | null;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
} | null {
  if (
    typeof input.accountId !== 'string' ||
    !ACCOUNT_ID_PATTERN.test(input.accountId) ||
    typeof input.providerKind !== 'string' ||
    typeof input.origin !== 'string' ||
    typeof input.basePath !== 'string' ||
    !BASE_PATH_PATTERN.test(input.basePath) ||
    input.basePath.length > 256 ||
    input.enabled === false
  )
    return null;
  let canonicalOrigin: string;
  try {
    canonicalOrigin = new URL(input.origin).origin;
  } catch {
    return null;
  }
  const catalog = getProviderCatalogEntry(input.providerKind);
  if (
    !catalog ||
    catalog.defaultOrigin !== canonicalOrigin ||
    !isExecutableProviderDestination(input.providerKind, canonicalOrigin)
  )
    return null;
  const accountUpdatedAtMs = parseSafeInteger(input.accountUpdatedAtMs ?? input.updatedAtMs);
  if (accountUpdatedAtMs === null) return null;
  const scope = input.scope ?? resolveQuotaScope(input.providerKind);
  if (scope === 'account') {
    if (resolveQuotaScope(input.providerKind) !== 'account') return null;
  }
  const upstreamModelId = scope === 'account' ? '' : (input.upstreamModelId ?? '');
  if (scope === 'model' && !UPSTREAM_MODEL_ID_PATTERN.test(upstreamModelId)) return null;
  if (input.unit !== 'requests' && input.unit !== 'tokens') return null;
  if (
    !Number.isSafeInteger(input.remaining) ||
    input.remaining < 0 ||
    input.remaining > MAX_SAFE_EVIDENCE_INTEGER
  )
    return null;
  const limitUnits = input.limitUnits ?? null;
  if (
    limitUnits !== null &&
    (!Number.isSafeInteger(limitUnits) ||
      limitUnits < 1 ||
      limitUnits > MAX_SAFE_EVIDENCE_INTEGER ||
      input.remaining > limitUnits)
  )
    return null;
  const resetAtMs = input.resetAtMs ?? null;
  const observedAtMs = input.observedAtMs;
  const expiresAtMs = input.expiresAtMs;
  if (
    !Number.isSafeInteger(observedAtMs) ||
    !Number.isSafeInteger(expiresAtMs) ||
    observedAtMs < 0 ||
    observedAtMs > MAX_SAFE_EVIDENCE_INTEGER ||
    expiresAtMs > MAX_SAFE_EVIDENCE_INTEGER
  )
    return null;
  if (
    resetAtMs !== null &&
    (!Number.isSafeInteger(resetAtMs) ||
      resetAtMs <= observedAtMs ||
      resetAtMs > observedAtMs + QUOTA_TTL_MAX_MS ||
      resetAtMs > MAX_SAFE_EVIDENCE_INTEGER)
  )
    return null;
  const expectedExpiry = Math.min(observedAtMs + 60_000, resetAtMs ?? observedAtMs + 60_000);
  if (expiresAtMs !== expectedExpiry || expiresAtMs <= observedAtMs) return null;
  return {
    key: `${input.accountId}\0${canonicalOrigin}\0${input.basePath}\0${upstreamModelId}\0${input.unit}`,
    accountId: input.accountId,
    canonicalOrigin,
    basePath: input.basePath,
    upstreamModelId,
    scope,
    accountUpdatedAtMs,
    unit: input.unit,
    remaining: input.remaining,
    limitUnits,
    resetAtMs,
    observedAtMs,
    expiresAtMs,
  };
}

interface PendingQuotaRow {
  readonly accountId: string;
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly scope: QuotaScope;
  readonly unit: QuotaUnit;
  readonly accountUpdatedAtMs: number;
  readonly remaining: number;
  readonly limitUnits: number | null;
  readonly resetAtMs: number | null;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

const emptyQuotaCounters = () => ({
  enqueued: 0,
  coalesced: 0,
  evicted: 0,
  written: 0,
  expiredDropped: 0,
  invalidDropped: 0,
  lockContention: 0,
  bindingMismatch: 0,
  missingTable: 0,
  unavailable: 0,
  failed: 0,
});

export function createJevSelectionEvidenceStore(ports: {
  readonly connection: MigrationConnection;
  readonly now?: () => number;
}) {
  const connection = ports.connection;
  const now = ports.now ?? Date.now;
  const durable = createDurableAuditConnection(connection, ['self_service_management_audit']);
  const currentTime = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_SAFE_EVIDENCE_INTEGER)
      throw new Error('Evidence clock invalid');
    return value;
  };
  const pendingQuota = new Map<string, PendingQuotaRow>();
  const counters = emptyQuotaCounters();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flushing: Promise<void> | undefined;
  let disposed = false;

  function scheduleFlush() {
    if (disposed || timer !== undefined || pendingQuota.size === 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!disposed) void flushQuota().catch(() => {});
    }, QUOTA_FLUSH_INTERVAL_MS);
    (timer as { unref?: () => void }).unref?.();
  }

  function recordQuota(input: QuotaRecordInput): void {
    if (disposed) return;
    const valid = validQuotaInput(input);
    if (!valid) {
      counters.invalidDropped++;
      return;
    }
    const next: PendingQuotaRow = {
      accountId: valid.accountId,
      canonicalOrigin: valid.canonicalOrigin,
      basePath: valid.basePath,
      upstreamModelId: valid.upstreamModelId,
      scope: valid.scope,
      unit: valid.unit,
      accountUpdatedAtMs: valid.accountUpdatedAtMs,
      remaining: valid.remaining,
      limitUnits: valid.limitUnits,
      resetAtMs: valid.resetAtMs,
      observedAtMs: valid.observedAtMs,
      expiresAtMs: valid.expiresAtMs,
    };
    const existing = pendingQuota.get(valid.key);
    if (existing) {
      counters.coalesced++;
      if (
        next.observedAtMs > existing.observedAtMs ||
        (next.observedAtMs === existing.observedAtMs && next.remaining < existing.remaining)
      ) {
        pendingQuota.set(valid.key, next);
      }
      scheduleFlush();
      return;
    }
    if (pendingQuota.size >= MAX_QUOTA_COALESCE_ENTRIES) {
      const oldestKey = pendingQuota.keys().next().value;
      if (oldestKey !== undefined) {
        pendingQuota.delete(oldestKey);
        counters.evicted++;
      }
    }
    pendingQuota.set(valid.key, next);
    counters.enqueued++;
    scheduleFlush();
  }

  async function flushQuotaBatch(batch: readonly PendingQuotaRow[]): Promise<void> {
    if (batch.length === 0) return;
    try {
      const outcome = await connection.transaction(async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        const lock = await tx.query(QUOTA_ADVISORY_LOCK_SQL, []);
        const lockRow = asRecord(lock.rows[0] ?? {});
        if (lockRow.acquired !== true) return 'contention' as const;
        const write = await optionalModelMetadata(connection, tx, async (optionalTx) => {
          const availability = await probeEvidenceTable(
            optionalTx,
            'self_service_jev_quota',
            'quota-write',
          );
          if (availability !== 'available') return { kind: 'availability' as const, availability };
          const result = await optionalTx.query(
            `INSERT INTO self_service_jev_quota(
               account_id, canonical_origin, base_path, upstream_model_id, scope, source_header_kind,
               unit, remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms)
             SELECT d.account_id, d.canonical_origin, d.base_path, d.upstream_model_id, d.scope,
                    'x-ratelimit', d.unit, d.remaining, d.limit_units, d.reset_at_ms,
                    d.observed_at_ms, d.expires_at_ms
             FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
                         $7::bigint[], $8::bigint[], $9::bigint[], $10::bigint[], $11::bigint[],
                         $12::bigint[])
               AS d(account_id, canonical_origin, base_path, upstream_model_id, scope, unit,
                    account_updated_at_ms, remaining, limit_units, reset_at_ms, observed_at_ms,
                    expires_at_ms)
             JOIN management_provider_accounts a
               ON a.account_id = d.account_id
              AND a.origin = d.canonical_origin
              AND a.enabled = true
              AND a.updated_at_ms = d.account_updated_at_ms
             WHERE d.scope = 'account'
                OR EXISTS (
                  SELECT 1 FROM self_service_registered_models m
                  WHERE m.account_id = d.account_id
                    AND m.definition->>'accountId' = d.account_id
                    AND m.definition->>'upstreamModelId' = d.upstream_model_id
                    AND COALESCE(m.definition->>'basePath', '/v1') = d.base_path
                )
             ON CONFLICT (account_id, canonical_origin, base_path, upstream_model_id, unit)
             DO UPDATE SET
               remaining = EXCLUDED.remaining,
               limit_units = EXCLUDED.limit_units,
               reset_at_ms = EXCLUDED.reset_at_ms,
               observed_at_ms = EXCLUDED.observed_at_ms,
               expires_at_ms = EXCLUDED.expires_at_ms
             WHERE EXCLUDED.observed_at_ms > self_service_jev_quota.observed_at_ms
                OR (EXCLUDED.observed_at_ms = self_service_jev_quota.observed_at_ms
                    AND EXCLUDED.remaining < self_service_jev_quota.remaining)
             RETURNING 1`,
            [
              batch.map((row) => row.accountId),
              batch.map((row) => row.canonicalOrigin),
              batch.map((row) => row.basePath),
              batch.map((row) => row.upstreamModelId),
              batch.map((row) => row.scope),
              batch.map((row) => row.unit),
              batch.map((row) => String(row.accountUpdatedAtMs)),
              batch.map((row) => String(row.remaining)),
              batch.map((row) => (row.limitUnits === null ? null : String(row.limitUnits))),
              batch.map((row) => (row.resetAtMs === null ? null : String(row.resetAtMs))),
              batch.map((row) => String(row.observedAtMs)),
              batch.map((row) => String(row.expiresAtMs)),
            ],
          );
          return { kind: 'rows' as const, count: result.rows.length };
        });
        return write ?? { kind: 'unavailable' as const };
      });
      if (outcome === 'contention') {
        counters.lockContention++;
        return;
      }
      if (outcome.kind === 'availability') {
        if (outcome.availability === 'missing') counters.missingTable++;
        else counters.unavailable++;
        return;
      }
      if (outcome.kind === 'unavailable') {
        counters.unavailable++;
        return;
      }
      counters.written += outcome.count;
      counters.bindingMismatch += Math.max(0, batch.length - outcome.count);
    } catch {
      counters.failed++;
    }
  }

  async function flushQuota(): Promise<void> {
    if (flushing) {
      await flushing;
      if (pendingQuota.size > 0 && !disposed) await flushQuota();
      return;
    }
    flushing = (async () => {
      while (!disposed && pendingQuota.size > 0) {
        const currentNow = currentTime();
        const batch: PendingQuotaRow[] = [];
        for (const [key, entry] of pendingQuota) {
          if (batch.length >= MAX_QUOTA_FLUSH_BATCH) break;
          if (pendingQuota.get(key) !== entry) continue;
          pendingQuota.delete(key);
          if (currentNow < entry.observedAtMs || currentNow >= entry.expiresAtMs) {
            counters.expiredDropped++;
            continue;
          }
          batch.push(entry);
        }
        if (batch.length === 0) continue;
        await flushQuotaBatch(batch);
      }
    })();
    try {
      await flushing;
    } finally {
      flushing = undefined;
      if (pendingQuota.size > 0 && !disposed) scheduleFlush();
    }
  }

  async function readRuntimeEvidence(
    bindings: readonly JevRuntimeEvidenceBinding[],
    nowMs?: number,
  ): Promise<JevRuntimeSelectionEvidence> {
    const empty: JevRuntimeSelectionEvidence = {
      prices: new Map(),
      benchmarks: new Map(),
      quota: [],
    };
    if (!Array.isArray(bindings) || bindings.length === 0) return empty;
    let currentNow: number;
    try {
      currentNow = nowMs === undefined ? currentTime() : nowMs;
    } catch {
      return empty;
    }
    if (
      !Number.isSafeInteger(currentNow) ||
      currentNow < 0 ||
      currentNow > MAX_SAFE_EVIDENCE_INTEGER
    )
      return empty;
    const unique = new Map<string, JevEvidenceBinding>();
    const accountOrigins = new Map<
      string,
      { readonly accountId: string; readonly canonicalOrigin: string }
    >();
    for (const binding of bindings) {
      if (
        typeof binding !== 'object' ||
        binding === null ||
        typeof binding.accountId !== 'string' ||
        !ACCOUNT_ID_PATTERN.test(binding.accountId) ||
        typeof binding.canonicalOrigin !== 'string' ||
        binding.canonicalOrigin.length < 9 ||
        typeof binding.basePath !== 'string' ||
        !BASE_PATH_PATTERN.test(binding.basePath) ||
        binding.basePath.length > 256 ||
        typeof binding.upstreamModelId !== 'string' ||
        !UPSTREAM_MODEL_ID_PATTERN.test(binding.upstreamModelId)
      )
        continue;
      const key = jevRuntimeEvidenceKey(binding);
      if (!unique.has(key))
        unique.set(key, {
          accountId: binding.accountId,
          canonicalOrigin: binding.canonicalOrigin,
          basePath: binding.basePath,
          upstreamModelId: binding.upstreamModelId,
        });
      const pairKey = `${binding.accountId}\0${binding.canonicalOrigin}`;
      if (!accountOrigins.has(pairKey))
        accountOrigins.set(pairKey, {
          accountId: binding.accountId,
          canonicalOrigin: binding.canonicalOrigin,
        });
    }
    const keys = [...unique.entries()];
    if (keys.length === 0) return empty;
    const accountIds = keys.map(([, b]) => b.accountId);
    const origins = keys.map(([, b]) => b.canonicalOrigin);
    const basePaths = keys.map(([, b]) => b.basePath);
    const upstreamIds = keys.map(([, b]) => b.upstreamModelId);
    const accountPairIds = [...accountOrigins.values()].map((row) => row.accountId);
    const accountPairOrigins = [...accountOrigins.values()].map((row) => row.canonicalOrigin);
    const prices = new Map<string, JevPriceEvidenceRow>();
    const benchmarks = new Map<string, JevBenchmarkEvidenceRow[]>();
    const quota: JevQuotaObservation[] = [];
    try {
      await connection.transaction(async (tx) => {
        await readOptionalTable(
          connection,
          tx,
          'self_service_jev_prices',
          'read',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT p.account_id, p.canonical_origin, p.base_path, p.upstream_model_id,
                    p.source_id, p.revision, p.currency, p.unit,
                    p.input_rate::text AS input_rate, p.output_rate::text AS output_rate,
                    p.observed_at_ms::text AS observed_at_ms, p.expires_at_ms::text AS expires_at_ms
             FROM self_service_jev_prices p
             JOIN unnest($1::text[], $2::text[], $3::text[], $4::text[])
               AS k(account_id, canonical_origin, base_path, upstream_model_id)
               ON p.account_id=k.account_id AND p.canonical_origin=k.canonical_origin
              AND p.base_path=k.base_path AND p.upstream_model_id=k.upstream_model_id
             WHERE p.observed_at_ms <= $5 AND p.expires_at_ms > $5`,
              [accountIds, origins, basePaths, upstreamIds, currentNow],
            );
            for (const raw of result.rows) {
              try {
                const row = projectPrice(decodePriceRow(raw), currentNow);
                const record = asRecord(raw);
                const key = jevRuntimeEvidenceKey({
                  accountId: String(record.account_id),
                  canonicalOrigin: String(record.canonical_origin),
                  basePath: String(record.base_path),
                  upstreamModelId: String(record.upstream_model_id),
                });
                if (row.status === 'current' && unique.has(key) && !prices.has(key))
                  prices.set(key, row);
              } catch {
                // One malformed optional row degrades that candidate only.
              }
            }
            return null;
          },
        );
        await readOptionalTable(
          connection,
          tx,
          'self_service_jev_benchmarks',
          'read',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT b.account_id, b.canonical_origin, b.base_path, b.upstream_model_id,
                    b.source_id, b.revision, b.task, b.tier,
                    b.reviewed_at_ms::text AS reviewed_at_ms, b.expires_at_ms::text AS expires_at_ms
             FROM self_service_jev_benchmarks b
             JOIN unnest($1::text[], $2::text[], $3::text[], $4::text[])
               AS k(account_id, canonical_origin, base_path, upstream_model_id)
               ON b.account_id=k.account_id AND b.canonical_origin=k.canonical_origin
              AND b.base_path=k.base_path AND b.upstream_model_id=k.upstream_model_id
             WHERE b.reviewed_at_ms <= $5 AND b.expires_at_ms > $5`,
              [accountIds, origins, basePaths, upstreamIds, currentNow],
            );
            for (const raw of result.rows) {
              try {
                const row = projectBenchmark(decodeBenchmarkRow(raw), currentNow);
                const record = asRecord(raw);
                const key = jevRuntimeEvidenceKey({
                  accountId: String(record.account_id),
                  canonicalOrigin: String(record.canonical_origin),
                  basePath: String(record.base_path),
                  upstreamModelId: String(record.upstream_model_id),
                });
                if (row.status !== 'current' || !unique.has(key)) continue;
                // Preserve every current row so enforced reads validate duplicates/conflicts fail-closed.
                const list = benchmarks.get(key) ?? [];
                list.push(row);
                benchmarks.set(key, list);
              } catch {
                // One malformed optional row degrades that candidate only.
              }
            }
            return null;
          },
        );
        await readOptionalTable(
          connection,
          tx,
          'self_service_jev_quota',
          'read',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT q.account_id, q.canonical_origin, q.base_path, q.upstream_model_id, q.scope,
                    q.source_header_kind, q.unit, q.remaining::text AS remaining,
                    q.limit_units::text AS limit_units, q.reset_at_ms::text AS reset_at_ms,
                    q.observed_at_ms::text AS observed_at_ms, q.expires_at_ms::text AS expires_at_ms
             FROM self_service_jev_quota q
             WHERE q.observed_at_ms <= $3 AND q.expires_at_ms > $3
               AND EXISTS (
                 SELECT 1 FROM unnest($1::text[], $2::text[]) AS k(account_id, canonical_origin)
                 WHERE k.account_id=q.account_id AND k.canonical_origin=q.canonical_origin
               )`,
              [accountPairIds, accountPairOrigins, currentNow],
            );
            for (const raw of result.rows) {
              try {
                quota.push(decodeQuotaRow(raw));
              } catch {
                // One malformed optional row degrades independently from the other tables.
              }
            }
            return null;
          },
        );
      });
    } catch {
      return {
        prices: new Map(),
        benchmarks: new Map(),
        quota: [],
      };
    }
    return { prices, benchmarks, quota };
  }

  async function readModelEvidence(modelId: string): Promise<ModelEvidenceReadResult> {
    try {
      if (typeof modelId !== 'string' || !MODEL_ID_PATTERN.test(modelId))
        return { status: 'invalid' };
      const nowMs = currentTime();
      return await connection.transaction(async (tx) => {
        const resolved = await resolveModelBinding(tx, modelId);
        if (resolved.status !== 'ok') return { status: resolved.status };
        const { binding, modelRevision } = resolved.value;
        const priceResult = await readOptionalTable(
          connection,
          tx,
          'self_service_jev_prices',
          'read',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT source_id, revision, currency, unit, input_rate::text AS input_rate,
                      output_rate::text AS output_rate, observed_at_ms::text AS observed_at_ms,
                      expires_at_ms::text AS expires_at_ms
               FROM self_service_jev_prices
               WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3 AND upstream_model_id=$4`,
              [
                binding.accountId,
                binding.canonicalOrigin,
                binding.basePath,
                binding.upstreamModelId,
              ],
            );
            if (result.rows.length > 1) throw new Error('Evidence price duplicate');
            return result.rows.length === 1 ? decodePriceRow(result.rows[0]) : null;
          },
        );
        const benchmarkResult = await readOptionalTable(
          connection,
          tx,
          'self_service_jev_benchmarks',
          'read',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT source_id, revision, task, tier, reviewed_at_ms::text AS reviewed_at_ms,
                      expires_at_ms::text AS expires_at_ms
               FROM self_service_jev_benchmarks
               WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3 AND upstream_model_id=$4`,
              [
                binding.accountId,
                binding.canonicalOrigin,
                binding.basePath,
                binding.upstreamModelId,
              ],
            );
            const rows = result.rows.map(decodeBenchmarkRow);
            rows.sort((left, right) =>
              left.task < right.task ? -1 : left.task > right.task ? 1 : 0,
            );
            return rows;
          },
        );
        const price = priceResult.value ?? null;
        const benchmarks = benchmarkResult.value ?? [];
        return {
          status: 'ok' as const,
          body: {
            modelId,
            accountId: binding.accountId,
            canonicalOrigin: binding.canonicalOrigin,
            basePath: binding.basePath,
            upstreamModelId: binding.upstreamModelId,
            modelRevision,
            price: price ? projectPrice(price, nowMs) : null,
            benchmarks: benchmarks.map((row) => projectBenchmark(row, nowMs)),
            etag: computeEvidenceEtag({ binding, modelRevision, price, benchmarks }),
            availability: {
              prices: priceResult.availability,
              benchmarks: benchmarkResult.availability,
            },
          },
        };
      });
    } catch {
      return { status: 'unavailable' };
    }
  }

  async function readQuotaObservations(
    accountId: string,
    nowOverride?: number,
  ): Promise<{
    readonly available: boolean;
    readonly observations: readonly JevQuotaObservation[];
  }> {
    if (typeof accountId !== 'string' || !ACCOUNT_ID_PATTERN.test(accountId))
      return { available: false, observations: [] };
    try {
      const nowMs = nowOverride ?? currentTime();
      return await connection.transaction(async (tx) => {
        const result = await readOptionalTable(
          connection,
          tx,
          'self_service_jev_quota',
          'read',
          async (optionalTx) => {
            const rows = await optionalTx.query(
              `SELECT account_id, canonical_origin, base_path, upstream_model_id, scope,
                      source_header_kind, unit, remaining::text AS remaining,
                      limit_units::text AS limit_units, reset_at_ms::text AS reset_at_ms,
                      observed_at_ms::text AS observed_at_ms, expires_at_ms::text AS expires_at_ms
               FROM self_service_jev_quota
               WHERE account_id=$1 AND observed_at_ms <= $2 AND expires_at_ms > $2
               ORDER BY self_service_jev_quota.observed_at_ms DESC,
                        self_service_jev_quota.account_id ASC,
                        self_service_jev_quota.canonical_origin ASC,
                        self_service_jev_quota.base_path ASC,
                        self_service_jev_quota.upstream_model_id ASC,
                        self_service_jev_quota.unit ASC
               LIMIT 100`,
              [accountId, nowMs],
            );
            return rows.rows.map(decodeQuotaRow);
          },
        );
        if (result.availability !== 'available' || result.value === undefined)
          return { available: false, observations: [] };
        return { available: true, observations: result.value };
      });
    } catch {
      return { available: false, observations: [] };
    }
  }

  async function appendAudit(
    tx: MigrationTransaction,
    nowMs: number,
    context: ProviderAccountAuditContext,
    operation: 'jev-evidence:preview' | 'jev-evidence:import' | 'jev-evidence:clear',
    modelId: string | null,
    outcome: 'allowed' | 'invalid' | 'conflict' | 'not_found' | 'unavailable',
  ): Promise<void> {
    const result = await tx.query(
      `INSERT INTO self_service_management_audit
        (occurred_at_ms, request_id, actor_id, policy_versions, operation, resource_id, outcome)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
       RETURNING event_id::text AS event_id`,
      [
        nowMs,
        context.requestId,
        context.actorId,
        JSON.stringify(context.policyVersions),
        operation,
        modelId,
        outcome,
      ],
    );
    if (result.rows.length !== 1) throw new Error('Evidence audit unavailable');
    if (parseSafeInteger(asRecord(result.rows[0]).event_id) === null)
      throw new Error('Evidence audit unavailable');
  }

  async function auditEvidenceOutcome(
    context: ProviderAccountAuditContext,
    operation: 'jev-evidence:preview' | 'jev-evidence:import' | 'jev-evidence:clear',
    modelId: string | null,
    outcome: 'invalid',
  ): Promise<boolean> {
    try {
      await durable.transaction(async (tx) => {
        await appendAudit(tx, currentTime(), context, operation, modelId, outcome);
      });
      return true;
    } catch {
      return false;
    }
  }

  async function writeModelEvidence(
    context: ProviderAccountAuditContext,
    mutation: EvidenceWriteMutation,
  ): Promise<ModelEvidenceWriteResult> {
    const operation =
      mutation.dryRun === true
        ? ('jev-evidence:preview' as const)
        : mutation.action === 'import'
          ? ('jev-evidence:import' as const)
          : ('jev-evidence:clear' as const);
    if (typeof mutation.modelId !== 'string' || !MODEL_ID_PATTERN.test(mutation.modelId))
      return { status: 'invalid' };
    if (typeof mutation.expectedEtag !== 'string' || !ETAG_PATTERN.test(mutation.expectedEtag))
      return { status: 'invalid' };
    if (mutationsInvalid(mutation)) return { status: 'invalid' };
    try {
      return await durable.transaction(async (tx) => {
        await tx.query(PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL, []);
        const resolved = await resolveModelBinding(tx, mutation.modelId);
        if (resolved.status === 'not_found') {
          await appendAudit(tx, currentTime(), context, operation, mutation.modelId, 'not_found');
          return { status: 'not_found' as const };
        }
        if (resolved.status !== 'ok') {
          await appendAudit(tx, currentTime(), context, operation, mutation.modelId, 'unavailable');
          return { status: 'unavailable' as const };
        }
        const { binding, modelRevision } = resolved.value;
        const priceResult = await readOptionalTable(
          connection,
          tx,
          'self_service_jev_prices',
          'write',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT source_id, revision, currency, unit, input_rate::text AS input_rate,
                      output_rate::text AS output_rate, observed_at_ms::text AS observed_at_ms,
                      expires_at_ms::text AS expires_at_ms
               FROM self_service_jev_prices
               WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3 AND upstream_model_id=$4`,
              [
                binding.accountId,
                binding.canonicalOrigin,
                binding.basePath,
                binding.upstreamModelId,
              ],
            );
            if (result.rows.length > 1) throw new Error('Evidence price duplicate');
            return result.rows.length === 1 ? decodePriceRow(result.rows[0]) : null;
          },
        );
        const benchmarkResult = await readOptionalTable(
          connection,
          tx,
          'self_service_jev_benchmarks',
          'write',
          async (optionalTx) => {
            const result = await optionalTx.query(
              `SELECT source_id, revision, task, tier, reviewed_at_ms::text AS reviewed_at_ms,
                      expires_at_ms::text AS expires_at_ms
               FROM self_service_jev_benchmarks
               WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3 AND upstream_model_id=$4`,
              [
                binding.accountId,
                binding.canonicalOrigin,
                binding.basePath,
                binding.upstreamModelId,
              ],
            );
            const rows = result.rows.map(decodeBenchmarkRow);
            rows.sort((left, right) =>
              left.task < right.task ? -1 : left.task > right.task ? 1 : 0,
            );
            return rows;
          },
        );
        if (
          priceResult.availability !== 'available' ||
          benchmarkResult.availability !== 'available'
        ) {
          await appendAudit(tx, currentTime(), context, operation, mutation.modelId, 'unavailable');
          return { status: 'unavailable' as const };
        }
        // Sample freshness after the admission lock and all blocking reads, immediately before validation.
        const nowMs = currentTime();
        const existingPrice = priceResult.value ?? null;
        const existingBenchmarks = benchmarkResult.value ?? [];
        const currentEtag = computeEvidenceEtag({
          binding,
          modelRevision,
          price: existingPrice,
          benchmarks: existingBenchmarks,
        });
        if (currentEtag !== mutation.expectedEtag) {
          await appendAudit(tx, nowMs, context, operation, mutation.modelId, 'conflict');
          return { status: 'conflict' as const, reason: 'etag_mismatch' };
        }

        let nextPrice = existingPrice;
        let priceChanged = false;
        let deletePrice = false;
        const benchmarkMap = new Map<EvidenceTask, PersistedBenchmarkRow>(
          existingBenchmarks.map((row) => [row.task, row]),
        );
        const changedTasks = new Set<EvidenceTask>();
        const deletedTasks = new Set<EvidenceTask>();
        let conflictReason: string | undefined;

        if (mutation.action === 'import') {
          if (mutation.price) {
            if (!validatePriceInput(mutation.price, nowMs)) {
              await appendAudit(tx, nowMs, context, operation, mutation.modelId, 'invalid');
              return { status: 'invalid' as const };
            }
            const incoming: PersistedPriceRow = {
              sourceId: mutation.price.sourceId,
              revision: mutation.price.revision,
              currency: 'USD',
              unit: 'million_tokens',
              inputRate: mutation.price.inputRate,
              outputRate: mutation.price.outputRate,
              observedAtMs: mutation.price.observedAtMs,
              expiresAtMs: mutation.price.expiresAtMs,
            };
            if (existingPrice) {
              if (incoming.observedAtMs < existingPrice.observedAtMs)
                conflictReason = 'stale_source_time';
              else if (incoming.observedAtMs === existingPrice.observedAtMs) {
                if (!samePriceContent(existingPrice, incoming))
                  conflictReason = 'conflicting_content';
              } else {
                nextPrice = incoming;
                priceChanged = true;
              }
            } else {
              nextPrice = incoming;
              priceChanged = true;
            }
          }
          if (!conflictReason && mutation.benchmarks) {
            const seen = new Set<EvidenceTask>();
            for (const benchmark of mutation.benchmarks) {
              if (seen.has(benchmark.task)) {
                conflictReason = 'duplicate_task';
                break;
              }
              seen.add(benchmark.task);
              if (!validateBenchmarkInput(benchmark, nowMs)) {
                await appendAudit(tx, nowMs, context, operation, mutation.modelId, 'invalid');
                return { status: 'invalid' as const };
              }
              const incoming: PersistedBenchmarkRow = {
                sourceId: benchmark.sourceId,
                revision: benchmark.revision,
                task: benchmark.task,
                tier: benchmark.tier,
                reviewedAtMs: benchmark.reviewedAtMs,
                expiresAtMs: benchmark.expiresAtMs,
              };
              const existing = benchmarkMap.get(benchmark.task);
              if (existing) {
                if (incoming.reviewedAtMs < existing.reviewedAtMs) {
                  conflictReason = 'stale_source_time';
                  break;
                }
                if (incoming.reviewedAtMs === existing.reviewedAtMs) {
                  if (!sameBenchmarkContent(existing, incoming)) {
                    conflictReason = 'conflicting_content';
                    break;
                  }
                } else {
                  benchmarkMap.set(benchmark.task, incoming);
                  changedTasks.add(benchmark.task);
                }
              } else {
                benchmarkMap.set(benchmark.task, incoming);
                changedTasks.add(benchmark.task);
              }
            }
          }
        }
        if (conflictReason) {
          await appendAudit(tx, nowMs, context, operation, mutation.modelId, 'conflict');
          return { status: 'conflict' as const, reason: conflictReason };
        }
        if (mutation.action === 'clear') {
          if (mutation.price && existingPrice) {
            nextPrice = null;
            deletePrice = true;
          }
          for (const task of mutation.tasks) {
            if (benchmarkMap.has(task)) {
              benchmarkMap.delete(task);
              deletedTasks.add(task);
            }
          }
        }

        const nextBenchmarks = [...benchmarkMap.values()].sort((left, right) =>
          left.task < right.task ? -1 : left.task > right.task ? 1 : 0,
        );
        const nextEtag = computeEvidenceEtag({
          binding,
          modelRevision,
          price: nextPrice,
          benchmarks: nextBenchmarks,
        });

        if (!mutation.dryRun) {
          if (mutation.action === 'import') {
            if (priceChanged && nextPrice) {
              await tx.query(
                `INSERT INTO self_service_jev_prices(
                   account_id, canonical_origin, base_path, upstream_model_id, source_id, revision,
                   currency, unit, input_rate, output_rate, observed_at_ms, expires_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,'USD','million_tokens',$7::numeric,$8::numeric,$9,$10)
                 ON CONFLICT (account_id, canonical_origin, base_path, upstream_model_id)
                 DO UPDATE SET
                   source_id=EXCLUDED.source_id, revision=EXCLUDED.revision,
                   currency=EXCLUDED.currency, unit=EXCLUDED.unit,
                   input_rate=EXCLUDED.input_rate, output_rate=EXCLUDED.output_rate,
                   observed_at_ms=EXCLUDED.observed_at_ms, expires_at_ms=EXCLUDED.expires_at_ms`,
                [
                  binding.accountId,
                  binding.canonicalOrigin,
                  binding.basePath,
                  binding.upstreamModelId,
                  nextPrice.sourceId,
                  nextPrice.revision,
                  nextPrice.inputRate,
                  nextPrice.outputRate,
                  nextPrice.observedAtMs,
                  nextPrice.expiresAtMs,
                ],
              );
            }
            for (const task of changedTasks) {
              const row = benchmarkMap.get(task);
              if (!row) continue;
              await tx.query(
                `INSERT INTO self_service_jev_benchmarks(
                   account_id, canonical_origin, base_path, upstream_model_id, source_id, revision,
                   task, tier, reviewed_at_ms, expires_at_ms)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                 ON CONFLICT (account_id, canonical_origin, base_path, upstream_model_id, task)
                 DO UPDATE SET
                   source_id=EXCLUDED.source_id, revision=EXCLUDED.revision,
                   tier=EXCLUDED.tier, reviewed_at_ms=EXCLUDED.reviewed_at_ms,
                   expires_at_ms=EXCLUDED.expires_at_ms`,
                [
                  binding.accountId,
                  binding.canonicalOrigin,
                  binding.basePath,
                  binding.upstreamModelId,
                  row.sourceId,
                  row.revision,
                  row.task,
                  row.tier,
                  row.reviewedAtMs,
                  row.expiresAtMs,
                ],
              );
            }
          } else {
            if (deletePrice) {
              await tx.query(
                `DELETE FROM self_service_jev_prices
                 WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3
                   AND upstream_model_id=$4`,
                [
                  binding.accountId,
                  binding.canonicalOrigin,
                  binding.basePath,
                  binding.upstreamModelId,
                ],
              );
            }
            if (deletedTasks.size > 0) {
              await tx.query(
                `DELETE FROM self_service_jev_benchmarks
                 WHERE account_id=$1 AND canonical_origin=$2 AND base_path=$3
                   AND upstream_model_id=$4 AND task = ANY($5::text[])`,
                [
                  binding.accountId,
                  binding.canonicalOrigin,
                  binding.basePath,
                  binding.upstreamModelId,
                  [...deletedTasks],
                ],
              );
            }
          }
        }
        await appendAudit(tx, nowMs, context, operation, mutation.modelId, 'allowed');
        return {
          status: 'ok' as const,
          body: {
            modelId: mutation.modelId,
            accountId: binding.accountId,
            canonicalOrigin: binding.canonicalOrigin,
            basePath: binding.basePath,
            upstreamModelId: binding.upstreamModelId,
            modelRevision,
            price: nextPrice ? projectPrice(nextPrice, nowMs) : null,
            benchmarks: nextBenchmarks.map((row) => projectBenchmark(row, nowMs)),
            etag: nextEtag,
            availability: { prices: 'available' as const, benchmarks: 'available' as const },
            dryRun: mutation.dryRun,
            action: mutation.action,
          },
        };
      });
    } catch {
      return { status: 'unavailable' };
    }
  }

  function mutationsInvalid(mutation: EvidenceWriteMutation): boolean {
    if (mutation.action === 'import') {
      if (!mutation.price && (!mutation.benchmarks || mutation.benchmarks.length === 0))
        return true;
      if (mutation.benchmarks && mutation.benchmarks.length > 4) return true;
      return mutation.benchmarks
        ? new Set(mutation.benchmarks.map((row) => row.task)).size !== mutation.benchmarks.length
        : false;
    }
    if (typeof mutation.price !== 'boolean' || !Array.isArray(mutation.tasks)) return true;
    if (!mutation.price && mutation.tasks.length === 0) return true;
    if (mutation.tasks.length > 4) return true;
    if (new Set(mutation.tasks).size !== mutation.tasks.length) return true;
    return mutation.tasks.some((task) => !isTask(task));
  }

  async function dispose(): Promise<void> {
    disposed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    pendingQuota.clear();
    if (flushing) await flushing.catch(() => {});
  }

  return {
    recordQuota,
    flushQuota,
    dispose,
    quotaCounters: () => ({ ...counters }),
    readModelEvidence,
    readQuotaObservations,
    readRuntimeEvidence,
    writeModelEvidence,
    auditEvidenceOutcome,
  };
}
