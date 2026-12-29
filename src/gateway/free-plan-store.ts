import { type ModelPriceClass, UPSTREAM_MODEL_ID } from '../providers/model-catalog-response.ts';

export type FreePlanStatus = 'ready' | 'unprovisioned' | 'select-only' | 'unavailable';
export type FreePlanEligibility = 'eligible' | 'excluded' | 'unavailable';

export interface FreePlanOverride {
  readonly accountId: string;
  readonly enabled: boolean;
}

export interface FreePlanSnapshot {
  readonly status: FreePlanStatus;
  readonly revision: number;
  readonly defaultOn: boolean;
  readonly overrides: readonly FreePlanOverride[];
}

export interface FreePlanQueryClient {
  query(sql: string, params: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

export type FreePlanStoreErrorCode =
  | 'unprovisioned'
  | 'select-only'
  | 'unavailable'
  | 'conflict'
  | 'invalid'
  | 'account-not-found';

export class FreePlanStoreError extends Error {
  readonly code: FreePlanStoreErrorCode;
  readonly status: 400 | 404 | 409 | 503;

  constructor(code: FreePlanStoreErrorCode) {
    super('Free-plan store unavailable');
    this.name = 'FreePlanStoreError';
    this.code = code;
    this.status =
      code === 'invalid'
        ? 400
        : code === 'account-not-found'
          ? 404
          : code === 'conflict'
            ? 409
            : 503;
  }
}

export interface FreePlanAuditMetadata {
  readonly operation: 'free-plan:global' | 'free-plan:override';
  readonly resourceId: string | null;
  readonly accountId: string | null;
  readonly previousRevision: number;
  readonly revision: number;
  readonly defaultOn?: boolean;
  readonly enabled?: boolean | null;
}

export interface SaveFreePlanGlobalInput {
  readonly expectedRevision: number;
  readonly defaultOn: boolean;
  readonly now: number;
  readonly audit?: (metadata: FreePlanAuditMetadata) => Promise<void> | void;
}

export interface SaveFreePlanOverrideInput {
  readonly expectedRevision: number;
  readonly accountId: string;
  readonly enabled: boolean | null;
  readonly now: number;
  readonly audit?: (metadata: FreePlanAuditMetadata) => Promise<void> | void;
}

export interface ObservedModelPrice {
  readonly upstreamModelId: string;
  readonly priceClass: ModelPriceClass;
}

const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const REVISION_TEXT = /^(?:0|[1-9][0-9]*)$/u;
const MAX_SAFE_REVISION = Number.MAX_SAFE_INTEGER;

const EMPTY_SNAPSHOT: Omit<FreePlanSnapshot, 'status'> = {
  revision: 0,
  defaultOn: false,
  overrides: [],
};

/** Per-account override wins over the global default; null/undefined falls back to global. */
export function effectiveFreePlan(
  globalDefaultOn: boolean,
  override: boolean | null | undefined,
): boolean {
  return override ?? globalDefaultOn;
}

/** Billing tiers eligible for Free-plan requests; missing/corrupt tiers fail closed. */
export function accountFreePlanEligibility(billingTier: unknown): FreePlanEligibility {
  if (billingTier === 'free' || billingTier === 'account') return 'eligible';
  if (billingTier === 'payg' || billingTier === 'capped') return 'excluded';
  return 'unavailable';
}

/** Missing historical row ('unknown' or absent) is allowed; explicit paid is excluded. */
export function modelFreePlanEligibility(priceClass: unknown): FreePlanEligibility {
  if (priceClass === 'free' || priceClass === 'unknown' || priceClass === undefined)
    return 'eligible';
  if (priceClass === 'paid') return 'excluded';
  return 'unavailable';
}

/** Combines account tier and model price class; quota never promotes an excluded tier. */
export function freePlanEligibility(
  billingTier: unknown,
  priceClass: unknown,
): FreePlanEligibility {
  const account = accountFreePlanEligibility(billingTier);
  if (account !== 'eligible') return account;
  return modelFreePlanEligibility(priceClass);
}

function emptySnapshot(status: FreePlanStatus): FreePlanSnapshot {
  return { status, ...EMPTY_SNAPSHOT };
}

function assertSafeNonNegative(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new FreePlanStoreError('invalid');
  if (label === 'expectedRevision' && value > MAX_SAFE_REVISION)
    throw new FreePlanStoreError('invalid');
  return value;
}

function parseRevision(value: unknown): number {
  const text =
    typeof value === 'number'
      ? Number.isSafeInteger(value) && value >= 0
        ? String(value)
        : ''
      : typeof value === 'string'
        ? value
        : '';
  if (!REVISION_TEXT.test(text)) throw new Error('Invalid free-plan revision');
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed)) throw new Error('Invalid free-plan revision');
  return parsed;
}

