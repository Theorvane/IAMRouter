import { z } from 'zod';
import { snapshotBoundedJsonObject } from '../gateway/chat-tools.ts';
import type { ModelExecutionEligibility } from './model-modality.ts';

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 1536;
export const EMBEDDING_ALIAS = 'embedding/default';
export const EMBEDDING_ENDPOINT = '/v1/embeddings';
export const EMBEDDING_ORIGIN = 'https://api.openai.com';
export const EMBEDDING_MAX_BYTES = 32768;
const input = z.strictObject({
  model: z.literal(EMBEDDING_ALIAS),
  input: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(16)]),
  dimensions: z.literal(EMBEDDING_DIMENSIONS).optional(),
  encoding_format: z.literal('float').optional(),
});
export class InvalidEmbeddingProtocol extends Error {
  constructor() {
    super('Invalid embedding protocol');
  }
}
export function embeddingExecutionEligibility(
  optIn: boolean,
  enabled: boolean,
): ModelExecutionEligibility {
  return Object.freeze({
    liveEndpoint: optIn ? EMBEDDING_ENDPOINT : null,
    canActivate: optIn,
    requiresConfirmation: false,
    routingEligibility: !optIn ? 'unsupported_modality' : enabled ? 'eligible' : 'model_disabled',
  } as const);
}
export function captureEmbeddingInput(value: unknown) {
  try {
    const parsed = input.parse(snapshotBoundedJsonObject(value));
    const texts = typeof parsed.input === 'string' ? [parsed.input] : parsed.input;
    const bytes = texts.reduce((total, text) => total + Buffer.byteLength(text), 0);
    if (bytes > EMBEDDING_MAX_BYTES || texts.some((text) => Buffer.byteLength(text) > 8192))
      throw new InvalidEmbeddingProtocol();
    return Object.freeze({
      count: texts.length,
      inputUnits: bytes + 512,
      wire: JSON.stringify({
        model: EMBEDDING_MODEL,
        input: texts,
        dimensions: EMBEDDING_DIMENSIONS,
        encoding_format: 'float',
      }),
    });
  } catch {
    throw new InvalidEmbeddingProtocol();
  }
}
const usage = z.object({
  prompt_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  total_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
const output = z.object({
  model: z.literal(EMBEDDING_MODEL),
  data: z
    .array(
      z.object({
        index: z.number().int().min(0).max(15),
        embedding: z.array(z.number().finite()).length(EMBEDDING_DIMENSIONS),
      }),
    )
    .min(1)
    .max(16),
  usage: usage.optional(),
});
/** Exact model, index coverage, finite vectors and dimensions; never retain provider extras. */
export function decodeEmbeddingOutput(request: { readonly count: number }, bytes: Uint8Array) {
  try {
    if (bytes.byteLength > 1048576) throw new InvalidEmbeddingProtocol();
    const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!raw || typeof raw !== 'object' || 'error' in raw) throw new InvalidEmbeddingProtocol();
    const parsed = output.parse(raw);
    if (
      parsed.data.length !== request.count ||
      new Set(parsed.data.map((row) => row.index)).size !== request.count ||
      parsed.data.some((row) => row.index >= request.count) ||
      (parsed.usage && parsed.usage.total_tokens !== parsed.usage.prompt_tokens)
    )
      throw new InvalidEmbeddingProtocol();
    return {
      object: 'list' as const,
      model: EMBEDDING_ALIAS,
      data: parsed.data
        .sort((a, b) => a.index - b.index)
        .map((row) => ({ object: 'embedding' as const, ...row })),
      ...(parsed.usage ? { usage: parsed.usage } : {}),
    };
  } catch {
    throw new InvalidEmbeddingProtocol();
  }
}
