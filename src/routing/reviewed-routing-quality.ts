import {
  normalizeBasePath,
  normalizeCanonicalOrigin,
} from '../providers/reviewed-vision-catalog.ts';
import type { RoutingCandidateEvidence } from './jev-selection-evidence.ts';
import {
  normalizeReviewedRoutingExclusions,
  REVIEWED_ROUTING_EXCLUSIONS,
  type ReviewedRoutingExclusionIssue,
  type ReviewedRoutingExclusionSeed,
  resolveReviewedRoutingExclusion,
} from './reviewed-routing-exclusions.ts';

/**
 * Immutable server-side reviewed routing-quality evidence. The checked-in seed list stays empty
 * until owner-approved task, language and revision evidence exists; no model-name inference is
 * allowed. Tests and tools inject reviewed manifests through the runtime port without global state.
 */
export interface ReviewedRoutingQualitySeed {
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly revision: string;
  readonly supportedLanguages: readonly string[];
  readonly verifiedAtMs: number;
  readonly expiresAtMs: number;
  readonly sourceRef: string;
  readonly explicitWeak?: boolean | undefined;
}

export type ReviewedRoutingQualityTask = 'chat' | 'code' | 'vision' | 'reasoning';

export interface ReviewedRoutingQualityBenchmark {
  readonly sourceId: string;
  readonly revision: string;
  readonly task: string;
  readonly tier: string;
  readonly reviewedAtMs: number;
  readonly expiresAtMs: number;
  readonly status?: string | undefined;
}

export type ReviewedRoutingQualityIssue =
  | 'missing_record'
  | 'invalid_record'
  | 'mismatched_record'
  | 'duplicate_record'
  | 'conflicting_record'
  | 'future_record'
  | 'expired_record'
  | 'missing_benchmark'
  | 'invalid_benchmark'
  | 'mismatched_benchmark'
  | 'conflicting_benchmark'
  | 'future_benchmark'
  | 'expired_benchmark';

export interface ReviewedRoutingQualityManifestIssue {
  readonly index: number;
  readonly bindingKey?: string;
  readonly reason: ReviewedRoutingQualityIssue;
}

type CompiledBinding =
  | { readonly reason: 'ok'; readonly entry: ReviewedRoutingQualitySeed }
  | { readonly reason: ReviewedRoutingQualityIssue };

export interface CompiledReviewedRoutingQualityManifest {
  readonly manifest: readonly ReviewedRoutingQualitySeed[];
  readonly nowMs: number;
  readonly byBinding: ReadonlyMap<string, CompiledBinding>;
  readonly issues: readonly ReviewedRoutingQualityManifestIssue[];
}

export interface ReviewedRoutingQualityManifestValidation {
  readonly ok: boolean;
  readonly compiled: CompiledReviewedRoutingQualityManifest;
  readonly issues: readonly ReviewedRoutingQualityManifestIssue[];
}

export interface ReviewedRoutingQualityResolution {
  readonly evidence: RoutingCandidateEvidence;
  readonly entry?: ReviewedRoutingQualitySeed | undefined;
  readonly benchmark?: ReviewedRoutingQualityBenchmark | undefined;
  readonly exclusion?: ReviewedRoutingExclusionSeed | undefined;
  readonly exclusionIssue?: ReviewedRoutingExclusionIssue | 'invalid_binding' | undefined;
  readonly reason: 'ok' | ReviewedRoutingQualityIssue | 'invalid_binding' | 'excluded_record';
}

export const REVIEWED_ROUTING_QUALITY_CATALOG: readonly ReviewedRoutingQualitySeed[] =
  Object.freeze([]);

const REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const UPSTREAM_MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u;
const LANGUAGE_CODE_PATTERN = /^[a-z]{2,3}$/u;
const MAX_SOURCE_REF_LENGTH = 512;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

function bindingKey(canonicalOrigin: string, basePath: string, upstreamModelId: string): string {
  return `${canonicalOrigin}\0${basePath}\0${upstreamModelId}`;
}

function safeNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_SAFE_INTEGER
  );
}

