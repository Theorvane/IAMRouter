import { UPSTREAM_MODEL_ID } from './model-catalog-response.ts';
import type { CanonicalIoModality, ModelClassification } from './model-modality.ts';

/**
 * Server-side reviewed vision attestations for providers whose model catalogs do not expose an
 * input-modality field. Each entry is bound to the exact canonical origin, stored base path and
 * upstream model ID, cites the official provider documentation, and expires fail-closed. Reviewed
 * evidence is never written into stored classification metadata or relabelled as `provider`.
 */
export interface ReviewedVisionModelEntry {
  readonly canonicalOrigin: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly source: 'reviewed';
  readonly citationUrl: string;
  readonly reviewedAt: string;
  readonly expiresAt: string;
}

export type VisionSupportSource = 'provider' | 'reviewed';

export interface VisionSupportQuery {
  readonly origin?: string;
  readonly canonicalOrigin?: string;
  readonly basePath: string;
  readonly upstreamModelId: string;
  readonly nowMs: number;
  readonly providerKind?: string;
  readonly dialect?: string;
  readonly classification?:
    | Pick<
        ModelClassification,
        | 'googleInputOmitted'
        | 'modality'
        | 'classificationSource'
        | 'inputModalities'
        | 'outputModalities'
      >
    | undefined;
}

export interface VisionSupportResolution {
  readonly source: VisionSupportSource;
  readonly entry?: ReviewedVisionModelEntry;
}

const GOOGLE_CANONICAL_ORIGIN = 'https://generativelanguage.googleapis.com';
/**
 * Self-service Google models store this base path in their registered definition. The Google
 * adapter maps it to `/v1beta` for wire requests; the reviewed binding intentionally uses the
 * live stored base path so an edited stored path cannot borrow the Google synthesis exception.
 */
const GOOGLE_STORED_BASE_PATH = '/v1';
const BASE_PATH_PATTERN = /^(?:\/[A-Za-z0-9_-]+)*$/u;
const REVIEWED_AT = '2026-12-30';
const EXPIRES_AT = '2027-06-28';

function entry(
  canonicalOrigin: string,
  basePath: string,
  upstreamModelId: string,
  citationUrl: string,
): ReviewedVisionModelEntry {
  return Object.freeze({
    canonicalOrigin,
    basePath,
    upstreamModelId,
    source: 'reviewed' as const,
    citationUrl,
    reviewedAt: REVIEWED_AT,
    expiresAt: EXPIRES_AT,
  });
}

const GOOGLE = 'https://generativelanguage.googleapis.com';
const GOOGLE_DOCS = 'https://aistudio.google.com/docs/models';
const NVIDIA = 'https://integrate.api.nvidia.com';
const NVIDIA_DOCS = 'https://docs.api.nvidia.com/nim/reference';
const NVIDIA_BUILD = 'https://build.nvidia.com';
const ZHIPU = 'https://api.z.ai';
const ZHIPU_DOCS = 'https://docs.z.ai';
const GEMMA_DOCS = 'https://gemma.ai/models/gemma-4/model-card/';

function google(modelId: string, citationUrl = `${GOOGLE_DOCS}/${modelId}`) {
  return entry(GOOGLE, GOOGLE_STORED_BASE_PATH, modelId, citationUrl);
}

function nvidia(modelId: string, citationUrl: string) {
  return entry(NVIDIA, '/v1', modelId, citationUrl);
}

function zhipu(modelId: string, citationUrl: string) {
  return entry(ZHIPU, '/api/paas/v4', modelId, citationUrl);
}

