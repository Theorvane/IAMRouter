import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import { createEncryptedProviderStore } from '../storage/encrypted-provider-storage.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  type ProviderAccountAuditContext,
  type ProviderAccountWriteAction,
  type ProviderAccountWriteResult,
  projectRedactedProviderAccount,
  type RedactedProviderAccount,
} from './builtin-management-provider-accounts.ts';
import {
  createProtectedWrappingKeyResolver,
  readProtectedWrappingKeyCustody,
} from './builtin-management-wrapping-key-custody.ts';

function asRow(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Provider account store unavailable');
  }
  return value as Record<string, unknown>;
}

function asInteger(value: unknown): number {
  const parsed =
    typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value) ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('Provider account store unavailable');
  }
  return parsed;
}

function mapAccountRow(value: unknown): RedactedProviderAccount {
  const row = asRow(value);
  return projectRedactedProviderAccount({
    accountId: row.account_id,
    providerKind: row.provider_kind,
    label: row.label,
    origin: row.origin,
    enabled: row.enabled,
    credentialConfigured: row.credential_configured,
    credentialKeyVersion: row.credential_key_version ?? null,
    credentialUpdatedAtMs:
      row.credential_updated_at_ms === null || row.credential_updated_at_ms === undefined
        ? null
        : asInteger(row.credential_updated_at_ms),
    updatedAtMs: asInteger(row.updated_at_ms),
  });
}

async function appendAudit(
  tx: MigrationTransaction,
  nowMs: number,
  context: ProviderAccountAuditContext,
  operation: 'list' | 'write' | 'create' | 'update' | 'rotate-credential' | 'set-enabled',
  accountId: string | null,
  outcome: 'allowed' | 'denied' | 'conflict' | 'not_found' | 'invalid' | 'unavailable',
  keyVersion: string | null = null,
): Promise<void> {
  const { rows } = await tx.query(
    `INSERT INTO management_provider_account_audit
      (occurred_at_ms, request_id, actor_id, policy_versions, operation, account_id, outcome, key_version)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
     RETURNING event_id`,
    [
      nowMs,
      context.requestId,
      context.actorId,
      JSON.stringify(context.policyVersions),
      operation,
      accountId,
      outcome,
      keyVersion,
    ],
  );
  if (rows.length !== 1) throw new Error('Provider account audit unavailable');
  asInteger(asRow(rows[0]).event_id);
}

const selectColumns = `account_id, provider_kind, label, origin, enabled,
  credential_configured, credential_key_version, credential_updated_at_ms, updated_at_ms`;

/**
 * PostgreSQL-backed provider accounts adapter composing PR #1161 createEncryptedProviderStore
 * with protected external wrapping-key custody and durable audit.
 */
