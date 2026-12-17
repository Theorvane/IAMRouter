import { createPostgresSsoAuditHistoryAccessStore } from '../audit/postgres-sso-audit-history.ts';
import { createPostgresSsoUsageAuditStore } from '../audit/postgres-sso-usage-history.ts';
import {
  type ConfigurationOperation,
  createOwnedConfigurationExecutor,
} from '../configuration/owned-configuration-service.ts';
import { createIamManagementStore, type IamStoreResult } from '../management/iam-store.ts';
import { readOverviewSummary, resolveOverviewScope } from '../management/overview-summary.ts';
import { evaluate, evaluateAnyAllowed, type Statement } from '../policy/evaluate.ts';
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
  /** Opt-in AWS IAM administration writer role for users, groups, roles, policies, and role sessions. */
  readonly iamWrites?: { readonly connection: MigrationConnection };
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
  const iam = ports.connection
    ? createIamManagementStore({
        reader: ports.connection,
        ...(ports.iamWrites ? { writer: ports.iamWrites.connection } : {}),
        now: ports.now,
      })
    : undefined;
  const iamResultToOperation = (result: IamStoreResult): OperationResult => {
    if (result.status === 'ok') {
      return { kind: 'json', status: result.httpStatus ?? 200, body: result.body };
    }
    if (result.status === 'invalid') {
      return {
        kind: 'json',
        status: 400,
        body: { error: 'invalid_request', ...(result.errors ? { details: result.errors } : {}) },
      };
    }
    if (result.status === 'denied') return { kind: 'error', status: 403 };
    if (result.status === 'not_found') return { kind: 'error', status: 404 };
    if (result.status === 'conflict') {
      return {
        kind: 'json',
        status: 409,
        body: { error: result.code ?? 'conflict' },
      };
    }
    return { kind: 'error', status: 503 };
  };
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
      iam: iam !== undefined,
      iamWrites: iam?.writesEnabled === true,
      overview: ports.connection !== undefined,
      accountSessions: true,
      passwordChange: iam?.writesEnabled === true,
    }),
    wired(
      domain:
        | 'usage'
        | 'audit'
        | 'configuration'
        | 'tokens'
        | 'provider-accounts'
        | 'iam'
        | 'iam-writes'
        | 'overview'
        | 'password-change',
      operation?: string,
    ): boolean {
      if (domain === 'usage') return usage !== undefined;
      if (domain === 'audit') return history !== undefined;
      if (domain === 'tokens') return tokens !== undefined;
      if (domain === 'provider-accounts') return ports.providerAccounts !== undefined;
      if (domain === 'iam') return iam !== undefined;
      if (domain === 'iam-writes' || domain === 'password-change')
        return iam?.writesEnabled === true;
      if (domain === 'overview') return ports.connection !== undefined;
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
        principalId: actor.id,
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
        principalId: actor.id,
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
        principalId: actor.id,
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
    authorizeOverview(actor: BuiltinManagementActor): boolean {
      if (!ports.connection) return true;
      return resolveOverviewScope(actor) !== 'none';
    },
    authorizeListTokens(actor: BuiltinManagementActor): {
      readonly allowed: boolean;
      readonly canManageAll: boolean;
    } {
      if (!ports.connection) return { allowed: true, canManageAll: false };
      const adminDecision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'iam:Manage',
        resource: 'principal:*',
      });
      if (adminDecision.effect === 'Allow') {
        return { allowed: true, canManageAll: true };
      }
      if (adminDecision.reason === 'explicit-deny') {
        return { allowed: false, canManageAll: false };
      }
      const selfDecision = evaluateAnyAllowed({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        checks: [
          { action: 'token:ManageSelf', resource: `arn:iamrouter::user/${actor.id}` },
          { action: 'token:ManageSelf', resource: `principal:${actor.id}` },
        ],
      });
      return { allowed: selfDecision.effect === 'Allow', canManageAll: false };
    },
    async auditDomainDenial(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'overview:read' | 'token:list',
    ): Promise<boolean> {
      if (!iam) return true;
      return iam.recordDomainDenial(actor, requestId, operation, actor.id);
    },
    async auditAccountEvent(
      actor: BuiltinManagementActor,
      requestId: string,
      operation: 'account:password-change' | 'account:session-revoke',
      outcome: 'allowed' | 'denied' | 'invalid',
      summary?: Record<string, unknown>,
    ): Promise<boolean> {
      if (!iam?.writesEnabled) return true;
      return iam.recordAccountAudit(actor, requestId, operation, outcome, summary);
    },
    async changeOwnPassword(input: {
      readonly actor: BuiltinManagementActor;
      readonly requestId: string;
      readonly account: string;
      readonly expectedPasswordRecord: string;
      readonly expectedRevision: string;
      readonly nextPasswordRecord: string;
      readonly nextRevision: string;
      readonly revokedOtherSessions: number;
    }): Promise<IamStoreResult> {
      if (!iam?.writesEnabled) return { status: 'not_found' };
      return iam.changeOwnPassword(input);
    },
    async overview(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const res = await readOverviewSummary(ports.client, actor, ports.now());
      if (res.status === 'ok') return { kind: 'json', status: 200, body: res.body };
      if (res.status === 'denied') {
        const audited = iam
          ? await iam.recordDomainDenial(actor, requestId, 'overview:read', actor.id)
          : true;
        return { kind: 'error', status: audited ? 403 : 503 };
      }
      return { kind: 'error', status: 503 };
    },
    async listTokens(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!ports.connection) return { kind: 'error', status: 404 };
      const adminDecision = evaluate({
        principalActive: true,
        principalId: actor.id,
        statements: actor.statements,
        action: 'iam:Manage',
        resource: 'principal:*',
      });
      let canManageAll = false;
      let canManageSelf = false;
      if (adminDecision.effect === 'Allow') {
        canManageAll = true;
        canManageSelf = true;
      } else if (adminDecision.reason !== 'explicit-deny') {
        canManageSelf =
          evaluateAnyAllowed({
            principalActive: true,
            principalId: actor.id,
            statements: actor.statements,
            checks: [
              { action: 'token:ManageSelf', resource: `arn:iamrouter::user/${actor.id}` },
              { action: 'token:ManageSelf', resource: `principal:${actor.id}` },
            ],
          }).effect === 'Allow';
      }
      if (!canManageSelf) {
        const audited = iam
          ? await iam.recordDomainDenial(actor, requestId, 'token:list', actor.id)
          : true;
        return { kind: 'error', status: audited ? 403 : 503 };
      }
      try {
        const now = ports.now();
        const res = canManageAll
          ? await ports.client.query(
              `SELECT credential_id, principal_id, created_at_ms::text, expires_at_ms::text, revoked_at_ms::text
               FROM proxy_credentials ORDER BY created_at_ms DESC LIMIT 200`,
              [],
            )
          : await ports.client.query(
              `SELECT credential_id, principal_id, created_at_ms::text, expires_at_ms::text, revoked_at_ms::text
               FROM proxy_credentials WHERE principal_id = $1 ORDER BY created_at_ms DESC LIMIT 200`,
              [actor.id],
            );
        const rows = (
          res.rows as {
            credential_id: string;
            principal_id: string;
            created_at_ms: string;
            expires_at_ms: string;
            revoked_at_ms: string | null;
          }[]
        ).map((row) => {
          const expiresAt = Number(row.expires_at_ms);
          const revokedAt = row.revoked_at_ms === null ? null : Number(row.revoked_at_ms);
          const status = revokedAt !== null ? 'revoked' : expiresAt <= now ? 'expired' : 'active';
          return {
            credentialId: row.credential_id,
            principalId: row.principal_id,
            createdAt: Number(row.created_at_ms),
            expiresAt,
            revokedAt,
            status,
          };
        });
        return {
          kind: 'json',
          status: 200,
          body: { object: 'list', scope: canManageAll ? 'all' : 'self', data: rows },
        };
      } catch {
        return { kind: 'error', status: 503 };
      }
    },
    async iamList(
      kind: 'users' | 'groups' | 'roles' | 'policies',
      actor: BuiltinManagementActor,
      requestId: string,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      const res =
        kind === 'users'
          ? await iam.listUsers(actor, requestId)
          : kind === 'groups'
            ? await iam.listGroups(actor, requestId)
            : kind === 'roles'
              ? await iam.listRoles(actor, requestId)
              : await iam.listPolicies(actor, requestId);
      return iamResultToOperation(res);
    },
    async iamWrite(
      kind: 'users' | 'groups' | 'roles' | 'policies',
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      const res =
        kind === 'users'
          ? await iam.writeUser(actor, requestId, input)
          : kind === 'groups'
            ? await iam.writeGroup(actor, requestId, input)
            : kind === 'roles'
              ? await iam.writeRole(actor, requestId, input)
              : await iam.writePolicy(actor, requestId, input);
      return iamResultToOperation(res);
    },
    async iamAssumeRole(
      actor: BuiltinManagementActor,
      authMethod: 'standard' | 'sso',
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.assumeRole(actor, authMethod, requestId, input));
    },
    async iamCatalog(actor: BuiltinManagementActor, requestId: string): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.getCatalog(actor, requestId));
    },
    async iamSimulate(
      actor: BuiltinManagementActor,
      requestId: string,
      input: Record<string, unknown>,
    ): Promise<OperationResult> {
      if (!iam) return { kind: 'error', status: 404 };
      return iamResultToOperation(await iam.simulate(actor, requestId, input));
    },
  };
}
