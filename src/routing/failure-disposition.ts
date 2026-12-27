import { validRetryAfterSeconds } from '../providers/retry-after.ts';

export type FailureCause =
  | 'rate-limit'
  | 'server-error'
  | 'timeout'
  | 'network'
  | 'model-not-found'
  | 'client-error'
  | 'content-delivered'
  | 'aborted'
  | 'other';

export type FailureDisposition = 'failover' | 'stop';
export type FailureHealthSignal = 'cooldown' | 'circuit-failure' | 'none';

export interface ClassifyRoutingFailureInput {
  readonly category: 'rate-limit' | 'server-error' | 'timeout' | 'other' | 'upstream';
  readonly httpStatus?: number | undefined;
  readonly contentDelivered?: boolean | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly clientAborted?: boolean | undefined;
  readonly networkError?: boolean | undefined;
  readonly possiblyBilled?: boolean | undefined;
  /** True only when an authoritative provider contract verified a nonbillable model-missing 404. */
  readonly verifiedNonbillableModelMissing?: boolean | undefined;
}

export interface ClassifiedRoutingFailure {
  readonly disposition: FailureDisposition;
  readonly cause: FailureCause;
  readonly healthSignal: FailureHealthSignal;
  readonly retryAfterSeconds?: number;
  readonly httpStatus?: number;
}

const NON_RETRYABLE_CLIENT_STATUSES = new Set([
  400, 401, 402, 403, 404, 405, 406, 409, 410, 413, 415, 422,
]);

function safeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

/**
 * Classifies an upstream failure into an automatic failover or stop disposition.
 * Retryable upstream failures (HTTP 429, 5xx, 408, network/timeout) fail over when
 * no response content has been delivered to the caller. HTTP 404 fails over ONLY when
 * an authoritative provider-specific contract explicitly proved a nonbillable
 * model-missing rejection (`verifiedNonbillableModelMissing === true && possiblyBilled === false`).
 * Unverified/ambiguous 404s, non-retryable client errors (400/401/403/422), post-content
 * failures, caller aborts, and unclassified errors stop immediately.
 */
export function classifyRoutingFailure(
  input: ClassifyRoutingFailureInput,
): ClassifiedRoutingFailure {
  const httpStatus = safeHttpStatus(input.httpStatus);
  const retryAfter = validRetryAfterSeconds(input.retryAfterSeconds)
    ? input.retryAfterSeconds
    : undefined;

  if (input.clientAborted === true) {
    return {
      disposition: 'stop',
      cause: 'aborted',
      healthSignal: 'none',
      ...(httpStatus === undefined ? {} : { httpStatus }),
    };
  }

  if (input.contentDelivered === true) {
    const serverOrTimeout =
      input.category === 'server-error' ||
      input.category === 'timeout' ||
      (httpStatus !== undefined && httpStatus >= 500);
    return {
      disposition: 'stop',
      cause: 'content-delivered',
      healthSignal: serverOrTimeout ? 'circuit-failure' : 'none',
      ...(httpStatus === undefined ? {} : { httpStatus }),
    };
  }

  if (
    httpStatus === 404 &&
    input.verifiedNonbillableModelMissing === true &&
    input.possiblyBilled === false
  ) {
    return {
      disposition: 'failover',
      cause: 'model-not-found',
      healthSignal: 'circuit-failure',
      httpStatus: 404,
    };
  }

  if (
    httpStatus !== undefined &&
    httpStatus >= 400 &&
    httpStatus < 500 &&
    httpStatus !== 408 &&
    httpStatus !== 429
  ) {
    return {
      disposition: 'stop',
      cause: NON_RETRYABLE_CLIENT_STATUSES.has(httpStatus) ? 'client-error' : 'client-error',
      healthSignal: 'none',
      httpStatus,
    };
  }

  if (httpStatus === 429 || input.category === 'rate-limit') {
    return {
      disposition: 'failover',
      cause: 'rate-limit',
      healthSignal: 'cooldown',
      ...(retryAfter === undefined ? {} : { retryAfterSeconds: retryAfter }),
      ...(httpStatus === undefined ? { httpStatus: 429 } : { httpStatus }),
    };
  }

  if ((httpStatus !== undefined && httpStatus >= 500) || input.category === 'server-error') {
    return {
      disposition: 'failover',
      cause: 'server-error',
      healthSignal: 'circuit-failure',
      ...(httpStatus === 503 && retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}),
      ...(httpStatus === undefined ? {} : { httpStatus }),
    };
  }

  if (httpStatus === 408 || input.category === 'timeout') {
    return {
      disposition: 'failover',
      cause: 'timeout',
      healthSignal: 'circuit-failure',
      ...(httpStatus === undefined ? {} : { httpStatus }),
    };
  }

  if (input.networkError === true) {
    return {
      disposition: 'failover',
      cause: 'network',
      healthSignal: 'circuit-failure',
    };
  }

  return {
    disposition: 'stop',
    cause: 'other',
    healthSignal: 'none',
    ...(httpStatus === undefined ? {} : { httpStatus }),
  };
}
