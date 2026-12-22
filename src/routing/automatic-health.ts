export interface HealthDestination {
  readonly id: string;
  readonly transportProviderId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly region?: string;
}
export interface HealthPolicy {
  readonly version: string;
  readonly mode: 'passive' | 'status' | 'both';
  readonly windowMs: number;
  readonly freshnessMs: number;
  readonly minimumSamples: number;
  readonly maxSamples: number;
  readonly maxFailurePermille: number;
  readonly pollIntervalMs: number;
  readonly timeoutMs: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
}
export interface HealthEvidence {
  readonly destination: HealthDestination;
  readonly policyVersion: string;
  readonly healthy: boolean;
  readonly reason: 'healthy' | 'missing-or-insufficient' | 'unhealthy' | 'closed';
  readonly passiveObservedAt: number | null;
  readonly statusObservedAt: number | null;
}
interface Sample {
  id: string;
  observedAt: number;
  outcome: 'success' | 'failure';
}
interface Status {
  observedAt: number;
  state: 'operational' | 'degraded' | 'unavailable';
}
interface Target {
  readonly destination: HealthDestination;
  samples: Sample[];
  status: Status | undefined;
  latestStatus: Status | undefined;
  latestPassive: number;
  nextPoll: number;
  backoff: number;
  busy: boolean;
  generation: number;
  controller: AbortController | undefined;
}
export class InvalidHealthInput extends Error {
  constructor() {
    super('Invalid health collector input');
    this.name = 'InvalidHealthInput';
  }
}
function fields(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw new InvalidHealthInput();
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(value).some(
      (key) => typeof key !== 'string' || ![...required, ...optional].includes(key),
    ) ||
    required.some((key) => !Object.hasOwn(descriptors, key)) ||
    Object.values(descriptors).some((d) => !d.enumerable || !Object.hasOwn(d, 'value'))
  )
    throw new InvalidHealthInput();
  return Object.fromEntries(Object.entries(descriptors).map(([key, d]) => [key, d.value]));
}
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(value))
    throw new InvalidHealthInput();
  return value;
}
function integer(value: unknown, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  )
    throw new InvalidHealthInput();
  return value;
}
export function captureHealthPolicy(input: unknown): HealthPolicy {
  const p = fields(input, [
    'version',
    'mode',
    'windowMs',
    'freshnessMs',
    'minimumSamples',
    'maxSamples',
    'maxFailurePermille',
    'pollIntervalMs',
    'timeoutMs',
    'backoffBaseMs',
    'backoffMaxMs',
  ]);
  if (p.mode !== 'passive' && p.mode !== 'status' && p.mode !== 'both')
    throw new InvalidHealthInput();
  const duration = (key: string) => integer(p[key], 1, 2147483647);
  const captured: HealthPolicy = {
    version: identifier(p.version),
    mode: p.mode,
    windowMs: duration('windowMs'),
    freshnessMs: duration('freshnessMs'),
    minimumSamples: integer(p.minimumSamples, 1, 10000),
    maxSamples: integer(p.maxSamples, 1, 10000),
    maxFailurePermille: integer(p.maxFailurePermille, 0, 1000),
    pollIntervalMs: duration('pollIntervalMs'),
    timeoutMs: duration('timeoutMs'),
    backoffBaseMs: duration('backoffBaseMs'),
    backoffMaxMs: duration('backoffMaxMs'),
  };
  if (
    captured.freshnessMs > captured.windowMs ||
    captured.minimumSamples > captured.maxSamples ||
    captured.backoffBaseMs > captured.backoffMaxMs
  )
    throw new InvalidHealthInput();
  return captured;
}
function destination(input: unknown): HealthDestination {
  const d = fields(
    input,
    ['id', 'transportProviderId', 'providerId', 'upstreamModelId'],
    ['region'],
  );
  return Object.freeze({
    id: identifier(d.id),
    transportProviderId: identifier(d.transportProviderId),
    providerId: identifier(d.providerId),
    upstreamModelId: identifier(d.upstreamModelId),
    ...(d.region === undefined ? {} : { region: identifier(d.region) }),
  });
}
/** Opt-in trusted instrumentation only; no network, credential, inference or gateway port. */
export function createHealthCollector(ports: {
  readonly policy: HealthPolicy;
  readonly destinations: readonly HealthDestination[];
  readonly now: () => number;
  readonly readStatus?: (destination: HealthDestination, signal: AbortSignal) => Promise<unknown>;
}) {
  const policy = captureHealthPolicy(ports.policy);
  const { now, readStatus } = ports;
  if (
    typeof now !== 'function' ||
    (policy.mode !== 'passive' && typeof readStatus !== 'function') ||
    !Array.isArray(ports.destinations) ||
    ports.destinations.length > 1024
  )
    throw new InvalidHealthInput();
  const targets = new Map<string, Target>();
  for (const input of ports.destinations) {
    const captured = destination(input);
    if (targets.has(captured.id)) throw new InvalidHealthInput();
    targets.set(captured.id, {
      destination: captured,
      samples: [],
      status: undefined,
      latestStatus: undefined,
      latestPassive: -1,
      nextPoll: 0,
      backoff: 0,
      busy: false,
      generation: 0,
      controller: undefined,
    });
  }
  let closed = false,
    running = false,
    previousTime = -1;
  const lifetime = new AbortController();
  function invalidate(target: Target) {
    target.generation++;
    target.status = undefined;
    target.latestStatus = undefined;
    target.samples = [];
    target.latestPassive = -1;
    target.controller?.abort();
  }
  function clock(): number {
    let time: number;
    try {
      time = integer(now());
    } catch {
      for (const target of targets.values()) invalidate(target);
      throw new InvalidHealthInput();
    }
    if (time < previousTime)
      for (const target of targets.values()) {
        invalidate(target);
        target.nextPoll = 0;
      }
    previousTime = time;
    return time;
  }
  function targetFor(id: string): Target {
    const target = targets.get(id);
    if (!target) throw new InvalidHealthInput();
    return target;
  }
  function fresh(observedAt: number, time: number) {
    return observedAt <= time && time - observedAt < policy.freshnessMs;
  }
  function prune(target: Target, time: number) {
    target.samples = target.samples.filter(
      (sample) => fresh(sample.observedAt, time) && time - sample.observedAt < policy.windowMs,
    );
  }
  function scheduleFailure(target: Target, time: number) {
    target.status = undefined;
    target.backoff =
      target.backoff === 0
        ? policy.backoffBaseMs
        : Math.min(policy.backoffMaxMs, target.backoff * 2);
    target.nextPoll = Math.min(Number.MAX_SAFE_INTEGER, time + target.backoff);
  }
  function evidence(id: string): HealthEvidence {
    const target = targetFor(id),
      time = clock();
    prune(target, time);
    const passiveRequired = policy.mode !== 'status',
      statusRequired = policy.mode !== 'passive';
    const enough = !passiveRequired || target.samples.length >= policy.minimumSamples;
    const statusFresh =
      !statusRequired || (target.status !== undefined && fresh(target.status.observedAt, time));
    const failures = target.samples.filter((s) => s.outcome === 'failure').length;
    const passing =
      (!passiveRequired || failures * 1000 <= target.samples.length * policy.maxFailurePermille) &&
      (!statusRequired || target.status?.state === 'operational');
    const healthy = !closed && enough && statusFresh && passing;
    return Object.freeze({
      destination: target.destination,
      policyVersion: policy.version,
      healthy,
      reason: closed
        ? 'closed'
        : !enough || !statusFresh
          ? 'missing-or-insufficient'
          : passing
            ? 'healthy'
            : 'unhealthy',
      passiveObservedAt: target.samples.at(-1)?.observedAt ?? null,
      statusObservedAt: target.status?.observedAt ?? null,
    });
  }
  function ingest(id: string, input: unknown): boolean {
    const target = targetFor(id),
      time = clock();
    if (closed || policy.mode === 'status') return false;
    try {
      const event = fields(input, ['id', 'observedAt', 'outcome']);
      const sampleId = identifier(event.id),
        observedAt = integer(event.observedAt);
      if (
        (event.outcome !== 'success' && event.outcome !== 'failure') ||
        !fresh(observedAt, time) ||
        observedAt <= target.latestPassive ||
        target.samples.some((s) => s.id === sampleId)
      )
        return false;
      prune(target, time);
      target.samples.push({ id: sampleId, observedAt, outcome: event.outcome });
      target.latestPassive = observedAt;
      if (target.samples.length > policy.maxSamples) target.samples.shift();
      return true;
    } catch {
      return false;
    }
  }
  async function collect(id: string, signal?: AbortSignal): Promise<void> {
    const target = targetFor(id),
      time = clock();
    if (closed || policy.mode === 'passive') return;
    if (signal?.aborted) {
      target.generation++;
      target.controller?.abort();
      scheduleFailure(target, time);
      return;
    }
    if (target.busy || time < target.nextPoll || !readStatus) return;
    const controller = new AbortController();
    target.controller = controller;
    target.busy = true;
    const generation = ++target.generation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener = () => {};
    const cancelled = new Promise<never>((_resolve, reject) => {
      abortListener = () => reject(new InvalidHealthInput());
      controller.signal.addEventListener('abort', abortListener, { once: true });
    });
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    lifetime.signal.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(cancel, policy.timeoutMs);
    const reading = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new InvalidHealthInput();
      return readStatus(target.destination, controller.signal);
    });
    // Keep the slot occupied even after a timeout until the reader actually settles.
    void reading.then(
      () => {
        target.busy = false;
      },
      () => {
        target.busy = false;
      },
    );
    try {
      const response = await Promise.race([reading, cancelled]);
      const completedAt = clock();
      if (closed || controller.signal.aborted || generation !== target.generation) return;
      const metadata = fields(response, ['observedAt', 'state']);
      const observedAt = integer(metadata.observedAt);
      if (
        !fresh(observedAt, completedAt) ||
        (metadata.state !== 'operational' &&
          metadata.state !== 'degraded' &&
          metadata.state !== 'unavailable')
      )
        throw new InvalidHealthInput();
      if (
        target.latestStatus &&
        (observedAt < target.latestStatus.observedAt ||
          (observedAt === target.latestStatus.observedAt &&
            metadata.state !== target.latestStatus.state))
      )
        throw new InvalidHealthInput();
      target.status = { observedAt, state: metadata.state };
      target.latestStatus = target.status;
      target.backoff = 0;
      target.nextPoll = Math.min(Number.MAX_SAFE_INTEGER, completedAt + policy.pollIntervalMs);
    } catch {
      if (!closed && generation === target.generation) scheduleFailure(target, clock());
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', abortListener);
      signal?.removeEventListener('abort', cancel);
      lifetime.signal.removeEventListener('abort', cancel);
      if (target.controller === controller) target.controller = undefined;
    }
  }
  async function run(signal: AbortSignal): Promise<void> {
    if (running) throw new InvalidHealthInput();
    if (closed || signal.aborted) return;
    running = true;
    try {
      while (!closed && !signal.aborted) {
        for (const id of targets.keys()) {
          if (closed || signal.aborted) break;
          await collect(id, signal);
        }
        if (closed || signal.aborted) break;
        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            lifetime.signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, policy.pollIntervalMs);
          signal.addEventListener('abort', finish, { once: true });
          lifetime.signal.addEventListener('abort', finish, { once: true });
        });
      }
    } finally {
      running = false;
    }
  }
  function close() {
    closed = true;
    lifetime.abort();
    for (const target of targets.values()) invalidate(target);
  }
  return { ingest, evidence, collect, run, close };
}
