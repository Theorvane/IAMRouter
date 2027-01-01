import { createHmac } from 'node:crypto';
import { createPostgresAuditHistoryReader } from '../audit/postgres-audit-history.ts';
import {
  createPostgresGatewayAuditStore,
  type GatewayAuditSqlClient,
} from '../audit/postgres-gateway-audit.ts';
import type { OwnedConfiguration } from '../configuration/owned-configuration.ts';
import { createPostgresIdentitySnapshotStore } from '../identity/postgres-snapshots.ts';
import { resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import {
  assertExecutableProviderDestination,
  isExecutableProviderDestination,
} from '../providers/destination-policy.ts';
import { type ChatCompletion, createDirectChatInvoker } from '../providers/direct-chat.ts';
import { createRegisteredDirectFunctionStreamInvoker } from '../providers/direct-function-stream.ts';
import { createRegisteredDirectTextStreamInvoker } from '../providers/direct-text-stream.ts';
import { EMBEDDING_ALIAS } from '../providers/openai-embeddings.ts';
import { OpenRouterChatFailure } from '../providers/openrouter-chat.ts';
import type { HealthDestination, HealthEvidence } from '../routing/automatic-health.ts';
import {
  type CacheWarmHandleScope,
  type CacheWarmScope,
  createCacheWarmStore,
} from '../routing/cache-affinity.ts';
import { classifyRoutingFailure } from '../routing/failure-disposition.ts';
import {
  DirectProviderFailure,
  type JevManagedRouteResult,
} from '../routing/invoke-jev-managed-route.ts';
import { buildJevRequestState, isToolContinuationRequest } from '../routing/jev-request-state.ts';
import { invokeOwnedRoute, type OwnedCandidate } from '../routing/owned-route.ts';
import {
  createJevStrategy,
  type RoutingStrategy,
  type StrategyCandidate,
  type StrategySelectionResult,
} from '../routing/owned-strategy.ts';
import {
  cancelledJevFailureDecision,
  type JevDecisionSummary,
  type RoutingTraceStore,
} from '../routing/routing-trace.ts';
import {
  createSanhouseTransport,
  decodeSanhouseResearchChoice,
  decodeSanhouseResearchDecision,
} from '../routing/sanhouse-choice.ts';
import type { RoutingTargetStateStore } from '../routing/target-state.ts';
import type { JevFailureStage } from '../shared/audit/event-projection.ts';
import type { MigrationConnection } from '../storage/postgres-migrations.ts';
import { createControlledHttpStreamResponse } from '../streaming/delegated-http-stream.ts';
import { createFunctionStreamDelivery } from '../streaming/function-stream-delivery.ts';
import type { ManagedTextStreamInput } from '../streaming/invoke-managed-text-stream.ts';
import type { StreamChunkIdentity } from '../streaming/stream-chunks.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import {
  createDurableReservations,
  type SettlementEvidence,
} from '../usage/durable-reservations.ts';
import { createPostgresUsageLedger } from '../usage/postgres-ledger.ts';
import { createPostgresUsageReader } from '../usage/postgres-reader.ts';
import { buildUsageRecord } from '../usage/record-usage.ts';
import { createAttachmentAuthenticator } from './attachment-authenticator.ts';
import type { ManagementJevChoicePort } from './builtin-management-jev-custody.ts';
import {
  type AuthenticatedPrincipal,
  type ChatHandlerPorts,
  type ChatRequest,
  createChatHandler,
  type DelegatedChatRoute,
  type ManagedChatRoute,
  type OwnedChatRoute,
  OwnedRequestUnsupported,
  type PublishedModel,
} from './chat-handler.ts';
import {
  createEncryptedProviderSecretResolver,
  type EncryptedProviderSecretConfig,
} from './encrypted-provider-secret-resolver.ts';
import {
  createGuardrailRequest,
  enabledGuardrail,
  type GuardrailBinding,
  type GuardrailControls,
  type GuardrailEgressPort,
  GuardrailRejected,
} from './guardrail-runtime.ts';
import { canonical, clock, healthy, OwnedRuntimeUnavailable } from './owned-runtime-approval.ts';
import {
  createPostgresOwnedModelCatalog,
  type Destination,
  type Snapshot,
} from './postgres-owned-model-catalog.ts';
import { createPostgresProxyCredentialStore } from './postgres-proxy-credentials.ts';
import { createProxyTokenService } from './proxy-tokens.ts';
import type { SelfServiceRuntime } from './self-service-runtime.ts';

