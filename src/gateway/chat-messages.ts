import {
  type GoogleThoughtSignatureContent,
  MAX_GOOGLE_SIGNATURE_UNITS,
  snapshotGoogleThoughtSignature,
} from '../providers/google-thought-signature.ts';
import { type ReasoningDetail, snapshotReasoningDetails } from '../providers/reasoning-details.ts';
import { MAX_INLINE_IMAGE_HISTORY_UNITS } from './inline-image-parts.ts';
import { type ChatContentPart, snapshotPromptCacheTextParts } from './prompt-cache-parts.ts';

export interface ChatFunctionCall {
  readonly extra_content?: GoogleThoughtSignatureContent;
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}

export type ChatMessage =
  | {
      readonly role: 'system' | 'developer' | 'user';
      readonly content: string | readonly ChatContentPart[];
      readonly name?: string;
      readonly tool_calls?: never;
      readonly tool_call_id?: never;
      readonly reasoning?: never;
      readonly refusal?: never;
      readonly reasoning_details?: never;
    }
  | {
      readonly role: 'assistant';
      readonly content: string | null | readonly ChatContentPart[];
      readonly name?: string;
      readonly tool_calls?: readonly ChatFunctionCall[];
      readonly tool_call_id?: never;
      readonly reasoning?: string | null;
      readonly refusal?: string | null;
      readonly reasoning_details?: readonly ReasoningDetail[];
    }
  | {
      readonly role: 'tool';
      readonly content: string | readonly ChatContentPart[];
      readonly tool_call_id: string;
      readonly name?: never;
      readonly tool_calls?: never;
      readonly reasoning?: never;
      readonly refusal?: never;
      readonly reasoning_details?: never;
    };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function exact(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

/** Keep validated caller property order on pass-through objects while dropping unknown/omitted keys. */
function orderedObject(
  source: Record<string, unknown>,
  values: Record<string, unknown>,
): Readonly<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) if (Object.hasOwn(values, key)) result[key] = values[key];
  for (const key of Object.keys(values)) if (!Object.hasOwn(result, key)) result[key] = values[key];
  return Object.freeze(result);
}

function snapshotCalls(value: unknown): readonly ChatFunctionCall[] {
  if (!Array.isArray(value)) throw new TypeError('Invalid chat messages');
  const length = value.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > 128)
    throw new TypeError('Invalid chat messages');
  const ids = new Set<string>();
  const calls: ChatFunctionCall[] = [];
  let signatureUnits = 0;
  const source: readonly unknown[] = value;
  const entries = Array.from({ length }, (_, index) => source[index]);
  for (const item of entries) {
    const call = record(item);
    if (!call) throw new TypeError('Invalid chat messages');
    const { id, type, function: rawOperation } = call;
    const operation = record(rawOperation);
    if (!operation) throw new TypeError('Invalid chat messages');
    const { name, arguments: argumentsValue } = operation;
    if (
      !exact(call, ['id', 'type', 'function', 'extra_content']) ||
      typeof id !== 'string' ||
      !id ||
      ids.has(id) ||
      type !== 'function' ||
      !exact(operation, ['name', 'arguments']) ||
      typeof name !== 'string' ||
      !name ||
      typeof argumentsValue !== 'string'
    )
      throw new TypeError('Invalid chat messages');
    const extra = Object.hasOwn(call, 'extra_content')
      ? snapshotGoogleThoughtSignature(call.extra_content)
      : undefined;
    signatureUnits += extra?.google.thought_signature.length ?? 0;
    if (signatureUnits > MAX_GOOGLE_SIGNATURE_UNITS) throw new TypeError('Invalid chat messages');
    ids.add(id);
    calls.push(
      orderedObject(call, {
        id,
        type: 'function',
        ...(extra === undefined ? {} : { extra_content: extra }),
        function: orderedObject(operation, { name, arguments: argumentsValue }),
      }) as unknown as ChatFunctionCall,
    );
  }
  return Object.freeze(calls);
}