function validSourceRef(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_SOURCE_REF_LENGTH &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

function validSupportedLanguages(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !LANGUAGE_CODE_PATTERN.test(entry) || seen.has(entry))
      return false;
    seen.add(entry);
  }
  return true;
}

interface AnalyzedRecord {
  readonly index: number;
  readonly raw: unknown;
  readonly binding?: string;
  readonly entry?: ReviewedRoutingQualitySeed;
  readonly reason?: ReviewedRoutingQualityIssue;
}

function analyzeRecord(raw: unknown, index: number, nowMs: number): AnalyzedRecord {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { index, raw, reason: 'invalid_record' };
  const record = raw as Record<string, unknown>;
  const canonicalRaw = record.canonicalOrigin;
  const baseRaw = record.basePath;
  const upstreamRaw = record.upstreamModelId;
  const revisionRaw = record.revision;
  const languagesRaw = record.supportedLanguages;
  const verifiedRaw = record.verifiedAtMs;
  const expiresRaw = record.expiresAtMs;
  const sourceRaw = record.sourceRef;
  const explicitWeakRaw = record.explicitWeak;

  let reason: ReviewedRoutingQualityIssue | undefined;
  let canonicalOrigin: string | undefined;
  let basePath: string | undefined;
  let upstreamModelId: string | undefined;

  if (canonicalRaw === undefined || canonicalRaw === null || canonicalRaw === '') {
    reason = 'missing_record';
  } else if (typeof canonicalRaw !== 'string') {
    reason = 'invalid_record';
  } else {
    canonicalOrigin = normalizeCanonicalOrigin(canonicalRaw);
    if (canonicalOrigin === undefined) reason = 'invalid_record';
    else if (canonicalOrigin !== canonicalRaw) reason = 'mismatched_record';
  }

  if (baseRaw === undefined || baseRaw === null || baseRaw === '') {
    reason ??= 'missing_record';
  } else if (typeof baseRaw !== 'string') {
    reason ??= 'invalid_record';
  } else {
    basePath = normalizeBasePath(baseRaw);
    if (basePath === undefined) reason ??= 'invalid_record';
    else if (basePath !== baseRaw) reason ??= 'mismatched_record';
  }

  if (upstreamRaw === undefined || upstreamRaw === null || upstreamRaw === '') {
    reason ??= 'missing_record';
  } else if (typeof upstreamRaw !== 'string' || !UPSTREAM_MODEL_ID_PATTERN.test(upstreamRaw)) {
    reason ??= 'invalid_record';
  } else {
    upstreamModelId = upstreamRaw;
  }

  if (typeof revisionRaw !== 'string' || revisionRaw.length === 0) {
    reason ??=
      revisionRaw === undefined || revisionRaw === null ? 'missing_record' : 'invalid_record';
  } else if (!REVISION_PATTERN.test(revisionRaw)) {
    reason ??= 'invalid_record';
  }

  if (typeof sourceRaw !== 'string' || sourceRaw.length === 0) {
    reason ??= sourceRaw === undefined || sourceRaw === null ? 'missing_record' : 'invalid_record';
  } else if (!validSourceRef(sourceRaw)) {
    reason ??= 'invalid_record';
  }

  if (languagesRaw === undefined || languagesRaw === null) {
    reason ??= 'missing_record';
  } else if (!validSupportedLanguages(languagesRaw)) {
    reason ??= 'invalid_record';
  }

  if (
    verifiedRaw === undefined ||
    verifiedRaw === null ||
    expiresRaw === undefined ||
    expiresRaw === null
  ) {
    reason ??= 'missing_record';
  } else if (
    !safeNonNegativeInteger(verifiedRaw) ||
    !safeNonNegativeInteger(expiresRaw) ||
    expiresRaw <= verifiedRaw
  ) {
    reason ??= 'invalid_record';
  } else if (!safeNonNegativeInteger(nowMs)) {
    reason ??= 'invalid_record';
  } else if (verifiedRaw > nowMs) {
    reason ??= 'future_record';
  } else if (expiresRaw <= nowMs) {
    reason ??= 'expired_record';
  }

  if (explicitWeakRaw !== undefined && typeof explicitWeakRaw !== 'boolean') {
    reason ??= 'invalid_record';
  }

  const binding =
    canonicalOrigin !== undefined && basePath !== undefined && upstreamModelId !== undefined
      ? bindingKey(canonicalOrigin, basePath, upstreamModelId)
      : undefined;
  if (reason !== undefined)
    return { index, raw, ...(binding === undefined ? {} : { binding }), reason };

  const entry: ReviewedRoutingQualitySeed = Object.freeze({
    canonicalOrigin: canonicalOrigin as string,
    basePath: basePath as string,
    upstreamModelId: upstreamModelId as string,
    revision: revisionRaw as string,
    supportedLanguages: Object.freeze([...(languagesRaw as readonly string[])]),
    verifiedAtMs: verifiedRaw as number,
    expiresAtMs: expiresRaw as number,
    sourceRef: sourceRaw as string,
    ...(explicitWeakRaw === true ? { explicitWeak: true } : {}),
  });
  return {
    index,
    raw,
    ...(binding === undefined ? {} : { binding }),
    entry,
  };
}

