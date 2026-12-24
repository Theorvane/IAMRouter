import { validateOwnedAuditDetails } from '../shared/audit/event-projection.ts';
import type { AuditHistoryEvent, AuditHistoryPage } from '../shared/audit/history-types.ts';
import { AUDIT_HISTORY_PAGE_BYTES } from '../shared/audit/payload-limits.ts';

export type { AuditHistoryEvent, AuditHistoryPage } from '../shared/audit/history-types.ts';

import {
  type AuditHistoryFilters,
  matchesAuditHistoryFilters,
  validAuditHistoryFilters,
} from './history-filters.ts';
import { type GatewayAuditSqlClient, projectGatewayAuditEvent } from './postgres-gateway-audit.ts';
import { validAuditPrincipalReference } from './principal-reference.ts';

const MAX_BIGINT = 9_223_372_036_854_775_807n;

export class AuditHistoryUnavailable extends Error {
  constructor() {
    super('Audit history unavailable');
    this.name = 'AuditHistoryUnavailable';
  }
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AuditHistoryUnavailable();
  }
  return value as Record<string, unknown>;
}

function positiveBigint(value: unknown): { text: string; numeric: bigint } {
  if (typeof value !== 'string' || value.length > 19 || !/^[1-9][0-9]*$/u.test(value)) {
    throw new AuditHistoryUnavailable();
  }
  const numeric = BigInt(value);
  if (numeric > MAX_BIGINT) throw new AuditHistoryUnavailable();
  return { text: value, numeric };
}

function occurredAt(value: unknown): number {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    throw new AuditHistoryUnavailable();
  }
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric)) throw new AuditHistoryUnavailable();
  return numeric;
}

export interface AuditHistoryQuery extends AuditHistoryFilters {
  readonly principalId: string;
  readonly limit: number;
  readonly cursor?: string | null;
}

/** Read one principal's nonsecret audit metadata in descending event-ID order. */
export function createPostgresAuditHistoryReader(
  client: GatewayAuditSqlClient,
): (query: AuditHistoryQuery) => Promise<AuditHistoryPage> {
  return async (input) => {
    // SQL parameters and post-await validation must use the same owned scope.
    let query: AuditHistoryQuery;
    try {
      const { principalId, limit, cursor, requestId, modelAlias, fromMs, toMs } = input;
      query = {
        principalId,
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(modelAlias === undefined ? {} : { modelAlias }),
        ...(fromMs === undefined ? {} : { fromMs }),
        ...(toMs === undefined ? {} : { toMs }),
      };
    } catch {
      throw new AuditHistoryUnavailable();
    }
    if (
      !validAuditPrincipalReference(query.principalId) ||
      !Number.isSafeInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 100 ||
      !validAuditHistoryFilters(query)
    ) {
      throw new AuditHistoryUnavailable();
    }
    const cursor = query.cursor == null ? null : positiveBigint(query.cursor);
    try {
      const result = await client.query(
        `WITH matched AS MATERIALIZED (
         SELECT event_id::text AS event_id,
                occurred_at_ms::text AS occurred_at_ms,
                kind, request_id, principal_id, credential_id, policy_versions, details,
                row_number() OVER (ORDER BY gateway_audit_events.event_id DESC) AS ordinal
         FROM gateway_audit_events
         WHERE principal_id = $1
           AND ($2::bigint IS NULL OR event_id < $2::bigint)
           AND ($4::bigint IS NULL OR occurred_at_ms >= $4::bigint)
           AND ($5::bigint IS NULL OR occurred_at_ms < $5::bigint)
           AND ($6::text IS NULL OR details->>'modelAlias' = $6::text)
           AND ($7::text IS NULL OR request_id = $7::text)
         ORDER BY gateway_audit_events.event_id DESC
         LIMIT $3
         ), sized AS (
           SELECT matched.*, octet_length(to_jsonb(matched)::text) AS event_bytes FROM matched
         ), budgeted AS (
           SELECT sized.*, sum(event_bytes) OVER (ORDER BY ordinal) AS page_bytes FROM sized
         )
         SELECT event_id, occurred_at_ms, kind, request_id, principal_id, credential_id,
                policy_versions, details,
                (page_bytes > ${AUDIT_HISTORY_PAGE_BYTES} AND ordinal > 1) AS page_probe
         FROM budgeted
         WHERE ordinal=1 OR page_bytes-event_bytes <= ${AUDIT_HISTORY_PAGE_BYTES}
         ORDER BY ordinal`,
        [
          query.principalId,
          cursor?.text ?? null,
          query.limit + 1,
          query.fromMs ?? null,
          query.toMs ?? null,
          query.modelAlias ?? null,
          query.requestId ?? null,
        ],
      );
      if (result.rows.length > query.limit + 1) throw new AuditHistoryUnavailable();
      let previous = cursor?.numeric ?? MAX_BIGINT + 1n;
      const events: AuditHistoryEvent[] = Array.from(result.rows, (value) => {
        const row = object(value);
        const eventId = positiveBigint(row.event_id);
        if (eventId.numeric >= previous || row.principal_id !== query.principalId) {
          throw new AuditHistoryUnavailable();
        }
        previous = eventId.numeric;
        const details = object(row.details);
        validateOwnedAuditDetails(row.kind, details);
        const projected = projectGatewayAuditEvent(
          {
            ...details,
            kind: row.kind,
            requestId: row.request_id,
            principalId: row.principal_id,
            credentialId: row.credential_id,
            policyVersions: row.policy_versions,
          },
          occurredAt(row.occurred_at_ms),
        );
        if (
          !matchesAuditHistoryFilters(
            projected.occurredAt,
            projected.details,
            query,
            projected.requestId,
          ) ||
          projected.principalId !== query.principalId ||
          projected.credentialId === null ||
          projected.policyVersions === null
        ) {
          throw new AuditHistoryUnavailable();
        }
        return {
          eventId: eventId.text,
          occurredAt: projected.occurredAt,
          kind: projected.kind,
          requestId: projected.requestId,
          principalId: projected.principalId,
          credentialId: projected.credentialId,
          policyVersions: projected.policyVersions,
          details: projected.details,
        };
      });
      const page: AuditHistoryEvent[] = [];
      let bytes = 0;
      for (const [index, event] of events.entries()) {
        const probe = object(result.rows[index]).page_probe;
        if (probe !== undefined && typeof probe !== 'boolean') throw new AuditHistoryUnavailable();
        const size = Buffer.byteLength(JSON.stringify(event));
        if (page.length >= query.limit || probe === true || bytes + size > AUDIT_HISTORY_PAGE_BYTES)
          break;
        page.push(event);
        bytes += size;
      }
      if (events.length > 0 && page.length === 0) throw new AuditHistoryUnavailable();
      return {
        events: page,
        nextCursor: events.length > page.length ? (page.at(-1)?.eventId ?? null) : null,
      };
    } catch {
      throw new AuditHistoryUnavailable();
    }
  };
}
