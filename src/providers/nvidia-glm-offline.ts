import { z } from 'zod';
import { snapshotBoundedJsonObject } from '../gateway/chat-tools.ts';

const unit = z.number().min(0).max(1);
const penalty = z.number().min(-2).max(2);
const stop = z.string().min(1).max(256);
const requestSchema = z.strictObject({
  model: z.literal('z-ai/glm-5.3-flash'),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['system', 'user', 'assistant']),
        content: z.string().min(1),
      }),
    )
    .min(1)
    .max(16),
  max_tokens: z.number().int().min(1).max(1024),
  stream: z.literal(false),
  temperature: unit.optional(),
  top_p: unit.optional(),
  frequency_penalty: penalty.optional(),
  presence_penalty: penalty.optional(),
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  stop: z.union([stop, z.array(stop).min(1).max(4), z.null()]).optional(),
});

/** Pure synthetic request preview only; no admission, response validation or transport. */
export function previewNvidiaGlmText(input: unknown) {
  try {
    const snapshot = snapshotBoundedJsonObject(input);
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 8192) throw Error();
    const body = requestSchema.parse(snapshot);
    for (const message of body.messages) Object.freeze(message);
    Object.freeze(body.messages);
    if (Array.isArray(body.stop)) Object.freeze(body.stop);
    return Object.freeze({
      contractVersion: 'nvidia-glm-text-offline-v1' as const,
      active: false as const,
      url: 'https://integrate.api.nvidia.com/v1/chat/completions' as const,
      body: Object.freeze(body),
    });
  } catch {
    throw new Error('Invalid offline NVIDIA GLM request');
  }
}
