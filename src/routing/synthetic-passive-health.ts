/** Offline synthetic capability only. No NVIDIA credential, registry or operational runtime hook. */
import { createHash, type KeyObject, sign, verify } from 'node:crypto';
import type { EvidenceCorrelation } from '../audit/evidence-correlation.ts';
import {
  createSyntheticBoundLoader,
  digest,
  type SyntheticHealthSnapshot,
} from './synthetic-health-binding.ts';

const snapshotCorrelations = new WeakMap<object, EvidenceCorrelation>();
/** Identity-bound server metadata: plain JSON and caller-selected hashes cannot populate it. */
export function syntheticSnapshotCorrelation(snapshot: unknown): EvidenceCorrelation | undefined {
  return snapshot !== null && typeof snapshot === 'object'
    ? snapshotCorrelations.get(snapshot)
    : undefined;
}

type Scope = Readonly<{
  destinationId: string;
  accountRef: string;
  credentialVersionRef: string;
  requestedModel: string;
  servedModel: string;
  finalProvider: string;
  region: string;
}>;
type Outcome = 'allowed' | 'denied' | 'unavailable';
type Envelope = { payload: string; signature: string };
const scopeKeys = [
  'destinationId',
  'accountRef',
  'credentialVersionRef',
  'requestedModel',
  'servedModel',
  'finalProvider',
  'region',
];
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw Error('Invalid synthetic metadata');
  const d = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(value).length !== keys.length ||
    keys.some((k) => !d[k]?.enumerable || !Object.hasOwn(d[k], 'value'))
  )
    throw Error('Invalid synthetic metadata');
  return Object.fromEntries(keys.map((k) => [k, d[k]?.value]));
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !/^synthetic-[a-zA-Z0-9._:-]{1,180}$/.test(value))
    throw Error('Synthetic reference required');
  return value;
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw Error('Invalid time');
  return value;
}
function captureScope(input: unknown): Scope {
  const v = object(input, scopeKeys);
  for (const key of scopeKeys) text(v[key]);
  return Object.freeze(v) as Scope;
}
function capture(input: unknown) {
  const m = object(input, ['scope', 'attestation', 'approvedAt', 'validUntil', 'snapshot']);
  const scope = captureScope(m.scope);
  const attestation = object(m.attestation, [
    'kind',
    'accountEvidenceRef',
    'servedEvidenceRef',
    'regionEvidenceRef',
  ]);
  if (attestation.kind !== 'synthetic-custodian-assertion')
    throw Error('Synthetic attestation required');
  for (const k of ['accountEvidenceRef', 'servedEvidenceRef', 'regionEvidenceRef'])
    text(attestation[k]);
  const approvedAt = time(m.approvedAt),
    validUntil = time(m.validUntil);
  if (approvedAt >= validUntil) throw Error('Invalid interval');
  const s = object(m.snapshot, [
    'sourceId',
    'adapterSha256',
    'bindingSha256',
    'producedAt',
    'observations',
  ]);
  text(s.sourceId);
  time(s.producedAt);
  for (const k of ['adapterSha256', 'bindingSha256'])
    if (typeof s[k] !== 'string' || !/^[a-f0-9]{64}$/.test(s[k])) throw Error('Invalid pin');
  // Inspect arrays through data descriptors before projection; never invoke accessors.
  if (!Array.isArray(s.observations) || s.observations.length > 10)
    throw Error('Invalid observation count');
  const a = Object.getOwnPropertyDescriptors(s.observations);
  if (Reflect.ownKeys(s.observations).length !== s.observations.length + 1)
    throw Error('Invalid observations');
  const observations = [];
  for (let i = 0; i < s.observations.length; i++) {
    const descriptor = a[String(i)];
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw Error('Invalid observations');
    const e = object(descriptor.value, [
      'id',
      'observedAt',
      'classification',
      'destination',
      'policyVersion',
    ]);
    const d = object(e.destination, [
      'id',
      'transportProviderId',
      'providerId',
      'upstreamModelId',
      'region',
    ]);
    for (const v of Object.values(d)) text(v);
    text(e.id);
    text(e.policyVersion);
    time(e.observedAt);
    if (e.classification !== 'upstream-success' && e.classification !== 'upstream-failure')
      throw Error('Invalid classification');
    if (
      d.id !== scope.destinationId ||
      d.upstreamModelId !== scope.servedModel ||
      d.providerId !== scope.finalProvider ||
      d.region !== scope.region
    )
      throw Error('Scope mismatch');
    observations.push({ ...e, destination: d });
  }
  return {
    scope,
    attestation,
    approvedAt,
    validUntil,
    snapshot: { ...s, observations },
  };
}
export function createCaptureProducer(ports: { syntheticOnly: true; privateKey: KeyObject }) {
  if (
    ports.syntheticOnly !== true ||
    ports.privateKey.type !== 'private' ||
    ports.privateKey.asymmetricKeyType !== 'ed25519'
  )
    throw Error('Synthetic Ed25519 producer required');
  const key = ports.privateKey;
  return Object.freeze({
    capture(input: unknown): Envelope {
      const payload = JSON.stringify(capture(input));
      if (Buffer.byteLength(payload) > 16384) throw Error('Metadata too large');
      return {
        payload,
        signature: sign(null, Buffer.from(payload), key).toString('base64'),
      };
    },
  });
}
export function createScopedReader(ports: {
  syntheticOnly: true;
  publicKey: KeyObject;
  scope: Scope;
  bindingBytes: string;
  expectedBindingSha256: string;
  now: () => number;
  readTimeoutMs: number;
  readEnvelope: (context: Readonly<{ signal: AbortSignal; deadline: number }>) => Promise<unknown>;
  audit: (event: Readonly<{ action: 'passive-health-read'; outcome: Outcome }>) => Promise<boolean>;
}) {
  if (
    ports.syntheticOnly !== true ||
    ports.publicKey.type !== 'public' ||
    ports.publicKey.asymmetricKeyType !== 'ed25519'
  )
    throw Error('Synthetic Ed25519 reader required');
  const key = ports.publicKey,
    scope = captureScope(ports.scope);
  const signerSha256 = createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  const now = ports.now,
    source = ports.readEnvelope,
    audit = ports.audit;
  const timeout = ports.readTimeoutMs;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 60000)
    throw Error('Invalid source deadline');
  const bindingBytes = ports.bindingBytes,
    expectedBindingSha256 = ports.expectedBindingSha256;
  // Reader configuration is an out-of-band capability, never populated from signed input.
  const binding = JSON.parse(bindingBytes);
  if (
    binding.destination.id !== scope.destinationId ||
    binding.destination.upstreamModelId !== scope.servedModel ||
    binding.destination.providerId !== scope.finalProvider ||
    binding.destination.region !== scope.region
  )
    throw Error('Binding scope mismatch');
  const validBinding = (t = time(now())) => {
    return t >= time(binding.approvedAt) && t < time(binding.validUntil);
  };
  createSyntheticBoundLoader({
    syntheticOnly: 'item347-proposal',
    bindingBytes,
    expectedBindingSha256,
    now,
    readSnapshot: async () => undefined,
  });
  async function read(
    principal: string,
    id: string,
    signal?: AbortSignal,
    snapshot = false,
  ): Promise<unknown> {
    let outcome: Outcome = 'unavailable';
    let result: { state: string } | undefined;
    let revalidate: (() => boolean) | undefined;
    let postAudit: (() => Promise<boolean>) | undefined;
    let managementSnapshot: SyntheticHealthSnapshot | undefined;
    let correlation: EvidenceCorrelation | undefined;
    let releaseBefore = Number.POSITIVE_INFINITY;
    try {
      if (principal !== 'synthetic-reader' || id !== scope.destinationId) outcome = 'denied';
      else if (!signal?.aborted && validBinding()) {
        const start = time(now());
        const e = object(await boundedRead(source, timeout, signal), ['payload', 'signature']);
        if (
          typeof e.payload !== 'string' ||
          Buffer.byteLength(e.payload) > 16384 ||
          typeof e.signature !== 'string' ||
          !/^[A-Za-z0-9+/]{86}==$/.test(e.signature) ||
          !verify(null, Buffer.from(e.payload), key, Buffer.from(e.signature, 'base64'))
        )
          throw Error('Invalid envelope');
        const m = capture(JSON.parse(e.payload));
        if (scopeKeys.some((k) => m.scope[k as keyof Scope] !== scope[k as keyof Scope]))
          throw Error('Scope mismatch');
        const current = time(now());
        if (current < start || current < m.approvedAt || current >= m.validUntil)
          throw Error('Expired envelope');
        const loader = createSyntheticBoundLoader({
          syntheticOnly: 'item347-proposal',
          bindingBytes,
          expectedBindingSha256,
          now,
          readSnapshot: async () => m.snapshot,
        });
        const value = await loader.readHealth(id);
        if (
          value &&
          (value.evidence.reason === 'healthy' || value.evidence.reason === 'unhealthy')
        ) {
          // Re-materialize after audit to fence original observation freshness without renewal.
          result = { state: value.evidence.reason };
          outcome = 'allowed';
          correlation = Object.freeze({
            kind: 'synthetic-envelope-sha256-v1',
            // Fixed field order and UTF-8 JSON encoding, independent of source file whitespace.
            envelopeSha256: digest(JSON.stringify({ payload: e.payload, signature: e.signature })),
            bindingSha256: expectedBindingSha256,
            signerSha256,
          });
          revalidate = () => {
            const end = time(now());
            return end >= current && end < m.validUntil && end < releaseBefore && validBinding(end);
          };
          postAudit = async () => {
            const again = await loader.readHealth(id);
            if (again !== undefined && again.evidence.passiveObservedAt !== null) {
              releaseBefore = Math.min(
                again.validUntil,
                time(binding.validUntil),
                m.validUntil,
                again.evidence.passiveObservedAt + again.policy.freshnessMs,
              );
            }
            managementSnapshot = again
              ? { ...again, validUntil: Math.min(again.validUntil, releaseBefore) }
              : undefined;
            return again?.evidence.reason === result?.state;
          };
        }
      }
    } catch {
      /* Raw source errors and payloads never escape. */
    }
    try {
      if ((await audit(Object.freeze({ action: 'passive-health-read', outcome }))) !== true)
        return undefined;
      if (
        outcome === 'allowed' &&
        !signal?.aborted &&
        result &&
        revalidate?.() &&
        (await postAudit?.()) &&
        revalidate() &&
        !signal?.aborted
      ) {
        if (managementSnapshot && correlation)
          snapshotCorrelations.set(Object.freeze(managementSnapshot), correlation);
        return snapshot ? managementSnapshot : Object.freeze(result);
      }
    } catch {
      /* No successful readback and no retry of an ambiguous audit write. */
    }
    return undefined;
  }
  return Object.freeze({
    readHealth: (principal: string, id: string, signal?: AbortSignal) =>
      read(principal, id, signal),
    readSnapshot: (principal: string, id: string, signal?: AbortSignal) =>
      read(principal, id, signal, true),
  });
}

/** Cancellation reaches the actual source capability; an ignoring source cannot release late data. */
async function boundedRead(
  source: (context: Readonly<{ signal: AbortSignal; deadline: number }>) => Promise<unknown>,
  timeout: number,
  parent?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const deadline = performance.now() + timeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancel = () => {};
  try {
    const cancelled = new Promise<never>((_resolve, reject) => {
      cancel = () => {
        controller.abort();
        reject(Error('Source unavailable'));
      };
      timer = setTimeout(cancel, timeout);
      parent?.addEventListener('abort', cancel, { once: true });
      if (parent?.aborted) cancel();
    });
    if (controller.signal.aborted) return await cancelled;
    const value = await Promise.race([
      cancelled,
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw Error('Source unavailable');
        return source(Object.freeze({ signal: controller.signal, deadline }));
      }),
    ]);
    if (controller.signal.aborted || performance.now() >= deadline)
      throw Error('Source unavailable');
    return value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
    controller.abort();
  }
}