function parseFlag(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`Invalid free-plan ${label}`);
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid free-plan row');
  return value as Record<string, unknown>;
}

interface ProbeResult {
  readonly status: FreePlanStatus;
}

// ON CONFLICT can also infer a matching unique key in a different column order.
const IMMEDIATE_PRIMARY_KEY = `p.contype='p' AND NOT p.condeferrable
        AND NOT EXISTS (SELECT 1 FROM pg_constraint u
          WHERE u.conrelid=p.conrelid AND u.contype='u' AND u.condeferrable
            AND u.conkey @> p.conkey AND u.conkey <@ p.conkey)`;

const PROBE_SQL = `SELECT
  to_regclass('self_service_free_plan') IS NOT NULL AS plan_present,
  to_regclass('self_service_free_plan_override') IS NOT NULL AS override_present,
  to_regclass('self_service_model_price') IS NOT NULL AS price_present,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_free_plan') AND attnum>0 AND NOT attisdropped)
  ELSE 0 END AS plan_total_cols,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_free_plan') AND attnum>0 AND NOT attisdropped
       AND (attname, atttypid) IN (
         ('id','integer'::regtype), ('default_on','boolean'::regtype),
         ('revision','bigint'::regtype), ('updated_at_ms','bigint'::regtype)))
  ELSE 0 END AS plan_cols,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_free_plan_override') AND attnum>0 AND NOT attisdropped)
  ELSE 0 END AS override_total_cols,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_free_plan_override') AND attnum>0 AND NOT attisdropped
       AND (attname, atttypid) IN (
         ('account_id','text'::regtype), ('enabled','boolean'::regtype),
         ('updated_at_ms','bigint'::regtype)))
  ELSE 0 END AS override_cols,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_model_price') AND attnum>0 AND NOT attisdropped)
  ELSE 0 END AS price_total_cols,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    (SELECT count(*)::int FROM pg_attribute
     WHERE attrelid=to_regclass('self_service_model_price') AND attnum>0 AND NOT attisdropped
       AND (attname, atttypid) IN (
         ('account_id','text'::regtype), ('upstream_model_id','text'::regtype),
         ('price_class','text'::regtype), ('observed_at_ms','bigint'::regtype)))
  ELSE 0 END AS price_cols,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    EXISTS (SELECT 1 FROM pg_constraint f
      WHERE f.conrelid=to_regclass('self_service_free_plan_override')
        AND f.contype='f' AND f.convalidated AND f.confdeltype='c'
        AND f.confrelid=to_regclass('management_provider_accounts')
        AND f.conkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=f.conrelid AND attname='account_id')]::smallint[]
        AND f.confkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=f.confrelid AND attname='account_id')]::smallint[])
  ELSE false END AS override_fk,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    EXISTS (SELECT 1 FROM pg_constraint f
      WHERE f.conrelid=to_regclass('self_service_model_price')
        AND f.contype='f' AND f.convalidated AND f.confdeltype='c'
        AND f.confrelid=to_regclass('management_provider_accounts')
        AND f.conkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=f.conrelid AND attname='account_id')]::smallint[]
        AND f.confkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=f.confrelid AND attname='account_id')]::smallint[])
  ELSE false END AS price_fk,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    EXISTS (SELECT 1 FROM pg_constraint p
      WHERE p.conrelid=to_regclass('self_service_free_plan')
        AND ${IMMEDIATE_PRIMARY_KEY}
        AND p.conkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=p.conrelid AND attname='id')]::smallint[])
  ELSE false END AS plan_pk,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    EXISTS (SELECT 1 FROM pg_constraint p
      WHERE p.conrelid=to_regclass('self_service_free_plan_override')
        AND ${IMMEDIATE_PRIMARY_KEY}
        AND p.conkey=ARRAY[(SELECT attnum FROM pg_attribute
          WHERE attrelid=p.conrelid AND attname='account_id')]::smallint[])
  ELSE false END AS override_pk,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    EXISTS (SELECT 1 FROM pg_constraint p
      WHERE p.conrelid=to_regclass('self_service_model_price')
        AND ${IMMEDIATE_PRIMARY_KEY}
        AND p.conkey=ARRAY[
          (SELECT attnum FROM pg_attribute
            WHERE attrelid=p.conrelid AND attname='account_id'),
          (SELECT attnum FROM pg_attribute
            WHERE attrelid=p.conrelid AND attname='upstream_model_id')
        ]::smallint[])
  ELSE false END AS price_pk,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    (SELECT bool_and(c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity)
     FROM pg_class c WHERE c.oid=to_regclass('self_service_free_plan'))
  ELSE false END AS plan_shape,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    (SELECT bool_and(c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity)
     FROM pg_class c WHERE c.oid=to_regclass('self_service_free_plan_override'))
  ELSE false END AS override_shape,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    (SELECT bool_and(c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity)
     FROM pg_class c WHERE c.oid=to_regclass('self_service_model_price'))
  ELSE false END AS price_shape,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan','SELECT') ELSE false END AS plan_select,
  CASE WHEN to_regclass('self_service_free_plan') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan','UPDATE') ELSE false END AS plan_update,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan_override','SELECT') ELSE false END AS override_select,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan_override','INSERT') ELSE false END AS override_insert,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan_override','UPDATE') ELSE false END AS override_update,
  CASE WHEN to_regclass('self_service_free_plan_override') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_free_plan_override','DELETE') ELSE false END AS override_delete,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_model_price','SELECT') ELSE false END AS price_select,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_model_price','INSERT') ELSE false END AS price_insert,
  CASE WHEN to_regclass('self_service_model_price') IS NOT NULL THEN
    has_table_privilege(current_user,'self_service_model_price','UPDATE') ELSE false END AS price_update`;