function sameRecord(left: ReviewedRoutingQualitySeed, right: ReviewedRoutingQualitySeed): boolean {
  return (
    left.canonicalOrigin === right.canonicalOrigin &&
    left.basePath === right.basePath &&
    left.upstreamModelId === right.upstreamModelId &&
    left.revision === right.revision &&
    left.supportedLanguages.length === right.supportedLanguages.length &&
    left.supportedLanguages.every(
      (language, index) => language === right.supportedLanguages[index],
    ) &&
    left.verifiedAtMs === right.verifiedAtMs &&
    left.expiresAtMs === right.expiresAtMs &&
    left.sourceRef === right.sourceRef &&
    left.explicitWeak === right.explicitWeak
  );
}

/** Compile and validate one immutable manifest snapshot at the request timestamp. */
export function compileReviewedRoutingQualityManifest(
  manifest: readonly ReviewedRoutingQualitySeed[] | null | undefined,
  nowMs: number,
): CompiledReviewedRoutingQualityManifest {
  if (!Array.isArray(manifest)) {
    const issues = Object.freeze([Object.freeze({ index: -1, reason: 'invalid_record' as const })]);
    return Object.freeze({
      manifest: Object.freeze([]),
      nowMs,
      byBinding: new Map<string, CompiledBinding>(),
      issues,
    });
  }
  const analyzed = manifest.map((record, index) => analyzeRecord(record, index, nowMs));
  const byBinding = new Map<string, CompiledBinding>();
  const issues: ReviewedRoutingQualityManifestIssue[] = [];
  const grouped = new Map<string, AnalyzedRecord[]>();
  for (const record of analyzed) {
    if (record.binding === undefined) {
      issues.push(
        Object.freeze({
          index: record.index,
          reason: record.reason ?? 'invalid_record',
        }),
      );
      continue;
    }
    const group = grouped.get(record.binding);
    if (group) group.push(record);
    else grouped.set(record.binding, [record]);
  }
  for (const [binding, group] of grouped) {
    if (group.length > 1) {
      const entries = group.map((record) => record.entry);
      const identical =
        entries.every((entry) => entry !== undefined) &&
        entries.every(
          (entry, index) =>
            index === 0 ||
            sameRecord(
              entries[0] as ReviewedRoutingQualitySeed,
              entry as ReviewedRoutingQualitySeed,
            ),
        );
      const reason: ReviewedRoutingQualityIssue = identical
        ? 'duplicate_record'
        : 'conflicting_record';
      byBinding.set(binding, Object.freeze({ reason }));
      for (const record of group)
        issues.push(Object.freeze({ index: record.index, bindingKey: binding, reason }));
      continue;
    }
    const record = group[0] as AnalyzedRecord;
    if (record.reason !== undefined || record.entry === undefined) {
      const reason = record.reason ?? 'invalid_record';
      byBinding.set(binding, Object.freeze({ reason }));
      issues.push(Object.freeze({ index: record.index, bindingKey: binding, reason }));
      continue;
    }
    byBinding.set(binding, Object.freeze({ reason: 'ok', entry: record.entry }));
  }
  return Object.freeze({
    manifest: Object.freeze([...manifest]),
    nowMs,
    byBinding,
    issues: Object.freeze(issues),
  });
}

