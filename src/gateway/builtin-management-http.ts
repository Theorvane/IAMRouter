import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { EvidenceCorrelation } from '../audit/evidence-correlation.ts';
import {
  hashManagementPassword,
  validManagementPassword,
  verifyManagementPassword,
} from '../identity/builtin-management-password.ts';
import {
  bootstrapFirstOwner,
  createBuiltinManagementStore,
  type ManagementAuthOperation,
  type ManagementAuthOutcome,
  validManagementAccount,
} from '../identity/postgres-builtin-management.ts';
import {
  createPostgresIdentitySnapshotStore,
  type IdentitySnapshotSqlClient,
} from '../identity/postgres-snapshots.ts';
import { SsoManagementUnauthenticated } from '../identity/postgres-sso-human-authentication.ts';
import {
  createPostgresSsoIdentityBindingReader,
  SsoIdentityBindingUnavailable,
} from '../identity/postgres-sso-identity-bindings.ts';
import {
  ROUTER_MODELS_MAX_BYTES,
  ROUTING_CONFIGURATION_MAX_BYTES,
} from '../management/routing-payload-limits.ts';
import { evaluate, evaluateAnyAllowed } from '../policy/evaluate.ts';
import { type PolicyVersion, resolvePolicyAttachments } from '../policy/evaluate-attachments.ts';
import { authorizeCandidates } from '../routing/authorize-candidates.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import {
  type BuiltinManagementBootstrapSignupPort,
  isValidBootstrapSignupPort,
} from './builtin-management-bootstrap-config.ts';
import {
  type BuiltinManagementWritePorts,
  createBuiltinManagementOperations,
  type OperationResult,
} from './builtin-management-operations.ts';
import {
  type BuiltinManagementSsoConfiguration,
  type ValidatedBuiltinManagementSso,
  validateBuiltinManagementSsoConfiguration,
} from './builtin-management-sso-config.ts';
import { parseEvidenceQueryId } from './jev-evidence-management.ts';
import { hasDuplicateJsonObjectKeys } from './json-duplicate-keys.ts';
import { createManagementReadback, type ManagementHealthPort } from './management-readback.ts';
import { isStrictChatPublishedModel } from './model-discovery-metadata.ts';
import { createPostgresModelCatalogReader } from './postgres-model-catalog.ts';
import type { RuntimeModelCatalog } from './postgres-owned-model-catalog.ts';
import { projectSsoCatalogModel } from './postgres-sso-model-catalog.ts';
import { MODEL_LIMIT, SelfServiceError } from './self-service-models.ts';
import {
  PLAYGROUND_DEADLINE_MS,
  PLAYGROUND_RESPONSE_GUARD_MS,
  playgroundTimeout,
} from './self-service-runtime.ts';

export type { BuiltinManagementSsoConfiguration } from './builtin-management-sso-config.ts';

const cookieName = '__Host-og-management';
const ssoLoginCookieName = '__Host-og-sso-login';

function hasManagementHeader(headers: Headers): boolean {
  const primary = headers.get('x-iamrouter-management');
  const legacy = headers.get('x-opengranter-management');
  if (primary !== null && primary !== '1') return false;
  if (legacy !== null && legacy !== '1') return false;
  return primary === '1' || legacy === '1';
}
const idleMs = 15 * 60 * 1000;
const absoluteMs = 8 * 60 * 60 * 1000;
const controlMs = 5 * 60 * 1000;
const ssoTransactionMs = 120 * 1000;
const ssoSessionMaxMs = 300 * 1000;
const ssoExchangeTimeoutMs = 10 * 1000;
const capacity = 1024;
const ssoTransactionCapacity = 128;

const ssoPaths = new Set([
  '/management/auth/sso/login',
  '/management/auth/sso/callback',
  '/management/auth/sso/cancel',
]);
const unconfiguredBootstrapMethods = Object.freeze({
  standard: Object.freeze({ enabled: true }),
  sso: Object.freeze({ enabled: false }),
});
type DomainRoute =
  | 'registered-models-list'
  | 'registered-models-write'
  | 'registered-models-evidence'
  | 'registered-models-evidence-write'
  | 'registered-models-quota-observations'
  | 'registered-models-registry'
  | 'registered-models-reset-health'
  | 'registered-models-probe'
  | 'router-models-list'
  | 'router-models-save'
  | 'provider-models-discover'
  | 'playground-test'
  | 'health'
  | 'reservations'
  | 'overview'
  | 'usage'
  | 'audit'
  | 'model-detail'
  | 'routing-read'
  | 'routing-create'
  | 'routing-publish'
  | 'routing-save'
  | 'routing-dry-run'
  | 'routing-state'
  | 'routing-state-reset'
  | 'routing-traces'
  | 'routing-jev-read'
  | 'routing-jev-write'
  | 'routing-jev-delete'
  | 'routing-jev-test'
  | 'routing-guardrails-read'
  | 'routing-guardrails-write'
  | 'token-list'
  | 'token-issue'
  | 'token-revoke'
  | 'provider-accounts-list'
  | 'provider-accounts-write'
  | 'providers-catalog'
  | 'iam-users-list'
  | 'iam-users-write'
  | 'iam-groups-list'
  | 'iam-groups-write'
  | 'iam-roles-list'
  | 'iam-roles-write'
  | 'iam-roles-assume'
  | 'iam-policies-list'
  | 'iam-policies-write'
  | 'iam-catalog'
  | 'iam-simulate'
  | 'account-password'
  | 'account-sessions-list'
  | 'account-sessions-revoke';
const domainRoutes: Readonly<Record<string, DomainRoute>> = {
  '/management/v1/registered-models': 'registered-models-list',
  '/management/v1/registered-models/write': 'registered-models-write',
  '/management/v1/registered-models/evidence': 'registered-models-evidence',
  '/management/v1/registered-models/evidence/write': 'registered-models-evidence-write',
  '/management/v1/provider-accounts/quota-observations': 'registered-models-quota-observations',
  '/management/v1/registered-models/registry': 'registered-models-registry',
  '/management/v1/registered-models/reset-health': 'registered-models-reset-health',
  '/management/v1/registered-models/probe': 'registered-models-probe',
  '/management/v1/router-models': 'router-models-list',
  '/management/v1/router-models/save': 'router-models-save',
  '/management/v1/provider-accounts/discover-models': 'provider-models-discover',
  '/management/v1/playground/test': 'playground-test',
  '/management/v1/health': 'health',
  '/management/v1/reservations': 'reservations',
  '/management/v1/overview': 'overview',
  '/management/v1/usage': 'usage',
  '/management/v1/audit': 'audit',
  '/management/v1/routing-configurations/read': 'routing-read',
  '/management/v1/routing-configurations/create': 'routing-create',
  '/management/v1/routing-configurations/publish': 'routing-publish',
  '/management/v1/routing-configurations/save': 'routing-save',
  '/management/v1/routing/dry-run': 'routing-dry-run',
  '/management/v1/routing/state': 'routing-state',
  '/management/v1/routing/state/reset': 'routing-state-reset',
  '/management/v1/routing/traces': 'routing-traces',
  '/management/v1/routing/jev/test': 'routing-jev-test',
  '/management/v1/proxy-tokens/list': 'token-list',
  '/management/v1/proxy-tokens': 'token-issue',
  '/management/v1/proxy-tokens/revoke': 'token-revoke',
  '/management/v1/provider-accounts': 'provider-accounts-list',
  '/management/v1/provider-accounts/write': 'provider-accounts-write',
  '/management/v1/providers/catalog': 'providers-catalog',
  '/management/v1/iam/users': 'iam-users-list',
  '/management/v1/iam/users/write': 'iam-users-write',
  '/management/v1/iam/groups': 'iam-groups-list',
  '/management/v1/iam/groups/write': 'iam-groups-write',
  '/management/v1/iam/roles': 'iam-roles-list',
  '/management/v1/iam/roles/write': 'iam-roles-write',
  '/management/v1/iam/roles/assume': 'iam-roles-assume',
  '/management/v1/iam/policies': 'iam-policies-list',
  '/management/v1/iam/policies/write': 'iam-policies-write',
  '/management/v1/iam/catalog': 'iam-catalog',
  '/management/v1/iam/simulate': 'iam-simulate',
  '/management/v1/account/password': 'account-password',
  '/management/v1/account/sessions': 'account-sessions-list',
  '/management/v1/account/sessions/revoke': 'account-sessions-revoke',
};
const modelDetailPrefix = '/management/v1/models/';
const catalogAlias = /^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u;
/** Keep the enriched catalog list well under the socket's 1 MiB response bound. */
const catalogListBudget = 900_000;
const token = () => randomBytes(32).toString('base64url');
const newSessionId = () => `sess_${randomBytes(12).toString('hex')}`;
const sessionIdPattern = /^sess_[0-9a-f]{24}$/u;
const maskSessionId = (id: string) => (id.length > 13 ? `${id.slice(0, 9)}…${id.slice(-4)}` : id);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const digestBytes = (value: string) => createHash('sha256').update(value, 'utf8').digest();
const signupMaxInvalidTokens = 5;
const signupMaxAttemptsPerMinute = 10;
const sha256Base64Url = (value: string) => createHash('sha256').update(value).digest('base64url');

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

type AuthMethod = 'standard' | 'sso';
interface Session {
  readonly sessionId?: string;
  readonly csrf: string;
  readonly birth: number;
  readonly monoBirth: number;
  wall: number;
  mono: number;
  controlDeadlineWall?: number;
  controlDeadlineMono?: number;
  generation: number;
  loginConsumed?: boolean;
  readonly authMethod?: AuthMethod;
  readonly account?: string;
  readonly principalId?: string;
  readonly revision?: string;
  readonly passwordFingerprint?: string;
  readonly ssoIssuer?: string;
  readonly ssoSubject?: string;
  readonly absoluteLimitMs?: number;
}

interface SsoTransaction {
  readonly controlKey: string;
  readonly generation: number;
  readonly state: string;
  readonly nonce: string;
  verifier: string;
  readonly startedAt: number;
  readonly wallDeadline: number;
  readonly monoDeadline: number;
  readonly abort: AbortController;
  consumed: boolean;
}

export interface BuiltinManagementPorts extends BuiltinManagementWritePorts, ManagementHealthPort {
  /** Bind the selected gateway catalog so settings and Models share actual runtime availability. */
  readonly runtimeModelCatalog?: RuntimeModelCatalog;
  readonly client: IdentitySnapshotSqlClient;
  /** Transactional port for the same runtime role; enables durable domain reads. */
  readonly connection?: MigrationConnection;
  readonly origin: string;
  readonly now?: () => number;
  readonly monotonic?: () => number;
  readonly bootstrapSignup?: BuiltinManagementBootstrapSignupPort;
  readonly sso?: BuiltinManagementSsoConfiguration;
}

export function managementOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password)
    throw new Error('Invalid management origin');
  return value;
}

const securityHeaders = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'cross-origin-resource-policy': 'same-origin',
};

function response(status: number, body: unknown): Response {
  return Response.json(body, {
    status,
    headers: securityHeaders,
  });
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      ...securityHeaders,
      location,
    },
  });
}

function error(status: number, reason?: SelfServiceError['code']): Response {
  return response(status, {
    ...(reason ? { reason } : {}),
    error:
      status === 400
        ? 'invalid_request'
        : status === 401
          ? 'unauthorized'
          : status === 403
            ? 'forbidden'
            : status === 429
              ? 'try_later'
              : status === 404
                ? 'not_found'
                : status === 409
                  ? 'conflict'
                  : 'unavailable',
  });
}

