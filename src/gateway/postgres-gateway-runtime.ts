import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createManagementBrowserHandler } from '../management/browser-http.ts';
import type { PostgresConnection } from '../storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  validatePostgresMigrationHistory,
} from '../storage/postgres-migrations.ts';
import type { BundledPostgresServerPorts } from './bundled-postgres-server.ts';
import { createClientErrorResponse } from './client-errors.ts';
import { validateEncryptedProviderCustodyStartup } from './encrypted-provider-secret-resolver.ts';
import {
  createPostgresLiveGatewayBindings,
  type LiveGatewayDatabaseConfig,
  parseLiveGatewayDatabaseConfig,
} from './live-gateway-database-bindings.ts';
import { createNodePostgresDirectChatServer } from './node-postgres-chat-server.ts';
import { createNodePostgresDualRouteChatServer } from './node-postgres-dual-chat-server.ts';
import { createNodeRequestServer } from './node-request-server.ts';
import { migrationBundleDigest } from './offline-private-launch.ts';
import type { PostgresDualRouteChatHandlerPorts } from './postgres-dual-chat-handler.ts';
import {
  createPostgresOwnedChatHandler,
  type PostgresOwnedChatHandlerPorts,
} from './postgres-owned-chat-handler.ts';
import type { RuntimeModelCatalog } from './postgres-owned-model-catalog.ts';
import {
  createPostgresSsoCanonicalReviewServer,
  type PostgresSsoCanonicalReviewPorts,
} from './postgres-sso-canonical-review-http.ts';
import { createPostgresRfc9068SsoCurrentPrincipalHandler } from './postgres-sso-current-principal-http.ts';
import {
  createPostgresRfc9068SsoManagementHandler,
  type createPostgresRfc9068SsoManagementServer,
} from './postgres-sso-management-http.ts';
import { createPostgresSsoModelCatalogHandler } from './postgres-sso-model-catalog-http.ts';

interface GatewayRuntimeInfrastructure {
  readonly host: string;
  readonly port: number;
  readonly now: () => number;
  readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
  readonly migrationDirectory?: URL;
}

export interface PostgresGatewayRuntimePorts
  extends Omit<BundledPostgresServerPorts, 'client'>,
    GatewayRuntimeInfrastructure {}

export interface PostgresDualRouteGatewayRuntimePorts
  extends Omit<PostgresDualRouteChatHandlerPorts, 'client'>,
    GatewayRuntimeInfrastructure {}

export interface PostgresOwnedRoutingGatewayRuntimePorts
  extends Omit<PostgresOwnedChatHandlerPorts, 'connection'>,
    GatewayRuntimeInfrastructure {}

export interface PostgresDatabaseOwnedRoutingGatewayRuntimePorts
  extends Omit<
    PostgresOwnedRoutingGatewayRuntimePorts,
    | 'bindingKey'
    | 'resolveSecret'
    | 'encryptedProviderStorage'
    | 'loadJevChoice'
    | 'legacy'
    | 'jevFetcher'
  > {
  readonly databaseBindings: LiveGatewayDatabaseConfig;
  /** Explicit installed-only startup; validate history without DDL. */
  readonly installedMigrationDigest?: string;
  readonly deploymentListener?: { readonly host: string; readonly port: number };
}

