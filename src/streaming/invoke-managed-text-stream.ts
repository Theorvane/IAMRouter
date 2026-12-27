import type { ChatRequest } from '../gateway/chat-handler.ts';
import { type ChatLogprobs, snapshotChatLogprobs } from '../providers/chat-logprobs.ts';
import { snapshotChatUsage } from '../providers/chat-usage.ts';
import type { createDirectOpenAITextStreamInvoker } from '../providers/direct-openai-stream.ts';
import {
  DirectProviderFailure,
  invokeManagedRoute,
  type JevManagedRouteInput,
  type JevManagedRoutePorts,
  type JevManagedRouteResult,
} from '../routing/invoke-jev-managed-route.ts';
import { encodeTextSse } from './client-sse.ts';
import type { DirectOpenAITextStreamCompletion } from './direct-openai-text-response.ts';
import type { StreamChunkIdentity, TextStreamPayload } from './stream-chunks.ts';

type ProviderComplete = DirectOpenAITextStreamCompletion &
  Pick<Extract<TextStreamPayload, { kind: 'usage' }>, 'nativeFinishReason'>;
type Complete = Omit<ProviderComplete, 'usageLogprobs'>;
export interface ManagedTextStreamInput extends Omit<JevManagedRouteInput<Complete>, 'ports'> {
  readonly request: ChatRequest;
  readonly signal?: AbortSignal;
  readonly onFrame: (frame: string, identity: StreamChunkIdentity) => void | Promise<void>;
  readonly ports: Omit<JevManagedRoutePorts<Complete>, 'invokeDirect'> & {
    readonly invokeDirectTextStream: ReturnType<typeof createDirectOpenAITextStreamInvoker>;
  };
}
export type ManagedTextStreamResult =
  | Exclude<JevManagedRouteResult<Complete>, { status: 'invoked' }>
  | (Extract<JevManagedRouteResult<Complete>, { status: 'invoked' }> & {
      readonly finalFrames: readonly string[];
    });

/** Retain managed routing controls; final usage and DONE await required handoffs. */
export async function invokeManagedTextStream(
  input: ManagedTextStreamInput,
): Promise<ManagedTextStreamResult> {
  if (!input.ports.writeUsage)
    return { status: 'failed', reason: 'usage-unavailable', possiblyBilled: false };
  const delivery = createTextStreamDelivery(input);
  const { invokeDirectTextStream, ...ports } = input.ports;
  const result = await invokeManagedRoute({
    ...input,
    ports: {
      ...ports,
      invokeDirect: (candidate) =>
        delivery.invoke((onDelta) =>
          invokeDirectTextStream(candidate, input.request, onDelta, input.signal),
        ),
    },
  });
  if (result.status !== 'invoked') return result;
  return { ...result, finalFrames: delivery.finalFrames(result.response) };
}

/** Shared framing/identity checks; the caller supplies the authorized execution lifecycle. */
export function createTextStreamDelivery(input: {
  readonly modelAlias: string;
  readonly signal?: AbortSignal;
  readonly onFrame: ManagedTextStreamInput['onFrame'];
}) {
  const state: {
    terminal?: StreamChunkIdentity & { readonly finishReason: Complete['finishReason'] };
  } = {};
  let usageLogprobs: ChatLogprobs | null | undefined;
  const getTerminal = () => state.terminal;
  return {
    invoke: async (
      operation: (
        onDelta: Parameters<ManagedTextStreamInput['ports']['invokeDirectTextStream']>[2],
      ) => Promise<ProviderComplete>,
    ): Promise<Complete> => {
      let emitted = false;
      let identity: StreamChunkIdentity | undefined;
      delete state.terminal;
      usageLogprobs = undefined;
      try {
        if (input.signal?.aborted) throw new DirectProviderFailure('other', false, false);
        const complete = await operation(async (delta) => {
          emitted = true;
          if (
            input.signal?.aborted ||
            state.terminal ||
            delta.model !== input.modelAlias ||
            (identity &&
              (identity.id !== delta.id ||
                identity.created !== delta.created ||
                identity.model !== delta.model))
          )
            throw new DirectProviderFailure('other', true, true);
          identity ??= Object.freeze({
            id: delta.id,
            created: delta.created,
            model: delta.model,
          });
          const frame = encodeTextSse(delta);
          if (frame === undefined) throw new DirectProviderFailure('other', true, true);
          if (delta.finishReason !== null)
            state.terminal = { ...identity, finishReason: delta.finishReason };
          await input.onFrame(frame, identity);
        });
        const terminal = getTerminal();
        if (
          input.signal?.aborted ||
          !terminal ||
          terminal.id !== complete.id ||
          terminal.model !== complete.model ||
          terminal.finishReason !== complete.finishReason
        )
          throw new DirectProviderFailure('other', true, true);
        usageLogprobs = snapshotChatLogprobs(complete.usageLogprobs);
        const nativeFinishReason: unknown = complete.nativeFinishReason;
        const serviceTier: unknown = complete.serviceTier;
        const systemFingerprint: unknown = complete.systemFingerprint;
        if (
          [nativeFinishReason, serviceTier, systemFingerprint].some(
            (value) => value !== undefined && value !== null && typeof value !== 'string',
          )
        )
          throw new DirectProviderFailure('other', true, true);
        return {
          status: 'complete' as const,
          id: complete.id,
          model: complete.model,
          finishReason: complete.finishReason,
          usage: snapshotChatUsage(complete.usage),
          ...(nativeFinishReason === undefined
            ? {}
            : { nativeFinishReason: nativeFinishReason as string | null }),
          ...(serviceTier === undefined ? {} : { serviceTier: serviceTier as string | null }),
          ...(systemFingerprint === undefined
            ? {}
            : { systemFingerprint: systemFingerprint as string | null }),
        };
      } catch (error) {
        if (emitted || input.signal?.aborted)
          throw new DirectProviderFailure(
            'other',
            emitted,
            emitted || (error instanceof DirectProviderFailure && error.possiblyBilled),
          );
        throw error;
      }
    },
    finalFrames(response: Complete): readonly string[] {
      if (!state.terminal) throw new DirectProviderFailure('other', true, true);
      const usage = encodeTextSse({
        kind: 'usage',
        ...state.terminal,
        usage: response.usage,
        ...(usageLogprobs === undefined ? {} : { logprobs: usageLogprobs }),
        ...(response.nativeFinishReason === undefined
          ? {}
          : { nativeFinishReason: response.nativeFinishReason }),
        ...(response.serviceTier === undefined ? {} : { serviceTier: response.serviceTier }),
        ...(response.systemFingerprint === undefined
          ? {}
          : { systemFingerprint: response.systemFingerprint }),
      });
      return Object.freeze([...(usage === undefined ? [] : [usage]), 'data: [DONE]\n\n']);
    },
  };
}
