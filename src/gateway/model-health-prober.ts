import {
  classifyModelHealthFailure,
  type ModelHealthCooldownKind,
  type ModelHealthPolicyOptions,
  type ModelHealthReasonCode,
  type ModelHealthStatus,
} from '../routing/model-health-policy.ts';

export const DEFAULT_MAX_PROBE_BATCH_SIZE = 20;
export const HARD_MAX_PROBE_BATCH_SIZE = 100;
export const DEFAULT_PROBE_MIN_INTERVAL_MS = 2_000;
/** Max signed 32-bit timer delay supported by Node.js setTimeout/setInterval without overflow. */
export const MAX_SAFE_TIMER_MS = 2_147_483_647;

export class ProbeConfirmationRequiredError extends Error {
  constructor() {
    super(
      'Model health probe refused: explicit confirmBillingRisk=true is required because max_tokens:1 requests may incur billing or consume provider quota.',
    );
    this.name = 'ProbeConfirmationRequiredError';
  }
}

export class ProbeBatchLimitExceededError extends Error {
  readonly requestedCount: number;
  readonly maxBatchSize: number;

  constructor(requestedCount: number, maxBatchSize: number) {
    super(
      `Model health probe batch size ${requestedCount} exceeds cap ${maxBatchSize}; refusing unbounded bulk probe.`,
    );
    this.name = 'ProbeBatchLimitExceededError';
    this.requestedCount = requestedCount;
    this.maxBatchSize = maxBatchSize;
  }
}

export interface ModelHealthProbeTarget {
  readonly accountId: string;
  readonly modelId: string;
  readonly origin: string;
}

export interface ModelHealthProbeRequest {
  readonly accountId: string;
  readonly modelId: string;
  readonly origin: string;
  readonly maxTokens: 1;
  readonly messages: readonly [{ readonly role: 'user'; readonly content: 'ping' }];
}

export interface ModelHealthProbeTransportResult {
  readonly httpStatus?: number | undefined;
  readonly errorCode?: string | undefined;
  /** Used purely for modality mismatch classification and discarded immediately. */
  readonly errorMessage?: string | undefined;
  readonly retryAfterSeconds?: number | undefined;
  readonly timeout?: boolean | undefined;
  readonly networkError?: boolean | undefined;
  readonly modalityMismatch?: boolean | undefined;
}

export interface ModelHealthProbeOutcome {
  readonly accountId: string;
  readonly modelId: string;
  readonly status: ModelHealthStatus;
  readonly cooldownKind: ModelHealthCooldownKind;
  readonly cooldownMs: number;
  readonly cooldownUntilMs: number | null;
  readonly httpStatus: number | null;
  readonly reasonCode: ModelHealthReasonCode;
  readonly latencyMs: number;
  readonly checkedAtMs: number;
}

export interface ModelHealthProbeRecordInput {
  readonly accountId: string;
  readonly modelId: string;
  readonly status: ModelHealthStatus;
  readonly cooldownKind: ModelHealthCooldownKind;
  readonly cooldownUntilMs: number | null;
  readonly httpStatus: number | null;
  readonly reasonCode: ModelHealthReasonCode;
  readonly checkedAtMs: number;
  readonly source: 'probe';
  readonly latencyMs: number;
  readonly recordHistory: true;
}

export interface ModelHealthProberOptions {
  readonly transport: (
    request: ModelHealthProbeRequest,
    signal: AbortSignal,
  ) => Promise<ModelHealthProbeTransportResult>;
  /** Optional SSRF/origin validator hook (injected cleanly in Phase 3). */
  readonly validateOrigin?: ((origin: string) => void | Promise<void>) | undefined;
  readonly recordResult?: ((input: ModelHealthProbeRecordInput) => Promise<void>) | undefined;
  readonly maxBatchSize?: number | undefined;
  readonly minIntervalMs?: number | undefined;
  readonly policy?: ModelHealthPolicyOptions | undefined;
  readonly now?: (() => number) | undefined;
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | undefined;
}

