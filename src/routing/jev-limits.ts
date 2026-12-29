/** Server-enforced Malkuth-2B Jev `/v1/decisions` contract boundaries. */
export const MIN_JEV_OPTIONS = 2;
export const MAX_JEV_OPTIONS = 8;
export const MAX_JEV_OPTION_CHARS = 160;
export const MAX_JEV_MAX_RENDERED_TOKENS = 512;
export const MAX_JEV_HEAD_LEN = 384;
export const MAX_JEV_COMPACT_HEAD_TOKENS = 350;
export const MAX_JEV_COMPACT_RENDERED_TOKENS = 400;
export const JEV_TEMPLATE_OVERHEAD_TOKENS = 40;
/** Conservative character cap aligned with the 512 rendered-token / 384 head-token budget. */
export const MAX_JEV_WIRE_STATE_CHARS = 1200;
/** Historical client cap accepted when reading previously persisted audit/trace shortlist rows. */
export const MAX_LEGACY_JEV_OPTIONS = 255;

/**
 * Conservative token estimator for Jev `/v1/decisions` rendered prompts (no external tokenizer).
 * Overestimates slightly so requests stay safely under `head_max_len: 384` and `max_rendered_tokens: 512`:
 * - Non-ASCII code points (CJK, emoji, multibyte UTF-8): 2 tokens each.
 * - Optional leading whitespace + ASCII alphanumeric word/identifier: ceil(len / 4) tokens.
 * - Punctuation/symbol runs (e.g. JSON delimiters): ceil(len * 0.75) tokens.
 * - Standalone whitespace runs: 1 token.
 */
export function estimateJevTokens(text: string): number {
  let tokens = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.codePointAt(i) ?? 0;
    const charLen = code > 0xffff ? 2 : 1;
    if (code > 0x7f) {
      tokens += 2;
      i += charLen;
      continue;
    }
    const ch = text[i] ?? '';
    if (/\s/u.test(ch)) {
      let end = i + 1;
      while (end < text.length && /\s/u.test(text[end] ?? '')) end++;
      if (end < text.length && /[A-Za-z0-9]/u.test(text[end] ?? '')) {
        let wordEnd = end + 1;
        while (wordEnd < text.length && /[A-Za-z0-9]/u.test(text[wordEnd] ?? '')) wordEnd++;
        tokens += Math.ceil((wordEnd - end) / 4);
        i = wordEnd;
      } else {
        tokens += 1;
        i = end;
      }
      continue;
    }
    if (/[A-Za-z0-9]/u.test(ch)) {
      let end = i + 1;
      while (end < text.length && /[A-Za-z0-9]/u.test(text[end] ?? '')) end++;
      tokens += Math.ceil((end - i) / 4);
      i = end;
      continue;
    }
    let end = i + 1;
    while (
      end < text.length &&
      (text.codePointAt(end) ?? 0) <= 0x7f &&
      !/[\sA-Za-z0-9]/u.test(text[end] ?? '')
    ) {
      end++;
    }
    tokens += Math.ceil((end - i) * 0.75);
    i = end;
  }
  return tokens;
}

/**
 * Compact-only conservative token estimator for Jev `/v1/decisions` wire prompts:
 * - ASCII letter runs `[A-Za-z]+`: ceil(len / 4) tokens.
 * - Every other ASCII character (digits, spaces, LF, punctuation, `/`, `-`, `=`, `,`): 1 token.
 * - Non-ASCII code points: UTF-8 byte length tokens.
 */
export function estimateJevCompactTokens(text: string): number {
  let tokens = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.codePointAt(i) ?? 0;
    if (code > 0x7f) {
      tokens += code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
      i += code > 0xffff ? 2 : 1;
      continue;
    }
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      let end = i + 1;
      while (end < text.length) {
        const next = text.charCodeAt(end);
        if ((next >= 0x41 && next <= 0x5a) || (next >= 0x61 && next <= 0x7a)) end++;
        else break;
      }
      tokens += Math.ceil((end - i) / 4);
      i = end;
      continue;
    }
    tokens += 1;
    i++;
  }
  return tokens;
}

/** True when a candidate Jev `/v1/decisions` option satisfies the server length and non-empty contract. */
export function isValidJevOption(option: string): boolean {
  return option.trim().length > 0 && option.length <= MAX_JEV_OPTION_CHARS;
}

