import { z } from 'zod';
import {
  createJevSelectionEvidenceStore,
  type EvidenceTask,
  type EvidenceWriteMutation,
  type JevQuotaObservation,
  MAX_SAFE_EVIDENCE_INTEGER,
  type ModelEvidenceReadResult,
  type ModelEvidenceWriteResult,
  type NormalizedBenchmarkInput,
  type NormalizedPriceInput,
  PRICE_RATE_PATTERN,
} from '../storage/jev-selection-evidence.ts';
import type { MigrationConnection } from '../storage/postgres-migrations.ts';
import type { ProviderAccountAuditContext } from './builtin-management-provider-accounts.ts';

const modelIdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u);
const accountIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);
const etagSchema = z.string().regex(/^[0-9a-f]{64}$/u);
const sourceIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u);
const revisionSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u);
const timestampSchema = z.number().int().min(0).max(MAX_SAFE_EVIDENCE_INTEGER);
const priceRateSchema = z.string().regex(PRICE_RATE_PATTERN);
const taskSchema = z.enum(['chat', 'code', 'vision', 'reasoning']);
const tierSchema = z.enum(['low', 'mid', 'high']);

const priceInputSchema = z.strictObject({
  sourceId: sourceIdSchema,
  revision: revisionSchema,
  currency: z.literal('USD').optional(),
  unit: z.literal('million_tokens').optional(),
  inputRate: priceRateSchema,
  outputRate: priceRateSchema,
  observedAtMs: timestampSchema,
  expiresAtMs: timestampSchema,
});

const benchmarkInputSchema = z.strictObject({
  sourceId: sourceIdSchema,
  revision: revisionSchema,
  task: taskSchema,
  tier: tierSchema,
  reviewedAtMs: timestampSchema,
  expiresAtMs: timestampSchema,
});

const importSchema = z.strictObject({
  modelId: modelIdSchema,
  expectedEtag: etagSchema,
  dryRun: z.boolean(),
  action: z.literal('import'),
  reviewed: z.literal(true),
  price: priceInputSchema.optional(),
  benchmarks: z.array(benchmarkInputSchema).min(1).max(4).optional(),
});

const clearSchema = z.strictObject({
  modelId: modelIdSchema,
  expectedEtag: etagSchema,
  dryRun: z.boolean(),
  action: z.literal('clear'),
  price: z.boolean(),
  tasks: z.array(taskSchema).max(4),
});

const writeSchema = z.union([importSchema, clearSchema]);

export function parseJevEvidenceWriteInput(
  input: unknown,
): { readonly ok: true; readonly mutation: EvidenceWriteMutation } | { readonly ok: false } {
  const parsed = writeSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  const value = parsed.data;
  if (value.action === 'import') {
    if (!value.price && (!value.benchmarks || value.benchmarks.length === 0)) return { ok: false };
    if (
      value.benchmarks &&
      new Set(value.benchmarks.map((row) => row.task)).size !== value.benchmarks.length
    )
      return { ok: false };
    const price: NormalizedPriceInput | undefined = value.price
      ? {
          sourceId: value.price.sourceId,
          revision: value.price.revision,
          inputRate: value.price.inputRate,
          outputRate: value.price.outputRate,
          observedAtMs: value.price.observedAtMs,
          expiresAtMs: value.price.expiresAtMs,
        }
      : undefined;
    const benchmarks: readonly NormalizedBenchmarkInput[] | undefined = value.benchmarks
      ? value.benchmarks.map((row) => ({
          sourceId: row.sourceId,
          revision: row.revision,
          task: row.task,
          tier: row.tier,
          reviewedAtMs: row.reviewedAtMs,
          expiresAtMs: row.expiresAtMs,
        }))
      : undefined;
    return {
      ok: true,
      mutation: {
        action: 'import',
        modelId: value.modelId,
        expectedEtag: value.expectedEtag,
        dryRun: value.dryRun,
        ...(price === undefined ? {} : { price }),
        ...(benchmarks === undefined ? {} : { benchmarks }),
      },
    };
  }
  if (!value.price && value.tasks.length === 0) return { ok: false };
  if (new Set(value.tasks).size !== value.tasks.length) return { ok: false };
  return {
    ok: true,
    mutation: {
      action: 'clear',
      modelId: value.modelId,
      expectedEtag: value.expectedEtag,
      dryRun: value.dryRun,
      price: value.price,
      tasks: value.tasks as readonly EvidenceTask[],
    },
  };
}

export function parseEvidenceQueryId(
  kind: 'modelId' | 'accountId',
  search: string,
): string | undefined {
  if (!search.startsWith('?') || search.length <= 1) return undefined;
  const entries = search
    .slice(1)
    .split('&')
    .map((part) => {
      const mark = part.indexOf('=');
      if (mark <= 0) return undefined;
      const key = part.slice(0, mark);
      const raw = part.slice(mark + 1);
      return { key, raw };
    });
  if (entries.length !== 1) return undefined;
  const entry = entries[0];
  if (!entry || entry.key !== kind) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(entry.raw);
  } catch {
    return undefined;
  }
  if (!ENTRY_ENCODING_PATTERN.test(entry.raw)) return undefined;
  return (kind === 'modelId' ? modelIdSchema : accountIdSchema).safeParse(decoded).success
    ? decoded
    : undefined;
}
const ENTRY_ENCODING_PATTERN = /^[A-Za-z0-9._~%+:/@-]*$/u;

export interface JevEvidenceManagementPort {
  readonly readModelEvidence: (modelId: string) => Promise<ModelEvidenceReadResult>;
  readonly readQuotaObservations: (accountId: string) => Promise<{
    readonly available: boolean;
    readonly observations: readonly JevQuotaObservation[];
  }>;
  readonly writeModelEvidence: (
    context: ProviderAccountAuditContext,
    input: unknown,
  ) => Promise<ModelEvidenceWriteResult>;
}

export function createJevEvidenceManagement(ports: {
  readonly connection: MigrationConnection;
  readonly now?: () => number;
}): JevEvidenceManagementPort {
  const store = createJevSelectionEvidenceStore(ports);
  return {
    readModelEvidence: (modelId) => store.readModelEvidence(modelId),
    readQuotaObservations: (accountId) => store.readQuotaObservations(accountId),
    async writeModelEvidence(context, input) {
      const parsed = parseJevEvidenceWriteInput(input);
      if (!parsed.ok) {
        const record =
          typeof input === 'object' && input !== null && !Array.isArray(input)
            ? (input as Record<string, unknown>)
            : undefined;
        const operation =
          record?.dryRun === true
            ? 'jev-evidence:preview'
            : record?.action === 'clear'
              ? 'jev-evidence:clear'
              : 'jev-evidence:import';
        const modelId =
          typeof record?.modelId === 'string' && modelIdSchema.safeParse(record.modelId).success
            ? record.modelId
            : null;
        const audited = await store.auditEvidenceOutcome(context, operation, modelId, 'invalid');
        return { status: audited ? 'invalid' : 'unavailable' };
      }
      return store.writeModelEvidence(context, parsed.mutation);
    },
  };
}