export function validateReviewedRoutingQualityManifest(
  manifest: readonly ReviewedRoutingQualitySeed[] | null | undefined,
  nowMs: number,
): ReviewedRoutingQualityManifestValidation {
  const compiled = compileReviewedRoutingQualityManifest(manifest, nowMs);
  return Object.freeze({
    ok: compiled.issues.length === 0,
    compiled,
    issues: compiled.issues,
  });
}

function unknownEvidence(
  upstreamModelId: string,
  overrides: Partial<RoutingCandidateEvidence> = {},
): RoutingCandidateEvidence {
  return Object.freeze({
    tier: 'unknown',
    supportedLanguages: null,
    verifiedAtMs: null,
    expiresAtMs: null,
    upstreamModelId,
    ...overrides,
  });
}

function validBenchmarkRecord(benchmark: ReviewedRoutingQualityBenchmark):
  | {
      readonly tier: 'low' | 'mid' | 'high';
      readonly reviewedAtMs: number;
      readonly expiresAtMs: number;
    }
  | undefined {
  if (benchmark === null || typeof benchmark !== 'object' || Array.isArray(benchmark))
    return undefined;
  const tier = benchmark.tier;
  if (tier !== 'low' && tier !== 'mid' && tier !== 'high') return undefined;
  if (typeof benchmark.sourceId !== 'string' || !REVISION_PATTERN.test(benchmark.sourceId))
    return undefined;
  if (typeof benchmark.revision !== 'string' || !REVISION_PATTERN.test(benchmark.revision))
    return undefined;
  if (typeof benchmark.task !== 'string') return undefined;
  if (
    !safeNonNegativeInteger(benchmark.reviewedAtMs) ||
    !safeNonNegativeInteger(benchmark.expiresAtMs)
  )
    return undefined;
  if (benchmark.expiresAtMs <= benchmark.reviewedAtMs) return undefined;
  if (benchmark.status !== undefined && typeof benchmark.status !== 'string') return undefined;
  return {
    tier,
    reviewedAtMs: benchmark.reviewedAtMs,
    expiresAtMs: benchmark.expiresAtMs,
  };
}