async function probe(client: FreePlanQueryClient): Promise<ProbeResult> {
  try {
    const result = await client.query(PROBE_SQL, []);
    const row = asRecord(result.rows[0]);
    const present = [row.plan_present, row.override_present, row.price_present];
    if (present.every((value) => value === false)) return { status: 'unprovisioned' };
    if (!present.every((value) => value === true)) return { status: 'unavailable' };
    const schemaSafe =
      row.plan_shape === true &&
      row.override_shape === true &&
      row.price_shape === true &&
      row.plan_total_cols === 4 &&
      row.plan_cols === 4 &&
      row.override_total_cols === 3 &&
      row.override_cols === 3 &&
      row.price_total_cols === 4 &&
      row.price_cols === 4 &&
      row.override_fk === true &&
      row.price_fk === true &&
      row.plan_pk === true &&
      row.override_pk === true &&
      row.price_pk === true;
    if (!schemaSafe) return { status: 'unavailable' };
    const canSelect =
      row.plan_select === true && row.override_select === true && row.price_select === true;
    if (!canSelect) return { status: 'unavailable' };
    const canWrite =
      row.plan_update === true &&
      row.override_insert === true &&
      row.override_update === true &&
      row.override_delete === true &&
      row.price_insert === true &&
      row.price_update === true;
    return { status: canWrite ? 'ready' : 'select-only' };
  } catch {
    return { status: 'unavailable' };
  }
}

async function readState(
  client: FreePlanQueryClient,
  status: Exclude<FreePlanStatus, 'unprovisioned' | 'unavailable'>,
): Promise<FreePlanSnapshot> {
  // One statement reads the singleton and overrides from one MVCC snapshot so a
  // concurrent override commit can never be paired with a stale revision.
  const plan = await client.query(
    `SELECT p.default_on, p.revision::text AS revision,
       COALESCE((
         SELECT jsonb_agg(
           jsonb_build_object('account_id', o.account_id, 'enabled', o.enabled)
           ORDER BY o.account_id
         )
         FROM self_service_free_plan_override o
       ), '[]'::jsonb) AS overrides
     FROM self_service_free_plan p
     WHERE p.id=1`,
    [],
  );
  if (plan.rows.length !== 1) throw new Error('Missing free-plan singleton');
  const planRow = asRecord(plan.rows[0]);
  const defaultOn = parseFlag(planRow.default_on, 'default_on');
  const revision = parseRevision(planRow.revision);
  const rawOverrides =
    typeof planRow.overrides === 'string'
      ? (JSON.parse(planRow.overrides) as unknown)
      : planRow.overrides;
  if (!Array.isArray(rawOverrides)) throw new Error('Invalid free-plan overrides');
  const overrides = rawOverrides.map((value) => {
    const row = asRecord(value);
    const accountId = row.account_id;
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId))
      throw new Error('Invalid free-plan override account');
    return { accountId, enabled: parseFlag(row.enabled, 'override enabled') };
  });
  return { status, revision, defaultOn, overrides };
}

