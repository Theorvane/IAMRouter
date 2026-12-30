import { z } from 'zod';
import { discoverApprovedConfigurationRegistry } from '../configuration/owned-configuration.ts';
import { captureHealthPolicy, type HealthDestination } from '../routing/automatic-health.ts';
import { validAuditPrincipalReference } from '../shared/audit/event-projection.ts';
import type { PostgresConnection } from '../storage/postgres-connection.ts';
import {
  type BuiltinManagementBootstrapPorts,
  startBuiltinManagementRuntime,
} from './builtin-management-runtime.ts';
import { readEnvAlias } from './env-alias.ts';
import {
  type DatabaseOwnedGatewayBootstrapPorts,
  isDatabaseOwnedBootstrapPorts,
  type OwnedGatewayProcessOptions,
  parseGatewayServiceConfig,
  runOwnedGatewayProcess,
} from './gateway-service.ts';
import {
  createPostgresLiveHealth,
  createPostgresRuntimeApprovalLoader,
  createPostgresSettlementResolver,
} from './live-gateway-authorities.ts';
import { parseLiveGatewayDatabaseConfig } from './live-gateway-database-bindings.ts';
import {
  canonical,
  ownedHealthDestination,
  parseRuntimeApproval,
} from './owned-runtime-approval.ts';
import { startPostgresDatabaseOwnedRoutingGateway } from './postgres-gateway-runtime.ts';
import { createPostgresOwnedModelCatalog } from './postgres-owned-model-catalog.ts';

const unavailable = () => new Error('LXC 125 gateway unavailable');

async function validateInferenceRole(connection: PostgresConnection, selfServiceModels = false) {
  const { rows } = await connection.query(
    `SELECT
    current_user = 'iamrouter_lxc125_inference'
    AND current_setting('search_path') = 'public' AND current_schema() = 'public'
    AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR r.rolinherit)
    AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
    AND NOT has_database_privilege(current_user, current_database(), 'CREATE,TEMP')
    AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relowner=r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND (has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
        OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid
          AND a.attnum > 0 AND NOT a.attisdropped
          AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')
          AND NOT ((c.relname='reservation_principals' AND a.attname='blocked')
            OR (c.relname='routing_reservations' AND a.attname='owner_token')
            OR (c.relname='routing_reservation_attempts' AND a.attname IN
              ('attempt_id','started_at_ms','handed_off','allow_fallback','debit','evidence'))
            OR ($1::boolean AND c.relname='self_service_jev_quota' AND a.attname IN
              ('remaining','limit_units','reset_at_ms','observed_at_ms','expires_at_ms'))))
        OR (c.relname NOT IN ('usage_records','routing_reservations','routing_reservation_attempts',
          'live_gateway_settlement_resolutions','gateway_audit_events','live_gateway_authority_audit')
          AND NOT ($1::boolean AND c.relname IN
            ('self_service_attempt_liabilities','self_service_jev_quota'))
          AND has_any_column_privilege(current_user,c.oid,'INSERT'))))
    AS permitted FROM pg_roles r WHERE r.rolname=current_user`,
    [selfServiceModels],
  );
  if (rows.length !== 1 || !z.object({ permitted: z.literal(true) }).safeParse(rows[0]).success)
    throw unavailable();
}
const port = z.number().int().min(1).max(65535);
const listenerSchema = z
  .strictObject({
    host: z.literal('127.0.0.1'),
    port,
    freeLlmApiPort: port,
    managementPort: port,
  })
  .refine((v) => new Set([v.port, v.freeLlmApiPort, v.managementPort]).size === 3);

export function parseLxc125Listener(value: unknown) {
  try {
    return listenerSchema.parse(structuredClone(value));
  } catch {
    throw unavailable();
  }
}

const installedMigrationDigestPattern = /^[a-f0-9]{64}$/u;
const isInstalledMigrationDigest = (value: unknown): value is string =>
  typeof value === 'string' && installedMigrationDigestPattern.test(value);

const ttl = z.number().int().min(1).max(2147483647);
const configSchema = z
  .strictObject({
    listener: listenerSchema,
    databaseBindings: z.unknown().transform(parseLiveGatewayDatabaseConfig),
    installedMigrationDigest: z.string().regex(installedMigrationDigestPattern),
    principalIds: z.array(z.string().refine(validAuditPrincipalReference)).min(1).max(16384),
    approvalTtlMs: ttl,
    settlementTtlMs: ttl,
    settlementAuthorities: z.array(z.string().min(1).max(256)).min(1).max(1024),
    healthPolicy: z.unknown().transform(captureHealthPolicy),
    destinations: z
      .array(z.custom<HealthDestination>((v) => typeof v === 'object' && v !== null))
      .max(16384),
  })
  .refine((v) => new Set(v.principalIds).size === v.principalIds.length);

