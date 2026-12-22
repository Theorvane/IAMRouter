import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEnvAlias } from './env-alias.ts';
import {
  type PostgresDatabaseOwnedRoutingGatewayRuntimePorts,
  type PostgresDualRouteGatewayRuntimePorts,
  type PostgresOwnedRoutingGatewayRuntimePorts,
  startPostgresDatabaseOwnedRoutingGateway,
  startPostgresDualRouteGateway,
  startPostgresOwnedRoutingGateway,
} from './postgres-gateway-runtime.ts';

export type GatewayBootstrapPorts = Omit<
  PostgresDualRouteGatewayRuntimePorts,
  'host' | 'port' | 'now' | 'newRequestId'
>;

export type OwnedRoutingGatewayBootstrapPorts = Omit<
  PostgresOwnedRoutingGatewayRuntimePorts,
  'host' | 'port' | 'now' | 'newRequestId'
>;

export type DatabaseOwnedGatewayBootstrapPorts = Omit<
  PostgresDatabaseOwnedRoutingGatewayRuntimePorts,
  'host' | 'port' | 'now' | 'newRequestId'
>;

interface ServiceConfig {
  readonly modulePath: string;
  readonly host: string;
  readonly port: number;
  readonly shutdownMs: number;
}

/** Only deployment configuration, never request input. Validate before importing code. */
export function parseGatewayServiceConfig(env: NodeJS.ProcessEnv): ServiceConfig {
  const modulePath = readEnvAlias(env, 'BOOTSTRAP_MODULE');
  const host = readEnvAlias(env, 'HOST') ?? '127.0.0.1';
  const portText = readEnvAlias(env, 'PORT') ?? '8080';
  const shutdownText = readEnvAlias(env, 'SHUTDOWN_MS') ?? '30000';
  const port = Number(portText);
  const shutdownMs = Number(shutdownText);
  if (
    !modulePath ||
    !isAbsolute(modulePath) ||
    modulePath.includes('\0') ||
    !host ||
    host.length > 253 ||
    /\s|\0/u.test(host) ||
    !/^[0-9]+$/u.test(portText) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !/^[0-9]+$/u.test(shutdownText) ||
    !Number.isInteger(shutdownMs) ||
    shutdownMs < 1 ||
    shutdownMs > 2147483647
  )
    throw new Error('Gateway configuration invalid');
  return { modulePath, host, port, shutdownMs };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isBootstrapPorts(value: unknown): value is GatewayBootstrapPorts {
  return (
    isObject(value) &&
    ['openConnection', 'resolveSecret', 'checkLimit'].every(
      (key) => typeof value[key] === 'function',
    )
  );
}

function isOwnedRoutingBootstrapPorts(value: unknown): value is OwnedRoutingGatewayBootstrapPorts {
  return (
    isObject(value) &&
    [
      'openConnection',
      'loadRuntimeApproval',
      'readHealth',
      'resolveSecret',
      'resolveEvidence',
    ].every((key) => typeof value[key] === 'function') &&
    isObject(value.bindingKey) &&
    typeof value.bindingKey.id === 'string' &&
    value.bindingKey.key instanceof Uint8Array &&
    (value.jevEnvironment === undefined ||
      value.jevEnvironment === 'research' ||
      value.jevEnvironment === 'production') &&
    (value.jevFetcher === undefined || typeof value.jevFetcher === 'function') &&
    (value.jevTimeoutMs === undefined ||
      (typeof value.jevTimeoutMs === 'number' &&
        Number.isSafeInteger(value.jevTimeoutMs) &&
        value.jevTimeoutMs >= 1 &&
        value.jevTimeoutMs <= 3000))
  );
}

export function isDatabaseOwnedBootstrapPorts(
  value: unknown,
): value is DatabaseOwnedGatewayBootstrapPorts {
  return (
    isObject(value) &&
    ['openConnection', 'loadRuntimeApproval', 'readHealth', 'resolveEvidence'].every(
      (key) => typeof value[key] === 'function',
    ) &&
    isObject(value.databaseBindings) &&
    [
      'bindingKey',
      'resolveSecret',
      'encryptedProviderStorage',
      'loadJevChoice',
      'legacy',
      'jevFetcher',
    ].every((key) => !(key in value)) &&
    (value.jevEnvironment === undefined ||
      value.jevEnvironment === 'research' ||
      value.jevEnvironment === 'production') &&
    (value.jevTimeoutMs === undefined ||
      (typeof value.jevTimeoutMs === 'number' &&
        Number.isSafeInteger(value.jevTimeoutMs) &&
        value.jevTimeoutMs >= 1 &&
        value.jevTimeoutMs <= 3000))
  );
}

interface ServiceOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly signals: Pick<EventEmitter, 'on' | 'removeListener'>;
  readonly report: (message: string) => void;
  readonly exit: (code: number) => void;
  readonly loadModule?: (url: string) => Promise<unknown>;
  readonly start?: (ports: PostgresDualRouteGatewayRuntimePorts) => Promise<{
    readonly close: () => Promise<void>;
  }>;
  readonly startDatabaseOwned?: (
    ports: PostgresDatabaseOwnedRoutingGatewayRuntimePorts,
  ) => Promise<{
    readonly close: () => Promise<void>;
  }>;
}

