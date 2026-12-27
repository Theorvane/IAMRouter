import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OwnedConfiguration } from '../configuration/owned-configuration.ts';
import { isExecutableProviderDestination } from '../providers/destination-policy.ts';
import {
  captureHealthPolicy,
  type HealthDestination,
  type HealthEvidence,
} from '../routing/automatic-health.ts';

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positive = integer.min(1);
const entrySchema = z.strictObject({
  candidateId: id,
  alias: id,
  transportProviderId: id,
  providerId: id,
  upstreamModelId: id,
  providerSlug: id.nullable(),
  origin: z.string().max(2048),
  registryVersion: id,
  capability: z.enum([
    'nonstream-text-v1',
    'text-stream-v1',
    'nonstream-function-v1',
    'function-stream-v1',
  ]),
  maxInputBytes: positive.max(1048576),
  maxMessages: positive.max(1024),
  defaultOutputTokens: positive,
  maxOutputTokens: positive,
  liability: z
    .string()
    .max(128)
    .regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,64})?$/u),
  currency: z.string().regex(/^[A-Z]{3}$/u),
  attestationId: id,
  validUntil: integer,
});
const schema = z.strictObject({
  schemaVersion: z.literal(1),
  version: id,
  approvedAt: integer,
  validUntil: integer,
  registry: z.unknown(),
  healthPolicy: z.unknown(),
  limitPolicyVersion: id,
  executionLeaseMs: positive.max(2147483647),
  providerTimeoutMs: positive.max(2147483647),
  entries: z.array(entrySchema).min(1).max(16384),
});
export type RuntimeEntry = z.infer<typeof entrySchema>;
export class OwnedRuntimeUnavailable extends Error {
  constructor() {
    super('Owned runtime unavailable');
    this.name = 'OwnedRuntimeUnavailable';
  }
}
export function clock(now: () => number): number {
  const value = now();
  if (!Number.isSafeInteger(value) || value < 0) throw new OwnedRuntimeUnavailable();
  return value;
}
/** Canonical owned JSON; no raw body is ever persisted by this function. */
export function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object)
      .filter((key) => object[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`;
  }
  throw new OwnedRuntimeUnavailable();
}
export const digest = (value: unknown): string =>
  createHash('sha256').update(canonical(value)).digest('hex');
export function parseRuntimeApproval(
  value: unknown,
  now: number,
  executableProviderIds?: ReadonlySet<string>,
) {
  try {
    const approval = schema.parse(structuredClone(value));
    const entries = approval.entries.filter(
      (entry) =>
        isExecutableProviderDestination(undefined, entry.origin) &&
        (executableProviderIds === undefined ||
          executableProviderIds.has(entry.transportProviderId)),
    );
    const healthPolicy = captureHealthPolicy(approval.healthPolicy);
    if (
      approval.approvedAt > now ||
      approval.validUntil <= now ||
      entries.some((e) => e.validUntil <= now || e.defaultOutputTokens > e.maxOutputTokens) ||
      new Set(entries.map((e) => canonical([e.alias, e.candidateId]))).size !== entries.length
    )
      throw new OwnedRuntimeUnavailable();
    return { ...approval, entries, healthPolicy };
  } catch {
    throw new OwnedRuntimeUnavailable();
  }
}
export type RuntimeApproval = ReturnType<typeof parseRuntimeApproval>;
export function ownedHealthDestination(
  alias: string,
  candidate: OwnedConfiguration['routes'][number]['candidates'][number],
  origin: string,
): HealthDestination {
  return Object.freeze({
    id: `owned/${digest([alias, candidate.id, candidate.transportProviderId, candidate.providerId, candidate.upstreamModelId, candidate.providerSlug, origin])}`,
    transportProviderId: candidate.transportProviderId,
    providerId: candidate.providerId,
    upstreamModelId: candidate.upstreamModelId,
  });
}
export function healthy(
  evidence: HealthEvidence,
  destination: HealthDestination,
  approval: RuntimeApproval,
  now: number,
): boolean {
  try {
    const e = structuredClone(evidence);
    if (
      e.healthy !== true ||
      e.reason !== 'healthy' ||
      e.policyVersion !== approval.healthPolicy.version ||
      canonical(e.destination) !== canonical(destination)
    )
      return false;
    const required =
      approval.healthPolicy.mode === 'both'
        ? [e.passiveObservedAt, e.statusObservedAt]
        : [approval.healthPolicy.mode === 'passive' ? e.passiveObservedAt : e.statusObservedAt];
    return required.every(
      (time) =>
        typeof time === 'number' &&
        Number.isSafeInteger(time) &&
        time >= 0 &&
        time <= now &&
        now - time < approval.healthPolicy.freshnessMs,
    );
  } catch {
    return false;
  }
}
