import { z } from 'zod';
import type { EvidenceCorrelation } from '../audit/evidence-correlation.ts';
import { evaluate } from '../policy/evaluate.ts';
import { captureHealthPolicy } from '../routing/automatic-health.ts';
import { syntheticSnapshotCorrelation } from '../routing/synthetic-passive-health.ts';
import type { UsageSqlClient } from '../usage/postgres-ledger.ts';
import { parseReservationPolicyConfiguration } from '../usage/reservation-policy-configuration.ts';
import type { BuiltinManagementActor } from './builtin-management-operations.ts';

type ReadbackResult =
  | { readonly kind: 'error'; readonly status: number }
  | {
      readonly kind: 'json';
      readonly status: 200;
      readonly body: unknown;
      readonly observedAt: number;
      readonly releaseBefore: number;
      readonly evidenceCorrelation?: EvidenceCorrelation;
    };

const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u);
const destination = z.strictObject({
  id: identifier,
  transportProviderId: identifier,
  providerId: identifier,
  upstreamModelId: identifier,
  region: identifier.optional(),
});
const evidenceSchema = z.strictObject({
  destination,
  policyVersion: identifier,
  healthy: z.boolean(),
  reason: z.enum(['healthy', 'missing-or-insufficient', 'unhealthy', 'closed']),
  passiveObservedAt: integer.nullable(),
  statusObservedAt: integer.nullable(),
});
const healthSchema = z.strictObject({
  destination,
  policy: z.unknown(),
  approvedAt: integer,
  validUntil: integer,
  evidence: evidenceSchema,
});
const decimal = z
  .string()
  .max(256)
  .regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,64})?$/u);
function storedInteger(value: unknown): number {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/u.test(value)) throw new Error();
  return integer.parse(Number(value));
}

/** Trusted server-only approved collector snapshot; never caller evidence or a live probe.
 * The loader must bind the exact destination to its currently approved policy and validity.
 */
export interface ManagementHealthPort {
  readonly readHealth?: (destinationId: string) => Promise<unknown>;
}