/** Explicit DB-only owned listener. Required authority sources are still supplied by trusted code. */
export async function startPostgresDatabaseOwnedRoutingGateway(
  ports: PostgresDatabaseOwnedRoutingGatewayRuntimePorts,
) {
  if (!validGatewayRuntimeInput(ports)) throw new InvalidGatewayRuntimeInput();
  let databaseBindings: LiveGatewayDatabaseConfig;
  try {
    databaseBindings = parseLiveGatewayDatabaseConfig(ports.databaseBindings);
    if (
      ports.deploymentListener &&
      (ports.host !== ports.deploymentListener.host || ports.port !== ports.deploymentListener.port)
    )
      throw new GatewayStartupUnavailable();
    if (
      ports.installedMigrationDigest !== undefined &&
      !/^[a-f0-9]{64}$/u.test(ports.installedMigrationDigest)
    )
      throw new GatewayStartupUnavailable();
  } catch {
    throw new GatewayStartupUnavailable();
  }
  return startOwnedPostgresGateway(
    ports,
    async (connection) => {
      const bindings = await createPostgresLiveGatewayBindings({
        connection,
        config: databaseBindings,
        now: ports.now,
        loadRuntimeApproval: ports.loadRuntimeApproval,
        readHealth: ports.readHealth,
        ...(ports.runtimeModelCatalog === undefined
          ? {}
          : { runtimeModelCatalog: ports.runtimeModelCatalog }),
      });
      try {
        return await buildOwnedRoutingServer(
          {
            host: ports.host,
            port: ports.port,
            now: ports.now,
            newRequestId: ports.newRequestId,
            loadRuntimeApproval: ports.loadRuntimeApproval,
            readHealth: ports.readHealth,
            resolveEvidence: ports.resolveEvidence,
            bindingKey: bindings.bindingKey,
            resolveSecret: bindings.resolveSecret,
            loadJevChoice: bindings.loadJevChoice,
            runtimeModelCatalog: ports.runtimeModelCatalog ?? bindings.runtimeModelCatalog,
            ...(bindings.selfServiceRuntime
              ? { selfServiceRuntime: bindings.selfServiceRuntime }
              : {}),
            ...(ports.fetcher === undefined ? {} : { fetcher: ports.fetcher }),
            ...(ports.jevEnvironment === undefined ? {} : { jevEnvironment: ports.jevEnvironment }),
            ...(ports.jevTimeoutMs === undefined ? {} : { jevTimeoutMs: ports.jevTimeoutMs }),
            ...(ports.targetStateStore === undefined
              ? {}
              : { targetStateStore: ports.targetStateStore }),
            ...(ports.traceStore === undefined ? {} : { traceStore: ports.traceStore }),
          },
          connection,
        );
      } finally {
        // The handler captured its own process-lifetime copy; discard bootstrap bytes.
        bindings.bindingKey.key.fill(0);
      }
    },
    ports.installedMigrationDigest === undefined
      ? undefined
      : async () => {
          const sources = await loadPostgresMigrationSources(ports.migrationDirectory);
          if (migrationBundleDigest(sources) !== ports.installedMigrationDigest)
            throw new GatewayStartupUnavailable();
          const connection = await ports.openConnection();
          try {
            await validatePostgresMigrationHistory(connection, sources);
            return connection;
          } catch {
            await connection.close();
            throw new GatewayStartupUnavailable();
          }
        },
  );
}

/** Explicit owned routing; never inferred from publication or bootstrap contents. */
export async function startPostgresOwnedRoutingGateway(
  ports: PostgresOwnedRoutingGatewayRuntimePorts,
) {
  return startOwnedPostgresGateway(ports, (connection) =>
    buildOwnedRoutingServer(ports, connection),
  );
}

async function buildOwnedRoutingServer(
  ports: Omit<PostgresOwnedRoutingGatewayRuntimePorts, 'openConnection' | 'migrationDirectory'>,
  connection: PostgresConnection,
) {
  await validateEncryptedProviderCustodyStartup(connection, ports.encryptedProviderStorage);
  return createNodeRequestServer(
    createPostgresOwnedChatHandler({
      connection,
      now: ports.now,
      newRequestId: ports.newRequestId,
      loadRuntimeApproval: ports.loadRuntimeApproval,
      readHealth: ports.readHealth,
      ...(ports.runtimeModelCatalog === undefined
        ? {}
        : { runtimeModelCatalog: ports.runtimeModelCatalog }),
      bindingKey: ports.bindingKey,
      resolveSecret: ports.resolveSecret,
      resolveEvidence: ports.resolveEvidence,
      ...(ports.selfServiceRuntime ? { selfServiceRuntime: ports.selfServiceRuntime } : {}),
      ...(ports.encryptedProviderStorage === undefined
        ? {}
        : { encryptedProviderStorage: ports.encryptedProviderStorage }),
      ...(ports.fetcher === undefined ? {} : { fetcher: ports.fetcher }),
      ...(ports.jevEnvironment === undefined ? {} : { jevEnvironment: ports.jevEnvironment }),
      ...(ports.jevFetcher === undefined ? {} : { jevFetcher: ports.jevFetcher }),
      ...(ports.jevTimeoutMs === undefined ? {} : { jevTimeoutMs: ports.jevTimeoutMs }),
      ...(ports.targetStateStore === undefined ? {} : { targetStateStore: ports.targetStateStore }),
      ...(ports.traceStore === undefined ? {} : { traceStore: ports.traceStore }),
      ...(ports.legacy === undefined ? {} : { legacy: ports.legacy }),
      ...(ports.loadJevChoice === undefined ? {} : { loadJevChoice: ports.loadJevChoice }),
    }),
  );
}