export interface RunProbeBatchInput {
  readonly targets: readonly ModelHealthProbeTarget[];
  readonly confirmBillingRisk: boolean;
  readonly signal?: AbortSignal | undefined;
}

export interface RunProbeBatchResult {
  readonly results: readonly ModelHealthProbeOutcome[];
  readonly cancelled: boolean;
  readonly skipped: number;
}

export interface ModelHealthProber {
  runBatch(input: RunProbeBatchInput): Promise<RunProbeBatchResult>;
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return;
  const deadline = Date.now() + ms;
  while (true) {
    if (signal?.aborted) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    const chunkMs = Math.min(MAX_SAFE_TIMER_MS, remaining);
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, chunkMs);
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return false;
}

function clampMaxBatchSize(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return DEFAULT_MAX_PROBE_BATCH_SIZE;
  }
  return Math.min(HARD_MAX_PROBE_BATCH_SIZE, Math.floor(value));
}

function validateMinIntervalMs(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PROBE_MIN_INTERVAL_MS;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError('Probe minIntervalMs must be a finite non-negative number.');
  }
  const floored = Math.floor(value);
  if (floored > MAX_SAFE_TIMER_MS) {
    throw new RangeError(`Probe minIntervalMs must not exceed ${MAX_SAFE_TIMER_MS} ms.`);
  }
  return floored;
}

function snapshotTargets(
  targets: readonly ModelHealthProbeTarget[],
  maxBatchSize: number,
): ModelHealthProbeTarget[] {
  if (!Array.isArray(targets)) {
    throw new TypeError('Probe targets must be an array.');
  }
  const rawLength = targets.length;
  // Enforce batch cap before reading or copying any entry.
  if (rawLength > maxBatchSize) {
    throw new ProbeBatchLimitExceededError(rawLength, maxBatchSize);
  }
  const snapshot: ModelHealthProbeTarget[] = [];
  for (let i = 0; i < rawLength; i += 1) {
    if (i >= maxBatchSize) {
      throw new ProbeBatchLimitExceededError(rawLength, maxBatchSize);
    }
    const entry = targets[i];
    if (typeof entry !== 'object' || entry === null) {
      throw new TypeError('Probe target must be an object.');
    }
    const accountId = entry.accountId;
    const modelId = entry.modelId;
    const origin = entry.origin;
    if (
      typeof accountId !== 'string' ||
      typeof modelId !== 'string' ||
      typeof origin !== 'string'
    ) {
      throw new TypeError('Probe target fields must be strings.');
    }
    snapshot.push(Object.freeze({ accountId, modelId, origin }));
  }
  return snapshot;
}

/**
 * Opt-in, bounded, rate-limited `max_tokens: 1` model health prober.
 * - Fails closed without explicit `confirmBillingRisk: true`.
 * - Enforces hard batch cap (never auto bulk-probes 2,218+ models).
 * - Enforces per-account concurrency=1 and per-account minimum interval.
 * - Supports `AbortSignal` cancellation and never returns/logs raw bodies or keys.
 */