export function resolveReviewedRoutingQualityCandidate(
  compiled: CompiledReviewedRoutingQualityManifest,
  input: {
    readonly canonicalOrigin: string;
    readonly basePath: string;
    readonly upstreamModelId: string;
    readonly task: ReviewedRoutingQualityTask;
    readonly benchmark?: ReviewedRoutingQualityBenchmark | undefined;
    readonly duplicateBenchmark?: boolean | undefined;
    readonly exclusions?: readonly ReviewedRoutingExclusionSeed[] | undefined;
    readonly nowMs?: number | undefined;
  },
): ReviewedRoutingQualityResolution {
  const nowMs = input.nowMs ?? compiled.nowMs;
  const canonicalOrigin = normalizeCanonicalOrigin(input.canonicalOrigin);
  const basePath = normalizeBasePath(input.basePath);
  const upstreamModelId = typeof input.upstreamModelId === 'string' ? input.upstreamModelId : '';
  if (canonicalOrigin === undefined || basePath === undefined || upstreamModelId.length === 0) {
    return Object.freeze({
      evidence: unknownEvidence(upstreamModelId, { conflicting: true }),
      reason: 'invalid_binding',
    });
  }
  const compiledExclusions = normalizeReviewedRoutingExclusions(
    input.exclusions ?? REVIEWED_ROUTING_EXCLUSIONS,
    nowMs,
  );
  const exclusion = resolveReviewedRoutingExclusion(compiledExclusions, {
    canonicalOrigin,
    basePath,
    upstreamModelId,
  });
  if (exclusion.excluded) {
    return Object.freeze({
      ...(exclusion.entry === undefined ? {} : { exclusion: exclusion.entry }),
      ...(exclusion.issue === undefined ? {} : { exclusionIssue: exclusion.issue }),
      evidence: unknownEvidence(upstreamModelId),
      reason: 'excluded_record',
    });
  }
  const key = bindingKey(canonicalOrigin, basePath, upstreamModelId);
  const compiledBinding = compiled.byBinding.get(key);
  if (compiledBinding === undefined) {
    return Object.freeze({ evidence: unknownEvidence(upstreamModelId), reason: 'missing_record' });
  }
  if (compiledBinding.reason !== 'ok') {
    const reason = compiledBinding.reason;
    const conflicting =
      reason === 'duplicate_record' ||
      reason === 'conflicting_record' ||
      reason === 'mismatched_record';
    return Object.freeze({
      evidence: unknownEvidence(upstreamModelId, conflicting ? { conflicting: true } : {}),
      reason,
    });
  }
  const entry = compiledBinding.entry;
  const baseFields = {
    supportedLanguages: entry.supportedLanguages,
    verifiedAtMs: entry.verifiedAtMs,
    expiresAtMs: entry.expiresAtMs,
    ...(entry.explicitWeak === undefined ? {} : { explicitWeak: entry.explicitWeak }),
  };
  if (input.duplicateBenchmark === true) {
    return Object.freeze({
      entry,
      evidence: unknownEvidence(upstreamModelId, { ...baseFields, conflicting: true }),
      reason: 'conflicting_benchmark',
    });
  }
  const benchmark = input.benchmark;
  if (benchmark === undefined) {
    return Object.freeze({
      entry,
      evidence: unknownEvidence(upstreamModelId, baseFields),
      reason: 'missing_benchmark',
    });
  }
  const valid = validBenchmarkRecord(benchmark);
  if (valid === undefined) {
    return Object.freeze({
      entry,
      evidence: unknownEvidence(upstreamModelId, { ...baseFields, conflicting: true }),
      reason: 'invalid_benchmark',
    });
  }
  if (benchmark.task !== input.task) {
    return Object.freeze({
      entry,
      benchmark,
      evidence: unknownEvidence(upstreamModelId, { ...baseFields, conflicting: true }),
      reason: 'mismatched_benchmark',
    });
  }
  if (benchmark.status !== undefined && benchmark.status !== 'current') {
    return Object.freeze({
      entry,
      benchmark,
      evidence: unknownEvidence(upstreamModelId, { ...baseFields, conflicting: true }),
      reason: benchmark.status === 'expired' ? 'expired_benchmark' : 'invalid_benchmark',
    });
  }
  if (valid.reviewedAtMs > nowMs) {
    return Object.freeze({
      entry,
      benchmark,
      evidence: Object.freeze({
        tier: valid.tier,
        supportedLanguages: entry.supportedLanguages,
        verifiedAtMs: Math.max(entry.verifiedAtMs, valid.reviewedAtMs),
        expiresAtMs: Math.min(entry.expiresAtMs, valid.expiresAtMs),
        ...(entry.explicitWeak === undefined ? {} : { explicitWeak: entry.explicitWeak }),
        upstreamModelId,
      }),
      reason: 'future_benchmark',
    });
  }
  if (valid.expiresAtMs <= nowMs) {
    return Object.freeze({
      entry,
      benchmark,
      evidence: Object.freeze({
        tier: valid.tier,
        supportedLanguages: entry.supportedLanguages,
        verifiedAtMs: Math.max(entry.verifiedAtMs, valid.reviewedAtMs),
        expiresAtMs: Math.min(entry.expiresAtMs, valid.expiresAtMs),
        ...(entry.explicitWeak === undefined ? {} : { explicitWeak: entry.explicitWeak }),
        upstreamModelId,
      }),
      reason: 'expired_benchmark',
    });
  }
  const evidence: RoutingCandidateEvidence = Object.freeze({
    tier: valid.tier,
    supportedLanguages: entry.supportedLanguages,
    verifiedAtMs: Math.max(entry.verifiedAtMs, valid.reviewedAtMs),
    expiresAtMs: Math.min(entry.expiresAtMs, valid.expiresAtMs),
    ...(entry.explicitWeak === undefined ? {} : { explicitWeak: entry.explicitWeak }),
    upstreamModelId,
  });
  return Object.freeze({ entry, benchmark, evidence, reason: 'ok' });
}