export function createPostgresBuiltinProviderAccountsPort(ports: {
  readonly connection: MigrationConnection;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
}): BuiltinManagementProviderAccountsPort {
  const durable = createDurableAuditConnection(ports.connection, [
    'management_provider_account_audit',
  ]);
  const resolveWrappingKey = createProtectedWrappingKeyResolver(ports.wrappingKeyFile);
  const currentTime = () => {
    const value = ports.now();
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error('Provider account clock invalid');
    return value;
  };

  return {
    async auditDenied(
      context: ProviderAccountAuditContext,
      operation: 'list' | 'write',
    ): Promise<void> {
      await durable.transaction(async (tx) => {
        await appendAudit(tx, currentTime(), context, operation, null, 'denied');
      });
    },
    async list(context: ProviderAccountAuditContext): Promise<readonly RedactedProviderAccount[]> {
      return await durable.transaction(async (tx) => {
        const nowMs = currentTime();
        await appendAudit(tx, nowMs, context, 'list', null, 'allowed');
        const { rows } = await tx.query(
          `SELECT ${selectColumns} FROM management_provider_accounts ORDER BY account_id ASC LIMIT 256`,
          [],
        );
        return rows.map(mapAccountRow);
      });
    },
    async write(
      context: ProviderAccountAuditContext,
      mutation: ProviderAccountWriteAction,
    ): Promise<ProviderAccountWriteResult> {
      return await durable.transaction(async (tx) => {
        const nowMs = currentTime();
        if (mutation.action === 'create') {
          const existing = await tx.query(
            'SELECT account_id FROM management_provider_accounts WHERE account_id = $1 FOR UPDATE',
            [mutation.accountId],
          );
          if (existing.rows.length > 0) {
            await appendAudit(tx, nowMs, context, 'create', mutation.accountId, 'conflict');
            return { status: 'conflict' };
          }
          const custody = await readProtectedWrappingKeyCustody(ports.wrappingKeyFile);
          const credentialRef = `provider-account:${mutation.accountId}`;
          const encryptedStore = createEncryptedProviderStore(tx, resolveWrappingKey);
          await encryptedStore.put(credentialRef, custody.activeKeyId, mutation.credential);
          const inserted = await tx.query(
            `INSERT INTO management_provider_accounts
              (account_id, provider_kind, label, origin, enabled, credential_ref, credential_configured, credential_key_version, credential_updated_at_ms, updated_at_ms)
             VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,$8)
             RETURNING ${selectColumns}`,
            [
              mutation.accountId,
              mutation.providerKind,
              mutation.label,
              mutation.origin,
              mutation.enabled,
              credentialRef,
              custody.activeKeyId,
              nowMs,
            ],
          );
          if (inserted.rows.length !== 1) throw new Error('Provider account write unavailable');
          await appendAudit(
            tx,
            nowMs,
            context,
            'create',
            mutation.accountId,
            'allowed',
            custody.activeKeyId,
          );
          return { status: 'ok', account: mapAccountRow(inserted.rows[0]) };
        }

        const existing = await tx.query(
          `SELECT account_id, credential_ref FROM management_provider_accounts WHERE account_id = $1 FOR UPDATE`,
          [mutation.accountId],
        );
        if (existing.rows.length === 0) {
          await appendAudit(tx, nowMs, context, mutation.action, mutation.accountId, 'not_found');
          return { status: 'not_found' };
        }
        const credentialRef = asRow(existing.rows[0]).credential_ref;
        if (typeof credentialRef !== 'string' || !credentialRef) {
          throw new Error('Provider account store unavailable');
        }

        if (mutation.action === 'rotate-credential') {
          const custody = await readProtectedWrappingKeyCustody(ports.wrappingKeyFile);
          const encryptedStore = createEncryptedProviderStore(tx, resolveWrappingKey);
          await encryptedStore.put(credentialRef, custody.activeKeyId, mutation.credential);
          const updated = await tx.query(
            `UPDATE management_provider_accounts
             SET credential_configured = true,
                 credential_key_version = $2,
                 credential_updated_at_ms = $3,
                 updated_at_ms = $3
             WHERE account_id = $1
             RETURNING ${selectColumns}`,
            [mutation.accountId, custody.activeKeyId, nowMs],
          );
          if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
          await appendAudit(
            tx,
            nowMs,
            context,
            'rotate-credential',
            mutation.accountId,
            'allowed',
            custody.activeKeyId,
          );
          return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
        }

        if (mutation.action === 'update') {
          const updated = await tx.query(
            `UPDATE management_provider_accounts
             SET label = $2, enabled = $3, updated_at_ms = $4
             WHERE account_id = $1
             RETURNING ${selectColumns}`,
            [mutation.accountId, mutation.label, mutation.enabled, nowMs],
          );
          if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
          await appendAudit(tx, nowMs, context, 'update', mutation.accountId, 'allowed');
          return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
        }

        const updated = await tx.query(
          `UPDATE management_provider_accounts
           SET enabled = $2, updated_at_ms = $3
           WHERE account_id = $1
           RETURNING ${selectColumns}`,
          [mutation.accountId, mutation.enabled, nowMs],
        );
        if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
        await appendAudit(tx, nowMs, context, 'set-enabled', mutation.accountId, 'allowed');
        return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
      });
    },
  };
}
