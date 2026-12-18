import { createHmac } from 'node:crypto';
import { createPostgresAuditHistoryReader } from '../audit/postgres-audit-history.ts';
import {
  createPostgresGatewayAuditStore,
  type GatewayAuditSqlClient,
} from '../audit/postgres-gateway-audit.ts';
import {
  attestOwnedConfiguration,
  type OwnedConfiguration,
  parseOwnedConfiguration,
  validConfigurationId,
} from '../configuration/owned-configuration.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import { evaluate } from '../policy/evaluate.ts';
import { resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import { type ChatCompletion, createDirectChatInvoker } from '../providers/direct-chat.ts';
import { createRegisteredDirectFunctionStreamInvoker } from '../providers/direct-function-stream.ts';
import { createRegisteredDirectTextStreamInvoker } from '../providers/direct-text-stream.ts';
import {
  createOpenRouterChatInvoker,
  OpenRouterChatFailure,
} from '../providers/openrouter-chat.ts';
import { createOpenRouterFunctionStreamInvoker } from '../providers/openrouter-function-stream.ts';
import { createOpenRouterTextStreamInvoker } from '../providers/openrouter-stream.ts';
import type { HealthDestination, HealthEvidence } from '../routing/automatic-health.ts';
import { classifyRoutingFailure } from '../routing/failure-disposition.ts';
import {
  DirectProviderFailure,
  type JevManagedRouteResult,
} from '../routing/invoke-jev-managed-route.ts';
import { buildJevRequestState, isToolContinuationRequest } from '../routing/jev-request-state.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../routing/owned-route.ts';
import { createJevStrategy } from '../routing/owned-strategy.ts';
import type { RoutingTraceStore } from '../routing/routing-trace.ts';
import {
  createSanhouseTransport,
  decodeSanhouseResearchChoice,
  decodeSanhouseResearchDecision,
} from '../routing/sanhouse-choice.ts';
import type { RoutingTargetStateStore } from '../routing/target-state.ts';
import type { MigrationConnection } from '../storage/postgres-migrations.ts';
import { createControlledHttpStreamResponse } from '../streaming/delegated-http-stream.ts';
import { createFunctionStreamDelivery } from '../streaming/function-stream-delivery.ts';
import type { ManagedTextStreamInput } from '../streaming/invoke-managed-text-stream.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import {
  createDurableReservations,
  type SettlementEvidence,
} from '../usage/durable-reservations.ts';
import { createPostgresUsageLedger } from '../usage/postgres-ledger.ts';
import { createPostgresUsageReader } from '../usage/postgres-reader.ts';
import { buildUsageRecord } from '../usage/record-usage.ts';
import { createAttachmentAuthenticator } from './attachment-authenticator.ts';
import {
  type AuthenticatedPrincipal,
  type ChatRequest,
  createChatHandler,
  type OwnedChatRoute,
  OwnedRequestUnsupported,
} from './chat-handler.ts';
import {
  createEncryptedProviderSecretResolver,
  type EncryptedProviderSecretConfig,
} from './encrypted-provider-secret-resolver.ts';
import {
  canonical,
  clock,
  digest,
  healthy,
  OwnedRuntimeUnavailable,
  ownedHealthDestination,
  parseRuntimeApproval,
  type RuntimeApproval,
  type RuntimeEntry,
} from './owned-runtime-approval.ts';
import { createPostgresProxyCredentialStore } from './postgres-proxy-credentials.ts';
import { createProxyTokenService } from './proxy-tokens.ts';

export { ownedHealthDestination } from './owned-runtime-approval.ts';

