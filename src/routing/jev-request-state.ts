import type { JevSelectionRow, JevSelectionTask } from './jev-selection-evidence.ts';
import { selectJevTask } from './jev-selection-evidence.ts';

export const DEFAULT_MAX_JEV_MESSAGES = 8;
export const DEFAULT_MAX_JEV_MESSAGE_CHARS = 2000;
export const DEFAULT_MAX_JEV_TOTAL_CHARS = 8000;

export interface JevRequestMessage {
  readonly role: string;
  readonly text: string;
}

export interface JevRequestSignals {
  readonly hasTools: boolean;
  readonly hasImage: boolean;
  readonly messageCount: number;
  readonly estimatedContextTokens: number;
  readonly isToolContinuation: boolean;
  readonly requestedMaxOutput?: number;
}

export interface JevOptionResponseEvidence {
  readonly status?: number;
  readonly shape?: string;
  readonly mime?: string;
  readonly finish?: string;
  readonly usage?: boolean;
}

export interface JevOptionAgeEvidence {
  readonly usedMs?: number | null;
  readonly okMs?: number | null;
  readonly badMs?: number | null;
  readonly usedKnown?: boolean;
  readonly okKnown?: boolean;
  readonly badKnown?: boolean;
  readonly usedNever?: boolean;
  readonly okNever?: boolean;
  readonly badNever?: boolean;
}

export interface JevOptionQuotaEvidence {
  readonly status: 'ok' | 'lim' | 'unk';
  readonly left?: number | null;
  readonly resetMs?: number | null;
  readonly cooldownMs?: number | null;
}

export interface JevOptionEvidence {
  readonly latencyMs?: number | null;
  readonly ok200?: number;
  readonly tries?: number;
  readonly streak?: number;
  readonly failures?: number;
  readonly quota?: JevOptionQuotaEvidence;
  readonly ages?: JevOptionAgeEvidence;
  readonly response?: JevOptionResponseEvidence;
  /** Reviewed selection buckets; never prompt text or raw provider payloads. */
  readonly selection?: JevSelectionRow;
  /** Verified prefix-cache warmth from the request-scoped LRU lookup: true warm, false verified cold, absent unknown. */
  readonly cacheWarm?: boolean;
}

export interface JevRequestState {
  readonly signals: JevRequestSignals;
  /** Vision, explicit reasoning, explicit trusted code, or plain chat; never guessed from prompt. */
  readonly task?: JevSelectionTask;
  /** Request language coverage codes bounded by the local classifier; never raw prompt text. */
  readonly languages?: readonly string[];
  readonly contextDemand?: 'low' | 'mid' | 'high' | 'unk';
  readonly outputDemand?: 'low' | 'mid' | 'high' | 'unk';
  readonly messages?: readonly JevRequestMessage[];
  /** Bounded per-candidate routing evidence; never prompt/response text. */
  readonly evidence?: Readonly<Record<string, JevOptionEvidence>>;
}

interface JevMessageLike {
  readonly role: string;
  readonly content?: unknown;
  readonly tool_call_id?: unknown;
  readonly tool_calls?: readonly {
    readonly id?: unknown;
    readonly type?: unknown;
    readonly function?: { readonly name?: unknown; readonly arguments?: unknown };
  }[];
}

export interface JevChatRequestLike {
  readonly messages: readonly JevMessageLike[];
  readonly tools?: readonly unknown[];
  readonly tool_choice?: unknown;
  readonly parallel_tool_calls?: unknown;
  readonly max_tokens?: number;
  readonly max_completion_tokens?: number;
  readonly reasoning_effort?: unknown;
  readonly reasoning?: unknown;
}

const HARNESS_TAG_NAMES = new Set([
  'system-reminder',
  'system_reminder',
  'current_datetime',
  'environment_context',
]);
const MAX_HARNESS_TAG_INNER_LEN = 20; // '/environment_context'.length
const MAX_PEM_LABEL_LEN = 40;