function cookie(value: string, seconds: number): string {
  return `${cookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;
}

function ssoLoginCookie(value: string, seconds: number): string {
  return `${ssoLoginCookieName}=${value}; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=${seconds}`;
}

function clearSsoLoginCookie(): string {
  return ssoLoginCookie('', 0);
}

function withClearSsoLogin(res: Response): Response {
  res.headers.append('set-cookie', clearSsoLoginCookie());
  return res;
}

function isFormUrlEncoded(contentType: string | null): boolean {
  return (
    contentType === 'application/x-www-form-urlencoded' ||
    (contentType !== null &&
      /^application\/x-www-form-urlencoded;\s*charset=utf-8$/iu.test(contentType))
  );
}

async function readBoundedBytes(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal?.aborted) throw new Error();
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new Error();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    signal?.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

async function json(
  request: Request,
  maxBytes = 4096,
  rejectDuplicateKeys = false,
): Promise<Record<string, unknown>> {
  if (request.headers.get('content-type') !== 'application/json' || !request.body)
    throw new Error();
  const bytes = await readBoundedBytes(request.body, maxBytes, request.signal);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
  if (rejectDuplicateKeys && hasDuplicateJsonObjectKeys(text)) throw new Error();
  return value as Record<string, unknown>;
}

async function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: () => void = () => {};
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error());
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

function readSingleCookie(request: Request, name: string): string | undefined {
  const raw = request.headers.get('cookie') ?? '';
  if (raw.length > 8192) return undefined;
  const values = raw
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(`${name}=`));
  if (values.length !== 1) return undefined;
  const value = values[0]?.slice(name.length + 1) ?? '';
  return /^[A-Za-z0-9_-]{43}$/u.test(value) ? value : undefined;
}

/** Private read-only management boundary with optional explicitly configured OIDC/SSO login. */
export function createBuiltinManagementHandler(ports: BuiltinManagementPorts) {
  if (ports.bootstrapSignup !== undefined && !isValidBootstrapSignupPort(ports.bootstrapSignup)) {
    throw new Error('Invalid management bootstrap signup configuration');
  }
  const origin = managementOrigin(ports.origin);
  const host = new URL(origin).host;
  const now = ports.now ?? Date.now;
  const monotonic = ports.monotonic ?? (() => performance.now());
  const sso: ValidatedBuiltinManagementSso | undefined =
    ports.sso !== undefined
      ? validateBuiltinManagementSsoConfiguration(ports.sso, origin, now)
      : undefined;
  const bootstrapMethods = sso
    ? Object.freeze({
        standard: Object.freeze({ enabled: true }),
        sso: Object.freeze({ enabled: true, label: sso.displayLabel }),
      })
    : unconfiguredBootstrapMethods;

  const store = createBuiltinManagementStore(ports.client);
  const identity = createPostgresIdentitySnapshotStore(ports.client);
  const catalog = createPostgresModelCatalogReader(ports.client);
  const ssoBindings = sso ? createPostgresSsoIdentityBindingReader(ports.client) : undefined;
  const readback = createManagementReadback({
    now,
    ...(ports.connection ? { client: ports.client } : {}),
    ...(ports.readHealth ? { readHealth: ports.readHealth } : {}),
  });
  const operations = createBuiltinManagementOperations({
    ...(ports.guardrailEgress ? { guardrailEgress: ports.guardrailEgress } : {}),
    ...(ports.guardrailManagement ? { guardrailManagement: ports.guardrailManagement } : {}),
    client: ports.client,
    now: () => {
      const value = now();
      if (!Number.isSafeInteger(value) || value < 0) throw new Error();
      return value;
    },
    ...(ports.connection ? { connection: ports.connection } : {}),
    ...(ports.tokenWrites ? { tokenWrites: ports.tokenWrites } : {}),
    ...(ports.routingWrites ? { routingWrites: ports.routingWrites } : {}),
    ...(ports.providerAccounts ? { providerAccounts: ports.providerAccounts } : {}),
    ...(ports.selfService ? { selfService: ports.selfService } : {}),
    ...(ports.iamWrites ? { iamWrites: ports.iamWrites } : {}),
    ...(ports.jevChoice ? { jevChoice: ports.jevChoice } : {}),
    ...(ports.jevConfig ? { jevConfig: ports.jevConfig } : {}),
    ...(ports.jevFetcher ? { jevFetcher: ports.jevFetcher } : {}),
    ...(ports.jevHttpsRequest ? { jevHttpsRequest: ports.jevHttpsRequest } : {}),
    ...(ports.jevResolveHost ? { jevResolveHost: ports.jevResolveHost } : {}),
    ...(ports.targetStateStore ? { targetStateStore: ports.targetStateStore } : {}),
    ...(ports.traceStore ? { traceStore: ports.traceStore } : {}),
  });
  const sessions = new Map<string, Session>();
  const ssoTransactions = new Map<string, SsoTransaction>();
  const commitGuards = new WeakMap<Response, () => boolean>();
  const bootstrapConfigured = ports.bootstrapSignup !== undefined;
  let bootstrapGateOpen = bootstrapConfigured;
  let bootstrapTokenDigest: Buffer | undefined = ports.bootstrapSignup
    ? Buffer.from(ports.bootstrapSignup.tokenSha256)
    : undefined;
  let openBootstrapConnection = ports.bootstrapSignup?.openBootstrapConnection;
  let invalidBootstrapTokenAttempts = 0;
  let signupWindowStart = monotonic();
  let signupAttempts = 0;
  let signupInFlight = false;
  function closeBootstrapGate() {
    bootstrapGateOpen = false;
    bootstrapTokenDigest?.fill(0);
    bootstrapTokenDigest = undefined;
    openBootstrapConnection = undefined;
  }
  function throttleSignup(): boolean {
    const time = monotonic();
    if (!Number.isFinite(time) || time < signupWindowStart) return false;
    if (time - signupWindowStart >= 60000) {
      signupWindowStart = time;
      signupAttempts = 0;
    }
    if (signupAttempts >= signupMaxAttemptsPerMinute) return false;
    signupAttempts++;
    return true;
  }
  function protect(result: Response, guard: () => boolean): Response {
    commitGuards.set(result, guard);
    return result;
  }

  const attempts = new Map<string, { count: number; start: number }>();
  let globalStart = monotonic();
  let globalAttempts = 0;
  const passwordAttempts = new Map<string, { count: number; start: number }>();
  let passwordGlobalStart = monotonic();
  let passwordGlobalAttempts = 0;
  let activeRequests = 0;

  function alive(session: Session): boolean {
    const wall = now();
    const mono = monotonic();
    if (!Number.isFinite(wall) || !Number.isFinite(mono)) return false;
    if (
      wall < session.wall ||
      mono < session.mono ||
      wall < session.birth ||
      mono < session.monoBirth
    )
      return false;
    if (session.authMethod === 'sso') {
      const limit = session.absoluteLimitMs ?? 0;
      return limit > 0 && wall - session.birth < limit && mono - session.monoBirth < limit;
    }
    if (session.authMethod === 'standard') {
      return (
        wall - session.birth < absoluteMs &&
        mono - session.monoBirth < absoluteMs &&
        wall - session.wall < idleMs &&
        mono - session.mono < idleMs
      );
    }
    const controlWallEnd = session.controlDeadlineWall ?? session.birth + controlMs;
    const controlMonoEnd = session.controlDeadlineMono ?? session.monoBirth + controlMs;
    return (
      wall < controlWallEnd &&
      mono < controlMonoEnd &&
      wall - session.wall < idleMs &&
      mono - session.mono < idleMs
    );
  }

  function txAlive(tx: SsoTransaction): boolean {
    const wall = now();
    const mono = monotonic();
    return (
      Number.isFinite(wall) &&
      Number.isFinite(mono) &&
      wall >= tx.startedAt &&
      wall < tx.wallDeadline &&
      mono < tx.monoDeadline &&
      !tx.abort.signal.aborted
    );
  }

  function txActive(tx: SsoTransaction): boolean {
    const control = sessions.get(tx.controlKey);
    return (
      control !== undefined &&
      control.authMethod === undefined &&
      control.generation === tx.generation &&
      alive(control) &&
      txAlive(tx)
    );
  }

  function cancelControlTransactions(controlKey: string) {
    const control = sessions.get(controlKey);
    if (control) control.generation++;
    for (const [txKey, tx] of ssoTransactions) {
      if (tx.controlKey === controlKey) {
        tx.verifier = '';
        tx.abort.abort();
        ssoTransactions.delete(txKey);
      }
    }
  }

  function sweep() {
    for (const [key, session] of sessions) {
      if (!alive(session)) {
        cancelControlTransactions(key);
        sessions.delete(key);
      }
    }
    for (const [txKey, tx] of ssoTransactions) {
      if (!txActive(tx)) {
        tx.verifier = '';
        tx.abort.abort();
        ssoTransactions.delete(txKey);
      }
    }
  }

  function find(request: Request): { key: string; session: Session } | undefined {
    const value = readSingleCookie(request, cookieName);
    if (!value) return undefined;
    const key = digest(value);
    const session = sessions.get(key);
    if (!session) return undefined;
    if (!alive(session)) {
      cancelControlTransactions(key);
      sessions.delete(key);
      return undefined;
    }
    return { key, session };
  }

  function throttle(account: string): boolean {
    const time = monotonic();
    if (!Number.isFinite(time) || time < globalStart) return false;
    if (time - globalStart >= 60000) {
      globalStart = time;
      globalAttempts = 0;
    }
    for (const [key, value] of attempts) if (time - value.start >= 60000) attempts.delete(key);
    if (globalAttempts >= 20) return false;
    globalAttempts++;
    const value = attempts.get(account);
    if (value) {
      if (value.count >= 5) return false;
      value.count++;
    } else {
      if (attempts.size >= capacity) return false;
      attempts.set(account, { count: 1, start: time });
    }
    return true;
  }

  function throttlePasswordChange(principalId: string): boolean {
    const time = monotonic();
    if (!Number.isFinite(time) || time < passwordGlobalStart) return false;
    if (time - passwordGlobalStart >= 60000) {
      passwordGlobalStart = time;
      passwordGlobalAttempts = 0;
    }
    for (const [key, value] of passwordAttempts)
      if (time - value.start >= 60000) passwordAttempts.delete(key);
    if (passwordGlobalAttempts >= 30) return false;
    passwordGlobalAttempts++;
    const value = passwordAttempts.get(principalId);
    if (value) {
      if (value.count >= 10) return false;
      value.count++;
    } else {
      if (passwordAttempts.size >= capacity) return false;
      passwordAttempts.set(principalId, { count: 1, start: time });
    }
    return true;
  }

  function revokePrincipalSessions(targetPrincipalId: string, exceptKey?: string): number {
    let revoked = 0;
    for (const [key, session] of sessions) {
      if (
        key !== exceptKey &&
        session.authMethod !== undefined &&
        session.principalId === targetPrincipalId
      ) {
        const wasAlive = alive(session);
        cancelControlTransactions(key);
        sessions.delete(key);
        if (wasAlive) revoked++;
      }
    }
    return revoked;
  }

  async function fresh(session: Session) {
    return freshOn(session, store, identity, ssoBindings);
  }

  /** Re-verify session authority on one SQL client (runtime pool or a transaction). */
  async function freshOn(
    session: Session,
    credentials: Pick<ReturnType<typeof createBuiltinManagementStore>, 'credential'>,
    snapshots: ReturnType<typeof createPostgresIdentitySnapshotStore>,
    bindings: ReturnType<typeof createPostgresSsoIdentityBindingReader> | undefined,
  ) {
    if (!session.principalId) return undefined;
    if (session.authMethod === 'standard') {
      if (!session.account) return undefined;
      const credential = await credentials.credential(session.account);
      if (
        !credential?.enabled ||
        credential.principalId !== session.principalId ||
        credential.revision !== session.revision ||
        digest(credential.passwordRecord) !== session.passwordFingerprint
      )
        return undefined;
    } else if (session.authMethod === 'sso') {
      if (!bindings || !session.ssoIssuer || !session.ssoSubject) return undefined;
      const boundPrincipalId = await bindings.resolveHumanPrincipal({
        issuer: session.ssoIssuer,
        subject: session.ssoSubject,
      });
      if (boundPrincipalId !== session.principalId) return undefined;
    } else {
      return undefined;
    }
    const snapshot = await snapshots.loadSnapshot(session.principalId);
    if (!snapshot?.principal.active || snapshot.principal.kind !== 'human') return undefined;
    const policy = resolvePolicyAttachments(snapshot);
    if (!policy) throw new Error();
    return policy;
  }

  /** In-transaction identity check for owned configuration; throws when no longer authorized. */
  function transactionAuthenticator(session: Session) {
    return async (tx: MigrationTransaction): Promise<string> => {
      const policy = await freshOn(
        session,
        createBuiltinManagementStore(tx),
        createPostgresIdentitySnapshotStore(tx),
        sso ? createPostgresSsoIdentityBindingReader(tx) : undefined,
      );
      if (!policy || !session.principalId) throw new SsoManagementUnauthenticated();
      return session.principalId;
    };
  }

  function operationResponse(result: OperationResult): Response {
    if (result.kind === 'error') return error(result.status);
    if (result.kind === 'json') return response(result.status, result.body);
    return new Response(result.csv, {
      status: 200,
      headers: {
        ...securityHeaders,
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${result.filename}"`,
        'x-has-more': String(result.hasMore),
        ...(result.nextCursor === null ? {} : { 'x-next-cursor': result.nextCursor }),
      },
    });
  }

  const handle = async (
    request: Request,
    requestId: string,
    playground?: {
      deadlineAtMs: number;
      timeout: () => Response;
    },
  ): Promise<Response> => {
    if (activeRequests >= 64) return error(503);
    activeRequests++;
    let operation: ManagementAuthOperation = 'session';
    let clearLoginOnCatch = false;
    const audit = (
      outcome: ManagementAuthOutcome,
      principalId: string | null = null,
      policyVersions: readonly PolicyVersion[] | null = null,
      evidenceCorrelation?: EvidenceCorrelation,
    ) =>
      store.audit(operation, outcome, principalId, requestId, policyVersions, evidenceCorrelation);

    try {
      const url = new URL(request.url);
      if (ssoPaths.has(url.pathname) && !sso) return error(404);
      if (url.pathname === '/management/auth/signup' && !bootstrapConfigured) return error(404);

      // Separated Phase 2 SSO routes (only active when explicitly configured).
      if (sso && url.pathname === '/management/auth/sso/login') {
        operation = 'login';
        const secFetchUser = request.headers.get('sec-fetch-user');
        if (
          request.method !== 'POST' ||
          url.search ||
          url.hash ||
          url.href.includes('?') ||
          url.href.includes('#') ||
          request.signal.aborted ||
          request.headers.has('authorization') ||
          request.headers.has('transfer-encoding') ||
          request.headers.has('x-csrf-token') ||
          request.headers.get('host') !== host ||
          request.headers.get('origin') !== origin ||
          request.headers.get('sec-fetch-site') !== 'same-origin' ||
          request.headers.get('sec-fetch-mode') !== 'navigate' ||
          request.headers.get('sec-fetch-dest') !== 'document' ||
          (secFetchUser !== null && secFetchUser !== '?1') ||
          !isFormUrlEncoded(request.headers.get('content-type'))
        ) {
          await audit('denied');
          return error(403);
        }
        const found = find(request);
        if (!found || found.session.authMethod !== undefined || found.session.loginConsumed) {
          await audit('denied');
          return error(401);
        }
        // Mark bootstrap CSRF consumed before async body read to prevent concurrent replay.
        found.session.loginConsumed = true;
        const bodyBytes = await readBoundedBytes(request.body, 4096, request.signal);
        const form = new URLSearchParams(
          new TextDecoder('utf-8', { fatal: true }).decode(bodyBytes),
        );
        const suppliedCsrf = form.get('csrf');
        if (
          [...form.keys()].length !== 1 ||
          form.getAll('csrf').length !== 1 ||
          !suppliedCsrf ||
          !safeEqual(suppliedCsrf, found.session.csrf)
        ) {
          await audit('denied');
          return error(401);
        }
        sweep();
        if (
          request.signal.aborted ||
          sessions.get(found.key) !== found.session ||
          !alive(found.session)
        ) {
          await audit('denied');
          return error(401);
        }
        // Cancel any prior pending transaction for this control handle and bump generation.
        cancelControlTransactions(found.key);
        if (ssoTransactions.size >= ssoTransactionCapacity) {
          await audit('throttled');
          return error(429);
        }
        const wall = now();
        const mono = monotonic();
        if (!Number.isFinite(wall) || !Number.isFinite(mono)) return error(503);
        // Ensure backing control session stays valid for the full 120s SSO window without granting login authority.
        found.session.wall = wall;
        found.session.mono = mono;
        found.session.controlDeadlineWall = Math.max(
          found.session.birth + controlMs,
          wall + ssoTransactionMs,
        );
        found.session.controlDeadlineMono = Math.max(
          found.session.monoBirth + controlMs,
          mono + ssoTransactionMs,
        );
        const loginHandle = token();
        const txKey = digest(loginHandle);
        const tx: SsoTransaction = {
          controlKey: found.key,
          generation: found.session.generation,
          state: token(),
          nonce: token(),
          verifier: token(),
          startedAt: wall,
          wallDeadline: wall + ssoTransactionMs,
          monoDeadline: mono + ssoTransactionMs,
          abort: new AbortController(),
          consumed: false,
        };
        ssoTransactions.set(txKey, tx);
        const target = new URL(sso.authorizationEndpoint);
        for (const [param, value] of Object.entries({
          response_type: 'code',
          response_mode: 'form_post',
          client_id: sso.clientId,
          redirect_uri: sso.callbackUri,
          scope: 'openid',
          state: tx.state,
          nonce: tx.nonce,
          code_challenge: sha256Base64Url(tx.verifier),
          code_challenge_method: 'S256',
          prompt: 'login',
          max_age: '0',
        }))
          target.searchParams.set(param, value);
        const res = redirect(target.href);
        res.headers.append('set-cookie', ssoLoginCookie(loginHandle, ssoTransactionMs / 1000));
        return protect(
          res,
          () =>
            !request.signal.aborted &&
            ssoTransactions.get(txKey) === tx &&
            !tx.consumed &&
            txActive(tx),
        );
      }

      if (sso && url.pathname === '/management/auth/sso/callback') {
        operation = 'login';
        const loginHandle = readSingleCookie(request, ssoLoginCookieName);
        const loginKey = loginHandle ? digest(loginHandle) : undefined;
        const secFetchSite = request.headers.get('sec-fetch-site');
        const secFetchUser = request.headers.get('sec-fetch-user');
        // Validate untrusted Origin / Fetch Metadata provenance FIRST without mutating victim state or cookie.
        if (
          request.method !== 'POST' ||
          url.search ||
          url.hash ||
          url.href.includes('?') ||
          url.href.includes('#') ||
          request.signal.aborted ||
          request.headers.has('authorization') ||
          request.headers.has('transfer-encoding') ||
          request.headers.get('host') !== host ||
          request.headers.get('origin') !== sso.issuerOrigin ||
          request.headers.get('sec-fetch-mode') !== 'navigate' ||
          request.headers.get('sec-fetch-dest') !== 'document' ||
          !['cross-site', 'same-site', 'same-origin'].includes(secFetchSite ?? '') ||
          (secFetchUser !== null && secFetchUser !== '?1') ||
          !isFormUrlEncoded(request.headers.get('content-type'))
        ) {
          await audit('denied');
          return error(403);
        }

        sweep();
        const tx = loginKey ? ssoTransactions.get(loginKey) : undefined;
        if (!tx || tx.consumed || !txActive(tx)) {
          await audit('denied');
          return withClearSsoLogin(error(401));
        }

        const exchangeStartWall = now();
        const exchangeStartMono = monotonic();
        const exchangeWallDeadline = exchangeStartWall + ssoExchangeTimeoutMs;
        const exchangeMonoDeadline = exchangeStartMono + ssoExchangeTimeoutMs;
        const exchangeSignal = AbortSignal.any([
          tx.abort.signal,
          request.signal,
          AbortSignal.timeout(ssoExchangeTimeoutMs),
        ]);
        const exchangeLive = () => {
          const w = now();
          const m = monotonic();
          return (
            Number.isFinite(w) &&
            Number.isFinite(m) &&
            w >= exchangeStartWall &&
            m >= exchangeStartMono &&
            w < exchangeWallDeadline &&
            m < exchangeMonoDeadline &&
            !exchangeSignal.aborted
          );
        };

        // Parse bounded form body and enforce RFC 9207 `iss` + `state` BEFORE atomically consuming tx.
        let bytes: Buffer;
        try {
          bytes = await readBoundedBytes(request.body, 32768, exchangeSignal);
        } catch {
          await audit('denied');
          return error(401);
        }

        let form: URLSearchParams;
        try {
          form = new URLSearchParams(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        } catch {
          await audit('denied');
          return error(401);
        }

        const allowedCallbackFields = new Set([
          'iss',
          'state',
          'code',
          'error',
          'error_description',
          'error_uri',
          'session_state',
        ]);
        for (const field of form.keys()) {
          if (!allowedCallbackFields.has(field) || form.getAll(field).length !== 1) {
            await audit('denied');
            return error(401);
          }
        }

        // Enforce RFC 9207 `iss` on BOTH success and error responses before transaction consumption or exchange.
        const callbackIss = form.get('iss');
        const callbackState = form.get('state');
        const callbackCode = form.get('code');
        if (
          callbackIss !== sso.issuer ||
          !callbackState ||
          !safeEqual(callbackState, tx.state) ||
          !exchangeLive()
        ) {
          await audit('denied');
          return error(401);
        }

        // Atomically consume transaction ONCE after provenance, RFC 9207 `iss`, and `state` are verified.
        if (tx.consumed || !txActive(tx)) {
          await audit('denied');
          return withClearSsoLogin(error(401));
        }
        tx.consumed = true;
        clearLoginOnCatch = true;

        try {
          if (form.has('error') || !callbackCode || callbackCode.length > 4096) {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          const secret = sso.readClientSecret();

          const basicAuth = Buffer.from(
            `${encodeURIComponent(sso.clientId)}:${encodeURIComponent(secret)}`,
          ).toString('base64');

          let upstream: Response;
          try {
            const exchangePromise = sso.exchangeCode(sso.tokenEndpoint, {
              method: 'POST',
              headers: {
                authorization: `Basic ${basicAuth}`,
                'content-type': 'application/x-www-form-urlencoded',
                accept: 'application/json',
              },
              body: new URLSearchParams({
                grant_type: 'authorization_code',
                code: callbackCode,
                redirect_uri: sso.callbackUri,
                code_verifier: tx.verifier,
              }).toString(),
              redirect: 'error',
              credentials: 'omit',
              cache: 'no-store',
              signal: exchangeSignal,
            });
            void exchangePromise.then(
              (res) => {
                if (exchangeSignal.aborted) void res.body?.cancel().catch(() => {});
              },
              () => {},
            );
            upstream = await cancellable(exchangePromise, exchangeSignal);
          } catch {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          const upstreamType = upstream.headers.get('content-type') ?? '';
          if (
            upstream.status !== 200 ||
            upstream.redirected ||
            upstream.headers.has('location') ||
            !/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(upstreamType)
          ) {
            void upstream.body?.cancel().catch(() => {});
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          let tokenPayload: unknown;
          try {
            const responseBytes = await readBoundedBytes(upstream.body, 65536, exchangeSignal);
            tokenPayload = JSON.parse(
              new TextDecoder('utf-8', { fatal: true }).decode(responseBytes),
            );
          } catch {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          // Explicitly validate access_token + id_token only; any refresh_token is discarded.
          if (
            !tokenPayload ||
            typeof tokenPayload !== 'object' ||
            Array.isArray(tokenPayload) ||
            !('token_type' in tokenPayload) ||
            !('access_token' in tokenPayload) ||
            !('id_token' in tokenPayload) ||
            tokenPayload.token_type !== 'Bearer' ||
            typeof tokenPayload.access_token !== 'string' ||
            typeof tokenPayload.id_token !== 'string'
          ) {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          const verified = await sso.validateTokens(
            tokenPayload.access_token,
            tokenPayload.id_token,
            tx.nonce,
            tx.startedAt,
          );
          if (!verified) {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          if (!ssoBindings) throw new Error('SSO identity binding reader unavailable');
          let principalId: string | undefined;
          try {
            principalId = await ssoBindings.resolveHumanPrincipal({
              issuer: verified.issuer,
              subject: verified.subject,
            });
          } catch (err) {
            if (err instanceof SsoIdentityBindingUnavailable) throw err;
            await audit('denied');
            return withClearSsoLogin(error(401));
          }
          if (!principalId) {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          const snapshot = await identity.loadSnapshot(principalId);
          if (!snapshot?.principal.active || snapshot.principal.kind !== 'human') {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }
          const policy = resolvePolicyAttachments(snapshot);
          if (!policy) throw new Error();

          // Recheck control generation, cancellation, and dual deadlines after exchange.
          const postExchangeWall = now();
          if (
            !exchangeLive() ||
            !txActive(tx) ||
            verified.expiresAt <= postExchangeWall ||
            sessions.size > capacity
          ) {
            await audit('denied');
            return withClearSsoLogin(error(401));
          }

          // Await durable PostgreSQL audit BEFORE committing unified management session.
          await audit('allowed', principalId);

          // Recheck control generation & deadlines immediately after durable audit completes.
          const commitWall = now();
          const commitMono = monotonic();
          const remainingMs = Math.min(verified.expiresAt - commitWall, ssoSessionMaxMs);
          if (
            !Number.isFinite(commitWall) ||
            !Number.isFinite(commitMono) ||
            !exchangeLive() ||
            !txActive(tx) ||
            remainingMs <= 0
          ) {
            return withClearSsoLogin(error(401));
          }

          sessions.delete(tx.controlKey);
          sweep();
          if (sessions.size >= capacity) throw new Error('Management session capacity unavailable');

          const rawSession = token();
          const sessionKey = digest(rawSession);
          const ssoSession: Session = {
            sessionId: newSessionId(),
            authMethod: 'sso',
            principalId,
            ssoIssuer: verified.issuer,
            ssoSubject: verified.subject,
            csrf: token(),
            generation: 0,
            birth: commitWall,
            monoBirth: commitMono,
            wall: commitWall,
            mono: commitMono,
            absoluteLimitMs: remainingMs,
          };
          sessions.set(sessionKey, ssoSession);

          const res = redirect('/management');
          res.headers.append('set-cookie', clearSsoLoginCookie());
          res.headers.append(
            'set-cookie',
            cookie(rawSession, Math.max(1, Math.floor(remainingMs / 1000))),
          );
          return protect(
            res,
            () =>
              !request.signal.aborted &&
              sessions.get(sessionKey) === ssoSession &&
              alive(ssoSession),
          );
        } finally {
          tx.verifier = '';
          tx.abort.abort();
          if (loginKey) ssoTransactions.delete(loginKey);
        }
      }

      if (sso && url.pathname === '/management/auth/sso/cancel') {
        operation = 'logout';
        if (
          request.method !== 'POST' ||
          url.search ||
          url.hash ||
          url.href.includes('?') ||
          url.href.includes('#') ||
          request.signal.aborted ||
          request.headers.has('authorization') ||
          request.headers.has('transfer-encoding') ||
          request.headers.get('host') !== host ||
          request.headers.get('origin') !== origin ||
          request.headers.get('sec-fetch-site') !== 'same-origin' ||
          request.headers.get('sec-fetch-mode') !== 'same-origin' ||
          request.headers.get('sec-fetch-dest') !== 'empty' ||
          request.headers.has('sec-fetch-user') ||
          !hasManagementHeader(request.headers) ||
          request.headers.get('accept') !== 'application/json'
        ) {
          await audit('denied');
          return error(403);
        }
        const found = find(request);
        if (!found || found.session.authMethod !== undefined) {
          await audit('denied');
          return error(401);
        }
        let suppliedCsrf: string | null = null;
        const contentLength = request.headers.get('content-length');
        const hasBody = request.body !== null && contentLength !== null && contentLength !== '0';
        try {
          if (hasBody) {
            const body = await json(request);
            if (Object.keys(body).some((k) => k !== 'csrf') || typeof body.csrf !== 'string') {
              await audit('denied');
              return error(403);
            }
            suppliedCsrf = body.csrf;
          } else if (request.body !== null) {
            const bytes = await readBoundedBytes(request.body, 4096, request.signal);
            if (bytes.length > 0) {
              if (request.headers.get('content-type') !== 'application/json') {
                await audit('denied');
                return error(403);
              }
              const parsed: unknown = JSON.parse(
                new TextDecoder('utf-8', { fatal: true }).decode(bytes),
              );
              if (
                !parsed ||
                typeof parsed !== 'object' ||
                Array.isArray(parsed) ||
                Object.keys(parsed).some((k) => k !== 'csrf') ||
                typeof (parsed as Record<string, unknown>).csrf !== 'string'
              ) {
                await audit('denied');
                return error(403);
              }
              suppliedCsrf = (parsed as Record<string, unknown>).csrf as string;
            } else {
              suppliedCsrf = request.headers.get('x-csrf-token');
            }
          } else {
            suppliedCsrf = request.headers.get('x-csrf-token');
          }
        } catch {
          await audit('denied');
          return error(403);
        }
        if (!suppliedCsrf || !safeEqual(suppliedCsrf, found.session.csrf)) {
          await audit('denied');
          return error(403);
        }
        found.session.loginConsumed = true;
        cancelControlTransactions(found.key);
        clearLoginOnCatch = true;
        await audit('allowed', null);
        const res = response(200, { cancelled: true });
        res.headers.append('set-cookie', clearSsoLoginCookie());
        return res;
      }

      const routes: Record<string, ManagementAuthOperation> = {
        '/management/auth/bootstrap': 'session',
        '/management/auth/session': 'session',
        '/management/auth/login': 'login',
        '/management/auth/logout': 'logout',
        '/management/auth/signup': 'enroll',
        '/management/v1/me': 'principal',
        '/management/v1/models': 'models',
      };
      const domain: DomainRoute | undefined =
        url.pathname === '/management/v1/routing/jev'
          ? request.method === 'PUT'
            ? 'routing-jev-write'
            : request.method === 'DELETE'
              ? 'routing-jev-delete'
              : 'routing-jev-read'
          : url.pathname === '/management/v1/routing/guardrails'
            ? request.method === 'PUT'
              ? 'routing-guardrails-write'
              : 'routing-guardrails-read'
            : (domainRoutes[url.pathname] ??
              (url.pathname.startsWith(modelDetailPrefix) ? 'model-detail' : undefined));
      const route =
        domain === 'model-detail' ? 'models' : domain ? 'session' : routes[url.pathname];
      if (!route) return error(404);
      if (
        ((domain?.startsWith('registered-models-') ||
          domain?.startsWith('router-models-') ||
          domain === 'provider-models-discover' ||
          domain === 'playground-test') &&
          !ports.selfService) ||
        ((domain === 'registered-models-evidence' ||
          domain === 'registered-models-evidence-write' ||
          domain === 'registered-models-quota-observations') &&
          !ports.selfService?.evidence) ||
        (domain === 'usage' && !operations.wired('usage')) ||
        (domain === 'audit' && !operations.wired('audit')) ||
        (domain === 'overview' && !operations.wired('overview')) ||
        (domain === 'token-list' && !operations.wired('overview')) ||
        ((domain === 'token-issue' || domain === 'token-revoke') && !operations.wired('tokens')) ||
        ((domain === 'provider-accounts-list' || domain === 'provider-accounts-write') &&
          !operations.wired('provider-accounts')) ||
        ((domain === 'iam-users-list' ||
          domain === 'iam-groups-list' ||
          domain === 'iam-roles-list' ||
          domain === 'iam-policies-list' ||
          domain === 'iam-catalog' ||
          domain === 'iam-simulate') &&
          !operations.wired('iam')) ||
        ((domain === 'iam-users-write' ||
          domain === 'iam-groups-write' ||
          domain === 'iam-roles-write' ||
          domain === 'iam-roles-assume' ||
          domain === 'iam-policies-write') &&
          !operations.wired('iam-writes')) ||
        (domain === 'account-password' && !operations.wired('password-change')) ||
        ((domain === 'routing-dry-run' ||
          domain === 'routing-state' ||
          domain === 'routing-state-reset' ||
          domain === 'routing-traces' ||
          domain === 'routing-jev-read' ||
          domain === 'routing-jev-write' ||
          domain === 'routing-jev-delete' ||
          domain === 'routing-jev-test') &&
          !operations.wired('routing-runtime')) ||
        ((domain === 'routing-read' ||
          domain === 'routing-create' ||
          domain === 'routing-save' ||
          domain === 'routing-publish') &&
          !operations.wired('configuration', domain.slice('routing-'.length)))
      )
        return error(404);
      operation = route;
      const queryRoute =
        domain === 'registered-models-list' ||
        domain === 'registered-models-evidence' ||
        domain === 'registered-models-quota-observations' ||
        domain === 'usage' ||
        domain === 'audit' ||
        domain === 'health' ||
        domain === 'routing-traces';
      const mutation =
        operation === 'login' ||
        operation === 'logout' ||
        operation === 'enroll' ||
        (domain !== undefined &&
          domain !== 'usage' &&
          domain !== 'audit' &&
          domain !== 'health' &&
          domain !== 'reservations' &&
          domain !== 'overview' &&
          domain !== 'token-list' &&
          domain !== 'model-detail' &&
          domain !== 'provider-accounts-list' &&
          domain !== 'registered-models-list' &&
          domain !== 'registered-models-evidence' &&
          domain !== 'registered-models-quota-observations' &&
          domain !== 'registered-models-registry' &&
          domain !== 'router-models-list' &&
          domain !== 'providers-catalog' &&
          domain !== 'iam-users-list' &&
          domain !== 'iam-groups-list' &&
          domain !== 'iam-roles-list' &&
          domain !== 'iam-policies-list' &&
          domain !== 'iam-catalog' &&
          domain !== 'account-sessions-list' &&
          domain !== 'routing-state' &&
          domain !== 'routing-traces' &&
          domain !== 'routing-jev-read' &&
          domain !== 'routing-guardrails-read');
      const expectedMethod =
        domain === 'routing-jev-write' || domain === 'routing-guardrails-write'
          ? 'PUT'
          : domain === 'routing-jev-delete'
            ? 'DELETE'
            : mutation
              ? 'POST'
              : 'GET';
      if (
        request.method !== expectedMethod ||
        (url.search && (!queryRoute || url.search.length > 2049)) ||
        url.hash ||
        request.signal.aborted ||
        request.headers.has('authorization') ||
        request.headers.has('transfer-encoding') ||
        (!mutation &&
          (request.body !== null || !['0', null].includes(request.headers.get('content-length'))))
      ) {
        await audit('denied');
        return error(403);
      }
      const suppliedOrigin = request.headers.get('origin');
      if (
        request.headers.get('host') !== host ||
        request.headers.get('sec-fetch-site') !== 'same-origin' ||
        request.headers.get('sec-fetch-mode') !== 'same-origin' ||
        request.headers.get('sec-fetch-dest') !== 'empty' ||
        request.headers.has('sec-fetch-user') ||
        !hasManagementHeader(request.headers) ||
        request.headers.get('accept') !== 'application/json' ||
        (mutation
          ? suppliedOrigin !== origin
          : suppliedOrigin !== null && suppliedOrigin !== origin)
      ) {
        await audit('denied');
        return error(403);
      }
      const found = find(request);
      if (url.pathname === '/management/auth/bootstrap') {
        sweep();
        if (found?.session.authMethod !== undefined || sessions.size >= capacity) return error(429);
        let signupEnabled = false;
        if (bootstrapGateOpen) {
          const hasCredentials = await store.hasCredentials();
          if (hasCredentials) closeBootstrapGate();
          else signupEnabled = true;
        }
        if (found) {
          cancelControlTransactions(found.key);
          sessions.delete(found.key);
        }
        const raw = token();
        const wall = now();
        const mono = monotonic();
        const csrf = token();
        if (!Number.isFinite(wall) || !Number.isFinite(mono)) return error(503);
        const control: Session = {
          csrf,
          generation: 0,
          birth: wall,
          monoBirth: mono,
          wall,
          mono,
        };
        const key = digest(raw);
        sessions.set(key, control);
        const result = response(200, {
          csrf,
          methods: bootstrapMethods,
          signup: { enabled: signupEnabled },
        });
        result.headers.set('set-cookie', cookie(raw, 300));
        return protect(
          result,
          () => !request.signal.aborted && sessions.get(key) === control && alive(control),
        );
      }
      if (operation === 'enroll') {
        if (!bootstrapGateOpen || !bootstrapTokenDigest || !openBootstrapConnection) {
          await audit('denied');
          return error(403);
        }
        if (!found || found.session.authMethod !== undefined || found.session.loginConsumed) {
          await audit('denied');
          return error(401);
        }
        // Consume one-use control session before async parsing, hashing or SQL.
        found.session.loginConsumed = true;
        cancelControlTransactions(found.key);
        sessions.delete(found.key);
        let body: Record<string, unknown>;
        try {
          body = await json(request);
        } catch {
          await audit('denied');
          return error(403);
        }
        if (
          Object.keys(body).some(
            (key) => !['account', 'password', 'bootstrapToken', 'csrf'].includes(key),
          ) ||
          typeof body.account !== 'string' ||
          typeof body.password !== 'string' ||
          typeof body.bootstrapToken !== 'string' ||
          typeof body.csrf !== 'string'
        ) {
          await audit('denied');
          return error(403);
        }
        if (!timingSafeEqual(digestBytes(body.csrf), digestBytes(found.session.csrf))) {
          await audit('denied');
          return error(403);
        }
        if (!throttleSignup()) {
          await audit('throttled');
          return error(429);
        }
        const suppliedTokenDigest = digestBytes(body.bootstrapToken);
        const tokenMatched =
          bootstrapTokenDigest !== undefined &&
          suppliedTokenDigest.byteLength === bootstrapTokenDigest.byteLength &&
          timingSafeEqual(suppliedTokenDigest, bootstrapTokenDigest);
        if (!tokenMatched) {
          invalidBootstrapTokenAttempts++;
          if (invalidBootstrapTokenAttempts >= signupMaxInvalidTokens) {
            closeBootstrapGate();
            await audit('throttled');
            return error(429);
          }
          await audit('denied');
          return error(401);
        }
        if (!validManagementAccount(body.account) || !validManagementPassword(body.password)) {
          await audit('denied');
          return error(400);
        }
        if (signupInFlight) {
          await audit('denied');
          return error(403);
        }
        signupInFlight = true;
        try {
          if (await store.hasCredentials()) {
            closeBootstrapGate();
            await audit('denied');
            return error(403);
          }
          const passwordRecord = await hashManagementPassword(body.password);
          if (!bootstrapGateOpen || !openBootstrapConnection || request.signal.aborted) {
            await audit('denied');
            return error(403);
          }
          const writer = await openBootstrapConnection();
          let committed = false;
          try {
            const enrolled = await bootstrapFirstOwner(
              writer,
              body.account,
              passwordRecord,
              requestId,
            );
            if (enrolled.status === 'already_initialized') {
              closeBootstrapGate();
              await audit('denied');
              return error(403);
            }
            if (enrolled.status === 'principal_conflict') {
              await audit('denied');
              return error(403);
            }
            committed = true;
            closeBootstrapGate();
            const result = response(201, { enrolled: true, principalId: enrolled.principalId });
            result.headers.set('set-cookie', cookie('', 0));
            return result;
          } finally {
            if (committed) await writer.close().catch(() => {});
            else await writer.close();
          }
        } finally {
          signupInFlight = false;
        }
      }
      if (operation === 'login') {
        if (!found || found.session.authMethod !== undefined || found.session.loginConsumed) {
          await audit('denied');
          return error(401);
        }
        // Consume before asynchronous parsing, hashing or SQL; concurrent replay cannot log in.
        found.session.loginConsumed = true;
        cancelControlTransactions(found.key);
        sessions.delete(found.key);
        const body = await json(request);
        if (
          Object.keys(body).some((k) => !['csrf', 'account', 'password'].includes(k)) ||
          typeof body.csrf !== 'string' ||
          !safeEqual(body.csrf, found.session.csrf) ||
          typeof body.account !== 'string' ||
          !validManagementAccount(body.account) ||
          typeof body.password !== 'string'
        ) {
          await audit('denied');
          return error(401);
        }
        if (!throttle(body.account)) {
          await audit('throttled');
          return error(429);
        }
        const credential = await store.credential(body.account);
        const verified = await verifyManagementPassword(body.password, credential?.passwordRecord);
        if (!verified || !credential?.enabled) {
          await audit('denied');
          return error(401);
        }
        const candidate: Session = {
          sessionId: newSessionId(),
          authMethod: 'standard',
          account: credential.account,
          principalId: credential.principalId,
          revision: credential.revision,
          passwordFingerprint: digest(credential.passwordRecord),
          csrf: token(),
          generation: 0,
          birth: now(),
          monoBirth: monotonic(),
          wall: now(),
          mono: monotonic(),
        };
        if (!(await fresh(candidate))) {
          await audit('denied');
          return error(401);
        }
        await audit('allowed', credential.principalId);
        sweep();
        if (
          request.signal.aborted ||
          !alive(found.session) ||
          !alive(candidate) ||
          sessions.size >= capacity
        )
          return error(503);
        const raw = token();
        const key = digest(raw);
        sessions.set(key, candidate);
        const result = response(200, { principalId: credential.principalId, csrf: candidate.csrf });
        result.headers.set('set-cookie', cookie(raw, absoluteMs / 1000));
        return protect(
          result,
          () => !request.signal.aborted && sessions.get(key) === candidate && alive(candidate),
        );
      }
      if (!found || found.session.authMethod === undefined) {
        await audit('denied');
        return error(401);
      }
      if (operation === 'logout') {
        const body = await json(request);
        if (
          Object.keys(body).some((k) => k !== 'csrf') ||
          typeof body.csrf !== 'string' ||
          !safeEqual(body.csrf, found.session.csrf)
        ) {
          await audit('denied');
          return error(403);
        }
        cancelControlTransactions(found.key);
        sessions.delete(found.key);
        await audit('allowed', found.session.principalId ?? null);
        const result = response(200, { signedOut: true });
        result.headers.append('set-cookie', cookie('', 0));
        result.headers.append('set-cookie', clearSsoLoginCookie());
        return result;
      }
      if (mutation) {
        const suppliedCsrf = request.headers.get('x-csrf-token');
        if (!suppliedCsrf || !safeEqual(suppliedCsrf, found.session.csrf)) {
          await audit('denied', found.session.principalId ?? null);
          return error(403);
        }
      }
      const policy = await fresh(found.session);
      if (!policy) {
        cancelControlTransactions(found.key);
        sessions.delete(found.key);
        await audit('denied');
        return error(401);
      }
      const principalId = found.session.principalId ?? '';
      const commit = (result: Response, evidenceCurrent: () => boolean = () => true) => {
        const { key, session } = found;
        if (request.signal.aborted || sessions.get(key) !== session || !alive(session))
          return error(401);
        if (!evidenceCurrent()) return error(503);
        found.session.wall = now();
        found.session.mono = monotonic();
        return protect(
          result,
          () =>
            !request.signal.aborted &&
            sessions.get(key) === session &&
            alive(session) &&
            evidenceCurrent(),
        );
      };
      if (domain === 'model-detail') {
        let alias: string | undefined;
        try {
          alias = decodeURIComponent(url.pathname.slice(modelDetailPrefix.length));
        } catch {
          alias = undefined;
        }
        const selfServiceModel =
          alias === undefined
            ? undefined
            : (
                await ports.selfService?.runtime.listPublishedModels({
                  id: principalId,
                  active: true,
                  statements: policy.statements,
                })
              )?.find((model) => model.alias === alias);
        const model =
          selfServiceModel ??
          (alias !== undefined && alias.length <= 256 && catalogAlias.test(alias)
            ? ports.runtimeModelCatalog
              ? await ports.runtimeModelCatalog.findPublishedModel(alias, {
                  id: principalId,
                  active: true,
                  statements: policy.statements,
                })
              : await catalog.findPublishedModel(alias)
            : undefined);
        const visible =
          model?.enabled === true &&
          model.routes.some(
            (candidateRoute) =>
              authorizeCandidates({
                principalActive: true,
                modelAlias: model.alias,
                routeKind: candidateRoute.kind,
                candidates: candidateRoute.candidates,
                statements: policy.statements,
              }).candidates.length > 0,
          ) &&
          isStrictChatPublishedModel(model);
        await audit(visible ? 'allowed' : 'denied', principalId, policy.policyVersions);
        return commit(visible ? response(200, projectSsoCatalogModel(model)) : error(404));
      }
      if (domain !== undefined) {
        if (domain === 'health' || domain === 'reservations') {
          const result = await readback.read(
            domain,
            {
              id: principalId,
              statements: policy.statements,
              policyVersions: policy.policyVersions,
            },
            url.search,
          );
          await audit(
            result.kind === 'json' ? 'allowed' : result.status === 403 ? 'denied' : 'unavailable',
            principalId,
            policy.policyVersions,
            result.kind === 'json' ? result.evidenceCorrelation : undefined,
          );
          return commit(
            operationResponse(result),
            () =>
              result.kind === 'error' ||
              (now() >= result.observedAt && now() < result.releaseBefore),
          );
        }
        const actor = {
          id: principalId,
          statements: policy.statements,
          policyVersions: policy.policyVersions,
        };
        if (
          domain.startsWith('registered-models-') ||
          domain.startsWith('router-models-') ||
          domain === 'provider-models-discover' ||
          domain === 'playground-test'
        ) {
          const service = ports.selfService;
          if (!service) return commit(error(404));
          const context = {
            actorId: principalId,
            requestId,
            policyVersions: policy.policyVersions,
          };
          const read =
            domain === 'registered-models-list' ||
            domain === 'registered-models-registry' ||
            domain === 'registered-models-evidence' ||
            domain === 'registered-models-quota-observations' ||
            domain === 'router-models-list';
          try {
            if (!operations.authorizeProviderAccounts(actor, read ? 'list' : 'write')) {
              await service.models.audit(context, domain, 'denied');
              await audit('denied', principalId, policy.policyVersions);
              return commit(error(403));
            }
            let data: unknown;
            let status = 200;
            if (domain === 'registered-models-list')
              data = {
                ...(url.search
                  ? await service.models.listModelPage(url.searchParams)
                  : await (async () => {
                      const full = await service.models.listProjectedModelsWithHealth();
                      const suppressedModelIds = full.data
                        .filter(
                          (model) =>
                            model.modality !== 'embeddings' &&
                            model.execution.routingEligibility === 'unsupported_modality',
                        )
                        .map((model) => model.id);
                      return {
                        object: 'list' as const,
                        data: full.data,
                        inventoryCount: full.data.length,
                        suppressedModelIds,
                        healthStorage: full.healthStorage,
                      };
                    })()),
                limit: MODEL_LIMIT,
                accounts: await service.models.listAccountEligibility(),
                sharedMetadata: await service.models.sharedMetadataStatus(),
                ...(service.runtime.embeddings.enabled
                  ? { embeddings: await service.runtime.embeddings.configuration.read() }
                  : {}),
              };
            else if (domain === 'registered-models-registry') {
              const { providers, ...registry } = await service.models.registry();
              data = {
                registry: {
                  ...registry,
                  providers: providers.map(({ credentialRef: _secret, ...provider }) => provider),
                },
              };
            } else if (domain === 'router-models-list')
              data = {
                ...(await service.models.listRouters()),
                ...(service.runtime.embeddings.enabled
                  ? { embeddings: await service.runtime.embeddings.configuration.read() }
                  : {}),
              };
            else if (domain === 'registered-models-evidence') {
              const evidence = service.evidence;
              if (!evidence) return commit(error(404));
              const modelId = parseEvidenceQueryId('modelId', url.search);
              if (!modelId) throw new SelfServiceError(400);
              const result = await evidence.readModelEvidence(modelId);
              if (result.status === 'ok') data = result.body;
              else if (result.status === 'invalid') throw new SelfServiceError(400);
              else if (result.status === 'not_found') throw new SelfServiceError(404);
              else throw new SelfServiceError(503);
            } else if (domain === 'registered-models-quota-observations') {
              const evidence = service.evidence;
              if (!evidence) return commit(error(404));
              const accountId = parseEvidenceQueryId('accountId', url.search);
              if (!accountId) throw new SelfServiceError(400);
              data = await evidence.readQuotaObservations(accountId);
            } else {
              let body: Record<string, unknown>;
              try {
                body = await json(
                  request,
                  // Playground conversations carry their whole history; model limits still apply.
                  domain === 'router-models-save'
                    ? ROUTER_MODELS_MAX_BYTES
                    : domain === 'registered-models-write' || domain === 'playground-test'
                      ? 262144
                      : domain === 'registered-models-reset-health' ||
                          domain === 'registered-models-probe'
                        ? 4096
                        : 32768,
                );
              } catch {
                throw new SelfServiceError(400);
              }
              if (sessions.get(found.key) !== found.session || !alive(found.session))
                return error(401);
              if (domain === 'registered-models-write') {
                await audit('allowed', principalId, policy.policyVersions);
                if (body.action === 'embedding-activation') {
                  const { action: _action, ...binding } = body;
                  data = await service.runtime.embeddings.configuration.writeModel(
                    context,
                    binding,
                  );
                } else data = await service.models.writeModel(context, body);
                status = body.action === 'create' ? 201 : 200;
              } else if (domain === 'registered-models-evidence-write') {
                const evidence = service.evidence;
                if (!evidence) return commit(error(404));
                await audit('allowed', principalId, policy.policyVersions);
                const result = await evidence.writeModelEvidence(context, body);
                if (result.status === 'ok') {
                  data = result.body;
                  status = 200;
                } else {
                  const failureStatus =
                    result.status === 'invalid'
                      ? 400
                      : result.status === 'not_found'
                        ? 404
                        : result.status === 'conflict'
                          ? 409
                          : 503;
                  return commit(operationResponse({ kind: 'error', status: failureStatus }));
                }
              } else if (domain === 'router-models-save') {
                if (
                  evaluate({
                    principalActive: true,
                    principalId,
                    statements: actor.statements,
                    action: 'routing:PublishConfiguration',
                    resource: 'routing-configuration:organization',
                  }).effect !== 'Allow'
                ) {
                  await service.models.audit(context, domain, 'denied');
                  await audit('denied', principalId, policy.policyVersions);
                  return commit(error(403));
                }
                await audit('allowed', principalId, policy.policyVersions);
                if (body.action === 'embedding-routing') {
                  const { action: _action, ...routing } = body;
                  data = await service.runtime.embeddings.configuration.saveRouting(
                    context,
                    routing,
                  );
                } else data = await service.models.saveRouters(context, body);
              } else if (domain === 'registered-models-reset-health') {
                await audit('allowed', principalId, policy.policyVersions);
                data = await service.models.resetModelHealth(context, body);
              } else if (domain === 'registered-models-probe') {
                if (
                  Object.keys(body).some(
                    (key) => !['id', 'expectedRevision', 'confirmBillingRisk'].includes(key),
                  ) ||
                  typeof body.id !== 'string' ||
                  !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(body.id) ||
                  typeof body.expectedRevision !== 'string' ||
                  !/^[0-9a-f]{64}$/u.test(body.expectedRevision) ||
                  body.confirmBillingRisk !== true
                )
                  throw new SelfServiceError(400);
                await audit('allowed', principalId, policy.policyVersions);
                service.runtime.admitManagement(principalId);
                const probed = await service.runtime.probeModel({
                  ...(ports.guardrailEgress ? { guardrailEgress: ports.guardrailEgress } : {}),
                  principal: {
                    id: principalId,
                    active: true,
                    statements: policy.statements,
                    policyVersions: policy.policyVersions,
                    credentialId: 'management-session',
                  },
                  id: body.id,
                  expectedRevision: body.expectedRevision,
                  confirmBillingRisk: true,
                  signal: request.signal,
                  requestId,
                });
                if (probed.cancelled) throw new SelfServiceError(503);
                await service.models.audit(context, domain, 'allowed');
                const outcome = probed.outcome;
                data = {
                  id: probed.id,
                  health: probed.health,
                  ...(outcome
                    ? {
                        outcome: {
                          status: outcome.status,
                          cooldownKind: outcome.cooldownKind,
                          cooldownMs: outcome.cooldownMs,
                          cooldownUntilMs: outcome.cooldownUntilMs,
                          httpStatus: outcome.httpStatus,
                          reasonCode: outcome.reasonCode,
                          latencyMs: outcome.latencyMs,
                          checkedAtMs: outcome.checkedAtMs,
                        },
                      }
                    : {}),
                };
              } else if (domain === 'provider-models-discover') {
                service.runtime.admitDiscovery(principalId);
                if (
                  Object.keys(body).some(
                    (key) =>
                      !['accountId', 'basePath', 'modelId', 'refresh', 'policyOnly'].includes(key),
                  ) ||
                  typeof body.accountId !== 'string' ||
                  (body.basePath !== undefined && typeof body.basePath !== 'string') ||
                  (body.modelId !== undefined && typeof body.modelId !== 'string') ||
                  (body.refresh !== undefined && typeof body.refresh !== 'boolean') ||
                  (body.policyOnly !== undefined && typeof body.policyOnly !== 'boolean')
                )
                  throw new SelfServiceError(400);
                if (body.policyOnly === true) {
                  if (Object.keys(body).some((key) => !['accountId', 'policyOnly'].includes(key)))
                    throw new SelfServiceError(400);
                  data = await service.models.readDiscoveryPreference(body.accountId);
                } else {
                  data = await service.runtime.discover(body.accountId, {
                    basePath: body.basePath as string | undefined,
                    modelId: body.modelId as string | undefined,
                    refresh: body.refresh as boolean | undefined,
                    signal: request.signal,
                  });
                  if (body.modelId === undefined) {
                    const discovered = data as {
                      data: readonly (
                        | import('../providers/model-catalog-response.ts').CatalogEntry
                        | { id: string; chat?: false }
                      )[];
                    };
                    await service.models.synchronizeModels(
                      context,
                      body.accountId,
                      discovered.data,
                    );
                  }
                }
              } else if (domain === 'playground-test') {
                service.runtime.admitManagement(principalId);
                if (!playground) throw new SelfServiceError(400);
                playground.timeout = () =>
                  commit(
                    response(
                      504,
                      playgroundTimeout(
                        requestId,
                        service.runtime.trace(
                          requestId,
                          operations.authorizeRoutingTraces(actor).canReadConfig,
                        ),
                      ),
                    ),
                  );
                const result = await service.runtime.playground(
                  {
                    id: principalId,
                    active: true,
                    statements: actor.statements,
                    policyVersions: actor.policyVersions,
                    credentialId: 'management-session',
                  },
                  body,
                  request.signal,
                  requestId,
                  playground.deadlineAtMs,
                  ports.guardrailEgress,
                );
                status = result.status;
                data = result.body;
              } else {
                throw new SelfServiceError(400);
              }
            }
            if (
              domain !== 'registered-models-write' &&
              domain !== 'registered-models-evidence-write' &&
              domain !== 'router-models-save' &&
              domain !== 'registered-models-reset-health' &&
              domain !== 'registered-models-probe'
            ) {
              await service.models.audit(
                context,
                domain,
                status < 400
                  ? 'allowed'
                  : status === 400
                    ? 'invalid'
                    : status === 403 || status === 429
                      ? 'denied'
                      : 'unavailable',
              );
              await audit(
                status < 400
                  ? 'allowed'
                  : status === 429
                    ? 'throttled'
                    : status === 403 || status === 400
                      ? 'denied'
                      : 'unavailable',
                principalId,
                policy.policyVersions,
              );
            }
            return commit(response(status, data));
          } catch (failure) {
            const status = failure instanceof SelfServiceError ? failure.status : 503;
            try {
              await service.models.audit(
                context,
                domain,
                status === 409
                  ? 'conflict'
                  : status === 404
                    ? 'not_found'
                    : status === 400
                      ? 'invalid'
                      : status === 429 || status === 403
                        ? 'denied'
                        : 'unavailable',
              );
              await audit(
                status === 429
                  ? 'throttled'
                  : status === 400 || status === 403
                    ? 'denied'
                    : 'unavailable',
                principalId,
                policy.policyVersions,
              );
            } catch {
              // Failure reporting never turns an unaudited operation into success.
              try {
                await audit('unavailable', principalId, policy.policyVersions);
              } catch {
                /* Preserve the outer boundary's best-effort authentication audit. */
              }
              return commit(error(503, 'management_audit_unavailable'));
            }
            if (
              failure instanceof SelfServiceError &&
              failure.status === 409 &&
              failure.code === 'model_revision_conflict'
            ) {
              const canRead = operations.authorizeProviderAccounts(actor, 'list');
              return commit(
                response(409, {
                  error: 'conflict',
                  reason: 'model_revision_conflict',
                  ...(canRead && failure.current !== undefined ? { current: failure.current } : {}),
                }),
              );
            }
            return commit(
              error(
                status,
                failure instanceof SelfServiceError && failure.code !== 'self_service_unavailable'
                  ? failure.code
                  : undefined,
              ),
            );
          }
        }
        if (domain === 'account-sessions-list') {
          sweep();
          const activeList = [...sessions.entries()]
            .filter(
              ([, s]) => s.authMethod !== undefined && s.principalId === principalId && alive(s),
            )
            .map(([k, s]) => {
              const sid = s.sessionId ?? '';
              const absExp =
                s.authMethod === 'sso' ? s.birth + (s.absoluteLimitMs ?? 0) : s.birth + absoluteMs;
              const effExp = s.authMethod === 'sso' ? absExp : Math.min(absExp, s.wall + idleMs);
              return {
                sessionId: sid,
                maskedId: maskSessionId(sid),
                authMethod: s.authMethod,
                createdAt: s.birth,
                lastSeenAt: s.wall,
                expiresAt: effExp,
                absoluteExpiresAt: absExp,
                isCurrent: k === found.key,
              };
            })
            .sort(
              (a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.lastSeenAt - a.lastSeenAt,
            );
          await audit('allowed', principalId, policy.policyVersions);
          return commit(response(200, { object: 'list', data: activeList }));
        }
        if (domain === 'account-sessions-revoke') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 4096);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          const keys = body ? Object.keys(body) : [];
          const isOthers = body !== undefined && keys.length === 1 && body.scope === 'others';
          const isSingle =
            body !== undefined &&
            keys.length === 2 &&
            body.scope === 'single' &&
            typeof body.sessionId === 'string' &&
            sessionIdPattern.test(body.sessionId);
          if (!body || (!isOthers && !isSingle)) {
            await store.audit('logout', 'denied', principalId, requestId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:session-revoke',
              'invalid',
              { reason: 'invalid_request' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'invalid_request',
                    message: 'Specify scope "others" or scope "single" with a valid sessionId.',
                  })
                : error(503),
            );
          }
          sweep();
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          if (isOthers) {
            const otherKeys = [...sessions.entries()]
              .filter(
                ([k, s]) =>
                  k !== found.key &&
                  s.authMethod !== undefined &&
                  s.principalId === principalId &&
                  alive(s),
              )
              .map(([k]) => k);
            await store.audit('logout', 'allowed', principalId, requestId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:session-revoke',
              'allowed',
              { scope: 'others', revokedCount: otherKeys.length },
            );
            if (!iamOk) return commit(error(503));
            // Re-verify caller session liveness immediately before mutating sessions (prevents TOCTOU).
            if (
              request.signal.aborted ||
              sessions.get(found.key) !== found.session ||
              !alive(found.session)
            )
              return error(401);
            let revokedCount = 0;
            for (const targetKey of otherKeys) {
              const target = sessions.get(targetKey);
              if (
                target &&
                targetKey !== found.key &&
                target.authMethod !== undefined &&
                target.principalId === principalId
              ) {
                cancelControlTransactions(targetKey);
                sessions.delete(targetKey);
                revokedCount++;
              }
            }
            return commit(response(200, { scope: 'others', revokedCount }));
          }
          const targetSessionId = body.sessionId as string;
          let matchedKey: string | undefined;
          let matchedSession: Session | undefined;
          for (const [k, s] of sessions) {
            if (
              s.authMethod !== undefined &&
              s.sessionId !== undefined &&
              safeEqual(s.sessionId, targetSessionId) &&
              alive(s)
            ) {
              matchedKey = k;
              matchedSession = s;
              break;
            }
          }
          if (!matchedKey || !matchedSession) {
            await store.audit('logout', 'denied', principalId, requestId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:session-revoke',
              'denied',
              { scope: 'single', reason: 'not_found' },
            );
            return commit(
              iamOk
                ? response(404, {
                    error: 'session_not_found',
                    message: 'Session not found or already expired.',
                  })
                : error(503),
            );
          }
          if (matchedSession.principalId !== principalId) {
            await store.audit('logout', 'denied', principalId, requestId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:session-revoke',
              'denied',
              { scope: 'single', reason: 'cross_user' },
            );
            // Return the exact same 404 body as missing/expired sessions so cross-user session existence/liveness cannot be probed.
            return commit(
              iamOk
                ? response(404, {
                    error: 'session_not_found',
                    message: 'Session not found or already expired.',
                  })
                : error(503),
            );
          }
          if (matchedKey === found.key) {
            await store.audit('logout', 'denied', principalId, requestId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:session-revoke',
              'invalid',
              { scope: 'single', reason: 'cannot_revoke_current_session' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'cannot_revoke_current_session',
                    message: 'Use Sign out to end your current session.',
                  })
                : error(503),
            );
          }
          await store.audit('logout', 'allowed', principalId, requestId, policy.policyVersions);
          const iamOk = await operations.auditAccountEvent(
            actor,
            requestId,
            'account:session-revoke',
            'allowed',
            { scope: 'single', revokedCount: 1 },
          );
          if (!iamOk) return commit(error(503));
          // Re-verify caller session liveness immediately before mutating sessions (prevents TOCTOU).
          if (
            request.signal.aborted ||
            sessions.get(found.key) !== found.session ||
            !alive(found.session)
          )
            return error(401);
          if (
            sessions.get(matchedKey) === matchedSession &&
            matchedKey !== found.key &&
            matchedSession.principalId === principalId
          ) {
            cancelControlTransactions(matchedKey);
            sessions.delete(matchedKey);
          }
          return commit(
            response(200, { scope: 'single', sessionId: targetSessionId, revokedCount: 1 }),
          );
        }
        if (domain === 'account-password') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 4096);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          if (found.session.authMethod !== 'standard' || !found.session.account) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'denied',
              { reason: 'sso_account_unsupported' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'sso_account_unsupported',
                    message:
                      'Password change is unavailable for SSO-only accounts without a local password.',
                  })
                : error(503),
            );
          }
          if (
            !body ||
            Object.keys(body).some((k) => k !== 'currentPassword' && k !== 'newPassword') ||
            typeof body.currentPassword !== 'string' ||
            typeof body.newPassword !== 'string'
          ) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'invalid',
              { reason: 'invalid_request' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'invalid_request',
                    message: 'Current password and new password are required.',
                  })
                : error(503),
            );
          }
          const currentPassword = body.currentPassword;
          const newPassword = body.newPassword;
          const currentBytes = Buffer.byteLength(currentPassword, 'utf8');
          if (currentBytes === 0 || currentBytes > 1024 || currentPassword.includes('\0')) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'invalid',
              { reason: 'invalid_current_password' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'invalid_request',
                    message: 'Current password is required and must be valid UTF-8.',
                  })
                : error(503),
            );
          }
          if (!validManagementPassword(newPassword)) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'invalid',
              { reason: 'password_policy_violation' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'password_policy_violation',
                    message:
                      'New password must be 12 to 1024 UTF-8 bytes and cannot contain NUL characters.',
                  })
                : error(503),
            );
          }
          if (safeEqual(newPassword, currentPassword)) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'invalid',
              { reason: 'password_unchanged' },
            );
            return commit(
              iamOk
                ? response(400, {
                    error: 'password_unchanged',
                    message: 'New password must be different from your current password.',
                  })
                : error(503),
            );
          }
          if (!throttlePasswordChange(principalId)) {
            await audit('throttled', principalId, policy.policyVersions);
            return commit(error(429));
          }
          const credential = await store.credential(found.session.account);
          const verified = await verifyManagementPassword(
            currentPassword,
            credential?.passwordRecord,
          );
          if (!verified || !credential?.enabled || credential.principalId !== principalId) {
            await audit('denied', principalId, policy.policyVersions);
            const iamOk = await operations.auditAccountEvent(
              actor,
              requestId,
              'account:password-change',
              'denied',
              { reason: 'invalid_current_password' },
            );
            return commit(
              iamOk
                ? response(403, {
                    error: 'invalid_current_password',
                    message: 'Current password is incorrect.',
                  })
                : error(503),
            );
          }
          const nextPasswordRecord = await hashManagementPassword(newPassword);
          const nextRevision = randomUUID();
          if (
            request.signal.aborted ||
            sessions.get(found.key) !== found.session ||
            !alive(found.session)
          )
            return error(401);
          sweep();
          const otherCount = [...sessions.entries()].filter(
            ([k, s]) =>
              k !== found.key &&
              s.authMethod !== undefined &&
              s.principalId === principalId &&
              alive(s),
          ).length;
          const changeResult = await operations.changeOwnPassword({
            actor,
            requestId,
            account: credential.account,
            expectedPasswordRecord: credential.passwordRecord,
            expectedRevision: credential.revision,
            nextPasswordRecord,
            nextRevision,
            revokedOtherSessions: otherCount,
          });
          if (changeResult.status === 'conflict') {
            return commit(
              response(409, {
                error: 'credential_changed',
                message: 'Credentials were modified concurrently. Please try again.',
              }),
            );
          }
          if (changeResult.status !== 'ok') {
            return commit(error(changeResult.status === 'not_found' ? 404 : 503));
          }
          // Re-verify caller session liveness and finite clocks AFTER DB commit so a concurrently
          // logged-out, revoked, expired, or aborted session can never be resurrected.
          const wallNow = now();
          const monoNow = monotonic();
          if (
            request.signal.aborted ||
            sessions.get(found.key) !== found.session ||
            !alive(found.session) ||
            !Number.isFinite(wallNow) ||
            !Number.isFinite(monoNow)
          ) {
            revokePrincipalSessions(principalId);
            const res = error(401);
            res.headers.set('set-cookie', cookie('', 0));
            return res;
          }
          const revokedOtherSessions = revokePrincipalSessions(principalId, found.key);
          cancelControlTransactions(found.key);
          sessions.delete(found.key);
          sweep();
          if (sessions.size >= capacity) {
            const res = error(503);
            res.headers.set('set-cookie', cookie('', 0));
            return res;
          }
          const newRaw = token();
          const newKey = digest(newRaw);
          const newCsrf = token();
          const newSid = newSessionId();
          const rotated: Session = {
            sessionId: newSid,
            authMethod: 'standard',
            account: credential.account,
            principalId,
            revision: nextRevision,
            passwordFingerprint: digest(nextPasswordRecord),
            csrf: newCsrf,
            generation: 0,
            birth: wallNow,
            monoBirth: monoNow,
            wall: wallNow,
            mono: monoNow,
          };
          sessions.set(newKey, rotated);
          await audit('allowed', principalId, policy.policyVersions).catch(() => {});
          const res = response(200, {
            changed: true,
            csrf: newCsrf,
            sessionId: newSid,
            revokedOtherSessions,
          });
          res.headers.set('set-cookie', cookie(newRaw, absoluteMs / 1000));
          return protect(
            res,
            () => !request.signal.aborted && sessions.get(newKey) === rotated && alive(rotated),
          );
        }
        if (domain === 'providers-catalog' && !operations.authorizeProviderCatalog(actor)) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(
            actor,
            requestId,
            'providers:catalog:read',
            'routing-configuration:organization',
          );
          return commit(error(domainAuditOk ? 403 : 503));
        }
        if (domain === 'provider-accounts-list' || domain === 'provider-accounts-write') {
          const providerOperation = domain === 'provider-accounts-list' ? 'list' : 'write';
          if (!operations.authorizeProviderAccounts(actor, providerOperation)) {
            await audit('denied', principalId, policy.policyVersions);
            const providerAuditOk = await operations.auditProviderAccountDenied(
              actor,
              requestId,
              providerOperation,
            );
            return commit(error(providerAuditOk ? 403 : 503));
          }
        }
        if (domain === 'overview' && !operations.authorizeOverview(actor)) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(
            actor,
            requestId,
            'overview:read',
          );
          return commit(error(domainAuditOk ? 403 : 503));
        }
        if (domain === 'token-list' && !operations.authorizeListTokens(actor).allowed) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(actor, requestId, 'token:list');
          return commit(error(domainAuditOk ? 403 : 503));
        }
        let preReadDryRunBody: Record<string, unknown> | undefined;
        let preReadGuardrailBody: Record<string, unknown> | undefined;
        if (domain === 'routing-state' && !operations.authorizeRoutingState(actor)) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(
            actor,
            requestId,
            'routing:state:read',
          );
          return commit(error(domainAuditOk ? 403 : 503));
        }
        if (domain === 'routing-state-reset' && !operations.authorizeRoutingStateReset(actor)) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(
            actor,
            requestId,
            'routing:state:reset',
          );
          return commit(error(domainAuditOk ? 403 : 503));
        }
        if (domain === 'routing-traces' && !operations.authorizeRoutingTraces(actor).allowed) {
          await audit('denied', principalId, policy.policyVersions);
          const domainAuditOk = await operations.auditDomainDenial(
            actor,
            requestId,
            'routing:traces:read',
          );
          return commit(error(domainAuditOk ? 403 : 503));
        }
        if (domain === 'routing-jev-read' && !operations.authorizeJevConfigRead(actor)) {
          await audit('denied', principalId, policy.policyVersions);
          const jevAuditOk = await operations.auditJevConfigDenied(actor, requestId, 'read');
          return commit(error(jevAuditOk ? 403 : 503));
        }
        if (
          (domain === 'routing-jev-write' ||
            domain === 'routing-jev-delete' ||
            domain === 'routing-jev-test') &&
          !operations.authorizeJevConfigWrite(actor)
        ) {
          await audit('denied', principalId, policy.policyVersions);
          const jevOp =
            domain === 'routing-jev-write'
              ? 'write'
              : domain === 'routing-jev-delete'
                ? 'delete'
                : 'test';
          const jevAuditOk = await operations.auditJevConfigDenied(actor, requestId, jevOp);
          return commit(error(jevAuditOk ? 403 : 503));
        }
        if (domain === 'routing-dry-run') {
          try {
            preReadDryRunBody = await json(request, ROUTING_CONFIGURATION_MAX_BYTES);
          } catch {
            preReadDryRunBody = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          if (preReadDryRunBody === undefined) return commit(error(400));
          const dryRunAuth = operations.authorizeRoutingDryRun(actor, preReadDryRunBody);
          if (dryRunAuth.status === 'invalid') return commit(error(400));
          if (dryRunAuth.status === 'denied') {
            await audit('denied', principalId, policy.policyVersions);
            const domainAuditOk = await operations.auditDomainDenial(
              actor,
              requestId,
              'routing:dry-run',
              dryRunAuth.targetPrincipalId,
            );
            return commit(error(domainAuditOk ? 403 : 503));
          }
        }
        if (domain === 'routing-guardrails-write') {
          try {
            preReadGuardrailBody = await json(request, 16384, true);
          } catch {
            preReadGuardrailBody = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          if (preReadGuardrailBody === undefined) {
            await audit('denied', principalId, policy.policyVersions);
            return commit(error(400));
          }
        }
        // Durable admission evidence on the built-in audit table, then the domain decision.
        await audit('allowed', principalId, policy.policyVersions);
        let result: OperationResult;
        if (domain === 'usage') result = await operations.usage(actor, requestId, url.search);
        else if (domain === 'audit') result = await operations.audit(actor, requestId, url.search);
        else if (domain === 'overview') result = await operations.overview(actor, requestId);
        else if (domain === 'token-list') result = await operations.listTokens(actor, requestId);
        else if (domain === 'iam-users-list')
          result = await operations.iamList('users', actor, requestId);
        else if (domain === 'iam-groups-list')
          result = await operations.iamList('groups', actor, requestId);
        else if (domain === 'iam-roles-list')
          result = await operations.iamList('roles', actor, requestId);
        else if (domain === 'iam-policies-list')
          result = await operations.iamList('policies', actor, requestId);
        else if (domain === 'iam-catalog') result = await operations.iamCatalog(actor, requestId);
        else if (
          domain === 'iam-users-write' ||
          domain === 'iam-groups-write' ||
          domain === 'iam-roles-write' ||
          domain === 'iam-roles-assume' ||
          domain === 'iam-policies-write' ||
          domain === 'iam-simulate'
        ) {
          const maxBytes =
            domain === 'iam-policies-write'
              ? 131072
              : domain === 'iam-simulate'
                ? 16384
                : domain === 'iam-roles-assume'
                  ? 8192
                  : 65536;
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, maxBytes);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : domain === 'iam-simulate'
                ? await operations.iamSimulate(actor, requestId, body)
                : domain === 'iam-roles-assume'
                  ? await operations.iamAssumeRole(
                      actor,
                      found.session.authMethod === 'sso' ? 'sso' : 'standard',
                      requestId,
                      body,
                    )
                  : await operations.iamWrite(
                      domain === 'iam-users-write'
                        ? 'users'
                        : domain === 'iam-groups-write'
                          ? 'groups'
                          : domain === 'iam-roles-write'
                            ? 'roles'
                            : 'policies',
                      actor,
                      requestId,
                      body,
                    );
          if (
            domain === 'iam-users-write' &&
            body?.action === 'reset-password' &&
            typeof body.principalId === 'string' &&
            result.kind === 'json' &&
            result.status === 200
          ) {
            const targetPid = body.principalId;
            const revokedSessions = revokePrincipalSessions(targetPid);
            const enriched = {
              ...(result.body as Record<string, unknown>),
              revokedSessions,
            };
            if (targetPid === principalId) {
              const res = response(200, enriched);
              res.headers.append('set-cookie', cookie('', 0));
              return res;
            }
            result = { kind: 'json', status: 200, body: enriched };
          }
        } else if (domain === 'providers-catalog')
          result = await operations.listProviderCatalog(actor, requestId);
        else if (domain === 'provider-accounts-list')
          result = await operations.listProviderAccounts(actor, requestId);
        else if (domain === 'provider-accounts-write') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 16384);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : await operations.writeProviderAccount(actor, requestId, body);
          if (
            result.kind === 'json' &&
            result.status < 400 &&
            ports.selfService &&
            body &&
            typeof body.accountId === 'string' &&
            body.enabled !== false &&
            ['create', 'update', 'rotate-credential', 'set-enabled'].includes(String(body.action))
          ) {
            const context = {
              actorId: principalId,
              requestId,
              policyVersions: policy.policyVersions,
            };
            try {
              ports.selfService.runtime.admitDiscovery(principalId);
              const discovered = await ports.selfService.runtime.discover(body.accountId, {
                refresh: true,
                signal: request.signal,
              });
              const populated = await ports.selfService.models.synchronizeModels(
                context,
                body.accountId,
                discovered.data,
              );
              result = {
                ...result,
                body: {
                  ...(result.body as Record<string, unknown>),
                  modelDiscovery: { status: 'complete', ...populated },
                },
              };
            } catch (failure) {
              // Account custody already committed. Preserve it and expose an explicit retry state.
              result = {
                ...result,
                body: {
                  ...(result.body as Record<string, unknown>),
                  modelDiscovery: {
                    status: 'retry',
                    reason:
                      failure instanceof SelfServiceError
                        ? failure.code
                        : 'self_service_unavailable',
                  },
                },
              };
            }
          }
        } else if (domain === 'token-issue' || domain === 'token-revoke') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 4096, domain === 'token-issue');
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : domain === 'token-issue'
                ? await operations.issue(principalId, requestId, body)
                : await operations.revoke(principalId, requestId, body);
        } else if (domain === 'routing-state') {
          result = await operations.routingState(actor, requestId);
        } else if (domain === 'routing-traces') {
          result = await operations.routingTraces(actor, url.search, requestId);
        } else if (domain === 'routing-jev-read') {
          result = await operations.readJevConfig(actor, requestId);
        } else if (domain === 'routing-jev-write') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 16384);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : await operations.writeJevConfig(actor, requestId, body);
        } else if (domain === 'routing-jev-delete') {
          result = await operations.deleteJevConfig(actor, requestId);
        } else if (domain === 'routing-jev-test') {
          const contentLength = request.headers.get('content-length');
          let body: Record<string, unknown> | undefined;
          if (request.body === null || contentLength === '0') {
            body = {};
          } else {
            try {
              body = await json(request, 16384);
            } catch {
              body = undefined;
            }
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : await operations.testJevConfig(actor, requestId, body, request.signal);
        } else if (domain === 'routing-guardrails-read') {
          if (
            request.signal.aborted ||
            sessions.get(found.key) !== found.session ||
            !alive(found.session)
          )
            return error(401);
          result = await operations.guardrailPolicy(actor, requestId);
        } else if (domain === 'routing-guardrails-write') {
          if (
            request.signal.aborted ||
            sessions.get(found.key) !== found.session ||
            !alive(found.session)
          )
            return error(401);
          result =
            preReadGuardrailBody === undefined
              ? { kind: 'error', status: 400 }
              : await operations.guardrailPolicy(actor, requestId, preReadGuardrailBody);
        } else if (domain === 'routing-dry-run') {
          result =
            preReadDryRunBody === undefined
              ? { kind: 'error', status: 400 }
              : await operations.routingDryRun(actor, requestId, preReadDryRunBody, request.signal);
        } else if (domain === 'routing-state-reset') {
          let body: Record<string, unknown> | undefined;
          try {
            body = await json(request, 4096);
          } catch {
            body = undefined;
          }
          if (sessions.get(found.key) !== found.session || !alive(found.session)) return error(401);
          result =
            body === undefined
              ? { kind: 'error', status: 400 }
              : await operations.routingStateReset(actor, requestId, body);
        } else {
          result = await operations.configuration(
            domain === 'routing-read'
              ? 'read'
              : domain === 'routing-create'
                ? 'create'
                : domain === 'routing-save'
                  ? 'save'
                  : 'publish',
            requestId,
            transactionAuthenticator(found.session),
            () =>
              json(
                request,
                domain === 'routing-create' || domain === 'routing-save'
                  ? ROUTING_CONFIGURATION_MAX_BYTES
                  : 4096,
              ).catch(() => undefined),
          );
        }
        if (result.kind === 'error' && result.status === 401) {
          cancelControlTransactions(found.key);
          sessions.delete(found.key);
        }
        return commit(operationResponse(result));
      }
      const anyAllowed = (
        checks: readonly { readonly action: string; readonly resource: string }[],
      ) =>
        evaluateAnyAllowed({
          principalActive: true,
          principalId,
          statements: policy.statements,
          checks,
        });
      const iamWriteDecision = anyAllowed([
        { action: 'iam:Write', resource: 'arn:iamrouter::iam/settings' },
        { action: 'iam:Manage', resource: 'arn:iamrouter::iam/settings' },
        { action: 'iam:Manage', resource: 'principal:*' },
      ]);
      const iamWrite = iamWriteDecision.effect === 'Allow';
      const iamRead =
        anyAllowed([
          { action: 'iam:Read', resource: 'arn:iamrouter::iam/settings' },
          { action: 'iam:Write', resource: 'arn:iamrouter::iam/settings' },
          { action: 'iam:Manage', resource: 'arn:iamrouter::iam/settings' },
        ]).effect === 'Allow';
      const usageReadAllDecision = anyAllowed([
        { action: 'usage:ReadAll', resource: 'principal:*' },
        { action: 'usage:ReadAll', resource: 'arn:iamrouter::user/*' },
      ]);
      const usageReadAll = usageReadAllDecision.effect === 'Allow';
      const usageReadSelfDecision = anyAllowed([
        { action: 'usage:ReadSelf', resource: `principal:${principalId}` },
        { action: 'usage:ReadSelf', resource: `arn:iamrouter::user/${principalId}` },
      ]);
      const usageReadSelf =
        usageReadSelfDecision.reason !== 'explicit-deny' &&
        (usageReadAll || usageReadSelfDecision.effect === 'Allow');
      const tokenManageDecision = evaluate({
        principalActive: true,
        principalId,
        statements: policy.statements,
        action: 'iam:Manage',
        resource: 'principal:*',
      });
      const tokenManage = tokenManageDecision.effect === 'Allow';
      const tokenManageSelf =
        tokenManageDecision.reason !== 'explicit-deny' &&
        (tokenManage ||
          anyAllowed([
            { action: 'token:ManageSelf', resource: `arn:iamrouter::user/${principalId}` },
            { action: 'token:ManageSelf', resource: `principal:${principalId}` },
          ]).effect === 'Allow');
      const routingRead =
        anyAllowed([
          { action: 'routing:ReadConfiguration', resource: 'routing-configuration:organization' },
          { action: 'route:Read', resource: 'arn:iamrouter::route/*' },
        ]).effect === 'Allow';
      const routingWrite =
        anyAllowed([
          { action: 'routing:WriteConfiguration', resource: 'routing-configuration:organization' },
          { action: 'route:Write', resource: 'arn:iamrouter::route/*' },
        ]).effect === 'Allow';
      const guardrailsWrite =
        anyAllowed([
          { action: 'routing:WriteConfiguration', resource: 'routing-configuration:organization' },
        ]).effect === 'Allow';
      const auditRead =
        anyAllowed([
          { action: 'audit:Read', resource: 'principal:*' },
          { action: 'audit:Read', resource: `principal:${principalId}` },
        ]).effect === 'Allow';
      const jevSession =
        operation === 'session' ? await operations.resolveJevSessionState() : undefined;
      let data: unknown = {
        principalId: found.session.principalId,
        ...(operation === 'session'
          ? {
              csrf: found.session.csrf,
              ...(found.session.sessionId ? { sessionId: found.session.sessionId } : {}),
              authMethod: found.session.authMethod,
              capabilities: {
                ...operations.capabilities,
                ...(ports.selfService ? { selfServiceModels: true, livePlayground: true } : {}),
                jevChoice: jevSession?.active ?? operations.capabilities.jevChoice,
              },
              ...(routingRead && jevSession?.metadata ? { jevChoice: jevSession.metadata } : {}),
              permissions: {
                isAdmin: iamWrite,
                iamRead,
                iamWrite,
                usageReadAll,
                usageReadSelf,
                tokenManage,
                tokenManageSelf,
                routingRead,
                routingWrite,
                guardrailsWrite,
                auditRead,
              },
            }
          : {}),
      };
      if (operation === 'models') {
        const selfServiceModels =
          (await ports.selfService?.runtime.listPublishedModels({
            id: principalId,
            active: true,
            statements: policy.statements,
          })) ?? [];
        const baseModels = await (async () => {
          try {
            return ports.runtimeModelCatalog
              ? await ports.runtimeModelCatalog.listPublishedModels({
                  id: principalId,
                  active: true,
                  statements: policy.statements,
                })
              : await catalog.listPublishedModels();
          } catch (error) {
            if (!selfServiceModels.length) throw error;
            return [];
          }
        })();
        const models = [...baseModels, ...selfServiceModels];
        if (new Set(models.map((model) => model.alias)).size !== models.length)
          return commit(error(503));
        data = {
          object: 'list',
          data: models
            .filter(
              (model) =>
                model.enabled &&
                model.routes.some(
                  (route) =>
                    authorizeCandidates({
                      principalActive: true,
                      modelAlias: model.alias,
                      routeKind: route.kind,
                      candidates: route.candidates,
                      statements: policy.statements,
                    }).candidates.length > 0,
                ) &&
                isStrictChatPublishedModel(model),
            )
            .map((model) => {
              const { description: _omitted, ...listed } = projectSsoCatalogModel(model);
              return listed;
            }),
        };
        if (JSON.stringify(data).length > catalogListBudget) {
          const list = data as { data: { id: string; created: number }[] };
          data = {
            object: 'list',
            metadata_omitted: true,
            data: list.data.map(({ id, created }) => ({
              id,
              object: 'model',
              created,
              owned_by: 'iamrouter',
            })),
          };
        }
      }
      await audit('allowed', found.session.principalId ?? null, policy.policyVersions);
      if (
        request.signal.aborted ||
        sessions.get(found.key) !== found.session ||
        !alive(found.session)
      )
        return error(401);
      // Update monotonic/wall activity timestamps; SSO sessions enforce strict absolute lifetime (no sliding refresh).
      found.session.wall = now();
      found.session.mono = monotonic();
      const { key, session } = found;
      return protect(
        response(200, data),
        () => !request.signal.aborted && sessions.get(key) === session && alive(session),
      );
    } catch {
      // Fixed errors never include passwords, secrets, tokens, verifiers, SQL, hashes, headers or private bodies.
      try {
        await audit('unavailable');
      } catch {
        /* Audit failure always denies. */
      }
      const res = error(503);
      return clearLoginOnCatch ? withClearSsoLogin(res) : res;
    } finally {
      activeRequests--;
    }
  };
  const dispatch = async (request: Request): Promise<Response> => {
    const requestId = randomUUID();
    if (
      request.method !== 'POST' ||
      new URL(request.url).pathname !== '/management/v1/playground/test'
    )
      return handle(request, requestId);
    // Cover authentication and final audits too. Only an authorized session can receive a trace.
    const playground = {
      deadlineAtMs: now() + PLAYGROUND_DEADLINE_MS,
      timeout: () => response(504, playgroundTimeout(requestId)),
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(playground.timeout()), PLAYGROUND_RESPONSE_GUARD_MS);
      timer.unref?.();
    });
    try {
      // The handler retains its admission slot until accounting and audits finish.
      return await Promise.race([handle(request, requestId, playground), guard]);
    } finally {
      clearTimeout(timer);
    }
  };
  return Object.assign(dispatch, {
    canCommit: (result: Response) => commitGuards.get(result)?.() ?? true,
  });
}