/** Opaque capability: only this module can bind it to a validated connection. */
export interface ValidatedOwnedGatewayConnection {
  readonly close: () => Promise<void>;
}

const validatedConnections = new WeakMap<ValidatedOwnedGatewayConnection, PostgresConnection>();

/** Own one restricted connection; never apply migrations or open an alternate connection. */
export async function prepareValidatedOwnedGatewayConnection(options: {
  readonly expectedBundleDigest: string;
  readonly target: { readonly systemIdentifier: string; readonly databaseOid: number };
  readonly migrationDirectory?: URL;
  readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
}): Promise<ValidatedOwnedGatewayConnection> {
  let connection: PostgresConnection | undefined;
  try {
    // Capture trusted pins before awaiting any caller-provided I/O.
    const { expectedBundleDigest, migrationDirectory, openConnection } = options;
    const { systemIdentifier, databaseOid } = options.target;
    if (
      !/^[a-f0-9]{64}$/u.test(expectedBundleDigest) ||
      !/^[0-9]+$/u.test(systemIdentifier) ||
      !Number.isSafeInteger(databaseOid) ||
      databaseOid <= 0
    )
      throw new GatewayStartupUnavailable();
    const sources = await loadPostgresMigrationSources(migrationDirectory);
    if (migrationBundleDigest(sources) !== expectedBundleDigest)
      throw new GatewayStartupUnavailable();
    connection = await openConnection();
    await connection.transaction(async (tx) => {
      await tx.exec('SET TRANSACTION READ ONLY');
      const result = await tx.query(
        'SELECT system_identifier::text AS system, (SELECT oid::int FROM pg_database WHERE datname = current_database()) AS oid FROM pg_control_system()',
        [],
      );
      const row = result.rows[0];
      if (
        result.rows.length !== 1 ||
        typeof row !== 'object' ||
        row === null ||
        !('system' in row) ||
        row.system !== systemIdentifier ||
        !('oid' in row) ||
        row.oid !== databaseOid
      )
        throw new GatewayStartupUnavailable();
      await validatePostgresMigrationHistory({ transaction: (callback) => callback(tx) }, sources);
    });
    const owned = connection;
    let closing: Promise<void> | undefined;
    const prepared = Object.freeze({
      close() {
        if (validatedConnections.delete(prepared)) closing = closeResources(undefined, owned);
        return closing ?? Promise.resolve();
      },
    });
    validatedConnections.set(prepared, owned);
    return prepared;
  } catch {
    if (connection) {
      try {
        await connection.close();
      } catch {
        /* Sanitized startup failure below. */
      }
    }
    throw new GatewayStartupUnavailable();
  }
}