export async function readFreePlan(client: FreePlanQueryClient): Promise<FreePlanSnapshot> {
  const result = await probe(client);
  if (result.status === 'unprovisioned' || result.status === 'unavailable')
    return emptySnapshot(result.status);
  try {
    return await readState(client, result.status);
  } catch {
    return emptySnapshot('unavailable');
  }
}

async function requireReady(client: FreePlanQueryClient): Promise<void> {
  const result = await probe(client);
  if (result.status === 'ready') return;
  throw new FreePlanStoreError(result.status);
}

async function readReadySnapshot(
  client: FreePlanQueryClient,
  status: Extract<FreePlanStatus, 'ready' | 'select-only'> = 'ready',
): Promise<FreePlanSnapshot> {
  try {
    return await readState(client, status);
  } catch {
    throw new FreePlanStoreError('unavailable');
  }
}

async function lockSingleton(
  client: FreePlanQueryClient,
): Promise<{ readonly revision: number; readonly defaultOn: boolean }> {
  const result = await client.query(
    'SELECT default_on, revision::text AS revision FROM self_service_free_plan WHERE id=1 FOR UPDATE',
    [],
  );
  if (result.rows.length !== 1) throw new FreePlanStoreError('unavailable');
  try {
    const row = asRecord(result.rows[0]);
    return {
      revision: parseRevision(row.revision),
      defaultOn: parseFlag(row.default_on, 'default_on'),
    };
  } catch {
    throw new FreePlanStoreError('unavailable');
  }
}

async function bumpRevision(
  client: FreePlanQueryClient,
  expectedRevision: number,
  nextDefaultOn: boolean,
  now: number,
): Promise<number> {
  const updated = await client.query(
    `UPDATE self_service_free_plan
     SET default_on=$1, revision=revision+1, updated_at_ms=GREATEST($2::bigint, updated_at_ms)
     WHERE id=1 AND revision=$3::bigint
     RETURNING revision::text AS revision`,
    [nextDefaultOn, String(now), String(expectedRevision)],
  );
  if (updated.rows.length !== 1) throw new FreePlanStoreError('conflict');
  try {
    return parseRevision(asRecord(updated.rows[0]).revision);
  } catch {
    throw new FreePlanStoreError('unavailable');
  }
}

export async function saveFreePlanGlobal(
  client: FreePlanQueryClient,
  input: SaveFreePlanGlobalInput,
): Promise<FreePlanSnapshot> {
  const expectedRevision = assertSafeNonNegative(input.expectedRevision, 'expectedRevision');
  if (typeof input.defaultOn !== 'boolean') throw new FreePlanStoreError('invalid');
  const now = assertSafeNonNegative(input.now, 'now');
  await requireReady(client);
  const current = await lockSingleton(client);
  if (current.revision !== expectedRevision) throw new FreePlanStoreError('conflict');
  const revision = await bumpRevision(client, expectedRevision, input.defaultOn, now);
  const snapshot = await readReadySnapshot(client);
  await input.audit?.({
    operation: 'free-plan:global',
    resourceId: null,
    accountId: null,
    previousRevision: expectedRevision,
    revision,
    defaultOn: input.defaultOn,
  });
  return snapshot;
}

