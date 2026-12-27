import type { ChatRequest } from '../../src/gateway/chat-handler.ts';
import { snapshotLogprobControls } from '../../src/gateway/chat-parameters.ts';
import type { RouteCandidate } from '../../src/routing/authorize-candidates.ts';
import { DirectProviderFailure } from '../../src/routing/invoke-jev-managed-route.ts';
import { consumeOpenRouterFunctionStream } from '../../src/streaming/openrouter-function-stream-consumer.ts';
import { consumeOpenRouterTextStream } from '../../src/streaming/openrouter-stream-consumer.ts';
import type {
  FunctionStreamPayload,
  TextStreamPayload,
} from '../../src/streaming/stream-chunks.ts';

/**
 * An in-process managed-provider mock for the local compatible stream contract.
 * It has no account, origin input, default fetch, DNS or retired provider transport.
 * Native wire encoders have separate real-native fixtures. This replay keeps
 * local final-choice sidecars, EOF and backpressure checks independent of them.
 */
export const COMPATIBLE_REPLAY_URL = 'https://compatible.fixture.example/v1/chat/completions';
interface ReplayPorts {
  readonly providerId?: string;
  readonly credentialRef?: string;
  readonly resolveSecret: (ref: string) => Promise<string | undefined>;
  readonly fetcher: typeof fetch;
}
async function response(
  ports: ReplayPorts,
  candidate: RouteCandidate,
  request: ChatRequest,
  signal?: AbortSignal,
) {
  const fixed = structuredClone(request);
  const controls = snapshotLogprobControls(fixed.logprobs, fixed.top_logprobs);
  const model = candidate.upstreamModelId;
  if (candidate.kind !== 'managed' || candidate.providerId !== (ports.providerId ?? 'provider'))
    throw new DirectProviderFailure('other', false, false);
  const body = { ...fixed, ...controls, model, stream: true } as Record<string, unknown>;
  delete body.provider;
  const key = await ports.resolveSecret(ports.credentialRef ?? 'secret/reference');
  if (!key) throw new DirectProviderFailure('other', false, false);
  return ports.fetcher(COMPATIBLE_REPLAY_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    ...(signal ? { signal } : {}),
  });
}

export function createCompatibleTextReplay(ports: ReplayPorts) {
  return async (
    candidate: RouteCandidate,
    request: ChatRequest,
    onDelta: (delta: Extract<TextStreamPayload, { kind: 'delta' }>) => void | Promise<void>,
    signal?: AbortSignal,
  ) => {
    const upstream = await response(ports, candidate, request, signal);
    try {
      if (upstream.status !== 200 || !upstream.body) throw Error();
      const result = await consumeOpenRouterTextStream(
        upstream.body,
        { upstreamModelId: candidate.upstreamModelId, clientModelAlias: request.model },
        onDelta,
        signal,
      );
      if (result.status !== 'complete') throw Error();
      return result;
    } catch {
      throw new DirectProviderFailure('other', true, true);
    }
  };
}

export function createCompatibleFunctionReplay(ports: ReplayPorts) {
  return async (
    candidate: RouteCandidate,
    request: ChatRequest,
    onDelta: (delta: Extract<FunctionStreamPayload, { kind: 'delta' }>) => void | Promise<void>,
    signal?: AbortSignal,
  ) => {
    const upstream = await response(ports, candidate, request, signal);
    try {
      if (upstream.status !== 200 || !upstream.body) throw Error();
      const result = await consumeOpenRouterFunctionStream(
        upstream.body,
        { upstreamModelId: candidate.upstreamModelId, clientModelAlias: request.model },
        onDelta,
        signal,
      );
      if (result.status !== 'complete') throw Error();
      return result;
    } catch {
      throw new DirectProviderFailure('other', true, true);
    }
  };
}
