import {
  isExecutableProviderDestination,
  isKnownRetiredDestination,
  isRetiredProviderKind,
} from '../providers/destination-policy.ts';
import {
  CLOUDFLARE_ACCOUNT_ID_PATTERN,
  isSafePublicHttpsOrigin,
  isValidCloudflareCombinedCredential,
} from '../providers/free-tier-openai-compat.ts';
import { getProviderCatalogEntry, isClosedProviderKind } from '../providers/provider-catalog.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import { createEncryptedProviderStore } from '../storage/encrypted-provider-storage.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL,
  type ProviderAccountAuditContext,
  type ProviderAccountWriteAction,
  type ProviderAccountWriteResult,
  type ProviderBillingTier,
  projectRedactedProviderAccount,
  type QuotaResetPolicy,
  type QuotaUnit,
  type RedactedProviderAccount,
} from './builtin-management-provider-accounts.ts';
import {
  createProtectedWrappingKeyResolver,
  readProtectedWrappingKeyCustody,
} from './builtin-management-wrapping-key-custody.ts';
import { optionalModelMetadata } from './optional-model-metadata.ts';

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

function asNullableInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return asInteger(value);
}

const MAX_ACCOUNT_UPDATED_AT_MS = 9007199254740991;
function nextAccountUpdatedAtMs(current: number, nowMs: number): number {
  if (current >= MAX_ACCOUNT_UPDATED_AT_MS) throw new Error('Provider account write unavailable');
  const next = Math.max(current + 1, nowMs);
  if (!Number.isSafeInteger(next) || next > MAX_ACCOUNT_UPDATED_AT_MS)
    throw new Error('Provider account write unavailable');
  return next;
}

function mapAccountRow(value: unknown): RedactedProviderAccount {
  const row = asRow(value);
  return projectRedactedProviderAccount({
    accountId: row.account_id,
    providerKind: row.provider_kind,
    label: row.label,
    origin: row.origin,
    enabled: row.enabled,
    ...(row.auth_mechanism !== undefined ? { authMechanism: row.auth_mechanism } : {}),
    ...(row.billing_tier !== undefined ? { billingTier: row.billing_tier } : {}),
    ...(row.quota_unit !== undefined ? { quotaUnit: row.quota_unit } : {}),
    ...(row.quota_limit !== undefined ? { quotaLimit: asNullableInteger(row.quota_limit) } : {}),
    ...(row.quota_reset_policy !== undefined ? { quotaResetPolicy: row.quota_reset_policy } : {}),
    ...(row.cooldown_until_ms !== undefined
      ? { cooldownUntilMs: asNullableInteger(row.cooldown_until_ms) }
      : {}),
    credentialConfigured: row.credential_configured,
    credentialKeyVersion: row.credential_key_version ?? null,
    credentialUpdatedAtMs: asNullableInteger(row.credential_updated_at_ms),
    updatedAtMs: asInteger(row.updated_at_ms),
  });
}