/** Consume the exact prevalidated connection once; installed startup remains migrated. */
export async function startValidatedPostgresOwnedRoutingGateway(
  ports: Omit<PostgresOwnedRoutingGatewayRuntimePorts, 'openConnection' | 'migrationDirectory'> & {
    readonly prepared: ValidatedOwnedGatewayConnection;
  },
) {
  let connection: PostgresConnection | undefined;
  let snapshot: Omit<
    PostgresOwnedRoutingGatewayRuntimePorts,
    'openConnection' | 'migrationDirectory'
  >;
  try {
    const prepared = ports.prepared;
    connection = validatedConnections.get(prepared);
    if (!connection) throw new GatewayStartupUnavailable();
    validatedConnections.delete(prepared);
    // Consume before any other caller code runs. Never read the capability again,
    // or retain accessor-bearing ports across the ownership transfer.
    const {
      host,
      port,
      now,
      newRequestId,
      loadRuntimeApproval,
      readHealth,
      bindingKey,
      resolveSecret,
      encryptedProviderStorage,
      resolveEvidence,
      fetcher,
      jevEnvironment,
      jevFetcher,
      jevTimeoutMs,
      legacy,
      loadJevChoice,
      targetStateStore,
      traceStore,
      selfServiceRuntime,
    } = ports;
    snapshot = {
      host,
      port,
      now,
      newRequestId,
      loadRuntimeApproval,
      readHealth,
      bindingKey,
      resolveSecret,
      resolveEvidence,
      ...(encryptedProviderStorage === undefined ? {} : { encryptedProviderStorage }),
      ...(fetcher === undefined ? {} : { fetcher }),
      ...(jevEnvironment === undefined ? {} : { jevEnvironment }),
      ...(jevFetcher === undefined ? {} : { jevFetcher }),
      ...(jevTimeoutMs === undefined ? {} : { jevTimeoutMs }),
      ...(legacy === undefined ? {} : { legacy }),
      ...(loadJevChoice === undefined ? {} : { loadJevChoice }),
      ...(targetStateStore === undefined ? {} : { targetStateStore }),
      ...(traceStore === undefined ? {} : { traceStore }),
      ...(selfServiceRuntime === undefined ? {} : { selfServiceRuntime }),
    };
  } catch {
    if (connection) {
      try {
        await closeResources(undefined, connection);
      } catch {
        /* Sanitized startup failure below. */
      }
    }
    throw new GatewayStartupUnavailable();
  }
  const owned = connection;
  return startOwnedPostgresGateway(
    { ...snapshot, openConnection: () => owned },
    (client) => buildOwnedRoutingServer(snapshot, client),
    async () => owned,
  );
}

export interface PostgresSsoManagementRuntimePorts
  extends Omit<Parameters<typeof createPostgresRfc9068SsoManagementServer>[0], 'client'>,
    GatewayRuntimeInfrastructure {
  readonly runtimeModelCatalog?: RuntimeModelCatalog;
  /** Explicit trusted PUBLIC bundle; absent means no browser routes. Never a session grant. */
  readonly browserJavascript?: string;
}

export class InvalidGatewayRuntimeInput extends Error {
  constructor() {
    super('Invalid gateway runtime input');
    this.name = 'InvalidGatewayRuntimeInput';
  }
}

export class GatewayStartupUnavailable extends Error {
  constructor() {
    super('Gateway startup unavailable');
    this.name = 'GatewayStartupUnavailable';
  }
}

export class GatewayShutdownUnavailable extends Error {
  constructor() {
    super('Gateway shutdown unavailable');
    this.name = 'GatewayShutdownUnavailable';
  }
}

async function closeResources(server: Server | undefined, connection: PostgresConnection) {
  let failed = false;
  try {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  } catch {
    failed = true;
  }
  try {
    await connection.close();
  } catch {
    failed = true;
  }
  if (failed) throw new GatewayShutdownUnavailable();
}

function validGatewayRuntimeInput(ports: Pick<GatewayRuntimeInfrastructure, 'host' | 'port'>) {
  return (
    typeof ports.host === 'string' &&
    ports.host.length > 0 &&
    ports.host.length <= 253 &&
    !/\s|\0/u.test(ports.host) &&
    Number.isInteger(ports.port) &&
    ports.port >= 0 &&
    ports.port <= 65535
  );
}

/** Shared private ownership boundary; public wrappers choose the trusted server composition. */
async function startOwnedPostgresGateway(
  ports: GatewayRuntimeInfrastructure,
  buildServer: (client: PostgresConnection) => Promise<Server>,
  prevalidated?: () => Promise<PostgresConnection>,
): Promise<{
  readonly address: Readonly<AddressInfo>;
  readonly close: () => Promise<void>;
}> {
  if (!validGatewayRuntimeInput(ports)) {
    if (prevalidated) {
      try {
        await (await prevalidated()).close();
      } catch {
        /* Sanitized input failure. */
      }
    }
    throw new InvalidGatewayRuntimeInput();
  }
  let connection: PostgresConnection | undefined;
  let server: Server | undefined;
  try {
    const { openConnection, host, port, migrationDirectory } = ports;
    if (prevalidated) {
      connection = await prevalidated();
    } else {
      const migrations = await loadPostgresMigrationSources(migrationDirectory);
      connection = await openConnection();
      await applyPostgresMigrations(connection, migrations, ports.now);
    }
    server = await buildServer(connection);
    const listeningServer = server;
    await new Promise<void>((resolve, reject) => {
      const onError = () => {
        listeningServer.removeListener('listening', onListening);
        reject(new GatewayStartupUnavailable());
      };
      const onListening = () => {
        listeningServer.removeListener('error', onError);
        resolve();
      };
      listeningServer.once('error', onError);
      listeningServer.once('listening', onListening);
      listeningServer.listen(port, host);
    });
    const address = server.address();
    if (address === null || typeof address === 'string') throw new GatewayStartupUnavailable();
    const ownedConnection = connection;
    let closing: Promise<void> | undefined;
    return {
      address: { ...address },
      close() {
        closing ??= closeResources(listeningServer, ownedConnection);
        return closing;
      },
    };
  } catch {
    if (connection !== undefined) {
      try {
        await closeResources(server, connection);
      } catch {
        /* Cleanup attempted; expose no infrastructure detail. */
      }
    }
    throw new GatewayStartupUnavailable();
  }
}

