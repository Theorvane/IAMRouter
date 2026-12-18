import type { JevChoiceRequest } from './owned-strategy.ts';
import type { JevDecisionSummary, StageFallbackStrategy } from './routing-trace.ts';

export const SANHOUSE_DECISIONS_URL = 'https://jev.sanhouse.kr/v1/decisions';
export const DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES = 65536;
export const DEFAULT_SANHOUSE_MIN_PROBABILITY = 0.7;
export const DEFAULT_SANHOUSE_MIN_MARGIN = 0.2;

export interface SanhouseDecodeThresholds {
  readonly minProbability?: number;
  readonly minMargin?: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validUnitThreshold(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

/** Enforce exact canonical HTTPS-only, credential-free approved Sanhouse decisions endpoint. */
export function validateSanhouseEndpoint(endpoint: string): string {
  if (endpoint !== SANHOUSE_DECISIONS_URL) throw new Error('Invalid Sanhouse endpoint');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('Invalid Sanhouse endpoint');
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.href !== SANHOUSE_DECISIONS_URL
  ) {
    throw new Error('Invalid Sanhouse endpoint');
  }
  return url.href;
}

/** Structured consumer parser returning non-secret probabilities and threshold outcome. */
export function decodeSanhouseResearchDecision(
  response: unknown,
  options: readonly string[],
  thresholds?: SanhouseDecodeThresholds & { readonly fallbackStrategy?: StageFallbackStrategy },
): JevDecisionSummary {
  const minProbability = thresholds?.minProbability ?? DEFAULT_SANHOUSE_MIN_PROBABILITY;
  const minMargin = thresholds?.minMargin ?? DEFAULT_SANHOUSE_MIN_MARGIN;
  const fallbackStrategy: StageFallbackStrategy = thresholds?.fallbackStrategy ?? 'priority';
  if (!validUnitThreshold(minProbability) || !validUnitThreshold(minMargin)) {
    return {
      outcome: 'error',
      choice: null,
      fallbackStrategy,
      fallbackReason: 'invalid-thresholds',
    };
  }
  if (
    !record(response) ||
    response.license !== 'CC-BY-NC-4.0' ||
    response.commercial_use_authorized !== false ||
    response.action_authorization !== false ||
    response.probabilities_calibrated !== false ||
    response.truncated !== false ||
    typeof response.index !== 'number' ||
    !Number.isSafeInteger(response.index) ||
    response.index < 0 ||
    response.index >= options.length ||
    response.choice !== options[response.index] ||
    !Array.isArray(response.probabilities) ||
    response.probabilities.length !== options.length ||
    !response.probabilities.every(
      (p: unknown) => typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1,
    )
  ) {
    return {
      outcome: 'error',
      choice: null,
      thresholds: { minProbability, minMargin },
      fallbackStrategy,
      fallbackReason: 'invalid-response',
    };
  }
  const probabilities: number[] = response.probabilities;
  if (Math.abs(probabilities.reduce((sum, p) => sum + p, 0) - 1) > 0.00001) {
    return {
      outcome: 'error',
      choice: null,
      thresholds: { minProbability, minMargin },
      fallbackStrategy,
      fallbackReason: 'invalid-response',
    };
  }
  const selected = probabilities[response.index];
  const scoredOptions = options
    .map((candidateId, index) => ({
      candidateId,
      probability: probabilities[index] ?? 0,
    }))
    .sort((a, b) => b.probability - a.probability);
  const runnerUp = probabilities.reduce(
    (best, p, index) => (index === response.index ? best : Math.max(best, p)),
    0,
  );
  const margin = selected === undefined ? null : selected - runnerUp;
  if (
    selected === undefined ||
    selected < minProbability ||
    probabilities.some((p, index) => index !== response.index && selected - p < minMargin)
  ) {
    return {
      outcome: 'low-confidence',
      choice: null,
      options: scoredOptions,
      margin,
      thresholds: { minProbability, minMargin },
      fallbackStrategy,
      fallbackReason: 'below-threshold',
      probabilities_calibrated: false,
    };
  }
  return {
    outcome: 'selected',
    choice: options[response.index] ?? null,
    options: scoredOptions,
    margin,
    thresholds: { minProbability, minMargin },
    fallbackStrategy,
    probabilities_calibrated: false,
  };
}

/** Consumer parser for Infra's historical observation, not a promised server schema.
 * Concentration thresholds are conservative heuristics, never calibrated correctness or IAM.
 * Probabilities are never re-normalized over filtered candidates. Exact IEEE-754 boundary
 * comparisons (e.g. 0.6 - 0.4 < 0.2) fail closed conservatively to deterministic fallback.
 */
export function decodeSanhouseResearchChoice(
  response: unknown,
  options: readonly string[],
  thresholds?: SanhouseDecodeThresholds,
): string | undefined {
  const decision = decodeSanhouseResearchDecision(response, options, thresholds);
  return decision.outcome === 'selected' && decision.choice !== null ? decision.choice : undefined;
}

async function readBoundedJson(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<unknown> {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Oversized');
    }
  }
  if (!response.body) {
    if (signal.aborted) throw new Error('Aborted');
    const text = await response.text();
    if (signal.aborted) throw new Error('Aborted');
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Oversized');
    return JSON.parse(text) as unknown;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let totalBytes = 0;
  let text = '';
  let finished = false;
  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) throw new Error('Aborted');
    for (;;) {
      if (signal.aborted) throw new Error('Aborted');
      const next = await reader.read();
      if (signal.aborted) throw new Error('Aborted');
      if (next.done) {
        finished = true;
        break;
      }
      totalBytes += next.value.byteLength;
      if (totalBytes > maxBytes) throw new Error('Oversized');
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (!finished) await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

/** Fixed Sanhouse Choice transport. Resolve only inside an enabled research strategy call. */
export function createSanhouseTransport(ports: {
  readonly credentialRef: string;
  readonly resolveSecret: (credentialRef: string) => Promise<string | undefined>;
  readonly fetcher?: typeof fetch;
  readonly maxResponseBytes?: number;
}): (request: JevChoiceRequest, signal: AbortSignal) => Promise<unknown> {
  const { credentialRef, resolveSecret } = ports;
  const fetcher = ports.fetcher ?? fetch;
  const maxResponseBytes = ports.maxResponseBytes ?? DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES;
  const endpoint = validateSanhouseEndpoint(SANHOUSE_DECISIONS_URL);
  return async (request, signal) => {
    try {
      if (
        signal.aborted ||
        !Number.isSafeInteger(maxResponseBytes) ||
        maxResponseBytes < 1 ||
        maxResponseBytes > DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES
      )
        throw new Error('Unavailable');
      const key = await resolveSecret(credentialRef);
      if (!key || /[\p{Cc}]/u.test(key) || signal.aborted) throw new Error('Unavailable');
      const response = await fetcher(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify(request),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('Unavailable');
      }
      return await readBoundedJson(response, maxResponseBytes, signal);
    } catch {
      // No raw error, body, credential, or decision state escapes this boundary.
      throw new Error('Jev decision unavailable');
    }
  };
}