/** True when an option list satisfies `2..8` distinct nonempty `<=160`-char string entries. */
export function isValidJevOptionList(options: unknown): options is readonly string[] {
  if (
    !Array.isArray(options) ||
    options.length < MIN_JEV_OPTIONS ||
    options.length > MAX_JEV_OPTIONS
  ) {
    return false;
  }
  const seen = new Set<string>();
  for (const option of options) {
    if (typeof option !== 'string' || !isValidJevOption(option) || seen.has(option)) {
      return false;
    }
    seen.add(option);
  }
  return true;
}

/** Validates a caller-supplied Jev option cap (`2..8` finite safe integer). */
export function validateJevMaxOptions(maxOptions: unknown): number {
  if (
    typeof maxOptions !== 'number' ||
    !Number.isSafeInteger(maxOptions) ||
    maxOptions < MIN_JEV_OPTIONS ||
    maxOptions > MAX_JEV_OPTIONS
  ) {
    throw new RangeError('Invalid Jev maxOptions');
  }
  return maxOptions;
}

/** Validates a caller-supplied Jev wire-state character cap (`1..MAX_JEV_WIRE_STATE_CHARS`). */
export function validateJevMaxWireStateChars(maxWireStateChars: unknown): number {
  if (
    typeof maxWireStateChars !== 'number' ||
    !Number.isSafeInteger(maxWireStateChars) ||
    maxWireStateChars < 1 ||
    maxWireStateChars > MAX_JEV_WIRE_STATE_CHARS
  ) {
    throw new RangeError('Invalid Jev maxWireStateChars');
  }
  return maxWireStateChars;
}

export type JevBudgetCap = 'state-chars' | 'head' | 'rendered' | 'options';

export interface JevPromptBudgetMeasurement {
  readonly ok: boolean;
  readonly stateChars: number;
  readonly headTokens: number;
  readonly renderedTokens: number;
  readonly optionCount: number;
  readonly cap?: JevBudgetCap;
}

/** Measures conservative wire-state/head/rendered/option bounds and names the first exceeded cap. */
export function measureJevPromptBudget(input: {
  readonly stateJson: string;
  readonly instruction: string;
  readonly options: readonly string[];
  readonly maxWireStateChars?: number;
  readonly maxOptions?: number;
  readonly compact?: boolean;
}): JevPromptBudgetMeasurement {
  const compact = input.compact === true;
  const estimate = compact ? estimateJevCompactTokens : estimateJevTokens;
  const maxHeadTokens = compact ? MAX_JEV_COMPACT_HEAD_TOKENS : MAX_JEV_HEAD_LEN;
  const maxRenderedTokens = compact ? MAX_JEV_COMPACT_RENDERED_TOKENS : MAX_JEV_MAX_RENDERED_TOKENS;
  const stateCap = input.maxWireStateChars ?? MAX_JEV_WIRE_STATE_CHARS;
  const maxOptions = input.maxOptions ?? MAX_JEV_OPTIONS;
  const stateChars = input.stateJson.length;
  const headTokens =
    JEV_TEMPLATE_OVERHEAD_TOKENS + estimate(input.instruction) + estimate(input.stateJson);
  const renderedTokens = headTokens + estimate(JSON.stringify(input.options));
  const optionCount = input.options.length;
  if (stateChars > stateCap)
    return { ok: false, stateChars, headTokens, renderedTokens, optionCount, cap: 'state-chars' };
  if (headTokens > maxHeadTokens)
    return { ok: false, stateChars, headTokens, renderedTokens, optionCount, cap: 'head' };
  if (renderedTokens > maxRenderedTokens)
    return { ok: false, stateChars, headTokens, renderedTokens, optionCount, cap: 'rendered' };
  if (optionCount > maxOptions)
    return { ok: false, stateChars, headTokens, renderedTokens, optionCount, cap: 'options' };
  return { ok: true, stateChars, headTokens, renderedTokens, optionCount };
}

/** Checks conservative head-token (`384`) and total rendered-token (`512`) limits for a Jev call. */
export function fitsJevPromptBudget(input: {
  readonly stateJson: string;
  readonly instruction: string;
  readonly options: readonly string[];
  readonly maxWireStateChars?: number;
  readonly maxOptions?: number;
  readonly compact?: boolean;
}): boolean {
  return measureJevPromptBudget(input).ok;
}
