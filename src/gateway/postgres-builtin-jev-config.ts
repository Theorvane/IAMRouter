import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import { createEncryptedProviderStore } from '../storage/encrypted-provider-storage.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  JEV_ROUTING_CREDENTIAL_REF,
  type JevConfigAuditContext,
  type JevConfigAuditOperation,
  type JevConfigAuditOutcome,
  type JevConfigWriteInput,
  JevOriginChangeRequiresTokenError,
  type ManagementJevConfigStorePort,
  normalizeExecutableJevEndpointUrl,
  normalizeJevEndpointUrl,
  normalizeOptionalJevModel,
  type StoredJevConfigRecord,
  validateJevBearerToken,
} from './builtin-management-jev-config.ts';
import {
  createProtectedWrappingKeyResolver,
  readProtectedWrappingKeyCustody,
} from './builtin-management-wrapping-key-custody.ts';

function asRow(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Jev config store unavailable');
  }
  return value as Record<string, unknown>;
}

function asInteger(value: unknown): number {
  const parsed =
    typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('Jev config store unavailable');
  }
  return parsed;
}

function asNullableInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return asInteger(value);
}

function mapConfigRow(value: unknown): StoredJevConfigRecord {
  const row = asRow(value);
  const normalized = normalizeJevEndpointUrl(row.endpoint_url);
  const model = normalizeOptionalJevModel(row.model);
  const timeoutMs = asInteger(row.timeout_ms);
  return Object.freeze({
    enabled: Boolean(row.enabled),
    endpointUrl: normalized.endpointUrl,
    origin: normalized.origin,
    model,
    timeoutMs,
    defaultSharePrompt: Boolean(row.default_share_prompt),
    tokenConfigured: Boolean(row.token_configured),
    tokenUpdatedAt: asNullableInteger(row.token_updated_at_ms),
    updatedAt: asInteger(row.updated_at_ms),
  });
}

async function appendAudit(
  tx: MigrationTransaction,
  nowMs: number,
  context: JevConfigAuditContext,
  operation: JevConfigAuditOperation,
  outcome: JevConfigAuditOutcome,
  tokenRotated = false,
  tokenCleared = false,
  keyVersion: string | null = null,
): Promise<void> {
  const { rows } = await tx.query(
    `INSERT INTO management_jev_config_audit
      (occurred_at_ms, request_id, actor_id, policy_versions, operation, outcome, token_rotated, token_cleared, key_version)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9)
     RETURNING event_id`,
    [
      nowMs,
      context.requestId,
      context.actorId,
      JSON.stringify(context.policyVersions),
      operation,
      outcome,
      tokenRotated,
      tokenCleared,
      keyVersion,
    ],
  );
  if (rows.length !== 1) throw new Error('Jev config audit unavailable');
  asInteger(asRow(rows[0]).event_id);
}

const selectColumns = `enabled, endpoint_url, model, timeout_ms, default_share_prompt,
  token_configured, token_updated_at_ms, updated_at_ms`;

/**
 * PostgreSQL-backed Jev Choice routing configuration store composing AES-256-GCM
 * `createEncryptedProviderStore` with external wrapping-key custody and durable audit.
 */
