import { z } from 'zod';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import { evaluate } from '../policy/evaluate.ts';
import { resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import {
  captureHealthPolicy,
  createHealthCollector,
  type HealthDestination,
  type HealthPolicy,
} from '../routing/automatic-health.ts';
import { validAuditPrincipalReference } from '../shared/audit/event-projection.ts';
import { PostgresUnavailable } from '../storage/postgres-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import type { SettlementEvidence } from '../usage/durable-reservations.ts';
import {
  canonical,
  clock,
  OwnedRuntimeUnavailable,
  parseRuntimeApproval,
} from './owned-runtime-approval.ts';

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const integer = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const money = z
  .string()
  .max(256)
  .regex(/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,64})?$/u);
const principal = z.string().refine(validAuditPrincipalReference);
const storedTime = z
  .string()
  .regex(/^(?:0|[1-9][0-9]*)$/u)
  .transform(Number)
  .pipe(integer);
class RetrySnapshot extends Error {}
class AuthorityExpired extends Error {}
function retryable(error: unknown) {
  return (
    error instanceof RetrySnapshot ||
    // The owned pg adapter intentionally strips driver SQLSTATE and diagnostics.
    // Resolution transactions are idempotent even after an uncertain commit.
    error instanceof PostgresUnavailable ||
    (typeof error === 'object' && error !== null && 'code' in error && error.code === '40001')
  );
}
async function retrySnapshot<T>(
  connection: MigrationConnection,
  callback: (tx: MigrationTransaction) => Promise<T>,
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await connection.transaction(callback);
    } catch (error) {
      if (attempt === 2 || !retryable(error)) throw error;
    }
  }
  throw new OwnedRuntimeUnavailable();
}
function construct<T>(create: () => T): T {
  try {
    return create();
  } catch {
    throw new OwnedRuntimeUnavailable();
  }
}
function ttl(value: number) {
  return integer.min(1).max(2147483647).parse(value);
}
function fresh(observed: number, expiry: number, time: number, ttlMs: number) {
  return observed <= time && time < expiry && time - observed < ttlMs;
}
function snapshotFresh(
  approval: ReturnType<typeof parseRuntimeApproval>,
  time: number,
  ttlMs: number,
) {
  return (
    fresh(approval.approvedAt, approval.validUntil, time, ttlMs) &&
    approval.entries.every((entry) => entry.validUntil > time)
  );
}
async function auditDenial(
  connection: MigrationConnection,
  now: () => number,
  kind: string,
  reference: string,
) {
  await connection.transaction((tx) => audit(tx, clock(now), kind, reference, false));
}
async function one(tx: MigrationTransaction, sql: string, params: readonly unknown[]) {
  const { rows } = await tx.query(sql, params);
  if (rows.length !== 1) throw new OwnedRuntimeUnavailable();
  return z.record(z.string(), z.unknown()).parse(rows[0]);
}
async function audit(
  tx: MigrationTransaction,
  time: number,
  kind: string,
  reference: string,
  allowed: boolean,
) {
  const { rows } = await tx.query(
    'INSERT INTO live_gateway_authority_audit(occurred_at_ms,kind,reference,outcome) VALUES ($1,$2,$3,$4) RETURNING event_id',
    [time, kind, reference, allowed ? 'allowed' : 'denied'],
  );
  if (rows.length !== 1) throw new OwnedRuntimeUnavailable();
}
interface SourcePorts {
  readonly connection: MigrationConnection;
  readonly now: () => number;
  readonly ttlMs: number;
}

