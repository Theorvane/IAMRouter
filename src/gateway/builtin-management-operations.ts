import { createPostgresSsoAuditHistoryAccessStore } from '../audit/postgres-sso-audit-history.ts';
import { createPostgresSsoUsageAuditStore } from '../audit/postgres-sso-usage-history.ts';
import {
  type ConfigurationOperation,
  createOwnedConfigurationExecutor,
} from '../configuration/owned-configuration-service.ts';
import { evaluate, type Statement } from '../policy/evaluate.ts';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import type { UsageSqlClient } from '../usage/postgres-ledger.ts';
import {
  type BuiltinManagementProviderAccountsPort,
  parseProviderAccountWriteAction,
  projectRedactedProviderAccount,
} from './builtin-management-provider-accounts.ts';
import { createPostgresAuditHistoryAccess } from './postgres-sso-audit-history.ts';
import { createPostgresUsageHistoryAccess } from './postgres-sso-usage-history.ts';
import { createPostgresTokenManagementService } from './postgres-token-management-service.ts';
import {
  InvalidTokenManagementInput,
  InvalidTokenManagementLifetime,
  TokenManagementDenied,
} from './token-management.ts';

/** Fresh, server-resolved built-in session context; never derived from request data. */
export interface BuiltinManagementActor {
  readonly id: string;
  readonly statements: readonly Statement[];
  readonly policyVersions: readonly PolicyVersion[];
}

export interface BuiltinManagementWritePorts {
  /** Separate operator-provisioned writer role; never the read-only runtime role. */
  readonly tokenWrites?: { readonly connection: MigrationConnection };
  /** Separate writer role plus the trusted approved-registry loader. */
  readonly routingWrites?: {
    readonly connection: MigrationConnection;
    readonly loadRegistry: (tx: MigrationTransaction) => Promise<unknown>;
  };
  /** Optional pluggable write-only provider accounts & encrypted credential custody port. */
  readonly providerAccounts?: BuiltinManagementProviderAccountsPort;
}

export type OperationResult =
  | { readonly kind: 'json'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'error'; readonly status: number }
  | {
      readonly kind: 'csv';
      readonly csv: string;
      readonly filename: string;
      readonly hasMore: boolean;
      readonly nextCursor: string | null;
    };

const routingWriteOperations = new Set<ConfigurationOperation>(['create', 'publish']);

function historyResult(
  result:
    | { readonly state: 'unauthenticated' | 'forbidden' | 'invalid_query' | 'unavailable' }
    | { readonly state: 'audit_unavailable' }
    | ({
        readonly state: 'ready';
        readonly hasMore: boolean;
        readonly nextCursor: string | null;
      } & (
        | { readonly format: 'json'; readonly data: readonly unknown[] }
        | { readonly format: 'csv'; readonly csv: string }
      )),
  filename: string,
): OperationResult {
  switch (result.state) {
    case 'ready':
      return result.format === 'csv'
        ? {
            kind: 'csv',
            csv: result.csv,
            filename,
            hasMore: result.hasMore,
            nextCursor: result.nextCursor,
          }
        : {
            kind: 'json',
            status: 200,
            body: {
              object: 'list',
              data: result.data,
              has_more: result.hasMore,
              next_cursor: result.nextCursor,
            },
          };
    case 'invalid_query':
      return { kind: 'error', status: 400 };
    case 'forbidden':
      return { kind: 'error', status: 403 };
    case 'unauthenticated':
      return { kind: 'error', status: 401 };
    default:
      return { kind: 'error', status: 503 };
  }
}

function withoutCredentialReferences(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCredentialReferences);
  if (typeof value !== 'object' || value === null) return value;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'credentialRef') continue;
    result[key] = withoutCredentialReferences(entry);
  }
  return result;
}

function opaque(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 256 && !value.includes('\0')
  );
}

function exactRecord(
  value: unknown,
  fields: readonly string[],
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== fields.length || fields.some((field) => !Object.hasOwn(value, field)))
    return undefined;
  return value as Record<string, unknown>;
}

/** Session-authorized adapters over existing management services.
 * Authentication, provenance and CSRF are the caller's responsibility; every adapter
 * re-evaluates IAM through its existing service and awaits its dedicated durable audit.
 */
