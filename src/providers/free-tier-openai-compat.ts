import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { normalizeAssistantResponse } from './assistant-response.ts';
import { normalizeChatUsage } from './chat-usage.ts';
import type { ChatCompletion } from './direct-chat.ts';
import { getProviderCatalogEntry, type ProviderAccountKind } from './provider-catalog.ts';
import { parseRetryAfterSeconds } from './retry-after.ts';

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
  readonly timeoutMs?: number;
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
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error('Invalid provider origin');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== origin ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error('Invalid provider origin');
  }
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

/**
 * Origin-pinned OpenAI-compatible transport adapter for cataloged free-tier and custom providers.
 * Never forwards caller-supplied URLs and never leaks decrypted credentials in errors.
 */
export function createOpenAiCompatibleProviderAdapter(
  config: OpenAiCompatibleProviderAdapterConfig,
) {
  const catalogEntry = getProviderCatalogEntry(config.providerKind);
  if (!catalogEntry) {
    throw new Error('Unsupported provider kind');
  }
  const pinnedOrigin = validateOrigin(config.origin, catalogEntry.defaultOrigin);
  const fetcher = config.fetcher ?? fetch;
  const timeoutMs = config.timeoutMs ?? 60_000;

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
        const rawSecret = await config.resolveSecret(config.credentialRef);
        const trimmedSecret = typeof rawSecret === 'string' ? rawSecret.trim() : '';

        let targetPath = `${catalogEntry.apiBasePath}/chat/completions`;
        let bearerToken: string | undefined;

        if (catalogEntry.authMechanism === 'account_id_token') {
          const sep = trimmedSecret.indexOf(':');
          const accountId = sep > 0 ? trimmedSecret.slice(0, sep).trim() : '';
          const token = sep > 0 ? trimmedSecret.slice(sep + 1).trim() : '';
          if (!/^[A-Za-z0-9_-]{8,64}$/u.test(accountId) || !token || /[\p{Cc}\s]/u.test(token)) {
            throw new DirectProviderFailure('other', false, false);
          }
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
          signal,
        });
        responseStarted = true;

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

        const parsed = asRecord(await response.json());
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
