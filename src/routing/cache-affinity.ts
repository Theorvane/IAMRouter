import { createHmac, randomBytes } from 'node:crypto';

export const CACHE_WARM_MAX_ENTRIES = 4096;
export const CACHE_WARM_IDLE_TTL_MS = 5 * 60_000;
const CACHE_WARM_SECRET_BYTES = 32;
export type CacheWarmHandleKind = 'session' | 'google-cache' | 'guarded-session';

/** Tenant/principal scope plus the explicit opaque client handle; never stores raw values. */
export interface CacheWarmHandleScope {
  readonly tenantId?: string;
  readonly principalId: string;
  readonly handle: string;
  readonly handleKind?: CacheWarmHandleKind | undefined;
}

/** Full candidate binding used for warm lookup, recording and fingerprint invalidation. */
export interface CacheWarmScope extends CacheWarmHandleScope {
  readonly origin: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly candidateId?: string;
  readonly providerKind?: string;
  readonly credentialRevision?: string | number | null;
  readonly accountRevision?: string | number | null;
  readonly pathRevision?: string | number | null;
  readonly routeRevision?: string | number | null;
}

export interface CacheWarmStoreOptions {
  readonly now?: () => number;
  /** Test-only deterministic secret; production instances generate 32 random bytes each. */
  readonly secret?: Uint8Array;
}

export interface CacheWarmEntryView {
  readonly key: string;
  readonly fingerprint: string;
  readonly expiresAtMs: number;
  readonly lastAccessedAtMs: number;
}

export interface CacheWarmStore {
  lookup(scope: CacheWarmScope, options?: { readonly refresh?: boolean }): boolean;
  record(scope: CacheWarmScope): void;
  invalidate(scope: CacheWarmHandleScope): boolean;
  clear(): void;
  readonly size: number;
  inspect(): readonly CacheWarmEntryView[];
}

interface Entry {
  readonly key: string;
  readonly handleKey: string;
  readonly fingerprint: string;
  readonly expiresAtMs: number;
  readonly lastAccessedAtMs: number;
}

interface ValidatedHandleScope {
  readonly tenantId: string;
  readonly principalId: string;
  readonly handle: string;
  readonly handleKind: CacheWarmHandleKind;
}

interface ValidatedScope extends ValidatedHandleScope {
  readonly origin: string;
  readonly accountId: string;
  readonly modelId: string;
  readonly candidateId: string;
  readonly providerKind: string;
  readonly credentialRevision: string | number | null;
  readonly accountRevision: string | number | null;
  readonly pathRevision: string | number | null;
  readonly routeRevision: string | number | null;
}

function invalidScope(): never {
  throw new TypeError('Invalid cache warm scope');
}

function optionalString(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') invalidScope();
  return value;
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string') invalidScope();
  return value;
}

function validateHandleKind(value: unknown): CacheWarmHandleKind {
  if (value === undefined) return 'session';
  if (value !== 'session' && value !== 'google-cache' && value !== 'guarded-session')
    invalidScope();
  return value;
}

function validateHandleScope(value: unknown): ValidatedHandleScope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalidScope();
  const raw = value as Record<string, unknown>;
  const scope: ValidatedHandleScope = {
    tenantId: optionalString(raw.tenantId),
    principalId: requiredString(raw.principalId),
    handle: requiredString(raw.handle),
    handleKind: validateHandleKind(raw.handleKind),
  };
  if (
    scope.handleKind === 'guarded-session' &&
    (scope.tenantId.length === 0 || scope.principalId.length === 0 || scope.handle.length === 0)
  )
    invalidScope();
  return scope;
}

function validateRevision(value: unknown): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  invalidScope();
}

function revisionFresh(value: string | number | null): boolean {
  return typeof value === 'number'
    ? Number.isFinite(value)
    : typeof value === 'string' && value.length > 0;
}

function validateScope(value: unknown): ValidatedScope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalidScope();
  const raw = value as Record<string, unknown>;
  const handleScope = validateHandleScope(raw);
  const guarded = handleScope.handleKind === 'guarded-session';
  const validated: ValidatedScope = {
    ...handleScope,
    origin: requiredString(raw.origin),
    accountId: requiredString(raw.accountId),
    modelId: requiredString(raw.modelId),
    candidateId: optionalString(raw.candidateId),
    providerKind: optionalString(raw.providerKind),
    credentialRevision: validateRevision(raw.credentialRevision),
    accountRevision: validateRevision(raw.accountRevision),
    pathRevision: guarded ? validateRevision(raw.pathRevision) : null,
    routeRevision: guarded ? validateRevision(raw.routeRevision) : null,
  };
  if (
    guarded &&
    (validated.origin.length === 0 ||
      validated.accountId.length === 0 ||
      validated.modelId.length === 0 ||
      validated.candidateId.length === 0 ||
      validated.providerKind.length === 0 ||
      !revisionFresh(validated.credentialRevision) ||
      !revisionFresh(validated.accountRevision) ||
      (validated.pathRevision !== null && !revisionFresh(validated.pathRevision)) ||
      (validated.routeRevision !== null && !revisionFresh(validated.routeRevision)))
  )
    invalidScope();
  return validated;
}

