import { createEncryptedProviderStore } from '../storage/encrypted-provider-storage.ts';
import {
  createProtectedWrappingKeyResolver,
  readProtectedWrappingKeyCustody,
} from './builtin-management-wrapping-key-custody.ts';

interface SqlPort {
  query(sql: string, params: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

export type EncryptedProviderSecretConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly wrappingKeyFile: string;
      readonly fallbackResolver?: (reference: string) => Promise<string | undefined>;
    }
  | {
      readonly enabled: true;
      readonly resolveWrappingKey: (keyId: string) => Promise<Uint8Array | undefined>;
      readonly clearReturnedWrappingKey?: boolean;
      readonly fallbackResolver?: (reference: string) => Promise<string | undefined>;
    };

/**
 * Validates that external wrapping-key custody and the optional
 * `provider_credential_envelopes` table are reachable before listening.
 */
export async function validateEncryptedProviderCustodyStartup(
  client: SqlPort,
  config: EncryptedProviderSecretConfig | undefined,
): Promise<void> {
  if (config?.enabled !== true) return;
  if ('wrappingKeyFile' in config) {
    await readProtectedWrappingKeyCustody(config.wrappingKeyFile);
  }
  await client.query('SELECT credential_ref FROM provider_credential_envelopes WHERE false', []);
}

/**
 * Opt-in just-in-time provider credential lookup backed by AES-256-GCM envelopes in PostgreSQL.
 * Decrypts strictly on demand with zero plaintext caching, zeroes wrapping-key and decipher
 * buffers immediately in `finally`, and fails closed on missing custody, tamper, or DB errors.
 */
export function createEncryptedProviderSecretResolver(
  client: SqlPort,
  config: EncryptedProviderSecretConfig | undefined,
): (reference: string) => Promise<string | undefined> {
  if (config?.enabled !== true) {
    return async () => undefined;
  }

  const baseResolver =
    'wrappingKeyFile' in config
      ? createProtectedWrappingKeyResolver(config.wrappingKeyFile)
      : config.resolveWrappingKey;
  const shouldClearReturnedKey =
    'wrappingKeyFile' in config ? true : config.clearReturnedWrappingKey === true;
  const fallbackResolver = config.fallbackResolver;

  return async (reference: string): Promise<string | undefined> => {
    const acquiredKeys: Uint8Array[] = [];
    const store = createEncryptedProviderStore(client, async (keyId) => {
      const bytes = await baseResolver(keyId);
      if (shouldClearReturnedKey && bytes instanceof Uint8Array) {
        acquiredKeys.push(bytes);
      }
      return bytes;
    });

    try {
      const tableCheck = await client.query(
        "SELECT to_regclass('management_provider_accounts') IS NOT NULL AS exists",
        [],
      );
      const hasAccountsTable =
        (tableCheck.rows[0] as { readonly exists?: unknown } | undefined)?.exists === true;
      if (hasAccountsTable) {
        const accountRow = await client.query(
          'SELECT enabled FROM management_provider_accounts WHERE credential_ref = $1',
          [reference],
        );
        const account = accountRow.rows[0] as { readonly enabled?: unknown } | undefined;
        if (account !== undefined && account.enabled !== true) {
          // Disabled provider accounts must never be decrypted or resolved at inference time.
          return undefined;
        }
      }
      const plaintext = await store.read(reference);
      if (plaintext !== undefined) {
        return plaintext;
      }
      if (fallbackResolver) {
        return await fallbackResolver(reference);
      }
      return undefined;
    } catch {
      // Fail closed on missing wrapping key, invalid custody permissions, tamper, or DB errors.
      // Never fall back silently or leak envelope/key/database details.
      throw new Error('Provider credential unavailable');
    } finally {
      for (const keyBytes of acquiredKeys) {
        keyBytes.fill(0);
      }
    }
  };
}