/** Trusted deployment code only. No environment, source writes, migrations or alternate secrets. */
export function createDatabaseOwnedGatewayPorts(options: {
  readonly config: unknown;
  readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
  readonly now?: () => number;
  readonly fetcher?: typeof fetch;
}): Omit<DatabaseOwnedGatewayBootstrapPorts, 'openConnection'> & {
  readonly openConnection: () => Promise<PostgresConnection>;
  readonly deploymentListener: z.infer<typeof listenerSchema>;
  readonly runtimeModelCatalog: ReturnType<typeof createPostgresOwnedModelCatalog>;
} {
  try {
    const config = configSchema.parse(structuredClone(options.config));
    const now = options.now ?? Date.now;
    const open = options.openConnection;
    let connection: PostgresConnection | undefined;
    let opened = false;
    // Narrow delegating connection closes immediately when the owned lifecycle ends.
    const deferred: PostgresConnection = {
      query: (sql, params) => {
        if (!connection) throw unavailable();
        return connection.query(sql, params);
      },
      transaction: (callback) => {
        if (!connection) throw unavailable();
        return connection.transaction(callback);
      },
      close: async () => {
        throw unavailable();
      },
    };
    const health = createPostgresLiveHealth({
      connection: deferred,
      now,
      policy: config.healthPolicy,
      destinations: config.destinations,
    });
    const loadApproved = createPostgresRuntimeApprovalLoader({
      connection: deferred,
      now,
      ttlMs: config.approvalTtlMs,
    });
    const resolveEvidence = createPostgresSettlementResolver({
      connection: deferred,
      now,
      ttlMs: config.settlementTtlMs,
      authorities: config.settlementAuthorities,
    });
    const loadRuntimeApproval = async (principalId: string) => {
      if (!config.principalIds.includes(principalId)) throw unavailable();
      const approval = parseRuntimeApproval(await loadApproved(principalId), now());
      if (
        canonical(approval.healthPolicy) !== canonical(config.healthPolicy) ||
        discoverApprovedConfigurationRegistry(approval.registry).providers.some(
          (p) => !config.databaseBindings.providerCredentialRefs.includes(p.credentialRef),
        ) ||
        approval.entries.some(
          (entry) =>
            !config.destinations.some(
              (destination) =>
                canonical(destination) ===
                canonical(
                  ownedHealthDestination(
                    entry.alias,
                    {
                      id: entry.candidateId,
                      providerId: entry.providerId,
                      transportProviderId: entry.transportProviderId,
                      upstreamModelId: entry.upstreamModelId,
                      providerSlug: entry.providerSlug,
                      priority: 0,
                    },
                    entry.origin,
                  ),
                ),
            ),
        )
      )
        throw unavailable();
      return approval;
    };
    const runtimeModelCatalog = createPostgresOwnedModelCatalog({
      connection: deferred,
      now,
      loadRuntimeApproval,
      readHealth: health.readHealth,
    });
    return Object.freeze({
      databaseBindings: config.databaseBindings,
      installedMigrationDigest: config.installedMigrationDigest,
      deploymentListener: Object.freeze(config.listener),
      loadRuntimeApproval,
      readHealth: health.readHealth,
      resolveEvidence,
      runtimeModelCatalog,
      ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
      async openConnection() {
        if (opened) throw unavailable();
        opened = true;
        const abort = new AbortController();
        let running: Promise<void> | undefined;
        let closing: Promise<void> | undefined;
        let owned: PostgresConnection | undefined;
        const close = () => {
          closing ??= (async () => {
            abort.abort();
            health.close();
            connection = undefined;
            await running;
            await owned?.close();
          })();
          return closing;
        };
        try {
          owned = await open();
          await validateInferenceRole(owned, config.databaseBindings.selfServiceModels === true);
          connection = owned;
          await health.collect(abort.signal);
          running = health.run(abort.signal).catch(() => {
            health.close();
          });
          return { query: deferred.query, transaction: deferred.transaction, close };
        } catch {
          await close().catch(() => {});
          throw unavailable();
        }
      },
    });
  } catch {
    throw unavailable();
  }
}

