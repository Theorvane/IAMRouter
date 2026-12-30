export const GOOGLE_CACHED_CONTENT_ORIGIN = 'https://generativelanguage.googleapis.com';
export const GOOGLE_CACHED_CONTENT_PATH = '/v1beta/cachedContents';
export const MIN_GOOGLE_CACHED_CONTENT_TTL_SECONDS = 60;
export const DEFAULT_GOOGLE_CACHED_CONTENT_TTL_SECONDS = 600;
export const MAX_GOOGLE_CACHED_CONTENT_TTL_SECONDS = 3600;
export const MAX_GOOGLE_CACHED_CONTENT_SCOPES = 1024;

const HANDLE_PATTERN = /^cachedContents\/[A-Za-z0-9._-]{1,128}$/u;
const DISPLAY_NAME_PATTERN = /^[^\p{Cc}]{1,128}$/u;

export interface GoogleCacheOptions {
  readonly mode: 'create' | 'reference';
  readonly name?: string;
  readonly ttlSeconds?: number;
  readonly displayName?: string;
}

export function validGoogleCachedContentHandle(value: unknown): value is string {
  return typeof value === 'string' && HANDLE_PATTERN.test(value);
}

/** Capture the explicit opt-in Google cache subset before routing or credentials. */
export function snapshotGoogleCacheOptions(value: unknown): GoogleCacheOptions | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value))
    throw new TypeError('Invalid google cache options');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    throw new TypeError('Invalid google cache options');
  if (
    !Object.hasOwn(value, 'mode') ||
    Object.keys(value).some(
      (key) =>
        !['mode', 'name', 'ttl_seconds', 'display_name', 'ttlSeconds', 'displayName'].includes(key),
    ) ||
    (Object.hasOwn(value, 'ttl_seconds') && Object.hasOwn(value, 'ttlSeconds')) ||
    (Object.hasOwn(value, 'display_name') && Object.hasOwn(value, 'displayName'))
  )
    throw new TypeError('Invalid google cache options');
  const mode: unknown = Reflect.get(value, 'mode');
  const hasName = Object.hasOwn(value, 'name');
  const name: unknown = hasName ? Reflect.get(value, 'name') : undefined;
  const hasTtl = Object.hasOwn(value, 'ttl_seconds') || Object.hasOwn(value, 'ttlSeconds');
  const ttl: unknown = hasTtl
    ? Reflect.get(value, Object.hasOwn(value, 'ttl_seconds') ? 'ttl_seconds' : 'ttlSeconds')
    : undefined;
  const hasDisplayName =
    Object.hasOwn(value, 'display_name') || Object.hasOwn(value, 'displayName');
  const displayName: unknown = hasDisplayName
    ? Reflect.get(value, Object.hasOwn(value, 'display_name') ? 'display_name' : 'displayName')
    : undefined;
  if (mode === 'reference') {
    if (hasTtl || hasDisplayName || !validGoogleCachedContentHandle(name))
      throw new TypeError('Invalid google cache options');
    return Object.freeze({ mode, name });
  }
  if (mode === 'create') {
    if (
      hasName ||
      (ttl !== undefined &&
        (typeof ttl !== 'number' ||
          !Number.isSafeInteger(ttl) ||
          ttl < MIN_GOOGLE_CACHED_CONTENT_TTL_SECONDS ||
          ttl > MAX_GOOGLE_CACHED_CONTENT_TTL_SECONDS)) ||
      (displayName !== undefined &&
        (typeof displayName !== 'string' || !DISPLAY_NAME_PATTERN.test(displayName)))
    )
      throw new TypeError('Invalid google cache options');
    return Object.freeze({
      mode,
      ttlSeconds: ttl === undefined ? DEFAULT_GOOGLE_CACHED_CONTENT_TTL_SECONDS : ttl,
      ...(displayName === undefined ? {} : { displayName }),
    });
  }
  throw new TypeError('Invalid google cache options');
}
