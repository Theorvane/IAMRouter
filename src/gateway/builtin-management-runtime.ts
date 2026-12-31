import { once } from 'node:events';
import { managementBrowserResponse } from '../management/builtin-management-browser.ts';
import { createRoutingTraceStore, type RoutingTraceStore } from '../routing/routing-trace.ts';
import type { RoutingTargetStateStore } from '../routing/target-state.ts';
import type { PostgresConnection } from '../storage/postgres-connection.ts';
import type { MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  type BuiltinManagementBootstrapSignupPort,
  isValidBootstrapSignupPort,
  isValidJevChoiceBootstrapPort,
  isValidJevConfigBootstrapPort,
  isValidProviderAccountsBootstrapPort,
  isValidWriterPort,
} from './builtin-management-bootstrap-config.ts';
import {
  type BuiltinManagementSsoConfiguration,
  createBuiltinManagementHandler,
  managementOrigin,
} from './builtin-management-http.ts';
import {
  isValidJevConfigStorePort,
  type ManagementJevConfigStorePort,
} from './builtin-management-jev-config.ts';
import {
  createProtectedJevChoiceClient,
  isValidJevChoicePort,
  type ManagementJevChoicePort,
  type ProtectedJevChoiceCustodyConfig,
  validateJevChoiceAgainstApprovedRegistry,
} from './builtin-management-jev-custody.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  isValidProviderAccountsPort,
} from './builtin-management-provider-accounts.ts';
import { createBuiltinManagementServer } from './builtin-management-server.ts';
import { validateBuiltinManagementSsoConfiguration } from './builtin-management-sso-config.ts';
import { readProtectedWrappingKeyCustody } from './builtin-management-wrapping-key-custody.ts';
import { createJevEvidenceManagement } from './jev-evidence-management.ts';
import type { ManagementHealthPort } from './management-readback.ts';
import { createPostgresBuiltinJevConfigStore } from './postgres-builtin-jev-config.ts';
import { createPostgresBuiltinProviderAccountsPort } from './postgres-builtin-provider-accounts.ts';
import type { RuntimeModelCatalog } from './postgres-owned-model-catalog.ts';
import { createSelfServiceModels } from './self-service-models.ts';
import { createSelfServiceRuntime } from './self-service-runtime.ts';

export interface BuiltinManagementBootstrapPorts extends ManagementHealthPort {
  readonly embeddingsEnabled?: boolean;
  readonly routingQualityEnforcementEnabled?: boolean;
  readonly runtimeModelCatalog?: RuntimeModelCatalog;
  readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
  readonly origin: string;
  readonly bootstrapSignup?: BuiltinManagementBootstrapSignupPort;
  readonly sso?: BuiltinManagementSsoConfiguration;
  /** Opt-in proxy-token issue/revoke through a separate writer role. */
  readonly tokenWrites?: {
    readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
  };
  /** Opt-in routing create/publish through a separate writer role and trusted registry. */
  readonly routingWrites?: {
    readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
    readonly loadRegistry: (tx: MigrationTransaction) => Promise<unknown>;
    readonly validateStartup?: () => Promise<void>;
  };
  /** Opt-in pluggable write-only provider accounts & encrypted credential custody port. */
  readonly providerAccounts?:
    | BuiltinManagementProviderAccountsPort
    | {
        readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
        readonly wrappingKeyFile: string;
      };
  /** Opt-in AWS IAM administration writes through a separate writer role. */
  readonly iamWrites?: {
    readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
  };
  /** Opt-in Jev decision API client or custody config for management dry-run evaluation. */
  readonly jevChoice?: ManagementJevChoicePort | ProtectedJevChoiceCustodyConfig;
  /** Opt-in AES-256-GCM encrypted Jev configuration store (auto-wired from providerAccounts when tables exist). */
  readonly jevConfig?:
    | ManagementJevConfigStorePort
    | {
        readonly openConnection: () => PostgresConnection | Promise<PostgresConnection>;
        readonly wrappingKeyFile: string;
      };
  readonly targetStateStore?: RoutingTargetStateStore;
  readonly traceStore?: RoutingTraceStore;
}