async function appendAudit(
  tx: MigrationTransaction,
  nowMs: number,
  context: ProviderAccountAuditContext,
  operation:
    | 'list'
    | 'write'
    | 'create'
    | 'update'
    | 'rotate-credential'
    | 'set-enabled'
    | 'set-cooldown'
    | 'delete',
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
  auth_mechanism, billing_tier, quota_unit, quota_limit, quota_reset_policy, cooldown_until_ms,
  credential_configured, credential_key_version, credential_updated_at_ms, updated_at_ms`;

const evidenceTables = [
  'self_service_jev_prices',
  'self_service_jev_benchmarks',
  'self_service_jev_quota',
] as const;

/** Fixed trusted identifiers only; absent optional tables are skipped, permission errors propagate. */
async function deleteEvidenceForAccount(
  tx: MigrationTransaction,
  accountId: string,
  tables: readonly (typeof evidenceTables)[number][],
): Promise<void> {
  for (const table of tables) {
    const present = await tx.query(`SELECT to_regclass('${table}') IS NOT NULL AS present`, []);
    if (asRow(present.rows[0] ?? {}).present === true) {
      await tx.query(`DELETE FROM ${table} WHERE account_id = $1`, [accountId]);
    }
  }
}

/** Stored rows remain readable, disableable and deletable, never executable or rewritable. */
function isClosedStoredAccount(providerKind: string, origin: unknown): boolean {
  if (
    isRetiredProviderKind(providerKind) ||
    isClosedProviderKind(providerKind) ||
    isKnownRetiredDestination(origin)
  )
    return true;
  const catalog = getProviderCatalogEntry(providerKind);
  return !catalog || typeof origin !== 'string' || origin !== catalog.defaultOrigin;
}

function encodeCredentialForStorage(input: {
  readonly providerKind: string;
  readonly credential?: string | undefined;
  readonly accountIdentifier?: string | undefined;
  readonly keyless?: boolean | undefined;
}): string | undefined {
  const catalog = getProviderCatalogEntry(input.providerKind);
  if (!catalog) return undefined;
  if (input.keyless === true) {
    if (!catalog.keylessAllowed) return undefined;
    return input.credential?.trim() ? input.credential.trim() : 'anonymous';
  }
  const secret = input.credential;
  if (!secret) return undefined;
  if (catalog.requiresAccountId) {
    if (input.accountIdentifier !== undefined) {
      const accountId = input.accountIdentifier.trim();
      const combined = `${accountId}:${secret}`;
      if (
        !CLOUDFLARE_ACCOUNT_ID_PATTERN.test(accountId) ||
        !isValidCloudflareCombinedCredential(combined)
      ) {
        return undefined;
      }
      return combined;
    }
    if (isValidCloudflareCombinedCredential(secret)) {
      return secret;
    }
    return undefined;
  }
  return secret;
}

function resolveQuotaConfiguration(
  providerKind: string,
  input: {
    readonly billingTier?: ProviderBillingTier | undefined;
    readonly quotaUnit?: QuotaUnit | null | undefined;
    readonly quotaLimit?: number | null | undefined;
    readonly quotaResetPolicy?: QuotaResetPolicy | null | undefined;
  },
  isCreate: boolean,
): {
  readonly billingTier: ProviderBillingTier;
  readonly quotaUnit: QuotaUnit | null;
  readonly quotaLimit: number | null;
  readonly quotaResetPolicy: QuotaResetPolicy | null;
} {
  const catalog = getProviderCatalogEntry(providerKind);
  const defaultTier: ProviderBillingTier = catalog?.billingTier ?? 'payg';
  const defaultQuota = isCreate ? (catalog?.defaultQuota ?? null) : null;

  const quotaLimit =
    input.quotaLimit !== undefined ? input.quotaLimit : (defaultQuota?.limit ?? null);
  const quotaUnit = quotaLimit === null ? null : (input.quotaUnit ?? defaultQuota?.unit ?? 'RPD');
  const quotaResetPolicy =
    quotaLimit === null
      ? null
      : (input.quotaResetPolicy ?? defaultQuota?.resetPolicy ?? 'midnight_utc');

  let billingTier: ProviderBillingTier = input.billingTier ?? defaultTier;
  if (billingTier === 'payg' && quotaLimit !== null) {
    billingTier = 'capped';
  } else if (billingTier === 'capped' && quotaLimit === null) {
    billingTier = 'payg';
  }

  return { billingTier, quotaUnit, quotaLimit, quotaResetPolicy };
}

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
          await tx.query(PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL, []);
          const catalog = getProviderCatalogEntry(mutation.providerKind);
          if (
            !catalog ||
            mutation.origin !== catalog.defaultOrigin ||
            !isExecutableProviderDestination(mutation.providerKind, mutation.origin)
          ) {
            await appendAudit(tx, nowMs, context, 'create', mutation.accountId, 'invalid');
            return { status: 'invalid' };
          }
          const existing = await tx.query(
            'SELECT account_id FROM management_provider_accounts WHERE account_id = $1 FOR UPDATE',
            [mutation.accountId],
          );
          if (existing.rows.length > 0) {
            await appendAudit(tx, nowMs, context, 'create', mutation.accountId, 'conflict');
            return { status: 'conflict' };
          }
          const modelTable = await tx.query(
            "SELECT to_regclass('self_service_registered_models') IS NOT NULL AS present",
            [],
          );
          if (asRow(modelTable.rows[0] ?? {}).present === true) {
            const bound = await tx.query(
              "SELECT 1 FROM self_service_registered_models WHERE account_id=$1 OR definition->>'accountId'=$1 LIMIT 1",
              [mutation.accountId],
            );
            if (bound.rows.length > 0) {
              await appendAudit(tx, nowMs, context, 'create', mutation.accountId, 'conflict');
              return { status: 'conflict' };
            }
          }
          const secretToStore = encodeCredentialForStorage({
            providerKind: mutation.providerKind,
            credential: mutation.credential,
            accountIdentifier: mutation.accountIdentifier,
            keyless: mutation.keyless,
          });
          if (!secretToStore) {
            await appendAudit(tx, nowMs, context, 'create', mutation.accountId, 'invalid');
            return { status: 'invalid' };
          }
          const isKeylessAnonymous =
            mutation.keyless === true &&
            catalog?.keylessAllowed === true &&
            !mutation.credential?.trim();
          const authMechanism = isKeylessAnonymous
            ? 'keyless_or_api_key'
            : (mutation.authMechanism ?? catalog?.authMechanism ?? 'api_key');
          const quotaCfg = resolveQuotaConfiguration(mutation.providerKind, mutation, true);

          const custody = await readProtectedWrappingKeyCustody(ports.wrappingKeyFile);
          const credentialRef = `provider-account:${mutation.accountId}`;
          const encryptedStore = createEncryptedProviderStore(tx, resolveWrappingKey);
          await encryptedStore.put(credentialRef, custody.activeKeyId, secretToStore);
          const inserted = await tx.query(
            `INSERT INTO management_provider_accounts
              (account_id, provider_kind, label, origin, enabled,
               auth_mechanism, billing_tier, quota_unit, quota_limit, quota_reset_policy, cooldown_until_ms,
               credential_ref, credential_configured, credential_key_version, credential_updated_at_ms, updated_at_ms)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,$12,$13,$14,$15)
             RETURNING ${selectColumns}`,
            [
              mutation.accountId,
              mutation.providerKind,
              mutation.label,
              mutation.origin,
              mutation.enabled,
              authMechanism,
              quotaCfg.billingTier,
              quotaCfg.quotaUnit,
              quotaCfg.quotaLimit,
              quotaCfg.quotaResetPolicy,
              credentialRef,
              !isKeylessAnonymous,
              isKeylessAnonymous ? null : custody.activeKeyId,
              isKeylessAnonymous ? null : nowMs,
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
            isKeylessAnonymous ? null : custody.activeKeyId,
          );
          return { status: 'ok', account: mapAccountRow(inserted.rows[0]) };
        }

        await tx.query(PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL, []);
        const existing = await tx.query(
          `SELECT ${selectColumns}, credential_ref
           FROM management_provider_accounts WHERE account_id = $1 FOR UPDATE`,
          [mutation.accountId],
        );
        if (existing.rows.length === 0) {
          await appendAudit(tx, nowMs, context, mutation.action, mutation.accountId, 'not_found');
          return { status: 'not_found' };
        }
        const existingRow = asRow(existing.rows[0]);
        const credentialRef = existingRow.credential_ref;
        const existingProviderKind = String(existingRow.provider_kind ?? '');
        if (typeof credentialRef !== 'string' || !credentialRef) {
          throw new Error('Provider account store unavailable');
        }

        const currentUpdatedAtMs = asInteger(existingRow.updated_at_ms);
        if (mutation.action === 'delete') {
          const deletedSnapshot = mapAccountRow(existingRow);
          await deleteEvidenceForAccount(tx, mutation.accountId, evidenceTables);
          await tx.query('DELETE FROM management_provider_accounts WHERE account_id = $1', [
            mutation.accountId,
          ]);
          await tx.query('DELETE FROM provider_credential_envelopes WHERE credential_ref = $1', [
            credentialRef,
          ]);
          await optionalModelMetadata(ports.connection, tx, async (tx) => {
            const metaCheck = await tx.query(
              `SELECT CASE WHEN to_regclass('self_service_model_metadata') IS NOT NULL
              THEN has_table_privilege(current_user, 'self_service_model_metadata', 'DELETE')
                AND has_table_privilege(current_user, 'self_service_model_metadata', 'SELECT')
                AND (
                  SELECT (NOT c.relrowsecurity)
                    OR (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)
                    OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
                  FROM pg_class c WHERE c.oid = to_regclass('self_service_model_metadata')
                )
              ELSE false END AS ready`,
              [],
            );
            if (asRow(metaCheck.rows[0] ?? {}).ready === true) {
              await tx.query('DELETE FROM self_service_model_metadata WHERE account_id = $1', [
                mutation.accountId,
              ]);
            }
          });
          await appendAudit(tx, nowMs, context, 'delete', mutation.accountId, 'allowed');
          return { status: 'ok', account: deletedSnapshot };
        }

        if (isClosedStoredAccount(existingProviderKind, existingRow.origin)) {
          if (mutation.action === 'set-enabled' && mutation.enabled === false) {
            const disabled = await tx.query(
              `UPDATE management_provider_accounts
               SET enabled = false, updated_at_ms = $2
               WHERE account_id = $1
               RETURNING ${selectColumns}`,
              [mutation.accountId, nextAccountUpdatedAtMs(currentUpdatedAtMs, nowMs)],
            );
            if (disabled.rows.length !== 1) throw new Error('Provider account write unavailable');
            await appendAudit(tx, nowMs, context, 'set-enabled', mutation.accountId, 'allowed');
            return { status: 'ok', account: mapAccountRow(disabled.rows[0]) };
          }
          await appendAudit(tx, nowMs, context, mutation.action, mutation.accountId, 'invalid');
          return { status: 'invalid' };
        }

        const proposedOrigin =
          mutation.action === 'update' && mutation.origin !== undefined
            ? mutation.origin
            : existingRow.origin;
        const activates =
          mutation.action === 'rotate-credential' ||
          ((mutation.action === 'update' || mutation.action === 'set-enabled') &&
            mutation.enabled &&
            existingRow.enabled !== true);
        const changesOrigin =
          mutation.action === 'update' &&
          mutation.origin !== undefined &&
          mutation.origin !== existingRow.origin;
        if (
          (activates || changesOrigin) &&
          (!isExecutableProviderDestination(existingProviderKind, existingRow.origin) ||
            !isExecutableProviderDestination(existingProviderKind, proposedOrigin))
        ) {
          await appendAudit(tx, nowMs, context, mutation.action, mutation.accountId, 'invalid');
          return { status: 'invalid' };
        }

        if (mutation.action === 'rotate-credential') {
          const secretToStore = encodeCredentialForStorage({
            providerKind: existingProviderKind,
            credential: mutation.credential,
            accountIdentifier: mutation.accountIdentifier,
            keyless: mutation.keyless,
          });
          if (!secretToStore) {
            await appendAudit(
              tx,
              nowMs,
              context,
              'rotate-credential',
              mutation.accountId,
              'invalid',
            );
            return { status: 'invalid' };
          }
          const rotateCatalog = getProviderCatalogEntry(existingProviderKind);
          const isKeylessAnonymous =
            mutation.keyless === true &&
            rotateCatalog?.keylessAllowed === true &&
            !mutation.credential?.trim();
          const custody = await readProtectedWrappingKeyCustody(ports.wrappingKeyFile);
          const encryptedStore = createEncryptedProviderStore(tx, resolveWrappingKey);
          await encryptedStore.put(credentialRef, custody.activeKeyId, secretToStore);
          const updated = await tx.query(
            `UPDATE management_provider_accounts
             SET credential_configured = $2,
                 credential_key_version = $3,
                 credential_updated_at_ms = $4,
                 updated_at_ms = $5
             WHERE account_id = $1
             RETURNING ${selectColumns}`,
            [
              mutation.accountId,
              !isKeylessAnonymous,
              isKeylessAnonymous ? null : custody.activeKeyId,
              isKeylessAnonymous ? null : nowMs,
              nextAccountUpdatedAtMs(currentUpdatedAtMs, nowMs),
            ],
          );
          if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
          await deleteEvidenceForAccount(tx, mutation.accountId, ['self_service_jev_quota']);
          await appendAudit(
            tx,
            nowMs,
            context,
            'rotate-credential',
            mutation.accountId,
            'allowed',
            isKeylessAnonymous ? null : custody.activeKeyId,
          );
          return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
        }

        if (mutation.action === 'update') {
          let nextOrigin = String(existingRow.origin ?? '');
          if (mutation.origin !== undefined && changesOrigin) {
            const updateCatalog = getProviderCatalogEntry(existingProviderKind);
            if (!updateCatalog) {
              await appendAudit(tx, nowMs, context, 'update', mutation.accountId, 'invalid');
              return { status: 'invalid' };
            }
            if (updateCatalog.defaultOrigin) {
              if (mutation.origin !== updateCatalog.defaultOrigin) {
                await appendAudit(tx, nowMs, context, 'update', mutation.accountId, 'invalid');
                return { status: 'invalid' };
              }
            } else if (!isSafePublicHttpsOrigin(mutation.origin)) {
              await appendAudit(tx, nowMs, context, 'update', mutation.accountId, 'invalid');
              return { status: 'invalid' };
            }
            nextOrigin = mutation.origin;
          }
          if (changesOrigin) await deleteEvidenceForAccount(tx, mutation.accountId, evidenceTables);

          const hasQuotaFields =
            mutation.billingTier !== undefined ||
            mutation.quotaUnit !== undefined ||
            mutation.quotaLimit !== undefined ||
            mutation.quotaResetPolicy !== undefined;

          const quotaCfg = hasQuotaFields
            ? resolveQuotaConfiguration(
                existingProviderKind,
                {
                  billingTier:
                    mutation.billingTier ?? (existingRow.billing_tier as ProviderBillingTier),
                  quotaUnit:
                    mutation.quotaUnit !== undefined
                      ? mutation.quotaUnit
                      : ((existingRow.quota_unit as QuotaUnit | null) ?? null),
                  quotaLimit:
                    mutation.quotaLimit !== undefined
                      ? mutation.quotaLimit
                      : asNullableInteger(existingRow.quota_limit),
                  quotaResetPolicy:
                    mutation.quotaResetPolicy !== undefined
                      ? mutation.quotaResetPolicy
                      : ((existingRow.quota_reset_policy as QuotaResetPolicy | null) ?? null),
                },
                false,
              )
            : {
                billingTier: existingRow.billing_tier as ProviderBillingTier,
                quotaUnit: (existingRow.quota_unit as QuotaUnit | null) ?? null,
                quotaLimit: asNullableInteger(existingRow.quota_limit),
                quotaResetPolicy:
                  (existingRow.quota_reset_policy as QuotaResetPolicy | null) ?? null,
              };

          const updated = await tx.query(
            `UPDATE management_provider_accounts
             SET label = $2,
                 enabled = $3,
                 origin = $4,
                 billing_tier = $5,
                 quota_unit = $6,
                 quota_limit = $7,
                 quota_reset_policy = $8,
                 updated_at_ms = $9
             WHERE account_id = $1
             RETURNING ${selectColumns}`,
            [
              mutation.accountId,
              mutation.label,
              mutation.enabled,
              nextOrigin,
              quotaCfg.billingTier,
              quotaCfg.quotaUnit,
              quotaCfg.quotaLimit,
              quotaCfg.quotaResetPolicy,
              nextAccountUpdatedAtMs(currentUpdatedAtMs, nowMs),
            ],
          );
          if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
          await appendAudit(tx, nowMs, context, 'update', mutation.accountId, 'allowed');
          return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
        }

        if (mutation.action === 'set-cooldown') {
          const updated = await tx.query(
            `UPDATE management_provider_accounts
             SET cooldown_until_ms = $2, updated_at_ms = $3
             WHERE account_id = $1
             RETURNING ${selectColumns}`,
            [
              mutation.accountId,
              mutation.cooldownUntilMs,
              nextAccountUpdatedAtMs(currentUpdatedAtMs, nowMs),
            ],
          );
          if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
          await appendAudit(tx, nowMs, context, 'set-cooldown', mutation.accountId, 'allowed');
          return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
        }

        const updated = await tx.query(
          `UPDATE management_provider_accounts
           SET enabled = $2, updated_at_ms = $3
           WHERE account_id = $1
           RETURNING ${selectColumns}`,
          [mutation.accountId, mutation.enabled, nextAccountUpdatedAtMs(currentUpdatedAtMs, nowMs)],
        );
        if (updated.rows.length !== 1) throw new Error('Provider account write unavailable');
        await appendAudit(tx, nowMs, context, 'set-enabled', mutation.accountId, 'allowed');
        return { status: 'ok', account: mapAccountRow(updated.rows[0]) };
      });
    },
  };
}