export function createModelHealthProber(options: ModelHealthProberOptions): ModelHealthProber {
  const maxBatchSize = clampMaxBatchSize(options.maxBatchSize);
  const minIntervalMs = validateMinIntervalMs(options.minIntervalMs);
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;

  // Per-account serialization queues guarantee concurrency=1 across overlapping batches.
  const accountChains = new Map<string, Promise<void>>();
  const accountNextAllowedAtMs = new Map<string, number>();

  async function withAccountSlot<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    const previous = accountChains.get(accountId) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    accountChains.set(accountId, chained);

    await previous;
    try {
      return await task();
    } finally {
      release?.();
      if (accountChains.get(accountId) === chained) {
        accountChains.delete(accountId);
      }
    }
  }

  async function probeOne(
    target: ModelHealthProbeTarget,
    signal: AbortSignal,
  ): Promise<ModelHealthProbeOutcome | 'cancelled'> {
    if (signal.aborted) return 'cancelled';

    if (options.validateOrigin) {
      try {
        await options.validateOrigin(target.origin);
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return 'cancelled';
        const checkedAtMs = now();
        const cooldownUntilMs = checkedAtMs + 30_000;
        const blocked: ModelHealthProbeOutcome = Object.freeze({
          accountId: target.accountId,
          modelId: target.modelId,
          status: 'error',
          cooldownKind: 'short',
          cooldownMs: 30_000,
          cooldownUntilMs,
          httpStatus: null,
          reasonCode: 'origin_blocked',
          latencyMs: 0,
          checkedAtMs,
        });
        await options.recordResult?.({
          accountId: blocked.accountId,
          modelId: blocked.modelId,
          status: blocked.status,
          cooldownKind: blocked.cooldownKind,
          cooldownUntilMs: blocked.cooldownUntilMs,
          httpStatus: blocked.httpStatus,
          reasonCode: blocked.reasonCode,
          checkedAtMs: blocked.checkedAtMs,
          source: 'probe',
          latencyMs: blocked.latencyMs,
          recordHistory: true,
        });
        return blocked;
      }
      if (signal.aborted) return 'cancelled';
    }

    if (minIntervalMs > 0) {
      const nextAllowed = accountNextAllowedAtMs.get(target.accountId) ?? 0;
      const waitMs = nextAllowed - now();
      if (waitMs > 0) {
        await sleep(waitMs, signal);
        if (signal.aborted) return 'cancelled';
      }
    }

    if (signal.aborted) return 'cancelled';

    const startedAtMs = now();
    accountNextAllowedAtMs.set(target.accountId, startedAtMs + minIntervalMs);

    const request: ModelHealthProbeRequest = Object.freeze({
      accountId: target.accountId,
      modelId: target.modelId,
      origin: target.origin,
      maxTokens: 1,
      messages: Object.freeze([Object.freeze({ role: 'user', content: 'ping' })] as const),
    });

    let transportResult: ModelHealthProbeTransportResult;
    try {
      transportResult = await options.transport(request, signal);
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        return 'cancelled';
      }
      transportResult = { networkError: true };
    }

    if (signal.aborted && (transportResult.networkError || transportResult.timeout)) {
      return 'cancelled';
    }

    const finishedAtMs = now();
    const latencyMs = Math.max(0, finishedAtMs - startedAtMs);
    const classified = classifyModelHealthFailure(transportResult, options.policy);
    const httpStatus =
      typeof transportResult.httpStatus === 'number' &&
      Number.isSafeInteger(transportResult.httpStatus) &&
      transportResult.httpStatus >= 100 &&
      transportResult.httpStatus <= 599
        ? transportResult.httpStatus
        : null;
    const cooldownUntilMs =
      classified.cooldownKind === 'none' ? null : finishedAtMs + classified.cooldownMs;

    const outcome: ModelHealthProbeOutcome = Object.freeze({
      accountId: target.accountId,
      modelId: target.modelId,
      status: classified.status,
      cooldownKind: classified.cooldownKind,
      cooldownMs: classified.cooldownMs,
      cooldownUntilMs,
      httpStatus,
      reasonCode: classified.reasonCode,
      latencyMs,
      checkedAtMs: finishedAtMs,
    });

    await options.recordResult?.({
      accountId: outcome.accountId,
      modelId: outcome.modelId,
      status: outcome.status,
      cooldownKind: outcome.cooldownKind,
      cooldownUntilMs: outcome.cooldownUntilMs,
      httpStatus: outcome.httpStatus,
      reasonCode: outcome.reasonCode,
      checkedAtMs: outcome.checkedAtMs,
      source: 'probe',
      latencyMs: outcome.latencyMs,
      recordHistory: true,
    });

    return outcome;
  }

  return {
    async runBatch(input) {
      if (input.confirmBillingRisk !== true) {
        throw new ProbeConfirmationRequiredError();
      }
      // Enforce batch cap and snapshot targets/primitive fields synchronously before any await
      // so oversized inputs are rejected without iterating entries and mutations cannot swap targets.
      const targets = snapshotTargets(input.targets, maxBatchSize);

      const signal = input.signal ?? new AbortController().signal;
      const results: ModelHealthProbeOutcome[] = [];
      let cancelled = false;
      let skipped = 0;

      for (const target of targets) {
        if (signal.aborted) {
          cancelled = true;
          skipped += 1;
          continue;
        }
        const outcome = await withAccountSlot(target.accountId, () => probeOne(target, signal));
        if (outcome === 'cancelled') {
          cancelled = true;
          skipped += 1;
          continue;
        }
        results.push(outcome);
      }

      return Object.freeze({
        results: Object.freeze(results),
        cancelled,
        skipped,
      });
    },
  };
}

