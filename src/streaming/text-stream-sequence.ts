import { type ChatLogprobs, snapshotChatLogprobs } from '../providers/chat-logprobs.ts';
import { snapshotChatUsage } from '../providers/chat-usage.ts';
import type { TextStreamPayload } from './stream-chunks.ts';

type Delta = Extract<TextStreamPayload, { kind: 'delta' }>;
type Usage = Extract<TextStreamPayload, { kind: 'usage' }>['usage'];
type FinishReason = NonNullable<Delta['finishReason']>;

export type TextStreamOutcome =
  | Readonly<{
      status: 'complete';
      id: string;
      model: string;
      finishReason: FinishReason;
      usage: Usage;
      /** Private final usage-choice response content; omit from routing/accounting. */
      usageLogprobs?: ChatLogprobs | null;
      systemFingerprint?: string | null;
      serviceTier?: string | null;
      nativeFinishReason?: string | null;
    }>
  | Readonly<{ status: 'failed'; possiblyBilled: true }>;

/** Fixed legacy diagnostics and aliased constructor identity remain compatible. */
export class StreamSequenceFailure extends Error {
  readonly possiblyBilled = true;

  constructor() {
    super('Invalid OpenRouter stream sequence');
    this.name = 'OpenRouterStreamSequenceFailure';
  }
}

/** Validate text events; retain only the bounded private final usage-choice probabilities. */
export class TextStreamSequence {
  private phase: 'open' | 'terminal' | 'usage' | 'done' | 'error' | 'invalid' | 'finalized' =
    'open';
  private id: string | undefined;
  private model: string | undefined;
  private finishReason: FinishReason | undefined;
  private usage: Usage;
  #usageLogprobs: ChatLogprobs | null | undefined;
  private nativeFinishReason: string | null | undefined;
  private systemFingerprint: string | null | undefined;
  private serviceTier: string | null | undefined;

  private fail(): never {
    this.#usageLogprobs = undefined;
    this.phase = 'invalid';
    throw new StreamSequenceFailure();
  }

  /** Discard private content after an external delivery/transport failure. */
  discard(): void {
    this.#usageLogprobs = undefined;
    this.phase = 'invalid';
  }

  accept(event: TextStreamPayload): void {
    if (
      this.phase === 'done' ||
      this.phase === 'error' ||
      this.phase === 'invalid' ||
      this.phase === 'finalized'
    )
      this.fail();
    if (event.kind === 'error') {
      this.#usageLogprobs = undefined;
      this.phase = 'error';
      return;
    }
    if (event.kind === 'done') {
      if (this.phase !== 'usage') this.fail();
      this.phase = 'done';
      return;
    }
    if (this.phase === 'open' && event.kind === 'delta' && this.id === undefined) {
      this.id = event.id;
      this.model = event.model;
    }
    if (event.id !== this.id || event.model !== this.model) this.fail();
    if (event.kind === 'delta') {
      if (this.phase !== 'open') this.fail();
      if (event.finishReason !== null) {
        this.finishReason = event.finishReason;
        this.phase = 'terminal';
      }
      return;
    }
    if (
      this.phase !== 'terminal' ||
      (event.finishReason !== null && event.finishReason !== this.finishReason)
    )
      this.fail();
    try {
      this.#usageLogprobs = snapshotChatLogprobs(event.logprobs);
    } catch {
      this.fail();
    }
    this.usage = snapshotChatUsage(event.usage);
    this.systemFingerprint = event.systemFingerprint;
    this.serviceTier = event.serviceTier;
    this.nativeFinishReason = event.nativeFinishReason;
    this.phase = 'usage';
  }

  finish(): TextStreamOutcome {
    const phase = this.phase;
    if (phase === 'error') {
      this.phase = 'finalized';
      return Object.freeze({ status: 'failed', possiblyBilled: true });
    }
    if (
      phase !== 'done' ||
      this.id === undefined ||
      this.model === undefined ||
      this.finishReason === undefined
    )
      this.fail();
    const usageLogprobs = this.#usageLogprobs;
    this.#usageLogprobs = undefined;
    this.phase = 'finalized';
    return Object.freeze({
      status: 'complete',
      id: this.id,
      model: this.model,
      finishReason: this.finishReason,
      usage: this.usage,
      ...(usageLogprobs === undefined ? {} : { usageLogprobs }),
      ...(this.serviceTier === undefined ? {} : { serviceTier: this.serviceTier }),
      ...(this.nativeFinishReason === undefined
        ? {}
        : { nativeFinishReason: this.nativeFinishReason }),
      ...(this.systemFingerprint === undefined
        ? {}
        : { systemFingerprint: this.systemFingerprint }),
    });
  }
}