function hmac(secret: Uint8Array, parts: readonly unknown[]): string {
  return createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex');
}

function handleKeyFor(secret: Uint8Array, scope: ValidatedHandleScope): string {
  return hmac(secret, [
    'cache-warm:v1:handle',
    scope.tenantId,
    scope.principalId,
    scope.handleKind,
    scope.handle,
  ]);
}

function entryKeyFor(secret: Uint8Array, handleKey: string, scope: ValidatedScope): string {
  return hmac(secret, ['cache-warm:v1:entry', handleKey, scope.candidateId]);
}

function revisionPart(value: string | number | null): readonly [string, string] | null {
  return value === null ? null : [typeof value, String(value)];
}

function fingerprintFor(secret: Uint8Array, scope: ValidatedScope): string {
  const parts: unknown[] = [
    'cache-warm:v1:binding',
    scope.origin,
    scope.accountId,
    scope.modelId,
    scope.providerKind,
    revisionPart(scope.credentialRevision),
    revisionPart(scope.accountRevision),
  ];
  if (scope.handleKind === 'guarded-session')
    parts.push(revisionPart(scope.pathRevision), revisionPart(scope.routeRevision));
  return hmac(secret, parts);
}

/** Optional same-tier tie-break signal; never overrides a failed/disabled/ineligible candidate. */
export function cacheWarmPreferred(candidate: {
  readonly cacheWarm?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly capabilityEligible?: boolean | undefined;
  readonly quotaEligible?: boolean | undefined;
  readonly healthy?: boolean | undefined;
}): boolean {
  return (
    candidate.cacheWarm === true &&
    candidate.disabled !== true &&
    candidate.capabilityEligible !== false &&
    candidate.quotaEligible !== false &&
    candidate.healthy !== false
  );
}

export function createCacheWarmStore(options: CacheWarmStoreOptions = {}): CacheWarmStore {
  const nowFn = options.now ?? Date.now;
  const secret = (() => {
    if (options.secret === undefined) return randomBytes(CACHE_WARM_SECRET_BYTES);
    if (
      !(options.secret instanceof Uint8Array) ||
      options.secret.length !== CACHE_WARM_SECRET_BYTES
    )
      throw new RangeError('Invalid cache warm secret');
    return Buffer.from(options.secret);
  })();
  const entries = new Map<string, Entry>();
  const readNow = () => {
    const current = nowFn();
    if (typeof current !== 'number' || !Number.isFinite(current))
      throw new RangeError('Invalid cache warm clock');
    return current;
  };
  const pruneExpired = (current: number) => {
    for (const [key, entry] of entries) if (entry.expiresAtMs <= current) entries.delete(key);
  };

  return {
    lookup(scope, options) {
      const validated = validateScope(scope);
      const current = readNow();
      const key = entryKeyFor(secret, handleKeyFor(secret, validated), validated);
      const entry = entries.get(key);
      if (!entry) return false;
      const fingerprint = fingerprintFor(secret, validated);
      if (entry.expiresAtMs <= current || entry.fingerprint !== fingerprint) {
        entries.delete(key);
        return false;
      }
      if (validated.handleKind === 'guarded-session' || options?.refresh === false) return true;
      entries.delete(key);
      entries.set(key, {
        key,
        handleKey: entry.handleKey,
        fingerprint,
        expiresAtMs: current + CACHE_WARM_IDLE_TTL_MS,
        lastAccessedAtMs: current,
      });
      return true;
    },
    record(scope) {
      const validated = validateScope(scope);
      const current = readNow();
      pruneExpired(current);
      const handleKey = handleKeyFor(secret, validated);
      const key = entryKeyFor(secret, handleKey, validated);
      for (const [existingKey, existing] of entries)
        if (existing.handleKey === handleKey) entries.delete(existingKey);
      entries.delete(key);
      entries.set(key, {
        key,
        handleKey,
        fingerprint: fingerprintFor(secret, validated),
        expiresAtMs: current + CACHE_WARM_IDLE_TTL_MS,
        lastAccessedAtMs: current,
      });
      while (entries.size > CACHE_WARM_MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    invalidate(scope) {
      const handleKey = handleKeyFor(secret, validateHandleScope(scope));
      let removed = false;
      for (const [key, entry] of entries)
        if (entry.handleKey === handleKey) {
          entries.delete(key);
          removed = true;
        }
      return removed;
    },
    clear() {
      entries.clear();
    },
    get size() {
      pruneExpired(readNow());
      return entries.size;
    },
    inspect() {
      pruneExpired(readNow());
      return Object.freeze(
        [...entries.values()].map((entry) =>
          Object.freeze({
            key: entry.key,
            fingerprint: entry.fingerprint,
            expiresAtMs: entry.expiresAtMs,
            lastAccessedAtMs: entry.lastAccessedAtMs,
          }),
        ),
      );
    },
  };
}
