import {
  normalizeBasePath,
  normalizeCanonicalOrigin,
} from '../providers/reviewed-vision-catalog.ts';

/**
 * Immutable server-side reviewed routing-exclusion (veto) catalog. Entries are exact canonical
 * bindings keyed across accounts by `canonicalOrigin + NUL + basePath + NUL + upstreamModelId`,
 * carry a closed reason, cite evidence, and expire fail-closed. No model-name inference is allowed.
 */
export const REVIEWED_ROUTING_EXCLUSION_REASONS = [
  'language-mismatch',
  'low-quality',
  'owner-excluded',
  'broken-upstream',
] as const;

export type ReviewedRoutingExclusionReason = (typeof REVIEWED_ROUTING_EXCLUSION_REASONS)[number];

export interface ReviewedRoutingExclusionSeed {
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly reason: ReviewedRoutingExclusionReason;
  readonly revision: string;
  readonly sourceRef: string;
  readonly verifiedAtMs: number;
  readonly expiresAtMs: number;
}

/** Descriptive alias for runtime injection ports. */
export type ReviewedRoutingExclusionRecord = ReviewedRoutingExclusionSeed;

export type ReviewedRoutingExclusionIssue =
  | 'missing_record'
  | 'invalid_record'
  | 'mismatched_record'
  | 'duplicate_record'
  | 'conflicting_record'
  | 'future_record'
  | 'expired_record';

export interface ReviewedRoutingExclusionManifestIssue {
  readonly index: number;
  readonly bindingKey?: string;
  readonly reason: ReviewedRoutingExclusionIssue;
}

type CompiledExclusionBinding =
  | { readonly reason: 'ok'; readonly entry: ReviewedRoutingExclusionSeed }
  | { readonly reason: ReviewedRoutingExclusionIssue };

export interface CompiledReviewedRoutingExclusionManifest {
  readonly manifest: readonly ReviewedRoutingExclusionSeed[];
  readonly nowMs: number;
  readonly byBinding: ReadonlyMap<string, CompiledExclusionBinding>;
  readonly issues: readonly ReviewedRoutingExclusionManifestIssue[];
}

export interface ReviewedRoutingExclusionManifestValidation {
  readonly ok: boolean;
  readonly compiled: CompiledReviewedRoutingExclusionManifest;
  readonly issues: readonly ReviewedRoutingExclusionManifestIssue[];
}

export interface ReviewedRoutingExclusionQuery {
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
}

export interface ReviewedRoutingExclusionLookupInput extends ReviewedRoutingExclusionQuery {
  readonly nowMs: number;
  readonly manifest?: readonly ReviewedRoutingExclusionSeed[] | null | undefined;
  readonly exclusions?: readonly ReviewedRoutingExclusionSeed[] | null | undefined;
}

export interface ReviewedRoutingExclusionResolution {
  readonly excluded: boolean;
  readonly entry?: ReviewedRoutingExclusionSeed | undefined;
  readonly reason?: ReviewedRoutingExclusionReason | undefined;
  readonly issue?: ReviewedRoutingExclusionIssue | 'invalid_binding' | undefined;
}

const REVISION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const UPSTREAM_MODEL_ID_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,255}$/u;
const MAX_SOURCE_REF_LENGTH = 512;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const ALLAM_VERIFIED_AT_MS = 1_798_710_120_000; // 2026-12-31T09:42:00Z
const EXCLUSION_TTL_MS = 180 * 24 * 60 * 60 * 1000;

const REASON_SET = new Set<string>(REVIEWED_ROUTING_EXCLUSION_REASONS);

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

function isExclusionReason(value: unknown): value is ReviewedRoutingExclusionReason {
  return typeof value === 'string' && REASON_SET.has(value);
}

/**
 * Exact live binding confirmed read-only by Infra on LXC 125 PG for `allam-2-7b`.
 * `language-mismatch` records observed Arabic responses to Korean prompts and the owner directive
 * without claiming globally that the model only supports Arabic.
 */
