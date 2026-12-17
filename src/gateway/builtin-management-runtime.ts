import { once } from 'node:events';
import { managementBrowserResponse } from '../management/builtin-management-browser.ts';
import type { PostgresConnection } from '../storage/postgres-connection.ts';
import type { MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  type BuiltinManagementBootstrapSignupPort,
  isValidBootstrapSignupPort,
  isValidWriterPort,
} from './builtin-management-bootstrap-config.ts';
import {
  type BuiltinManagementSsoConfiguration,
  createBuiltinManagementHandler,
  managementOrigin,
} from './builtin-management-http.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  isValidProviderAccountsPort,
} from './builtin-management-provider-accounts.ts';
import { createBuiltinManagementServer } from './builtin-management-server.ts';
import { validateBuiltinManagementSsoConfiguration } from './builtin-management-sso-config.ts';
import type { ManagementHealthPort } from './management-readback.ts';

export interface BuiltinManagementBootstrapPorts extends ManagementHealthPort {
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
  };
  /** Opt-in pluggable write-only provider accounts & encrypted credential custody port. */
  readonly providerAccounts?: BuiltinManagementProviderAccountsPort;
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
  if (ports.routingWrites !== undefined && !isValidWriterPort(ports.routingWrites, true))
    throw new Error('Invalid management routing writer configuration');
  if (ports.providerAccounts !== undefined && !isValidProviderAccountsPort(ports.providerAccounts))
    throw new Error('Invalid management provider accounts configuration');
  if (ports.readHealth !== undefined && typeof ports.readHealth !== 'function')
    throw new Error('Invalid management health reader');
  // Validate optional OIDC/SSO configuration strictly BEFORE opening DB or listening.
  const validatedSso =
    ports.sso !== undefined
      ? validateBuiltinManagementSsoConfiguration(ports.sso, origin, ports.now)
      : undefined;
  const browserOptions = validatedSso ? { ssoIssuerOrigin: validatedSso.issuerOrigin } : undefined;
  const client = await ports.openConnection();
  const writers: PostgresConnection[] = [];
  let tokenWriter: PostgresConnection | undefined;
  let routingWriter: PostgresConnection | undefined;
  try {
    if (ports.tokenWrites) {
      tokenWriter = await ports.tokenWrites.openConnection();
      writers.push(tokenWriter);
    }
    if (ports.routingWrites) {
      routingWriter = await ports.routingWrites.openConnection();
      writers.push(routingWriter);
    }
  } catch {
    await Promise.allSettled([client.close(), ...writers.map((writer) => writer.close())]);
    throw new Error('Private management startup unavailable');
  }
  const handle = createBuiltinManagementHandler({
    client,
    connection: client,
    origin,
    now: ports.now,
    ...(ports.readHealth ? { readHealth: ports.readHealth } : {}),
    ...(tokenWriter ? { tokenWrites: { connection: tokenWriter } } : {}),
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
    ...(ports.providerAccounts ? { providerAccounts: ports.providerAccounts } : {}),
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
    if (routingWriter) {
      await routingWriter.query(
        'SELECT revision_id FROM owned_configuration_revisions WHERE false',
        [],
      );
      await routingWriter.query('SELECT event_id FROM owned_configuration_audit WHERE false', []);
    }
    server.listen(ports.port, ports.host);
    await once(server, 'listening');
    return { close };
  } catch {
    await close();
    throw new Error('Private management startup unavailable');
  }
}