export { ownedHealthDestination } from './owned-runtime-approval.ts';

export interface PostgresOwnedChatHandlerPorts {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly selfServiceRuntime?: SelfServiceRuntime;
  /** Trusted shared catalog; management and inference use this exact authority object. */
  readonly runtimeModelCatalog?: ReturnType<typeof createPostgresOwnedModelCatalog>;
  /** Fresh configured Jev client; absence/errors use the route's deterministic default fallback. */
  readonly loadJevChoice?: (
    signal: AbortSignal,
    onFailureStage?: (stage: JevFailureStage) => void,
  ) => Promise<ManagementJevChoicePort | undefined>;
  /** Explicit coexistence with existing adapters, never inferred from saved settings. */
  readonly legacy?: Pick<
    ChatHandlerPorts<ChatCompletion>,
    | 'checkLimit'
    | 'invokeDirect'
    | 'invokeDirectTextStream'
    | 'invokeDirectFunctionStream'
    | 'invokeOpenRouter'
    | 'invokeOpenRouterTextStream'
    | 'invokeOpenRouterFunctionStream'
    | 'resolveVerifiedProviderSlug'
    | 'fetchJev'
  > & {
    readonly listPublishedModels: () => Promise<readonly PublishedModel[]>;
    readonly resolveRoute: (
      alias: string,
      principal?: AuthenticatedPrincipal,
    ) => Promise<ManagedChatRoute | DelegatedChatRoute | undefined>;
  };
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
interface RouteScope {
  readonly snapshot: Snapshot;
  readonly route: OwnedConfiguration['routes'][number];
  readonly principal: AuthenticatedPrincipal;
  readonly destinations: readonly Destination[];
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
  const guardrailEgress =
    enabledGuardrail(ports.guardrailEgress) ?? ports.selfServiceRuntime?.guardrailEgress;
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
  const cacheWarm = createCacheWarmStore({ now });
  const scopes = new WeakMap<object, RouteScope>();
  const { snapshot, destinations, listPublishedModels } =
    ports.runtimeModelCatalog ??
    createPostgresOwnedModelCatalog({
      connection,
      now,
      loadRuntimeApproval,
      readHealth,
      ...(ports.legacy ? { legacyCatalog: ports.legacy } : {}),
    });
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
      destinations: (await destinations(current, route, principal)).filter((d) =>
        isExecutableProviderDestination(d.provider.kind, d.provider.origin),
      ),
    });
    return Object.freeze({ kind: 'owned', version: current.version, reference });
  }
  async function invokeOwned(
    input: GuardrailControls & {
      readonly route: OwnedChatRoute;
      readonly principal: AuthenticatedPrincipal;
      readonly requestId: string;
      readonly request: ChatRequest;
      readonly signal: AbortSignal;
      readonly onFrame?: ManagedTextStreamInput['onFrame'];
      readonly onStreamComplete?: () => void;
    },
  ): Promise<
    JevManagedRouteResult<ChatCompletion> & {
      readonly finalFrames?: readonly string[];
      readonly settleGuardedAffinity?: (delivered: boolean) => void;
    }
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
    let recheckRevisionCapture:
      | { observed: boolean; credentialRevision: string | number | undefined }
      | undefined;
    const parseCredentialRevision = (raw: unknown): string | number | undefined => {
      if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
      if (typeof raw === 'string' && raw.length > 0) return raw;
      return undefined;
    };
    const originalBindingDetails = guardrailEgress?.bindingDetails;
    const guardrailForRequest: GuardrailEgressPort | undefined =
      guardrailEgress === undefined
        ? undefined
        : {
            ...guardrailEgress,
            ...(originalBindingDetails === undefined
              ? {}
              : {
                  bindingDetails: (candidateBinding: GuardrailBinding) => {
                    const details = originalBindingDetails(candidateBinding);
                    if (recheckRevisionCapture !== undefined) {
                      recheckRevisionCapture.observed = true;
                      recheckRevisionCapture.credentialRevision = parseCredentialRevision(
                        details?.credentialRevision,
                      );
                    }
                    return details;
                  },
                }),
          };
    const guard = createGuardrailRequest(
      guardrailForRequest,
      principal,
      scope.route.id,
      requestId,
      now,
      input,
    );
    if (guard) await guard.checkCache(bounded.request);
    function binding(d: Destination): GuardrailBinding {
      const model = d.candidate.upstreamModelId;
      return {
        providerKind: d.provider.kind,
        accountId: d.provider.id,
        upstreamModelId: model,
        origin: d.provider.origin,
        credentialRevision: null,
        operation: input.onFrame ? 'chat_stream' : 'chat_completions',
        path:
          d.provider.kind === 'anthropic'
            ? '/v1/messages'
            : d.provider.kind === 'google'
              ? `/v1beta/models/${model}:${input.onFrame ? 'streamGenerateContent' : 'generateContent'}`
              : '/v1/chat/completions',
      };
    }
    const recheckAttempt = async (
      attemptId: string,
      destination: Destination,
    ): Promise<{
      readonly observed: boolean;
      readonly credentialRevision: string | number | undefined;
    }> => {
      if (!guard) return { observed: false, credentialRevision: undefined };
      const capture = {
        observed: false,
        credentialRevision: undefined as string | number | undefined,
      };
      recheckRevisionCapture = capture;
      try {
        await guard.recheck(attemptId, binding(destination));
        return capture;
      } finally {
        recheckRevisionCapture = undefined;
      }
    };
    const executable = bounded.destinations.filter((d) =>
      isExecutableProviderDestination(d.provider.kind, d.provider.origin),
    );
    const selected = guard ? await guard.screen(executable, binding) : executable;
    let guardedHandleScope: (CacheWarmHandleScope & { readonly tenantId: string }) | undefined;
    if (
      guard?.sessionDigest !== undefined &&
      guard.sessionDigest.length > 0 &&
      guardrailEgress?.orgId !== undefined
    ) {
      guardedHandleScope = {
        tenantId: JSON.stringify([guardrailEgress.orgId, scope.route.id]),
        principalId: principal.id,
        handle: guard.sessionDigest,
        handleKind: 'guarded-session',
      };
    }
    let pendingGuardedWarm:
      | {
          readonly scope: CacheWarmScope;
          readonly destination: Destination;
          readonly credentialRevision: string | number;
        }
      | undefined;
    let settleStreamGuardedAffinity: ((delivered: boolean) => void) | undefined;
    let completed = false;
    const dispatchedCredentialRevisions = new Map<string, string | number>();
    let guardedCacheWarmInvalidated = false;
    const invalidateGuardedCacheWarm = () => {
      pendingGuardedWarm = undefined;
      if (!guardedHandleScope) return;
      cacheWarm.invalidate(guardedHandleScope);
      guardedCacheWarmInvalidated = true;
    };
    const trustedCredentialRevision = (destination: Destination): string | number | undefined => {
      const candidateBinding = binding(destination);
      try {
        return parseCredentialRevision(
          guardrailEgress?.bindingDetails?.(candidateBinding)?.credentialRevision,
        );
      } catch {
        return undefined;
      }
    };
    const guardedCacheWarmScopeFor = (
      destination: Destination,
      credentialRevision: string | number,
    ): CacheWarmScope | undefined => {
      if (!guardedHandleScope) return undefined;
      const candidateBinding = binding(destination);
      return {
        tenantId: guardedHandleScope.tenantId,
        principalId: guardedHandleScope.principalId,
        handle: guardedHandleScope.handle,
        handleKind: 'guarded-session',
        origin: destination.provider.origin,
        accountId: destination.provider.id,
        modelId: destination.candidate.upstreamModelId,
        candidateId: destination.candidate.id,
        providerKind: destination.provider.kind,
        credentialRevision,
        accountRevision: scope.snapshot.revision,
        pathRevision: candidateBinding.path,
        routeRevision: scope.snapshot.version,
      };
    };
    const guardedWarmMatches = (pending: {
      readonly scope: CacheWarmScope;
      readonly destination: Destination;
      readonly credentialRevision: string | number;
    }): boolean => trustedCredentialRevision(pending.destination) === pending.credentialRevision;
    const approval = scope.snapshot.approval;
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
    if (!Number.isSafeInteger(expiresAt) || signal.aborted) {
      invalidateGuardedCacheWarm();
      throw new OwnedRuntimeUnavailable();
    }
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
    if (!selected.length) {
      invalidateGuardedCacheWarm();
      return { status: 'denied', reason: 'no-candidates' };
    }
    let admission: Awaited<ReturnType<typeof reservations.reserve>>;
    try {
      admission = await reservations.reserve({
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
    } catch (error) {
      invalidateGuardedCacheWarm();
      throw error;
    }
    if (admission.status !== 'admitted') {
      invalidateGuardedCacheWarm();
      await audit.append({ ...base, kind: 'owned-denied', reason: 'reservation' });
      if (admission.status === 'existing') throw new OwnedRuntimeUnavailable();
      return { status: 'denied', reason: 'limit' };
    }
    const handle = admission.handle;
    let guardedPreferredCandidateId: string | undefined;
    if (guardedHandleScope) {
      const reservationNow = now();
      for (const destination of selected) {
        if (destination.entry.currency !== 'USD' || destination.entry.validUntil <= reservationNow)
          continue;
        const credentialRevision = trustedCredentialRevision(destination);
        if (credentialRevision === undefined) continue;
        const scope = guardedCacheWarmScopeFor(destination, credentialRevision);
        if (!scope) continue;
        if (cacheWarm.lookup(scope, { refresh: false })) {
          guardedPreferredCandidateId = destination.candidate.id;
          break;
        }
      }
    }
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
      const provider = destination.provider;
      const providerKind = provider.kind;
      if (providerKind === 'openrouter') throw new OwnedRuntimeUnavailable();
      assertExecutableProviderDestination(provider.kind, provider.origin);
      await fresh(destination);
      assertExecutableProviderDestination(provider.kind, provider.origin);
      const guardedTimeout = guard
        ? AbortSignal.timeout(
            Math.max(1, Math.min(approval.providerTimeoutMs, expiresAt - clock(now))),
          )
        : undefined;
      const admissionCancellation = guardedTimeout
        ? AbortSignal.any([signal, guardedTimeout])
        : undefined;
      const id = guard
        ? await guard.transaction(
            connection,
            async (tx, reserve) => {
              if (destination.entry.currency !== 'USD') throw new GuardrailRejected(503);
              const attemptId = await createDurableReservations({
                connection: { transaction: (work) => work(tx) },
                now,
                resolveEvidence,
              }).start(handle, destination.candidate.id);
              const tokens =
                Buffer.byteLength(canonical(request)) +
                512 +
                (request.max_tokens ?? destination.entry.maxOutputTokens);
              await reserve(attemptId, binding(destination), destination.entry.liability, tokens);
              return attemptId;
            },
            admissionCancellation,
          )
        : await reservations.start(handle, destination.candidate.id);
      if (id !== `${requestId}/managed/${++attemptNumber}`) throw new OwnedRuntimeUnavailable();
      const state = { id, uncertain: false, retryable: false, allowUncertainFailover: false };
      attempts.set(destination.candidate.id, state);
      let contacted = false;
      assertExecutableProviderDestination(destination.provider.kind, destination.provider.origin);
      const timeout =
        guardedTimeout ??
        AbortSignal.timeout(
          Math.max(1, Math.min(approval.providerTimeoutMs, expiresAt - clock(now))),
        );
      const cancellation = admissionCancellation ?? AbortSignal.any([signal, timeout]);
      const upstream = {
        timeoutMs: approval.providerTimeoutMs,
        resolveSecret: async (reference: string) => {
          if (reference !== destination.provider.credentialRef) throw new OwnedRuntimeUnavailable();
          let value: string | undefined;
          try {
            if (guard) await guard.recheck(id, binding(destination));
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
          if (guard) {
            const captured = await recheckAttempt(id, destination);
            if (cancellation.aborted) throw new OwnedRuntimeUnavailable();
            guard.contact(id);
            if (guardedHandleScope) {
              if (!captured.observed || captured.credentialRevision === undefined)
                dispatchedCredentialRevisions.delete(destination.candidate.id);
              else
                dispatchedCredentialRevisions.set(
                  destination.candidate.id,
                  captured.credentialRevision,
                );
            }
          }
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
            (functions
              ? createRegisteredDirectFunctionStreamInvoker
              : createRegisteredDirectTextStreamInvoker)({
              ...upstream,
              registrations: [
                {
                  providerId: destination.provider.id,
                  kind: providerKind,
                  credentialRef: destination.provider.credentialRef,
                  maxOutputTokens: destination.entry.maxOutputTokens,
                  ...(destination.provider.kind === 'openai' &&
                  destination.provider.origin === 'https://api.openai.com'
                    ? { authoritativeModelNotFoundContract: 'openai-direct' as const }
                    : {}),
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
        const operation = createDirectChatInvoker({
          ...upstream,
          registrations: [
            {
              providerId: destination.provider.id,
              kind: providerKind,
              credentialRef: destination.provider.credentialRef,
              maxOutputTokens: destination.entry.maxOutputTokens,
              ...(destination.provider.kind === 'openai' &&
              destination.provider.origin === 'https://api.openai.com'
                ? { authoritativeModelNotFoundContract: 'openai-direct' as const }
                : {}),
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
        if (guard?.failure) throw new DirectProviderFailure('other', contacted, contacted);
        const typed =
          error instanceof DirectProviderFailure || error instanceof OpenRouterChatFailure
            ? error
            : undefined;
        const rawHttpStatus = typed?.httpStatus ?? typed?.upstreamStatus;
        const contentDelivered = contacted ? (typed?.contentDelivered ?? !typed) : false;
        const nonRetryableClientStatus =
          rawHttpStatus !== undefined &&
          rawHttpStatus >= 400 &&
          rawHttpStatus < 500 &&
          rawHttpStatus !== 408 &&
          rawHttpStatus !== 429;
        const inferredCategory: 'rate-limit' | 'server-error' | 'timeout' | 'other' =
          typed?.category === 'rate-limit' ||
          typed?.category === 'server-error' ||
          typed?.category === 'timeout'
            ? typed.category
            : timeout.aborted && !signal.aborted && !nonRetryableClientStatus
              ? 'timeout'
              : 'other';
        const verifiedNonbillableModelMissing =
          typed instanceof DirectProviderFailure &&
          typed.verifiedNonbillableModelMissing === true &&
          typed.possiblyBilled === false &&
          !contentDelivered;
        const classification = classifyRoutingFailure({
          category: inferredCategory,
          httpStatus: rawHttpStatus,
          contentDelivered,
          retryAfterSeconds: typed?.retryAfterSeconds,
          clientAborted: signal.aborted,
          networkError: typed?.networkError === true,
          possiblyBilled: typed?.possiblyBilled,
          verifiedNonbillableModelMissing,
        });
        const clearHttpError =
          rawHttpStatus !== undefined && !contentDelivered && !signal.aborted && !authorityFailure;
        state.uncertain =
          !clearHttpError && contacted && (typed?.possiblyBilled !== false || cancellation.aborted);
        state.retryable =
          !signal.aborted && !authorityFailure && classification.disposition === 'failover';
        state.allowUncertainFailover = state.uncertain && state.retryable;
        const possiblyBilled =
          (rawHttpStatus === 429 || verifiedNonbillableModelMissing) && !contentDelivered
            ? false
            : state.uncertain || (typed?.possiblyBilled ?? contacted);
        const category = state.retryable
          ? inferredCategory === 'other'
            ? classification.cause === 'timeout'
              ? 'timeout'
              : classification.cause === 'rate-limit'
                ? 'rate-limit'
                : classification.cause === 'server-error'
                  ? 'server-error'
                  : 'other'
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
          verifiedNonbillableModelMissing && !possiblyBilled,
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
      const selectConfiguredJev = async (
        metadata: readonly StrategyCandidate[],
      ): Promise<StrategySelectionResult> => {
        const fallbackStrategy = scope.route.research.onUndecided ?? 'priority';
        if (!scope.route.research.enabled || jevEnvironment !== 'research')
          return {
            jevDecision: {
              outcome: 'disabled',
              choice: null,
              fallbackStrategy,
              fallbackReason: 'disabled',
            },
          };
        const stageTracker: { stage?: JevFailureStage } = {};
        const noteStage = (stage: JevFailureStage) => {
          stageTracker.stage ??= stage;
        };
        const failureDecision = (
          stage: JevFailureStage,
          outcome: 'error' | 'timeout' = 'error',
        ): StrategySelectionResult => ({
          jevDecision: {
            outcome,
            choice: null,
            fallbackStrategy,
            fallbackReason: outcome === 'timeout' ? 'timeout' : 'jev-error',
            jevFailureStage: stage,
          },
        });
        const finalize = (
          decision: JevDecisionSummary,
          timeoutAbort: boolean,
        ): StrategySelectionResult => {
          const failed = decision.outcome === 'error' || decision.outcome === 'timeout';
          let normalized: JevDecisionSummary = decision;
          if (failed && timeoutAbort) {
            normalized = cancelledJevFailureDecision(decision, {
              timeout: true,
              fallbackStrategy,
            });
          } else if (failed) {
            const stage = stageTracker.stage ?? decision.jevFailureStage;
            const resolvedStage: JevFailureStage = stage ?? 'unknown';
            if (resolvedStage !== decision.jevFailureStage)
              normalized = { ...decision, jevFailureStage: resolvedStage };
          } else if (decision.jevFailureStage !== undefined) {
            const { jevFailureStage: _omittedStage, ...withoutStage } = decision;
            normalized = withoutStage;
          }
          if (normalized.outcome === 'selected') {
            if (
              !normalized.choice ||
              !metadata.some((candidate) => candidate.id === normalized.choice)
            )
              return {
                jevDecision: { ...normalized, outcome: 'error', choice: null },
              };
            return { candidateId: normalized.choice, jevDecision: normalized };
          }
          return { jevDecision: normalized };
        };
        const requestState = buildJevRequestState({
          request,
          sharePrompt: scope.route.research.sharePrompt && !isToolContinuationRequest(request),
        });
        if (requestState.signals.isToolContinuation)
          return {
            jevDecision: {
              outcome: 'tool-continuation',
              choice: null,
              fallbackStrategy,
              fallbackReason: 'tool-continuation',
            },
          };
        if (metadata.length <= 1)
          return {
            jevDecision: {
              outcome: 'single-candidate',
              choice: null,
              fallbackStrategy,
              fallbackReason: 'single-candidate',
            },
          };
        const decisionSignal = AbortSignal.any([
          signal,
          AbortSignal.timeout(effectiveJevTimeout ?? 3000),
        ]);
        const timeoutAbort = () => decisionSignal.aborted && !signal.aborted;
        const loadChoice = ports.loadJevChoice;
        let client: ManagementJevChoicePort | undefined;
        try {
          if (guard && !(await guard.allowJev()))
            return {
              jevDecision: {
                outcome: 'disabled',
                choice: null,
                fallbackStrategy: 'priority',
                fallbackReason: 'disabled',
              },
            };
          client = loadChoice
            ? await waitForStreamOperation(loadChoice(decisionSignal, noteStage), decisionSignal)
            : undefined;
        } catch {
          if (decisionSignal.aborted) noteStage(signal.aborted ? 'abort' : 'timeout');
          else noteStage('unknown');
          const timeout = timeoutAbort();
          return failureDecision(
            stageTracker.stage ?? (timeout ? 'timeout' : 'abort'),
            timeout ? 'timeout' : 'error',
          );
        }
        if (!client)
          return {
            jevDecision: {
              outcome: 'disabled',
              choice: null,
              fallbackStrategy,
              fallbackReason: 'disabled',
            },
          };
        const {
          credentialRef: _omitted,
          environment: _environment,
          ...research
        } = scope.route.research;
        let completed: JevDecisionSummary | undefined;
        try {
          const decisionPromise = client.decide({
            ...(guard ? { allowEgress: guard.allowJev } : {}),
            route: {
              id: scope.route.id,
              alias: scope.route.alias,
              strategy: scope.route.strategy,
              candidates: [],
              research,
            },
            candidates: metadata,
            requestState,
            signal: decisionSignal,
            now,
          });
          const decision = await waitForStreamOperation(
            decisionPromise,
            decisionSignal,
            (value) => {
              completed = value;
            },
          );
          return finalize(decision, timeoutAbort());
        } catch {
          if (completed === undefined && decisionSignal.aborted) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
          }
          if (decisionSignal.aborted) {
            return {
              jevDecision: cancelledJevFailureDecision(completed, {
                timeout: timeoutAbort(),
                fallbackStrategy,
              }),
            };
          }
          if (completed !== undefined) return finalize(completed, false);
          noteStage(stageTracker.stage ?? 'unknown');
          return failureDecision(stageTracker.stage ?? 'unknown');
        }
      };
      const skipJev = isJevRoute && guard ? !(await guard.allowJev()) : false;
      const strategy: RoutingStrategy | undefined =
        isJevRoute && !skipJev
          ? ports.loadJevChoice
            ? {
                id: 'jev-research',
                selectDetailed: selectConfiguredJev,
                select: async (metadata) => {
                  const selected = await selectConfiguredJev(metadata);
                  return selected.candidateId ? { candidateId: selected.candidateId } : undefined;
                },
              }
            : createJevStrategy({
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
                      if (guard && !(await guard.allowJev())) return undefined;
                      if (!jevCredentialRef || reference !== jevCredentialRef) return undefined;
                      return resolveSecret(reference);
                    },
                    fetcher: guard
                      ? async (url, init) => {
                          if (!(await guard.allowJev())) throw new OwnedRuntimeUnavailable();
                          return jevFetcher(url, init);
                        }
                      : jevFetcher,
                  });
                  return (jevRequest, strategySignal, onHttpStatus, onFailureStage) =>
                    transport(
                      jevRequest,
                      AbortSignal.any([signal, strategySignal]),
                      onHttpStatus,
                      onFailureStage,
                    );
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
        ...(guard?.sessionDigest ? { sessionDigest: guard.sessionDigest } : {}),
        ...(guardedPreferredCandidateId === undefined
          ? {}
          : { preferredCandidateId: guardedPreferredCandidateId }),
        ...(skipJev ? { skipUnverifiedJev: true } : {}),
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
        registrations: scope.snapshot.configuration.providers
          .filter((p) => isExecutableProviderDestination(p.kind, p.origin))
          .map((p) => ({ id: p.id, providerId: p.id, kind: 'direct' as const })),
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
            if (guard) await guard.finish(connection, record);
          },
        },
      });
      if (guard?.failure) throw guard.failure;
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
      const finalFrames =
        result.status === 'invoked' && delivery && streamCompletion
          ? delivery.finalFrames(streamCompletion)
          : undefined;
      if (result.status === 'invoked') {
        const destination = successfulDestination;
        const dispatchRevision = destination
          ? dispatchedCredentialRevisions.get(destination.candidate.id)
          : undefined;
        const warmScope =
          destination !== undefined && dispatchRevision !== undefined
            ? guardedCacheWarmScopeFor(destination, dispatchRevision)
            : undefined;
        const pending =
          destination !== undefined && dispatchRevision !== undefined && warmScope !== undefined
            ? { scope: warmScope, destination, credentialRevision: dispatchRevision }
            : undefined;
        if (input.onFrame !== undefined) {
          if (finalFrames !== undefined && pending !== undefined) {
            settleStreamGuardedAffinity = (delivered) => {
              if (delivered && completed && guardedWarmMatches(pending))
                cacheWarm.record(pending.scope);
              else invalidateGuardedCacheWarm();
            };
          } else {
            invalidateGuardedCacheWarm();
          }
        } else if (pending !== undefined) {
          pendingGuardedWarm = pending;
        } else {
          invalidateGuardedCacheWarm();
        }
      } else {
        invalidateGuardedCacheWarm();
      }
      if (finalFrames) {
        return {
          ...(result as JevManagedRouteResult<ChatCompletion>),
          finalFrames,
          ...(settleStreamGuardedAffinity === undefined
            ? {}
            : { settleGuardedAffinity: settleStreamGuardedAffinity }),
        };
      }
      return result as JevManagedRouteResult<ChatCompletion>;
    } finally {
      try {
        if (!completion) await complete();
        completed = true;
      } finally {
        if (settleStreamGuardedAffinity !== undefined) {
          if (!completed) invalidateGuardedCacheWarm();
        } else if (completed && pendingGuardedWarm) {
          if (guardedWarmMatches(pendingGuardedWarm)) cacheWarm.record(pendingGuardedWarm.scope);
          else invalidateGuardedCacheWarm();
        } else if (guardedHandleScope && (!completed || !guardedCacheWarmInvalidated)) {
          invalidateGuardedCacheWarm();
        }
      }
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
      credential.neverExpires !== (credential.expiresAt === null)
    )
      throw new OwnedRuntimeUnavailable();
    const currentTime = clock(now);
    const expired = credential.neverExpires
      ? false
      : credential.expiresAt === null || credential.expiresAt <= currentTime;
    if (
      expired ||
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
    if (ports.selfServiceRuntime?.owns(input.route)) throw new OwnedRequestUnsupported();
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
        let streamIdentity: StreamChunkIdentity | undefined;
        const trackedOnFrame = async (
          frame: string,
          identity: StreamChunkIdentity,
        ): Promise<void> => {
          streamIdentity = identity;
          await onFrame(frame, identity);
        };
        const result = await invokeOwned({
          ...input,
          signal,
          onFrame: trackedOnFrame,
          onStreamComplete: () => {
            upstreamCompleted = true;
          },
        }).catch(async (error: unknown) => {
          if (!(error instanceof GuardrailRejected)) throw error;
          await audit.append({
            kind: 'owned-denied',
            principalId: input.principal.id,
            credentialId: input.principal.credentialId,
            policyVersions: input.principal.policyVersions,
            requestId: input.requestId,
            routeVersion: input.route.version,
            modelAlias: input.request.model,
            reason: error.status === 429 ? 'reservation' : 'no-candidates',
          });
          if (error.status === 403) return { status: 'denied', reason: 'no-candidates' } as const;
          if (error.status === 429) return { status: 'denied', reason: 'limit' } as const;
          throw error;
        });
        if (result.status !== 'invoked') return result;
        if (!result.finalFrames) {
          result.settleGuardedAffinity?.(false);
          throw new OwnedRuntimeUnavailable();
        }
        try {
          for (const frame of result.finalFrames)
            await onFrame(
              frame,
              streamIdentity ?? { id: 'stream', created: 0, model: input.request.model },
            );
          result.settleGuardedAffinity?.(true);
        } catch (error) {
          result.settleGuardedAffinity?.(false);
          throw error;
        }
        return { status: 'invoked', finalFrames: [] };
      },
    );
  };
  const embeddings = ports.selfServiceRuntime?.embeddings;
  return createChatHandler<ChatCompletion>({
    ...(guardrailEgress ? { guardrailEgress } : {}),
    ...(embeddings?.enabled
      ? {
          invokeEmbeddings: (input) =>
            embeddings.invoke({ ...input, ...(guardrailEgress ? { guardrailEgress } : {}) }),
          listEmbeddingModels: embeddings.listModels,
        }
      : {}),
    ...ports.legacy,
    newRequestId,
    now,
    authenticate: createAttachmentAuthenticator({
      verifyCredential: tokens.verifyCredential,
      loadSnapshot: identity.loadSnapshot,
    }),
    resolveRoute: async (alias, principal) =>
      (await ports.selfServiceRuntime?.resolveRoute(alias, principal)) ??
      (await resolveRoute(alias, principal)) ??
      ports.legacy?.resolveRoute(alias, principal),
    invokeOwned: (input) =>
      ports.selfServiceRuntime?.owns(input.route)
        ? ports.selfServiceRuntime.invokeOwned({
            ...input,
            ...(guardrailEgress ? { guardrailEgress } : {}),
          })
        : invokeOwned(input),
    invokeOwnedTextStream: invokeOwnedStream,
    invokeOwnedFunctionStream: invokeOwnedStream,
    listPublishedModels: async (principal) => {
      const selfService = (await ports.selfServiceRuntime?.listPublishedModels(principal)) ?? [];
      let attested: readonly PublishedModel[] = [];
      try {
        attested = await listPublishedModels(principal);
      } catch (error) {
        if (!selfService.length) throw error;
      }
      const all = [...attested, ...selfService];
      if (
        new Set(all.map((model) => model.alias)).size !== all.length ||
        all.some((model) => model.alias === EMBEDDING_ALIAS)
      )
        throw new OwnedRuntimeUnavailable();
      return all;
    },
    writeAudit: audit.append,
    writeUsage: createPostgresUsageLedger(connection),
    listUsage: createPostgresUsageReader(connection),
    listAudit: createPostgresAuditHistoryReader(connection),
    checkLimit: ports.legacy?.checkLimit ?? (async () => false),
    resolveSecret,
    invokeDirect:
      ports.legacy?.invokeDirect ??
      (async () => {
        throw new OwnedRuntimeUnavailable();
      }),
  });
}
