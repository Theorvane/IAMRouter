/** Legacy local contract aliases; implementation is provider-neutral. */
export type {
  FunctionCallFragment,
  FunctionStreamPayload as OpenRouterFunctionStreamPayload,
  StreamModelScope,
  TextStreamPayload as OpenRouterTextStreamPayload,
} from './stream-chunks.ts';
export {
  decodeFunctionStreamPayload as decodeOpenRouterFunctionStreamPayload,
  decodeTextStreamPayload as decodeOpenRouterStreamPayload,
  snapshotFunctionCallFragments,
} from './stream-chunks.ts';