export const REVIEWED_ROUTING_EXCLUSIONS: readonly ReviewedRoutingExclusionSeed[] = Object.freeze([
  Object.freeze({
    canonicalOrigin: 'https://api.groq.com',
    basePath: '/openai/v1',
    upstreamModelId: 'allam-2-7b',
    reason: 'language-mismatch' as const,
    revision: '2026-12-31.1',
    sourceRef:
      'owner:55ef43ac;requests:cae72d4d-a644-4b94-8f1a-0b74757bdc53,41f8ac1b-02e2-47b6-9dbf-43e4b5c4fcb5;issue:1320',
    verifiedAtMs: ALLAM_VERIFIED_AT_MS,
    expiresAtMs: ALLAM_VERIFIED_AT_MS + EXCLUSION_TTL_MS,
  }),
]);

interface AnalyzedRecord {
  readonly index: number;
  readonly binding?: string;
  readonly entry?: ReviewedRoutingExclusionSeed;
  readonly reason?: ReviewedRoutingExclusionIssue;
}

function analyzeRecord(raw: unknown, index: number, nowMs: number): AnalyzedRecord {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { index, reason: 'invalid_record' };
  const record = raw as Record<string, unknown>;
  const canonicalRaw = record.canonicalOrigin;
  const baseRaw = record.basePath;
  const upstreamRaw = record.upstreamModelId;
  const reasonRaw = record.reason;
  const revisionRaw = record.revision;
  const sourceRaw = record.sourceRef;
  const verifiedRaw = record.verifiedAtMs;
  const expiresRaw = record.expiresAtMs;

  let reason: ReviewedRoutingExclusionIssue | undefined;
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

  if (reasonRaw === undefined || reasonRaw === null) {
    reason ??= 'missing_record';
  } else if (!isExclusionReason(reasonRaw)) {
    reason ??= 'invalid_record';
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

  const binding =
    canonicalOrigin !== undefined && basePath !== undefined && upstreamModelId !== undefined
      ? bindingKey(canonicalOrigin, basePath, upstreamModelId)
      : undefined;
  if (reason !== undefined) return { index, ...(binding === undefined ? {} : { binding }), reason };

  const entry: ReviewedRoutingExclusionSeed = Object.freeze({
    canonicalOrigin: canonicalOrigin as string,
    basePath: basePath as string,
    upstreamModelId: upstreamModelId as string,
    reason: reasonRaw as ReviewedRoutingExclusionReason,
    revision: revisionRaw as string,
    sourceRef: sourceRaw as string,
    verifiedAtMs: verifiedRaw as number,
    expiresAtMs: expiresRaw as number,
  });
  return {
    index,
    ...(binding === undefined ? {} : { binding }),
    entry,
  };
}

function sameRecord(
  left: ReviewedRoutingExclusionSeed,
  right: ReviewedRoutingExclusionSeed,
): boolean {
  return (
    left.canonicalOrigin === right.canonicalOrigin &&
    left.basePath === right.basePath &&
    left.upstreamModelId === right.upstreamModelId &&
    left.reason === right.reason &&
    left.revision === right.revision &&
    left.sourceRef === right.sourceRef &&
    left.verifiedAtMs === right.verifiedAtMs &&
    left.expiresAtMs === right.expiresAtMs
  );
}

/**
 * Compile and validate one immutable exclusion manifest snapshot at the request timestamp.
 * Identical duplicates and conflicting records for one binding both fail closed conservatively.
 */
export function normalizeReviewedRoutingExclusions(
  manifest: readonly ReviewedRoutingExclusionSeed[] | null | undefined,
  nowMs: number,
): CompiledReviewedRoutingExclusionManifest {
  if (!Array.isArray(manifest)) {
    const issues = Object.freeze([Object.freeze({ index: -1, reason: 'invalid_record' as const })]);
    return Object.freeze({
      manifest: Object.freeze([]),
      nowMs,
      byBinding: new Map<string, CompiledExclusionBinding>(),
      issues,
    });
  }
  const analyzed = manifest.map((record, index) => analyzeRecord(record, index, nowMs));
  const byBinding = new Map<string, CompiledExclusionBinding>();
  const issues: ReviewedRoutingExclusionManifestIssue[] = [];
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
              entries[0] as ReviewedRoutingExclusionSeed,
              entry as ReviewedRoutingExclusionSeed,
            ),
        );
      const reason: ReviewedRoutingExclusionIssue = identical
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