/** Capture a complete bounded text/image/function history before asynchronous routing. */
export function snapshotChatMessages(value: unknown): readonly ChatMessage[] {
  if (!Array.isArray(value)) throw new TypeError('Invalid chat messages');
  const length = value.length;
  if (!Number.isSafeInteger(length) || length < 1) throw new TypeError('Invalid chat messages');
  const messages: ChatMessage[] = [];
  let conversationSeen = false;
  let imageUnits = 0;
  const pending = new Map<string, string>();
  const source: readonly unknown[] = value;
  const entries = Array.from({ length }, (_, index) => source[index]);
  for (const raw of entries) {
    const item = record(raw);
    if (!item) throw new TypeError('Invalid chat messages');
    const role = item.role;
    if (typeof role !== 'string') throw new TypeError('Invalid chat messages');
    const content = snapshotMessageContent(item.content, role === 'user');
    if (Array.isArray(content))
      for (const part of content) {
        if (part.type === 'image_url') imageUnits += part.image_url.url.length;
      }
    if (imageUnits > MAX_INLINE_IMAGE_HISTORY_UNITS) throw new TypeError('Invalid chat messages');
    if (role === 'tool') {
      const toolCallId = item.tool_call_id;
      const hasName = Object.hasOwn(item, 'name');
      const name = hasName ? item.name : undefined;
      if (
        !exact(item, ['role', 'content', 'tool_call_id', 'name']) ||
        content === null ||
        content === undefined ||
        typeof toolCallId !== 'string' ||
        !pending.has(toolCallId) ||
        (hasName && (typeof name !== 'string' || name !== pending.get(toolCallId)))
      )
        throw new TypeError('Invalid chat messages');
      pending.delete(toolCallId);
      messages.push(
        orderedObject(item, { role, content, tool_call_id: toolCallId }) as unknown as ChatMessage,
      );
      continue;
    }
    const name = item.name;
    if (pending.size > 0) throw new TypeError('Invalid chat messages');
    if (role !== 'system' && role !== 'developer' && role !== 'user' && role !== 'assistant')
      throw new TypeError('Invalid chat messages');
    const instruction = role === 'system' || role === 'developer';
    if (instruction && conversationSeen) throw new TypeError('Invalid chat messages');
    if (!instruction) conversationSeen = true;
    if (name !== undefined && typeof name !== 'string')
      throw new TypeError('Invalid chat messages');
    const hasRefusal = Object.hasOwn(item, 'refusal');
    const refusal = hasRefusal ? item.refusal : undefined;
    if (hasRefusal && (role !== 'assistant' || (refusal !== null && typeof refusal !== 'string')))
      throw new TypeError('Invalid chat messages');
    const refusalContent = hasRefusal ? { refusal: refusal as string | null } : {};
    const hasReasoning = Object.hasOwn(item, 'reasoning');
    const reasoning = hasReasoning ? item.reasoning : undefined;
    if (
      hasReasoning &&
      (role !== 'assistant' || (reasoning !== null && typeof reasoning !== 'string'))
    )
      throw new TypeError('Invalid chat messages');
    const reasoningContent = hasReasoning ? { reasoning: reasoning as string | null } : {};
    const hasDetails = Object.hasOwn(item, 'reasoning_details');
    const details = hasDetails ? snapshotReasoningDetails(item.reasoning_details) : undefined;
    if (hasDetails && (role !== 'assistant' || details === undefined))
      throw new TypeError('Invalid chat messages');
    const detailContent = details === undefined ? {} : { reasoning_details: details };
    if (role === 'assistant' && Object.hasOwn(item, 'tool_calls')) {
      const toolCalls = item.tool_calls;
      if (
        !exact(item, [
          'role',
          'content',
          'name',
          'tool_calls',
          'reasoning',
          'reasoning_details',
          'refusal',
        ])
      )
        throw new TypeError('Invalid chat messages');
      const calls = snapshotCalls(toolCalls);
      for (const call of calls) pending.set(call.id, call.function.name);
      messages.push(
        orderedObject(item, {
          role,
          content: content === undefined ? null : content,
          ...(name === undefined ? {} : { name }),
          tool_calls: calls,
          ...refusalContent,
          ...reasoningContent,
          ...detailContent,
        }) as unknown as ChatMessage,
      );
      continue;
    }
    const noTextAssistant = role === 'assistant' && (content === null || content === undefined);
    if (
      !exact(item, [
        'role',
        'content',
        'name',
        ...(role === 'assistant' ? ['reasoning', 'reasoning_details', 'refusal'] : []),
      ]) ||
      ((content === null || content === undefined) && !noTextAssistant)
    )
      throw new TypeError('Invalid chat messages');
    if (role === 'assistant') {
      messages.push(
        orderedObject(item, {
          role,
          content: content ?? null,
          ...(name === undefined ? {} : { name }),
          ...refusalContent,
          ...reasoningContent,
          ...detailContent,
        }) as unknown as ChatMessage,
      );
    } else {
      if (content === null || content === undefined) throw new TypeError('Invalid chat messages');
      messages.push(
        orderedObject(item, {
          role,
          content,
          ...(name === undefined ? {} : { name }),
        }) as unknown as ChatMessage,
      );
    }
  }
  if (pending.size > 0) throw new TypeError('Invalid chat messages');
  return Object.freeze(messages);
}

function snapshotMessageContent(
  value: unknown,
  allowImages: boolean,
): string | null | undefined | readonly ChatContentPart[] {
  if (value === undefined || value === null || typeof value === 'string') return value;
  return allowImages
    ? snapshotPromptCacheTextParts(value, true)
    : snapshotPromptCacheTextParts(value);
}
