import {
  isModelHealthReasonCode,
  MODEL_HEALTH_STATUSES,
  type ModelHealthCooldownKind,
  type ModelHealthReasonCode,
  type ModelHealthStatus,
} from '../routing/model-health-policy.ts';
import type { PostgresConnection } from './postgres-connection.ts';

export type ModelHealthSource = 'runtime' | 'probe' | 'audit_backfill' | 'manual_reset';

export type ModelHealthQueryPort = Pick<PostgresConnection, 'query'>;

export interface ModelHealthRecord {
  readonly accountId: string;
  readonly modelId: string;
  readonly status: ModelHealthStatus;
  readonly cooldownKind: ModelHealthCooldownKind;
  readonly cooldownUntilMs: number | null;
  readonly httpStatus: number | null;
  readonly reasonCode: ModelHealthReasonCode | null;
  readonly consecutiveFailures: number;
  readonly lastCheckedAtMs: number;
  readonly lastOkAtMs: number | null;
  readonly lastSource: ModelHealthSource;
  readonly manualOverride: boolean;
  readonly latencyMs: number | null;
  readonly updatedAtMs: number;
}

export interface RecordHealthResultInput {
  readonly accountId: string;
  readonly modelId: string;
  readonly status: ModelHealthStatus;
  readonly cooldownKind: ModelHealthCooldownKind;
  readonly cooldownUntilMs: number | null;
  readonly httpStatus?: number | null | undefined;
  readonly reasonCode?: ModelHealthReasonCode | null | undefined;
  readonly checkedAtMs: number;
  readonly source: Exclude<ModelHealthSource, 'manual_reset'>;
  readonly latencyMs?: number | null | undefined;
  readonly recordHistory?: boolean | undefined;
}

export interface AuditSuccessRow {
  readonly modelAlias: string;
  readonly candidateId: string | null;
  readonly upstreamModelId: string | null;
  readonly lastSuccessAtMs: number;
  readonly successCount: number;
}

export interface VerifiedAuditModel extends AuditSuccessRow {
  readonly accountId: string | null;
  readonly modelId: string | null;
}

export interface LoadVerifiedModelsOptions {
  readonly nowMs: number;
  readonly sinceMs?: number | undefined;
  readonly limit?: number | undefined;
  readonly scanLimit?: number | undefined;
  /** When supplied, strict mode additionally requires matching routeVersion markers. */
  readonly routeVersion?: string | undefined;
  /** Optional current-alias filter applied before grouping. */
  readonly modelAlias?: string | undefined;
  /** Optional mapper from real gateway_audit_events fields to (accountId, modelId). */
  readonly resolveTarget?:
    | ((
        row: AuditSuccessRow,
      ) => { readonly accountId: string; readonly modelId: string } | undefined)
    | undefined;
}

export interface ModelHealthStore {
  recordHealthResult(input: RecordHealthResultInput): Promise<ModelHealthRecord>;
  getHealthMap(accountIds?: readonly string[]): Promise<ReadonlyMap<string, ModelHealthRecord>>;
  isCoolingDown(accountId: string, modelId: string, nowMs: number): Promise<boolean>;
  resetHealth(
    accountId: string,
    modelId: string,
    nowMs: number,
  ): Promise<ModelHealthRecord | undefined>;
  clearExpiredCooldowns(nowMs: number): Promise<number>;
  loadVerifiedModelsFromAudit(
    options: LoadVerifiedModelsOptions,
  ): Promise<readonly VerifiedAuditModel[]>;
}

const DEFAULT_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_AUDIT_LIMIT = 1_000;
const MAX_AUDIT_LIMIT = 10_000;
const DEFAULT_AUDIT_SCAN_LIMIT = 10_000;
const MAX_AUDIT_SCAN_LIMIT = 50_000;
const VALID_STATUSES = new Set<string>(MODEL_HEALTH_STATUSES);
const VALID_COOLDOWN_KINDS = new Set<string>(['none', 'short', 'long']);
const VALID_SOURCES = new Set<string>(['runtime', 'probe', 'audit_backfill', 'manual_reset']);

export function modelHealthKey(accountId: string, modelId: string): string {
  return `${accountId}\0${modelId}`;
}

