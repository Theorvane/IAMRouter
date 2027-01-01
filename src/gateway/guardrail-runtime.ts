import {
  evaluateGuardrailPolicy,
  type GuardrailContext,
  type GuardrailScope,
  parseUsdStringToMicros,
} from '../policy/guardrail-policy.ts';
import type { RetentionTarget, StoredCacheOperationRequest } from '../policy/retention-evidence.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { createGuardrailBudgetLedger } from '../usage/guardrail-budgets.ts';
import type { UsageRecord } from '../usage/record-usage.ts';
import type { ChatRequest } from './chat-handler.ts';
import {
  admitGuardrailEgress,
  type GuardrailEgressAdmissionInput,
  type GuardrailEgressHoldHandle,
  type GuardrailEgressProviderCandidate,
  screenGuardrailEgress,
} from './guardrail-egress.ts';
import { hasBlockCacheControls, hasPromptCacheBreakpoints } from './prompt-cache-parts.ts';

export interface GuardrailBinding {
  readonly providerKind: string;
  readonly accountId: string;
  readonly origin: string;
  readonly path: string;
  readonly upstreamModelId: string;
  readonly operation: 'chat_completions' | 'chat_stream' | 'embeddings';
  readonly credentialRevision: string | number | null;
}

export type ReserveAttempt = (
  attemptId: string,
  binding: GuardrailBinding,
  usd: string,
  tokens: number,
) => Promise<void>;

/** Trusted composition only. No implicit SQL installation or activation. */
export interface GuardrailEgressPort
  extends Pick<
    GuardrailEgressAdmissionInput,
    'policyStore' | 'evidenceStore' | 'onAlertHandoff' | 'policyVersion'
  > {
  readonly enabled?: boolean;
  readonly orgId: string;
  /** Supplies server-owned dimensions absent from the provider registration. */
  readonly bindingDetails?: (binding: GuardrailBinding) => Pick<
    RetentionTarget,
    'region' | 'tierOrPlan' | 'modelVersion'
  > & {
    readonly credentialRevision?: string | number;
  };
  readonly inTransaction?: (
    tx: MigrationTransaction,
  ) => Pick<GuardrailEgressAdmissionInput, 'policyStore' | 'evidenceStore'>;
}
export function enabledGuardrail(port?: GuardrailEgressPort) {
  return port?.enabled === false ? undefined : port;
}

export class GuardrailRejected extends Error {
  readonly status: number;
  constructor(status: number) {
    super('Guardrail admission failed');
    this.status = status;
  }
}

export async function guardrailPolicy(
  port: GuardrailEgressPort,
  context: GuardrailContext,
  nowMs: number,
  requestRequireZdr = false,
) {
  let scopes: readonly GuardrailScope[];
  try {
    scopes = await port.policyStore.loadScopes(context);
  } catch {
    throw new GuardrailRejected(503);
  }
  if (!Array.isArray(scopes)) throw new GuardrailRejected(503);
  const policy = evaluateGuardrailPolicy({ scopes, context, nowMs, requestRequireZdr });
  if (policy.decision !== 'allow') throw new GuardrailRejected(403);
  return policy;
}

/** Round sub-micro ceilings upward. Never round estimates into billed usage. */
function ceilingMicros(usd: string) {
  const [whole, fraction = ''] = usd.split('.');
  if (!/^(0|[1-9]\d*)(\.\d+)?$/u.test(usd)) throw new GuardrailRejected(503);
  return (
    parseUsdStringToMicros(`${whole}.${fraction.padEnd(6, '0').slice(0, 6)}`) +
    Number(/[1-9]/u.test(fraction.slice(6)))
  );
}

/** Accept only the privacy lock. Routing hints must never reach a provider. */
export function extractZdr(body: unknown): { body: unknown; requireZdr: boolean } {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !('provider' in body))
    return { body, requireZdr: false };
  const { provider, ...rest } = body;
  if (
    !Object.hasOwn(body, 'provider') ||
    typeof provider !== 'object' ||
    !provider ||
    Array.isArray(provider) ||
    Object.keys(provider).length !== 1 ||
    !Object.hasOwn(provider, 'zdr') ||
    !('zdr' in provider) ||
    typeof provider.zdr !== 'boolean'
  )
    return { body: undefined, requireZdr: false };
  return { body: rest, requireZdr: provider.zdr };
}

export interface GuardrailControls {
  readonly guardrailEgress?: GuardrailEgressPort;
  readonly requireZdr?: boolean;
  readonly sessionDigest?: string;
  readonly signal?: AbortSignal;
}

