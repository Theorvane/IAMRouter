import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { PoolConfig } from 'pg';
import {
  createPostgresConnection,
  type PostgresConnection,
} from '../storage/postgres-connection.ts';
import { managementOrigin } from './builtin-management-http.ts';
import { isValidJevConfigStorePort } from './builtin-management-jev-config.ts';
import {
  isValidJevChoicePort,
  type ProtectedJevChoiceCustodyConfig,
  validateJevOrigin,
  validJevCredentialRef,
} from './builtin-management-jev-custody.ts';
import { isValidProviderAccountsPort } from './builtin-management-provider-accounts.ts';
import { loadProtectedApprovedRegistryFile } from './builtin-management-routing-registry.ts';
import { readEnvAlias } from './env-alias.ts';

export interface BuiltinManagementBootstrapSignupPort {
  readonly tokenSha256: Uint8Array;
  readonly openBootstrapConnection: () => PostgresConnection | Promise<PostgresConnection>;
}

export interface ParsedBootstrapSignupConfig {
  readonly tokenSha256: Buffer;
  readonly pgConfig: PoolConfig;
}

const tokenPattern = /^[\x21-\x7e]{32,256}$/u;
const maxTokenFileBytes = 4096;

function invalidConfig(): Error {
  return new Error('Invalid management bootstrap signup configuration');
}

function validNonEmptyIdentifier(value: string | undefined, maxLength = 256): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) return false;
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code <= 32 || code === 127) return false;
  }
  return true;
}

function readBootstrapToken(env: NodeJS.ProcessEnv): Buffer {
  const tokenFile = readEnvAlias(env, 'MANAGEMENT_BOOTSTRAP_TOKEN_FILE');
  const inlineToken = readEnvAlias(env, 'MANAGEMENT_BOOTSTRAP_TOKEN');
  if (
    (tokenFile !== undefined && inlineToken !== undefined) ||
    (tokenFile === undefined && inlineToken === undefined)
  ) {
    throw invalidConfig();
  }
  let rawToken: string;
  if (tokenFile !== undefined) {
    if (tokenFile.length === 0 || tokenFile.includes('\0')) throw invalidConfig();
    try {
      const stats = statSync(tokenFile);
      if (
        !stats.isFile() ||
        stats.size === 0 ||
        stats.size > maxTokenFileBytes ||
        (stats.mode & 0o007) !== 0
      ) {
        throw invalidConfig();
      }
      const content = readFileSync(tokenFile, 'utf8');
      if (content.includes('\0')) throw invalidConfig();
      rawToken = content.trim();
    } catch {
      throw invalidConfig();
    }
  } else {
    if (inlineToken === undefined || inlineToken.includes('\0')) throw invalidConfig();
    rawToken = inlineToken;
  }
  if (!tokenPattern.test(rawToken)) throw invalidConfig();
  return createHash('sha256').update(rawToken, 'utf8').digest();
}

function readWriterPgConfig(
  env: NodeJS.ProcessEnv,
  prefix:
    | 'MANAGEMENT_BOOTSTRAP'
    | 'MANAGEMENT_WRITER'
    | 'MANAGEMENT_ROUTING_WRITER'
    | 'MANAGEMENT_PROVIDER_WRITER'
    | 'MANAGEMENT_IAM_WRITER',
  max: number,
): PoolConfig {
  const user = readEnvAlias(env, `${prefix}_PGUSER`);
  const password = readEnvAlias(env, `${prefix}_PGPASSWORD`);
  if (
    !validNonEmptyIdentifier(user, 128) ||
    typeof password !== 'string' ||
    password.length === 0 ||
    password.includes('\0')
  ) {
    throw invalidConfig();
  }
  const host = readEnvAlias(env, `${prefix}_PGHOST`) ?? env.PGHOST;
  if (host !== undefined && (host.length === 0 || host.includes('\0'))) throw invalidConfig();
  const database = readEnvAlias(env, `${prefix}_PGDATABASE`) ?? env.PGDATABASE;
  if (database !== undefined && (database.length === 0 || database.includes('\0')))
    throw invalidConfig();
  const portRaw = readEnvAlias(env, `${prefix}_PGPORT`) ?? env.PGPORT;
  let port: number | undefined;
  if (portRaw !== undefined) {
    if (!/^[0-9]+$/u.test(portRaw)) throw invalidConfig();
    port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw invalidConfig();
  }
  return {
    user,
    password,
    max,
    ...(host !== undefined ? { host } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(database !== undefined ? { database } : {}),
  };
}

function readBootstrapPgConfig(env: NodeJS.ProcessEnv): PoolConfig {
  return readWriterPgConfig(env, 'MANAGEMENT_BOOTSTRAP', 1);
}

/**
 * Opt-in proxy-token issue/revoke from /management. Disabled when
 * IAMROUTER_MANAGEMENT_TOKEN_WRITES (or legacy OPENGRANTER_MANAGEMENT_TOKEN_WRITES) is unset or empty;
 * requires a separate writer role.
 */
export function parseTokenWriterConfig(env: NodeJS.ProcessEnv): PoolConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_TOKEN_WRITES');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  return readWriterPgConfig(env, 'MANAGEMENT_WRITER', 2);
}

