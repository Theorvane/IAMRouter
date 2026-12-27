import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import { isExecutableProviderDestination } from './destination-policy.ts';

const id = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const positive = z.number().int().min(1).max(2147483647);
const timestamp = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const endpoint = z.strictObject({
  origin: z
    .string()
    .max(2048)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          isExecutableProviderDestination(undefined, value) &&
          url.protocol === 'https:' &&
          url.origin === value &&
          !url.port &&
          !url.username &&
          !url.password &&
          !isIP(url.hostname) &&
          /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(url.hostname) &&
          !/(?:^|\.)(?:localhost|local|internal|home|lan)$/u.test(url.hostname) &&
          !url.hostname.endsWith('.home.arpa')
        );
      } catch {
        return false;
      }
    }),
  path: z
    .string()
    .max(2048)
    .refine(
      (value) =>
        /^\/(?:[A-Za-z0-9._~-]+\/)*chat\/completions$/u.test(value) &&
        !value.split('/').some((part) => part === '.' || part === '..'),
    ),
});
/** Syntax capture only, never approval or a network permit. */
export function capturePublicEndpointTarget(input: unknown) {
  try {
    const parsed = endpoint.safeParse(input);
    if (!parsed.success) return fail();
    return Object.freeze(parsed.data);
  } catch {
    return fail();
  }
}
const bindingSchema = z.strictObject({
  version: z.literal('administrator-chat-endpoint-v1'),
  bindingId: id,
  registryPin: z.strictObject({ revision: id, digest: hash }),
  generation: positive,
  sourceContract: z.strictObject({ family: z.literal('openai-compatible'), digest: hash }),
  sourceCredentialRowRef: z.string().regex(/^credential-row-[1-9][0-9]*$/u),
  sourceModelRowRef: z.string().regex(/^models-[1-9][0-9]*$/u),
  candidateId: id,
  modelAlias: id,
  upstreamModelId: id,
  transportProviderId: id,
  finalProviderId: id,
  credentialRef: id,
  endpoint,
  auth: z.strictObject({ scheme: z.literal('bearer') }),
  capability: z.literal('nonstream-text-v1'),
  maxInputBytes: positive.max(1048576),
  maxWireBytes: positive.max(1048576),
  maxResponseBytes: positive.max(1048576),
  maxMessages: positive.max(1024),
  maxOutputTokens: positive,
  deadlineMs: positive,
});
const unsignedSchema = z.strictObject({
  version: z.literal('admitted-endpoint-record-v1'),
  binding: bindingSchema,
  attempt: z.strictObject({
    admissionId: id,
    requestId: id,
    routeVersion: id,
    principalId: id,
    proxyCredentialId: id,
    reservationId: id,
    reservationOwner: z.strictObject({ principalId: id, credentialId: id }),
    fencingToken: id,
    attemptId: id,
    intentId: id,
    candidateId: id,
    modelAlias: id,
    upstreamModelId: id,
    transportProviderId: id,
    finalProviderId: id,
    credentialRef: id,
  }),
  requestDigest: hash,
  requestBinding: z
    .string()
    .regex(/^hmac-sha256\/v1\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[a-f0-9]{64}$/u),
  expiresAtMs: timestamp,
  liability: z.strictObject({
    currency: z.string().regex(/^[A-Z]{3}$/u),
    ceiling: z
      .string()
      .max(128)
      .regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u),
    attestationId: id,
    validUntilMs: timestamp,
    maxInputBytes: positive,
    maxWireBytes: positive,
    maxMessages: positive,
    maxOutputTokens: positive,
  }),
});
const recordSchema = unsignedSchema.extend({ digest: hash });
export type AdministratorChatEndpointV1 = z.infer<typeof bindingSchema>;
export type StartedEndpointRecordV1 = z.infer<typeof recordSchema>;

export class InvalidEndpointAdmission extends Error {
  constructor() {
    super('Endpoint admission unavailable');
    this.name = 'InvalidEndpointAdmission';
  }
}
function fail(): never {
  throw new InvalidEndpointAdmission();
}

