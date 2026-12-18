export type TargetCircuitState = 'closed' | 'open' | 'half-open';
export type TargetBlockReason = 'rate-limit' | 'server-error' | 'timeout' | 'network';

export interface TargetRuntimeSnapshot {
  readonly targetKey: string;
  readonly circuit: TargetCircuitState;
  readonly blockedUntilMs: number | null;
  readonly reason: TargetBlockReason | null;
  readonly strikes: number;
  readonly consecutiveFailures: number;
  readonly halfOpenSuccesses: number;
  readonly probeInFlight: boolean;
  readonly latencyEmaMs: number | null;
  readonly samples: number;
  readonly updatedAtMs: number;
}

export interface TargetAttemptAdmission {
  readonly allowed: boolean;
  readonly halfOpenProbe?: boolean;
  readonly reason?: 'cooldown' | 'circuit-open';
  readonly untilMs?: number;
}

export interface RoutingTargetStateOptions {
  readonly failureThreshold?: number;
  readonly halfOpenSuccessThreshold?: number;
  readonly backoffScheduleMs?: readonly number[];
  readonly maxRetryAfterSeconds?: number;
  readonly latencyEmaAlpha?: number;
}

export interface RoutingTargetStateStore {
  getState(targetKey: string, now: number): TargetRuntimeSnapshot;
  canAttempt(targetKey: string, now: number): TargetAttemptAdmission;
  acquireProbe(targetKey: string, now: number): TargetAttemptAdmission;
  releaseProbe(targetKey: string, now: number): void;
  recordSuccess(targetKey: string, latencyMs: number, now: number): TargetRuntimeSnapshot;
  recordFailure(
    targetKey: string,
    failure: { readonly cause: TargetBlockReason; readonly retryAfterSeconds?: number },
    now: number,
  ): TargetRuntimeSnapshot;
  reset(targetKey: string, now: number): TargetRuntimeSnapshot;
  resetAll(now: number): void;
  snapshot(now: number): readonly TargetRuntimeSnapshot[];
  snapshotMap(now: number): ReadonlyMap<string, TargetRuntimeSnapshot>;
}

const DEFAULT_BACKOFF_MS: readonly number[] = [30_000, 120_000, 600_000, 3_600_000];
const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_HALF_OPEN_SUCCESS_THRESHOLD = 1;
const DEFAULT_MAX_RETRY_AFTER_SECONDS = 3_600;
const DEFAULT_LATENCY_EMA_ALPHA = 0.25;

interface MutableTargetState {
  targetKey: string;
  circuit: TargetCircuitState;
  blockedUntilMs: number | null;
  reason: TargetBlockReason | null;
  strikes: number;
  consecutiveFailures: number;
  halfOpenSuccesses: number;
  probeInFlight: boolean;
  latencyEmaMs: number | null;
  samples: number;
  updatedAtMs: number;
}

function defaultState(targetKey: string, now: number): MutableTargetState {
  return {
    targetKey,
    circuit: 'closed',
    blockedUntilMs: null,
    reason: null,
    strikes: 0,
    consecutiveFailures: 0,
    halfOpenSuccesses: 0,
    probeInFlight: false,
    latencyEmaMs: null,
    samples: 0,
    updatedAtMs: now,
  };
}

function freezeSnapshot(state: MutableTargetState, now: number): TargetRuntimeSnapshot {
  const effectiveCircuit: TargetCircuitState =
    state.circuit === 'open' && state.blockedUntilMs !== null && now >= state.blockedUntilMs
      ? 'half-open'
      : state.circuit;
  return Object.freeze({
    targetKey: state.targetKey,
    circuit: effectiveCircuit,
    blockedUntilMs: effectiveCircuit === 'open' ? state.blockedUntilMs : null,
    reason: effectiveCircuit === 'closed' ? null : state.reason,
    strikes: state.strikes,
    consecutiveFailures: state.consecutiveFailures,
    halfOpenSuccesses: state.halfOpenSuccesses,
    probeInFlight: state.probeInFlight,
    latencyEmaMs: state.latencyEmaMs,
    samples: state.samples,
    updatedAtMs: state.updatedAtMs,
  });
}

