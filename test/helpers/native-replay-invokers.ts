import type { ChatRequest } from '../../src/gateway/chat-handler.ts';
import { createDirectChatInvoker } from '../../src/providers/direct-chat.ts';
import { createDirectOpenAIFunctionStreamInvoker } from '../../src/providers/direct-openai-function-stream.ts';
import { createDirectOpenAITextStreamInvoker } from '../../src/providers/direct-openai-stream.ts';

export interface NativeReplayPorts {
  readonly credentialRef: string;
  readonly resolveSecret: (ref: string) => Promise<string | undefined>;
  readonly fetcher: typeof fetch;
  readonly timeoutMs?: number;
}
interface Target {
  readonly upstreamModelId: string;
  /** Retained fixture DTO data, never a native routing override. */
  readonly authorizedProviderSlugs?: readonly string[];
}
const candidate = (target: Target) => ({
  id: 'native-replay',
  kind: 'managed' as const,
  providerId: 'provider',
  upstreamModelId: target.upstreamModelId,
});
const ports = (input: NativeReplayPorts) => {
  if (typeof input.fetcher !== 'function') throw new Error('Synthetic fetch is required');
  return {
    ...input,
    get timeoutMs() {
      return input.timeoutMs ?? 30_000;
    },
    registrations: [
      { providerId: 'provider', kind: 'openai' as const, credentialRef: input.credentialRef },
    ],
  };
};
/** Test-only registered native mock: no retired kind/origin/transport and no default fetch. */
export function createNativeChatReplay(input: NativeReplayPorts) {
  const invoke = createDirectChatInvoker(ports(input));
  return (target: Target, request: ChatRequest) => invoke(candidate(target), request);
}
export function createNativeTextReplay(input: NativeReplayPorts) {
  const invoke = createDirectOpenAITextStreamInvoker(ports(input));
  return (
    target: Target,
    ...rest: Parameters<typeof invoke> extends [unknown, ...infer R] ? R : never
  ) => invoke(candidate(target), ...rest);
}

export function createNativeFunctionReplay(input: NativeReplayPorts) {
  const invoke = createDirectOpenAIFunctionStreamInvoker(ports(input));
  return (
    target: Target,
    ...rest: Parameters<typeof invoke> extends [unknown, ...infer R] ? R : never
  ) => invoke(candidate(target), ...rest);
}
