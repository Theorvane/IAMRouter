import { z } from 'zod';
import {
  EMBEDDING_MODEL,
  EMBEDDING_ORIGIN,
  embeddingExecutionEligibility,
} from '../providers/openai-embeddings.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import type { ProviderAccountAuditContext } from './builtin-management-provider-accounts.ts';
import { SelfServiceError, type SelfServiceModels } from './self-service-models.ts';

const accountId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u);
const modelWrite = z.strictObject({ accountId, enabled: z.boolean() });
export const EMBEDDING_BINDING_LIMIT = 128;
export const embeddingRoutingSchema = z.strictObject({
  candidates: z
    .array(accountId)
    .max(3)
    .refine((ids) => new Set(ids).size === ids.length),
  maxAttempts: z.number().int().min(1).max(3),
  totalTimeoutMs: z.number().int().min(500).max(30000),
  liabilityCeilingUsd: z
    .string()
    .regex(/^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/u)
    .refine((value) => /[1-9]/u.test(value)),
});
const save = embeddingRoutingSchema.extend({
  expectedGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const rowSchema = z.object({ account_id: accountId, enabled: z.boolean() });
const routingRow = z.object({
  generation: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  definition: embeddingRoutingSchema,
});
export interface EmbeddingConfigurationPorts {
  readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  readonly models: SelfServiceModels;
  readonly now: () => number;
  readonly enabled?: boolean;
}
export function createEmbeddingConfiguration(ports: EmbeddingConfigurationPorts) {
  const { connection, models } = ports;
  const enabled = ports.enabled === true;
  const durable = createDurableAuditConnection(connection, ['self_service_management_audit']);
  const requireEnabled = () => {
    if (!enabled) throw new SelfServiceError(404);
  };
  async function requireAccount(
    id: string,
    client: Pick<MigrationTransaction, 'query'> = connection,
  ) {
    const account = await models.account(id, client);
    if (
      !account ||
      account.providerKind !== 'openai' ||
      account.origin !== EMBEDDING_ORIGIN ||
      account.dialect !== 'openai' ||
      account.keyless
    )
      throw new SelfServiceError(400);
    return account;
  }
  async function audit(
    tx: MigrationTransaction,
    context: ProviderAccountAuditContext,
    operation: string,
    resource = 'embedding/default',
  ) {
    const result = await tx.query(
      'INSERT INTO self_service_management_audit(occurred_at_ms,request_id,actor_id,policy_versions,operation,resource_id,outcome) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7) RETURNING event_id',
      [
        ports.now(),
        context.requestId,
        context.actorId,
        JSON.stringify(context.policyVersions),
        operation,
        resource,
        'allowed',
      ],
    );
    if (result.rows.length !== 1) throw new SelfServiceError(503);
  }
  async function read(client: Pick<MigrationTransaction, 'query'> = connection) {
    if (!enabled) return { available: false as const, models: [], routing: null };
    const bindings = await client.query(
      'SELECT account_id,enabled FROM self_service_embedding_models ORDER BY account_id',
      [],
    );
    const config = await client.query(
      'SELECT generation::text,definition FROM self_service_embedding_routing WHERE singleton=true',
      [],
    );
    if (config.rows.length !== 1) throw new SelfServiceError(503);
    const routing = routingRow.parse(config.rows[0]);
    return {
      available: true as const,
      bindingLimit: EMBEDDING_BINDING_LIMIT,
      models: bindings.rows.map((raw) => {
        const row = rowSchema.parse(raw);
        return {
          accountId: row.account_id,
          enabled: row.enabled,
          upstreamModelId: EMBEDDING_MODEL,
          family: EMBEDDING_MODEL,
          dimensions: 1536,
          execution: embeddingExecutionEligibility(true, row.enabled),
        };
      }),
      routing: { generation: routing.generation, ...routing.definition },
    };
  }
  async function writeModel(context: ProviderAccountAuditContext, raw: unknown) {
    requireEnabled();
    const body = modelWrite.safeParse(raw);
    if (!body.success) throw new SelfServiceError(400);
    await durable.transaction(async (tx) => {
      // Serialize new-binding admission with every other activation and routing save.
      const locked = await tx.query(
        'SELECT singleton FROM self_service_embedding_routing WHERE singleton=true FOR UPDATE',
        [],
      );
      if (locked.rows.length !== 1) throw new SelfServiceError(503);
      const inventory = await tx.query(
        'SELECT count(*)::text AS count, bool_or(account_id=$1) AS present FROM self_service_embedding_models',
        [body.data.accountId],
      );
      const row = z
        .object({ count: z.coerce.number().int().nonnegative(), present: z.boolean().nullable() })
        .parse(inventory.rows[0]);
      if (row.present !== true && row.count >= EMBEDDING_BINDING_LIMIT)
        throw new SelfServiceError(409, 'embedding_binding_limit');
      if (body.data.enabled) await requireAccount(body.data.accountId, tx);
      await tx.query(
        'INSERT INTO self_service_embedding_models(account_id,enabled) VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET enabled=EXCLUDED.enabled',
        [body.data.accountId, body.data.enabled],
      );
      await audit(
        tx,
        context,
        body.data.enabled ? 'embeddings:model:activate' : 'embeddings:model:deactivate',
        `embedding/${body.data.accountId}`,
      );
    });
    return read();
  }
  async function saveRouting(context: ProviderAccountAuditContext, raw: unknown) {
    requireEnabled();
    const body = save.safeParse(raw);
    if (!body.success) throw new SelfServiceError(400);
    const { expectedGeneration, ...definition } = body.data;
    await durable.transaction(async (tx) => {
      // Membership is separate from activation; disabled saved bindings can remain in a route.
      for (const id of definition.candidates) {
        const found = await tx.query(
          'SELECT account_id FROM self_service_embedding_models WHERE account_id=$1',
          [id],
        );
        if (found.rows.length !== 1) throw new SelfServiceError(400);
      }
      const written = await tx.query(
        'UPDATE self_service_embedding_routing SET generation=generation+1,definition=$1::jsonb WHERE singleton=true AND generation=$2 RETURNING generation',
        [JSON.stringify(definition), expectedGeneration],
      );
      if (written.rows.length !== 1) throw new SelfServiceError(409);
      await audit(tx, context, 'embeddings:routing:save');
    });
    return read();
  }
  return { enabled, read, writeModel, saveRouting, requireAccount };
}
export type EmbeddingConfiguration = ReturnType<typeof createEmbeddingConfiguration>;