export function createPostgresBuiltinJevConfigStore(ports: {
  readonly connection: MigrationConnection;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
}): ManagementJevConfigStorePort {
  const durable = createDurableAuditConnection(ports.connection, ['management_jev_config_audit']);
  const resolveWrappingKey = createProtectedWrappingKeyResolver(ports.wrappingKeyFile);
  async function withEncryptedStore<T>(
    tx: MigrationTransaction,
    operation: (store: ReturnType<typeof createEncryptedProviderStore>) => Promise<T>,
  ): Promise<T> {
    const acquiredKeys: Uint8Array[] = [];
    const encrypted = createEncryptedProviderStore(tx, async (keyId) => {
      const bytes = await resolveWrappingKey(keyId);
      if (bytes instanceof Uint8Array) acquiredKeys.push(bytes);
      return bytes;
    });
    try {
      return await operation(encrypted);
    } finally {
      for (const bytes of acquiredKeys) bytes.fill(0);
    }
  }
  const currentTime = () => {
    const value = ports.now();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('Jev config clock invalid');
    }
    return value;
  };

  return {
    async auditEvent(
      context: JevConfigAuditContext,
      operation: JevConfigAuditOperation,
      outcome: JevConfigAuditOutcome,
    ): Promise<void> {
      await durable.transaction(async (tx) => {
        await appendAudit(tx, currentTime(), context, operation, outcome);
      });
    },
    async get(context?: JevConfigAuditContext): Promise<StoredJevConfigRecord | undefined> {
      if (context) {
        return await durable.transaction(async (tx) => {
          await appendAudit(tx, currentTime(), context, 'read', 'allowed');
          const { rows } = await tx.query(
            `SELECT ${selectColumns} FROM management_jev_config WHERE singleton = true`,
            [],
          );
          if (rows.length === 0) return undefined;
          return mapConfigRow(rows[0]);
        });
      }
      return await ports.connection.transaction(async (tx) => {
        const { rows } = await tx.query(
          `SELECT ${selectColumns} FROM management_jev_config WHERE singleton = true`,
          [],
        );
        if (rows.length === 0) return undefined;
        return mapConfigRow(rows[0]);
      });
    },
    async put(
      context: JevConfigAuditContext,
      input: JevConfigWriteInput,
    ): Promise<StoredJevConfigRecord> {
      const normalized = normalizeExecutableJevEndpointUrl(input.endpointUrl);
      const model = normalizeOptionalJevModel(input.model);
      const tokenTrimmed =
        input.token !== undefined && input.token.trim().length > 0
          ? validateJevBearerToken(input.token)
          : undefined;

      const result = await durable.transaction(async (tx) => {
        const nowMs = currentTime();
        const existingResult = await tx.query(
          `SELECT endpoint_url, token_configured, token_key_version, token_updated_at_ms
           FROM management_jev_config
           WHERE singleton = true
           FOR UPDATE`,
          [],
        );
        const existingRow =
          existingResult.rows.length === 1 ? asRow(existingResult.rows[0]) : undefined;

        let tokenConfigured = existingRow ? Boolean(existingRow.token_configured) : false;
        let tokenKeyVersion: string | null =
          existingRow && typeof existingRow.token_key_version === 'string'
            ? existingRow.token_key_version
            : null;
        let tokenUpdatedAtMs: number | null = existingRow
          ? asNullableInteger(existingRow.token_updated_at_ms)
          : null;
        let tokenRotated = false;
        let tokenCleared = false;

        if (existingRow && tokenConfigured && typeof existingRow.endpoint_url === 'string') {
          const existingOrigin = normalizeJevEndpointUrl(existingRow.endpoint_url).origin;
          if (
            normalized.origin !== existingOrigin &&
            tokenTrimmed === undefined &&
            input.clearToken !== true
          ) {
            await appendAudit(tx, nowMs, context, 'write', 'invalid', false, false, null);
            return { ok: false as const };
          }
        }

        if (tokenTrimmed !== undefined) {
          const custody = await readProtectedWrappingKeyCustody(ports.wrappingKeyFile);
          await withEncryptedStore(tx, (encrypted) =>
            encrypted.put(JEV_ROUTING_CREDENTIAL_REF, custody.activeKeyId, tokenTrimmed),
          );
          tokenConfigured = true;
          tokenKeyVersion = custody.activeKeyId;
          tokenUpdatedAtMs = nowMs;
          tokenRotated = true;
        } else if (input.clearToken === true) {
          await tx.query('DELETE FROM provider_credential_envelopes WHERE credential_ref = $1', [
            JEV_ROUTING_CREDENTIAL_REF,
          ]);
          tokenConfigured = false;
          tokenKeyVersion = null;
          tokenUpdatedAtMs = null;
          tokenCleared = true;
        }

        const { rows } = await tx.query(
          `INSERT INTO management_jev_config
            (singleton, enabled, endpoint_url, model, timeout_ms, default_share_prompt,
             credential_ref, token_configured, token_key_version, token_updated_at_ms, updated_at_ms)
           VALUES (true, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (singleton) DO UPDATE SET
             enabled = EXCLUDED.enabled,
             endpoint_url = EXCLUDED.endpoint_url,
             model = EXCLUDED.model,
             timeout_ms = EXCLUDED.timeout_ms,
             default_share_prompt = EXCLUDED.default_share_prompt,
             token_configured = EXCLUDED.token_configured,
             token_key_version = EXCLUDED.token_key_version,
             token_updated_at_ms = EXCLUDED.token_updated_at_ms,
             updated_at_ms = EXCLUDED.updated_at_ms
           RETURNING ${selectColumns}`,
          [
            input.enabled,
            normalized.endpointUrl,
            model,
            input.timeoutMs,
            input.defaultSharePrompt,
            JEV_ROUTING_CREDENTIAL_REF,
            tokenConfigured,
            tokenKeyVersion,
            tokenUpdatedAtMs,
            nowMs,
          ],
        );
        if (rows.length !== 1) throw new Error('Jev config store unavailable');
        await appendAudit(
          tx,
          nowMs,
          context,
          'write',
          'allowed',
          tokenRotated,
          tokenCleared,
          tokenKeyVersion,
        );
        return { ok: true as const, record: mapConfigRow(rows[0]) };
      });
      if (!result.ok) {
        throw new JevOriginChangeRequiresTokenError();
      }
      return result.record;
    },
    async remove(context: JevConfigAuditContext): Promise<{ readonly deleted: boolean }> {
      return await durable.transaction(async (tx) => {
        const nowMs = currentTime();
        const deletedConfig = await tx.query(
          'DELETE FROM management_jev_config WHERE singleton = true RETURNING singleton',
          [],
        );
        await tx.query('DELETE FROM provider_credential_envelopes WHERE credential_ref = $1', [
          JEV_ROUTING_CREDENTIAL_REF,
        ]);
        const deleted = deletedConfig.rows.length > 0;
        await appendAudit(tx, nowMs, context, 'delete', 'allowed', false, deleted, null);
        return { deleted };
      });
    },
    async resolveToken(): Promise<string | undefined> {
      return await ports.connection.transaction(async (tx) => {
        const { rows } = await tx.query(
          'SELECT token_configured, credential_ref FROM management_jev_config WHERE singleton = true',
          [],
        );
        if (rows.length !== 1) return undefined;
        const row = asRow(rows[0]);
        if (!row.token_configured || row.credential_ref !== JEV_ROUTING_CREDENTIAL_REF)
          return undefined;
        return await withEncryptedStore(tx, (encrypted) =>
          encrypted.read(JEV_ROUTING_CREDENTIAL_REF),
        );
      });
    },
  };
}