export const compileReviewedRoutingExclusionManifest = normalizeReviewedRoutingExclusions;

export function validateReviewedRoutingExclusionManifest(
  manifest: readonly ReviewedRoutingExclusionSeed[] | null | undefined,
  nowMs: number,
): ReviewedRoutingExclusionManifestValidation {
  const compiled = normalizeReviewedRoutingExclusions(manifest, nowMs);
  return Object.freeze({
    ok: compiled.issues.length === 0,
    compiled,
    issues: compiled.issues,
  });
}

export function resolveReviewedRoutingExclusion(
  compiled: CompiledReviewedRoutingExclusionManifest,
  input: ReviewedRoutingExclusionQuery,
): ReviewedRoutingExclusionResolution {
  const canonicalOrigin = normalizeCanonicalOrigin(input.canonicalOrigin);
  const basePath = normalizeBasePath(input.basePath);
  const upstreamModelId = typeof input.upstreamModelId === 'string' ? input.upstreamModelId : '';
  if (canonicalOrigin === undefined || basePath === undefined || upstreamModelId.length === 0) {
    return Object.freeze({ excluded: false, issue: 'invalid_binding' });
  }
  const key = bindingKey(canonicalOrigin, basePath, upstreamModelId);
  const compiledBinding = compiled.byBinding.get(key);
  if (compiledBinding === undefined) return Object.freeze({ excluded: false });
  if (compiledBinding.reason === 'ok') {
    const entry = compiledBinding.entry;
    return Object.freeze({ excluded: true, entry, reason: entry.reason });
  }
  const issue = compiledBinding.reason;
  // For a single valid record, future or expired exclusions are inactive and never block.
  // Duplicate/conflicting multi-record bindings carry their own fail-closed issue and take
  // precedence even when the records are future or expired. All other issues fail closed
  // conservatively for a matching binding, mirroring reviewed-routing-quality conventions.
  if (issue === 'future_record' || issue === 'expired_record') {
    return Object.freeze({ excluded: false, issue });
  }
  return Object.freeze({ excluded: true, issue });
}

/** Convenience boolean lookup for active/fail-closed exclusions; accepts either argument order. */
export function isReviewedRoutingExcluded(
  input: ReviewedRoutingExclusionLookupInput,
  compiled?: CompiledReviewedRoutingExclusionManifest | undefined,
): boolean;
export function isReviewedRoutingExcluded(
  compiled: CompiledReviewedRoutingExclusionManifest,
  input: ReviewedRoutingExclusionQuery,
): boolean;
export function isReviewedRoutingExcluded(
  first: ReviewedRoutingExclusionLookupInput | CompiledReviewedRoutingExclusionManifest,
  second?: CompiledReviewedRoutingExclusionManifest | ReviewedRoutingExclusionQuery,
): boolean {
  if ('byBinding' in first) {
    return resolveReviewedRoutingExclusion(first, second as ReviewedRoutingExclusionQuery).excluded;
  }
  const compiled = second as CompiledReviewedRoutingExclusionManifest | undefined;
  // Single clock per call: input.nowMs is authoritative. The input manifest (or the one carried
  // by a precompiled snapshot) is validated at that exact timestamp instead of mixing clocks.
  const effectiveCompiled = normalizeReviewedRoutingExclusions(
    first.exclusions ?? first.manifest ?? compiled?.manifest ?? REVIEWED_ROUTING_EXCLUSIONS,
    first.nowMs,
  );
  return resolveReviewedRoutingExclusion(effectiveCompiled, first).excluded;
}
