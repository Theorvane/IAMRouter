import { type ChatLogprobs, snapshotChatLogprobs } from '../providers/chat-logprobs.ts';
import { snapshotChatUsage } from '../providers/chat-usage.ts';
import { DirectProviderFailure } from '../routing/invoke-jev-managed-route.ts';
import { encodeFunctionSse } from './client-sse.ts';
import type { DirectOpenAIFunctionStreamCompletion } from './direct-openai-function-response.ts';
import type { ManagedFunctionStreamInput } from './invoke-managed-function-stream.ts';
import type { FunctionStreamPayload, StreamChunkIdentity } from './stream-chunks.ts';

type ProviderComplete = DirectOpenAIFunctionStreamCompletion &
  Pick<Extract<FunctionStreamPayload, { kind: 'usage' }>, 'nativeFinishReason'>;
type Complete = Omit<ProviderComplete, 'usageLogprobs' | 'toolCalls'>;
/** Shared framing/identity checks; the caller supplies the authorized execution lifecycle. */
export function createFunctionStreamDelivery(input: {
  readonly modelAlias: string;
  readonly signal?: AbortSignal;
  readonly onFrame: ManagedFunctionStreamInput['onFrame'];
}) {
  const state: {
    terminal?: StreamChunkIdentity & { readonly finishReason: Complete['finishReason'] };
  } = {};
  let usageLogprobs: ChatLogprobs | null | undefined;
  const getTerminal = () => state.terminal;
  return {
    invoke: async (
      operation: (
        onDelta: Parameters<ManagedFunctionStreamInput['ports']['invokeDirectFunctionStream']>[2],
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
          const frame = encodeFunctionSse(delta);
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
      const usage = encodeFunctionSse({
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
