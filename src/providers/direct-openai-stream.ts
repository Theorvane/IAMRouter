import type { ChatRequest } from '../gateway/chat-handler.ts';
import type { RouteCandidate } from '../routing/authorize-candidates.ts';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import {
  consumeDirectOpenAITextResponse,
  type DirectOpenAITextStreamCompletion,
  type DirectOpenAITextStreamPayload,
} from '../streaming/direct-openai-text-response.ts';
import {
  createDirectChatTransport,
  type DirectChatPorts,
  failVerifiedDirectOpenAi404,
} from './direct-chat.ts';

type Delta = Extract<DirectOpenAITextStreamPayload, { kind: 'delta' }>;

/** Internal adapter only: the caller must supply an already-authorized candidate. */
export function createDirectOpenAITextStreamInvoker(
  ports: DirectChatPorts,
): (
  candidate: RouteCandidate,
  request: ChatRequest,
  onDelta: (delta: Delta) => void | Promise<void>,
  cancellation?: AbortSignal,
) => Promise<DirectOpenAITextStreamCompletion> {
  const invoke = createDirectChatTransport(ports);
  return async (candidate, request, onDelta, cancellation) => {
    const {
      response,
      candidate: fixed,
      authoritativeModelNotFoundContract,
      clientModelAlias,
      timeout,
      signal,
    } = await invoke(candidate, request, true, cancellation);
    if (response.status === 404 && authoritativeModelNotFoundContract === 'openai-direct') {
      await failVerifiedDirectOpenAi404(response, signal);
    }
    try {
      return await consumeDirectOpenAITextResponse(
        response,
        { upstreamModelId: fixed.upstreamModelId, clientModelAlias },
        onDelta,
        signal,
      );
    } catch (error) {
      if (timeout.aborted) throw new DirectProviderFailure('timeout', true, true);
      if (error instanceof DirectProviderFailure) throw error;
      throw new DirectProviderFailure('other', true, true);
    }
  };
}