function assertBoundedId(value: string, label: string): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) {
    throw new RangeError(`Invalid ${label}`);
  }
  return value;
}

function assertNonNegativeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Invalid ${label}`);
  }
  return value;
}

function parseNullableBigint(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new Error('Invalid integer column in model_health_state');
}

function parseNullableInt(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new Error('Invalid integer column in model_health_state');
}

function sanitizeReasonCode(value: string | null | undefined): ModelHealthReasonCode | null {
  if (value === null || value === undefined) return null;
  if (!isModelHealthReasonCode(value)) {
    throw new RangeError('Invalid reasonCode');
  }
  return value;
}

function mapHealthRow(raw: unknown): ModelHealthRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('Invalid model_health_state row');
  }
  const row = raw as Record<string, unknown>;
  const status = row.status;
  const cooldownKind = row.cooldown_kind;
  const lastSource = row.last_source;
  if (typeof status !== 'string' || !VALID_STATUSES.has(status)) {
    throw new Error('Invalid status in model_health_state');
  }
  if (typeof cooldownKind !== 'string' || !VALID_COOLDOWN_KINDS.has(cooldownKind)) {
    throw new Error('Invalid cooldown_kind in model_health_state');
  }
  if (typeof lastSource !== 'string' || !VALID_SOURCES.has(lastSource)) {
    throw new Error('Invalid last_source in model_health_state');
  }
  const consecutiveFailures = parseNullableInt(row.consecutive_failures) ?? 0;
  const lastCheckedAtMs = parseNullableBigint(row.last_checked_at_ms);
  const updatedAtMs = parseNullableBigint(row.updated_at_ms);
  if (lastCheckedAtMs === null || updatedAtMs === null) {
    throw new Error('Missing timestamp in model_health_state');
  }
  const reasonCodeRaw = row.reason_code;
  if (
    reasonCodeRaw !== null &&
    reasonCodeRaw !== undefined &&
    !isModelHealthReasonCode(reasonCodeRaw)
  ) {
    throw new Error('Invalid reason_code in model_health_state');
  }
  return Object.freeze({
    accountId: String(row.account_id),
    modelId: String(row.model_id),
    status: status as ModelHealthStatus,
    cooldownKind: cooldownKind as ModelHealthCooldownKind,
    cooldownUntilMs: parseNullableBigint(row.cooldown_until_ms),
    httpStatus: parseNullableInt(row.http_status),
    reasonCode: reasonCodeRaw === null || reasonCodeRaw === undefined ? null : reasonCodeRaw,
    consecutiveFailures,
    lastCheckedAtMs,
    lastOkAtMs: parseNullableBigint(row.last_ok_at_ms),
    lastSource: lastSource as ModelHealthSource,
    manualOverride: row.manual_override === true,
    latencyMs: parseNullableInt(row.latency_ms),
    updatedAtMs,
  });
}

function clampBoundedInt(value: number | undefined, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return fallback;
  return Math.min(max, Math.floor(value));
}

const SELECT_COLUMNS = `
  account_id,
  model_id,
  status,
  cooldown_kind,
  cooldown_until_ms::text AS cooldown_until_ms,
  http_status,
  reason_code,
  consecutive_failures,
  last_checked_at_ms::text AS last_checked_at_ms,
  last_ok_at_ms::text AS last_ok_at_ms,
  last_source,
  manual_override,
  latency_ms,
  updated_at_ms::text AS updated_at_ms
