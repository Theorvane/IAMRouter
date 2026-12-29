import { type DiscoveryOverride, defaultDiscoveryPolicy } from '../providers/discovery-policy.ts';
import { getProviderCatalogEntry } from '../providers/provider-catalog.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { optionalModelMetadata } from './optional-model-metadata.ts';

export class DiscoveryPolicyAccountError extends Error {
  readonly reason: 'not_found' | 'provider_retired' | 'origin_unsupported';
  constructor(reason: 'not_found' | 'provider_retired' | 'origin_unsupported') {
    super('Discovery policy account unavailable');
    this.name = 'DiscoveryPolicyAccountError';
    this.reason = reason;
  }
}

export interface DiscoveryPolicyAccount {
  readonly id: string;
  readonly providerKind: string;
  readonly origin: string;
}
const valid = (value: unknown): value is DiscoveryOverride =>
  value === 'auto' || value === 'all' || value === 'reviewed';
/** A real cascading FK is required, including for old binaries deleting/recreating accounts. */
async function check(tx: Pick<MigrationTransaction, 'query'>, write = false) {
  const result = await tx.query(
    `SELECT to_regclass('self_service_discovery_policy') IS NOT NULL AS present,
    EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = to_regclass('self_service_discovery_policy')
      AND c.relkind = 'r' AND c.relpersistence = 'p' AND NOT c.relrowsecurity
      AND EXISTS (SELECT 1 FROM pg_constraint f WHERE f.conrelid = c.oid
        AND f.contype = 'f' AND f.convalidated AND f.confdeltype = 'c'
        AND f.confrelid = to_regclass('management_provider_accounts')
        AND f.conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=c.oid AND attname='account_id')]::smallint[]
        AND f.confkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=f.confrelid AND attname='account_id')]::smallint[])) AS safe`,
    [],
  );
  const row = result.rows[0] as { present?: unknown; safe?: unknown } | undefined;
  if (!row?.present) return 'missing' as const;
  if (row.safe !== true) throw new Error('Discovery policy store unavailable');
  // Querying the relation below checks real privileges and column types, not just a probe.
  if (write)
    await tx.query(
      'SELECT account_id, version, policy, updated_at_ms FROM self_service_discovery_policy LIMIT 0',
      [],
    );
  return 'available' as const;
}
export async function readDiscoveryPolicy(
  connection: MigrationConnection,
  account: DiscoveryPolicyAccount,
  client?: Pick<MigrationTransaction, 'query' | 'optional'>,
) {
  const providerDefault = defaultDiscoveryPolicy(
    getProviderCatalogEntry(account.providerKind)?.defaultOrigin === account.origin
      ? account.providerKind
      : 'custom',
  );
  const found = await optionalModelMetadata(connection, client, async (tx) => {
    const status = await check(tx);
    if (status === 'missing') return { status, override: 'auto' as const };
    const result = await tx.query(
      'SELECT version, policy FROM self_service_discovery_policy WHERE account_id=$1',
      [account.id],
    );
    if (result.rows.length > 1) throw new Error('Discovery policy store unavailable');
    const row = result.rows[0] as { version?: unknown; policy?: unknown } | undefined;
    if (row && (row.version !== 1 || !valid(row.policy)))
      throw new Error('Discovery policy store unavailable');
    return { status, override: row ? (row.policy as DiscoveryOverride) : ('auto' as const) };
  });
  const override = found?.override ?? 'auto';
  return {
    version: 1 as const,
    providerDefault,
    override,
    effective: override === 'auto' ? providerDefault : override,
    status: found?.status ?? ('unavailable' as const),
  };
}
/** Explicit writes are never optional: table/write/audit failure aborts the authoritative transaction. */
export async function writeDiscoveryPolicy(
  tx: MigrationTransaction,
  accountId: string,
  policy: DiscoveryOverride,
  now: number,
) {
  if ((await check(tx, true)) !== 'available')
    throw new Error('Discovery policy store unavailable');
  const account = await tx.query(
    'SELECT provider_kind,origin FROM management_provider_accounts WHERE account_id=$1 FOR UPDATE',
    [accountId],
  );
  if (account.rows.length === 0) throw new DiscoveryPolicyAccountError('not_found');
  if (account.rows.length !== 1) throw new Error('Discovery policy account unavailable');
  const accountRow = account.rows[0] as { provider_kind?: unknown; origin?: unknown };
  const catalog = getProviderCatalogEntry(String(accountRow.provider_kind ?? ''));
  if (!catalog) throw new DiscoveryPolicyAccountError('provider_retired');
  if (accountRow.origin !== catalog.defaultOrigin)
    throw new DiscoveryPolicyAccountError('origin_unsupported');
  const previous = await tx.query(
    'SELECT version, policy FROM self_service_discovery_policy WHERE account_id=$1 FOR UPDATE',
    [accountId],
  );
  const row = previous.rows[0] as { version?: unknown; policy?: unknown } | undefined;
  if (previous.rows.length > 1 || (row && (row.version !== 1 || !valid(row.policy))))
    throw new Error('Discovery policy store unavailable');
  await tx.query(
    `INSERT INTO self_service_discovery_policy(account_id,version,policy,updated_at_ms)
    VALUES($1,1,$2,$3) ON CONFLICT(account_id) DO UPDATE SET version=1,policy=EXCLUDED.policy,updated_at_ms=EXCLUDED.updated_at_ms`,
    [accountId, policy, now],
  );
}
