import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { JevFailureStage } from '../shared/audit/event-projection.ts';
import type { MigrationConnection } from '../storage/postgres-migrations.ts';
import { JEV_ROUTING_CREDENTIAL_REF } from './builtin-management-jev-config.ts';
import { createConfiguredJevChoiceClient } from './builtin-management-jev-custody.ts';
import {
  createEncryptedProviderSecretResolver,
  validateEncryptedProviderCustodyStartup,
} from './encrypted-provider-secret-resolver.ts';
import { canonical } from './owned-runtime-approval.ts';
import { createPostgresBuiltinJevConfigStore } from './postgres-builtin-jev-config.ts';
import type { PostgresOwnedChatHandlerPorts } from './postgres-owned-chat-handler.ts';
import { createPostgresOwnedModelCatalog } from './postgres-owned-model-catalog.ts';
import { createSelfServiceModels } from './self-service-models.ts';
import { createSelfServiceRuntime } from './self-service-runtime.ts';

const reference = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9._:/-]+$/u);
const schema = z
  .strictObject({
    wrappingKeyFile: z
      .string()
      .min(1)
      .max(4096)
      .refine((value) => isAbsolute(value) && !value.includes('\0')),
    bindingKey: z.strictObject({
      id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u),
      credentialRef: reference,
    }),
    providerCredentialRefs: z.array(reference).max(1024),
    selfServiceModels: z.boolean().optional(),
    embeddingsEnabled: z.boolean().optional(),
    routingQualityEnforcementEnabled: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.bindingKey.credentialRef !== JEV_ROUTING_CREDENTIAL_REF &&
      (value.embeddingsEnabled !== true || value.selfServiceModels === true) &&
      new Set(value.providerCredentialRefs).size === value.providerCredentialRefs.length &&
      value.providerCredentialRefs.every(
        (ref) => ref !== value.bindingKey.credentialRef && ref !== JEV_ROUTING_CREDENTIAL_REF,
      ),
  );
export type LiveGatewayDatabaseConfig = z.infer<typeof schema>;
type Sources = Pick<PostgresOwnedChatHandlerPorts, 'now' | 'loadRuntimeApproval' | 'readHealth'>;
const unavailable = () => new Error('Live gateway bindings unavailable');

export function parseLiveGatewayDatabaseConfig(value: unknown): LiveGatewayDatabaseConfig {
  try {
    return schema.parse(structuredClone(value));
  } catch {
    throw unavailable();
  }
}

/** No writes, alternate secret resolver or environment token source. Caller owns connection. */
export async function createPostgresLiveGatewayBindings(
  ports: Sources & {
    readonly connection: MigrationConnection & {
      query(
        sql: string,
        params: readonly unknown[],
      ): Promise<{ readonly rows: readonly unknown[] }>;
    };
    readonly config: LiveGatewayDatabaseConfig;
    readonly runtimeModelCatalog?: ReturnType<typeof createPostgresOwnedModelCatalog>;
  },
) {
  let bindingBytes: Buffer | undefined;
  try {
    const config = parseLiveGatewayDatabaseConfig(ports.config);
    const { connection, now, loadRuntimeApproval, readHealth } = ports;
    const encrypted = { enabled: true, wrappingKeyFile: config.wrappingKeyFile } as const;
    await validateEncryptedProviderCustodyStartup(connection, encrypted);
    const resolveEncrypted = createEncryptedProviderSecretResolver(connection, encrypted);
    const binding = await resolveEncrypted(config.bindingKey.credentialRef);
    if (typeof binding !== 'string' || !/^[a-f0-9]{64}$/u.test(binding) || /^0{64}$/u.test(binding))
      throw unavailable();
    bindingBytes = Buffer.from(binding, 'hex');
    const allowed = new Set(config.providerCredentialRefs);
    const store = createPostgresBuiltinJevConfigStore({
      connection,
      wrappingKeyFile: config.wrappingKeyFile,
      now,
    });
    // Missing optional Jev schema is a startup failure, not permission to use env credentials.
    await store.get();
    const loadJevChoice: NonNullable<PostgresOwnedChatHandlerPorts['loadJevChoice']> = async (
      signal,
      onFailureStage,
    ) => {
      let stage: JevFailureStage = 'config-read';
      try {
        if (signal.aborted) {
          stage = 'abort';
          throw unavailable();
        }
        const current = await store.get();
        if (signal.aborted) {
          stage = 'abort';
          throw unavailable();
        }
        if (!current?.enabled || !current.tokenConfigured) return undefined;
        stage = 'endpoint';
        return createConfiguredJevChoiceClient({
          endpointUrl: current.endpointUrl,
          model: current.model,
          timeoutMs: current.timeoutMs,
          defaultSharePrompt: current.defaultSharePrompt,
          resolveToken: async () => {
            let tokenStage: JevFailureStage = 'credential-snapshot';
            try {
              if (signal.aborted) {
                tokenStage = 'abort';
                throw unavailable();
              }
              return await connection.transaction(async (tx) => {
                // One read-only snapshot binds endpoint and envelope without granting the
                // inference role UPDATE permission for a row lock. UI writes remain separate.
                await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
                const lockedStore = createPostgresBuiltinJevConfigStore({
                  connection: { transaction: (callback) => callback(tx) },
                  wrappingKeyFile: config.wrappingKeyFile,
                  now,
                });
                const latest = await lockedStore.get();
                if (signal.aborted) {
                  tokenStage = 'abort';
                  throw unavailable();
                }
                if (!latest || canonical(latest) !== canonical(current)) {
                  onFailureStage?.('credential-snapshot');
                  return undefined;
                }
                tokenStage = 'credential-read';
                const token = await lockedStore.resolveToken();
                if (signal.aborted) {
                  tokenStage = 'abort';
                  throw unavailable();
                }
                if (token === undefined) onFailureStage?.('credential-read');
                return token;
              });
            } catch {
              onFailureStage?.(tokenStage);
              throw unavailable();
            }
          },
        });
      } catch {
        onFailureStage?.(stage);
        throw unavailable();
      }
    };
    const runtimeModelCatalog =
      ports.runtimeModelCatalog ??
      createPostgresOwnedModelCatalog({
        connection,
        now,
        loadRuntimeApproval,
        readHealth,
      });
    return {
      bindingKey: { id: config.bindingKey.id, key: bindingBytes },
      resolveSecret: async (ref: string) => (allowed.has(ref) ? resolveEncrypted(ref) : undefined),
      loadJevChoice,
      runtimeModelCatalog,
      ...(config.selfServiceModels === true
        ? {
            selfServiceRuntime: createSelfServiceRuntime({
              embeddingsEnabled: config.embeddingsEnabled === true,
              routingQualityEnforcementEnabled: config.routingQualityEnforcementEnabled === true,
              connection,
              wrappingKeyFile: config.wrappingKeyFile,
              now,
              models: createSelfServiceModels({
                connection,
                wrappingKeyFile: config.wrappingKeyFile,
                now,
                log: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
              }),
              loadJevChoice,
            }),
          }
        : {}),
    };
  } catch {
    bindingBytes?.fill(0);
    throw unavailable();
  }
}