export async function saveFreePlanOverride(
  client: FreePlanQueryClient,
  input: SaveFreePlanOverrideInput,
): Promise<FreePlanSnapshot> {
  const expectedRevision = assertSafeNonNegative(input.expectedRevision, 'expectedRevision');
  if (typeof input.accountId !== 'string' || !ACCOUNT_ID.test(input.accountId))
    throw new FreePlanStoreError('invalid');
  if (input.enabled !== null && typeof input.enabled !== 'boolean')
    throw new FreePlanStoreError('invalid');
  const now = assertSafeNonNegative(input.now, 'now');
  await requireReady(client);
  const current = await lockSingleton(client);
  if (current.revision !== expectedRevision) throw new FreePlanStoreError('conflict');
  const account = await client.query(
    'SELECT account_id FROM management_provider_accounts WHERE account_id=$1',
    [input.accountId],
  );
  if (account.rows.length !== 1) throw new FreePlanStoreError('account-not-found');
  if (input.enabled === null) {
    await client.query('DELETE FROM self_service_free_plan_override WHERE account_id=$1', [
      input.accountId,
    ]);
  } else {
    await client.query(
      `INSERT INTO self_service_free_plan_override(account_id, enabled, updated_at_ms)
       VALUES($1, $2, $3::bigint)
       ON CONFLICT(account_id) DO UPDATE SET
         enabled=EXCLUDED.enabled, updated_at_ms=EXCLUDED.updated_at_ms`,
      [input.accountId, input.enabled, String(now)],
    );
  }
  const revision = await bumpRevision(client, expectedRevision, current.defaultOn, now);
  const snapshot = await readReadySnapshot(client);
  await input.audit?.({
    operation: 'free-plan:override',
    resourceId: input.accountId,
    accountId: input.accountId,
    previousRevision: expectedRevision,
    revision,
    enabled: input.enabled,
  });
  return snapshot;
}

/** Persist observed model price classes; explicit paid wins duplicate conflicts in a batch. */
export async function persistModelPrices(
  client: FreePlanQueryClient,
  accountId: string,
  observations: readonly ObservedModelPrice[],
  observedAtMs: number,
): Promise<{ readonly persisted: number }> {
  if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId))
    throw new FreePlanStoreError('invalid');
  const observed = assertSafeNonNegative(observedAtMs, 'observedAtMs');
  if (!Array.isArray(observations) || observations.length > 8192)
    throw new FreePlanStoreError('invalid');
  const merged = new Map<string, ModelPriceClass>();
  for (const observation of observations) {
    if (
      typeof observation !== 'object' ||
      observation === null ||
      typeof observation.upstreamModelId !== 'string' ||
      !UPSTREAM_MODEL_ID.test(observation.upstreamModelId)
    )
      throw new FreePlanStoreError('invalid');
    const priceClass = observation.priceClass;
    if (priceClass !== 'free' && priceClass !== 'paid' && priceClass !== 'unknown')
      throw new FreePlanStoreError('invalid');
    const previous = merged.get(observation.upstreamModelId);
    merged.set(
      observation.upstreamModelId,
      previous === undefined
        ? priceClass
        : previous === 'paid' || priceClass === 'paid'
          ? 'paid'
          : previous === 'unknown' || priceClass === 'unknown'
            ? 'unknown'
            : 'free',
    );
  }
  if (!merged.size) return { persisted: 0 };
  await requireReady(client);
  const account = await client.query(
    'SELECT account_id FROM management_provider_accounts WHERE account_id=$1',
    [accountId],
  );
  if (account.rows.length !== 1) throw new FreePlanStoreError('account-not-found');
  const rows = [...merged.entries()]
    .map(([upstreamModelId, priceClass]) => ({ upstreamModelId, priceClass }))
    .sort((left, right) =>
      left.upstreamModelId < right.upstreamModelId
        ? -1
        : left.upstreamModelId > right.upstreamModelId
          ? 1
          : 0,
    );
  const written = await client.query(
    `INSERT INTO self_service_model_price(
       account_id, upstream_model_id, price_class, observed_at_ms
     )
     SELECT $1, item->>'upstreamModelId', item->>'priceClass', $2::bigint
     FROM jsonb_array_elements($3::jsonb) AS item
     ON CONFLICT(account_id, upstream_model_id) DO UPDATE SET
       price_class=EXCLUDED.price_class,
       observed_at_ms=EXCLUDED.observed_at_ms
     WHERE self_service_model_price.observed_at_ms <= EXCLUDED.observed_at_ms
       AND (
         self_service_model_price.price_class <> 'paid'
         OR EXCLUDED.price_class = 'paid'
       )
     RETURNING 1`,
    [accountId, String(observed), JSON.stringify(rows)],
  );
  return { persisted: written.rows.length };
}