`;

/**
 * PostgreSQL-backed store for Layer 1 health/cooldown state, optional probe history,
 * and Layer 3 bounded read-only verification over `gateway_audit_events`.
 */
export function createModelHealthStore(connection: ModelHealthQueryPort): ModelHealthStore {
  return {
    async recordHealthResult(input) {
      const accountId = assertBoundedId(input.accountId, 'accountId');
      const modelId = assertBoundedId(input.modelId, 'modelId');
      const checkedAtMs = assertNonNegativeInt(input.checkedAtMs, 'checkedAtMs');
      if (!VALID_STATUSES.has(input.status)) throw new RangeError('Invalid status');
      if (!VALID_COOLDOWN_KINDS.has(input.cooldownKind)) {
        throw new RangeError('Invalid cooldownKind');
      }
      const isOk = input.status === 'ok';
      const cooldownKind: ModelHealthCooldownKind = isOk ? 'none' : input.cooldownKind;
      const cooldownUntilMs =
        cooldownKind === 'none'
          ? null
          : input.cooldownUntilMs === null
            ? null
            : assertNonNegativeInt(input.cooldownUntilMs, 'cooldownUntilMs');
      if (cooldownKind !== 'none' && cooldownUntilMs === null) {
        throw new RangeError('cooldownUntilMs is required when cooldownKind is active');
      }
      const httpStatus =
        input.httpStatus === null || input.httpStatus === undefined
          ? null
          : Number.isSafeInteger(input.httpStatus) &&
              input.httpStatus >= 100 &&
              input.httpStatus <= 599
            ? input.httpStatus
            : null;
      const reasonCode = sanitizeReasonCode(input.reasonCode);
      const latencyMs =
        input.latencyMs === null || input.latencyMs === undefined
          ? null
          : assertNonNegativeInt(input.latencyMs, 'latencyMs');

      // Atomically preserve newer observations and manual resets:
      // - Strictly newer last_checked_at_ms always wins.
      // - Strictly older last_checked_at_ms is ignored.
      // - Exact timestamp ties: manual_reset > live runtime/probe > audit_backfill;
      //   within live observations, non-ok failure wins over ok.
      // - When the guarded upsert returns 0 rows (stale write after a concurrent READ COMMITTED
      //   winner), execute a fresh separate SELECT statement so it reads a post-commit snapshot.
      const maxAttempts = 2;
      let row: unknown;
      let applied = false;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const result = await connection.query(
          `INSERT INTO model_health_state (
             account_id,
             model_id,
             status,
             cooldown_kind,
             cooldown_until_ms,
             http_status,
             reason_code,
             consecutive_failures,
             last_checked_at_ms,
             last_ok_at_ms,
             last_source,
             manual_override,
             latency_ms,
             updated_at_ms
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, false, $12, $9)
           ON CONFLICT (account_id, model_id) DO UPDATE SET
             status = EXCLUDED.status,
             cooldown_kind = EXCLUDED.cooldown_kind,
             cooldown_until_ms = EXCLUDED.cooldown_until_ms,
             http_status = EXCLUDED.http_status,
             reason_code = EXCLUDED.reason_code,
             consecutive_failures = CASE
               WHEN EXCLUDED.status = 'ok' THEN 0
               WHEN model_health_state.cooldown_kind = 'long'
                 AND EXCLUDED.cooldown_kind = 'short' THEN 1
               ELSE model_health_state.consecutive_failures + 1
             END,
             last_checked_at_ms = EXCLUDED.last_checked_at_ms,
             last_ok_at_ms = COALESCE(EXCLUDED.last_ok_at_ms, model_health_state.last_ok_at_ms),
             last_source = EXCLUDED.last_source,
             manual_override = false,
             latency_ms = EXCLUDED.latency_ms,
             updated_at_ms = EXCLUDED.updated_at_ms
           WHERE (
             EXCLUDED.last_checked_at_ms > model_health_state.last_checked_at_ms
             OR (
               EXCLUDED.last_checked_at_ms = model_health_state.last_checked_at_ms
               AND model_health_state.last_source <> 'manual_reset'
               AND (
                 (
                   model_health_state.last_source = 'audit_backfill'
                   AND EXCLUDED.last_source IN ('runtime', 'probe')
                 )
                 OR (
                   model_health_state.status = 'ok'
                   AND EXCLUDED.status <> 'ok'
                   AND EXCLUDED.last_source IN ('runtime', 'probe')
                 )
               )
             )
           )
           RETURNING ${SELECT_COLUMNS}`,
          [
            accountId,
            modelId,
            input.status,
            cooldownKind,
            cooldownUntilMs,
            httpStatus,
            reasonCode,
            isOk ? 0 : 1,
            checkedAtMs,
            isOk ? checkedAtMs : null,
            input.source,
            latencyMs,
          ],
        );

        if (result.rows[0]) {
          row = result.rows[0];
          applied = true;
          break;
        }

        // Fresh separate SELECT reads a new READ COMMITTED snapshot after the winning commit.
        const retained = await connection.query(
          `SELECT ${SELECT_COLUMNS}
           FROM model_health_state
           WHERE account_id = $1
             AND model_id = $2`,
          [accountId, modelId],
        );
        if (retained.rows[0]) {
          row = retained.rows[0];
          applied = false;
          break;
        }
      }
      if (!row) throw new Error('model_health_state upsert returned no row');

      if (input.recordHistory === true && applied) {
        await connection.query(
          `INSERT INTO model_health_probe_events (
             account_id,
             model_id,
             probed_at_ms,
             status,
             http_status,
             reason_code,
             latency_ms,
             cooldown_kind,
             cooldown_until_ms
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            accountId,
            modelId,
            checkedAtMs,
            input.status,
            httpStatus,
            reasonCode,
            latencyMs,
            cooldownKind,
            cooldownUntilMs,
          ],
        );
      }

      return mapHealthRow(row);
    },

    async getHealthMap(accountIds) {
      const map = new Map<string, ModelHealthRecord>();
      if (accountIds !== undefined && accountIds.length === 0) {
        return map;
      }
      const result =
        accountIds === undefined
          ? await connection.query(`SELECT ${SELECT_COLUMNS} FROM model_health_state`, [])
          : await connection.query(
              `SELECT ${SELECT_COLUMNS}
               FROM model_health_state
               WHERE account_id = ANY($1::text[])`,
              [accountIds.map((id) => assertBoundedId(id, 'accountId'))],
            );
      for (const raw of result.rows) {
        const record = mapHealthRow(raw);
        map.set(modelHealthKey(record.accountId, record.modelId), record);
      }
      return map;
    },

    async isCoolingDown(accountId, modelId, nowMs) {
      const safeAccount = assertBoundedId(accountId, 'accountId');
      const safeModel = assertBoundedId(modelId, 'modelId');
      const safeNow = assertNonNegativeInt(nowMs, 'nowMs');
      const result = await connection.query(
        `SELECT 1
         FROM model_health_state
         WHERE account_id = $1
           AND model_id = $2
           AND cooldown_until_ms IS NOT NULL
           AND cooldown_until_ms > $3
         LIMIT 1`,
        [safeAccount, safeModel, safeNow],
      );
      return result.rows.length > 0;
    },

    async resetHealth(accountId, modelId, nowMs) {
      const safeAccount = assertBoundedId(accountId, 'accountId');
      const safeModel = assertBoundedId(modelId, 'modelId');
      const safeNow = assertNonNegativeInt(nowMs, 'nowMs');
      const result = await connection.query(
        `UPDATE model_health_state
         SET status = 'unverified',
             cooldown_kind = 'none',
             cooldown_until_ms = NULL,
             http_status = NULL,
             reason_code = 'manual_reset',
             consecutive_failures = 0,
             last_checked_at_ms = $3,
             last_source = 'manual_reset',
             manual_override = true,
             updated_at_ms = $3
         WHERE account_id = $1
           AND model_id = $2
           AND last_checked_at_ms <= $3
         RETURNING ${SELECT_COLUMNS}`,
        [safeAccount, safeModel, safeNow],
      );
      if (result.rows[0]) return mapHealthRow(result.rows[0]);
      // Fresh separate SELECT reads the post-commit snapshot under READ COMMITTED.
      const retained = await connection.query(
        `SELECT ${SELECT_COLUMNS}
         FROM model_health_state
         WHERE account_id = $1
           AND model_id = $2`,
        [safeAccount, safeModel],
      );
      const row = retained.rows[0];
      return row ? mapHealthRow(row) : undefined;
    },

    async clearExpiredCooldowns(nowMs) {
      const safeNow = assertNonNegativeInt(nowMs, 'nowMs');
      const result = await connection.query(
        `UPDATE model_health_state
         SET cooldown_kind = 'none',
             cooldown_until_ms = NULL,
             updated_at_ms = $1
         WHERE cooldown_until_ms IS NOT NULL
           AND cooldown_until_ms <= $1
         RETURNING account_id`,
        [safeNow],
      );
      return result.rows.length;
    },

    async loadVerifiedModelsFromAudit(options) {
      const nowMs = assertNonNegativeInt(options.nowMs, 'nowMs');
      const sinceMs = assertNonNegativeInt(
        options.sinceMs ?? Math.max(0, nowMs - DEFAULT_LOOKBACK_MS),
        'sinceMs',
      );
      if (sinceMs > nowMs) return [];
      const limit = clampBoundedInt(options.limit, DEFAULT_AUDIT_LIMIT, MAX_AUDIT_LIMIT);
      const scanLimit = clampBoundedInt(
        options.scanLimit,
        DEFAULT_AUDIT_SCAN_LIMIT,
        MAX_AUDIT_SCAN_LIMIT,
      );

      // Strict verified-200 mode: numeric details.httpStatus = 200, optional current
      // routeVersion/alias filters, and marked candidate/upstream identities only.
      // Note: `scanLimit` bounds aggregation input rows, not physical table pages scanned,
      // unless the optional partial index `gateway_audit_succeeded_time_idx` documented in
      // contracts/sql/model-health.sql is installed on `gateway_audit_events`.
      const routeVersion = options.routeVersion;
      if (routeVersion !== undefined) assertBoundedId(routeVersion, 'routeVersion');
      const modelAlias = options.modelAlias;
      if (modelAlias !== undefined) assertBoundedId(modelAlias, 'modelAlias');
      const result = await connection.query(
        `WITH recent_successes AS (
           SELECT
             event_id,
             occurred_at_ms,
             details->>'modelAlias' AS model_alias,
             details->>'candidateId' AS candidate_id,
             details->>'upstreamModelId' AS upstream_model_id
           FROM gateway_audit_events
           WHERE kind IN ('attempt', 'delegated-attempt')
             AND details->>'outcome' = 'succeeded'
             AND details -> 'httpStatus' = '200'::jsonb
             AND ($5::text IS NULL OR details->>'routeVersion' = $5::text)
             AND ($6::text IS NULL OR details->>'modelAlias' = $6::text)
             AND (details->>'candidateId' IS NOT NULL OR details->>'upstreamModelId' IS NOT NULL)
             AND occurred_at_ms >= $1::bigint
             AND occurred_at_ms <= $2::bigint
             AND details->>'modelAlias' IS NOT NULL
           ORDER BY occurred_at_ms DESC, event_id DESC
           LIMIT $3::integer
         )
         SELECT
           model_alias,
           candidate_id,
           upstream_model_id,
           MAX(occurred_at_ms)::text AS last_success_at_ms,
           COUNT(*)::text AS success_count
         FROM recent_successes
         GROUP BY model_alias, candidate_id, upstream_model_id
         ORDER BY MAX(occurred_at_ms) DESC,
                  model_alias ASC,
                  COALESCE(candidate_id, '') ASC,
                  COALESCE(upstream_model_id, '') ASC
         LIMIT $4::integer`,
        [sinceMs, nowMs, scanLimit, limit, routeVersion ?? null, modelAlias ?? null],
      );

      const out: VerifiedAuditModel[] = [];
      for (const raw of result.rows) {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
        const row = raw as Record<string, unknown>;
        if (typeof row.model_alias !== 'string') continue;
        const lastSuccessAtMs = parseNullableBigint(row.last_success_at_ms);
        const successCount = parseNullableInt(row.success_count);
        if (lastSuccessAtMs === null || successCount === null) continue;
        const base: AuditSuccessRow = {
          modelAlias: row.model_alias,
          candidateId: typeof row.candidate_id === 'string' ? row.candidate_id : null,
          upstreamModelId: typeof row.upstream_model_id === 'string' ? row.upstream_model_id : null,
          lastSuccessAtMs,
          successCount,
        };
        const mapped = options.resolveTarget?.(base);
        out.push(
          Object.freeze({
            ...base,
            accountId: mapped?.accountId ?? null,
            modelId: mapped?.modelId ?? null,
          }),
        );
      }
      return out;
    },
  };
}
