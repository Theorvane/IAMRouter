import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { normalizeAssistantResponse } from './assistant-response.ts';
import { normalizeChatUsage } from './chat-usage.ts';
import { assertExecutableProviderDestination } from './destination-policy.ts';
import type { ChatCompletion } from './direct-chat.ts';
import { getProviderCatalogEntry, type ProviderAccountKind } from './provider-catalog.ts';
import {
  isPublicProviderAddress,
  type ProviderAddressResolver,
} from './public-endpoint-network.ts';
import { parseRetryAfterSeconds } from './retry-after.ts';

export const CLOUDFLARE_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/u;

const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const ALLOWED_OPENAI_COMPAT_PROTOCOLS = new Set(['openai', 'openai_compat', 'cloudflare_compat']);

export interface ProviderRateLimitObservation {
  readonly limitRequests?: number;
  readonly remainingRequests?: number;
  readonly limitTokens?: number;
  readonly remainingTokens?: number;
  readonly resetAtMs?: number;
}

export interface OpenAiCompatibleProviderAdapterConfig {
  readonly providerKind: ProviderAccountKind;
  readonly origin: string;
  readonly credentialRef: string;
  readonly resolveSecret: (credentialRef: string) => Promise<string | undefined>;
  readonly fetcher?: typeof fetch;
  readonly resolveHost?: ProviderAddressResolver;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}

export interface OpenAiCompatibleInvokeInput {
  readonly modelAlias: string;
  readonly upstreamModelId: string;
  readonly messages: readonly {
    readonly role: 'system' | 'user' | 'assistant';
    readonly content: string;
  }[];
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly tools?: readonly unknown[];
  readonly signal?: AbortSignal;
}

export interface OpenAiCompatibleInvokeResult {
  readonly completion: ChatCompletion;
  readonly rateLimit?: ProviderRateLimitObservation;
}

/**
 * Validates that an origin is a canonical HTTPS origin pointing only to a public host
 * (rejecting loopback, RFC1918 private, link-local/metadata, IPv6 ULA/link-local/loopback,
 * localhost, and local/internal hostnames).
 */
export function isSafePublicHttpsOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== origin ||
    parsed.username ||
    parsed.password
  ) {
    return false;
  }
  const rawHost = parsed.hostname.toLowerCase();
  const bareHost =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const trimmedHost = bareHost.replace(/\.+$/u, '');
  if (!trimmedHost) return false;
  if (
    trimmedHost === 'localhost' ||
    trimmedHost.endsWith('.localhost') ||
    trimmedHost.endsWith('.local') ||
    trimmedHost.endsWith('.internal')
  ) {
    return false;
  }
  const ipFamily = isIP(trimmedHost);
  if (ipFamily !== 0) {
    return isPublicProviderAddress(trimmedHost);
  }
  // Reject bare single-label hostnames (e.g. "metadata", "redis") that resolve only inside private networks.
  if (!trimmedHost.includes('.')) {
    return false;
  }
  return true;
}

export function isValidCloudflareCombinedCredential(raw: string): boolean {
  const trimmed = raw.trim();
  const sep = trimmed.indexOf(':');
  if (sep <= 0) return false;
  const accountId = trimmed.slice(0, sep);
  const token = trimmed.slice(sep + 1);
  return (
    CLOUDFLARE_ACCOUNT_ID_PATTERN.test(accountId) && token.length > 0 && !/[\p{Cc}\s]/u.test(token)
  );
}

function parseNumericHeader(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function parseResetMs(raw: string | null, nowMs: number): number | undefined {
  if (!raw?.trim()) return undefined;
  const value = raw.trim();
  if (/^\d+(?:\.\d+)?$/u.test(value)) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    if (parsed > 1_000_000_000_000) return Math.round(parsed);
    if (parsed > 1_000_000_000) return Math.round(parsed * 1000);
    return Math.round(nowMs + parsed * 1000);
  }
  if (/^(?:\d+(?:\.\d+)?(?:ms|[dhms]))+$/iu.test(value)) {
    const units: Readonly<Record<string, number>> = {
      d: 86_400_000,
      h: 3_600_000,
      m: 60_000,
      s: 1000,
      ms: 1,
    };
    let total = 0;
    for (const part of value.matchAll(/(\d+(?:\.\d+)?)(ms|[dhms])/giu)) {
      const amount = Number(part[1]);
      const unit = (part[2] ?? '').toLowerCase();
      total += amount * (units[unit] ?? 0);
    }
    return total > 0 ? Math.round(nowMs + Math.min(total, 86_400_000 * 31)) : undefined;
  }
  const parsedDate = Date.parse(value);
  return Number.isFinite(parsedDate) ? parsedDate : undefined;
}

