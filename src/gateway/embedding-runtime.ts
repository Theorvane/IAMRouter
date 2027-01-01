import { randomUUID } from 'node:crypto';
import { createPostgresGatewayAuditStore } from '../audit/postgres-gateway-audit.ts';
import { evaluate } from '../policy/evaluate.ts';
import {
  captureEmbeddingInput,
  decodeEmbeddingOutput,
  EMBEDDING_ALIAS,
  EMBEDDING_ENDPOINT,
  EMBEDDING_MODEL,
  EMBEDDING_ORIGIN,
} from '../providers/openai-embeddings.ts';
import {
  bindAdapterRequest,
  type HttpsRequestPort,
  type ProviderAddressResolver,
  resolvePublicEndpoint,
  sendPinnedJson,
} from '../providers/public-endpoint-network.ts';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { invokeOwnedRoute } from '../routing/owned-route.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import {
  createDurableReservations,
  type ReservationHandle,
} from '../usage/durable-reservations.ts';
import type { AuthenticatedPrincipal, EmbeddingCatalogModel } from './chat-handler.ts';
import type { EmbeddingConfiguration } from './embedding-configuration.ts';
import {
  createEmbeddingDeadline,
  createEmbeddingDeadlineConnection,
} from './embedding-deadline.ts';
import { createEncryptedProviderSecretResolver } from './encrypted-provider-secret-resolver.ts';
import {
  createGuardrailRequest,
  enabledGuardrail,
  extractZdr,
  type GuardrailBinding,
  type GuardrailEgressPort,
  GuardrailRejected,
  type ReserveAttempt,
} from './guardrail-runtime.ts';
import { canonical, digest } from './owned-runtime-approval.ts';
import { isUnmeasurableQuota, SelfServiceError } from './self-service-models.ts';
export interface EmbeddingRuntimePorts {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly configuration: EmbeddingConfiguration;
  readonly connection: MigrationConnection & Pick<MigrationTransaction, 'query'>;
  readonly wrappingKeyFile: string;
  readonly now: () => number;
  readonly assertPrincipal: (
    principal: AuthenticatedPrincipal,
    client?: Pick<MigrationTransaction, 'query'>,
  ) => Promise<void>;
  readonly httpsRequest?: HttpsRequestPort;
  readonly resolveHost?: ProviderAddressResolver;
}
export interface EmbeddingInvocation {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly principal: AuthenticatedPrincipal;
  readonly requestId: string;
  readonly body: unknown;
  readonly signal: AbortSignal;
}
const EMBEDDING_CATALOG_DATA: readonly EmbeddingCatalogModel[] = Object.freeze([
  Object.freeze({
    id: EMBEDDING_ALIAS,
    object: 'model' as const,
    created: 0,
    owned_by: 'iamrouter' as const,
  }),
]);
export function createEmbeddingRuntime(ports: EmbeddingRuntimePorts) {
  const { configuration, connection: baseConnection, now } = ports;
  const running = new Map<string, number>();
  async function listModels(input: {
    readonly principal: AuthenticatedPrincipal;
    readonly signal?: AbortSignal;
  }): Promise<readonly EmbeddingCatalogModel[]> {
    if (!configuration.enabled) return [];
    const { principal, signal = new AbortController().signal } = input;
    await waitForStreamOperation(ports.assertPrincipal(principal, baseConnection), signal);
    if (
      evaluate({
        principalId: principal.id,
        principalActive: principal.active,
        statements: principal.statements,
        action: 'llm:InvokeModel',
        resource: `model:${EMBEDDING_ALIAS}`,
      }).effect !== 'Allow'
    )
      return [];
    const config = await waitForStreamOperation(configuration.read(baseConnection), signal);
    if (!config.available || !config.routing) return [];
    const enabled = new Set(
      config.models.filter((model) => model.enabled).map((model) => model.accountId),
    );
    for (const accountId of config.routing.candidates) {
      if (!enabled.has(accountId)) continue;
      if (
        evaluate({
          principalId: principal.id,
          principalActive: principal.active,
          statements: principal.statements,
          action: 'llm:UseProvider',
          resource: `provider:${accountId}`,
        }).effect !== 'Allow'
      )
        continue;
      try {
        await waitForStreamOperation(
          configuration.requireAccount(accountId, baseConnection),
          signal,
        );
      } catch (error) {
        if (!(error instanceof SelfServiceError) || error.status === 503) throw error;
        continue;
      }
      return EMBEDDING_CATALOG_DATA;
    }
    return [];
  }
  async function invoke(input: EmbeddingInvocation): Promise<Response> {
    const { principal, requestId } = input;
    const response = (status: number, code: string) =>
      Response.json(
        { error: { code, message: code }, request_id: requestId },
        { status, headers: { 'cache-control': 'no-store', 'x-request-id': requestId } },
      );
    if (!configuration.enabled) return response(404, 'not_found');
    const deadline = createEmbeddingDeadline(input.signal);
    const signal = deadline.signal;
    const connection = createEmbeddingDeadlineConnection(
      baseConnection,
      signal,
      deadline.cleanupSignal,
      deadline.remaining,
    );
    const cleanupConnection = createEmbeddingDeadlineConnection(
      baseConnection,
      deadline.cleanupSignal,
      deadline.cleanupSignal,
      deadline.cleanupRemaining,
    );
    const audit = createPostgresGatewayAuditStore(cleanupConnection, now);
    const reservations = createDurableReservations({
      connection,
      now,
      resolveEvidence: async () => undefined,
    });
    const cleanupReservations = createDurableReservations({
      connection: cleanupConnection,
      now,
      resolveEvidence: async () => undefined,
    });
    const secret = createEncryptedProviderSecretResolver(connection, {
      enabled: true,
      wrappingKeyFile: ports.wrappingKeyFile,
    });
    const attribution = {
      principalId: principal.id,
      credentialId: principal.credentialId,
      policyVersions: principal.policyVersions,
    };
    async function deny(status: number, code: string) {
      await audit.append({
        ...attribution,
        kind: 'request-denied',
        requestId,
        reason: code === 'invalid_request' ? 'invalid-request' : 'configuration',
        modelAlias: EMBEDDING_ALIAS,
      });
      return response(status, code);
    }
    let handle: ReservationHandle | undefined;
    let acquired = false;
    const execute = async () => {
      try {
        if ((running.get(principal.id) ?? 0) >= 4) return await deny(429, 'limit_exceeded');
        running.set(principal.id, (running.get(principal.id) ?? 0) + 1);
        acquired = true;
        if (signal.aborted) throw new SelfServiceError(503);
        await waitForStreamOperation(ports.assertPrincipal(principal, connection), signal);
        if (
          evaluate({
            principalId: principal.id,
            principalActive: principal.active,
            statements: principal.statements,
            action: 'llm:InvokeModel',
            resource: `model:${EMBEDDING_ALIAS}`,
          }).effect !== 'Allow'
        )
          return await deny(403, 'forbidden');
        let request: ReturnType<typeof captureEmbeddingInput>;
        const port =
          enabledGuardrail(input.guardrailEgress) ?? enabledGuardrail(ports.guardrailEgress);
        let requireZdr = false;
        try {
          let body = input.body;
          if (port) ({ body, requireZdr } = extractZdr(body));
          request = captureEmbeddingInput(body);
        } catch {
          return await deny(400, 'invalid_request');
        }
        const config = await waitForStreamOperation(configuration.read(connection), signal);
        const route = config.routing;
        if (!route) return await deny(503, 'configuration_unavailable');
        deadline.setBudget(route.totalTimeoutMs);
        const version = digest(config);
        const accounts = new Map<
          string,
          Awaited<ReturnType<EmbeddingConfiguration['requireAccount']>>
        >();
        for (const id of route.candidates) {
          if (!config.models.some((model) => model.accountId === id && model.enabled)) continue;
          if (
            port &&
            evaluate({
              principalId: principal.id,
              principalActive: principal.active,
              statements: principal.statements,
              action: 'llm:UseProvider',
              resource: `provider:${id}`,
            }).effect !== 'Allow'
          )
            continue;
          try {
            accounts.set(
              id,
              await waitForStreamOperation(configuration.requireAccount(id, connection), signal),
            );
          } catch (error) {
            if (!(error instanceof SelfServiceError) || error.status === 503) throw error;
          }
        }
        const guard = createGuardrailRequest(port, principal, EMBEDDING_ALIAS, requestId, now, {
          requireZdr,
          signal,
        });
        function binding(id: string): GuardrailBinding {
          const account = accounts.get(id);
          if (!account) throw new SelfServiceError(503);
          return {
            accountId: id,
            providerKind: account.providerKind,
            credentialRevision: account.credentialUpdatedAtMs,
            origin: EMBEDDING_ORIGIN,
            path: EMBEDDING_ENDPOINT,
            operation: 'embeddings',
            upstreamModelId: EMBEDDING_MODEL,
          };
        }
        const eligible = guard
          ? await guard.screen([...accounts.keys()], binding)
          : [...accounts.keys()];
        const fresh = async () => {
          if (signal.aborted) throw new SelfServiceError(503);
          await waitForStreamOperation(ports.assertPrincipal(principal, connection), signal);
          if (
            digest(await waitForStreamOperation(configuration.read(connection), signal)) !== version
          )
            throw new SelfServiceError(503);
          if (handle) await waitForStreamOperation(reservations.assertCurrent(handle), signal);
        };
        let number = 0;
        const attempts = new Map<
          string,
          {
            id: string;
            contacted: boolean;
            retryable: boolean;
            result?: ReturnType<typeof decodeEmbeddingOutput>;
          }
        >();
        const result = await invokeOwnedRoute<ReturnType<typeof decodeEmbeddingOutput>>({
          ...attribution,
          requestId,
          routeVersion: version,
          modelAlias: EMBEDDING_ALIAS,
          principalActive: principal.active,
          statements: principal.statements,
          maxAttempts: route.maxAttempts,
          totalTimeoutMs: Math.max(1, Math.floor(deadline.remaining())),
          candidates: eligible.map((id) => ({
            id,
            registrationId: id,
            providerId: id,
            upstreamModelId: EMBEDDING_MODEL,
            priority: route.candidates.indexOf(id),
            capabilityEligible: true,
            healthy: true,
            quotaEligible: true,
          })),
          registrations: eligible.map((id) => ({
            id,
            providerId: id,
            kind: 'direct' as const,
          })),
          ports: {
            now,
            writeAudit: audit.append,
            reserve: async ({ candidates }) => {
              await fresh();
              const expiresAt = now() + Math.max(1, Math.floor(deadline.remaining()));
              const admitted = await reservations.reserve({
                ...attribution,
                principalActive: principal.active,
                statements: principal.statements,
                requestId,
                routeVersion: version,
                modelAlias: EMBEDDING_ALIAS,
                requestBinding: `embeddings/${randomUUID()}`,
                expiresAt,
                candidates: candidates.map((candidate) => ({
                  id: candidate.id,
                  providerId: candidate.providerId,
                  transportProviderId: candidate.registrationId,
                  upstreamModelId: EMBEDDING_MODEL,
                  liability: route.liabilityCeilingUsd,
                  currency: 'USD',
                  attestationId: `embedding-ceiling/${version}`,
                  validUntil: expiresAt,
                })),
              });
              if (admitted.status !== 'admitted') return undefined;
              handle = admitted.handle;
              return {
                complete: async () => {
                  if (handle) await cleanupReservations.complete(handle);
                },
              };
            },
            beforeAttempt: async (candidate) => {
              await fresh();
              if (!handle) throw new SelfServiceError(503);
              const reservedHandle = handle;
              const attempt = async (tx: MigrationTransaction, reserve?: ReserveAttempt) => {
                await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1211))', [
                  candidate.id,
                ]);
                const current = await configuration.requireAccount(candidate.id, tx);
                if (canonical(current) !== canonical(accounts.get(candidate.id)))
                  throw new SelfServiceError(503);
                if (current.quotaLimit !== null) {
                  if (
                    isUnmeasurableQuota(current.quotaUnit) ||
                    !Number.isSafeInteger(current.quotaLimit) ||
                    current.quotaLimit < 1
                  )
                    return undefined;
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
                  const window = Math.max(
                    windows[current.quotaUnit ?? ''] ?? 0,
                    resets[current.quotaResetPolicy ?? ''] ?? 0,
                  );
                  if (!window) return undefined;
                  const tokens = ['TPD', 'TPM', 'TPM_MONTH'].includes(current.quotaUnit ?? '');
                  const used = await tx.query(
                    'SELECT count(*)::text AS requests,COALESCE(sum(quota_units),0)::text AS tokens FROM self_service_attempt_liabilities WHERE provider_id=$1 AND occurred_at_ms >= $2',
                    [candidate.id, Math.max(0, now() - window)],
                  );
                  const parsed = used.rows[0] as { requests: string; tokens: string };
                  const units = Number(tokens ? parsed.tokens : parsed.requests);
                  if (
                    !Number.isSafeInteger(units) ||
                    units + (tokens ? request.inputUnits : 1) > current.quotaLimit
                  )
                    return undefined;
                }
                const id = await createDurableReservations({
                  connection: { transaction: (callback) => callback(tx) },
                  now,
                  resolveEvidence: async () => undefined,
                }).start(reservedHandle, candidate.id);
                if (id !== `${requestId}/managed/${number + 1}`) throw new SelfServiceError(503);
                await tx.query(
                  'INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms,quota_units) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
                  [
                    id,
                    requestId,
                    principal.id,
                    `embedding/${candidate.id}`,
                    candidate.id,
                    route.liabilityCeilingUsd,
                    now(),
                    request.inputUnits,
                  ],
                );
                if (reserve)
                  await reserve(
                    id,
                    binding(candidate.id),
                    route.liabilityCeilingUsd,
                    request.inputUnits,
                  );
                return id;
              };
              const attemptId = guard
                ? await guard.transaction(connection, attempt)
                : await connection.transaction((tx) => attempt(tx));
              if (!attemptId) return { allowed: false, reason: 'quota' };
              number++;
              attempts.set(candidate.id, { id: attemptId, contacted: false, retryable: false });
              return { allowed: true };
            },
            invokeOpenRouter: async () => {
              throw new SelfServiceError(503);
            },
            invokeDirect: async (candidate) => {
              const attempt = attempts.get(candidate.id);
              if (!attempt) throw new SelfServiceError(503);
              try {
                await fresh();
                const account = await waitForStreamOperation(
                  configuration.requireAccount(candidate.id, connection),
                  signal,
                );
                if (canonical(account) !== canonical(accounts.get(candidate.id)))
                  throw new SelfServiceError(503);
                const originPin = await resolvePublicEndpoint(
                  { origin: EMBEDDING_ORIGIN, path: '/v1/chat/completions' },
                  signal,
                  ports.resolveHost,
                );
                const pinned = bindAdapterRequest(originPin, {
                  path: EMBEDDING_ENDPOINT,
                  method: 'POST',
                  authHeader: 'authorization',
                });
                if (guard) await guard.recheck(attempt.id, binding(candidate.id));
                const key = await waitForStreamOperation(secret(account.credentialRef), signal);
                if (!key) throw new SelfServiceError(503);
                await fresh();
                if (
                  canonical(
                    await waitForStreamOperation(
                      configuration.requireAccount(candidate.id, connection),
                      signal,
                    ),
                  ) !== canonical(account)
                )
                  throw new SelfServiceError(503);
                if (signal.aborted) throw new SelfServiceError(503);
                if (guard) {
                  await guard.recheck(attempt.id, binding(candidate.id));
                  if (signal.aborted) throw new SelfServiceError(503);
                  guard.contact(attempt.id);
                }
                // Set BEFORE sending: a socket error cannot prove that the provider did not receive it.
                attempt.contacted = true;
                const upstream = await sendPinnedJson(
                  pinned,
                  Buffer.from(request.wire),
                  key,
                  signal,
                  {
                    maxResponseBytes: 1048576,
                    onResponseStarted: () => {},
                    ...(ports.httpsRequest ? { request: ports.httpsRequest } : {}),
                  },
                );
                if (upstream.status !== 200) throw new SelfServiceError(503);
                attempt.result = decodeEmbeddingOutput(request, upstream.body);
                return attempt.result;
              } catch {
                attempt.retryable = !guard?.failure && !attempt.contacted && !signal.aborted;
                // Only provably pre-contact failures can advance to another identical-model binding.
                throw new DirectProviderFailure(
                  attempt.retryable ? 'server-error' : 'other',
                  attempt.contacted,
                  attempt.contacted,
                  undefined,
                  undefined,
                  attempt.contacted,
                );
              }
            },
            writeUsage: async (record) => {
              const attempt = attempts.get(record.selectedCandidateId ?? '');
              if (!attempt || !handle || attempt.id !== record.attemptId)
                throw new SelfServiceError(503);
              const reported = attempt.result?.usage;
              await cleanupReservations.handoff(
                principal.id,
                requestId,
                {
                  ...record,
                  upstreamBilledCost: null,
                  usage: {
                    status: reported ? 'reported' : 'missing',
                    promptTokens: reported?.prompt_tokens ?? null,
                    completionTokens: reported ? 0 : null,
                    totalTokens: reported?.total_tokens ?? null,
                  },
                },
                attempt.retryable,
                attempt.contacted && !attempt.result,
              );
              if (guard)
                await guard.finish(cleanupConnection, { ...record, upstreamBilledCost: null });
            },
          },
        });
        if (guard?.failure) throw guard.failure;
        if (result.status === 'invoked')
          return Response.json(result.response, {
            headers: { 'cache-control': 'no-store', 'x-request-id': requestId },
          });
        if (result.status === 'denied')
          return response(
            result.reason === 'reservation' ? 429 : 403,
            result.reason === 'reservation' ? 'limit_exceeded' : 'forbidden',
          );
        if (result.reason === 'provider-failed' && result.upstreamStatus === 429)
          return response(429, 'limit_exceeded');
        return response(503, 'embedding_unavailable');
      } catch (error) {
        try {
          if (error instanceof GuardrailRejected)
            return await deny(
              error.status,
              error.status === 429
                ? 'limit_exceeded'
                : error.status === 403
                  ? 'forbidden'
                  : 'embedding_unavailable',
            );
          return await deny(503, 'embedding_unavailable');
        } catch {
          return response(503, 'embedding_unavailable');
        }
      } finally {
        if (handle) await cleanupReservations.complete(handle).catch(() => undefined);
        if (acquired) {
          const count = (running.get(principal.id) ?? 1) - 1;
          if (count) running.set(principal.id, count);
          else running.delete(principal.id);
        }
      }
    };
    const operation = execute().finally(() => deadline.dispose());
    try {
      const result = await waitForStreamOperation(operation, signal, (late) => {
        void late.body?.cancel().catch(() => undefined);
      });
      if (signal.aborted || deadline.remaining() <= 0) {
        void result.body?.cancel().catch(() => undefined);
        throw new SelfServiceError(503);
      }
      return result;
    } catch {
      // Response deadline is independent of bounded durable cleanup; never acknowledge late success.
      void deny(503, 'embedding_unavailable').catch(() => undefined);
      return response(503, 'embedding_unavailable');
    }
  }
  return { enabled: configuration.enabled, configuration, invoke, listModels };
}