/** Administrator snapshots are immutable inputs to a read, never grants inferred from publication. */
function runtimeApprovalLoader(ports: SourcePorts) {
  const { connection, now } = ports,
    ttlMs = ttl(ports.ttlMs);
  return async (principalId: string) => {
    try {
      principal.parse(principalId);
      const result = await connection.transaction(async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        let approval: ReturnType<typeof parseRuntimeApproval> | undefined;
        try {
          const row = await one(
            tx,
            'SELECT decision,identity,approval FROM live_gateway_runtime_approvals WHERE principal_id=$1',
            [principalId],
          );
          if (row.decision !== 'approved') throw new OwnedRuntimeUnavailable();
          const current = await createPostgresIdentitySnapshotStore(tx).loadSnapshot(principalId);
          if (!current || canonical(current) !== canonical(row.identity))
            throw new OwnedRuntimeUnavailable();
          const resolved = resolvePolicyAttachments(current);
          if (!resolved) throw new OwnedRuntimeUnavailable();
          const parsed = parseRuntimeApproval(row.approval, clock(now));
          if (!fresh(parsed.approvedAt, parsed.validUntil, clock(now), ttlMs))
            throw new OwnedRuntimeUnavailable();
          for (const entry of parsed.entries) {
            for (const [action, resource] of [
              ['llm:InvokeModel', `model:${entry.alias}`],
              ['llm:UseProvider', `provider:${entry.providerId}`],
              ['llm:UseProvider', `provider:${entry.transportProviderId}`],
            ] as const) {
              if (
                evaluate({
                  principalId,
                  principalActive: current.principal.active,
                  statements: resolved.statements,
                  action,
                  resource,
                }).effect !== 'Allow'
              )
                throw new OwnedRuntimeUnavailable();
            }
          }
          approval = parsed;
        } catch {
          /* Denial and unavailable evidence have the same external authority result. */
        }
        const time = clock(now);
        if (approval && !snapshotFresh(approval, time, ttlMs)) approval = undefined;
        await audit(tx, time, 'snapshot', principalId, approval !== undefined);
        if (approval && !snapshotFresh(approval, clock(now), ttlMs)) throw new AuthorityExpired();
        return approval;
      });
      if (!result) throw new OwnedRuntimeUnavailable();
      if (!snapshotFresh(result, clock(now), ttlMs)) throw new AuthorityExpired();
      return result;
    } catch (error) {
      if (error instanceof AuthorityExpired) {
        try {
          await auditDenial(connection, now, 'snapshot', principalId);
        } catch {
          /* Failure still withholds authority. */
        }
      }
      throw new OwnedRuntimeUnavailable();
    }
  };
}

/** No network probing or timestamp substitution: the independently written row is the source. */
function liveHealth(ports: {
  readonly connection: MigrationConnection;
  readonly now: () => number;
  readonly policy: HealthPolicy;
  readonly destinations: readonly HealthDestination[];
}) {
  const { connection, now } = ports;
  const policy = captureHealthPolicy(ports.policy);
  // This source supplies status evidence only. Passive/both require independent instrumentation.
  if (policy.mode !== 'status') throw new OwnedRuntimeUnavailable();
  const destinations = structuredClone(ports.destinations);
  const collector = createHealthCollector({
    policy,
    destinations,
    now,
    readStatus: async (destination, signal) => {
      try {
        if (signal.aborted) throw new OwnedRuntimeUnavailable();
        const row = await connection.transaction((tx) =>
          one(
            tx,
            'SELECT destination,policy_version,observed_at_ms::text,state FROM live_gateway_health_status WHERE destination_id=$1',
            [destination.id],
          ),
        );
        if (
          signal.aborted ||
          row.policy_version !== policy.version ||
          canonical(row.destination) !== canonical(destination)
        )
          throw new OwnedRuntimeUnavailable();
        const observedAt = z
          .string()
          .regex(/^(?:0|[1-9][0-9]*)$/u)
          .transform(Number)
          .pipe(integer)
          .parse(row.observed_at_ms);
        return {
          observedAt,
          state: z.enum(['operational', 'degraded', 'unavailable']).parse(row.state),
        };
      } catch {
        throw new OwnedRuntimeUnavailable();
      }
    },
  });
  let running = false;
  return {
    readHealth(destination: HealthDestination) {
      if (!destinations.some((d) => canonical(d) === canonical(destination)))
        throw new OwnedRuntimeUnavailable();
      return collector.evidence(destination.id);
    },
    async collect(signal?: AbortSignal) {
      await Promise.all(destinations.map((d) => collector.collect(d.id, signal)));
    },
    async run(signal: AbortSignal) {
      if (running) throw new OwnedRuntimeUnavailable();
      running = true;
      try {
        await collector.run(signal);
      } finally {
        running = false;
        collector.close();
      }
    },
    close: collector.close,
  };
}

const settlement = z.strictObject({
  evidenceId: id,
  receiptId: id,
  authority: id,
  source: z.literal('provider-billed'),
  final: z.literal(true),
  decision: z.literal('approved'),
  observedAt: integer,
  validUntil: integer,
  attemptId: id,
  principalId: principal,
  requestId: id,
  requestBinding: id,
  modelAlias: id,
  routeVersion: id,
  candidateId: id,
  providerId: id,
  transportProviderId: id,
  upstreamModelId: id,
  amount: money,
  currency: z.string().regex(/^[A-Z]{3}$/u),
});
const binding = z.object({
  principalId: principal,
  requestId: id,
  requestBinding: id,
  modelAlias: id,
  routeVersion: id,
  candidates: z.array(
    z.object({
      id,
      providerId: id,
      transportProviderId: id,
      upstreamModelId: id,
      currency: z.string(),
    }),
  ),
});

