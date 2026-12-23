import { randomUUID } from 'node:crypto';
import { createPostgresGatewayAuditStore } from '../audit/postgres-gateway-audit.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import { evaluate } from '../policy/evaluate.ts';
import { resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import { type ChatCompletion, createDirectChatInvoker } from '../providers/direct-chat.ts';
import {
  type HttpsRequestPort,
  type ProviderAddressResolver,
  type PublicEndpointPin,
  resolvePublicEndpoint,
  resolvePublicModelsEndpoint,
  sendPinnedJson,
} from '../providers/public-endpoint-network.ts';
import { classifyRoutingFailure } from '../routing/failure-disposition.ts';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { buildJevRequestState, isToolContinuationRequest } from '../routing/jev-request-state.ts';
import { invokeOwnedRoute } from '../routing/owned-route.ts';
import type {
  RoutingStrategy,
  StrategyCandidate,
  StrategySelectionResult,
} from '../routing/owned-strategy.ts';
import { createRoutingTraceStore, type RoutingTraceStore } from '../routing/routing-trace.ts';
import {
  createRoutingTargetStateStore,
  type RoutingTargetStateStore,
} from '../routing/target-state.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import {
  createDurableReservations,
  type ReservationHandle,
} from '../usage/durable-reservations.ts';
import { createPostgresUsageLedger } from '../usage/postgres-ledger.ts';
import {
  createConfiguredJevChoiceClient,
  type ManagementJevChoicePort,
} from './builtin-management-jev-custody.ts';
import {
  type AuthenticatedPrincipal,
  type ChatHandlerPorts,
  type ChatRequest,
  createChatHandler,
  type OwnedChatRoute,
  OwnedRequestUnsupported,
  type PublishedModel,
} from './chat-handler.ts';
import { createEncryptedProviderSecretResolver } from './encrypted-provider-secret-resolver.ts';
import { canonical, digest } from './owned-runtime-approval.ts';
import { createPostgresBuiltinJevConfigStore } from './postgres-builtin-jev-config.ts';
import { createPostgresProxyCredentialStore } from './postgres-proxy-credentials.ts';
import {
  type RegisteredModel,
  type RouterModel,
  SelfServiceError,
  type SelfServiceModels,
} from './self-service-models.ts';

type Principal = Pick<AuthenticatedPrincipal, 'id' | 'active' | 'statements'>;
interface Resolved {
  readonly router: RouterModel;
  readonly models: readonly RegisteredModel[];
  readonly fingerprint: string;
}
export interface SelfServiceRuntimePorts {
  readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  readonly models: SelfServiceModels;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
  readonly httpsRequest?: HttpsRequestPort;
  readonly resolveHost?: ProviderAddressResolver;
  readonly loadJevChoice?: (signal: AbortSignal) => Promise<ManagementJevChoicePort | undefined>;
  readonly random?: () => number;
  readonly targetStateStore?: RoutingTargetStateStore;
  readonly traceStore?: RoutingTraceStore;
  readonly jevChoice?: ManagementJevChoicePort;
}
const permitted = (principal: Principal, action: string, resource: string) =>
  evaluate({
    principalId: principal.id,
    principalActive: principal.active,
    statements: principal.statements,
    action,
    resource,
  }).effect === 'Allow';