export interface OwnedGatewayProcessOptions<P extends object> {
  readonly env: NodeJS.ProcessEnv;
  readonly signals: Pick<EventEmitter, 'on' | 'removeListener'>;
  readonly report: (message: string) => void;
  readonly exit: (code: number) => void;
  readonly loadModule?: (url: string) => Promise<unknown>;
  readonly factoryName: string;
  readonly validatePorts: (value: unknown) => value is P;
  readonly start: (
    ports: P & {
      readonly host: string;
      readonly port: number;
      readonly now: () => number;
      readonly newRequestId: () => string;
    },
  ) => Promise<{ readonly close: () => Promise<void> }>;
}

/** Existing proxy executable retains its own bootstrap contract. */
export async function runGatewayService(options: ServiceOptions): Promise<void> {
  const mode = readEnvAlias(options.env, 'ROUTING_MODE');
  const jevEnv = readEnvAlias(options.env, 'JEV_ENVIRONMENT');
  const encryptedProviderEnabled = readEnvAlias(options.env, 'ENCRYPTED_PROVIDER_STORAGE');
  const wrappingKeyFile = readEnvAlias(options.env, 'WRAPPING_KEY_FILE');
  if (
    (mode !== undefined && mode !== 'legacy' && mode !== 'owned' && mode !== 'owned-database') ||
    (jevEnv !== undefined && jevEnv !== 'research' && jevEnv !== 'production') ||
    (encryptedProviderEnabled !== undefined &&
      encryptedProviderEnabled !== 'true' &&
      encryptedProviderEnabled !== 'false') ||
    (encryptedProviderEnabled === 'true' &&
      (!wrappingKeyFile || !isAbsolute(wrappingKeyFile) || wrappingKeyFile.includes('\0')))
  ) {
    options.report('Gateway configuration invalid');
    options.exit(1);
    return;
  }
  if (mode === 'owned-database') {
    // This mode has one explicit encrypted DB config. Reject competing env custody settings.
    if (encryptedProviderEnabled !== undefined || wrappingKeyFile !== undefined) {
      options.report('Gateway configuration invalid');
      options.exit(1);
      return;
    }
    return runOwnedGatewayProcess({
      ...options,
      factoryName: 'createDatabaseOwnedGatewayPorts',
      validatePorts: isDatabaseOwnedBootstrapPorts,
      start: async (ports) => {
        if (
          jevEnv !== undefined &&
          ports.jevEnvironment !== undefined &&
          ports.jevEnvironment !== jevEnv
        )
          throw new Error('Invalid bootstrap');
        return (options.startDatabaseOwned ?? startPostgresDatabaseOwnedRoutingGateway)({
          ...ports,
          ...(ports.jevEnvironment === undefined && jevEnv !== undefined
            ? { jevEnvironment: jevEnv }
            : {}),
        });
      },
    });
  }
  if (mode === 'owned') {
    return runOwnedGatewayProcess({
      ...options,
      factoryName: 'createOwnedGatewayPorts',
      validatePorts: isOwnedRoutingBootstrapPorts,
      start: async (ports) => {
        if (
          jevEnv !== undefined &&
          ports.jevEnvironment !== undefined &&
          ports.jevEnvironment !== jevEnv
        )
          throw new Error('Invalid bootstrap');
        if (
          (encryptedProviderEnabled === 'false' &&
            ports.encryptedProviderStorage?.enabled === true) ||
          (encryptedProviderEnabled === 'true' && ports.encryptedProviderStorage?.enabled === false)
        )
          throw new Error('Invalid bootstrap');
        const envEncryptedConfig =
          encryptedProviderEnabled === 'true' && wrappingKeyFile
            ? ({ enabled: true, wrappingKeyFile } as const)
            : undefined;
        return startPostgresOwnedRoutingGateway({
          ...ports,
          ...(ports.jevEnvironment === undefined && jevEnv !== undefined
            ? { jevEnvironment: jevEnv }
            : {}),
          ...(ports.encryptedProviderStorage === undefined && envEncryptedConfig !== undefined
            ? { encryptedProviderStorage: envEncryptedConfig }
            : {}),
        });
      },
    });
  }
  return runOwnedGatewayProcess({
    ...options,
    factoryName: 'createGatewayPorts',
    validatePorts: isBootstrapPorts,
    start: options.start ?? startPostgresDualRouteGateway,
  });
}