/** Own a migrated direct gateway with optional custom delegated ports. */
export async function startPostgresGateway(ports: PostgresGatewayRuntimePorts) {
  const {
    openConnection: _open,
    host: _host,
    port: _port,
    migrationDirectory: _directory,
    ...gatewayPorts
  } = ports;
  return startOwnedPostgresGateway(ports, (client) =>
    createNodePostgresDirectChatServer({ ...gatewayPorts, client }),
  );
}

/** Own a migrated gateway with persisted direct and OpenRouter adapters. */
export async function startPostgresDualRouteGateway(ports: PostgresDualRouteGatewayRuntimePorts) {
  const {
    openConnection: _open,
    host: _host,
    port: _port,
    migrationDirectory: _directory,
    ...gatewayPorts
  } = ports;
  return startOwnedPostgresGateway(ports, (client) =>
    createNodePostgresDualRouteChatServer({ ...gatewayPorts, client }),
  );
}

/** Explicitly own a migrated, separate SSO proxy-token management listener. */
export async function startPostgresSsoManagementGateway(ports: PostgresSsoManagementRuntimePorts) {
  const { browserJavascript } = ports;
  if (
    browserJavascript !== undefined &&
    (typeof browserJavascript !== 'string' || browserJavascript.length === 0)
  ) {
    throw new InvalidGatewayRuntimeInput();
  }
  const {
    openConnection: _open,
    host: _host,
    port: _port,
    migrationDirectory: _directory,
    browserJavascript: _browser,
    ...managementPorts
  } = ports;
  return startOwnedPostgresGateway(ports, async (client) => {
    const tokens = createPostgresRfc9068SsoManagementHandler({ ...managementPorts, client });
    const catalog = createPostgresSsoModelCatalogHandler({ ...managementPorts, client });
    const { now, issuer, audience, jwks, newRequestId } = managementPorts;
    const principalPorts = { client, now, issuer, audience, jwks, newRequestId };
    const principal = createPostgresRfc9068SsoCurrentPrincipalHandler(principalPorts);
    const application = (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === '/management/v1/me' || path === '/management/v1/principal')
        return principal(request);
      return path === '/management/v1/models' || path.startsWith('/management/v1/models/')
        ? catalog(request)
        : tokens(request);
    };
    const handler =
      browserJavascript === undefined
        ? application
        : createManagementBrowserHandler({ javascript: browserJavascript, application });
    // Preserve the SSO management adapter contract even when Fetch construction fails.
    return createNodeRequestServer(handler, () => {
      const response = createClientErrorResponse(503, 'internal_error');
      response.headers.set('cache-control', 'no-store');
      return response;
    });
  });
}

/** Explicit read-only listener; no token runtime, session or default activation change. */
export interface PostgresSsoCanonicalReviewRuntimePorts
  extends Omit<PostgresSsoCanonicalReviewPorts, 'client'>,
    GatewayRuntimeInfrastructure {}

export async function startPostgresSsoCanonicalReviewGateway(
  ports: PostgresSsoCanonicalReviewRuntimePorts,
) {
  // Deliberately enumerate trusted inputs; never pass extra caller reader/audit ports.
  const { now, issuer, audience, jwks, newRequestId, javascript } = ports;
  const shell = Object.hasOwn(ports, 'javascript');
  return startOwnedPostgresGateway(ports, async (client) =>
    createPostgresSsoCanonicalReviewServer({
      client,
      now,
      issuer,
      audience,
      jwks,
      newRequestId,
      ...(shell ? { javascript } : {}),
    }),
  );
}