const REVIEWED_ENTRIES: readonly ReviewedVisionModelEntry[] = [
  // Google AI Studio chat models whose official model documentation lists image input.
  google('gemini-2.5-flash-lite'),
  google('gemini-3-flash-preview'),
  google('gemini-3.1-pro-preview'),
  google('gemini-3.1-flash-lite'),
  google('gemini-3.5-flash-lite'),
  google('gemini-3.6-flash'),
  google('gemini-3.8-flash'),
  // Hosted IDs and image example: https://gemma.ai/deployment/gemini-api/
  google('gemma-4-26b-a4b-it', GEMMA_DOCS),
  google('gemma-4-31b-it', GEMMA_DOCS),

  // NVIDIA NIM hosted models whose official documentation lists image input.
  nvidia(
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    `${NVIDIA_BUILD}/nvidia/nemotron-3.5-super-vl-120b-a12b`,
  ),
  nvidia(
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
    `${NVIDIA_DOCS}/nvidia-nemotron-3-nano-omni-30b-a3b-reasoning`,
  ),
  nvidia('minimaxai/minimax-m3.1-flash', `${NVIDIA_BUILD}/minimaxai/minimax-m3.1-flash`),
  nvidia('nvidia/ising-calibration-1.5-31b', `${NVIDIA_BUILD}/nvidia/ising-calibration-1.5-31b`),
  nvidia('stepfun-ai/step-5-preview', `${NVIDIA_BUILD}/stepfun-ai/step-5-preview`),

  // Zhipu/Z.AI GLM chat models whose official documentation lists image/modality input.
  zhipu('glm-5.4', `${ZHIPU_DOCS}/guides/llm/glm-5.4`),
  zhipu('glm-5.3-flash', `${ZHIPU_DOCS}/guides/vlm/glm-5.3-flash`),
  zhipu('glm-5.3-flashx', `${ZHIPU_DOCS}/guides/vlm/glm-5.3-flash`),
  zhipu('glm-5v-turbo', `${ZHIPU_DOCS}/guides/vlm/glm-5v-turbo`),
  zhipu('glm-4.6v', `${ZHIPU_DOCS}/guides/vlm/glm-4.6v`),
];

export const REVIEWED_VISION_CATALOG: readonly ReviewedVisionModelEntry[] =
  Object.freeze(REVIEWED_ENTRIES);

/** Normalizes a trusted HTTPS origin the same way evidence bindings are keyed. */
export function normalizeCanonicalOrigin(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length < 9 || value.length > 2048) return undefined;
  if (/[\p{Cc}\p{Cf}\s]/u.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '')
      return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

/** Normalizes a stored base path without inventing aliases. */
export function normalizeBasePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  if (/[\p{Cc}\p{Cf}\s]/u.test(value)) return undefined;
  let normalized = value;
  while (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  if (normalized === '') normalized = '/';
  if (normalized === '/') return '/';
  return BASE_PATH_PATTERN.test(normalized) ? normalized : undefined;
}

function parseIsoDate(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return undefined;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const parsed = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(parsed)) return undefined;
  const date = new Date(parsed);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return undefined;
  return parsed;
}

function validEntry(
  candidate: ReviewedVisionModelEntry,
  nowMs: number,
): candidate is ReviewedVisionModelEntry {
  if (candidate === null || typeof candidate !== 'object') return false;
  if (candidate.source !== 'reviewed') return false;
  if (candidate.canonicalOrigin !== normalizeCanonicalOrigin(candidate.canonicalOrigin))
    return false;
  if (candidate.basePath !== normalizeBasePath(candidate.basePath)) return false;
  if (
    typeof candidate.upstreamModelId !== 'string' ||
    !UPSTREAM_MODEL_ID.test(candidate.upstreamModelId)
  )
    return false;
  if (typeof candidate.citationUrl !== 'string') return false;
  try {
    const url = new URL(candidate.citationUrl);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return false;
  } catch {
    return false;
  }
  const reviewedAt = parseIsoDate(candidate.reviewedAt);
  const expiresAt = parseIsoDate(candidate.expiresAt);
  if (reviewedAt === undefined || expiresAt === undefined || expiresAt <= reviewedAt) return false;
  if (!Number.isFinite(nowMs) || nowMs < 0) return false;
  return nowMs < expiresAt;
}

