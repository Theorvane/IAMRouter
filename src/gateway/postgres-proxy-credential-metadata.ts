import type { CredentialSqlClient } from './postgres-proxy-credentials.ts';

export interface CredentialDetailQuery {
  readonly principalId: string;
  readonly credentialId: string;
  readonly observedAt: number;
}
export class InvalidCredentialDetailInput extends Error {
  constructor() {
    super('Invalid credential detail input');
    this.name = 'InvalidCredentialDetailInput';
  }
}
export class CredentialDetailUnavailable extends Error {
  constructor() {
    super('Credential detail unavailable');
    this.name = 'CredentialDetailUnavailable';
  }
}
export interface CredentialHistoryCursor {
  readonly createdAt: number;
  readonly credentialId: string;
}
export interface CredentialHistoryQuery {
  readonly principalId: string;
  readonly limit: number;
  readonly observedAt: number;
  readonly cursor: CredentialHistoryCursor | null;
}
export interface CredentialHistoryEntry extends CredentialHistoryCursor {
  readonly principalId: string;
  readonly expiresAt: number | null;
  readonly revokedAt: number | null;
  readonly state: 'active' | 'expired' | 'revoked';
}
export interface CredentialHistoryPage {
  readonly credentials: readonly CredentialHistoryEntry[];
  readonly hasMore: boolean;
  readonly nextCursor: CredentialHistoryCursor | null;
}
export class InvalidCredentialHistoryInput extends Error {
  constructor() {
    super('Invalid credential history input');
    this.name = 'InvalidCredentialHistoryInput';
  }
}
export class CredentialHistoryUnavailable extends Error {
  constructor() {
    super('Credential history unavailable');
    this.name = 'CredentialHistoryUnavailable';
  }
}
function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function text(value: unknown): value is string {
  if (typeof value !== 'string' || !value.length || value.length > 256) return false;
  for (const character of value) {
    const code = character.codePointAt(0) as number;
    if (code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)) return false;
  }
  return true;
}
function epoch(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return;
  const parsed = Number(value);
  return epoch(parsed) ? parsed : undefined;
}
function captureHistory(query: CredentialHistoryQuery): CredentialHistoryQuery {
  try {
    const { principalId, limit, observedAt, cursor } = query;
    if (
      !text(principalId) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !epoch(observedAt)
    )
      throw new InvalidCredentialHistoryInput();
    if (cursor === null) return { principalId, limit, observedAt, cursor };
    const { createdAt, credentialId } = cursor;
    if (!epoch(createdAt) || !text(credentialId)) throw new InvalidCredentialHistoryInput();
    return { principalId, limit, observedAt, cursor: { createdAt, credentialId } };
  } catch {
    throw new InvalidCredentialHistoryInput();
  }
}

const metadataColumns = `credential_id, principal_id,
                created_at_ms::text AS created_at_ms,
                expires_at_ms::text AS expires_at_ms,
                never_expires,
                revoked_at_ms::text AS revoked_at_ms`;

function projectMetadata(
  value: unknown,
  principalId: string,
  observedAt: number,
): CredentialHistoryEntry {
  const row = object(value);
  const credentialId = row?.credential_id;
  const createdAt = timestamp(row?.created_at_ms);
  const rawExpiresAt = row?.expires_at_ms;
  const expiresAt = rawExpiresAt === null ? null : timestamp(rawExpiresAt);
  const neverExpires = row?.never_expires;
  const rawRevokedAt = row?.revoked_at_ms;
  const revokedAt = rawRevokedAt === null ? null : timestamp(rawRevokedAt);
  if (
    !text(credentialId) ||
    row?.principal_id !== principalId ||
    createdAt === undefined ||
    typeof neverExpires !== 'boolean' ||
    expiresAt === undefined ||
    (neverExpires ? expiresAt !== null : expiresAt === null || expiresAt <= createdAt) ||
    revokedAt === undefined ||
    (revokedAt !== null && revokedAt < createdAt)
  )
    throw new Error('Invalid credential metadata');
  return {
    credentialId,
    principalId,
    createdAt,
    expiresAt,
    revokedAt,
    state:
      revokedAt !== null
        ? 'revoked'
        : expiresAt !== null && expiresAt <= observedAt
          ? 'expired'
          : 'active',
  };
}
/** PostgreSQL UTF8 COLLATE C compares encoded bytes, not JS UTF16 code units. */
function before(entry: CredentialHistoryCursor, previous: CredentialHistoryCursor): boolean {
  return (
    entry.createdAt < previous.createdAt ||
    (entry.createdAt === previous.createdAt &&
      Buffer.compare(Buffer.from(entry.credentialId), Buffer.from(previous.credentialId)) < 0)
  );
}

