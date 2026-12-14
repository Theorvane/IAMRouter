import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  createPostgresConnection,
  type PostgresConnection,
} from '../storage/postgres-connection.ts';
import {
  type OwnedRoutingGatewayBootstrapPorts,
  runOwnedGatewayProcess,
} from './gateway-service.ts';
import {
  prepareValidatedOwnedGatewayConnection,
  startValidatedPostgresOwnedRoutingGateway,
} from './postgres-gateway-runtime.ts';

const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const environmentSchema = z.object({
  PGHOST: z.string().regex(/^[a-zA-Z0-9_.-]+$/u),
  PGPORT: z
    .string()
    .regex(/^[0-9]+$/u)
    .transform(Number)
    .pipe(z.number().int().min(1).max(65535)),
  PGDATABASE: z.string().min(1),
  PGUSER: z.string().regex(/^ogop_[a-f0-9]{32}$/u),
  PGPASSWORD: hash,
  OPENGRANTER_OWNED_FACTORY: z.string().regex(/^\/app\/[a-zA-Z0-9_/-]+\.ts$/u),
  OPENGRANTER_OWNED_FACTORY_SHA256: hash,
  OPENGRANTER_OFFLINE_BUNDLE_SHA256: hash,
  OPENGRANTER_TARGET_SYSTEM: z.string().regex(/^[0-9]+$/u),
  OPENGRANTER_TARGET_OID: z
    .string()
    .regex(/^[0-9]+$/u)
    .transform(Number)
    .pipe(z.number().int().positive()),
  OPENGRANTER_OWNED_FEATURE: z.enum(['enabled', 'disabled']),
});
const supportedEnvironment = new Set([
  ...Object.keys(environmentSchema.shape),
  'PGAPPNAME',
  'OPENGRANTER_SUPERVISED_FORWARD_PORT',
]);

export function parseOfflineOwnedEnvironment(env: NodeJS.ProcessEnv) {
  for (const key of Object.keys(env)) {
    if (
      ((key.startsWith('PG') || key.startsWith('OPENGRANTER_')) &&
        !supportedEnvironment.has(key)) ||
      ['DATABASE_URL', 'NODE_OPTIONS', 'NODE_PATH'].includes(key)
    )
      throw new Error('Offline launch unavailable');
  }
  const value = environmentSchema.parse(env);
  return {
    database: {
      host: value.PGHOST,
      port: value.PGPORT,
      database: value.PGDATABASE,
      user: value.PGUSER,
      password: value.PGPASSWORD,
      application_name: value.PGUSER,
      connectionTimeoutMillis: 1500,
      query_timeout: 5000,
      statement_timeout: 5000,
      max: 1,
    },
    factoryModule: value.OPENGRANTER_OWNED_FACTORY,
    factorySha256: value.OPENGRANTER_OWNED_FACTORY_SHA256,
    expectedBundleDigest: value.OPENGRANTER_OFFLINE_BUNDLE_SHA256,
    target: {
      systemIdentifier: value.OPENGRANTER_TARGET_SYSTEM,
      databaseOid: value.OPENGRANTER_TARGET_OID,
    },
    feature: value.OPENGRANTER_OWNED_FEATURE,
  };
}
type Config = ReturnType<typeof parseOfflineOwnedEnvironment>;
type OpenConnection = () => PostgresConnection | Promise<PostgresConnection>;

async function readFactory(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
    return await file.readFile();
  } finally {
    await file.close();
  }
}

/** The enclosing immutable image pins dependencies as well as this module's bytes. */
export async function loadPinnedOwnedFactory(
  config: Config,
  io = {
    read: readFactory,
    load: (url: string): Promise<unknown> => import(url),
  },
) {
  if (
    createHash('sha256')
      .update(await io.read(config.factoryModule))
      .digest('hex') !== config.factorySha256
  )
    throw new Error('Offline launch unavailable');
  const module = await io.load(pathToFileURL(config.factoryModule).href);
  if (
    !module ||
    typeof module !== 'object' ||
    !('createOwnedGatewayPorts' in module) ||
    typeof module.createOwnedGatewayPorts !== 'function'
  )
    throw new Error('Offline launch unavailable');
  const create = module.createOwnedGatewayPorts as (open: OpenConnection) => unknown;
  return async (openConnection: OpenConnection): Promise<OwnedRoutingGatewayBootstrapPorts> => {
    const value = await create(openConnection);
    const functions = [
      'openConnection',
      'loadRuntimeApproval',
      'readHealth',
      'resolveSecret',
      'resolveEvidence',
    ];
    if (!value || typeof value !== 'object') throw new Error('Offline launch unavailable');
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (
      Object.keys(descriptors).length !== 6 ||
      Object.keys(descriptors).some((key) => ![...functions, 'bindingKey'].includes(key)) ||
      Object.values(descriptors).some((d) => !('value' in d)) ||
      functions.some((key) => typeof descriptors[key]?.value !== 'function') ||
      descriptors.openConnection?.value !== openConnection
    )
      throw new Error('Offline launch unavailable');
    const bindingKey = z
      .strictObject({
        id: z.string().min(1),
        key: z.instanceof(Uint8Array).refine((key) => key.length >= 32),
      })
      .parse(descriptors.bindingKey?.value);
    return { ...(value as OwnedRoutingGatewayBootstrapPorts), bindingKey };
  };
}

/** Fixed loopback listener and process lifetime; no runtime migration or alternative DB. */
export async function runOfflineOwnedChat(env: NodeJS.ProcessEnv): Promise<void> {
  const config = parseOfflineOwnedEnvironment(env);
  const factory = await loadPinnedOwnedFactory(config);
  let initializing = true;
  const openConnection = () => {
    if (initializing) throw new Error('Offline launch unavailable');
    return createPostgresConnection(config.database);
  };
  const ports = await factory(openConnection);
  initializing = false;
  await runOwnedGatewayProcess({
    env: {
      OPENGRANTER_BOOTSTRAP_MODULE: config.factoryModule,
      OPENGRANTER_HOST: '127.0.0.1',
      OPENGRANTER_PORT: '8081',
    },
    signals: process,
    report: (message) => process.stderr.write(`${message}\n`),
    exit: (code) => process.exit(code),
    factoryName: 'createOwnedGatewayPorts',
    loadModule: async () => ({ createOwnedGatewayPorts: () => ports }),
    validatePorts: (value): value is OwnedRoutingGatewayBootstrapPorts => value === ports,
    start: async (runtimePorts) => {
      const prepared = await prepareValidatedOwnedGatewayConnection({ ...config, openConnection });
      if (config.feature === 'enabled')
        return startValidatedPostgresOwnedRoutingGateway({ ...runtimePorts, prepared });
      // Explicit feature-disabled rollback retains history and audit on the same target.
      const server = createServer((_request, response) => response.writeHead(503).end());
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(8081, '127.0.0.1', resolve);
        });
      } catch {
        await prepared.close();
        throw new Error('Offline launch unavailable');
      }
      let closing: Promise<void> | undefined;
      return {
        close: () => {
          closing ??= new Promise<void>((resolve, reject) =>
            server.close((error) => (error ? reject(error) : resolve())),
          ).finally(() => prepared.close());
          return closing;
        },
      };
    },
  });
}