export function parseRateLimitObservation(
  headers: Headers,
  nowMs: number,
): ProviderRateLimitObservation | undefined {
  const limitRequests = parseNumericHeader(headers.get('x-ratelimit-limit-requests'));
  const remainingRequests = parseNumericHeader(headers.get('x-ratelimit-remaining-requests'));
  const limitTokens = parseNumericHeader(headers.get('x-ratelimit-limit-tokens'));
  const remainingTokens = parseNumericHeader(headers.get('x-ratelimit-remaining-tokens'));
  const resetAtMs =
    parseResetMs(headers.get('x-ratelimit-reset-requests'), nowMs) ??
    parseResetMs(headers.get('x-ratelimit-reset-tokens'), nowMs);

  if (
    limitRequests === undefined &&
    remainingRequests === undefined &&
    limitTokens === undefined &&
    remainingTokens === undefined &&
    resetAtMs === undefined
  ) {
    return undefined;
  }
  return {
    ...(limitRequests !== undefined ? { limitRequests } : {}),
    ...(remainingRequests !== undefined ? { remainingRequests } : {}),
    ...(limitTokens !== undefined ? { limitTokens } : {}),
    ...(remainingTokens !== undefined ? { remainingTokens } : {}),
    ...(resetAtMs !== undefined ? { resetAtMs } : {}),
  };
}