/** Trusted internal metadata reader. Caller MUST authorize and durably audit.
 * No public route or credential verification: lifecycle state is observational.
 */
export function createPostgresProxyCredentialHistory(
  client: CredentialSqlClient,
): (query: CredentialHistoryQuery) => Promise<CredentialHistoryPage> {
  return async (query) => {
    const { principalId, limit, observedAt, cursor: continuation } = captureHistory(query);
    try {
      const result = await client.query(
        `SELECT ${metadataColumns}
         FROM proxy_credentials
         WHERE principal_id = $1
           AND ($2::bigint IS NULL OR (created_at_ms, credential_id COLLATE "C") < ($2::bigint, $3::text COLLATE "C"))
         ORDER BY proxy_credentials.created_at_ms DESC, credential_id COLLATE "C" DESC
         LIMIT $4`,
        [
          principalId,
          continuation?.createdAt ?? null,
          continuation?.credentialId ?? null,
          limit + 1,
        ],
      );
      if (!Array.isArray(result.rows) || result.rows.length > limit + 1)
        throw new CredentialHistoryUnavailable();
      let previous = continuation;
      const entries: CredentialHistoryEntry[] = result.rows.map((value) => {
        const entry = projectMetadata(value, principalId, observedAt);
        if (previous !== null && !before(entry, previous)) throw new CredentialHistoryUnavailable();
        previous = entry;
        return entry;
      });
      const credentials = entries.slice(0, limit);
      const hasMore = entries.length > limit;
      const last = credentials.at(-1);
      return {
        credentials,
        hasMore,
        nextCursor:
          hasMore && last
            ? {
                createdAt: last.createdAt,
                credentialId: last.credentialId,
              }
            : null,
      };
    } catch {
      throw new CredentialHistoryUnavailable();
    }
  };
}

function captureDetail(input: unknown): CredentialDetailQuery {
  try {
    const value = object(input);
    const principalId = value?.principalId;
    const credentialId = value?.credentialId;
    const observedAt = value?.observedAt;
    if (!text(principalId) || !text(credentialId) || !epoch(observedAt))
      throw new InvalidCredentialDetailInput();
    return { principalId, credentialId, observedAt };
  } catch {
    throw new InvalidCredentialDetailInput();
  }
}

/** Trusted internal detail reader. The caller MUST authorize and durably audit.
 * Observational metadata is not credential verification or historical state.
 */
export function createPostgresProxyCredentialDetail(
  client: CredentialSqlClient,
): (query: CredentialDetailQuery) => Promise<CredentialHistoryEntry | null> {
  return async (query) => {
    const { principalId, credentialId, observedAt } = captureDetail(query);
    try {
      const result = await client.query(
        `SELECT ${metadataColumns}
         FROM proxy_credentials
         WHERE principal_id = $1 AND credential_id = $2
         LIMIT 2`,
        [principalId, credentialId],
      );
      if (!Array.isArray(result.rows) || result.rows.length > 1)
        throw new CredentialDetailUnavailable();
      if (result.rows.length === 0) return null;
      const entry = projectMetadata(result.rows[0], principalId, observedAt);
      if (entry.credentialId !== credentialId) throw new CredentialDetailUnavailable();
      return entry;
    } catch {
      throw new CredentialDetailUnavailable();
    }
  };
}