function queryOrigin(query: VisionSupportQuery): string | undefined {
  return normalizeCanonicalOrigin(query.canonicalOrigin ?? query.origin);
}

/** Exact immutable binding + expiry lookup; no prefix, wildcard, or family matching. */
export function findReviewedVisionModel(
  query: VisionSupportQuery,
  entries: readonly ReviewedVisionModelEntry[] = REVIEWED_VISION_CATALOG,
): ReviewedVisionModelEntry | undefined {
  const canonicalOrigin = queryOrigin(query);
  const basePath = normalizeBasePath(query.basePath);
  if (
    canonicalOrigin === undefined ||
    basePath === undefined ||
    typeof query.upstreamModelId !== 'string' ||
    query.upstreamModelId.length === 0
  )
    return undefined;
  let matched: ReviewedVisionModelEntry | undefined;
  for (const candidate of entries) {
    if (!validEntry(candidate, query.nowMs)) continue;
    if (
      candidate.canonicalOrigin !== canonicalOrigin ||
      candidate.basePath !== basePath ||
      candidate.upstreamModelId !== query.upstreamModelId
    )
      continue;
    if (matched !== undefined) return undefined;
    matched = candidate;
  }
  return matched;
}

function googleSynthesizedTextOnly(
  query: VisionSupportQuery,
  classification: NonNullable<VisionSupportQuery['classification']>,
): boolean {
  if (queryOrigin(query) !== GOOGLE_CANONICAL_ORIGIN) return false;
  if (normalizeBasePath(query.basePath) !== GOOGLE_STORED_BASE_PATH) return false;
  if (query.providerKind !== 'google' || query.dialect !== 'google') return false;
  if (!classification.googleInputOmitted) return false;
  if (classification.classificationSource !== 'provider' || classification.modality !== 'chat')
    return false;
  const inputs = classification.inputModalities;
  if (inputs?.length !== 1 || inputs[0] !== 'text') return false;
  const outputs = classification.outputModalities;
  return outputs?.length === 1 && outputs[0] === 'text';
}

function nonTextMediaOutsideImage(inputs: readonly CanonicalIoModality[] | undefined): boolean {
  if (!inputs || inputs.includes('image')) return false;
  return inputs.some((modality) => modality !== 'text');
}

function blocksReviewedVision(
  query: VisionSupportQuery,
  classification: NonNullable<VisionSupportQuery['classification']>,
): boolean {
  if (classification.modality !== 'chat') return true;
  if (classification.outputModalities?.some((modality) => modality !== 'text') === true)
    return true;
  if (
    classification.classificationSource === 'provider' ||
    queryOrigin(query) === GOOGLE_CANONICAL_ORIGIN
  ) {
    return !googleSynthesizedTextOnly(query, classification);
  }
  return nonTextMediaOutsideImage(classification.inputModalities);
}

/**
 * Resolves effective vision support without mutating stored classifications. Provider-positive
 * evidence keeps source `provider`; reviewed matches keep source `reviewed`. Explicit provider
 * denial and non-chat/contrary-output evidence always win; only the exact Google synthesized
 * text-only default may use a reviewed entry.
 */
export function resolveVisionSupport(
  query: VisionSupportQuery,
  entries: readonly ReviewedVisionModelEntry[] = REVIEWED_VISION_CATALOG,
): VisionSupportResolution | undefined {
  const classification = query.classification;
  if (!classification) return undefined;
  if (
    classification.classificationSource === 'provider' &&
    classification.modality === 'chat' &&
    classification.inputModalities?.includes('image') === true
  )
    return { source: 'provider' };
  if (blocksReviewedVision(query, classification)) return undefined;
  const reviewed = findReviewedVisionModel(query, entries);
  return reviewed ? { source: 'reviewed', entry: reviewed } : undefined;
}