function validateOrigin(origin: string, expectedOrigin: string): string {
  if (!isSafePublicHttpsOrigin(origin)) {
    throw new Error('Invalid or non-public provider origin');
  }
  const parsed = new URL(origin);
  if (expectedOrigin && parsed.origin !== expectedOrigin) {
    throw new Error('Provider origin does not match approved catalog origin');
  }
  return parsed.origin;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

async function readBoundedResponseJson(response: Response, maxBytes: number): Promise<unknown> {
  const declared = parseNumericHeader(response.headers.get('content-length'));
  if (declared !== undefined && declared > maxBytes) {
    throw new DirectProviderFailure('other', true, true);
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new DirectProviderFailure('other', true, true);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new DirectProviderFailure('other', true, true);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(combined));
}

/**
 * Origin-pinned OpenAI-compatible transport adapter for cataloged free-tier and custom providers.
 * Enforces public HTTPS origins, protocol allowlist, redirect blocking, and bounded responses.
 * Never forwards caller-supplied URLs and never leaks decrypted credentials in errors.
 */
export function createOpenAiCompatibleProviderAdapter(
  config: OpenAiCompatibleProviderAdapterConfig,
) {
  assertExecutableProviderDestination(config.providerKind, config.origin);
  const catalogEntry = getProviderCatalogEntry(config.providerKind);
  if (!catalogEntry) {
    throw new Error('Unsupported provider kind');
  }
  if (!ALLOWED_OPENAI_COMPAT_PROTOCOLS.has(catalogEntry.protocol)) {
    throw new Error(`Provider protocol ${catalogEntry.protocol} is not OpenAI-compatible`);
  }
  const pinnedOrigin = validateOrigin(config.origin, catalogEntry.defaultOrigin);
  const pinnedHostname = new URL(pinnedOrigin).hostname;
  const fetcher = config.fetcher ?? fetch;
  const timeoutMs = config.timeoutMs ?? 60_000;
  const maxResponseBytes = Math.max(
    1024,
    Math.floor(config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES),
  );
  const resolveHost: ProviderAddressResolver | undefined =
    config.resolveHost ??
    (config.fetcher === undefined
      ? (hostname) => lookup(hostname, { all: true, verbatim: true })
      : undefined);

  return {
    readonlyCatalogEntry: catalogEntry,
    async invoke(
      input: OpenAiCompatibleInvokeInput,
      nowMs = Date.now(),
    ): Promise<OpenAiCompatibleInvokeResult> {
      let contacted = false;
      let responseStarted = false;
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;

      try {
        assertExecutableProviderDestination(catalogEntry.kind, pinnedOrigin);
        // Resolve DNS and verify every resolved IP is public before opening any connection.
        if (resolveHost) {
          const answers = await resolveHost(pinnedHostname);
          if (
            !Array.isArray(answers) ||
            answers.length === 0 ||
            answers.some(
              (a) =>
                !a ||
                typeof a.address !== 'string' ||
                isIP(a.address) !== a.family ||
                !isPublicProviderAddress(a.address),
            )
          ) {
            throw new DirectProviderFailure('other', false, false);
          }
        }

        const rawSecret = await config.resolveSecret(config.credentialRef);
        const trimmedSecret = typeof rawSecret === 'string' ? rawSecret.trim() : '';

        let targetPath = `${catalogEntry.apiBasePath}/chat/completions`;
        let bearerToken: string | undefined;

        if (catalogEntry.authMechanism === 'account_id_token') {
          if (!isValidCloudflareCombinedCredential(trimmedSecret)) {
            throw new DirectProviderFailure('other', false, false);
          }
          const sep = trimmedSecret.indexOf(':');
          const accountId = trimmedSecret.slice(0, sep);
          const token = trimmedSecret.slice(sep + 1);
          targetPath = `${catalogEntry.apiBasePath.replace('{accountId}', accountId)}/chat/completions`;
          bearerToken = token;
        } else if (
          catalogEntry.keylessAllowed &&
          (trimmedSecret === '' || trimmedSecret === 'anonymous')
        ) {
          bearerToken = undefined;
        } else {
          if (!trimmedSecret || /[\p{Cc}\s]/u.test(trimmedSecret)) {
            throw new DirectProviderFailure('other', false, false);
          }
          bearerToken = trimmedSecret;
        }

        const endpointUrl = new URL(targetPath, pinnedOrigin);
        if (endpointUrl.origin !== pinnedOrigin) {
          throw new DirectProviderFailure('other', false, false);
        }

        const headers = new Headers({
          'content-type': 'application/json',
          accept: 'application/json',
          ...(catalogEntry.extraHeaders ?? {}),
        });
        if (bearerToken) {
          headers.set('authorization', `Bearer ${bearerToken}`);
        }

        const body: Record<string, unknown> = {
          model: input.upstreamModelId,
          messages: input.messages,
          stream: false,
          ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
          ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
          ...(input.topP !== undefined ? { top_p: input.topP } : {}),
          ...(input.tools && input.tools.length > 0 ? { tools: input.tools } : {}),
          ...(catalogEntry.forceSingleToolCall && input.tools && input.tools.length > 0
            ? { parallel_tool_calls: false }
            : {}),
        };

        contacted = true;
        const response = await fetcher(endpointUrl.toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          redirect: 'error',
          signal,
        });
        responseStarted = true;

        if (response.status >= 300 && response.status < 400) {
          throw new DirectProviderFailure('other', true, true, undefined, response.status);
        }

        const rateLimit = parseRateLimitObservation(response.headers, nowMs);
        if (!response.ok) {
          const category =
            response.status === 429
              ? 'rate-limit'
              : response.status >= 500
                ? 'server-error'
                : 'other';
          throw new DirectProviderFailure(
            category,
            true,
            true,
            parseRetryAfterSeconds(response.headers.get('retry-after')),
            response.status,
          );
        }

        const parsed = asRecord(await readBoundedResponseJson(response, maxResponseBytes));
        const choices = Array.isArray(parsed?.choices) ? parsed.choices : undefined;
        const first = asRecord(choices?.[0]);
        const finish = first?.finish_reason;
        const message = normalizeAssistantResponse(asRecord(first?.message), finish);
        if (
          !parsed ||
          typeof parsed.id !== 'string' ||
          !parsed.id ||
          choices?.length !== 1 ||
          first?.index !== 0 ||
          !message ||
          (finish !== 'stop' &&
            finish !== 'length' &&
            finish !== 'content_filter' &&
            finish !== 'tool_calls' &&
            finish !== null)
        ) {
          throw new DirectProviderFailure('other', true, true);
        }

        const usage = normalizeChatUsage(parsed.usage);
        const completion: ChatCompletion = {
          id: parsed.id,
          object: 'chat.completion',
          created:
            typeof parsed.created === 'number' && Number.isSafeInteger(parsed.created)
              ? parsed.created
              : Math.floor(nowMs / 1000),
          model: input.modelAlias,
          choices: [{ index: 0, message, finish_reason: finish }],
          ...(usage ? { usage } : {}),
        };

        return {
          completion,
          ...(rateLimit ? { rateLimit } : {}),
        };
      } catch (error) {
        if (error instanceof DirectProviderFailure) throw error;
        const timedOut =
          timeoutSignal.aborted || (error instanceof DOMException && error.name === 'TimeoutError');
        throw new DirectProviderFailure(timedOut ? 'timeout' : 'other', responseStarted, contacted);
      }
    },
  };
}