/** Shared process lifetime only; trusted wrappers select validation and runtime.
 * exit must terminate the process in production. No HTTP authority is inferred.
 */
export async function runOwnedGatewayProcess<P extends object>(
  options: OwnedGatewayProcessOptions<P>,
): Promise<void> {
  let config: ServiceConfig;
  try {
    config = parseGatewayServiceConfig(options.env);
  } catch {
    options.report('Gateway configuration invalid');
    options.exit(1);
    return;
  }
  await new Promise<void>((resolve) => {
    const keepAlive = setInterval(() => {}, 2147483647);
    let stopping = false;
    let finished = false;
    let closing = false;
    let runtime: { readonly close: () => Promise<void> } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number, message?: string) => {
      if (finished) return;
      finished = true;
      clearInterval(keepAlive);
      if (timer) clearTimeout(timer);
      options.signals.removeListener('SIGTERM', stop);
      options.signals.removeListener('SIGINT', stop);
      if (message) options.report(message);
      resolve();
      options.exit(code);
    };
    const close = async () => {
      if (!runtime || closing || finished) return;
      closing = true;
      try {
        await runtime.close();
        finish(0);
      } catch {
        finish(1, 'Gateway shutdown unavailable');
      }
    };
    const stop = () => {
      if (stopping || finished) return;
      stopping = true;
      // Keep referenced: a stalled promise alone does not keep Node running.
      timer = setTimeout(() => finish(1, 'Gateway shutdown deadline exceeded'), config.shutdownMs);
      void close();
    };
    options.signals.on('SIGTERM', stop);
    options.signals.on('SIGINT', stop);
    void (async () => {
      try {
        const module: unknown = await (options.loadModule ?? ((url) => import(url)))(
          pathToFileURL(config.modulePath).href,
        );
        if (finished) return;
        if (stopping) {
          finish(0);
          return;
        }
        if (!isObject(module) || typeof module[options.factoryName] !== 'function') {
          throw new Error('Invalid bootstrap');
        }
        const ports: unknown = await (module[options.factoryName] as () => unknown)();
        if (finished) return;
        if (stopping) {
          finish(0);
          return;
        }
        if (!options.validatePorts(ports)) throw new Error('Invalid bootstrap');
        runtime = await options.start({
          ...ports,
          host: config.host,
          port: config.port,
          now: Date.now,
          newRequestId: randomUUID,
        });
        if (finished) {
          await runtime.close();
          return;
        }
        if (stopping) {
          await close();
          return;
        }
        options.report('Gateway listening');
      } catch {
        finish(1, 'Gateway startup unavailable');
      }
    })();
  });
}