/** Read-only projections, separate from invocation/admission and from usage-history grants. */
export function createManagementReadback(
  ports: ManagementHealthPort & { readonly client?: UsageSqlClient; readonly now: () => number },
) {
  return {
    async read(
      domain: 'health' | 'reservations',
      actor: BuiltinManagementActor,
      search: string,
    ): Promise<ReadbackResult> {
      const query = new URLSearchParams(search);
      const target = domain === 'health' ? query.get('destination') : actor.id;
      if (
        domain === 'health'
          ? query.size !== 1 || !identifier.safeParse(target).success
          : query.size !== 0
      )
        return { kind: 'error', status: 403 };
      if (
        evaluate({
          principalActive: true,
          principalId: actor.id,
          statements: actor.statements,
          action: domain === 'health' ? 'health:Read' : 'reservations:ReadSelf',
          resource: domain === 'health' ? `health-destination:${target}` : `principal:${actor.id}`,
        }).effect !== 'Allow'
      )
        return { kind: 'error', status: 403 };
      try {
        const observedAt = integer.parse(ports.now());
        if (domain === 'health') {
          if (!ports.readHealth || target === null) throw new Error();
          const rawSnapshot = await ports.readHealth(target);
          const correlation = syntheticSnapshotCorrelation(rawSnapshot);
          const snapshot = healthSchema.parse(rawSnapshot);
          const policy = captureHealthPolicy(snapshot.policy);
          const evidence = snapshot.evidence;
          const end = integer.parse(ports.now());
          const expected = snapshot.destination;
          const actual = evidence.destination;
          const times =
            policy.mode === 'both'
              ? [evidence.passiveObservedAt, evidence.statusObservedAt]
              : [
                  policy.mode === 'passive'
                    ? evidence.passiveObservedAt
                    : evidence.statusObservedAt,
                ];
          if (
            end < observedAt ||
            snapshot.approvedAt > observedAt ||
            snapshot.validUntil <= end ||
            expected.id !== target ||
            Object.keys(expected).some(
              (key) =>
                expected[key as keyof typeof expected] !== actual[key as keyof typeof actual],
            ) ||
            Object.keys(actual).length !== Object.keys(expected).length ||
            evidence.policyVersion !== policy.version ||
            [evidence.passiveObservedAt, evidence.statusObservedAt].some(
              (time) => time !== null && time > end,
            ) ||
            !times.every(
              (time) => time !== null && time <= end && end - time < policy.freshnessMs,
            ) ||
            !['healthy', 'unhealthy'].includes(evidence.reason) ||
            evidence.healthy !== (evidence.reason === 'healthy')
          )
            throw new Error();
          const releaseBefore = Math.min(
            snapshot.validUntil,
            ...times.map((time) => (time ?? 0) + policy.freshnessMs),
          );
          return {
            kind: 'json',
            status: 200,
            observedAt: end,
            releaseBefore,
            ...(correlation ? { evidenceCorrelation: correlation } : {}),
            body: {
              destinationId: target,
              policyVersion: policy.version,
              observedAt: end,
              passiveObservedAt: evidence.passiveObservedAt,
              statusObservedAt: evidence.statusObservedAt,
              status: evidence.healthy ? 'healthy' : 'unhealthy',
            },
          };
        }
        if (!ports.client) throw new Error();
        // One MVCC statement snapshot: same current-window and cross-window exposure as admission.
        const result = await ports.client.query(
          `SELECT p.version, p.currency, p.window_ms::text, p.request_limit::text, p.budget::text, p.valid_until_ms::text, p.blocked,
          (SELECT count(*)::text FROM routing_reservations r WHERE r.principal_id=p.principal_id AND r.window_start_ms=($2::bigint / p.window_ms)*p.window_ms) AS admitted,
          (SELECT COALESCE(sum(CASE WHEN a.debit IS NULL THEN a.liability WHEN r.window_start_ms=($2::bigint / p.window_ms)*p.window_ms THEN a.debit ELSE 0 END),0)::text FROM routing_reservation_attempts a JOIN routing_reservations r USING(request_id) WHERE r.principal_id=p.principal_id) AS exposure,
          NOT EXISTS (SELECT 1 FROM routing_reservations r WHERE r.principal_id=p.principal_id AND (r.currency<>p.currency OR r.window_ms<>p.window_ms)) AS compatible
          FROM reservation_principals p WHERE p.principal_id=$1`,
          [actor.id, observedAt],
        );
        const row = z
          .object({
            version: z.string(),
            currency: z.string(),
            window_ms: z.unknown(),
            request_limit: z.unknown(),
            budget: decimal,
            valid_until_ms: z.unknown(),
            blocked: z.boolean(),
            admitted: z.unknown(),
            exposure: decimal,
            compatible: z.literal(true),
          })
          .parse(result.rows.length === 1 ? result.rows[0] : undefined);
        const policy = parseReservationPolicyConfiguration(
          {
            principalId: actor.id,
            version: row.version,
            currency: row.currency,
            windowMs: storedInteger(row.window_ms),
            requestLimit: storedInteger(row.request_limit),
            budget: row.budget,
            validUntil: storedInteger(row.valid_until_ms),
            blocked: row.blocked,
          },
          {
            principalId: actor.id,
            version: row.version,
            currency: row.currency,
            windowMs: storedInteger(row.window_ms),
            now: observedAt,
          },
        );
        const end = integer.parse(ports.now());
        const windowStart = Math.floor(observedAt / policy.windowMs) * policy.windowMs;
        if (
          end < observedAt ||
          end >= policy.validUntil ||
          Math.floor(end / policy.windowMs) * policy.windowMs !== windowStart
        )
          throw new Error();
        return {
          kind: 'json',
          status: 200,
          observedAt,
          releaseBefore: Math.min(policy.validUntil, windowStart + policy.windowMs),
          body: {
            observedAt,
            policyVersion: policy.version,
            currency: policy.currency,
            windowStart,
            windowMs: policy.windowMs,
            requestLimit: policy.requestLimit,
            admittedRequests: storedInteger(row.admitted),
            budget: policy.budget,
            monetaryExposure: row.exposure,
            validUntil: policy.validUntil,
            blocked: policy.blocked,
          },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
  };
}
