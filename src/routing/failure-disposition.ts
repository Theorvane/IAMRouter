import { validRetryAfterSeconds } from '../providers/retry-after.ts';

export type Http404DiagnosticReason =
  | 'openai-model-not-found'
  | 'non-openai-no-usage-404'
  | 'non-openai-host'
  | 'missing-model-not-found-code'
  | 'unexpected-error-type'
  | 'usage-present'
  | 'billing-or-quota-error'
  | 'unrecognized-envelope'
  | 'choices-present'
  | 'content-present'
  | 'stream-data-present'
  | 'non-json'
  | 'oversized-body'
  | 'empty-body'
  | 'invalid-json'
  | 'duplicate-json-key'
  | 'aborted'
  | 'read-error';

export type BillingGuarantee = 'verified-nonbillable' | 'unverified';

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
  /** True only for a non-OpenAI HTTP 404 proven free of usage and generated content/stream data (owner e23045). */
  readonly nonUsageHttp404Fallback?: boolean | undefined;
  /** True for a complete 2xx response proven to carry no answer content or a proven service-error wrapper. */
  readonly nonAnswer?: boolean | undefined;
  /** True when a 429 response explicitly reports hard quota/payment exhaustion rather than transient pressure. */
  readonly hardQuotaOrPayment?: boolean | undefined;
  /** Opt-in only for callers that enforce accountId exclusion across retries (self-service). */
  readonly allowPaymentFailover?: boolean | undefined;
  readonly diagnosticReason?: Http404DiagnosticReason | undefined;
}

export interface ClassifiedRoutingFailure {
  readonly disposition: FailureDisposition;
  readonly cause: FailureCause;
  readonly healthSignal: FailureHealthSignal;
  readonly retryAfterSeconds?: number;
  readonly httpStatus?: number;
  readonly billingGuarantee?: BillingGuarantee;
  readonly nonAnswer?: boolean;
  readonly diagnosticReason?: Http404DiagnosticReason;
}

const NON_RETRYABLE_CLIENT_STATUSES = new Set([
  400, 401, 403, 404, 405, 406, 409, 410, 413, 415, 422,
]);

function safeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;
}

/**
 * Classifies an upstream failure into an automatic failover or stop disposition.
 * Retryable upstream failures (HTTP 429, 5xx, 408, network/timeout) fail over when
 * no response content has been delivered to the caller. HTTP 404 fails over when:
 * 1. An authoritative provider contract verified a nonbillable model-missing rejection
 *    (`verifiedNonbillableModelMissing === true && possiblyBilled === false`), OR
 * 2. Owner-approved cross-provider fallback (`nonUsageHttp404Fallback === true`) proved
 *    no usage and no generated content/stream data; billing remains honestly `unverified`.
 * A complete pre-delivery HTTP 402 payment rejection fails over with exact status 402 and
 * unverified billing only when the caller opts into accountId exclusion; otherwise it stays
 * terminal. Abort, delivered content, hard quota, incomplete 2xx/429, deadline,
 * accounting/audit failure and exhaustion stay terminal. Other 4xx and unclassified errors stop.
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
      ...(httpStatus === 404 ? { diagnosticReason: 'aborted' as const } : {}),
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
      ...(input.diagnosticReason === undefined ? {} : { diagnosticReason: input.diagnosticReason }),
    };
  }

  if (input.hardQuotaOrPayment === true) {
    return {
      disposition: 'stop',
      cause: 'other',
      healthSignal: 'none',
      ...(httpStatus === undefined ? {} : { httpStatus }),
    };
  }

  if (input.nonAnswer === true) {
    return {
      disposition: 'failover',
      cause: 'other',
      healthSignal: 'none',
      ...(httpStatus === undefined ? {} : { httpStatus }),
      billingGuarantee: 'unverified',
      nonAnswer: true,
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
      billingGuarantee: 'verified-nonbillable',
      diagnosticReason: input.diagnosticReason ?? 'openai-model-not-found',
    };
  }

  if (httpStatus === 404 && input.nonUsageHttp404Fallback === true) {
    return {
      disposition: 'failover',
      cause: 'model-not-found',
      healthSignal: 'circuit-failure',
      httpStatus: 404,
      billingGuarantee: 'unverified',
      diagnosticReason: input.diagnosticReason ?? 'non-openai-no-usage-404',
    };
  }

  if (httpStatus === 402 && input.allowPaymentFailover === true) {
    return {
      disposition: 'failover',
      cause: 'client-error',
      healthSignal: 'cooldown',
      httpStatus: 402,
      billingGuarantee: 'unverified',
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
      ...(input.diagnosticReason === undefined ? {} : { diagnosticReason: input.diagnosticReason }),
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
