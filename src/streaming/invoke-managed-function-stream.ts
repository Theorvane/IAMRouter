import type { ChatRequest } from '../gateway/chat-handler.ts';
import type { createDirectOpenAIFunctionStreamInvoker } from '../providers/direct-openai-function-stream.ts';
import {
  invokeManagedRoute,
  type JevManagedRouteInput,
  type JevManagedRoutePorts,
  type JevManagedRouteResult,
} from '../routing/invoke-jev-managed-route.ts';
import type { DirectOpenAIFunctionStreamCompletion } from './direct-openai-function-response.ts';
import { createFunctionStreamDelivery } from './function-stream-delivery.ts';
import type { FunctionStreamPayload, StreamChunkIdentity } from './stream-chunks.ts';

type Complete = Omit<DirectOpenAIFunctionStreamCompletion, 'toolCalls' | 'usageLogprobs'> &
  Pick<Extract<FunctionStreamPayload, { kind: 'usage' }>, 'nativeFinishReason'>;
export interface ManagedFunctionStreamInput extends Omit<JevManagedRouteInput<Complete>, 'ports'> {
  readonly request: ChatRequest;
  readonly signal?: AbortSignal;
  readonly onFrame: (frame: string, identity: StreamChunkIdentity) => void | Promise<void>;
  readonly ports: Omit<JevManagedRoutePorts<Complete>, 'invokeDirect'> & {
    readonly invokeDirectFunctionStream: ReturnType<typeof createDirectOpenAIFunctionStreamInvoker>;
  };
}
export type ManagedFunctionStreamResult =
  | Exclude<JevManagedRouteResult<Complete>, { status: 'invoked' }>
  | (Extract<JevManagedRouteResult<Complete>, { status: 'invoked' }> & {
      readonly finalFrames: readonly string[];
    });

/** Retain managed routing controls; final usage and DONE await required handoffs. */
export async function invokeManagedFunctionStream(
  input: ManagedFunctionStreamInput,
): Promise<ManagedFunctionStreamResult> {
  if (!input.ports.writeUsage)
    return { status: 'failed', reason: 'usage-unavailable', possiblyBilled: false };
  const delivery = createFunctionStreamDelivery(input);
  const { invokeDirectFunctionStream, ...ports } = input.ports;
  const result = await invokeManagedRoute({
    ...input,
    ports: {
      ...ports,
      invokeDirect: (candidate) =>
        delivery.invoke((onDelta) =>
          invokeDirectFunctionStream(candidate, input.request, onDelta, input.signal),
        ),
    },
  });
  if (result.status !== 'invoked') return result;
  return { ...result, finalFrames: delivery.finalFrames(result.response) };
}