export function createGuardrailRequest(
  port: GuardrailEgressPort | undefined,
  principal: { readonly id: string; readonly credentialId: string },
  routerId: string,
  requestId: string,
  now: () => number,
  controls: GuardrailControls = {},
  storedCache?: StoredCacheOperationRequest,
) {
  if (!enabledGuardrail(port) || !port) return undefined;
  // Proxy IDs are base64url and may begin with '-' or '_'. The Lane A
  // alphabet requires an alphanumeric first character. ':' cannot occur in base64url.
  const keyId = /^[-_]/u.test(principal.credentialId)
    ? `key:${principal.credentialId}`
    : principal.credentialId;
  const context = { orgId: port.orgId, principalId: principal.id, keyId, routerId };
  const signal = controls.signal;
  let strict = controls.requireZdr === true;
  let explicitCache = false;
  let sessionDigest: string | undefined;
  let failure: GuardrailRejected | undefined;
  const strictAccounts = new Set<string>();
  const holds = new Map<string, GuardrailEgressHoldHandle>();
  const pinned = new Map<string, { target: string; scopes: string }>();
  const contacted = new Set<string>();
  function reject(status: number): never {
    failure ??= new GuardrailRejected(status);
    throw failure;
  }
  function target(binding: GuardrailBinding): GuardrailEgressProviderCandidate {
    const details = port?.bindingDetails?.(binding);
    const retentionTarget: RetentionTarget = {
      ...binding,
      credentialRevision: binding.credentialRevision ?? details?.credentialRevision ?? 'unverified',
      region: details?.region ?? 'unspecified',
      tierOrPlan: details?.tierOrPlan ?? 'unspecified',
      modelVersion: details?.modelVersion ?? null,
    };
    return {
      kind: 'provider',
      destination: {
        accountId: binding.accountId,
        providerKind: binding.providerKind,
        modelId: binding.upstreamModelId,
        region: retentionTarget.region,
      },
      retentionTarget,
    };
  }
  function inputFor(
    candidates: readonly GuardrailEgressProviderCandidate[],
    tx?: MigrationTransaction,
  ) {
    if (!port) throw new GuardrailRejected(503);
    const stores = tx && port.inTransaction ? port.inTransaction(tx) : port;
    const evidence = stores.evidenceStore;
    return {
      context,
      candidates,
      nowMs: now(),
      policyStore: stores.policyStore,
      ...(evidence
        ? {
            evidenceStore: {
              loadAttestations: (target: RetentionTarget) =>
                target.credentialRevision === 'unverified' ||
                target.path === '/unverified' ||
                target.region === 'unspecified' ||
                target.tierOrPlan === 'unspecified'
                  ? Promise.resolve([])
                  : evidence.loadAttestations(target),
            },
          }
        : {}),
      requestRequireZdr: strict,
      ...(storedCache ? { storedCache } : {}),
    };
  }
  async function screen<T>(entries: readonly T[], bind: (entry: T) => GuardrailBinding) {
    const candidates = entries.map((entry) => target(bind(entry)));
    const result = await screenGuardrailEgress(inputFor(candidates));
    if (result.outcome !== 'eligible') return reject(result.httpStatus);
    strict ||= result.basePolicy.effectiveZdrRequired;
    if (result.basePolicy.sessionAffinityEnabled) sessionDigest = controls.sessionDigest;
    const eligible = result.candidates.filter(
      ({ policy }) => !explicitCache || !policy.effectiveZdrRequired,
    );
    if (!eligible.length) return reject(403);
    return eligible.map(({ selectedCandidateIndex, policy }) => {
      const entry = entries[selectedCandidateIndex],
        candidate = candidates[selectedCandidateIndex];
      if (!entry || !candidate) return reject(503);
      if (policy.effectiveZdrRequired) strictAccounts.add(candidate.destination.accountId);
      return entry;
    });
  }
  async function recheck(attemptId: string, binding: GuardrailBinding) {
    if (failure) throw failure;
    const candidate = target(binding);
    const admitted = pinned.get(attemptId);
    if (!admitted || JSON.stringify(candidate.retentionTarget) !== admitted.target)
      return reject(403);
    const result = await screenGuardrailEgress(inputFor([candidate]));
    if (result.outcome !== 'eligible') return reject(result.httpStatus);
    const policy = result.candidates[0]?.policy;
    if (
      !policy ||
      (strictAccounts.has(binding.accountId) && !policy.effectiveZdrRequired) ||
      (explicitCache && policy.effectiveZdrRequired) ||
      JSON.stringify(policy.matchedScopes) !== admitted.scopes
    )
      return reject(403);
    strict ||= result.basePolicy.effectiveZdrRequired;
    if (policy.effectiveZdrRequired) strictAccounts.add(binding.accountId);
  }
  async function transaction<T>(
    connection: MigrationConnection,
    work: (tx: MigrationTransaction, reserve: ReserveAttempt) => Promise<T>,
  ): Promise<T> {
    if (failure) throw failure;
    let pending: GuardrailEgressHoldHandle | undefined;
    let value: T;
    try {
      value = await connection.transaction(async (tx) => {
        const transaction = {
          ledger: createGuardrailBudgetLedger({
            query: (sql, params = []) => tx.query(sql, params),
          }),
          query: (sql: string) => tx.query(sql, []),
        };
        return work(tx, async (attemptId, binding, usd, tokens) => {
          if (pending || !port) return reject(503);
          const candidate = target(binding);
          const result = await admitGuardrailEgress({
            ...inputFor([candidate], tx),
            transaction,
            requestId,
            reservationId: attemptId,
            requested: { usdMicros: ceilingMicros(usd), tokens, requests: 1 },
            ...(port.policyVersion === undefined ? {} : { policyVersion: port.policyVersion }),
            ...(port.onAlertHandoff ? { onAlertHandoff: port.onAlertHandoff } : {}),
          });
          if (result.outcome !== 'admitted') {
            if (result.outcome === 'denied') result.alertHandoff?.rollback();
            return reject(result.httpStatus);
          }
          pending = result.hold;
          if (result.replayed) return reject(409);
          strict ||= result.baseZdrRequired;
          if (strictAccounts.has(binding.accountId) && !result.policy.effectiveZdrRequired)
            return reject(403);
          if (explicitCache && result.policy.effectiveZdrRequired) return reject(403);
          if (result.selectedCandidateIndex !== 0) return reject(503);
          if (result.policy.effectiveZdrRequired) strictAccounts.add(binding.accountId);
          pinned.set(attemptId, {
            target: JSON.stringify(candidate.retentionTarget),
            scopes: JSON.stringify(result.policy.matchedScopes),
          });
        });
      });
    } catch (error) {
      pending?.alertHandoff.rollback();
      if (error instanceof GuardrailRejected) failure ??= error;
      throw failure ?? error;
    }
    if (pending) {
      const hold = pending;
      holds.set(hold.reservationId, hold);
      try {
        if (signal?.aborted) throw new GuardrailRejected(503);
        if (!signal) await hold.commit();
        else {
          await new Promise<void>((resolve, reject) => {
            let finished = false;
            const cleanup = () => signal.removeEventListener('abort', onAbort);
            const onAbort = () => {
              if (finished) return;
              finished = true;
              cleanup();
              reject(new GuardrailRejected(503));
            };
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) {
              onAbort();
              return;
            }
            const committed = hold.commit();
            committed.then(
              () => {
                if (finished) return;
                finished = true;
                cleanup();
                resolve();
              },
              (error) => {
                if (finished) return;
                finished = true;
                cleanup();
                reject(error);
              },
            );
          });
        }
      } catch {
        // Alert delivery failed or the execution signal aborted after the attempt
        // transaction committed. Keep the committed attempt and hold available so
        // the caller's failure handoff can record the known pre-contact failure and
        // settle/release this hold once; late sink settlement is observed above and
        // has no authority to dispatch or repeat handoff.
        failure ??= new GuardrailRejected(503);
      }
    }
    return value;
  }
  async function finish(connection: MigrationConnection, record: UsageRecord) {
    const hold = holds.get(record.attemptId);
    if (!hold) return reject(503);
    const billed = record.upstreamBilledCost;
    let actualUsdMicros: number | null = null;
    if (billed?.currency === 'USD') {
      try {
        actualUsdMicros = parseUsdStringToMicros(billed.amountDecimal);
      } catch {
        /* Retain inexact liability. */
      }
    }
    await connection.transaction(async (tx) => {
      const ledger = createGuardrailBudgetLedger({
        query: (sql, params = []) => tx.query(sql, params),
      });
      const result = contacted.has(record.attemptId)
        ? await hold.settle(
            { actualUsdMicros, actualTokens: record.usage.totalTokens, settledAtMs: now() },
            ledger,
          )
        : await hold.rollback({ releasedAtMs: now() }, ledger);
      if (!result.ok) throw new GuardrailRejected(503);
    });
    holds.delete(record.attemptId);
    pinned.delete(record.attemptId);
    contacted.delete(record.attemptId);
  }
  return {
    screen,
    transaction,
    recheck,
    finish,
    contact: (id: string) => contacted.add(id),
    get failure() {
      return failure;
    },
    get sessionDigest() {
      return sessionDigest;
    },
    get skipJev() {
      return strict || strictAccounts.size > 0;
    },
    async allowJev() {
      if (strict || strictAccounts.size > 0) return false;
      try {
        const policy = await guardrailPolicy(port, { ...context, accountId: 'jev' }, now());
        return !policy.effectiveZdrRequired;
      } catch (error) {
        // Judge failure cannot turn an already buffered reply into a retry.
        if (contacted.size > 0) return false;
        return reject(error instanceof GuardrailRejected ? error.status : 503);
      }
    },
    async checkCache(request: ChatRequest) {
      explicitCache =
        request.prompt_cache_options !== undefined ||
        request.cache_control !== undefined ||
        request.prompt_cache_key !== undefined ||
        request.tools?.some((tool) => tool.cache_control !== undefined) === true ||
        hasBlockCacheControls(request.messages) ||
        hasPromptCacheBreakpoints(request.messages);
      if (!storedCache && !explicitCache) return;
      const policy = await guardrailPolicy(port, context, now(), strict);
      if (policy.effectiveZdrRequired) return reject(403);
    },
  };
}