export interface ParsedRoutingWriterConfig {
  readonly pgConfig: PoolConfig;
  readonly approvedRegistryFile: string;
}

export interface ParsedProviderAccountsWriterConfig {
  readonly pgConfig: PoolConfig;
  readonly wrappingKeyFile: string;
}

export interface ParsedJevChoiceConfig {
  readonly origin: string;
  readonly tokenFile: string;
  readonly credentialRef?: string;
}

function readRequiredAbsoluteFilePath(value: string | undefined): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4096 ||
    value.includes('\0') ||
    !isAbsolute(value)
  ) {
    throw invalidConfig();
  }
  return value;
}

/**
 * Opt-in routing configuration create/publish from /management. Disabled when
 * IAMROUTER_MANAGEMENT_ROUTING_WRITES (or legacy OPENGRANTER_MANAGEMENT_ROUTING_WRITES) is unset or empty;
 * requires a separate writer role and a protected approved-registry JSON file.
 */
export function parseRoutingWriterConfig(
  env: NodeJS.ProcessEnv,
): ParsedRoutingWriterConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_ROUTING_WRITES');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  const pgConfig = readWriterPgConfig(env, 'MANAGEMENT_ROUTING_WRITER', 2);
  const approvedRegistryFile = readRequiredAbsoluteFilePath(
    readEnvAlias(env, 'MANAGEMENT_APPROVED_REGISTRY_FILE'),
  );
  return { pgConfig, approvedRegistryFile };
}

/**
 * Opt-in encrypted provider accounts & write-only key custody from /management. Disabled when
 * IAMROUTER_MANAGEMENT_PROVIDER_ACCOUNTS (or legacy OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS) is unset or empty;
 * requires a separate writer role and a protected external wrapping-key file.
 */
export function parseProviderAccountsWriterConfig(
  env: NodeJS.ProcessEnv,
): ParsedProviderAccountsWriterConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_PROVIDER_ACCOUNTS');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  const pgConfig = readWriterPgConfig(env, 'MANAGEMENT_PROVIDER_WRITER', 2);
  const wrappingKeyFile = readRequiredAbsoluteFilePath(
    readEnvAlias(env, 'MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE'),
  );
  return { pgConfig, wrappingKeyFile };
}

/** Opt-in AWS IAM administration writes from /management; requires a separate writer role. */
export function parseIamWriterConfig(env: NodeJS.ProcessEnv): PoolConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_IAM_WRITES');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  return readWriterPgConfig(env, 'MANAGEMENT_IAM_WRITER', 2);
}

/**
 * Opt-in homeserver Jev decision API client for management routing dry-run evaluation.
 * Disabled when IAMROUTER_MANAGEMENT_JEV_ENABLED (or legacy OPENGRANTER_MANAGEMENT_JEV_ENABLED)
 * is unset or empty; fails closed on invalid flag, path, origin, or credential reference.
 */
export function parseJevChoiceConfig(env: NodeJS.ProcessEnv): ParsedJevChoiceConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_JEV_ENABLED');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  const tokenFile = readRequiredAbsoluteFilePath(readEnvAlias(env, 'MANAGEMENT_JEV_TOKEN_FILE'));
  const origin = validateJevOrigin(readEnvAlias(env, 'MANAGEMENT_JEV_ORIGIN'));
  const credentialRefRaw = readEnvAlias(env, 'MANAGEMENT_JEV_CREDENTIAL_REF');
  let credentialRef: string | undefined;
  if (credentialRefRaw !== undefined && credentialRefRaw !== '') {
    if (!validJevCredentialRef(credentialRefRaw)) throw invalidConfig();
    credentialRef = credentialRefRaw;
  }
  return {
    origin,
    tokenFile,
    ...(credentialRef !== undefined ? { credentialRef } : {}),
  };
}

/** Accepts either an injected ManagementJevChoicePort or a protected Jev custody config. */
export function isValidJevChoiceBootstrapPort(value: unknown): boolean {
  if (isValidJevChoicePort(value)) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Partial<ProtectedJevChoiceCustodyConfig> & Record<string, unknown>;
  try {
    validateJevOrigin(row.origin);
  } catch {
    return false;
  }
  if (
    typeof row.tokenFile !== 'string' ||
    row.tokenFile.length === 0 ||
    row.tokenFile.length > 4096 ||
    row.tokenFile.includes('\0') ||
    !isAbsolute(row.tokenFile)
  ) {
    return false;
  }
  if (row.credentialRef !== undefined && !validJevCredentialRef(row.credentialRef)) {
    return false;
  }
  if (row.fetcher !== undefined && typeof row.fetcher !== 'function') {
    return false;
  }
  if (
    row.maxResponseBytes !== undefined &&
    (typeof row.maxResponseBytes !== 'number' ||
      !Number.isSafeInteger(row.maxResponseBytes) ||
      row.maxResponseBytes < 1 ||
      row.maxResponseBytes > 65536)
  ) {
    return false;
  }
  return true;
}

