/** Synthetic-only candidate materializer, not a production source or approval authority. */
import { createHash } from 'node:crypto';
import {
  captureHealthPolicy,
  createHealthCollector,
  type HealthDestination,
  type HealthEvidence,
  type HealthPolicy,
} from './automatic-health.ts';

export interface SyntheticHealthSnapshot {
  readonly destination: HealthDestination;
  readonly policy: HealthPolicy;
  readonly approvedAt: number;
  readonly validUntil: number;
  readonly evidence: HealthEvidence;
}

function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error('Invalid synthetic binding');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (
    Reflect.ownKeys(value).length !== names.length ||
    names.some((k) => !Object.hasOwn(descriptors, k)) ||
    Object.values(descriptors).some((d) => !d.enumerable || !Object.hasOwn(d, 'value'))
  )
    throw new Error('Invalid synthetic binding');
  return Object.fromEntries(names.map((k) => [k, descriptors[k]?.value]));
}
function time(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid synthetic binding');
  return value;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}$/.test(value))
    throw new Error('Invalid synthetic binding');
  return value;
}
export const digest = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
export function createSyntheticBoundLoader(ports: {
  readonly syntheticOnly: 'item347-proposal';
  readonly bindingBytes: string;
  readonly expectedBindingSha256: string;
  readonly now: () => number;
  readonly readSnapshot: (
    source: Readonly<{
      sourceId: string;
      adapterSha256: string;
      destinationId: string;
    }>,
  ) => Promise<unknown>;
}) {
  if (
    ports.syntheticOnly !== 'item347-proposal' ||
    digest(ports.bindingBytes) !== ports.expectedBindingSha256
  )
    throw new Error('Invalid synthetic binding');
  const b = fields(JSON.parse(ports.bindingBytes), [
    'approvalId',
    'approvedBy',
    'approvedAt',
    'validUntil',
    'sourceId',
    'adapterSha256',
    'destination',
    'policy',
  ]);
  if (b.approvedBy !== 'synthetic-reviewer') throw new Error('Synthetic approval required');
  text(b.approvalId);
  const sourceId = text(b.sourceId),
    adapterSha256 = text(b.adapterSha256);
  if (!/^[a-f0-9]{64}$/.test(adapterSha256)) throw new Error('Invalid synthetic binding');
  const d = fields(b.destination, [
    'id',
    'transportProviderId',
    'providerId',
    'upstreamModelId',
    'region',
  ]);
  const destination = Object.freeze({
    id: text(d.id),
    transportProviderId: text(d.transportProviderId),
    providerId: text(d.providerId),
    upstreamModelId: text(d.upstreamModelId),
    region: text(d.region),
  });
  const policy = Object.freeze(captureHealthPolicy(b.policy));
  if (policy.mode !== 'passive') throw new Error('Synthetic proposal supports passive source only');
  const approvedAt = time(b.approvedAt),
    validUntil = time(b.validUntil);
  if (approvedAt >= validUntil) throw new Error('Invalid synthetic binding');
  const capturedDigest = ports.expectedBindingSha256;
  const source = Object.freeze({
    sourceId,
    adapterSha256,
    destinationId: destination.id,
  });
  return {
    async readHealth(id: string): Promise<SyntheticHealthSnapshot | undefined> {
      const now = time(ports.now());
      if (id !== destination.id || now < approvedAt || now >= validUntil) return undefined;
      try {
        const s = fields(await ports.readSnapshot(source), [
          'sourceId',
          'adapterSha256',
          'bindingSha256',
          'producedAt',
          'observations',
        ]);
        if (
          s.sourceId !== sourceId ||
          s.adapterSha256 !== adapterSha256 ||
          s.bindingSha256 !== capturedDigest ||
          time(s.producedAt) > now ||
          !Array.isArray(s.observations) ||
          s.observations.length > policy.maxSamples
        )
          return undefined;
        const collector = createHealthCollector({
          policy,
          destinations: [destination],
          now: ports.now,
        });
        try {
          const sampleExpiries: number[] = [];
          for (const value of s.observations) {
            const event = fields(value, [
              'id',
              'observedAt',
              'classification',
              'destination',
              'policyVersion',
            ]);
            const target = fields(event.destination, [
              'id',
              'transportProviderId',
              'providerId',
              'upstreamModelId',
              'region',
            ]);
            if (
              Object.keys(destination).some(
                (k) => target[k] !== destination[k as keyof typeof destination],
              ) ||
              event.policyVersion !== policy.version ||
              time(event.observedAt) > time(s.producedAt)
            )
              return undefined;
            if (
              event.classification !== 'upstream-success' &&
              event.classification !== 'upstream-failure'
            )
              return undefined;
            if (
              !collector.ingest(destination.id, {
                id: text(event.id),
                observedAt: time(event.observedAt),
                outcome: event.classification === 'upstream-success' ? 'success' : 'failure',
              })
            )
              return undefined;
            sampleExpiries.push(
              time(event.observedAt) + Math.min(policy.windowMs, policy.freshnessMs),
            );
          }
          const end = time(ports.now());
          if (end < now || end >= validUntil) return undefined;
          // Every contributing sample affects count/ratio; the newest sample alone is insufficient.
          const releaseBefore = Math.min(
            validUntil,
            ...sampleExpiries.filter((expiry) => expiry > end),
          );
          // Exact management port shape. No source identity, payload or approval principal escapes.
          return {
            destination,
            policy,
            approvedAt,
            validUntil: releaseBefore,
            evidence: collector.evidence(destination.id),
          };
        } finally {
          collector.close();
        }
      } catch {
        return undefined;
      }
    },
  };
}