/** Shared executor for external HTTP and session-authenticated Playground; no legacy downgrade. */
export function createSelfServiceRuntime(ports: SelfServiceRuntimePorts) {
  const { connection, models, now } = ports;
  const scopes = new WeakMap<object, { resolved: Resolved; principal: AuthenticatedPrincipal }>();
  const traces = ports.traceStore ?? createRoutingTraceStore();
  const targets = ports.targetStateStore ?? createRoutingTargetStateStore();
  const resolveSecret = createEncryptedProviderSecretResolver(connection, {
    enabled: true,
    wrappingKeyFile: ports.wrappingKeyFile,
  });
  const ledger = createPostgresUsageLedger(connection);
  const audit = createPostgresGatewayAuditStore(connection, now);
  const reservations = createDurableReservations({
    connection,
    now,
    resolveEvidence: async () => undefined,
  });
  const active = new Map<string, number>();
  const managementWindows = new Map<
    string,
    { start: number; count: number; discoveries: number }
  >();
  function admitManagement(principalId: string, discovery = false) {
    const time = now();
    for (const [id, window] of managementWindows) {
      if (time - window.start >= 60000) managementWindows.delete(id);
    }
    const window = managementWindows.get(principalId);
    if (
      (window?.count ?? 0) >= 12 ||
      (discovery && (window?.discoveries ?? 0) >= 8) ||
      (!window && managementWindows.size >= 1024)
    )
      throw new SelfServiceError(429);
    managementWindows.set(principalId, {
      start: window?.start ?? time,
      count: (window?.count ?? 0) + 1,
      discoveries: (window?.discoveries ?? 0) + (discovery ? 1 : 0),
    });
  }
  const identity = createPostgresIdentitySnapshotStore(connection);
  const credentials = createPostgresProxyCredentialStore(connection);
  async function assertPrincipal(principal: AuthenticatedPrincipal) {
    const snapshot = await identity.loadSnapshot(principal.id);
    const resolved = snapshot && resolvePolicyAttachments(snapshot);
    if (
      !snapshot?.principal.active ||
      !resolved ||
      canonical({ statements: resolved.statements, policyVersions: resolved.policyVersions }) !==
        canonical({ statements: principal.statements, policyVersions: principal.policyVersions })
    )
      throw new SelfServiceError(503);
    if (principal.credentialId !== 'management-session') {
      const credential = await credentials.findById(principal.credentialId);
      if (
        !credential ||
        credential.principalId !== principal.id ||
        credential.revokedAt !== null ||
        credential.expiresAt <= now()
      )
        throw new SelfServiceError(503);
    }
  }
  async function resolve(alias: string, principal: Principal): Promise<Resolved | undefined> {
    const all = await models.listModels();
    const configuration = await models.listRouters();
    const direct = all.find((m) => m.id === alias);
    const router =
      configuration.routers.find((r) => r.id === alias) ??
      (direct
        ? {
            id: alias,
            enabled: direct.enabled,
            strategy: 'priority' as const,
            candidates: [{ modelId: direct.id, priority: 0, weight: 1 }],
            maxAttempts: 1,
            totalTimeoutMs: direct.timeoutMs,
            sharePrompt: false,
          }
        : undefined);
    if (!router) return undefined;
    // Catalog/owned aliases introduced after registration cannot shadow either authority path.
    const legacy = await connection.query(
      'SELECT alias FROM catalog_models WHERE alias=$1 LIMIT 1',
      [alias],
    );
    const owned = await connection.query(
      'SELECT r.configuration FROM owned_configuration_publication p JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true',
      [],
    );
    if (
      legacy.rows.length ||
      owned.rows.some((r) => {
        const config = (r as { configuration: { routes?: { alias: string }[] } }).configuration;
        return config.routes?.some((route) => route.alias === alias);
      })
    )
      throw new SelfServiceError(503);
    const eligible: RegisteredModel[] = [];
    const accounts = [];
    if (router.enabled && permitted(principal, 'llm:InvokeModel', `model:${alias}`)) {
      for (const candidate of router.candidates) {
        const model = all.find((m) => m.id === candidate.modelId);
        if (
          !model?.enabled ||
          !permitted(principal, 'llm:InvokeModel', `model:${model.id}`) ||
          !permitted(principal, 'llm:UseProvider', `provider:${model.accountId}`)
        )
          continue;
        const account = await models.account(model.accountId);
        if (account) {
          eligible.push(model);
          accounts.push(account);
        }
      }
    }
    return {
      router,
      models: eligible,
      fingerprint: digest({
        router,
        models: eligible,
        accounts,
        generation: configuration.generation,
      }),
    };
  }
  async function listPublishedModels(principal?: Principal): Promise<PublishedModel[]> {
    if (!principal) return [];
    const aliases = [
      ...(await models.listModels()).map((m) => m.id),
      ...(await models.listRouters()).routers.map((r) => r.id),
    ];
    const result: PublishedModel[] = [];
    for (const alias of aliases) {
      const entry = await resolve(alias, principal);
      if (entry?.models.length)
        result.push({
          alias,
          enabled: true,
          created: 0,
          routes: [
            {
              kind: 'managed',
              candidates: entry.models.map((m) => ({
                id: m.id,
                kind: 'managed',
                providerId: m.accountId,
                upstreamModelId: m.upstreamModelId,
              })),
            },
          ],
        });
    }
    return result;
  }
  async function resolveRoute(
    alias: string,
    principal?: AuthenticatedPrincipal,
  ): Promise<OwnedChatRoute | undefined> {
    if (!principal) return undefined;
    const resolved = await resolve(alias, principal);
    if (!resolved) return undefined;
    const reference = Object.freeze({});
    scopes.set(reference, { resolved, principal: structuredClone(principal) });
    return { kind: 'owned', reference, version: `self-service/${resolved.fingerprint}` };
  }
  const invokeOwned: NonNullable<ChatHandlerPorts<ChatCompletion>['invokeOwned']> = async (
    input,
  ) => {
    const scope = scopes.get(input.route.reference);
    scopes.delete(input.route.reference);
    if (
      !scope ||
      input.request.model !== scope.resolved.router.id ||
      input.route.version !== `self-service/${scope.resolved.fingerprint}` ||
      canonical(input.principal) !== canonical(scope.principal)
    )
      throw new SelfServiceError(503);
    const { principal, requestId, request } = input;
    const { router } = scope.resolved;
    const denial = async (reason: 'no-candidates' | 'limit') => {
      await audit.append({
        principalId: principal.id,
        credentialId: principal.credentialId,
        policyVersions: principal.policyVersions,
        requestId,
        routeVersion: input.route.version,
        modelAlias: router.id,
        kind: 'owned-denied',
        reason: reason === 'limit' ? 'reservation' : reason,
      });
      return { status: 'denied' as const, reason };
    };
    if (!scope.resolved.models.length) return denial('no-candidates');
    const outputTokens =
      request.max_completion_tokens ??
      request.max_tokens ??
      Math.min(...scope.resolved.models.map((m) => m.maxOutputTokens));
    const bounded: ChatRequest = { ...request, max_tokens: outputTokens };
    // Include schema/metadata and reserve room for a longer upstream model ID and wire fields.
    const inputTokens = Buffer.byteLength(JSON.stringify(bounded)) + 512;
    const capable = scope.resolved.models.filter(
      (m) =>
        inputTokens <= m.maxInputTokens &&
        outputTokens <= m.maxOutputTokens &&
        (!(
          request.tools !== undefined ||
          request.tool_choice !== undefined ||
          request.parallel_tool_calls !== undefined ||
          request.messages.some((message) => message.role === 'tool' || 'tool_calls' in message)
        ) ||
          m.capabilities.includes('tools')),
    );
    if (request.modalities?.some((v) => v !== 'text') || !capable.length)
      throw new OwnedRequestUnsupported();
    const running = active.get(principal.id) ?? 0;
    if (running >= 4) return denial('limit');
    active.set(principal.id, running + 1);
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(router.totalTimeoutMs)]);
    let handle: ReservationHandle | undefined;
    const attempts = new Map<string, { id: string; retryable: boolean; uncertain: boolean }>();
    const completions = new Map<string, ChatCompletion>();
    let attemptNumber = 0;
    async function fresh() {
      if (signal.aborted) throw new SelfServiceError(503);
      await assertPrincipal(principal);
      if ((await resolve(router.id, principal))?.fingerprint !== scope?.resolved.fingerprint)
        throw new SelfServiceError(503);
      if (handle) await reservations.assertCurrent(handle);
    }
    try {
      await fresh();
      const strategy: RoutingStrategy | undefined =
        router.strategy === 'jev'
          ? {
              id: 'jev-research',
              select: async () => undefined,
              selectDetailed: async (
                candidates: readonly StrategyCandidate[],
              ): Promise<StrategySelectionResult> => {
                const fallback = {
                  outcome: 'error' as const,
                  choice: null,
                  fallbackStrategy: 'priority' as const,
                  fallbackReason: 'jev-error',
                };
                if (isToolContinuationRequest(request))
                  return { jevDecision: { ...fallback, outcome: 'tool-continuation' } };
                try {
                  const decisionSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
                  let client: ManagementJevChoicePort | undefined;
                  if (ports.loadJevChoice)
                    client = await waitForStreamOperation(
                      ports.loadJevChoice(decisionSignal),
                      decisionSignal,
                    );
                  else {
                    const store = createPostgresBuiltinJevConfigStore({
                      connection,
                      wrappingKeyFile: ports.wrappingKeyFile,
                      now,
                    });
                    const schema = await connection.query(
                      "SELECT to_regclass('management_jev_config') IS NOT NULL AS exists",
                      [],
                    );
                    const config = (schema.rows[0] as { exists?: boolean } | undefined)?.exists
                      ? await waitForStreamOperation(store.get(), decisionSignal)
                      : undefined;
                    if (!config) client = ports.jevChoice;
                    if (config?.enabled && config.tokenConfigured)
                      client = createConfiguredJevChoiceClient({
                        ...config,
                        resolveToken: () =>
                          connection.transaction(async (tx) => {
                            await tx.exec(
                              'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY',
                            );
                            const bound = createPostgresBuiltinJevConfigStore({
                              connection: { transaction: (callback) => callback(tx) },
                              wrappingKeyFile: ports.wrappingKeyFile,
                              now,
                            });
                            const current = await bound.get();
                            if (decisionSignal.aborted || canonical(current) !== canonical(config))
                              throw new SelfServiceError(503);
                            const token = await bound.resolveToken();
                            if (decisionSignal.aborted) throw new SelfServiceError(503);
                            return token;
                          }),
                        ...(ports.httpsRequest ? { httpsRequest: ports.httpsRequest } : {}),
                        ...(ports.resolveHost ? { resolveHost: ports.resolveHost } : {}),
                      });
                  }
                  if (!client) return { jevDecision: fallback };
                  const decision = await waitForStreamOperation(
                    client.decide({
                      route: {
                        id: router.id,
                        alias: router.id,
                        strategy: 'jev',
                        candidates: [],
                        research: { enabled: true, sharePrompt: router.sharePrompt },
                      },
                      candidates,
                      requestState: buildJevRequestState({
                        request,
                        sharePrompt: router.sharePrompt,
                      }),
                      signal: decisionSignal,
                      now,
                    }),
                    decisionSignal,
                  );
                  return {
                    ...(decision.outcome === 'selected' &&
                    decision.choice &&
                    candidates.some((c) => c.id === decision.choice)
                      ? { candidateId: decision.choice }
                      : {}),
                    jevDecision: decision,
                  };
                } catch {
                  return { jevDecision: fallback };
                }
              },
            }
          : undefined;
      const result = await invokeOwnedRoute<ChatCompletion>({
        principalId: principal.id,
        credentialId: principal.credentialId,
        policyVersions: principal.policyVersions,
        requestId,
        routeVersion: input.route.version,
        modelAlias: router.id,
        principalActive: principal.active,
        statements: principal.statements,
        routeStrategy: router.strategy,
        ...(strategy ? { strategy } : {}),
        maxAttempts: router.maxAttempts,
        totalTimeoutMs: router.totalTimeoutMs,
        traceStore: traces,
        targetStateStore: targets,
        ...(ports.random ? { random: ports.random } : {}),
        candidates: capable.map((m) => ({
          id: m.id,
          registrationId: m.accountId,
          providerId: m.accountId,
          upstreamModelId: m.upstreamModelId,
          priority: router.candidates.find((c) => c.modelId === m.id)?.priority ?? 0,
          weight: router.candidates.find((c) => c.modelId === m.id)?.weight ?? 1,
          capabilityEligible: true,
          healthy: true,
          quotaEligible: true,
          stateKey: `self-service/${digest([m.id, scope.resolved.fingerprint])}`,
        })),
        registrations: [...new Set(capable.map((m) => m.accountId))].map((id) => ({
          id,
          providerId: id,
          kind: 'direct',
        })),
        ports: {
          now,
          writeAudit: audit.append,
          reserve: async ({ candidates }) => {
            await fresh();
            const policy = await connection.query(
              'SELECT version FROM reservation_principals WHERE principal_id=$1',
              [principal.id],
            );
            if (policy.rows.length) {
              const expiresAt = now() + router.totalTimeoutMs;
              const reserved = await reservations.reserve({
                principalId: principal.id,
                credentialId: principal.credentialId,
                policyVersions: principal.policyVersions,
                principalActive: principal.active,
                statements: principal.statements,
                requestId,
                routeVersion: input.route.version,
                modelAlias: router.id,
                requestBinding: `self-service/${randomUUID()}`,
                expiresAt,
                candidates: candidates.map((c) => ({
                  id: c.id,
                  providerId: c.providerId,
                  transportProviderId: c.registrationId,
                  upstreamModelId: c.upstreamModelId,
                  liability:
                    scope.resolved.models.find((m) => m.id === c.id)?.liabilityCeilingUsd ?? '1',
                  currency: 'USD',
                  attestationId: `self-service/${c.id}`,
                  validUntil: expiresAt,
                })),
              });
              if (reserved.status !== 'admitted') return undefined;
              handle = reserved.handle;
            }
            return {
              complete: async () => {
                if (handle) await reservations.complete(handle);
              },
            };
          },
          invokeOpenRouter: async () => {
            throw new SelfServiceError(503);
          },
          beforeAttempt: async (candidate) => {
            await fresh();
            const model = scope.resolved.models.find((m) => m.id === candidate.id);
            if (!model) throw new SelfServiceError(503);
            const account = await models.account(model.accountId);
            if (!account) throw new SelfServiceError(503);
            // Persist the admin ceiling as unverified liability before decrypting or contacting upstream.
            const admitted = await connection.transaction(async (tx) => {
              // Serialize quota admission across all instances without allowing inference to edit accounts.
              await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1211))', [
                model.accountId,
              ]);
              const current = await models.account(model.accountId, tx);
              if (!current) return false;
              const tokens = ['TPD', 'TPM', 'TPM_MONTH'].includes(current.quotaUnit ?? '');
              const quotaUnits = tokens ? inputTokens + outputTokens : 1;
              if (current.quotaLimit !== null) {
                if (
                  !Number.isSafeInteger(current.quotaLimit) ||
                  current.quotaLimit < 1 ||
                  ['CREDITS', 'NEURONS_DAY'].includes(current.quotaUnit ?? '')
                )
                  return false;
                // Conservative sliding windows never grant more than a provider's reset policy.
                const windows: Record<string, number> = {
                  RPD: 86400000,
                  TPD: 86400000,
                  RPM: 60000,
                  TPM: 60000,
                  RPH: 3600000,
                  REQ_5H: 18000000,
                  TPM_MONTH: 2678400000,
                };
                const resets: Record<string, number> = {
                  midnight_utc: 86400000,
                  midnight_pt: 90000000,
                  rolling_24h: 86400000,
                  rolling_5h: 18000000,
                  rolling_1h: 3600000,
                  rolling_1m: 60000,
                  weekly_utc: 604800000,
                  monthly_utc: 2678400000,
                };
                const windowMs = Math.max(
                  windows[current.quotaUnit ?? ''] ?? 0,
                  resets[current.quotaResetPolicy ?? ''] ?? 0,
                );
                if (!windowMs) return false;
                const used = await tx.query(
                  'SELECT count(*)::text AS requests,COALESCE(sum(quota_units),0)::text AS tokens FROM self_service_attempt_liabilities WHERE provider_id=$1 AND occurred_at_ms >= $2',
                  [model.accountId, Math.max(0, now() - windowMs)],
                );
                const row = used.rows[0] as { requests: string; tokens: string };
                const units = Number(tokens ? row.tokens : row.requests);
                if (!Number.isSafeInteger(units) || units + quotaUnits > current.quotaLimit)
                  return false;
              }
              const attemptId = handle
                ? await createDurableReservations({
                    connection: { transaction: (callback) => callback(tx) },
                    now,
                    resolveEvidence: async () => undefined,
                  }).start(handle, model.id)
                : `${requestId}/managed/${attemptNumber + 1}`;
              if (attemptId !== `${requestId}/managed/${attemptNumber + 1}`)
                throw new SelfServiceError(503);
              await tx.query(
                'INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms,quota_units) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                [
                  attemptId,
                  requestId,
                  principal.id,
                  model.id,
                  model.accountId,
                  model.liabilityCeilingUsd,
                  now(),
                  inputTokens + outputTokens,
                ],
              );
              return attemptId;
            });
            if (!admitted) return { allowed: false, reason: 'quota' };
            attemptNumber++;
            attempts.set(model.id, { id: admitted, retryable: false, uncertain: false });
            return { allowed: true };
          },
          invokeDirect: async (candidate) => {
            await fresh();
            const model = scope.resolved.models.find((m) => m.id === candidate.id);
            if (!model) throw new SelfServiceError(503);
            const account = await models.account(model.accountId);
            const state = attempts.get(model.id);
            if (!account || !state) throw new SelfServiceError(503);
            let pin: PublicEndpointPin | undefined;
            let secret: string | undefined;
            const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(model.timeoutMs)]);
            const invoke = createDirectChatInvoker({
              registrations: [
                {
                  providerId: model.accountId,
                  kind: 'openai',
                  credentialRef: account.credentialRef,
                },
              ],
              timeoutMs: Math.min(model.timeoutMs, router.totalTimeoutMs),
              resolveSecret: async (reference) => {
                await fresh();
                pin = await resolvePublicEndpoint(
                  { origin: account.origin, path: `${model.basePath}/chat/completions` },
                  attemptSignal,
                  ports.resolveHost,
                );
                secret = await waitForStreamOperation(resolveSecret(reference), attemptSignal);
                await fresh();
                return secret;
              },
              fetcher: async (_url, init) => {
                if (!pin || !secret || typeof init?.body !== 'string')
                  throw new SelfServiceError(503);
                await fresh();
                const response = await sendPinnedJson(
                  pin,
                  Buffer.from(init.body),
                  secret,
                  AbortSignal.any([attemptSignal, ...(init.signal ? [init.signal] : [])]),
                  {
                    maxResponseBytes: 1048576,
                    onResponseStarted: () => {},
                    ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
                  },
                );
                return new Response(
                  [204, 205, 304].includes(response.status) ? null : Buffer.from(response.body),
                  {
                    status: response.status,
                    headers:
                      response.retryAfter === undefined
                        ? {}
                        : { 'retry-after': response.retryAfter },
                  },
                );
              },
            });
            try {
              const completion = await invoke(candidate, bounded);
              if (
                (!account.keyless && JSON.stringify(completion).includes(secret ?? '\0')) ||
                JSON.stringify(completion).includes(account.credentialRef)
              )
                throw new DirectProviderFailure('other', true, true);
              await fresh();
              completions.set(model.id, completion);
              return completion;
            } catch (error) {
              if (error instanceof DirectProviderFailure) {
                state.retryable =
                  classifyRoutingFailure({
                    category: error.category,
                    httpStatus: error.httpStatus ?? error.upstreamStatus,
                    networkError: error.networkError,
                    contentDelivered: error.contentDelivered,
                    retryAfterSeconds: error.retryAfterSeconds,
                    clientAborted: signal.aborted,
                  }).disposition === 'failover';
                state.uncertain = error.possiblyBilled;
              }
              throw error;
            } finally {
              secret = undefined;
            }
          },
          writeUsage: async (record) => {
            const attempt = attempts.get(record.selectedCandidateId ?? '');
            if (!attempt || attempt.id !== record.attemptId) throw new SelfServiceError(503);
            const completion = completions.get(record.selectedCandidateId ?? '');
            const usage = {
              ...record,
              upstreamBilledCost: null,
              ...(completion
                ? {
                    usage: {
                      status: completion.usage ? ('reported' as const) : ('missing' as const),
                      promptTokens: completion.usage?.prompt_tokens ?? null,
                      completionTokens: completion.usage?.completion_tokens ?? null,
                      totalTokens: completion.usage?.total_tokens ?? null,
                    },
                  }
                : {}),
            };
            if (handle)
              await reservations.handoff(
                principal.id,
                requestId,
                usage,
                attempt.retryable,
                attempt.uncertain,
              );
            else await ledger(usage);
          },
        },
      });
      if (result.status === 'failed' && result.reason === 'reservation-reconciliation')
        return { status: 'failed', reason: 'usage-unavailable', possiblyBilled: true };
      if (result.status === 'denied')
        return {
          status: 'denied',
          reason: result.reason === 'no-candidates' ? 'no-candidates' : 'limit',
        };
      return result;
    } finally {
      try {
        if (handle) await reservations.complete(handle);
      } finally {
        const count = (active.get(principal.id) ?? 1) - 1;
        if (count) active.set(principal.id, count);
        else active.delete(principal.id);
      }
    }
  };
  async function discover(accountId: string, basePath = '/v1', externalSignal?: AbortSignal) {
    if (!/^(?:\/[A-Za-z0-9_-]+)*$/u.test(basePath) || basePath.length > 256)
      throw new SelfServiceError(400);
    const account = await models.requireAccount(accountId);
    const signal = AbortSignal.any([
      AbortSignal.timeout(5000),
      ...(externalSignal ? [externalSignal] : []),
    ]);
    const pin = await resolvePublicModelsEndpoint(
      { origin: account.origin, basePath },
      signal,
      ports.resolveHost,
    ).catch(() => {
      throw new SelfServiceError(503, 'discovery_endpoint_unavailable');
    });
    const secret = await waitForStreamOperation(
      connection.transaction(async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
        const current = await models.account(accountId, tx);
        if (!current || canonical(current) !== canonical(account) || signal.aborted)
          throw new SelfServiceError(503);
        const bound = createEncryptedProviderSecretResolver(tx, {
          enabled: true,
          wrappingKeyFile: ports.wrappingKeyFile,
        });
        return waitForStreamOperation(bound(current.credentialRef), signal);
      }),
      signal,
    ).catch(() => {
      throw new SelfServiceError(503, 'discovery_credential_unavailable');
    });
    if (!secret) throw new SelfServiceError(503, 'discovery_credential_unavailable');
    const response = await sendPinnedJson(pin, new Uint8Array(), secret, signal, {
      maxResponseBytes: 1048576,
      onResponseStarted: () => {},
      ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
    }).catch(() => {
      throw new SelfServiceError(503, 'discovery_endpoint_unavailable');
    });
    if (response.status !== 200) throw new SelfServiceError(503, 'discovery_rejected');
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(response.body).toString('utf8'));
    } catch {
      throw new SelfServiceError(503, 'discovery_response_invalid');
    }
    const data = (parsed as { data?: unknown })?.data;
    if (!Array.isArray(data) || data.length > 4096)
      throw new SelfServiceError(503, 'discovery_response_invalid');
    return {
      object: 'list',
      data: data.map((entry: unknown) => {
        const id = (entry as { id?: unknown })?.id;
        if (
          typeof id !== 'string' ||
          !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(id) ||
          (!account.keyless && id.includes(secret)) ||
          id.includes(account.credentialRef)
        )
          throw new SelfServiceError(503, 'discovery_response_invalid');
        return { id };
      }),
    };
  }
  async function playground(
    principal: AuthenticatedPrincipal,
    body: unknown,
    signal: AbortSignal,
    requestId: string,
  ) {
    const handler = createChatHandler<ChatCompletion>({
      newRequestId: () => requestId,
      now,
      authenticate: async () => principal,
      resolveRoute,
      listPublishedModels,
      invokeOwned,
      writeAudit: audit.append,
      writeUsage: ledger,
      checkLimit: async () => false,
      resolveSecret: async () => undefined,
      invokeDirect: async () => {
        throw new SelfServiceError(503);
      },
    });
    const result = await handler(
      new Request('https://internal.invalid/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: 'Bearer internal-playground',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      }),
    );
    if (result.status !== 200)
      return { status: result.status, body: (await result.json()) as unknown };
    const response: unknown = await result.json();
    const trace = traces.get(requestId);
    return {
      status: 200,
      body: {
        response,
        trace,
        selectedModel: trace?.finalCandidateId ?? null,
        selectedProvider: trace?.finalProviderId ?? null,
        totalLatencyMs: trace?.totalDurationMs ?? 0,
        billingStatus: 'unverified',
      },
    };
  }
  return {
    listPublishedModels,
    admitManagement,
    admitDiscovery: (principalId: string) => admitManagement(principalId, true),
    resolveRoute,
    invokeOwned,
    discover,
    playground,
    owns: (route: OwnedChatRoute) => scopes.has(route.reference),
    trace: (requestId: string) => traces.get(requestId),
  };
}
export type SelfServiceRuntime = ReturnType<typeof createSelfServiceRuntime>;