export async function startBuiltinManagementRuntime(
  ports: BuiltinManagementBootstrapPorts & {
    readonly host: string;
    readonly port: number;
    readonly now: () => number;
  },
) {
  const origin = managementOrigin(ports.origin);
  if (!['127.0.0.1', '::1'].includes(ports.host))
    throw new Error('Private management requires loopback binding');
  if (ports.bootstrapSignup !== undefined && !isValidBootstrapSignupPort(ports.bootstrapSignup))
    throw new Error('Invalid management bootstrap signup configuration');
  if (ports.tokenWrites !== undefined && !isValidWriterPort(ports.tokenWrites))
    throw new Error('Invalid management token writer configuration');
  if (ports.iamWrites !== undefined && !isValidWriterPort(ports.iamWrites))
    throw new Error('Invalid management IAM writer configuration');
  if (ports.routingWrites !== undefined && !isValidWriterPort(ports.routingWrites, true))
    throw new Error('Invalid management routing writer configuration');
  if (
    ports.providerAccounts !== undefined &&
    !isValidProviderAccountsBootstrapPort(ports.providerAccounts)
  )
    throw new Error('Invalid management provider accounts configuration');
  if (ports.jevChoice !== undefined && !isValidJevChoiceBootstrapPort(ports.jevChoice))
    throw new Error('Invalid management Jev configuration');
  if (ports.jevConfig !== undefined && !isValidJevConfigBootstrapPort(ports.jevConfig))
    throw new Error('Invalid management Jev configuration');
  if (
    ports.routingQualityEnforcementEnabled !== undefined &&
    typeof ports.routingQualityEnforcementEnabled !== 'boolean'
  )
    throw new Error('Invalid management routing quality enforcement configuration');
  if (ports.readHealth !== undefined && typeof ports.readHealth !== 'function')
    throw new Error('Invalid management health reader');
  const jevChoicePort: ManagementJevChoicePort | undefined =
    ports.jevChoice === undefined
      ? undefined
      : isValidJevChoicePort(ports.jevChoice)
        ? ports.jevChoice
        : createProtectedJevChoiceClient(ports.jevChoice);
  // Validate optional OIDC/SSO configuration strictly BEFORE opening DB or listening.
  const validatedSso =
    ports.sso !== undefined
      ? validateBuiltinManagementSsoConfiguration(ports.sso, origin, ports.now)
      : undefined;
  const browserOptions = validatedSso ? { ssoIssuerOrigin: validatedSso.issuerOrigin } : undefined;
  const client = await ports.openConnection();
  const writers: PostgresConnection[] = [];
  let tokenWriter: PostgresConnection | undefined;
  let iamWriter: PostgresConnection | undefined;
  let routingWriter: PostgresConnection | undefined;
  let providerWriter: PostgresConnection | undefined;
  let providerAccountsPort: BuiltinManagementProviderAccountsPort | undefined;
  let providerWrappingKeyFile: string | undefined;
  let jevConfigWriter: PostgresConnection | undefined;
  let jevConfigPort: ManagementJevConfigStorePort | undefined;
  let jevConfigWrappingKeyFile: string | undefined;
  let jevConfigExplicit = false;
  try {
    if (ports.tokenWrites) {
      tokenWriter = await ports.tokenWrites.openConnection();
      writers.push(tokenWriter);
    }
    if (ports.iamWrites) {
      iamWriter = await ports.iamWrites.openConnection();
      writers.push(iamWriter);
    }
    if (ports.routingWrites) {
      routingWriter = await ports.routingWrites.openConnection();
      writers.push(routingWriter);
    }
    if (ports.providerAccounts) {
      if (isValidProviderAccountsPort(ports.providerAccounts)) {
        providerAccountsPort = ports.providerAccounts;
      } else {
        providerWrappingKeyFile = ports.providerAccounts.wrappingKeyFile;
        providerWriter = await ports.providerAccounts.openConnection();
        writers.push(providerWriter);
        providerAccountsPort = createPostgresBuiltinProviderAccountsPort({
          connection: providerWriter,
          wrappingKeyFile: providerWrappingKeyFile,
          now: ports.now,
        });
      }
    }
    if (ports.jevConfig) {
      jevConfigExplicit = true;
      if (isValidJevConfigStorePort(ports.jevConfig)) {
        jevConfigPort = ports.jevConfig;
      } else {
        jevConfigWrappingKeyFile = ports.jevConfig.wrappingKeyFile;
        jevConfigWriter = await ports.jevConfig.openConnection();
        writers.push(jevConfigWriter);
        jevConfigPort = createPostgresBuiltinJevConfigStore({
          connection: jevConfigWriter,
          wrappingKeyFile: jevConfigWrappingKeyFile,
          now: ports.now,
        });
      }
    } else if (providerWriter && providerWrappingKeyFile) {
      try {
        await providerWriter.query('SELECT singleton FROM management_jev_config WHERE false', []);
        await providerWriter.query(
          'SELECT event_id FROM management_jev_config_audit WHERE false',
          [],
        );
        jevConfigPort = createPostgresBuiltinJevConfigStore({
          connection: providerWriter,
          wrappingKeyFile: providerWrappingKeyFile,
          now: ports.now,
        });
      } catch {
        // Optional management-jev-config.sql not installed yet; stay in env/read-only mode.
      }
    }
  } catch {
    await Promise.allSettled([client.close(), ...writers.map((writer) => writer.close())]);
    throw new Error('Private management startup unavailable');
  }
  const sharedTraceStore = ports.traceStore ?? createRoutingTraceStore();
  const handle = createBuiltinManagementHandler({
    client,
    connection: client,
    origin,
    now: ports.now,
    ...(ports.readHealth ? { readHealth: ports.readHealth } : {}),
    ...(tokenWriter ? { tokenWrites: { connection: tokenWriter } } : {}),
    ...(iamWriter ? { iamWrites: { connection: iamWriter } } : {}),
    ...(routingWriter && ports.routingWrites
      ? {
          routingWrites: {
            connection: routingWriter,
            loadRegistry: ports.routingWrites.loadRegistry,
          },
        }
      : {}),
    ...(ports.bootstrapSignup ? { bootstrapSignup: ports.bootstrapSignup } : {}),
    ...(ports.sso !== undefined ? { sso: ports.sso } : {}),
    ...(providerAccountsPort ? { providerAccounts: providerAccountsPort } : {}),
    ...(providerWriter && providerWrappingKeyFile
      ? {
          selfService: (() => {
            const models = createSelfServiceModels({
              connection: providerWriter,
              wrappingKeyFile: providerWrappingKeyFile,
              now: ports.now,
              log: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
              ...(ports.routingWrites
                ? { loadStaticRegistry: ports.routingWrites.loadRegistry }
                : {}),
            });
            return {
              models,
              runtime: createSelfServiceRuntime({
                embeddingsEnabled: ports.embeddingsEnabled === true,
                routingQualityEnforcementEnabled: ports.routingQualityEnforcementEnabled === true,
                connection: providerWriter,
                models,
                wrappingKeyFile: providerWrappingKeyFile,
                now: ports.now,
                log: (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
                ...(ports.targetStateStore ? { targetStateStore: ports.targetStateStore } : {}),
                ...(sharedTraceStore ? { traceStore: sharedTraceStore } : {}),
                ...(jevChoicePort ? { jevChoice: jevChoicePort } : {}),
              }),
              evidence: createJevEvidenceManagement({
                connection: providerWriter,
                now: ports.now,
              }),
            };
          })(),
        }
      : {}),
    ...(jevChoicePort ? { jevChoice: jevChoicePort } : {}),
    ...(jevConfigPort ? { jevConfig: jevConfigPort } : {}),
    ...(ports.targetStateStore ? { targetStateStore: ports.targetStateStore } : {}),
    traceStore: sharedTraceStore,
    ...(ports.runtimeModelCatalog ? { runtimeModelCatalog: ports.runtimeModelCatalog } : {}),
  });
  const server = createBuiltinManagementServer(
    origin,
    async (request) =>
      managementBrowserResponse(request, origin, browserOptions) ?? (await handle(request)),
    handle.canCommit,
  );
  let closePromise: Promise<void> | undefined;
  const close = () =>
    (closePromise ??= (async () => {
      let serverError: unknown;
      try {
        if (server.listening) {
          server.closeAllConnections();
          await new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          );
        }
      } catch (error) {
        serverError = error;
      }
      const results = await Promise.allSettled([
        client.close(),
        ...writers.map((writer) => writer.close()),
      ]);
      if (serverError !== undefined) throw serverError;
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    })());
  try {
    // Validate required read access before listening; appends validate remaining columns/durability.
    // Startup never runs DDL or needs audit payload SELECT privileges.
    await client.query(
      'SELECT account_name,principal_id,password_record,revision,enabled FROM management_credentials WHERE false',
      [],
    );
    await client.query('SELECT event_id FROM management_auth_audit WHERE false', []);
    if (validatedSso) {
      await client.query(
        'SELECT issuer,subject,principal_id FROM iam_sso_identity_bindings WHERE false',
        [],
      );
    }
    // Opt-in writers must reach their mutation and decision tables before listening.
    if (tokenWriter) {
      await tokenWriter.query('SELECT credential_id FROM proxy_credentials WHERE false', []);
      await tokenWriter.query('SELECT event_id FROM token_management_decisions WHERE false', []);
    }
    if (iamWriter) {
      await iamWriter.query('SELECT group_id FROM iam_groups WHERE false', []);
      await iamWriter.query('SELECT event_id FROM iam_management_audit WHERE false', []);
    }
    if (routingWriter) {
      await routingWriter.query(
        'SELECT revision_id FROM owned_configuration_revisions WHERE false',
        [],
      );
      await routingWriter.query('SELECT event_id FROM owned_configuration_audit WHERE false', []);
      if (ports.routingWrites?.validateStartup) {
        await ports.routingWrites.validateStartup();
      }
      if (jevChoicePort && ports.routingWrites) {
        const loadRegistry = ports.routingWrites.loadRegistry;
        const registry = await routingWriter.transaction(async (tx) => loadRegistry(tx));
        validateJevChoiceAgainstApprovedRegistry(registry, jevChoicePort);
      }
    }
    if (jevChoicePort?.validateStartup) {
      await jevChoicePort.validateStartup();
    }
    if (providerWriter && providerWrappingKeyFile) {
      await readProtectedWrappingKeyCustody(providerWrappingKeyFile);
      await providerWriter.query(
        'SELECT account_id FROM management_provider_accounts WHERE false',
        [],
      );
      await providerWriter.query(
        'SELECT event_id FROM management_provider_account_audit WHERE false',
        [],
      );
      await providerWriter.query(
        'SELECT credential_ref FROM provider_credential_envelopes WHERE false',
        [],
      );
    }
    if (jevConfigExplicit && jevConfigWriter && jevConfigWrappingKeyFile) {
      await readProtectedWrappingKeyCustody(jevConfigWrappingKeyFile);
      await jevConfigWriter.query('SELECT singleton FROM management_jev_config WHERE false', []);
      await jevConfigWriter.query(
        'SELECT event_id FROM management_jev_config_audit WHERE false',
        [],
      );
      await jevConfigWriter.query(
        'SELECT credential_ref FROM provider_credential_envelopes WHERE false',
        [],
      );
    }
    server.listen(ports.port, ports.host);
    await once(server, 'listening');
    return { close };
  } catch {
    await close();
    throw new Error('Private management startup unavailable');
  }
}