export function createBuiltinManagementOperations(
  ports: BuiltinManagementWritePorts & {
    readonly client: UsageSqlClient;
    readonly now: () => number;
    readonly connection?: MigrationConnection;
  },
) {
  const usageAudit = ports.connection
    ? createPostgresSsoUsageAuditStore(
        createDurableAuditConnection(ports.connection, ['sso_usage_audit_events']),
        ports.now,
      )
    : undefined;
  const historyAudit = ports.connection
    ? createPostgresSsoAuditHistoryAccessStore(
        createDurableAuditConnection(ports.connection, ['sso_audit_history_access_events']),
        ports.now,
      )
    : undefined;
  const usage = usageAudit
    ? createPostgresUsageHistoryAccess({ client: ports.client, writeAudit: usageAudit.append })
    : undefined;
  const history = historyAudit
    ? createPostgresAuditHistoryAccess({ client: ports.client, writeAudit: historyAudit.append })
    : undefined;
  const unavailableRegistry = async (): Promise<unknown> => {
    throw new Error('Approved routing registry unavailable');
  };
  const configurationReader = ports.connection
    ? createOwnedConfigurationExecutor({
        connection: createDurableAuditConnection(ports.connection, ['owned_configuration_audit']),
        now: ports.now,
        loadRegistry: ports.routingWrites?.loadRegistry ?? unavailableRegistry,
      })
    : undefined;
  const configurationWriter = ports.routingWrites
    ? createOwnedConfigurationExecutor({
        connection: createDurableAuditConnection(ports.routingWrites.connection, [
          'owned_configuration_audit',
        ]),
        now: ports.now,
        loadRegistry: ports.routingWrites.loadRegistry,
        hydrateProviderCredentialsFromRegistry: true,
      })
    : undefined;
  const tokens = ports.tokenWrites
    ? createPostgresTokenManagementService({
        client: createDurableAuditConnection(ports.tokenWrites.connection, [
          'token_management_decisions',
          'proxy_credential_events',
        ]),
        now: ports.now,
      })
    : undefined;
  const context = (actor: BuiltinManagementActor) => async () => ({
    id: actor.id,
    active: true as const,
    statements: actor.statements,
    policyVersions: actor.policyVersions,
  });

  return {
    capabilities: Object.freeze({
      usage: usage !== undefined,
      audit: history !== undefined,
      routingConfiguration: configurationReader !== undefined,
      approvedRegistry: configurationReader !== undefined && ports.routingWrites !== undefined,
      tokenWrites: tokens !== undefined,
      routingWrites: configurationWriter !== undefined,
      providerAccounts: ports.providerAccounts !== undefined,
    }),
    wired(
      domain: 'usage' | 'audit' | 'configuration' | 'tokens' | 'provider-accounts',
      operation?: string,
    ): boolean {
      if (domain === 'usage') return usage !== undefined;
      if (domain === 'audit') return history !== undefined;
      if (domain === 'tokens') return tokens !== undefined;
      if (domain === 'provider-accounts') return ports.providerAccounts !== undefined;
      return routingWriteOperations.has(operation as ConfigurationOperation)
        ? configurationWriter !== undefined
        : configurationReader !== undefined;
    },
    async usage(
      actor: BuiltinManagementActor,
      requestId: string,
      search: string,
    ): Promise<OperationResult> {
      if (!usage) return { kind: 'error', status: 404 };
      return historyResult(await usage.read(context(actor), requestId, search), 'usage.csv');
    },
    async audit(
      actor: BuiltinManagementActor,
      requestId: string,
      search: string,
    ): Promise<OperationResult> {
      if (!history) return { kind: 'error', status: 404 };
      return historyResult(await history.read(context(actor), requestId, search), 'audit.csv');
    },
    async configuration(
      operation: 'read' | 'create' | 'publish',
      requestId: string,
      authenticate: (tx: MigrationTransaction) => Promise<string>,
      readInput: () => Promise<unknown>,
    ): Promise<OperationResult> {
      const executor = operation === 'read' ? configurationReader : configurationWriter;
      if (!executor) return { kind: 'error', status: 404 };
      const result = await executor.execute({ operation, requestId, authenticate, readInput });
      if (result.status >= 400) return { kind: 'error', status: result.status };
      return {
        kind: 'json',
        status: result.status,
        body: withoutCredentialReferences(result.body),
      };
    },
    async issue(actorId: string, requestId: string, input: unknown): Promise<OperationResult> {
      if (!tokens) return { kind: 'error', status: 404 };
      const body = exactRecord(input, ['principalId', 'expiresAt']);
      if (
        !body ||
        !opaque(body.principalId) ||
        typeof body.expiresAt !== 'number' ||
        !Number.isSafeInteger(body.expiresAt) ||
        body.expiresAt < 0
      )
        return { kind: 'error', status: 400 };
      try {
        const { credentialId, token } = await tokens.issue({
          authenticatedActorId: actorId,
          requestId,
          principalId: body.principalId,
          expiresAt: body.expiresAt,
        });
        return { kind: 'json', status: 201, body: { credentialId, token } };
      } catch (error) {
        if (error instanceof TokenManagementDenied) return { kind: 'error', status: 403 };
        if (
          error instanceof InvalidTokenManagementLifetime ||
          error instanceof InvalidTokenManagementInput
        )
          return { kind: 'error', status: 400 };
        return { kind: 'error', status: 503 };
      }
    },
    async revoke(actorId: string, requestId: string, input: unknown): Promise<OperationResult> {
      if (!tokens) return { kind: 'error', status: 404 };
      const body = exactRecord(input, ['credentialId']);
      if (!body || !opaque(body.credentialId)) return { kind: 'error', status: 400 };
      try {
        const revoked = await tokens.revoke({
          authenticatedActorId: actorId,
          requestId,
          credentialId: body.credentialId,
        });
        return { kind: 'json', status: 200, body: { revoked } };
      } catch (error) {
        if (error instanceof TokenManagementDenied) return { kind: 'error', status: 403 };
        if (error instanceof InvalidTokenManagementInput) return { kind: 'error', status: 400 };
        return { kind: 'error', status: 503 };
      }
    },
    authorizeProviderAccounts(actor: BuiltinManagementActor, operation: 'list' | 'write'): boolean {
      const decision = evaluate({
        principalActive: true,
        statements: actor.statements,
        action: operation === 'list' ? 'routing:ReadConfiguration' : 'routing:WriteConfiguration',
        resource: 'routing-configuration:organization',
      });
      return decision.effect === 'Allow';
    },
    async auditProviderAccountDenied(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'list' | 'write',
    ): Promise<boolean> {
      if (!ports.providerAccounts?.auditDenied) return true;
      try {
        await ports.providerAccounts.auditDenied(
          { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
          operation,
        );
        return true;
      } catch {
        return false;
      }
    },
    async listProviderAccounts(
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!ports.providerAccounts) return { kind: 'error', status: 404 };
      const decision = evaluate({
        principalActive: true,
        statements: actor.statements,
        action: 'routing:ReadConfiguration',
        resource: 'routing-configuration:organization',
      });
      if (decision.effect !== 'Allow') {
        if (ports.providerAccounts.auditDenied) {
          try {
            await ports.providerAccounts.auditDenied(
              { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
              'list',
            );
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return { kind: 'error', status: 403 };
      }
      try {
        const rows = await ports.providerAccounts.list({
          actorId: actor.id,
          requestId,
          policyVersions: actor.policyVersions,
        });
        if (!Array.isArray(rows) || rows.length > 256) return { kind: 'error', status: 503 };
        return {
          kind: 'json',
          status: 200,
          body: { object: 'list', data: rows.map(projectRedactedProviderAccount) },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async writeProviderAccount(
      actor: BuiltinManagementActor,
      requestId: string,
      input: unknown,
    ): Promise<OperationResult> {
      if (!ports.providerAccounts) return { kind: 'error', status: 404 };
      const decision = evaluate({
        principalActive: true,
        statements: actor.statements,
        action: 'routing:WriteConfiguration',
        resource: 'routing-configuration:organization',
      });
      if (decision.effect !== 'Allow') {
        if (ports.providerAccounts.auditDenied) {
          try {
            await ports.providerAccounts.auditDenied(
              { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
              'write',
            );
          } catch {
            return { kind: 'error', status: 503 };
          }
        }
        return { kind: 'error', status: 403 };
      }
      const mutation = parseProviderAccountWriteAction(input);
      if (!mutation) return { kind: 'error', status: 400 };
      try {
        const result = await ports.providerAccounts.write(
          { actorId: actor.id, requestId, policyVersions: actor.policyVersions },
          mutation,
        );
        if (result.status === 'ok') {
          return {
            kind: 'json',
            status: mutation.action === 'create' ? 201 : 200,
            body: { account: projectRedactedProviderAccount(result.account) },
          };
        }
        if (result.status === 'conflict') return { kind: 'error', status: 409 };
        if (result.status === 'not_found') return { kind: 'error', status: 404 };
        return { kind: 'error', status: 400 };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
  };
}
