import {
  CLOUDFLARE_ACCOUNT_ID_PATTERN,
  isValidCloudflareCombinedCredential,
} from './free-tier-openai-compat.ts';
import { getProviderCatalogEntry } from './provider-catalog.ts';

/** Wire contract of a self-service account. The dialect alone selects path, header and adapter. */
export type SelfServiceDialect = 'openai' | 'google' | 'cloudflare' | 'openrouter';

const STATIC_BEARER = new Set([
  'api_key',
  'keyless_or_api_key',
  // Labels for keys issued from an account page. The stored value is still a static bearer key.
  'oauth_token',
  'account_session',
]);

export function selfServiceDialect(providerKind: string): SelfServiceDialect | undefined {
  if (providerKind === 'openrouter') return 'openrouter';
  const protocol = getProviderCatalogEntry(providerKind)?.protocol;
  if (protocol === 'openai' || protocol === 'openai_compat') return 'openai';
  if (protocol === 'google') return 'google';
  if (protocol === 'cloudflare_compat') return 'cloudflare';
  return undefined;
}

/** Device-flow accounts need token refresh, which the static adapters do not perform. */
export function supportsStaticCredential(
  dialect: SelfServiceDialect,
  ...mechanisms: readonly string[]
): boolean {
  return mechanisms.every(
    (mechanism) =>
      STATIC_BEARER.has(mechanism) ||
      (dialect === 'cloudflare' && mechanism === 'account_id_token'),
  );
}

export interface DialectRequest {
  readonly path: string;
  readonly key: string;
  readonly authHeader: 'authorization' | 'x-goog-api-key';
}

function cloudflare(secret: string): { readonly base: string; readonly key: string } | undefined {
  const value = secret.trim();
  if (!isValidCloudflareCombinedCredential(value)) return undefined;
  const separator = value.indexOf(':');
  const accountId = value.slice(0, separator);
  if (!CLOUDFLARE_ACCOUNT_ID_PATTERN.test(accountId)) return undefined;
  return { base: `/client/v4/accounts/${accountId}/ai`, key: value.slice(separator + 1) };
}

export function listRequest(
  dialect: SelfServiceDialect,
  basePath: string,
  secret: string,
  openRouterModelId?: string,
): DialectRequest | undefined {
  const bearer = { key: secret, authHeader: 'authorization' as const };
  if (dialect === 'openrouter')
    return {
      ...bearer,
      path: openRouterModelId ? `/api/v1/models/${openRouterModelId}/endpoints` : '/api/v1/models',
    };
  if (dialect === 'google')
    return { path: '/v1beta/models?pageSize=1000', key: secret, authHeader: 'x-goog-api-key' };
  if (dialect === 'cloudflare') {
    const target = cloudflare(secret);
    return (
      target && {
        path: `${target.base}/models/search?per_page=1000`,
        key: target.key,
        authHeader: 'authorization',
      }
    );
  }
  return { ...bearer, path: `${basePath}/models` };
}

export function chatRequest(
  dialect: SelfServiceDialect,
  basePath: string,
  upstreamModelId: string,
  secret: string,
): DialectRequest | undefined {
  const bearer = { key: secret, authHeader: 'authorization' as const };
  if (dialect === 'openrouter') return { ...bearer, path: '/api/v1/chat/completions' };
  if (dialect === 'google')
    return /^[A-Za-z0-9._-]+$/u.test(upstreamModelId)
      ? {
          path: `/v1beta/models/${upstreamModelId}:generateContent`,
          key: secret,
          authHeader: 'x-goog-api-key',
        }
      : undefined;
  if (dialect === 'cloudflare') {
    const target = cloudflare(secret);
    return (
      target && {
        path: `${target.base}/v1/chat/completions`,
        key: target.key,
        authHeader: 'authorization',
      }
    );
  }
  return { ...bearer, path: `${basePath}/chat/completions` };
}
