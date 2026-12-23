import { z } from 'zod';
import { discoverApprovedConfigurationRegistry } from '../configuration/owned-configuration.ts';
import { capturePublicEndpointTarget } from '../providers/administrator-endpoint-binding.ts';
import { isSafePublicHttpsOrigin } from '../providers/free-tier-openai-compat.ts';
import { getProviderCatalogEntry } from '../providers/provider-catalog.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import type { ProviderAccountAuditContext } from './builtin-management-provider-accounts.ts';

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const displayName = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
export const registeredModelSchema = z.strictObject({
  id,
  accountId: id,
  upstreamModelId: id,
  displayName: displayName.optional(),
  basePath: z
    .string()
    .max(256)
    .regex(/^(?:\/[A-Za-z0-9_-]+)*$/u)
    .default('/v1'),
  enabled: z.boolean().default(true),
  capabilities: z
    .array(z.enum(['text', 'tools']))
    .min(1)
    .max(2)
    .default(['text']),
  maxInputTokens: z.number().int().min(1).max(262144).default(32768),
  maxOutputTokens: z.number().int().min(1).max(32768).default(4096),
  liabilityCeilingUsd: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/u)
    .refine((v) => /[1-9]/u.test(v))
    .default('1'),
  timeoutMs: z.number().int().min(500).max(120000).default(30000),
});
export const routerModelSchema = z.strictObject({
  id,
  displayName: displayName.optional(),
  enabled: z.boolean().default(true),
  strategy: z.enum(['priority', 'weighted', 'latency', 'jev']),
  candidates: z
    .array(
      z.strictObject({
        modelId: id,
        priority: z.number().int().min(0).max(128).default(0),
        weight: z.number().int().min(1).max(1000).default(1),
      }),
    )
    .min(1)
    .max(32),
  maxAttempts: z.number().int().min(1).max(32).default(4),
  totalTimeoutMs: z.number().int().min(500).max(120000).default(60000),
  sharePrompt: z.boolean().default(false),
});
export type RegisteredModel = z.infer<typeof registeredModelSchema>;
export type RouterModel = z.infer<typeof routerModelSchema>;
export type SelfServiceErrorCode =
  | 'self_service_unavailable'
  | 'management_audit_unavailable'
  | 'account_not_found'
  | 'account_disabled'
  | 'account_credential_missing'
  | 'account_protocol_unsupported'
  | 'account_auth_unsupported'
  | 'account_origin_unsupported'
  | 'account_cooldown'
  | 'discovery_endpoint_unavailable'
  | 'discovery_credential_unavailable'
  | 'discovery_rejected'
  | 'discovery_response_invalid';
export class SelfServiceError extends Error {
  readonly status: 400 | 404 | 409 | 429 | 503;
  readonly code: SelfServiceErrorCode;
  constructor(
    status: 400 | 404 | 409 | 429 | 503,
    code: SelfServiceErrorCode = 'self_service_unavailable',
  ) {
    super('Self-service operation unavailable');
    this.status = status;
    this.code = code;
  }
}
const rowSchema = z.record(z.string(), z.unknown());
export const selfServiceRow = (value: unknown) => rowSchema.parse(value);
const writeSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), model: registeredModelSchema }),
  z.strictObject({ action: z.literal('update'), model: registeredModelSchema }),
  z.strictObject({ action: z.literal('set-enabled'), id, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('delete'), id }),
]);
const saveSchema = z.strictObject({
  expectedGeneration: z
    .number()
    .int()
    .min(0)
    .max(Number.MAX_SAFE_INTEGER - 1),
  routers: z.array(routerModelSchema).max(128),
});
export interface SelfServiceModelPorts {
  readonly connection: MigrationConnection & MigrationTransaction;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
  readonly loadStaticRegistry?: (tx: MigrationTransaction) => Promise<unknown>;
}