export interface PostgresOwnedChatHandlerPorts {
  readonly connection: MigrationConnection & GatewayAuditSqlClient;
  readonly now: () => number;
  readonly newRequestId: () => string;
  /** Administrator-controlled atomic source, selected only by authenticated server identity. */
  readonly loadRuntimeApproval: (principalId: string) => Promise<unknown>;
  readonly readHealth: (destination: HealthDestination) => HealthEvidence | Promise<HealthEvidence>;
  readonly bindingKey: { readonly id: string; readonly key: Uint8Array };
  readonly resolveSecret: (reference: string) => Promise<string | undefined>;
  /** Explicit opt-in for just-in-time AES-256-GCM PostgreSQL provider key decryption. */
  readonly encryptedProviderStorage?: EncryptedProviderSecretConfig;
  readonly resolveEvidence: (id: string) => Promise<SettlementEvidence | undefined>;
  readonly fetcher?: typeof fetch;
  /** Explicit research opt-in required before homeserver Jev transport can execute. */
  readonly jevEnvironment?: 'research' | 'production';
  readonly jevFetcher?: typeof fetch;
  readonly jevTimeoutMs?: number;
  readonly targetStateStore?: RoutingTargetStateStore;
  readonly traceStore?: RoutingTraceStore;
}
type Candidate = OwnedConfiguration['routes'][number]['candidates'][number];
type Provider = OwnedConfiguration['providers'][number];
interface Destination {
  readonly candidate: Candidate;
  readonly provider: Provider;
  readonly entry: RuntimeEntry;
  readonly health: HealthDestination;
}
interface Snapshot {
  readonly configuration: OwnedConfiguration;
  readonly revision: number;
  readonly generation: number;
  readonly created: number;
  readonly approval: RuntimeApproval;
  readonly fingerprint: string;
  readonly version: string;
}
interface RouteScope {
  readonly snapshot: Snapshot;
  readonly route: OwnedConfiguration['routes'][number];
  readonly principal: AuthenticatedPrincipal;
  readonly destinations: readonly Destination[];
}
const origins = {
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  google: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai',
};
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new OwnedRuntimeUnavailable();
  return value as Record<string, unknown>;
}
function number(value: unknown): number {
  const n = typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
    throw new OwnedRuntimeUnavailable();
  return n;
}
function permitted(principal: AuthenticatedPrincipal, action: string, resource: string): boolean {
  return (
    evaluate({
      principalActive: principal.active,
      principalId: principal.id,
      statements: principal.statements,
      action,
      resource,
    }).effect === 'Allow'
  );
}
function boundedRequest(
  request: ChatRequest,
  destinations: readonly Destination[],
  stream = false,
): { request: ChatRequest; destinations: readonly Destination[] } {
  const functions = functionRequest(request);
  if (
    Object.keys(request).some(
      (key) =>
        ![
          'model',
          'messages',
          'max_tokens',
          'max_completion_tokens',
          'n',
          ...(functions ? ['tools', 'tool_choice', 'parallel_tool_calls'] : []),
          ...(stream ? ['stream', 'stream_options'] : []),
        ].includes(key),
    ) ||
    request.messages.some(
      (message) =>
        !['system', 'user', 'assistant', ...(functions ? ['tool'] : [])].includes(message.role) ||
        (typeof message.content !== 'string' &&
          !(functions && message.role === 'assistant' && message.content === null)) ||
        Object.keys(message).some(
          (key) =>
            !['role', 'content', ...(functions ? ['tool_calls', 'tool_call_id'] : [])].includes(
              key,
            ),
        ),
    )
  )
    throw new OwnedRequestUnsupported();
  const output =
    request.max_tokens ??
    request.max_completion_tokens ??
    Math.min(...destinations.map((d) => d.entry.defaultOutputTokens));
  if (!Number.isSafeInteger(output) || output <= 0) throw new OwnedRequestUnsupported();
  const captured: ChatRequest = structuredClone({ ...request, max_tokens: output });
  const bytes = Buffer.byteLength(canonical(captured));
  const eligible = destinations.filter(
    (d) =>
      d.entry.capability ===
        (functions
          ? stream
            ? 'function-stream-v1'
            : 'nonstream-function-v1'
          : stream
            ? 'text-stream-v1'
            : 'nonstream-text-v1') &&
      output <= d.entry.maxOutputTokens &&
      bytes <= d.entry.maxInputBytes &&
      captured.messages.length <= d.entry.maxMessages,
  );
  if (!eligible.length) throw new OwnedRequestUnsupported();
  return { request: captured, destinations: eligible };
}

function functionRequest(request: ChatRequest): boolean {
  return (
    request.tools !== undefined ||
    request.tool_choice !== undefined ||
    request.parallel_tool_calls !== undefined ||
    request.messages.some((message) => message.role === 'tool' || 'tool_calls' in message)
  );
}