/** Accepts either an injected jevConfig store or a managed PostgreSQL + wrapping-key config. */
export function isValidJevConfigBootstrapPort(value: unknown): boolean {
  if (isValidJevConfigStorePort(value)) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.openConnection === 'function' &&
    typeof row.wrappingKeyFile === 'string' &&
    row.wrappingKeyFile.length > 0 &&
    row.wrappingKeyFile.length <= 4096 &&
    !row.wrappingKeyFile.includes('\0') &&
    isAbsolute(row.wrappingKeyFile)
  );
}

/** Accepts either an injected providerAccounts port or a managed PostgreSQL + wrapping-key config. */
export function isValidProviderAccountsBootstrapPort(value: unknown): boolean {
  if (isValidProviderAccountsPort(value)) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.openConnection === 'function' &&
    typeof row.wrappingKeyFile === 'string' &&
    row.wrappingKeyFile.length > 0 &&
    row.wrappingKeyFile.length <= 4096 &&
    !row.wrappingKeyFile.includes('\0') &&
    isAbsolute(row.wrappingKeyFile)
  );
}

/** Writer ports are optional objects with an explicit connection factory. */
export function isValidWriterPort(value: unknown, requireRegistry = false): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.openConnection === 'function' &&
    (!requireRegistry || typeof row.loadRegistry === 'function') &&
    (row.validateStartup === undefined || typeof row.validateStartup === 'function')
  );
}

export function isValidBootstrapSignupPort(
  value: unknown,
): value is BuiltinManagementBootstrapSignupPort {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.openBootstrapConnection === 'function' &&
    row.tokenSha256 instanceof Uint8Array &&
    row.tokenSha256.byteLength === 32 &&
    row.tokenSha256.some((byte) => byte !== 0)
  );
}

/**
 * Disabled by default when IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP (or legacy
 * OPENGRANTER_MANAGEMENT_BOOTSTRAP_SIGNUP) is unset or empty.
 * Fails closed on any invalid, weak, world-readable, or partial configuration.
 */
export function parseBootstrapSignupConfig(
  env: NodeJS.ProcessEnv,
): ParsedBootstrapSignupConfig | undefined {
  const flag = readEnvAlias(env, 'MANAGEMENT_BOOTSTRAP_SIGNUP');
  if (flag === undefined || flag === '') return undefined;
  if (flag !== '1') throw invalidConfig();
  const tokenSha256 = readBootstrapToken(env);
  const pgConfig = readBootstrapPgConfig(env);
  return { tokenSha256, pgConfig };
}

export function createBuiltinManagementPortsFromEnv(env: NodeJS.ProcessEnv) {
  const origin = managementOrigin(readEnvAlias(env, 'MANAGEMENT_ORIGIN') ?? '');
  const bootstrapConfig = parseBootstrapSignupConfig(env);
  const tokenWriter = parseTokenWriterConfig(env);
  const routingWriter = parseRoutingWriterConfig(env);
  const providerAccountsWriter = parseProviderAccountsWriterConfig(env);
  const iamWriter = parseIamWriterConfig(env);
  const jevChoice = parseJevChoiceConfig(env);
  return {
    origin,
    embeddingsEnabled: env.IAMROUTER_EMBEDDINGS_ENABLED === 'true',
    // Strict boolean env convention: only the exact lowercase "true" enables enforcement.
    routingQualityEnforcementEnabled: env.IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED === 'true',
    openConnection: () => createPostgresConnection({}),
    ...(tokenWriter
      ? { tokenWrites: { openConnection: () => createPostgresConnection(tokenWriter) } }
      : {}),
    ...(iamWriter
      ? { iamWrites: { openConnection: () => createPostgresConnection(iamWriter) } }
      : {}),
    ...(routingWriter
      ? {
          routingWrites: {
            openConnection: () => createPostgresConnection(routingWriter.pgConfig),
            loadRegistry: async () =>
              loadProtectedApprovedRegistryFile(routingWriter.approvedRegistryFile),
            validateStartup: async () => {
              await loadProtectedApprovedRegistryFile(routingWriter.approvedRegistryFile);
            },
          },
        }
      : {}),
    ...(providerAccountsWriter
      ? {
          providerAccounts: {
            openConnection: () => createPostgresConnection(providerAccountsWriter.pgConfig),
            wrappingKeyFile: providerAccountsWriter.wrappingKeyFile,
          },
        }
      : {}),
    ...(jevChoice ? { jevChoice } : {}),
    ...(bootstrapConfig
      ? {
          bootstrapSignup: {
            tokenSha256: bootstrapConfig.tokenSha256,
            openBootstrapConnection: () => createPostgresConnection(bootstrapConfig.pgConfig),
          },
        }
      : {}),
  };
}