export interface Lxc125DeploymentBootstrapPorts {
  readonly gateway: ReturnType<typeof createDatabaseOwnedGatewayPorts>;
  readonly management: BuiltinManagementBootstrapPorts;
}

type Lxc125ServiceOptions = Omit<
  OwnedGatewayProcessOptions<Lxc125DeploymentBootstrapPorts>,
  'factoryName' | 'validatePorts' | 'start'
> & {
  readonly start?: OwnedGatewayProcessOptions<Lxc125DeploymentBootstrapPorts>['start'];
};

function isDeployment(value: unknown): value is Lxc125DeploymentBootstrapPorts {
  if (!value || typeof value !== 'object' || !('gateway' in value) || !('management' in value))
    return false;
  const gateway = value.gateway,
    management = value.management;
  return Boolean(
    gateway &&
      typeof gateway === 'object' &&
      'runtimeModelCatalog' in gateway &&
      'installedMigrationDigest' in gateway &&
      isInstalledMigrationDigest(gateway.installedMigrationDigest) &&
      isDatabaseOwnedBootstrapPorts(gateway) &&
      management &&
      typeof management === 'object' &&
      'openConnection' in management &&
      typeof management.openConnection === 'function',
  );
}

/** Dedicated executable; other gateway and management executables retain their contracts. */
export async function runLxc125GatewayService(options: Lxc125ServiceOptions) {
  try {
    if (
      readEnvAlias(options.env, 'ROUTING_MODE') !== 'owned-database' ||
      readEnvAlias(options.env, 'HOST') !== '127.0.0.1' ||
      readEnvAlias(options.env, 'PORT') === undefined ||
      readEnvAlias(options.env, 'ENCRYPTED_PROVIDER_STORAGE') !== undefined ||
      readEnvAlias(options.env, 'WRAPPING_KEY_FILE') !== undefined
    )
      throw unavailable();
    parseGatewayServiceConfig(options.env);
  } catch {
    options.report('Gateway configuration invalid');
    options.exit(1);
    return;
  }
  return runOwnedGatewayProcess({
    ...options,
    factoryName: 'createLxc125DeploymentPorts',
    validatePorts: isDeployment,
    start: options.start ?? startLxc125GatewayDeployment,
  });
}

/** Inject after inference startup, before management startup. Never accept a competing catalog. */
export function injectDatabaseOwnedManagementCatalog<T extends object>(
  management: T,
  gateway: {
    readonly runtimeModelCatalog?: ReturnType<typeof createPostgresOwnedModelCatalog>;
  },
): T & { readonly runtimeModelCatalog: ReturnType<typeof createPostgresOwnedModelCatalog> } {
  if (!gateway.runtimeModelCatalog || 'runtimeModelCatalog' in management) throw unavailable();
  return { ...management, runtimeModelCatalog: gateway.runtimeModelCatalog };
}

/** One process owns both new listeners; FreeLLMAPI is never started, stopped or reconfigured. */
export async function startLxc125GatewayDeployment(ports: {
  readonly gateway: ReturnType<typeof createDatabaseOwnedGatewayPorts>;
  readonly management: BuiltinManagementBootstrapPorts;
  readonly host: string;
  readonly port: number;
  readonly now: () => number;
  readonly newRequestId: () => string;
}) {
  const listener = parseLxc125Listener(ports.gateway.deploymentListener);
  const { installedMigrationDigest, ...gatewayPorts } = ports.gateway;
  if (
    !isInstalledMigrationDigest(installedMigrationDigest) ||
    ports.host !== listener.host ||
    ports.port !== listener.port ||
    ports.management.origin !== 'https://llm.sanhouse.kr'
  )
    throw unavailable();
  const managementPorts = injectDatabaseOwnedManagementCatalog(ports.management, ports.gateway);
  const gateway = await startPostgresDatabaseOwnedRoutingGateway({
    ...gatewayPorts,
    installedMigrationDigest,
    host: ports.host,
    port: ports.port,
    now: ports.now,
    newRequestId: ports.newRequestId,
  });
  try {
    const management = await startBuiltinManagementRuntime({
      ...managementPorts,
      host: listener.host,
      port: listener.managementPort,
      now: ports.now,
    });
    let closing: Promise<void> | undefined;
    return {
      close() {
        closing ??= (async () => {
          const results = await Promise.allSettled([management.close(), gateway.close()]);
          if (results.some((r) => r.status === 'rejected')) throw unavailable();
        })();
        return closing;
      },
    };
  } catch {
    await gateway.close();
    throw unavailable();
  }
}