/** Explicit opt-in only. Caller owns the migrated autocommit/transaction connection and provisioning. */
export function createPostgresOwnedChatHandler(
  ports: PostgresOwnedChatHandlerPorts,
): (request: Request) => Promise<Response> {
  const {
    connection,
    now,
    newRequestId,
    loadRuntimeApproval,
    readHealth,
    resolveSecret: configuredResolveSecret,
    encryptedProviderStorage,
    resolveEvidence,
    targetStateStore,
    traceStore,
  } = ports;
  const resolveSecret =
    encryptedProviderStorage?.enabled === true
      ? createEncryptedProviderSecretResolver(connection, {
          ...encryptedProviderStorage,
          fallbackResolver: encryptedProviderStorage.fallbackResolver ?? configuredResolveSecret,
        })
      : configuredResolveSecret;
  const fetcher = ports.fetcher ?? fetch;
  const jevEnvironment = ports.jevEnvironment ?? 'production';
  const jevFetcher = ports.jevFetcher ?? fetcher;
  const jevTimeoutMs = ports.jevTimeoutMs;
  if (
    (jevEnvironment !== 'research' && jevEnvironment !== 'production') ||
    (jevTimeoutMs !== undefined &&
      (!Number.isSafeInteger(jevTimeoutMs) || jevTimeoutMs < 1 || jevTimeoutMs > 3000)) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(ports.bindingKey.id) ||
    !(ports.bindingKey.key instanceof Uint8Array) ||
    ports.bindingKey.key.length < 32 ||
    ports.bindingKey.key.length > 4096
  )
    throw new OwnedRuntimeUnavailable();
  const keyId = ports.bindingKey.id,
    key = Buffer.from(ports.bindingKey.key);
  const audit = createPostgresGatewayAuditStore(connection, now);
  const reservations = createDurableReservations({ connection, now, resolveEvidence });
  const scopes = new WeakMap<object, RouteScope>();
  async function snapshot(principal: AuthenticatedPrincipal): Promise<Snapshot | undefined> {
    try {
      const { rows } = await connection.query(
        `SELECT p.revision_id::text,p.generation::text,r.schema_version,r.configuration,r.registry_version,r.created_at_ms::text
        FROM owned_configuration_publication p LEFT JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true`,
        [],
      );
      if (rows.length !== 1) throw new OwnedRuntimeUnavailable();
      const row = record(rows[0]);
      if (row.revision_id === null) return undefined;
      if (row.schema_version !== 1 || !validConfigurationId(row.registry_version))
        throw new OwnedRuntimeUnavailable();
      const configuration = parseOwnedConfiguration(row.configuration);
      const approval = parseRuntimeApproval(await loadRuntimeApproval(principal.id), clock(now));
      const registryVersion = attestOwnedConfiguration(configuration, approval.registry);
      const revision = number(row.revision_id),
        generation = number(row.generation),
        created = number(row.created_at_ms);
      if (revision < 1 || generation > Number.MAX_SAFE_INTEGER - 1)
        throw new OwnedRuntimeUnavailable();
      for (const route of configuration.routes)
        for (const candidate of route.candidates) {
          const provider = configuration.providers.find(
            (p) => p.id === candidate.transportProviderId,
          );
          const entry = approval.entries.find(
            (e) => e.alias === route.alias && e.candidateId === candidate.id,
          );
          if (
            !provider ||
            !entry ||
            provider.origin !== origins[provider.kind] ||
            entry.origin !== provider.origin ||
            entry.registryVersion !== registryVersion ||
            ['transportProviderId', 'providerId', 'upstreamModelId', 'providerSlug'].some(
              (field) => record(entry)[field] !== record(candidate)[field],
            )
          )
            throw new OwnedRuntimeUnavailable();
        }
      const fingerprint = digest({
        configuration,
        approval,
        revision,
        generation,
        created,
        registryVersion,
        recordedRegistryVersion: row.registry_version,
      });
      return {
        configuration,
        approval,
        revision,
        generation,
        created,
        fingerprint,
        version: `owned/v1/${revision}/${generation}/${fingerprint}`,
      };
    } catch {
      throw new OwnedRuntimeUnavailable();
    }
  }
  async function destinations(
    snapshot: Snapshot,
    route: OwnedConfiguration['routes'][number],
    principal: AuthenticatedPrincipal,
  ): Promise<Destination[]> {
    if (!permitted(principal, 'llm:InvokeModel', `model:${route.alias}`)) return [];
    const result: Destination[] = [];
    for (const candidate of route.candidates) {
      if (
        !permitted(principal, 'llm:UseProvider', `provider:${candidate.providerId}`) ||
        !permitted(principal, 'llm:UseProvider', `provider:${candidate.transportProviderId}`)
      )
        continue;
      const provider = snapshot.configuration.providers.find(
        (p) => p.id === candidate.transportProviderId,
      );
      const entry = snapshot.approval.entries.find(
        (e) => e.alias === route.alias && e.candidateId === candidate.id,
      );
      if (!provider || !entry) throw new OwnedRuntimeUnavailable();
      const health = ownedHealthDestination(route.alias, candidate, provider.origin);
      try {
        if (!healthy(await readHealth(health), health, snapshot.approval, clock(now))) continue;
      } catch {
        continue;
      }
      result.push({ candidate, provider, entry, health });
    }
    return result;
  }
  async function resolveRoute(
    alias: string,
    input?: AuthenticatedPrincipal,
  ): Promise<OwnedChatRoute | undefined> {
    if (!input) throw new OwnedRuntimeUnavailable();
    const principal = structuredClone(input);
    const current = await snapshot(principal);
    const route = current?.configuration.routes.find((r) => r.alias === alias);
    if (!current || !route) return undefined;
    const reference = Object.freeze({});
    scopes.set(reference, {
      snapshot: current,
      route,
      principal,
      destinations: await destinations(current, route, principal),
    });
    return Object.freeze({ kind: 'owned', version: current.version, reference });
  }
  async function invokeOwned(input: {
    readonly route: OwnedChatRoute;
    readonly principal: AuthenticatedPrincipal;
    readonly requestId: string;
    readonly request: ChatRequest;
    readonly signal: AbortSignal;
    readonly onFrame?: ManagedTextStreamInput['onFrame'];
    readonly onStreamComplete?: () => void;
  }): Promise<
    JevManagedRouteResult<ChatCompletion> & { readonly finalFrames?: readonly string[] }
  > {
    const scope = scopes.get(input.route.reference);
    scopes.delete(input.route.reference);
    if (
      !scope ||
      scope.snapshot.version !== input.route.version ||
      scope.route.alias !== input.request.model ||
      canonical(scope.principal) !== canonical(input.principal)
    )
      throw new OwnedRuntimeUnavailable();
    const principal = scope.principal,
      requestId = input.requestId,
      signal = input.signal;
    const base = {
      principalId: principal.id,
      credentialId: principal.credentialId,
      policyVersions: principal.policyVersions,
      requestId,
      modelAlias: scope.route.alias,
      routeVersion: scope.snapshot.version,
    };
    if (!scope.destinations.length) {
      await audit.append({ ...base, kind: 'owned-denied', reason: 'no-candidates' });
      return { status: 'denied', reason: 'no-candidates' };
    }
    const bounded = boundedRequest(input.request, scope.destinations, !!input.onFrame);
    const selected = bounded.destinations,
      approval = scope.snapshot.approval;
    const request = bounded.request;
    const functions = functionRequest(request);
    const delivery = input.onFrame
      ? createFunctionStreamDelivery({ modelAlias: request.model, signal, onFrame: input.onFrame })
      : undefined;
    let streamCompletion: Awaited<ReturnType<NonNullable<typeof delivery>['invoke']>> | undefined;
    const expiresAt = Math.min(
      clock(now) + approval.executionLeaseMs,
      approval.validUntil,
      ...selected.map((d) => d.entry.validUntil),
    );
    if (!Number.isSafeInteger(expiresAt) || signal.aborted) throw new OwnedRuntimeUnavailable();
    const requestBinding = `hmac-sha256/v1/${keyId}/${createHmac('sha256', key)
      .update(
        canonical({
          requestId,
          principal,
          request,
          fingerprint: scope.snapshot.fingerprint,
          candidates: selected.map((d) => d.candidate),
        }),
      )
      .digest('hex')}`;
    const admission = await reservations.reserve({
      ...base,
      principalActive: principal.active,
      statements: principal.statements,
      expectedPolicyVersion: approval.limitPolicyVersion,
      requestBinding,
      expiresAt,
      candidates: selected.map((d) => ({
        id: d.candidate.id,
        providerId: d.candidate.providerId,
        transportProviderId: d.candidate.transportProviderId,
        upstreamModelId: d.candidate.upstreamModelId,
        liability: d.entry.liability,
        currency: d.entry.currency,
        attestationId: d.entry.attestationId,
        validUntil: d.entry.validUntil,
      })),
    });
    if (admission.status !== 'admitted') {
      await audit.append({ ...base, kind: 'owned-denied', reason: 'reservation' });
      if (admission.status === 'existing') throw new OwnedRuntimeUnavailable();
      return { status: 'denied', reason: 'limit' };
    }
    const handle = admission.handle;
    let successfulDestination: Destination | undefined;
    let completion: Promise<void> | undefined;
    const complete = (outcome?: { readonly status: string }) => {
      completion ??= (async () => {
        if (outcome?.status === 'invoked') {
          if (!successfulDestination) throw new OwnedRuntimeUnavailable();
          await fresh(successfulDestination);
          await reservations.completeActive(handle);
        } else await reservations.complete(handle);
      })();
      return completion;
    };
    let attemptNumber = 0,
      authorityFailure = false;
    const attempts = new Map<
      string,
      { id: string; uncertain: boolean; retryable: boolean; allowUncertainFailover: boolean }
    >();
    async function fresh(destination: Destination): Promise<void> {
      try {
        if (signal.aborted) throw new OwnedRuntimeUnavailable();
        await currentPrincipal(principal);
        const current = await snapshot(principal);
        if (
          !current ||
          current.fingerprint !== scope?.snapshot.fingerprint ||
          !healthy(await readHealth(destination.health), destination.health, approval, clock(now))
        )
          throw new OwnedRuntimeUnavailable();
        await reservations.assertCurrent(handle);
        await currentPrincipal(principal);
        if (signal.aborted || clock(now) >= expiresAt || clock(now) >= destination.entry.validUntil)
          throw new OwnedRuntimeUnavailable();
      } catch {
        authorityFailure = true;
        throw new OwnedRuntimeUnavailable();
      }
    }
    async function invoke(destination: Destination): Promise<ChatCompletion> {
      await fresh(destination);
      const id = await reservations.start(handle, destination.candidate.id);
      if (id !== `${requestId}/managed/${++attemptNumber}`) throw new OwnedRuntimeUnavailable();
      const state = { id, uncertain: false, retryable: false, allowUncertainFailover: false };
      attempts.set(destination.candidate.id, state);
      let contacted = false;
      const timeout = AbortSignal.timeout(
        Math.max(1, Math.min(approval.providerTimeoutMs, expiresAt - clock(now))),
      );
      const cancellation = AbortSignal.any([signal, timeout]);
      const upstream = {
        timeoutMs: approval.providerTimeoutMs,
        resolveSecret: async (reference: string) => {
          if (reference !== destination.provider.credentialRef) throw new OwnedRuntimeUnavailable();
          let value: string | undefined;
          try {
            value = await waitForStreamOperation(resolveSecret(reference), cancellation);
          } catch (error) {
            if (!cancellation.aborted) authorityFailure = true;
            throw error;
          }
          if (
            !cancellation.aborted &&
            (typeof value !== 'string' || value.length === 0 || /[\p{Cc}]/u.test(value))
          ) {
            authorityFailure = true;
            throw new OwnedRuntimeUnavailable();
          }
          if (cancellation.aborted) throw new OwnedRuntimeUnavailable();
          await fresh(destination);
          return value;
        },
        fetcher: async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          await fresh(destination);
          if (cancellation.aborted) throw new OwnedRuntimeUnavailable();
          contacted = true;
          const combined = init?.signal
            ? AbortSignal.any([cancellation, init.signal])
            : cancellation;
          return waitForStreamOperation(
            fetcher(url, { ...init, signal: combined }),
            combined,
            (late) => {
              void late.body?.cancel().catch(() => {});
            },
          );
        },
      };
      try {
        if (delivery) {
          streamCompletion = await delivery.invoke((onDelta) =>
            destination.provider.kind === 'openrouter'
              ? (functions
                  ? createOpenRouterFunctionStreamInvoker
                  : createOpenRouterTextStreamInvoker)({
                  ...upstream,
                  credentialRef: destination.provider.credentialRef,
                })(
                  {
                    upstreamModelId: destination.candidate.upstreamModelId,
                    authorizedProviderSlugs: [destination.candidate.providerSlug ?? ''],
                  },
                  request,
                  onDelta,
                  cancellation,
                )
              : (functions
                  ? createRegisteredDirectFunctionStreamInvoker
                  : createRegisteredDirectTextStreamInvoker)({
                  ...upstream,
                  registrations: [
                    {
                      providerId: destination.provider.id,
                      kind: destination.provider.kind,
                      credentialRef: destination.provider.credentialRef,
                      maxOutputTokens: destination.entry.maxOutputTokens,
                    },
                  ],
                })(
                  {
                    id: destination.candidate.id,
                    kind: 'managed',
                    providerId: destination.candidate.providerId,
                    upstreamModelId: destination.candidate.upstreamModelId,
                  },
                  request,
                  onDelta,
                  cancellation,
                ),
          );
          input.onStreamComplete?.();
          successfulDestination = destination;
          return {
            id: streamCompletion.id,
            object: 'chat.completion',
            created: 0,
            model: streamCompletion.model,
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: null },
                finish_reason: streamCompletion.finishReason,
              },
            ],
            ...(streamCompletion.usage === undefined ? {} : { usage: streamCompletion.usage }),
          };
        }
        const operation =
          destination.provider.kind === 'openrouter'
            ? createOpenRouterChatInvoker({
                ...upstream,
                credentialRef: destination.provider.credentialRef,
              })(
                {
                  upstreamModelId: destination.candidate.upstreamModelId,
                  authorizedProviderSlugs: [destination.candidate.providerSlug ?? ''],
                },
                request,
              )
            : createDirectChatInvoker({
                ...upstream,
                registrations: [
                  {
                    providerId: destination.provider.id,
                    kind: destination.provider.kind,
                    credentialRef: destination.provider.credentialRef,
                    maxOutputTokens: destination.entry.maxOutputTokens,
                  },
                ],
              })(
                {
                  id: destination.candidate.id,
                  kind: 'managed',
                  providerId: destination.candidate.providerId,
                  upstreamModelId: destination.candidate.upstreamModelId,
                },
                request,
              );
        const response = await waitForStreamOperation(operation, cancellation);
        successfulDestination = destination;
        return response;
      } catch (error) {
        const typed =
          error instanceof DirectProviderFailure || error instanceof OpenRouterChatFailure
            ? error
            : undefined;
        const rawHttpStatus = typed?.httpStatus ?? typed?.upstreamStatus;
        const contentDelivered = contacted ? (typed?.contentDelivered ?? !typed) : false;
        const inferredCategory: 'rate-limit' | 'server-error' | 'timeout' | 'other' =
          typed?.category === 'rate-limit' ||
          typed?.category === 'server-error' ||
          typed?.category === 'timeout'
            ? typed.category
            : timeout.aborted && !signal.aborted
              ? 'timeout'
              : 'other';
        const classification = classifyRoutingFailure({
          category: inferredCategory,
          httpStatus: rawHttpStatus,
          contentDelivered,
          retryAfterSeconds: typed?.retryAfterSeconds,
          clientAborted: signal.aborted,
          networkError: typed?.networkError === true,
        });
        const clearHttpError =
          rawHttpStatus !== undefined && !contentDelivered && !signal.aborted && !authorityFailure;
        state.uncertain =
          !clearHttpError && contacted && (typed?.possiblyBilled !== false || cancellation.aborted);
        state.retryable =
          !signal.aborted && !authorityFailure && classification.disposition === 'failover';
        state.allowUncertainFailover = state.uncertain && state.retryable;
        const possiblyBilled =
          rawHttpStatus === 429 && !contentDelivered
            ? false
            : state.uncertain || (typed?.possiblyBilled ?? contacted);
        const category = state.retryable
          ? inferredCategory === 'other'
            ? classification.cause === 'network'
              ? 'other'
              : 'timeout'
            : inferredCategory
          : typed?.responseStarted &&
              (typed.category === 'rate-limit' ||
                typed.category === 'server-error' ||
                typed.category === 'timeout')
            ? typed.category
            : 'other';
        throw new DirectProviderFailure(
          category,
          typed?.responseStarted ?? contacted,
          possiblyBilled,
          typed?.retryAfterSeconds,
          rawHttpStatus,
          contentDelivered,
          state.retryable && classification.cause === 'network',
        );
      }
    }
    try {
      const candidates: OwnedCandidate[] = selected.map((d) => ({
        id: d.candidate.id,
        registrationId: d.provider.id,
        providerId: d.candidate.providerId,
        upstreamModelId: d.candidate.upstreamModelId,
        priority: d.candidate.priority,
        ...(d.candidate.weight === undefined ? {} : { weight: d.candidate.weight }),
        capabilityEligible: true,
        healthy: true,
        quotaEligible: true,
        ...(d.candidate.providerSlug === null ? {} : { providerSlug: d.candidate.providerSlug }),
        ...(d.candidate.description === undefined ? {} : { description: d.candidate.description }),
      }));
      const jevCredentialRef = scope.route.research.credentialRef;
      const isJevRoute = scope.route.strategy === 'jev-research' || scope.route.strategy === 'jev';
      const effectiveJevTimeout = scope.route.research.timeoutMs ?? jevTimeoutMs;
      const strategy = isJevRoute
        ? createJevStrategy({
            enabled: scope.route.research.enabled,
            environment: jevEnvironment,
            sharePrompt: scope.route.research.sharePrompt,
            ...(scope.route.research.question === undefined
              ? {}
              : { question: scope.route.research.question }),
            ...(scope.route.research.onUndecided === undefined
              ? {}
              : { fallbackStrategy: scope.route.research.onUndecided }),
            now,
            resolveRequestState: () =>
              buildJevRequestState({
                request,
                sharePrompt:
                  scope.route.research.sharePrompt && !isToolContinuationRequest(request),
              }),
            ...(effectiveJevTimeout === undefined ? {} : { timeoutMs: effectiveJevTimeout }),
            fetchDecision: (() => {
              const transport = createSanhouseTransport({
                credentialRef: jevCredentialRef ?? '',
                resolveSecret: async (reference) => {
                  if (!jevCredentialRef || reference !== jevCredentialRef) return undefined;
                  return resolveSecret(reference);
                },
                fetcher: jevFetcher,
              });
              return (jevRequest, strategySignal) =>
                transport(jevRequest, AbortSignal.any([signal, strategySignal]));
            })(),
            decode: (response, options) =>
              decodeSanhouseResearchChoice(response, options, {
                ...(scope.route.research.minProbability === undefined
                  ? {}
                  : { minProbability: scope.route.research.minProbability }),
                ...(scope.route.research.minMargin === undefined
                  ? {}
                  : { minMargin: scope.route.research.minMargin }),
              }),
            decodeDecision: (response, options) =>
              decodeSanhouseResearchDecision(response, options, {
                ...(scope.route.research.minProbability === undefined
                  ? {}
                  : { minProbability: scope.route.research.minProbability }),
                ...(scope.route.research.minMargin === undefined
                  ? {}
                  : { minMargin: scope.route.research.minMargin }),
                ...(scope.route.research.onUndecided === undefined
                  ? {}
                  : { fallbackStrategy: scope.route.research.onUndecided }),
              }),
          })
        : undefined;
      const admittedCandidateIds = new Set(candidates.map((c) => c.id));
      const result = await invokeOwnedRoute<ChatCompletion>({
        ...base,
        principalActive: principal.active,
        statements: principal.statements,
        candidates,
        routeStrategy: scope.route.strategy,
        ...(scope.route.research.onUndecided === undefined
          ? {}
          : { jevFallbackStrategy: scope.route.research.onUndecided }),
        ...(scope.route.policy?.maxAttempts === undefined
          ? {}
          : { maxAttempts: scope.route.policy.maxAttempts }),
        ...(scope.route.policy?.totalTimeoutMs === undefined
          ? {}
          : { totalTimeoutMs: scope.route.policy.totalTimeoutMs }),
        ...(targetStateStore === undefined ? {} : { targetStateStore }),
        ...(traceStore === undefined ? {} : { traceStore }),
        ...(strategy === undefined ? {} : { strategy }),
        registrations: scope.snapshot.configuration.providers.map((p) =>
          p.kind === 'openrouter'
            ? { id: p.id, providerId: p.id, kind: 'openrouter', credentialRef: p.credentialRef }
            : { id: p.id, providerId: p.id, kind: 'direct' },
        ),
        ports: {
          now,
          writeAudit: audit.append,
          reserve: async (reservation) => {
            if (
              reservation.requestId !== requestId ||
              reservation.principalId !== principal.id ||
              reservation.candidates.length === 0 ||
              reservation.candidates.some((c) => !admittedCandidateIds.has(c.id))
            )
              throw new OwnedRuntimeUnavailable();
            return { complete };
          },
          invokeDirect: async (candidate) => {
            const d = selected.find((entry) => entry.candidate.id === candidate.id);
            if (!d || d.provider.kind === 'openrouter') throw new OwnedRuntimeUnavailable();
            return invoke(d);
          },
          invokeOpenRouter: async (reference, attempt, candidateId) => {
            const d = selected.find((entry) => entry.candidate.id === candidateId);
            if (
              d?.provider.kind !== 'openrouter' ||
              reference !== d.provider.credentialRef ||
              attempt.upstreamModelId !== d.candidate.upstreamModelId ||
              canonical(attempt.authorizedProviderSlugs) !== canonical([d.candidate.providerSlug])
            )
              throw new OwnedRuntimeUnavailable();
            return invoke(d);
          },
          writeUsage: async (usage) => {
            const state = attempts.get(usage.selectedCandidateId ?? '');
            if (!state || state.id !== usage.attemptId) throw new OwnedRuntimeUnavailable();
            const record = state.uncertain
              ? buildUsageRecord({
                  ...base,
                  attemptId: usage.attemptId,
                  routeKind: 'managed',
                  upstreamModelId: usage.upstreamModelId,
                  selectedCandidateId: usage.selectedCandidateId,
                  occurredAt: usage.occurredAt,
                  latencyMs: null,
                  outcome: 'unknown',
                  possiblyBilled: true,
                  possibleDuplicate: usage.possibleDuplicate,
                })
              : usage;
            await reservations.handoff(
              principal.id,
              requestId,
              record,
              state.retryable,
              state.allowUncertainFailover,
            );
          },
        },
      });
      if (authorityFailure) throw new OwnedRuntimeUnavailable();
      if (
        result.status === 'denied' &&
        (result.reason === 'configuration' || result.reason === 'reservation')
      )
        throw new OwnedRuntimeUnavailable();
      if (result.status === 'failed' && result.reason === 'reservation-reconciliation')
        return {
          status: 'failed',
          reason: 'usage-unavailable',
          possiblyBilled: result.possiblyBilled,
        };
      if (result.status === 'invoked' && delivery && streamCompletion)
        return { ...result, finalFrames: delivery.finalFrames(streamCompletion) };
      return result as JevManagedRouteResult<ChatCompletion>;
    } finally {
      if (!completion) await complete();
    }
  }
  const credentials = createPostgresProxyCredentialStore(connection);
  const tokens = createProxyTokenService({ store: credentials, now });
  const identity = createPostgresIdentitySnapshotStore(connection);
  async function currentPrincipal(principal: AuthenticatedPrincipal): Promise<void> {
    const credential = await credentials.findById(principal.credentialId);
    const current = await identity.loadSnapshot(principal.id);
    const resolved = current && resolvePolicyAttachments(current);
    if (
      !credential ||
      credential.credentialId !== principal.credentialId ||
      credential.principalId !== principal.id ||
      credential.revokedAt !== null ||
      clock(now) >= credential.expiresAt ||
      current?.principal.id !== principal.id ||
      !resolved ||
      canonical({
        id: principal.id,
        active: true,
        credentialId: credential.credentialId,
        statements: resolved.statements,
        policyVersions: resolved.policyVersions,
      }) !== canonical(principal)
    )
      throw new OwnedRuntimeUnavailable();
  }
  const invokeOwnedStream: NonNullable<
    import('./chat-handler.ts').ChatHandlerPorts<ChatCompletion>['invokeOwnedTextStream']
  > = async (input) => {
    const scope = scopes.get(input.route.reference);
    if (!scope) throw new OwnedRuntimeUnavailable();
    if (scope.destinations.length) boundedRequest(input.request, scope.destinations, true);
    let upstreamCompleted = false;
    return createControlledHttpStreamResponse(
      {
        ...input,
        principalId: input.principal.id,
        credentialId: input.principal.credentialId,
        policyVersions: input.principal.policyVersions,
        routeVersion: input.route.version,
        modelAlias: input.request.model,
        isUpstreamCompleted: () => upstreamCompleted,
        ports: { writeAudit: audit.append },
      },
      async ({ signal, onFrame }) => {
        const result = await invokeOwned({
          ...input,
          signal,
          onFrame,
          onStreamComplete: () => {
            upstreamCompleted = true;
          },
        });
        if (result.status !== 'invoked') return result;
        if (!result.finalFrames) throw new OwnedRuntimeUnavailable();
        return { status: 'invoked', finalFrames: result.finalFrames };
      },
    );
  };
  return createChatHandler<ChatCompletion>({
    newRequestId,
    now,
    authenticate: createAttachmentAuthenticator({
      verifyCredential: tokens.verifyCredential,
      loadSnapshot: identity.loadSnapshot,
    }),
    resolveRoute,
    invokeOwned,
    invokeOwnedTextStream: invokeOwnedStream,
    invokeOwnedFunctionStream: invokeOwnedStream,
    listPublishedModels: async (input) => {
      if (!input) throw new OwnedRuntimeUnavailable();
      const principal = structuredClone(input),
        current = await snapshot(principal);
      if (!current) return [];
      const models = [];
      for (const route of current.configuration.routes) {
        const allowed = await destinations(current, route, principal);
        if (allowed.length)
          models.push({
            alias: route.alias,
            created: Math.floor(current.created / 1000),
            enabled: true,
            routes: [
              {
                kind: 'managed' as const,
                candidates: allowed.map((d) => ({
                  id: d.candidate.id,
                  kind: 'managed' as const,
                  providerId: d.candidate.providerId,
                  upstreamModelId: d.candidate.upstreamModelId,
                })),
              },
            ],
          });
      }
      return models;
    },
    writeAudit: audit.append,
    writeUsage: createPostgresUsageLedger(connection),
    listUsage: createPostgresUsageReader(connection),
    listAudit: createPostgresAuditHistoryReader(connection),
    checkLimit: async () => false,
    resolveSecret,
    invokeDirect: async () => {
      throw new OwnedRuntimeUnavailable();
    },
  });
}
