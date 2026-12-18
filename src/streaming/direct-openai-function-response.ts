import { parseRetryAfterSeconds } from '../providers/retry-after.ts';
import {
  DirectProviderFailure,
  type DirectProviderFailureCategory,
} from '../routing/invoke-jev-managed-route.ts';
import { normalizeDirectOpenAIStreamEnvelope } from './direct-openai-stream-envelope.ts';
import {
  type OpenRouterFunctionStreamOutcome,
  OpenRouterFunctionStreamSequence,
} from './openrouter-function-stream-sequence.ts';
import {
  decodeOpenRouterFunctionStreamPayload,
  type OpenRouterFunctionStreamPayload,
  type StreamModelScope,
} from './openrouter-stream-chunks.ts';
import { parseSseDataEvents } from './parse-sse-data-events.ts';
import { waitForStreamOperation } from './wait-for-stream-operation.ts';

type NativeDelta = Omit<
  Extract<OpenRouterFunctionStreamPayload, { kind: 'delta' }>,
  'reasoning' | 'reasoningDetails' | 'nativeFinishReason'
>;
type NativeUsage = Omit<
  Extract<OpenRouterFunctionStreamPayload, { kind: 'usage' }>,
  'nativeFinishReason'
>;
export type DirectOpenAIFunctionStreamPayload =
  | NativeDelta
  | NativeUsage
  | Extract<OpenRouterFunctionStreamPayload, { kind: 'done' | 'error' }>;
export type DirectOpenAIFunctionStreamCompletion = Omit<
  Extract<OpenRouterFunctionStreamOutcome, { status: 'complete' }>,
  'nativeFinishReason'
>;
/** Native function subset: ordinary null usage is not a final usage event. */
export function decodeDirectOpenAIFunctionPayload(
  payload: string,
  scope: StreamModelScope,
): DirectOpenAIFunctionStreamPayload {
  try {
    return decodeOpenRouterFunctionStreamPayload(
      normalizeDirectOpenAIStreamEnvelope(payload, true),
      scope,
    );
  } catch {
    throw new Error('Invalid direct OpenAI stream chunk');
  }
}
function fail(
  response: Response,
  category: DirectProviderFailureCategory,
  contentDelivered = false,
): never {
  try {
    void response.body?.cancel().catch(() => {});
  } catch {
    /* Cleanup cannot delay or replace a fixed failure. */
  }
  const rejected = response.status === 429 || response.status === 503;
  throw new DirectProviderFailure(
    category,
    true,
    true,
    rejected ? parseRetryAfterSeconds(response.headers.get('retry-after')) : undefined,
    response.status,
    contentDelivered,
  );
}

/** Consume one already-authorized native response; completed calls are bounded response content, never metadata. */
export async function consumeDirectOpenAIFunctionResponse(
  response: Response,
  scope: StreamModelScope,
  onDelta: (delta: NativeDelta) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<DirectOpenAIFunctionStreamCompletion> {
  if (response.status !== 200)
    return fail(
      response,
      response.status === 429 ? 'rate-limit' : response.status >= 500 ? 'server-error' : 'other',
    );
  if (
    response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
      'text/event-stream' ||
    !response.body
  )
    return fail(response, 'other');
  const sequence = new OpenRouterFunctionStreamSequence();
  let delivered = false;
  try {
    const fixedScope = Object.freeze({
      upstreamModelId: scope.upstreamModelId,
      clientModelAlias: scope.clientModelAlias,
    });
    let created: number | undefined;
    for await (const data of parseSseDataEvents(response.body, undefined, signal)) {
      const event = decodeDirectOpenAIFunctionPayload(data, fixedScope);
      if ('created' in event) {
        if (created !== undefined && event.created !== created) throw Error();
        created = event.created;
      }
      sequence.accept(event);
      if (event.kind === 'delta') {
        delivered = true;
        await waitForStreamOperation(Promise.resolve(onDelta(event)), signal);
      }
      if (event.kind === 'done' || event.kind === 'error') break;
    }
    const result = sequence.finish();
    if (result.status !== 'complete') return fail(response, 'other', delivered);
    return result;
  } catch {
    sequence.discard();
    return fail(response, 'other', delivered);
  }
}