// All regexes use non-overlapping boundaries / fixed prefixes to guarantee O(N) linear time.
const TOKEN_PATTERNS: readonly RegExp[] = [
  /(?<![A-Za-z0-9_-])og1_[A-Za-z0-9_-]{8,}_[A-Za-z0-9_-]{8,}/gu,
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{20,}/gu,
  /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{20,}/gu,
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/gu,
  /(?<![A-Za-z0-9_-])(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/gu,
  /(?<![A-Za-z0-9_-])gh[pousr]_[A-Za-z0-9]{20,}/gu,
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/gu,
  /(?<![A-Za-z0-9_])(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{8,}/giu,
];

const COOKIE_HEADER_PATTERN = /(?<![A-Za-z0-9_-])((?:set-)?cookie)([ \t]*:[ \t]*)[^\r\n]+/giu;

// Disjoint character classes: (?<![\w.-])([\w.-]+) cannot overlap with ["' \t=:], guaranteeing O(N).
// Matches only key + separator so non-secret quoted values are never swallowed.
const ASSIGNMENT_KEY_PATTERN = /(?<![\w.-])([\w.-]+)(["']?[ \t]*[=:][ \t]*)/gu;

const SECRET_KEY_NAME_PATTERN =
  /(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|(?:private|access|signing|encryption|deploy|ssh)[_-]?key)/iu;

const TYPE_LITERAL_VALUES = new Set([
  'string',
  'number',
  'boolean',
  'null',
  'undefined',
  'true',
  'false',
  'any',
  'object',
]);

const URL_CREDENTIAL_PATTERN =
  /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]{0,31}:\/\/[^\s:/@]{1,128}):[^\s@/]{1,256}@/giu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Strip balanced, nested, or unclosed client harness tags in strict O(N) time. */
function stripHarnessTags(text: string): string {
  const stack: string[] = [];
  const chunks: string[] = [];
  let copyStart = 0;
  let index = 0;
  while (index < text.length) {
    const open = text.indexOf('<', index);
    if (open === -1) {
      if (stack.length === 0) {
        if (chunks.length === 0 && copyStart === 0) return text;
        if (copyStart < text.length) chunks.push(text.slice(copyStart));
      }
      break;
    }
    const limit = Math.min(text.length, open + 1 + MAX_HARNESS_TAG_INNER_LEN + 1);
    let close = -1;
    for (let pos = open + 1; pos < limit; pos++) {
      const code = text.charCodeAt(pos);
      if (code === 62 /* '>' */) {
        close = pos;
        break;
      }
      if (code === 60 /* '<' */) break;
    }
    if (close !== -1) {
      const rawTag = text.slice(open + 1, close);
      const isClosing = rawTag.startsWith('/');
      const tagName = (isClosing ? rawTag.slice(1) : rawTag).toLowerCase();
      if (HARNESS_TAG_NAMES.has(tagName)) {
        if (!isClosing) {
          if (stack.length === 0 && open > copyStart) chunks.push(text.slice(copyStart, open));
          stack.push(tagName);
        } else {
          const matchIdx = stack.lastIndexOf(tagName);
          if (matchIdx !== -1) {
            stack.length = matchIdx;
            if (stack.length === 0) copyStart = close + 1;
          } else if (stack.length === 0) {
            if (open > copyStart) chunks.push(text.slice(copyStart, open));
            copyStart = close + 1;
          }
        }
        index = close + 1;
        continue;
      }
    }
    index = open + 1;
  }
  return chunks.join('');
}

/** Redact closed and truncated/unclosed PEM private key blocks in strict O(N) time. */
function redactPemBlocks(text: string): string {
  const beginPrefix = '-----BEGIN ';
  const keySuffix = 'PRIVATE KEY-----';
  const maxHeaderWindow = MAX_PEM_LABEL_LEN + keySuffix.length;
  const chunks: string[] = [];
  let copyStart = 0;
  let index = 0;
  while (index < text.length) {
    const start = text.indexOf(beginPrefix, index);
    if (start === -1) {
      if (chunks.length === 0 && copyStart === 0) return text;
      if (copyStart < text.length) chunks.push(text.slice(copyStart));
      break;
    }
    const afterBegin = start + beginPrefix.length;
    const headerWindow = text.slice(afterBegin, afterBegin + maxHeaderWindow);
    const relHeaderEnd = headerWindow.indexOf(keySuffix);
    if (relHeaderEnd === -1) {
      index = afterBegin;
      continue;
    }
    const label = headerWindow.slice(0, relHeaderEnd);
    if (!/^[A-Z0-9 ]*$/u.test(label)) {
      index = afterBegin;
      continue;
    }
    if (start > copyStart) chunks.push(text.slice(copyStart, start));
    chunks.push('[redacted]');
    const headerEnd = afterBegin + relHeaderEnd;
    const endMarker = `-----END ${label}${keySuffix}`;
    const endPos = text.indexOf(endMarker, headerEnd + keySuffix.length);
    if (endPos === -1) {
      copyStart = text.length;
      break; // Unclosed PEM block: redact through end of text.
    }
    index = endPos + endMarker.length;
    copyStart = index;
  }
  return chunks.join('');
}

/**
 * Bare secret values end only at whitespace/controls, quotes, `,`, `;`, or `}`.
 * `&`, `)`, and `]` are deliberately not terminators: secrets may contain them, and
 * stopping early would leave the remainder (or the whole value) unredacted. Over-redacting
 * a trailing query-string neighbour is the fail-closed trade-off.
 */
function isBareValueDelimiter(code: number): boolean {
  return (
    code <= 32 /* whitespace & ASCII controls */ ||
    code === 34 /* '"' */ ||
    code === 39 /* "'" */ ||
    code === 44 /* ',' */ ||
    code === 59 /* ';' */ ||
    code === 125 /* '}' */
  );
}

/** Redact secret key=value / key: value assignments in strict O(N) time without swallowing non-secret quoted values. */
function redactSecretAssignments(text: string): string {
  ASSIGNMENT_KEY_PATTERN.lastIndex = 0;
  const chunks: string[] = [];
  let cursor = 0;
  for (;;) {
    const match = ASSIGNMENT_KEY_PATTERN.exec(text);
    if (match === null) break;
    const key = match[1] ?? '';
    if (!SECRET_KEY_NAME_PATTERN.test(key)) continue;

    const valueStart = match.index + match[0].length;
    if (valueStart >= text.length) break;

    const first = text[valueStart];
    if (first === '"' || first === "'") {
      let pos = valueStart + 1;
      let closed = false;
      while (pos < text.length) {
        const ch = text[pos];
        if (ch === '\r' || ch === '\n') break;
        if (
          ch === '\\' &&
          pos + 1 < text.length &&
          text[pos + 1] !== '\r' &&
          text[pos + 1] !== '\n'
        ) {
          pos += 2;
          continue;
        }
        if (ch === first) {
          closed = true;
          break;
        }
        pos++;
      }
      if (closed) {
        const valueEnd = pos + 1;
        if (pos > valueStart + 1) {
          chunks.push(text.slice(cursor, valueStart), `${first}[redacted]${first}`);
          cursor = valueEnd;
        }
        ASSIGNMENT_KEY_PATTERN.lastIndex = valueEnd;
      } else if (pos > valueStart + 1) {
        chunks.push(text.slice(cursor, valueStart), `${first}[redacted]`);
        cursor = pos;
        ASSIGNMENT_KEY_PATTERN.lastIndex = pos;
      }
      continue;
    }

    if (first === '\\' && (text[valueStart + 1] === '"' || text[valueStart + 1] === "'")) {
      const quote = text[valueStart + 1];
      let pos = valueStart + 2;
      let closedEscaped = false;
      while (pos < text.length) {
        const ch = text[pos];
        if (ch === '\r' || ch === '\n' || ch === quote) break;
        if (ch === '\\' && pos + 1 < text.length) {
          if (text[pos + 1] === quote) {
            closedEscaped = true;
            break;
          }
          if (text[pos + 1] !== '\r' && text[pos + 1] !== '\n') {
            pos += 2;
            continue;
          }
        }
        pos++;
      }
      if (closedEscaped) {
        const valueEnd = pos + 2;
        if (pos > valueStart + 2) {
          chunks.push(text.slice(cursor, valueStart), `\\${quote}[redacted]\\${quote}`);
          cursor = valueEnd;
        }
        ASSIGNMENT_KEY_PATTERN.lastIndex = valueEnd;
      } else if (pos > valueStart + 2) {
        chunks.push(text.slice(cursor, valueStart), `\\${quote}[redacted]`);
        cursor = pos;
        ASSIGNMENT_KEY_PATTERN.lastIndex = pos;
      }
      continue;
    }

    let pos = valueStart;
    while (pos < text.length && !isBareValueDelimiter(text.charCodeAt(pos))) pos++;
    const rawValue = text.slice(valueStart, pos);
    if (rawValue.length < 3 || TYPE_LITERAL_VALUES.has(rawValue.toLowerCase())) continue;
    chunks.push(text.slice(cursor, valueStart), '[redacted]');
    cursor = pos;
    ASSIGNMENT_KEY_PATTERN.lastIndex = pos;
  }
  if (chunks.length === 0) return text;
  if (cursor < text.length) chunks.push(text.slice(cursor));
  return chunks.join('');
}

/** Remove client harness wrappers and redact credentials/tokens in linear O(N) time. */
export function redactJevText(text: string): string {
  let cleaned = stripHarnessTags(text);
  cleaned = redactPemBlocks(cleaned);
  for (const pattern of TOKEN_PATTERNS) cleaned = cleaned.replace(pattern, '[redacted]');
  cleaned = cleaned.replace(COOKIE_HEADER_PATTERN, '$1$2[redacted]');
  cleaned = redactSecretAssignments(cleaned);
  cleaned = cleaned.replace(URL_CREDENTIAL_PATTERN, '$1:[redacted]@');
  return cleaned.trim();
}

function contentHasImage(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some(
    (part) => isRecord(part) && (part.type === 'image_url' || part.type === 'input_image'),
  );
}

function contentHasToolResult(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((part) => isRecord(part) && part.type === 'tool_result');
}

function extractMessageText(message: JevMessageLike): string {
  const { content } = message;
  if (typeof content === 'string') {
    const trimmed = content.trim();
    if (trimmed.length > 0) return trimmed;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (!isRecord(part)) continue;
      if ((part.type === 'text' || part.type === 'input_text') && typeof part.text === 'string') {
        parts.push(part.text);
      } else if (part.type === 'image_url' || part.type === 'input_image') {
        parts.push('[image]');
      }
    }
    const joined = parts.join(' ').trim();
    if (joined.length > 0) return joined;
  }
  if (
    message.role === 'assistant' &&
    Array.isArray(message.tool_calls) &&
    message.tool_calls.length > 0
  ) {
    const names = message.tool_calls
      .map((call) =>
        isRecord(call) && isRecord(call.function) && typeof call.function.name === 'string'
          ? call.function.name
          : '',
      )
      .filter(Boolean);
    return names.length > 0 ? `[tool_calls: ${names.join(', ')}]` : '[tool_calls]';
  }
  return '';
}

/** Detect multi-step tool-result continuations so routing avoids mid-turn model flips. */
export function isToolContinuationRequest(request: JevChatRequestLike): boolean {
  const last = request.messages.at(-1);
  if (!last) return false;
  if (last.role === 'tool') return true;
  return last.role === 'user' && contentHasToolResult(last.content);
}

/** Build a bounded, sanitized, non-credential state object for Jev Choice routing. */
export function buildJevRequestState(input: {
  readonly request: JevChatRequestLike;
  readonly sharePrompt: boolean;
  readonly maxMessages?: number;
  readonly maxCharsPerMessage?: number;
  readonly maxTotalChars?: number;
}): JevRequestState {
  const { request, sharePrompt } = input;
  const maxMessages = input.maxMessages ?? DEFAULT_MAX_JEV_MESSAGES;
  const maxCharsPerMessage = input.maxCharsPerMessage ?? DEFAULT_MAX_JEV_MESSAGE_CHARS;
  const maxTotalChars = input.maxTotalChars ?? DEFAULT_MAX_JEV_TOTAL_CHARS;

  let rawChars = 0;
  let hasImage = false;
  for (const message of request.messages) {
    if (contentHasImage(message.content)) hasImage = true;
    rawChars += extractMessageText(message).length;
  }

  const hasTools =
    (Array.isArray(request.tools) && request.tools.length > 0) ||
    request.tool_choice !== undefined ||
    request.parallel_tool_calls !== undefined ||
    request.messages.some(
      (message) =>
        message.role === 'tool' ||
        (Array.isArray(message.tool_calls) && message.tool_calls.length > 0),
    );

  const outputLimit = request.max_completion_tokens ?? request.max_tokens;
  const requestedMaxOutput =
    typeof outputLimit === 'number' && Number.isSafeInteger(outputLimit) && outputLimit > 0
      ? outputLimit
      : undefined;

  const isToolContinuation = isToolContinuationRequest(request);
  const signals: JevRequestSignals = Object.freeze({
    hasTools,
    hasImage,
    messageCount: request.messages.length,
    estimatedContextTokens: Math.ceil(rawChars / 4),
    isToolContinuation,
    ...(requestedMaxOutput === undefined ? {} : { requestedMaxOutput }),
  });

  const task = selectJevTask({
    hasImage,
    ...(request.reasoning_effort !== undefined
      ? { reasoningEffort: request.reasoning_effort }
      : {}),
    ...(request.reasoning !== undefined &&
    typeof request.reasoning === 'object' &&
    request.reasoning !== null
      ? { reasoning: request.reasoning as Record<string, unknown> }
      : {}),
  });

  if (!sharePrompt) return Object.freeze({ signals, task });

  const recent = request.messages.slice(-Math.max(1, maxMessages));
  const boundedReversed: JevRequestMessage[] = [];
  let remaining = Math.max(1, maxTotalChars);
  for (let i = recent.length - 1; i >= 0 && remaining > 0; i--) {
    const message = recent[i];
    if (!message) continue;
    const redacted = redactJevText(extractMessageText(message));
    const perMessageCap = Math.min(Math.max(1, maxCharsPerMessage), remaining);
    const text = redacted.slice(0, perMessageCap);
    remaining -= text.length;
    boundedReversed.push(Object.freeze({ role: String(message.role), text }));
  }
  boundedReversed.reverse();

  return Object.freeze({
    signals,
    task,
    messages: Object.freeze(boundedReversed),
  });
}