/** Explicit self-service records, separate from attested owned configuration revisions. */
export function createSelfServiceModels(
  ports: Omit<SelfServiceModelPorts, 'connection'> & {
    readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  },
) {
  const { connection, now } = ports;
  const durable = createDurableAuditConnection(connection, ['self_service_management_audit']);
  async function audit(
    tx: MigrationTransaction,
    context: ProviderAccountAuditContext,
    operation: string,
    resource: string | null,
    outcome: string,
  ) {
    const result = await tx.query(
      'INSERT INTO self_service_management_audit(occurred_at_ms,request_id,actor_id,policy_versions,operation,resource_id,outcome) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING event_id',
      [
        now(),
        context.requestId,
        context.actorId,
        JSON.stringify(context.policyVersions),
        operation,
        resource,
        outcome,
      ],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
  }
  async function listModels(
    client: Pick<MigrationTransaction, 'query'> = connection,
  ): Promise<RegisteredModel[]> {
    const result = await client.query(
      'SELECT definition FROM self_service_registered_models ORDER BY model_id',
      [],
    );
    return result.rows.map((row) => registeredModelSchema.parse(selfServiceRow(row).definition));
  }
  async function listRouters(client: Pick<MigrationTransaction, 'query'> = connection) {
    const result = await client.query(
      'SELECT generation::text,routers FROM self_service_router_configuration WHERE singleton=true',
      [],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
    const row = selfServiceRow(result.rows[0]);
    return {
      generation: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).parse(row.generation),
      routers: z.array(routerModelSchema).parse(row.routers),
    };
  }
  async function lock(tx: MigrationTransaction) {
    await tx.query(
      'SELECT singleton FROM self_service_router_configuration WHERE singleton=true FOR UPDATE',
      [],
    );
  }
  async function requireAccount(
    accountId: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    const result = await client.query(
      'SELECT account_id,provider_kind,auth_mechanism,origin,enabled,credential_ref,credential_configured,cooldown_until_ms,quota_unit,quota_limit,quota_reset_policy FROM management_provider_accounts WHERE account_id=$1',
      [accountId],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(404, 'account_not_found');
    const row = selfServiceRow(result.rows[0]);
    if (row.enabled !== true) throw new SelfServiceError(400, 'account_disabled');
    if (typeof row.origin !== 'string' || !isSafePublicHttpsOrigin(row.origin))
      throw new SelfServiceError(400, 'account_origin_unsupported');
    if (typeof row.credential_ref !== 'string' || !row.credential_ref)
      throw new SelfServiceError(400, 'account_credential_missing');
    // This path speaks OpenAI-compatible JSON only, never native Anthropic/Gemini auth.
    const catalog = getProviderCatalogEntry(String(row.provider_kind));
    const hostname = new URL(row.origin).hostname.replace(/\.+$/u, '');
    if (
      row.provider_kind === 'openrouter' ||
      hostname === 'openrouter.ai' ||
      hostname.endsWith('.openrouter.ai')
    )
      throw new SelfServiceError(400, 'account_protocol_unsupported');
    if (!catalog || !['openai', 'openai_compat'].includes(catalog.protocol))
      throw new SelfServiceError(400, 'account_protocol_unsupported');
    if (
      row.credential_configured !== true &&
      (row.credential_configured !== false || !catalog.keylessAllowed)
    )
      throw new SelfServiceError(400, 'account_credential_missing');
    if (
      !['api_key', 'keyless_or_api_key'].includes(catalog.authMechanism) ||
      !['api_key', 'keyless_or_api_key'].includes(String(row.auth_mechanism))
    )
      throw new SelfServiceError(400, 'account_auth_unsupported');
    try {
      capturePublicEndpointTarget({ origin: row.origin, path: '/v1/chat/completions' });
    } catch {
      throw new SelfServiceError(400, 'account_origin_unsupported');
    }
    if (
      row.cooldown_until_ms !== null &&
      row.cooldown_until_ms !== undefined &&
      Number(row.cooldown_until_ms) > now()
    )
      throw new SelfServiceError(400, 'account_cooldown');
    return {
      id: accountId,
      origin: String(row.origin),
      credentialRef: row.credential_ref,
      keyless: row.credential_configured === false,
      quotaUnit: row.quota_unit as string | null,
      quotaLimit: row.quota_limit === null ? null : Number(row.quota_limit),
      quotaResetPolicy: row.quota_reset_policy as string | null,
    };
  }
  async function account(
    accountId: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    try {
      return await requireAccount(accountId, client);
    } catch (error) {
      if (error instanceof SelfServiceError && error.status !== 503) return undefined;
      throw error;
    }
  }
  async function listAccountEligibility() {
    const result = await connection.query(
      'SELECT account_id FROM management_provider_accounts ORDER BY account_id',
      [],
    );
    return Promise.all(
      result.rows.map(async (value) => {
        const accountId = z.string().parse(selfServiceRow(value).account_id);
        try {
          await requireAccount(accountId);
          return { accountId, eligible: true as const };
        } catch (error) {
          if (!(error instanceof SelfServiceError) || error.status === 503) throw error;
          return { accountId, eligible: false as const, reason: error.code };
        }
      }),
    );
  }
  async function collision(tx: MigrationTransaction, aliases: string[]) {
    if (!aliases.length) return;
    const result = await tx.query(
      'SELECT alias FROM catalog_models WHERE alias=ANY($1::text[]) LIMIT 1',
      [aliases],
    );
    const owned = await tx.query(
      'SELECT r.configuration FROM owned_configuration_publication p JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true',
      [],
    );
    const staticRegistry = ports.loadStaticRegistry
      ? discoverApprovedConfigurationRegistry(await ports.loadStaticRegistry(tx))
      : undefined;
    if (
      result.rows.length ||
      staticRegistry?.mappings.some((m) => aliases.includes(m.alias)) ||
      owned.rows.some((r) => {
        const config = selfServiceRow(selfServiceRow(r).configuration);
        return (
          Array.isArray(config.routes) &&
          config.routes.some((route) => aliases.includes(String(selfServiceRow(route).alias)))
        );
      })
    )
      throw new SelfServiceError(409);
  }
  async function writeModel(context: ProviderAccountAuditContext, input: unknown) {
    const parsed = writeSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    const mutation = parsed.data;
    const modelId = 'model' in mutation ? mutation.model.id : mutation.id;
    return durable.transaction(async (tx) => {
      await lock(tx);
      const revoking =
        mutation.action === 'delete' || (mutation.action === 'set-enabled' && !mutation.enabled);
      if (!revoking) await collision(tx, [modelId]);
      const routers = await listRouters(tx);
      if (!revoking && routers.routers.some((r) => r.id === modelId))
        throw new SelfServiceError(409);
      const models = await listModels(tx);
      if (mutation.action === 'create' && models.length >= 1024) throw new SelfServiceError(409);
      const existing = models.find((m) => m.id === modelId);
      if (mutation.action === 'create' && existing) throw new SelfServiceError(409);
      if (mutation.action !== 'create' && !existing) throw new SelfServiceError(404);
      if ('model' in mutation) await requireAccount(mutation.model.accountId, tx);
      if (mutation.action === 'delete') {
        await tx.query('DELETE FROM self_service_registered_models WHERE model_id=$1', [modelId]);
      } else {
        const model =
          'model' in mutation
            ? mutation.model
            : registeredModelSchema.parse({ ...existing, enabled: mutation.enabled });
        await tx.query(
          'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(model_id) DO UPDATE SET account_id=EXCLUDED.account_id,definition=EXCLUDED.definition,updated_at_ms=EXCLUDED.updated_at_ms',
          [model.id, model.accountId, JSON.stringify(model), now()],
        );
      }
      await audit(tx, context, `model:${mutation.action}`, modelId, 'allowed');
      return { id: modelId };
    });
  }
  async function saveRouters(context: ProviderAccountAuditContext, input: unknown) {
    const parsed = saveSchema.safeParse(input);
    if (!parsed.success) throw new SelfServiceError(400);
    const { routers, expectedGeneration } = parsed.data;
    return durable.transaction(async (tx) => {
      await lock(tx);
      if ((await listRouters(tx)).generation !== expectedGeneration)
        throw new SelfServiceError(409);
      const models = await listModels(tx);
      if (
        new Set(routers.map((r) => r.id)).size !== routers.length ||
        routers.some(
          (r) =>
            models.some((m) => m.id === r.id) ||
            new Set(r.candidates.map((c) => c.modelId)).size !== r.candidates.length ||
            r.candidates.some((c) => !models.some((m) => m.id === c.modelId)),
        )
      )
        throw new SelfServiceError(400);
      await collision(
        tx,
        routers.map((r) => r.id),
      );
      await tx.query(
        'UPDATE self_service_router_configuration SET generation=generation+1,routers=$1::jsonb WHERE singleton=true',
        [JSON.stringify(routers)],
      );
      await audit(tx, context, 'routers:save', null, 'allowed');
      return { generation: expectedGeneration + 1, routers };
    });
  }
  async function registry(client: Pick<MigrationTransaction, 'query'> = connection) {
    const models = await listModels(client);
    const providers = new Map<
      string,
      { id: string; kind: 'openai'; origin: string; credentialRef: string }
    >();
    const mappings = [];
    for (const model of models) {
      if (!model.enabled) continue;
      const provider = await account(model.accountId, client);
      if (!provider) continue;
      providers.set(provider.id, {
        id: provider.id,
        origin: provider.origin,
        credentialRef: provider.credentialRef,
        kind: 'openai',
      });
      mappings.push({
        alias: model.id,
        transportProviderId: provider.id,
        providerId: provider.id,
        upstreamModelId: model.upstreamModelId,
        providerSlug: null,
        verified: true as const,
      });
    }
    return discoverApprovedConfigurationRegistry({
      version: 'self-service-v1',
      providers: [...providers.values()],
      mappings,
    });
  }
  async function mergeRegistry(staticInput: unknown, tx: MigrationTransaction) {
    const approved = discoverApprovedConfigurationRegistry(staticInput);
    const registered = await registry(tx);
    if (
      approved.providers.some((a) => registered.providers.some((b) => a.id === b.id)) ||
      approved.mappings.some((a) => registered.mappings.some((b) => a.alias === b.alias))
    )
      throw new SelfServiceError(409);
    return discoverApprovedConfigurationRegistry({
      ...approved,
      providers: [...approved.providers, ...registered.providers],
      mappings: [...approved.mappings, ...registered.mappings],
    });
  }
  return {
    listModels,
    listRouters,
    writeModel,
    saveRouters,
    registry,
    mergeRegistry,
    account,
    requireAccount,
    listAccountEligibility,
    audit: (context: ProviderAccountAuditContext, operation: string, outcome: string) =>
      durable.transaction((tx) => audit(tx, context, operation, null, outcome)),
  };
}
export type SelfServiceModels = ReturnType<typeof createSelfServiceModels>;