/** Independent billing authority only; inference usage records are never consulted as evidence. */
function settlementResolver(ports: SourcePorts & { readonly authorities: readonly string[] }) {
  const { connection, now } = ports,
    ttlMs = ttl(ports.ttlMs);
  const authorities = new Set(z.array(id).min(1).max(1024).parse(ports.authorities));
  return async (evidenceId: string): Promise<SettlementEvidence | undefined> => {
    try {
      id.parse(evidenceId);
      const resolved = await retrySnapshot(connection, async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        // Unique durable pins fence concurrent receipt/attempt reuse. Plain snapshot
        // reads need no UPDATE grant on independently managed evidence or reservations.
        let result: z.infer<typeof settlement> | undefined;
        try {
          const row = await one(
            tx,
            'SELECT evidence FROM live_gateway_settlement_evidence WHERE evidence_id=$1',
            [evidenceId],
          );
          const proof = settlement.parse(row.evidence);
          if (
            proof.evidenceId !== evidenceId ||
            !authorities.has(proof.authority) ||
            !fresh(proof.observedAt, proof.validUntil, clock(now), ttlMs)
          )
            throw new OwnedRuntimeUnavailable();
          const reservation = await one(
            tx,
            `SELECT r.binding,a.candidate_id,a.evidence,a.started_at_ms::text FROM routing_reservations r
            JOIN routing_reservation_attempts a USING(request_id) WHERE a.attempt_id=$1`,
            [proof.attemptId],
          );
          const saved = binding.parse(reservation.binding);
          const selected = saved.candidates.filter((c) => c.id === proof.candidateId);
          const candidate = selected[0];
          if (
            selected.length !== 1 ||
            !candidate ||
            proof.observedAt < storedTime.parse(reservation.started_at_ms) ||
            reservation.candidate_id !== proof.candidateId ||
            !['principalId', 'requestId', 'requestBinding', 'modelAlias', 'routeVersion'].every(
              (key) => Reflect.get(saved, key) === Reflect.get(proof, key),
            ) ||
            !['providerId', 'transportProviderId', 'upstreamModelId', 'currency'].every(
              (key) => Reflect.get(candidate, key) === Reflect.get(proof, key),
            )
          )
            throw new OwnedRuntimeUnavailable();
          if (
            reservation.evidence !== null &&
            canonical(reservation.evidence) !==
              canonical({
                evidenceId,
                attemptId: proof.attemptId,
                authority: proof.authority,
                amount: proof.amount,
                currency: proof.currency,
              })
          )
            throw new OwnedRuntimeUnavailable();
          const pin = await tx.query(
            `INSERT INTO live_gateway_settlement_resolutions(evidence_id,attempt_id,authority,receipt_id,evidence)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING evidence_id`,
            [evidenceId, proof.attemptId, proof.authority, proof.receiptId, JSON.stringify(proof)],
          );
          if (pin.rows.length !== 1) {
            const previous = await tx.query(
              `SELECT evidence FROM live_gateway_settlement_resolutions
              WHERE evidence_id=$1 OR attempt_id=$2 OR (authority=$3 AND receipt_id=$4)`,
              [evidenceId, proof.attemptId, proof.authority, proof.receiptId],
            );
            if (previous.rows.length === 0) throw new RetrySnapshot();
            if (
              previous.rows.length !== 1 ||
              canonical(z.record(z.string(), z.unknown()).parse(previous.rows[0]).evidence) !==
                canonical(proof)
            )
              throw new OwnedRuntimeUnavailable();
          }
          result = proof;
        } catch (error) {
          if (retryable(error)) throw error;
          /* Preserve unresolved liability; never convert it to a zero debit. */
        }
        const time = clock(now);
        if (result && !fresh(result.observedAt, result.validUntil, time, ttlMs))
          throw new AuthorityExpired();
        await audit(tx, time, 'settlement', evidenceId, result !== undefined);
        if (result && !fresh(result.observedAt, result.validUntil, clock(now), ttlMs))
          throw new AuthorityExpired();
        return result;
      });
      if (!resolved) throw new OwnedRuntimeUnavailable();
      if (!fresh(resolved.observedAt, resolved.validUntil, clock(now), ttlMs))
        throw new AuthorityExpired();
      return {
        attemptId: resolved.attemptId,
        amount: resolved.amount,
        currency: resolved.currency,
        authority: resolved.authority,
      };
    } catch (error) {
      if (error instanceof AuthorityExpired) {
        try {
          await auditDenial(connection, now, 'settlement', evidenceId);
        } catch {
          /* Failure still preserves unresolved liability. */
        }
      }
      throw new OwnedRuntimeUnavailable();
    }
  };
}

export function createPostgresRuntimeApprovalLoader(ports: SourcePorts) {
  return construct(() => runtimeApprovalLoader(ports));
}
export function createPostgresLiveHealth(ports: Parameters<typeof liveHealth>[0]) {
  return construct(() => liveHealth(ports));
}
export function createPostgresSettlementResolver(ports: Parameters<typeof settlementResolver>[0]) {
  return construct(() => settlementResolver(ports));
}