function canonical(value: unknown, depth = 0, seen = new Set<object>()): string {
  if (depth > 32) return fail();
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object' || seen.has(value)) return fail();
  seen.add(value);
  try {
    if (Array.isArray(value))
      return `[${value.map((item) => canonical(item, depth + 1, seen)).join(',')}]`;
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
      return fail();
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key], depth + 1, seen)}`)
      .join(',')}}`;
  } finally {
    seen.delete(value);
  }
}
/** Data digest only: this neither verifies a Backend HMAC nor grants admission. */
export function digestEndpointRequest(request: unknown): string {
  try {
    return createHash('sha256')
      .update(`administrator-endpoint-request-v1\0${canonical(request)}`)
      .digest('hex');
  } catch {
    return fail();
  }
}
/** Backend can bind this canonical fingerprint inside its existing authenticated request binding. */
export function digestEndpointRecord(unsigned: unknown): string {
  try {
    const parsed = unsignedSchema.safeParse(unsigned);
    if (!parsed.success) return fail();
    return createHash('sha256')
      .update(`admitted-endpoint-record-v1\0${canonical(parsed.data)}`)
      .digest('hex');
  } catch {
    return fail();
  }
}
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}
const brand: unique symbol = Symbol('administrator-endpoint-handle');
export interface AdministratorEndpointHandle {
  readonly [brand]: true;
}
export interface AdministratorEndpointAdmissionPort {
  /** Privileged Backend resolver: private identity AFTER durable start; HMAC/full current authority required. */
  readonly readStartedAdmission: (admission: object, signal: AbortSignal) => Promise<unknown>;
  readonly now: () => number;
}
// Defense in depth across adapter instances in this process; durable reuse fencing remains Backend-owned.
const consumedAdmissions = new WeakSet<object>();

/** No raw-binding issuer exists: only the privileged Backend resolver can supply started evidence. */
export function createAdministratorEndpointBindings(ports: AdministratorEndpointAdmissionPort) {
  const read = ports.readStartedAdmission;
  const now = ports.now;
  const states = new WeakMap<
    object,
    { admission: object; record: StartedEndpointRecordV1; signal: AbortSignal; used: boolean }
  >();
  const issued = new WeakMap<object, AdministratorEndpointHandle>();
  function clock(): number {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) return fail();
    return value;
  }
  async function load(admission: object, requestDigest: string, signal: AbortSignal) {
    try {
      if (signal.aborted) return fail();
      const input = await waitForStreamOperation(
        Promise.resolve().then(() => read(admission, signal)),
        signal,
      );
      const parsed = recordSchema.safeParse(input);
      if (!parsed.success || signal.aborted) return fail();
      const record = parsed.data;
      const { digest, ...unsigned } = record;
      const { binding: b, attempt: a, liability: l } = record;
      if (
        digestEndpointRecord(unsigned) !== digest ||
        record.requestDigest !== requestDigest ||
        clock() >= record.expiresAtMs ||
        record.expiresAtMs > l.validUntilMs ||
        a.reservationOwner.principalId !== a.principalId ||
        a.reservationOwner.credentialId !== a.proxyCredentialId ||
        a.candidateId !== b.candidateId ||
        a.modelAlias !== b.modelAlias ||
        a.upstreamModelId !== b.upstreamModelId ||
        a.transportProviderId !== b.transportProviderId ||
        a.finalProviderId !== b.finalProviderId ||
        a.credentialRef !== b.credentialRef ||
        ['unknown', 'unspecified', 'auto'].includes(b.finalProviderId.toLowerCase()) ||
        b.maxInputBytes > l.maxInputBytes ||
        b.maxWireBytes > l.maxWireBytes ||
        b.maxMessages > l.maxMessages ||
        b.maxOutputTokens > l.maxOutputTokens
      )
        return fail();
      return freeze(record);
    } catch {
      return fail();
    }
  }
  return {
    async resolve(
      admission: object,
      requestDigest: string,
      signal: AbortSignal,
    ): Promise<AdministratorEndpointHandle> {
      try {
        if (typeof admission !== 'object' || admission === null || !(signal instanceof AbortSignal))
          return fail();
        const current = await load(admission, requestDigest, signal);
        const existing = issued.get(admission);
        if (existing) {
          if (states.get(existing)?.record.digest !== current.digest) return fail();
          return existing;
        }
        const handle: AdministratorEndpointHandle = Object.freeze({ [brand]: true as const });
        states.set(handle, { admission, record: current, signal, used: false });
        issued.set(admission, handle);
        return handle;
      } catch {
        return fail();
      }
    },
    async consume(handle: unknown, requestDigest: string, cancellation?: AbortSignal) {
      try {
        if (typeof handle !== 'object' || handle === null) return fail();
        const state = states.get(handle);
        if (
          !state ||
          state.used ||
          consumedAdmissions.has(state.admission) ||
          state.record.requestDigest !== requestDigest
        )
          return fail();
        state.used = true;
        consumedAdmissions.add(state.admission);
        const remaining = state.record.expiresAtMs - clock();
        if (remaining <= 0) return fail();
        const timeout = AbortSignal.timeout(Math.min(remaining, state.record.binding.deadlineMs));
        const signal = AbortSignal.any([
          state.signal,
          timeout,
          ...(cancellation ? [cancellation] : []),
        ]);
        const assertCurrent = async () => {
          const current = await load(state.admission, requestDigest, signal);
          if (current.digest !== state.record.digest || signal.aborted) return fail();
        };
        await assertCurrent();
        return Object.freeze({
          binding: state.record.binding,
          attempt: state.record.attempt,
          signal,
          assertCurrent,
        });
      } catch {
        return fail();
      }
    },
  };
}