/**
 * Failure-cause-aware cooldown, circuit breaker, half-open single-probe recovery,
 * and latency EMA tracker shared across live routing and dry-run planning.
 */
export function createRoutingTargetStateStore(
  options: RoutingTargetStateOptions = {},
): RoutingTargetStateStore {
  const failureThreshold = Math.max(
    1,
    Math.floor(options.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD),
  );
  const halfOpenSuccessThreshold = Math.max(
    1,
    Math.floor(options.halfOpenSuccessThreshold ?? DEFAULT_HALF_OPEN_SUCCESS_THRESHOLD),
  );
  const backoffScheduleMs =
    options.backoffScheduleMs && options.backoffScheduleMs.length > 0
      ? options.backoffScheduleMs
      : DEFAULT_BACKOFF_MS;
  const maxRetryAfterSeconds = Math.max(
    1,
    Math.floor(options.maxRetryAfterSeconds ?? DEFAULT_MAX_RETRY_AFTER_SECONDS),
  );
  const alpha =
    options.latencyEmaAlpha !== undefined &&
    Number.isFinite(options.latencyEmaAlpha) &&
    options.latencyEmaAlpha > 0 &&
    options.latencyEmaAlpha <= 1
      ? options.latencyEmaAlpha
      : DEFAULT_LATENCY_EMA_ALPHA;

  const states = new Map<string, MutableTargetState>();

  function getOrCreate(targetKey: string, now: number): MutableTargetState {
    let entry = states.get(targetKey);
    if (!entry) {
      entry = defaultState(targetKey, now);
      states.set(targetKey, entry);
    }
    return entry;
  }

  function refreshTransition(entry: MutableTargetState, now: number): void {
    if (entry.circuit === 'open' && entry.blockedUntilMs !== null && now >= entry.blockedUntilMs) {
      entry.circuit = 'half-open';
      entry.halfOpenSuccesses = 0;
      entry.probeInFlight = false;
    }
  }

  function computeBackoffMs(strikes: number, retryAfterSeconds?: number): number {
    if (
      typeof retryAfterSeconds === 'number' &&
      Number.isFinite(retryAfterSeconds) &&
      retryAfterSeconds > 0
    ) {
      return Math.min(maxRetryAfterSeconds, Math.ceil(retryAfterSeconds)) * 1000;
    }
    const index = Math.min(Math.max(0, strikes), backoffScheduleMs.length - 1);
    return backoffScheduleMs[index] ?? 30_000;
  }

  return {
    getState(targetKey, now) {
      const entry = states.get(targetKey);
      if (!entry) return freezeSnapshot(defaultState(targetKey, now), now);
      return freezeSnapshot(entry, now);
    },

    canAttempt(targetKey, now) {
      const entry = states.get(targetKey);
      if (!entry) return { allowed: true };
      const snap = freezeSnapshot(entry, now);
      if (snap.circuit === 'open' && snap.blockedUntilMs !== null) {
        return {
          allowed: false,
          reason: snap.reason === 'rate-limit' ? 'cooldown' : 'circuit-open',
          untilMs: snap.blockedUntilMs,
        };
      }
      if (snap.circuit === 'half-open') {
        if (snap.probeInFlight) {
          return {
            allowed: false,
            reason: 'circuit-open',
            ...(entry.blockedUntilMs !== null ? { untilMs: entry.blockedUntilMs } : {}),
          };
        }
        return { allowed: true, halfOpenProbe: true };
      }
      return { allowed: true };
    },

    acquireProbe(targetKey, now) {
      const entry = states.get(targetKey);
      if (!entry) return { allowed: true };
      refreshTransition(entry, now);
      if (entry.circuit === 'open' && entry.blockedUntilMs !== null) {
        return {
          allowed: false,
          reason: entry.reason === 'rate-limit' ? 'cooldown' : 'circuit-open',
          untilMs: entry.blockedUntilMs,
        };
      }
      if (entry.circuit === 'half-open') {
        if (entry.probeInFlight) {
          return {
            allowed: false,
            reason: 'circuit-open',
            ...(entry.blockedUntilMs !== null ? { untilMs: entry.blockedUntilMs } : {}),
          };
        }
        entry.probeInFlight = true;
        entry.updatedAtMs = now;
        return { allowed: true, halfOpenProbe: true };
      }
      return { allowed: true };
    },

    releaseProbe(targetKey, now) {
      const entry = states.get(targetKey);
      if (!entry?.probeInFlight) return;
      entry.probeInFlight = false;
      entry.updatedAtMs = now;
    },

    recordSuccess(targetKey, latencyMs, now) {
      const entry = getOrCreate(targetKey, now);
      refreshTransition(entry, now);
      entry.probeInFlight = false;
      const safeLatency =
        typeof latencyMs === 'number' && Number.isFinite(latencyMs) && latencyMs >= 0
          ? Math.round(latencyMs)
          : null;
      if (safeLatency !== null) {
        entry.latencyEmaMs =
          entry.latencyEmaMs === null
            ? safeLatency
            : Math.round(alpha * safeLatency + (1 - alpha) * entry.latencyEmaMs);
        entry.samples += 1;
      }
      if (entry.circuit === 'half-open') {
        entry.halfOpenSuccesses += 1;
        if (entry.halfOpenSuccesses >= halfOpenSuccessThreshold) {
          entry.circuit = 'closed';
          entry.blockedUntilMs = null;
          entry.reason = null;
          entry.strikes = 0;
          entry.consecutiveFailures = 0;
          entry.halfOpenSuccesses = 0;
        }
      } else {
        entry.circuit = 'closed';
        entry.blockedUntilMs = null;
        entry.reason = null;
        entry.strikes = 0;
        entry.consecutiveFailures = 0;
      }
      entry.updatedAtMs = now;
      return freezeSnapshot(entry, now);
    },

    recordFailure(targetKey, failure, now) {
      const entry = getOrCreate(targetKey, now);
      refreshTransition(entry, now);
      entry.probeInFlight = false;
      entry.updatedAtMs = now;

      if (failure.cause === 'rate-limit') {
        const cooldownMs = computeBackoffMs(entry.strikes, failure.retryAfterSeconds);
        entry.circuit = 'open';
        entry.blockedUntilMs = now + cooldownMs;
        entry.reason = 'rate-limit';
        entry.strikes += 1;
        entry.consecutiveFailures += 1;
        entry.halfOpenSuccesses = 0;
        return freezeSnapshot(entry, now);
      }

      entry.consecutiveFailures += 1;
      const wasHalfOpen = entry.circuit === 'half-open';
      if (wasHalfOpen || entry.consecutiveFailures >= failureThreshold) {
        const cooldownMs = computeBackoffMs(entry.strikes, failure.retryAfterSeconds);
        entry.circuit = 'open';
        entry.blockedUntilMs = now + cooldownMs;
        entry.reason = failure.cause;
        entry.strikes += 1;
        entry.halfOpenSuccesses = 0;
      }
      return freezeSnapshot(entry, now);
    },

    reset(targetKey, now) {
      const entry = getOrCreate(targetKey, now);
      entry.circuit = 'closed';
      entry.blockedUntilMs = null;
      entry.reason = null;
      entry.strikes = 0;
      entry.consecutiveFailures = 0;
      entry.halfOpenSuccesses = 0;
      entry.probeInFlight = false;
      entry.updatedAtMs = now;
      return freezeSnapshot(entry, now);
    },

    resetAll(now) {
      for (const entry of states.values()) {
        entry.circuit = 'closed';
        entry.blockedUntilMs = null;
        entry.reason = null;
        entry.strikes = 0;
        entry.consecutiveFailures = 0;
        entry.halfOpenSuccesses = 0;
        entry.probeInFlight = false;
        entry.updatedAtMs = now;
      }
    },

    snapshot(now) {
      return [...states.values()]
        .map((entry) => freezeSnapshot(entry, now))
        .sort((a, b) => (a.targetKey < b.targetKey ? -1 : a.targetKey > b.targetKey ? 1 : 0));
    },

    snapshotMap(now) {
      const map = new Map<string, TargetRuntimeSnapshot>();
      for (const [key, entry] of states.entries()) {
        map.set(key, freezeSnapshot(entry, now));
      }
      return map;
    },
  };
}