export interface ModelHealthProbeSchedulerOptions {
  /** Defaults to false: background probing is strictly opt-in. */
  readonly enabled?: boolean | undefined;
  readonly confirmBillingRisk?: boolean | undefined;
  readonly intervalMs: number;
  readonly runTick: (signal: AbortSignal) => Promise<void>;
  /** Receives only a closed-set safe failure code, never raw error text or secrets. */
  readonly onTickError?: ((code: 'tick_failed') => void) | undefined;
}

export interface ModelHealthProbeScheduler {
  start(): { readonly active: boolean };
  stop(): void;
}

/**
 * Optional background scheduler helper. Disabled by default and fails closed
 * without `confirmBillingRisk: true` when explicitly enabled.
 */
export function createModelHealthProbeScheduler(
  options: ModelHealthProbeSchedulerOptions,
): ModelHealthProbeScheduler {
  const enabled = options.enabled === true;
  if (enabled && options.confirmBillingRisk !== true) {
    throw new ProbeConfirmationRequiredError();
  }
  if (
    typeof options.intervalMs !== 'number' ||
    !Number.isFinite(options.intervalMs) ||
    options.intervalMs < 1_000 ||
    Math.floor(options.intervalMs) > MAX_SAFE_TIMER_MS
  ) {
    throw new RangeError(`Scheduler intervalMs must be between 1000 and ${MAX_SAFE_TIMER_MS} ms.`);
  }
  const intervalMs = Math.floor(options.intervalMs);

  let timer: ReturnType<typeof setInterval> | undefined;
  let controller: AbortController | undefined;
  let running = false;

  function notifyTickError(): void {
    try {
      const result: unknown = options.onTickError?.('tick_failed');
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        'then' in result &&
        typeof (result as PromiseLike<unknown>).then === 'function'
      ) {
        void Promise.resolve(result).catch(() => {
          // Monitoring callback rejection must never crash the scheduler loop.
        });
      }
    } catch {
      // Monitoring callback must never crash the scheduler loop.
    }
  }

  return {
    start() {
      if (!enabled) return Object.freeze({ active: false });
      if (timer) return Object.freeze({ active: true });
      controller = new AbortController();
      const activeSignal = controller.signal;
      timer = setInterval(() => {
        if (running || activeSignal.aborted) return;
        running = true;
        let tickPromise: Promise<void>;
        try {
          tickPromise = Promise.resolve(options.runTick(activeSignal));
        } catch {
          running = false;
          notifyTickError();
          return;
        }
        void tickPromise
          .catch(() => {
            notifyTickError();
          })
          .finally(() => {
            running = false;
          });
      }, intervalMs);
      timer.unref?.();
      return Object.freeze({ active: true });
    },
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      if (controller) {
        controller.abort();
        controller = undefined;
      }
    },
  };
}
