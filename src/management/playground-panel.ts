/**
 * Playground chat shared by the built-in console and the workspace.
 *
 * The built-in console serializes these functions with `toString()`, so each one keeps its
 * runtime dependencies inside itself or receives them through `env`.
 */

export interface PlaygroundTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly files?: readonly { readonly name: string; readonly text: string }[];
  /** Turns with a kind are shown but never replayed to a model. */
  readonly kind?: 'error' | 'stopped';
  readonly target?: string;
  readonly reasoning?: string;
  readonly refusal?: string;
  readonly truncated?: boolean;
  readonly status?: number;
  readonly code?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly ms?: number;
  readonly usage?: { readonly input: number; readonly output: number; readonly total: number };
  readonly trace?: PlaygroundTrace;
  readonly requestId?: string;
  open?: boolean;
  excludedOpen?: boolean;
}
export interface PlaygroundTrace {
  readonly requestId?: string;
  readonly strategy?: string;
  readonly maxAttempts?: number;
  readonly totalTimeoutMs?: number;
  readonly totalDurationMs?: number;
  readonly attempts: readonly {
    readonly attemptNumber?: number;
    readonly candidateId?: string;
    readonly providerId?: string;
    readonly upstreamModelId?: string;
    readonly status?: string;
    readonly httpStatus?: number;
    readonly errorClass?: string;
    readonly disposition?: string;
    readonly fallbackReason?: string;
    readonly latencyMs?: number;
    readonly possiblyBilled?: boolean;
    readonly contentDelivered?: boolean;
    readonly diagnosticReason?: string;
    readonly retryBlockedBy?: string;
    readonly billingGuarantee?: string;
  }[];
  readonly excluded: readonly {
    readonly candidateId?: string;
    readonly providerId?: string;
    readonly reason?: string;
  }[];
  readonly jev?: {
    readonly outcome?: string;
    readonly choice?: string;
    readonly fallbackReason?: string;
    readonly httpStatus?: number;
    readonly shortlist?: {
      readonly eligibleCount?: number;
      readonly shortlistedCount?: number;
      readonly omittedCount?: number;
      readonly reason?: string;
    };
  };
}
export interface PlaygroundFile {
  readonly name: string;
  readonly bytes: number;
  /** Missing while the file is still being read; its place and size already count. */
  text?: string;
  /** Why it could not be read; it is taken off the list once its owner has seen this. */
  problem?: 'empty' | 'unreadable';
}
/** What has not been sent yet. The unstarted chat and every conversation own one each. */
export interface PlaygroundDraft {
  target: string;
  systemPrompt: string;
  input: string;
  files: PlaygroundFile[];
}
export interface PlaygroundConversation extends PlaygroundDraft {
  readonly id: string;
  title: string;
  turns: PlaygroundTurn[];
}

export interface PlaygroundStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove?(key: string): void;
}

/** Conversations live in memory by default and belong to one signed-in principal. */
export function createPlaygroundSession(scope = '', storage?: PlaygroundStorage, origin = '') {
  let stored = storage;
  let storedOrigin = origin;
  let next = 0;
  const key = () =>
    scope.trim()
      ? `iamrouter.playground.v2:${encodeURIComponent(storedOrigin)}:${encodeURIComponent(scope)}`
      : '';
  const erase = () => {
    session.memory = null;
    const name = key();
    if (!name || !stored) return;
    session.eraseFailed = true;
    try {
      stored.remove?.(name);
    } catch {}
    try {
      if (stored.get(name) === null) {
        session.eraseFailed = false;
        return;
      }
    } catch {}
    try {
      stored.set(name, '');
      session.eraseFailed = stored.get(name) !== '';
    } catch {}
  };
  const blank = (target = '', systemPrompt = ''): PlaygroundDraft => ({
    target,
    systemPrompt,
    input: '',
    files: [],
  });
  const session = {
    scope,
    // Undefined before hydration, null when off, otherwise the last verified record.
    memory: undefined as string | null | undefined,
    eraseFailed: false,
    onClear: undefined as (() => void) | undefined,
    conversations: [] as PlaygroundConversation[],
    activeId: '',
    draft: blank(),
    active() {
      return session.conversations.find((item) => item.id === session.activeId);
    },
    start(title: string) {
      let id = '';
      do id = `c${++next}`;
      while (session.conversations.some((item) => item.id === id));
      const conversation: PlaygroundConversation = {
        id,
        title: title.replace(/\s+/gu, ' ').trim().slice(0, 40).trim(),
        ...blank(session.draft.target, session.draft.systemPrompt),
        turns: [],
      };
      session.draft = blank(conversation.target);
      session.conversations = [conversation, ...session.conversations].slice(0, 50);
      session.activeId = conversation.id;
      return conversation;
    },
    leave(target: string, systemPrompt = '') {
      session.activeId = '';
      const { input, files, systemPrompt: prompt } = session.draft;
      if (!input.trim() && !files.length && !prompt.trim())
        session.draft = blank(target, systemPrompt);
    },
    remove(id: string) {
      session.conversations = session.conversations.filter((item) => item.id !== id);
      if (session.activeId === id) session.activeId = '';
    },
    attachStorage(next: PlaygroundStorage | undefined, nextOrigin = '') {
      stored = next;
      storedOrigin = nextOrigin;
    },
    memoryKey: key,
    eraseMemory: erase,
    clear() {
      session.conversations = [];
      session.activeId = '';
      session.draft = blank();
      erase();
      session.onClear?.();
    },
  };
  return session;
}

export type PlaygroundInline =
  | { readonly type: 'text' | 'code' | 'strong' | 'em'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };
export type PlaygroundBlock =
  | { readonly type: 'heading'; readonly level: number; readonly inline: PlaygroundInline[] }
  | { readonly type: 'paragraph' | 'quote'; readonly inline: PlaygroundInline[] }
  | { readonly type: 'code'; readonly lang: string; readonly text: string }
  | { readonly type: 'rule' }
  | {
      readonly type: 'table';
      readonly head: PlaygroundInline[][];
      readonly rows: PlaygroundInline[][][];
    }
  | {
      readonly type: 'list';
      readonly ordered: boolean;
      readonly start: number;
      readonly items: {
        readonly depth: number;
        readonly ordered: boolean;
        readonly inline: PlaygroundInline[];
      }[];
    };

/** Reads the Markdown models usually write into a data tree. HTML always stays literal text. */
export function parsePlaygroundMarkdown(source: string): PlaygroundBlock[] {
  // Every look-ahead is bounded so untrusted model output cannot make this quadratic.
  const within = (text: string, from: number, token: string) => {
    const at = text.slice(from, from + 2000).indexOf(token);
    return at < 0 ? -1 : from + at;
  };
  const inline = (text: string): PlaygroundInline[] => {
    const parts: PlaygroundInline[] = [];
    let plain = '';
    const push = (part: PlaygroundInline) => {
      if (plain) parts.push({ type: 'text', text: plain });
      plain = '';
      parts.push(part);
    };
    let at = 0;
    while (at < text.length) {
      const char = text[at] ?? '';
      if (char === '`') {
        let end = at;
        while (text[end] === '`') end++;
        const fence = text.slice(at, end);
        const close = fence.length > 8 ? -1 : within(text, end, fence);
        if (close > end) {
          push({ type: 'code', text: text.slice(end, close) });
          at = close + fence.length;
        } else {
          plain += fence;
          at = end;
        }
        continue;
      }
      if (char === '*') {
        const mark = text[at + 1] === '*' ? '**' : '*';
        const from = at + mark.length;
        const close = within(text, from, mark);
        const body = close > from ? text.slice(from, close) : '';
        if (body && body.trim() === body) {
          push({ type: mark === '**' ? 'strong' : 'em', text: body });
          at = close + mark.length;
        } else {
          plain += mark;
          at = from;
        }
        continue;
      }
      if (char === '[') {
        const middle = within(text, at + 1, '](');
        const close = middle < 0 ? -1 : within(text, middle + 2, ')');
        const label = middle < 0 ? '' : text.slice(at + 1, middle);
        const href = close < 0 ? '' : text.slice(middle + 2, close);
        if (label && !label.includes('[') && /^https?:\/\/[^\s<>"]+$/iu.test(href)) {
          push({ type: 'link', text: label, href });
          at = close + 1;
          continue;
        }
      }
      plain += char;
      at++;
    }
    if (plain) parts.push({ type: 'text', text: plain });
    return parts;
  };
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\|/u, '')
      .replace(/\|$/u, '')
      .split('|')
      .map((cell) => inline(cell.trim()));
  const opening = (line: string) => {
    const trimmed = line.trimStart();
    const mark = /^(?:`{3,}|~{3,})/u.exec(trimmed)?.[0];
    if (!mark) return undefined;
    const info = trimmed.slice(mark.length).trim();
    return info.includes('`') ? undefined : { mark, lang: info.split(/\s/u)[0] ?? '' };
  };
  const listItem = (line: string) => {
    const match = /^(\s*)([-*+]|\d{1,9}[.)])\s+(\S.*)$/u.exec(line);
    if (!match) return undefined;
    const ordered = /\d/u.test(match[2] ?? '');
    return {
      depth: Math.min(4, Math.floor((match[1] ?? '').replace(/\t/gu, '    ').length / 2)),
      ordered,
      start: ordered ? Number.parseInt(match[2] ?? '1', 10) : 1,
      text: match[3] ?? '',
    };
  };
  const isRule = (line: string) => /^ {0,3}([-*_])(?: *\1){2,} *$/u.test(line);
  const isTable = (at: number) =>
    (lines[at] ?? '').includes('|') &&
    /^[\s|:-]+$/u.test(lines[at + 1] ?? '') &&
    (lines[at + 1] ?? '').includes('-') &&
    (lines[at + 1] ?? '').includes('|');

  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const blocks: PlaygroundBlock[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? '';
    if (!line.trim()) {
      at++;
      continue;
    }
    const fence = opening(line);
    if (fence) {
      const body: string[] = [];
      at++;
      while (at < lines.length) {
        const mark = opening(lines[at] ?? '');
        if (mark && !mark.lang && mark.mark.startsWith(fence.mark)) break;
        body.push(lines[at] ?? '');
        at++;
      }
      at++;
      blocks.push({ type: 'code', lang: fence.lang, text: body.join('\n') });
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(\S.*)$/u.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]?.length ?? 1,
        inline: inline(heading[2] ?? ''),
      });
      at++;
      continue;
    }
    if (isRule(line)) {
      blocks.push({ type: 'rule' });
      at++;
      continue;
    }
    if (line.trimStart().startsWith('>')) {
      const body: string[] = [];
      while ((lines[at] ?? '').trimStart().startsWith('>')) {
        body.push((lines[at] ?? '').trimStart().slice(1).trimStart());
        at++;
      }
      blocks.push({ type: 'quote', inline: inline(body.join('\n')) });
      continue;
    }
    if (isTable(at)) {
      const head = cells(line);
      const rows: PlaygroundInline[][][] = [];
      at += 2;
      while ((lines[at] ?? '').includes('|')) {
        rows.push(cells(lines[at] ?? ''));
        at++;
      }
      blocks.push({ type: 'table', head, rows });
      continue;
    }
    const first = listItem(line);
    if (first) {
      const items: { depth: number; ordered: boolean; text: string }[] = [];
      while (at < lines.length) {
        const current = lines[at] ?? '';
        const item = isRule(current) ? undefined : listItem(current);
        if (item) {
          if (item.depth === 0 && item.ordered !== first.ordered) break;
          items.push(item);
        } else if (!current.trim()) {
          const next = listItem(lines[at + 1] ?? '');
          if (!next || (next.depth === 0 && next.ordered !== first.ordered)) break;
        } else if (/^\s/u.test(current) && !opening(current)) {
          const last = items.at(-1);
          if (last) last.text += `\n${current.trim()}`;
        } else break;
        at++;
      }
      blocks.push({
        type: 'list',
        ordered: first.ordered,
        start: first.start,
        items: items.map((item) => ({
          depth: item.depth,
          ordered: item.ordered,
          inline: inline(item.text),
        })),
      });
      continue;
    }
    const body: string[] = [];
    while (at < lines.length) {
      const current = lines[at] ?? '';
      if (!current.trim()) break;
      if (
        body.length &&
        (opening(current) ||
          /^ {0,3}#{1,6}\s/u.test(current) ||
          isRule(current) ||
          current.trimStart().startsWith('>') ||
          listItem(current) ||
          isTable(at))
      )
        break;
      body.push(current);
      at++;
    }
    blocks.push({ type: 'paragraph', inline: inline(body.join('\n')) });
  }
  return blocks;
}

interface PanelEvent {
  preventDefault(): void;
  readonly key?: string;
  readonly keyCode?: number;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly target?: unknown;
  readonly dataTransfer?: { readonly files?: ArrayLike<PanelFile> } | null;
  readonly clipboardData?: { readonly files?: ArrayLike<PanelFile> } | null;
}
interface PanelFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
/** Structural subset of an element, so tests can mount the panel without a browser. */
export interface PlaygroundNode {
  textContent: string | null;
  value: string;
  disabled: boolean;
  type: string;
  scrollTop?: number;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
  readonly files?: ArrayLike<PanelFile> | null;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  removeAttribute(name: string): void;
  append(...nodes: (PlaygroundNode | string)[]): void;
  replaceChildren(...nodes: PlaygroundNode[]): void;
  addEventListener(type: string, listener: (event: PanelEvent) => void): void;
  contains?(node: unknown): boolean;
  scrollIntoView?(options: { readonly block: 'nearest' }): void;
  focus(): void;
}
export type PlaygroundNavigation = 'models' | 'providers' | 'iam';
export interface PlaygroundPanelEnv {
  readonly root: PlaygroundNode;
  readonly document: {
    createElement(tag: string): PlaygroundNode;
    createElementNS(namespace: string, tag: string): PlaygroundNode;
    readonly activeElement?: PlaygroundNode | null;
  };
  readonly session: ReturnType<typeof createPlaygroundSession>;
  readonly parseMarkdown: typeof parsePlaygroundMarkdown;
  /** The session may use the Playground at all; the server checks again on every request. */
  readonly canSend: boolean;
  readonly enabled: boolean;
  readonly t: (key: string, vars?: Record<string, string | number>) => string;
  readonly now: () => number;
  readonly storage?: PlaygroundStorage;
  readonly origin?: string;
  readonly copy?: (text: string) => Promise<void>;
  readonly navigate: (view: PlaygroundNavigation) => void;
  /** Pages the principal may open; links to other pages are left out. */
  readonly canOpen?: (view: PlaygroundNavigation) => boolean;
  readonly unauthorized: () => void;
  readonly request: (
    path: string,
    init?: { readonly method: 'POST'; readonly body: unknown; readonly signal?: AbortSignal },
  ) => Promise<{ readonly status: number; readonly ok: boolean; json(): Promise<unknown> }>;
}

export function mountPlaygroundPanel(env: PlaygroundPanelEnv) {
  type Child = PlaygroundNode | string | undefined;
  type SamplingKey = 'temperature' | 'topP' | 'maxTokens';
  interface Model {
    id: string;
    displayName?: string;
    accountId: string;
    upstreamModelId: string;
    enabled: boolean;
    maxInputTokens: number;
    maxOutputTokens: number;
    modality?: string;
    classificationSource?: string;
    execution?: {
      liveEndpoint: '/v1/chat/completions' | null;
      canActivate: boolean;
      requiresConfirmation: boolean;
      routingEligibility: 'eligible' | 'model_disabled' | 'unsupported_modality';
    };
  }
  interface Router {
    id: string;
    displayName?: string;
    enabled: boolean;
    strategy: string;
    candidates: { modelId: string }[];
  }
  interface Target {
    id: string;
    label: string;
    detail: string;
    kind: 'router' | 'model';
    models: Model[];
  }
  type State =
    | 'loading'
    | 'ready'
    | 'off'
    | 'readonly'
    | 'denied'
    | 'unavailable'
    | 'no-models'
    | 'no-accounts'
    | 'no-access';
  interface Notice {
    key: string;
    vars?: Record<string, string | number>;
  }

  const { session, t } = env;
  const maxFiles = 5;
  const maxFileBytes = 200000;
  const maxRequestBytes = 262144;
  const maxStoredBytes = 524288;
  const maxStoredConversations = 50;
  session.attachStorage(env.storage, env.origin ?? '');
  const storageKey = session.memoryKey();
  let memoryNotice = '';
  const encoder = new TextEncoder();
  const fields: Record<SamplingKey, { wire: string; min: number; max: number; step: number }> = {
    temperature: { wire: 'temperature', min: 0, max: 2, step: 0.1 },
    topP: { wire: 'top_p', min: 0, max: 1, step: 0.05 },
    maxTokens: { wire: 'max_tokens', min: 1, max: 1000000, step: 1 },
  };
  const sampling: Record<SamplingKey, { on: boolean; value: number }> = {
    temperature: { on: false, value: 1 },
    topP: { on: false, value: 1 },
    maxTokens: { on: false, value: 1024 },
  };
  const samplingKeys = Object.keys(fields) as SamplingKey[];

  let alive = true;
  let state: State = !env.enabled ? 'off' : env.canSend ? 'loading' : 'readonly';
  let targets: Target[] = [];
  let notices: Notice[] = [];
  let stale = false;
  let running:
    | { conversation: PlaygroundConversation; abort: AbortController; startedAt: number }
    | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let elapsed: PlaygroundNode | undefined;
  let confirming = '';
  let renaming = '';
  let renameValue = '';
  let pane: '' | 'conversations' | 'settings' = '';
  let conversationsClosed = false;
  let settingsClosed = false;
  let picker: { query: string; index: number } | undefined;
  let pickerNode: PlaygroundNode | undefined;
  let pickerList: PlaygroundNode | undefined;
  let pickerInput: PlaygroundNode | undefined;
  let loadId = 0;

  const el = (tag: string, attributes: Record<string, string> = {}, ...children: Child[]) => {
    const node = env.document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    for (const child of children) if (child !== undefined) node.append(child);
    return node;
  };
  const say = (tag: string, className: string, text: string) => {
    const node = el(tag, className ? { class: className } : {});
    node.textContent = text;
    return node;
  };
  const icon = (name: string) => {
    const paths: Record<string, string> = {
      plus: 'M12 5v14M5 12h14',
      close: 'M18 6 6 18M6 6l12 12',
      send: 'M12 19V5M5 12l7-7 7 7',
      stop: 'M7 7h10v10H7z',
      clip: 'm21 11-9 9a6 6 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
      edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
      trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
      retry: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
      copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
      chevron: 'm6 9 6 6 6-6',
      list: 'M4 6h16M4 12h16M4 18h10',
      sliders: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4M10 15v4',
      collapseLeft: 'M4 4h16v16H4zM9 4v16M16 9l-3 3 3 3',
      collapseRight: 'M4 4h16v16H4zM15 4v16M8 9l3 3-3 3',
      chat: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z',
    };
    const svg = env.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({
      viewBox: '0 0 24 24',
      class: 'pg-icon',
      'aria-hidden': 'true',
    }))
      svg.setAttribute(key, value);
    const path = env.document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[name] ?? '');
    svg.append(path);
    return svg;
  };
  const button = (
    key: string,
    label: string,
    onClick: () => void,
    options: {
      icon?: string;
      iconOnly?: boolean;
      kind?: string;
      attributes?: Record<string, string>;
    } = {},
  ) => {
    const node = el('button', {
      type: 'button',
      'data-key': key,
      class: `pg-btn${options.iconOnly ? ' pg-btn-icon' : ''}${options.kind ? ` pg-btn-${options.kind}` : ''}`,
      ...(options.iconOnly ? { 'aria-label': label, title: label } : {}),
      ...options.attributes,
    });
    if (options.icon) node.append(icon(options.icon));
    if (!options.iconOnly) node.append(say('span', '', label));
    node.addEventListener('click', onClick);
    return node;
  };
  const fill = (region: PlaygroundNode, ...children: (PlaygroundNode | undefined)[]) => {
    const focused = env.document.activeElement;
    const key =
      focused && region.contains?.(focused) ? focused.getAttribute('data-key') : undefined;
    region.replaceChildren(...children.filter((child) => child !== undefined));
    if (key) focusKey(region, key);
  };
  const focusKey = (region: PlaygroundNode, key: string) => {
    const scope = region as unknown as { querySelectorAll?: (query: string) => Iterable<unknown> };
    for (const node of scope.querySelectorAll?.('[data-key]') ?? []) {
      const candidate = node as PlaygroundNode;
      if (candidate.getAttribute('data-key') === key) return candidate.focus();
    }
  };

  const bar = el('div', { class: 'pg-bar' });
  const side = el('aside', { class: 'pg-side' });
  const head = el('div', { class: 'pg-head' });
  const thread = el('div', { class: 'pg-thread', tabindex: '0', role: 'region' });
  const composer = el('div', { class: 'pg-composer' });
  const settings = el('aside', { class: 'pg-settings' });
  const backdrop = el('div', { class: 'pg-backdrop' });
  const live = el('div', { class: 'pg-sr', role: 'status', 'aria-live': 'polite' });
  const noticeBox = el('div', { class: 'pg-notices' });
  const fileBox = el('div', { class: 'pg-files' });
  const actionBox = el('div', { class: 'pg-actions' });
  const hintBox = el('div', { class: 'pg-hint' });
  const input = el('textarea', { class: 'pg-input', 'data-key': 'input', rows: '1' });
  const picked = el('input', {
    type: 'file',
    multiple: '',
    class: 'pg-sr',
    tabindex: '-1',
    'data-key': 'file',
    accept: '.txt,.md,.markdown,.csv,.tsv,.json,.log,text/*',
  });
  const box = el(
    'div',
    { class: 'pg-box', 'data-key': 'drop' },
    fileBox,
    input,
    el('div', { class: 'pg-box-row' }, picked, actionBox),
  );

  const active = () => session.active();
  const settingsOwner = () => active() ?? session.draft;
  const target = () => targets.find((item) => item.id === settingsOwner().target);
  const targetLabel = (id: string) => targets.find((item) => item.id === id)?.label ?? id;
  const announce = (text: string) => {
    live.textContent = text;
  };

  const wipeMemory = session.eraseMemory;
  function storedMemory() {
    try {
      return env.storage?.get(storageKey) || null;
    } catch {
      return undefined;
    }
  }
  function restore() {
    if (!storageKey) return;
    const initial = session.memory === undefined;
    const raw = storedMemory();
    if (raw === undefined || (!initial && session.memory !== raw)) {
      session.memory = null;
      memoryNotice = 'playground.memoryChanged';
      return;
    }
    session.memory = raw;
    if (!raw) return;
    const rec = (v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    const txt = (v: unknown, max = maxRequestBytes) =>
      typeof v === 'string' && v.length <= max ? v : undefined;
    let value: unknown;
    try {
      if (encoder.encode(raw).byteLength > maxStoredBytes) throw 0;
      value = JSON.parse(raw);
    } catch {
      return wipeMemory();
    }
    const saved = rec(value);
    if (saved?.optIn !== true) return wipeMemory();
    const read = (v: unknown): PlaygroundConversation | undefined => {
      const c = rec(v);
      const id = txt(c?.id, 32);
      const title = txt(c?.title, 80);
      const target = txt(c?.target, 512);
      const systemPrompt = txt(c?.systemPrompt);
      const turnsValue = c?.turns;
      if (
        !id ||
        !/^c\d+$/u.test(id) ||
        !title ||
        !target ||
        systemPrompt === undefined ||
        !Array.isArray(turnsValue)
      )
        return;
      const turns: PlaygroundTurn[] = [];
      for (const value of turnsValue as unknown[]) {
        const t = rec(value);
        const role = t?.role;
        if (
          !t ||
          (role !== 'user' && role !== 'assistant') ||
          typeof t.text !== 'string' ||
          t.text.length > maxRequestBytes
        )
          return;
        turns.push({ role, text: t.text });
      }
      return { id, title, target, systemPrompt, input: '', files: [], turns };
    };
    const list: PlaygroundConversation[] = [];
    if (initial && saved.conversations !== undefined) {
      if (!Array.isArray(saved.conversations)) return wipeMemory();
      const ids = new Set<string>();
      for (const item of saved.conversations.slice(0, maxStoredConversations)) {
        const conversation = read(item);
        if (!conversation || ids.has(conversation.id)) return wipeMemory();
        ids.add(conversation.id);
        list.push(conversation);
      }
    }
    if (initial) {
      session.conversations = list;
      const activeId = txt(saved.activeId, 32);
      session.activeId = activeId && list.some((c) => c.id === activeId) ? activeId : '';
      const savedTarget = txt(saved.target, 512);
      if (!session.draft.target && savedTarget) session.draft.target = savedTarget;
    }
    conversationsClosed = saved.conversationsClosed === true;
    settingsClosed = saved.settingsClosed === true;
    const rows = rec(saved.sampling);
    for (const key of samplingKeys) {
      const row = rec(rows?.[key]);
      const value = row?.value;
      const { min, max } = fields[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        continue;
      sampling[key] = { on: row?.on === true, value };
    }
  }
  function save(enable = false) {
    if (!storageKey || (!session.memory && !enable)) return;
    const credentials =
      /\b(?:(?:authorization|cookie|set-cookie)\s*:|(?:x-)?api[-_ ]?key\s*[:=]|bearer\s+\S|(?:sk-|AIza)[\w-]+)/iu;
    const conversations = session.conversations
      .slice(0, maxStoredConversations)
      .map((c) => ({
        id: c.id,
        title: c.title,
        target: c.target,
        systemPrompt: c.systemPrompt,
        turns: c.turns.filter((t) => !t.kind).map((t) => ({ role: t.role, text: content(t) })),
      }))
      .filter(
        (c) =>
          !credentials.test(c.title) &&
          !credentials.test(c.systemPrompt) &&
          !c.turns.some((turn) => credentials.test(turn.text)),
      );
    const notice =
      conversations.length < session.conversations.length ? 'playground.memorySkipped' : '';
    const base = {
      optIn: true,
      revision: Math.random(),
      target: settingsOwner().target,
      sampling,
      conversationsClosed,
      settingsClosed,
      activeId: session.activeId,
    };
    let raw = JSON.stringify({ ...base, conversations });
    let keep = conversations.length;
    while (keep > 0 && encoder.encode(raw).byteLength > maxStoredBytes) {
      keep--;
      raw = JSON.stringify({ ...base, conversations: conversations.slice(0, keep) });
    }
    if (storedMemory() !== session.memory) {
      session.memory = null;
      memoryNotice = 'playground.memoryChanged';
      return renderSide();
    }
    try {
      if (encoder.encode(raw).byteLength <= maxStoredBytes) {
        env.storage?.set(storageKey, raw);
        if (storedMemory() === raw) {
          session.memory = raw;
          if (memoryNotice !== notice) {
            memoryNotice = notice;
            renderSide();
          }
          return;
        }
      }
    } catch {}
    wipeMemory();
    memoryNotice = 'playground.memoryFailed';
    renderSide();
  }

  async function load(quiet = false) {
    if (!env.enabled || !env.canSend) return renderAll();
    const id = ++loadId;
    if (!quiet) {
      state = 'loading';
      renderAll();
    }
    try {
      const [modelReply, routerReply, callableReply] = await Promise.all([
        (async () => {
          let first: Record<string, unknown> | undefined;
          const data: unknown[] = [];
          const cursors = new Set<string>();
          let after = '';
          for (;;) {
            const reply = await env.request(
              `/management/v1/registered-models?pageSize=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
            );
            if (!reply.ok) return reply;
            const page = (await reply.json()) as Record<string, unknown>;
            if (!page || !Array.isArray(page.data) || page.data.length > 100)
              throw new Error('unavailable');
            first ??= page;
            data.push(...page.data);
            if (data.length > 8192 || !alive || id !== loadId) throw new Error('unavailable');
            if (page.next === undefined) return new Response(JSON.stringify({ ...first, data }));
            if (
              typeof page.next !== 'string' ||
              page.next.length > 256 ||
              cursors.has(page.next) ||
              page.data.length === 0
            )
              throw new Error('unavailable');
            after = page.next;
            cursors.add(after);
          }
        })(),
        env.request('/management/v1/router-models'),
        env.request('/management/v1/models'),
      ]);
      if (!alive || id !== loadId) return;
      const replies = [modelReply, routerReply, callableReply];
      if (replies.some((reply) => reply.status === 401)) return expire();
      if (replies.some((reply) => !reply.ok))
        return loadFailed(
          quiet,
          replies.some((reply) => reply.status === 403),
        );
      // Incomplete lists must never restore excluded models.
      const models = readModels(await modelReply.json());
      const routers = readRouters(await routerReply.json());
      const callable = readCallable(await callableReply.json());
      if (!alive || id !== loadId) return;
      const hardBlocked = (row: Model) => row.modality !== 'chat';
      const enabled = models.rows.filter(
        (row) =>
          row.enabled &&
          !hardBlocked(row) &&
          (row.execution === undefined || row.execution.routingEligibility === 'eligible'),
      );
      const eligible = enabled.filter((row) => models.accounts.has(row.accountId));
      const usable = eligible.filter((row) => callable.has(row.id));
      const routes = routers
        .filter((row) => row.enabled && callable.has(row.id))
        .map((row): Target => {
          const candidates = row.candidates
            .map((candidate) => usable.find((entry) => entry.id === candidate.modelId))
            .filter((entry) => entry !== undefined);
          return {
            id: row.id,
            label: row.displayName || row.id,
            detail: row.strategy,
            kind: 'router',
            models: candidates,
          };
        })
        .filter((row) => row.models.length > 0);
      targets = [
        ...routes,
        ...usable.map(
          (row): Target => ({
            id: row.id,
            label: row.displayName || row.id,
            detail: `${row.upstreamModelId} · ${row.accountId} · ${t('playground.target.liveChat')}`,
            kind: 'model',
            models: [row],
          }),
        ),
      ];
      state = targets.length
        ? 'ready'
        : !enabled.length
          ? 'no-models'
          : !eligible.length
            ? 'no-accounts'
            : 'no-access';
      if (stale) announce('');
      stale = false;
      settleTarget();
    } catch {
      if (!alive || id !== loadId) return;
      return loadFailed(quiet, false);
    }
    renderAll();
  }
  function loadFailed(quiet: boolean, denied: boolean) {
    if (quiet && !denied) {
      stale = true;
      announce(t('playground.notice.stale'));
      return renderComposer();
    }
    state = denied ? 'denied' : 'unavailable';
    renderAll();
  }
  function rowsOf(value: unknown, valid: (row: Record<string, unknown>) => boolean) {
    if (
      !Array.isArray(value) ||
      !value.every((row) => typeof row === 'object' && row !== null && valid(row))
    )
      throw new Error('unavailable');
    return value as unknown[];
  }
  const texts = (row: Record<string, unknown>, ...keys: string[]) =>
    keys.every((key) => typeof row[key] === 'string');
  const labelled = (row: Record<string, unknown>) =>
    row.displayName === undefined || typeof row.displayName === 'string';
  function validExecution(row: Record<string, unknown>) {
    if (row.execution === undefined) return true;
    const value = row.execution;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const execution = value as Record<string, unknown>;
    const blocked = row.modality !== 'chat';
    return (
      Object.keys(execution).length === 4 &&
      execution.liveEndpoint === (blocked ? null : '/v1/chat/completions') &&
      execution.canActivate === !blocked &&
      execution.requiresConfirmation === false &&
      execution.routingEligibility ===
        (blocked ? 'unsupported_modality' : row.enabled ? 'eligible' : 'model_disabled')
    );
  }
  function readModels(value: unknown) {
    const body = value as { data?: unknown; accounts?: unknown };
    const rows = rowsOf(
      body.data,
      (row) =>
        texts(row, 'id', 'accountId', 'upstreamModelId') &&
        labelled(row) &&
        typeof row.enabled === 'boolean' &&
        typeof row.maxInputTokens === 'number' &&
        typeof row.maxOutputTokens === 'number' &&
        validExecution(row) &&
        (row.modality === undefined || typeof row.modality === 'string') &&
        (row.classificationSource === undefined || typeof row.classificationSource === 'string'),
    ) as Model[];
    const accounts = rowsOf(
      body.accounts,
      (row) => texts(row, 'accountId') && typeof row.eligible === 'boolean',
    ) as { accountId: string; eligible: boolean }[];
    return {
      rows,
      accounts: new Set(accounts.filter((row) => row.eligible).map((row) => row.accountId)),
    };
  }
  function readRouters(value: unknown) {
    return rowsOf(
      (value as { routers?: unknown }).routers,
      (row) =>
        texts(row, 'id', 'strategy') &&
        labelled(row) &&
        typeof row.enabled === 'boolean' &&
        !!rowsOf(row.candidates, (candidate) => texts(candidate, 'modelId')),
    ) as Router[];
  }
  function readCallable(value: unknown) {
    const rows = rowsOf((value as { data?: unknown }).data, (row) => texts(row, 'id'));
    return new Set((rows as { id: string }[]).map((row) => row.id));
  }
  function settleTarget() {
    const owner = settingsOwner();
    const first = targets[0];
    if (!first || targets.some((item) => item.id === owner.target)) return;
    if (owner.target)
      notices = [
        {
          key: 'playground.notice.targetReplaced',
          vars: { target: owner.target, next: first.label },
        },
      ];
    owner.target = first.id;
  }
  function expire() {
    dispose();
    session.clear();
    env.root.replaceChildren();
    env.unauthorized();
  }

  function content(turn: PlaygroundTurn) {
    const languages: Record<string, string> = {
      md: 'markdown',
      markdown: 'markdown',
      csv: 'csv',
      tsv: 'tsv',
      json: 'json',
    };
    const blocks = (turn.files ?? []).map((item) => {
      // The fence is longer than any run of backticks in the file, so the file cannot close it.
      const longest = Math.max(2, ...(item.text.match(/`+/gu) ?? []).map((run) => run.length));
      const fence = '`'.repeat(longest + 1);
      const lang = languages[item.name.split('.').at(-1)?.toLowerCase() ?? ''] ?? '';
      return `${item.name}:\n${fence}${lang}\n${item.text.replace(/\n$/u, '')}\n${fence}`;
    });
    return [turn.text, ...blocks].filter(Boolean).join('\n\n');
  }
  function buildRequest(turns: readonly PlaygroundTurn[]) {
    const owner = settingsOwner();
    const messages = turns
      .filter((turn) => !turn.kind && (turn.role === 'user' || turn.text))
      .map((turn) => ({ role: turn.role as string, content: content(turn) }));
    if (owner.systemPrompt.trim())
      messages.unshift({ role: 'system', content: owner.systemPrompt.trim() });
    const body: Record<string, unknown> = { model: owner.target, messages };
    for (const key of samplingKeys)
      if (sampling[key].on) body[fields[key].wire] = sampling[key].value;
    return body;
  }
  function problem(body: Record<string, unknown>): Notice | undefined {
    const chosen = target();
    if (!chosen) return { key: 'playground.notice.noTarget' };
    const mostOutput = Math.max(...chosen.models.map((row) => row.maxOutputTokens));
    if (sampling.maxTokens.on && sampling.maxTokens.value > mostOutput)
      return {
        key: 'playground.notice.maxTokens',
        vars: { target: chosen.label, limit: mostOutput },
      };
    const size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
    const fits = chosen.models.some(
      (row) => size({ max_tokens: row.maxOutputTokens, ...body }) + 512 <= row.maxInputTokens,
    );
    if (!fits || size(body) > maxRequestBytes)
      return { key: 'playground.notice.tooLong', vars: { target: chosen.label } };
    return undefined;
  }

  function send() {
    if (running || state !== 'ready') return;
    const { files } = settingsOwner();
    const text = input.value.trim();
    if (!text && !files.length) return;
    if (files.some((item) => item.text === undefined)) {
      notices = files.some(pending) ? [{ key: 'playground.file.reading' }] : [];
      reportFiles();
      return renderComposer();
    }
    const turn: PlaygroundTurn = {
      role: 'user',
      text,
      ...(files.length
        ? { files: files.map(({ name, text: body }) => ({ name, text: body ?? '' })) }
        : {}),
    };
    const refusal = problem(buildRequest([...(active()?.turns ?? []), turn]));
    if (refusal) {
      notices = [refusal];
      return renderComposer();
    }
    const conversation = active() ?? session.start(text || (files[0]?.name ?? ''));
    conversation.turns.push(turn);
    save();
    input.value = '';
    conversation.input = '';
    conversation.files = [];
    void run(conversation);
    input.focus();
  }
  function retry() {
    const conversation = active();
    if (running || state !== 'ready' || !conversation) return;
    const kept = [...conversation.turns];
    while (kept.at(-1)?.role === 'assistant') kept.pop();
    if (!kept.length) return;
    const refusal = problem(buildRequest(kept));
    if (refusal) {
      notices = [refusal];
      return renderComposer();
    }
    conversation.turns = kept;
    save();
    void run(conversation);
  }
  async function run(conversation: PlaygroundConversation) {
    const mine = { conversation, abort: new AbortController(), startedAt: env.now() };
    const requested = conversation.target;
    const body = buildRequest(conversation.turns);
    running = mine;
    notices = [];
    confirming = '';
    announce(t('playground.waiting', { target: targetLabel(requested) }));
    ticker = setInterval(showElapsed, 1000);
    renderSide();
    renderMain(true);
    let turn: PlaygroundTurn;
    try {
      const reply = await env.request('/management/v1/playground/test', {
        method: 'POST',
        body,
        signal: mine.abort.signal,
      });
      if (running !== mine) return;
      if (reply.status === 401) return expire();
      const payload = await reply.json().catch(() => undefined);
      if (running !== mine) return;
      turn = readAnswer(reply.status, payload, requested, env.now() - mine.startedAt);
    } catch {
      if (running !== mine) return;
      turn = {
        role: 'assistant',
        text: '',
        kind: 'error',
        status: 0,
        target: requested,
        ms: env.now() - mine.startedAt,
      };
    }
    settle();
    conversation.turns.push(turn);
    save();
    announce(
      turn.kind === 'error' ? t(explain(turn).key, explain(turn).vars) : t('playground.answered'),
    );
    renderSide();
    renderMain();
    if ([403, 404, 503].includes(turn.status ?? 200)) void load(true);
  }
  function settle() {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
    elapsed = undefined;
    running = undefined;
  }
  function stop() {
    const mine = running;
    if (!mine) return;
    settle();
    mine.abort.abort();
    mine.conversation.turns.push({
      role: 'assistant',
      text: '',
      kind: 'stopped',
      target: mine.conversation.target,
      ms: env.now() - mine.startedAt,
    });
    save();
    announce(t('playground.stopped'));
  }
  function showElapsed() {
    if (running && elapsed)
      elapsed.textContent = t('playground.elapsed', {
        seconds: Math.floor((env.now() - running.startedAt) / 1000),
      });
  }
  function readAnswer(
    status: number,
    payload: unknown,
    requested: string,
    ms: number,
  ): PlaygroundTurn {
    const record = (value: unknown): Record<string, unknown> =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const string = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
    const count = (value: unknown) =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    const body = record(payload);
    const rawTrace = record(body.trace);
    const list = (value: unknown) => (Array.isArray(value) ? value.map(record) : []);
    const trace = body.trace
      ? ({
          ...rawTrace,
          attempts: list(rawTrace.attempts),
          excluded: list(rawTrace.excluded),
        } as PlaygroundTrace)
      : undefined;
    const failed = trace?.attempts.some((attempt) => attempt.status !== 'succeeded') ?? false;
    const requestId = string(rawTrace.requestId) ?? string(body.request_id);
    const base = {
      role: 'assistant' as const,
      target: requested,
      ...(trace ? { trace } : {}),
      ...(requestId ? { requestId } : {}),
      ms: count(body.totalLatencyMs) ?? ms,
    };
    const choices = record(body.response).choices;
    if (status !== 200 || !Array.isArray(choices) || !choices.length) {
      const code = string(body.error) ?? string(record(body.error).code);
      return {
        ...base,
        text: '',
        kind: 'error',
        status,
        open: Boolean(trace?.attempts.length || trace?.excluded.length),
        ...(code ? { code } : {}),
      };
    }
    const choice = record(choices[0]);
    const message = record(choice.message);
    const usage = record(record(body.response).usage);
    const tokensIn = count(usage.prompt_tokens);
    const tokensOut = count(usage.completion_tokens);
    const reasoning = string(message.reasoning);
    const refusal = string(message.refusal);
    const served = trace?.attempts.find((attempt) => attempt.status === 'succeeded');
    const model = served?.upstreamModelId ?? string(body.selectedModel);
    const provider = served?.providerId ?? string(body.selectedProvider);
    return {
      ...base,
      text: string(message.content) ?? '',
      open: failed,
      truncated: choice.finish_reason === 'length',
      ...(reasoning ? { reasoning } : {}),
      ...(refusal ? { refusal } : {}),
      ...(model ? { model } : {}),
      ...(provider ? { provider } : {}),
      ...(tokensIn === undefined || tokensOut === undefined
        ? {}
        : {
            usage: {
              input: tokensIn,
              output: tokensOut,
              total: count(usage.total_tokens) ?? tokensIn + tokensOut,
            },
          }),
    };
  }
  function explain(turn: PlaygroundTurn): {
    key: string;
    vars?: Record<string, string | number>;
    view?: PlaygroundNavigation;
  } {
    const rejectedKey = turn.trace?.attempts.some(
      (attempt) => attempt.httpStatus === 401 || attempt.httpStatus === 403,
    );
    const error = (name: string, view?: PlaygroundNavigation) => ({
      key: `playground.error.${name}`,
      vars: { status: turn.status ?? 0, target: targetLabel(turn.target ?? '') },
      ...(view ? { view } : {}),
    });
    if (turn.status === 0) return error('network');
    if (turn.status === 200) return error('unreadable');
    if (turn.code === 'model_modality_unsupported') return error('modality', 'models');
    if (turn.status === 400 || turn.status === 413) return error('invalid');
    if (turn.status === 403) return error('forbidden', 'iam');
    if (turn.status === 404) return error('missing', 'models');
    if (turn.status === 429) return error(turn.code === 'limit_exceeded' ? 'limit' : 'busy');
    if (turn.status === 502) return error('upstream', rejectedKey ? 'providers' : undefined);
    if (turn.code === 'credential_unavailable') return error('credential', 'providers');
    if (turn.status === 503) return error('unavailable');
    if (turn.status === 504)
      return error(turn.code === 'playground_timeout' ? 'timeout' : 'proxyTimeout');
    return error('unexpected');
  }
  function attemptReason(attempt: PlaygroundTrace['attempts'][number]) {
    if (attempt.status === 'succeeded') return t('playground.attempt.succeeded');
    if (attempt.status === 'skipped') return skipReason(attempt.fallbackReason);
    const status = attempt.httpStatus ?? 0;
    const name =
      status === 401 || status === 403
        ? 'key'
        : status === 404
          ? attempt.errorClass === 'model-not-found' &&
            attempt.disposition === 'failover' &&
            attempt.diagnosticReason === 'non-openai-no-usage-404' &&
            attempt.billingGuarantee === 'unverified' &&
            attempt.contentDelivered !== true
            ? 'non-openai-no-usage-404'
            : 'missing'
          : status === 422
            ? 'invalid'
            : status === 429 || attempt.errorClass === 'rate-limit'
              ? 'rate'
              : attempt.errorClass === 'timeout'
                ? 'timeout'
                : attempt.errorClass === 'network'
                  ? 'network'
                  : attempt.errorClass === 'content-delivered'
                    ? 'cut'
                    : attempt.errorClass === 'aborted'
                      ? 'aborted'
                      : status >= 500 || attempt.errorClass === 'server-error'
                        ? 'server'
                        : status >= 400 || attempt.errorClass === 'client-error'
                          ? 'rejected'
                          : 'other';
    const text = t(`playground.attempt.${name}`);
    return status ? t('playground.attempt.withStatus', { reason: text, status }) : text;
  }
  function skipReason(reason: string | undefined) {
    const names: Record<string, string> = {
      'iam-denied': 'iam',
      disabled: 'disabled',
      capability: 'capability',
      quota: 'quota',
      unhealthy: 'unhealthy',
      cooldown: 'cooldown',
      'circuit-open': 'cooldown',
      'attempt-limit': 'attemptLimit',
    };
    return t(`playground.skip.${names[reason ?? ''] ?? 'other'}`);
  }

  function addFiles(list: ArrayLike<PanelFile> | null | undefined) {
    const incoming = Array.from(list ?? []);
    if (!incoming.length || state !== 'ready') return;
    // Bind files before the user can switch chats.
    const owner = settingsOwner();
    const rejected: Notice[] = [];
    for (const item of incoming) {
      const name = item.name.replace(/\s+/gu, ' ').slice(0, 120) || 'file.txt';
      const extension = name.split('.').at(-1)?.toLowerCase() ?? '';
      if (
        !['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log'].includes(extension) &&
        !item.type.startsWith('text/')
      ) {
        rejected.push({ key: 'playground.file.type', vars: { name } });
        continue;
      }
      if (owner.files.length >= maxFiles) {
        rejected.push({ key: 'playground.file.count', vars: { limit: maxFiles } });
        break;
      }
      if (owner.files.reduce((sum, row) => sum + row.bytes, 0) + item.size > maxFileBytes) {
        rejected.push({ key: 'playground.file.size', vars: { name } });
        continue;
      }
      // Pending reads count toward the limit.
      const entry: PlaygroundFile = { name, bytes: item.size };
      owner.files.push(entry);
      void readFile(owner, entry, item);
    }
    notices = rejected;
    renderComposer();
  }
  async function readFile(owner: PlaygroundDraft, entry: PlaygroundFile, item: PanelFile) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await item.arrayBuffer());
      if (text.includes('\u0000')) throw new Error('binary');
      if (text.trim()) entry.text = text;
      else entry.problem = 'empty';
    } catch {
      entry.problem = 'unreadable';
    }
    // Ignore stale reads.
    if (!alive || owner !== settingsOwner() || !owner.files.includes(entry)) return;
    if (!owner.files.some(pending))
      notices = notices.filter((notice) => notice.key !== 'playground.file.reading');
    reportFiles();
    renderComposer();
  }
  function pending(item: PlaygroundFile) {
    return item.text === undefined && !item.problem;
  }
  function reportFiles() {
    const owner = settingsOwner();
    for (const { name, problem: reason } of owner.files)
      if (reason) notices = [...notices, { key: `playground.file.${reason}`, vars: { name } }];
    owner.files = owner.files.filter((item) => !item.problem);
  }

  function selectConversation(id: string, resumeMemory = false) {
    stop();
    session.activeId = id;
    if (session.conversations.length) save(resumeMemory);
    input.value = settingsOwner().input;
    confirming = '';
    renaming = '';
    notices = [];
    reportFiles();
    pane = '';
    picker = undefined;
    settleTarget();
    renderAll(true);
  }
  function newChat() {
    const conversation = active();
    if (conversation) session.leave(conversation.target);
    else session.draft.systemPrompt = '';
    selectConversation('');
    input.focus();
  }
  function removeConversation(id: string, keepSettings: boolean) {
    const conversation = session.conversations.find((item) => item.id === id);
    if (!conversation) return;
    if (storageKey && (storedMemory() ?? null) !== session.memory) {
      session.memory = null;
      memoryNotice = 'playground.memoryConflict';
      return renderSide();
    }
    const resumeMemory = !!session.memory;
    if (resumeMemory) {
      wipeMemory();
      memoryNotice = '';
      if (session.eraseFailed) return renderSide();
    }
    if (running?.conversation === conversation) stop();
    const wasActive = session.activeId === id;
    session.remove(id);
    if (!wasActive) {
      confirming = '';
      if (session.conversations.length) save(resumeMemory);
      return renderSide();
    }
    session.leave(conversation.target, keepSettings ? conversation.systemPrompt : '');
    selectConversation('', resumeMemory);
  }
  function confirm(key: string, action: () => void, render: () => void) {
    if (confirming === key) {
      confirming = '';
      return action();
    }
    confirming = key;
    render();
  }
  function togglePane(next: typeof pane) {
    const previous = pane;
    pane = next;
    env.root.setAttribute('data-pane', pane || 'none');
    if (pane) focusKey(pane === 'settings' ? settings : side, `close-${pane}`);
    else if (previous) focusKey(bar, `open-${previous}`);
  }

  function renderBar() {
    fill(
      bar,
      button(
        'open-conversations',
        t('playground.conversations'),
        () => togglePane('conversations'),
        {
          icon: 'list',
        },
      ),
      button('open-settings', t('playground.settings'), () => togglePane('settings'), {
        icon: 'sliders',
      }),
    );
  }
  function renderSide() {
    side.setAttribute('aria-label', t('playground.conversations'));
    const rows = session.conversations.map((item) => {
      if (renaming === item.id) {
        const field = el('input', {
          class: 'pg-field',
          'data-key': `title:${item.id}`,
          maxlength: '80',
          'aria-label': t('playground.rename', { title: item.title }),
        });
        field.value = renameValue;
        const keep = () => {
          if (renaming === item.id && renameValue.trim()) {
            item.title = renameValue.trim().slice(0, 80);
            save();
          }
        };
        const finish = (byKey: boolean) => {
          if (!alive || renaming !== item.id) return;
          renaming = '';
          renderSide();
          renderHead();
          if (byKey) focusKey(side, `rename:${item.id}`);
        };
        field.addEventListener('input', () => {
          renameValue = field.value;
        });
        field.addEventListener('keydown', (event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          // Focus moves to a button next; the same key press must not activate it.
          event.preventDefault();
          if (event.key === 'Enter') keep();
          finish(true);
        });
        field.addEventListener('blur', () => {
          keep();
          // Redrawing at once would remove the control being clicked before it gets the click.
          setTimeout(() => finish(false), 200);
        });
        return el('li', { class: 'pg-conversation' }, field);
      }
      const open = button(`open:${item.id}`, item.title, () => selectConversation(item.id), {
        kind: 'row',
        attributes: {
          title: item.title,
          ...(session.activeId === item.id ? { 'aria-current': 'true' } : {}),
        },
      });
      const armed = confirming === `delete:${item.id}`;
      return el(
        'li',
        { class: 'pg-conversation', ...(armed ? { 'data-armed': '' } : {}) },
        open,
        button(
          `rename:${item.id}`,
          t('playground.rename', { title: item.title }),
          () => {
            renaming = item.id;
            renameValue = item.title;
            confirming = '';
            renderSide();
            focusKey(side, `title:${item.id}`);
          },
          { icon: 'edit', iconOnly: true },
        ),
        button(
          `delete:${item.id}`,
          t(armed ? 'playground.deleteConfirm' : 'playground.delete', { title: item.title }),
          () => confirm(`delete:${item.id}`, () => removeConversation(item.id, false), renderSide),
          armed ? { kind: 'danger' } : { icon: 'trash', iconOnly: true },
        ),
      );
    });
    const toggle = (closed: boolean) => () => {
      conversationsClosed = closed;
      save();
      syncPanes();
      focusKey(side, closed ? 'expand-conversations' : 'collapse-conversations');
    };
    fill(
      side,
      el(
        'div',
        { class: 'pg-strip' },
        button('expand-conversations', t('playground.showConversations'), toggle(false), {
          icon: 'collapseLeft',
          iconOnly: true,
        }),
        button('new-chat-strip', t('playground.newChat'), newChat, {
          icon: 'plus',
          iconOnly: true,
        }),
      ),
      el(
        'div',
        { class: 'pg-pane' },
        el(
          'div',
          { class: 'pg-pane-head' },
          say('h2', 'pg-pane-title', t('playground.conversations')),
          button('collapse-conversations', t('playground.hideConversations'), toggle(true), {
            icon: 'collapseLeft',
            iconOnly: true,
            kind: 'wide',
          }),
          button('close-conversations', t('playground.close'), () => togglePane(''), {
            icon: 'close',
            iconOnly: true,
            kind: 'compact',
          }),
        ),
        button('new-chat', t('playground.newChat'), newChat, { icon: 'plus', kind: 'outline' }),
        rows.length
          ? el('ul', { class: 'pg-conversations' }, ...rows)
          : say('p', 'pg-muted', t('playground.noConversations')),
        say(
          'p',
          'pg-muted pg-pane-note',
          t(
            session.eraseFailed
              ? 'playground.memoryErase'
              : memoryNotice || 'playground.memoryNote',
          ),
        ),
        memoryNotice === 'playground.memoryConflict' || memoryNotice === 'playground.memoryChanged'
          ? button('memory-reload', t('playground.memoryReload'), () => {
              stop();
              session.memory = undefined;
              memoryNotice = '';
              restore();
              input.value = settingsOwner().input;
              settleTarget();
              renderAll();
            })
          : undefined,
        el(
          'div',
          { class: 'pg-setting-row' },
          say('span', 'pg-label', t('playground.memory')),
          button(
            'memory-toggle',
            t('playground.memory'),
            () => {
              if (!storageKey) return;
              memoryNotice = '';
              if (session.memory || session.eraseFailed) wipeMemory();
              else save(true);
              renderSide();
            },
            {
              iconOnly: true,
              kind: 'switch',
              attributes: { role: 'switch', 'aria-checked': String(!!session.memory) },
            },
          ),
        ),
        session.memory
          ? button('memory-clear', t('playground.memoryClear'), session.clear, {
              icon: 'trash',
              kind: 'outline',
            })
          : undefined,
      ),
    );
  }
  function renderHead() {
    const conversation = active();
    fill(
      head,
      say('h2', 'pg-title', conversation?.title || t('playground.newChat')),
      conversation
        ? button(
            'clear',
            t(confirming === 'clear' ? 'playground.clearConfirm' : 'playground.clear'),
            () => confirm('clear', () => removeConversation(conversation.id, true), renderHead),
            { icon: 'trash', kind: confirming === 'clear' ? 'danger' : 'ghost' },
          )
        : undefined,
    );
  }
  function stateCard() {
    const views: Partial<
      Record<State, { action: string; view?: PlaygroundNavigation; retry?: boolean }>
    > = {
      unavailable: { action: 'retryLoad', retry: true },
      'no-models': { action: 'openModels', view: 'models' },
      'no-accounts': { action: 'openProviders', view: 'providers' },
      'no-access': { action: 'openIam', view: 'iam' },
    };
    const found = views[state];
    const next = found?.view && env.canOpen?.(found.view) === false ? undefined : found;
    return el(
      'div',
      { class: 'pg-state', ...(state === 'loading' ? { 'aria-busy': 'true' } : {}) },
      icon('chat'),
      say('h3', 'pg-state-title', t(`playground.state.${state}.title`)),
      say('p', 'pg-muted', t(`playground.state.${state}.body`)),
      next
        ? button(
            'state-action',
            t(`playground.action.${next.action}`),
            () => (next.view ? env.navigate(next.view) : void load()),
            { kind: 'primary' },
          )
        : undefined,
    );
  }
  function renderThread(toEnd = false) {
    const pinned =
      toEnd ||
      (thread.scrollHeight ?? 0) - (thread.scrollTop ?? 0) - (thread.clientHeight ?? 0) < 40;
    const turns = active()?.turns ?? [];
    thread.setAttribute('aria-label', t('playground.transcript'));
    const rows = turns.map((turn, index) => turnRow(turn, index, index === turns.length - 1));
    if (running) {
      elapsed = say('span', 'pg-elapsed', '');
      showElapsed();
      rows.push(
        el(
          'div',
          { class: 'pg-turn pg-wait' },
          el('span', { class: 'pg-dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')),
          say(
            'span',
            '',
            t('playground.waiting', { target: targetLabel(running.conversation.target) }),
          ),
          elapsed,
        ),
      );
    }
    const empty =
      state === 'ready' && !rows.length
        ? el(
            'div',
            { class: 'pg-state' },
            icon('chat'),
            say('h3', 'pg-state-title', t('playground.empty.title')),
            say('p', 'pg-muted', t('playground.empty.body', { target: target()?.label ?? '' })),
          )
        : undefined;
    const top = thread.scrollTop;
    fill(
      thread,
      el(
        'div',
        { class: 'pg-column' },
        ...rows,
        empty,
        state === 'ready' ? undefined : stateCard(),
      ),
    );
    if (pinned) thread.scrollTop = thread.scrollHeight ?? 0;
    else if (top !== undefined) thread.scrollTop = top;
  }
  function turnRow(turn: PlaygroundTurn, index: number, last: boolean) {
    const proxyTimeout =
      turn.kind === 'error' && turn.status === 504 && turn.code !== 'playground_timeout';
    const again =
      last && !running && state === 'ready' && !proxyTimeout
        ? button('retry', t('playground.retry'), retry, { icon: 'retry', kind: 'ghost' })
        : undefined;
    if (turn.role === 'user')
      return el(
        'article',
        { class: 'pg-turn pg-user', 'aria-label': t('playground.you') },
        turn.text ? say('div', 'pg-bubble', turn.text) : undefined,
        ...(turn.files ?? []).map((item) =>
          el(
            'details',
            { class: 'pg-attached' },
            say('summary', '', item.name),
            say('pre', '', item.text),
          ),
        ),
      );
    if (turn.kind === 'stopped')
      return el(
        'article',
        { class: 'pg-turn pg-stopped', 'aria-label': t('playground.answer') },
        say('strong', '', t('playground.stopped')),
        say('p', 'pg-muted', t('playground.stoppedBody')),
        el('div', { class: 'pg-turn-actions' }, again),
      );
    if (turn.kind === 'error') {
      const reason = explain(turn);
      const view = reason.view && env.canOpen?.(reason.view) !== false ? reason.view : undefined;
      return el(
        'article',
        { class: 'pg-turn pg-error', 'aria-label': t('playground.answer') },
        say('strong', '', t(reason.key, reason.vars)),
        say('p', '', t(`${reason.key}.next`, reason.vars)),
        el(
          'div',
          { class: 'pg-turn-actions' },
          again,
          view
            ? button(
                'error-action',
                t(
                  `playground.action.${view === 'iam' ? 'openIam' : view === 'models' ? 'openModels' : 'openProviders'}`,
                ),
                () => env.navigate(view),
                { kind: 'ghost' },
              )
            : undefined,
          detailsToggle(turn, index),
        ),
        detailsBody(turn, index),
      );
    }
    const fallbacks =
      turn.trace?.attempts.filter((attempt) => attempt.status !== 'succeeded').length ?? 0;
    const { usage, reasoning } = turn;
    const facts = [
      turn.model,
      turn.provider,
      t('playground.ms', { ms: Math.round(turn.ms ?? 0) }),
      usage
        ? t('playground.tokens', { total: usage.total, input: usage.input, output: usage.output })
        : t('playground.tokensMissing'),
      fallbacks
        ? t(fallbacks === 1 ? 'playground.fallbackOne' : 'playground.fallbackMany', {
            count: fallbacks,
          })
        : undefined,
    ].filter((fact) => fact !== undefined);
    return el(
      'article',
      { class: 'pg-turn pg-answer', 'aria-label': t('playground.answer') },
      reasoning
        ? el(
            'details',
            { class: 'pg-attached' },
            say('summary', '', t('playground.reasoning')),
            say('pre', '', reasoning),
          )
        : undefined,
      turn.text ? markdown(turn.text) : undefined,
      turn.refusal ? say('p', 'pg-note', turn.refusal) : undefined,
      turn.text || turn.refusal ? undefined : say('p', 'pg-note', t('playground.noText')),
      turn.truncated ? say('p', 'pg-note', t('playground.truncated')) : undefined,
      el('p', { class: 'pg-meta' }, ...facts.map((fact) => say('span', '', fact))),
      el(
        'div',
        { class: 'pg-turn-actions' },
        env.copy && turn.text ? copyButton(turn.text, index) : undefined,
        again,
        detailsToggle(turn, index),
      ),
      detailsBody(turn, index),
    );
  }
  function copyButton(text: string, index: number) {
    const label = say('span', '', t('playground.copy'));
    const node = el(
      'button',
      { type: 'button', class: 'pg-btn pg-btn-ghost', 'data-key': `copy:${index}` },
      icon('copy'),
      label,
    );
    node.addEventListener('click', () => {
      const show = (key: string) => {
        label.textContent = t(key);
        announce(t(key));
      };
      void env.copy?.(text).then(
        () => show('playground.copied'),
        () => show('playground.copyFailed'),
      );
    });
    return node;
  }
  function detailsToggle(turn: PlaygroundTurn, index: number) {
    if (!turn.trace && !turn.requestId) return undefined;
    return button(
      `details:${index}`,
      t('playground.details'),
      () => {
        turn.open = !turn.open;
        renderThread();
      },
      {
        icon: 'chevron',
        kind: 'ghost',
        attributes: { 'aria-expanded': String(turn.open === true) },
      },
    );
  }
  function detailsBody(turn: PlaygroundTurn, index: number) {
    if (!turn.open) return undefined;
    const { trace } = turn;
    const routed = targets.find((item) => item.id === turn.target)?.kind === 'router';
    const strategies = ['priority', 'weighted', 'latency', 'jev'];
    const plannedExclusions =
      trace?.excluded.filter((item) => item.reason === 'attempt-limit') ?? [];
    const summarizeExclusions = plannedExclusions.length > 8;
    const visibleExclusions =
      summarizeExclusions && !turn.excludedOpen
        ? (trace?.excluded.filter((item) => item.reason !== 'attempt-limit') ?? [])
        : (trace?.excluded ?? []);
    const lastAttempt = trace?.attempts.at(-1);
    const positiveBudget = (value: number | undefined): value is number =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    const status = lastAttempt?.httpStatus ?? 0;
    const verifiedModelNotFound =
      status === 404 &&
      lastAttempt?.errorClass === 'model-not-found' &&
      lastAttempt?.disposition === 'failover' &&
      lastAttempt?.billingGuarantee === 'verified-nonbillable' &&
      lastAttempt?.possiblyBilled === false &&
      lastAttempt?.contentDelivered !== true;
    const unverifiedModelNotFound =
      status === 404 &&
      lastAttempt?.errorClass === 'model-not-found' &&
      lastAttempt?.disposition === 'failover' &&
      lastAttempt?.diagnosticReason === 'non-openai-no-usage-404' &&
      lastAttempt?.billingGuarantee === 'unverified' &&
      lastAttempt?.contentDelivered !== true;
    const terminalHttp =
      status >= 400 &&
      status < 500 &&
      status !== 408 &&
      status !== 429 &&
      !verifiedModelNotFound &&
      !unverifiedModelNotFound;
    const retryableFailure =
      !terminalHttp &&
      lastAttempt?.contentDelivered !== true &&
      (lastAttempt?.disposition === 'failover' ||
        (lastAttempt?.contentDelivered === false &&
          ['server-error', 'rate-limit', 'timeout', 'network', 'model-not-found'].includes(
            lastAttempt.errorClass ?? '',
          )));
    const deadlineStop =
      lastAttempt?.fallbackReason === 'deadline-exceeded' ||
      (lastAttempt?.disposition === 'stop' &&
        retryableFailure &&
        positiveBudget(trace?.totalTimeoutMs) &&
        typeof trace?.totalDurationMs === 'number' &&
        Number.isFinite(trace.totalDurationMs) &&
        trace.totalDurationMs >= trace.totalTimeoutMs);
    const contacted =
      trace?.attempts.filter((a) => a.status === 'failed' || a.status === 'succeeded').length ?? 0;
    const stopMessage =
      lastAttempt?.status !== 'failed'
        ? undefined
        : deadlineStop
          ? 'playground.stoppedOnDeadline'
          : lastAttempt.disposition === 'failover' &&
              retryableFailure &&
              positiveBudget(trace?.maxAttempts) &&
              contacted >= trace.maxAttempts
            ? 'playground.stoppedOnAttemptBudget'
            : lastAttempt.disposition === 'stop' &&
                (terminalHttp ||
                  ['client-error', 'content-delivered', 'other'].includes(
                    lastAttempt.errorClass ?? '',
                  ))
              ? 'playground.stoppedBeforeBackup'
              : undefined;
    const jevReasons = [
      'candidate-limit',
      'state-limit',
      'invalid-options',
      'invalid-response',
      'invalid-request',
      'below-threshold',
      'timeout',
      'jev-error',
      'invalid-thresholds',
      'jev-config-unavailable',
      'concurrency-limited',
      'rate-limited',
    ];
    const jevReason = trace?.jev?.fallbackReason;
    const jevSkip =
      trace?.jev !== undefined
        ? trace.jev.outcome === 'single-candidate' || trace.jev.outcome === 'tool-continuation'
          ? trace.jev.outcome
          : trace.jev.outcome !== 'selected' &&
              (jevReason === 'single-candidate' || jevReason === 'tool-continuation')
            ? jevReason
            : undefined
        : undefined;
    const jevStatus = trace?.jev?.httpStatus;
    const jevReasonStatus =
      jevReason === 'invalid-request' && (jevStatus === 400 || jevStatus === 422)
        ? jevStatus
        : undefined;
    const shortlistReasons = ['candidate-limit', 'state-limit', 'candidate-and-state-limit'];
    const shortlist = trace?.jev?.shortlist;
    const shortlistText =
      shortlist &&
      positiveBudget(shortlist.eligibleCount) &&
      typeof shortlist.shortlistedCount === 'number' &&
      Number.isSafeInteger(shortlist.shortlistedCount) &&
      shortlist.shortlistedCount >= 0 &&
      shortlist.shortlistedCount <= shortlist.eligibleCount &&
      typeof shortlist.reason === 'string' &&
      shortlistReasons.includes(shortlist.reason)
        ? t('playground.jevShortlist', {
            shortlisted: shortlist.shortlistedCount,
            eligible: shortlist.eligibleCount,
            reason: t(`playground.jevShortlistReason.${shortlist.reason}`),
          })
        : undefined;
    const place = (row: { candidateId?: string; providerId?: string; upstreamModelId?: string }) =>
      [row.upstreamModelId ?? row.candidateId, row.providerId].filter(Boolean).join(' · ');
    const row = (status: string, title: string, reason: string, aside: string) =>
      el(
        'li',
        { class: 'pg-attempt', 'data-status': status },
        say('strong', '', title),
        say('span', '', reason),
        aside ? say('span', 'pg-muted', aside) : undefined,
      );
    return el(
      'div',
      {
        class: 'pg-details',
        role: 'group',
        'aria-label': `${t('playground.details')} ${index + 1}`,
      },
      el(
        'p',
        { class: 'pg-meta' },
        say('span', '', t('playground.requested', { target: turn.target ?? '' })),
        routed && strategies.includes(trace?.strategy ?? '')
          ? say('span', '', t(`playground.strategy.${trace?.strategy}`))
          : undefined,
        trace?.jev
          ? say(
              'span',
              '',
              trace.jev.outcome === 'selected' && trace.jev.choice
                ? t('playground.jevChose', { choice: trace.jev.choice })
                : jevSkip !== undefined
                  ? t(`playground.jevSkip.${jevSkip}`)
                  : t('playground.jevNoChoice'),
            )
          : undefined,
        trace?.jev?.outcome !== 'selected' &&
          jevSkip === undefined &&
          jevReason &&
          jevReasons.includes(jevReason)
          ? say(
              'span',
              '',
              jevReasonStatus !== undefined
                ? t('playground.attempt.withStatus', {
                    reason: t(`playground.jevReason.${jevReason}`),
                    status: jevReasonStatus,
                  })
                : t(`playground.jevReason.${jevReason}`),
            )
          : undefined,
        shortlistText ? say('span', '', shortlistText) : undefined,
      ),
      stopMessage ? say('p', 'pg-muted', t(stopMessage)) : undefined,
      trace?.attempts.length
        ? el(
            'ol',
            { class: 'pg-attempts', 'aria-label': t('playground.attempts') },
            ...trace.attempts.map((attempt) =>
              row(
                attempt.status ?? '',
                place(attempt),
                attemptReason(attempt),
                attempt.status === 'skipped'
                  ? ''
                  : [
                      t('playground.ms', { ms: Math.round(attempt.latencyMs ?? 0) }),
                      attempt.status === 'failed' && attempt.possiblyBilled
                        ? t('playground.maybeBilled')
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · '),
              ),
            ),
          )
        : undefined,
      summarizeExclusions
        ? el(
            'div',
            {},
            say(
              'p',
              'pg-muted',
              t('playground.plannedExclusions', { count: plannedExclusions.length }),
            ),
            button(
              `excluded:${index}`,
              t(turn.excludedOpen ? 'playground.hideExcluded' : 'playground.showExcluded'),
              () => {
                turn.excludedOpen = !turn.excludedOpen;
                renderThread();
              },
              { attributes: { 'aria-expanded': String(turn.excludedOpen === true) } },
            ),
          )
        : undefined,
      visibleExclusions.length
        ? el(
            'ul',
            { class: 'pg-attempts', 'aria-label': t('playground.notTried') },
            ...visibleExclusions.map((item) =>
              row('excluded', place(item), skipReason(item.reason), ''),
            ),
          )
        : undefined,
      say('p', 'pg-muted', t('playground.billingNote')),
      turn.requestId
        ? say('p', 'pg-muted pg-code', t('playground.requestId', { id: turn.requestId }))
        : undefined,
    );
  }
  function markdown(text: string) {
    const inline = (parts: readonly PlaygroundInline[]) =>
      parts.map((part): Child => {
        if (part.type === 'text') return part.text;
        const node = say(part.type === 'link' ? 'a' : part.type, '', part.text);
        if (part.type === 'link') {
          node.setAttribute('href', part.href);
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer nofollow');
        }
        return node;
      });
    const list = (block: Extract<PlaygroundBlock, { type: 'list' }>) => {
      const make = (ordered: boolean, start: number) =>
        el(ordered ? 'ol' : 'ul', ordered && start !== 1 ? { start: String(start) } : {});
      const top = make(block.ordered, block.start);
      const levels = [{ depth: 0, node: top, item: undefined as PlaygroundNode | undefined }];
      for (const item of block.items) {
        while (levels.length > 1 && (levels.at(-1)?.depth ?? 0) > item.depth) levels.pop();
        let level = levels.at(-1);
        if (level?.item && item.depth > level.depth) {
          const node = make(item.ordered, 1);
          level.item.append(node);
          level = { depth: item.depth, node, item: undefined };
          levels.push(level);
        }
        if (!level) continue;
        level.item = el('li', {}, ...inline(item.inline));
        level.node.append(level.item);
      }
      return top;
    };
    return el(
      'div',
      { class: 'pg-markdown' },
      ...env.parseMarkdown(text).map((block) => {
        if (block.type === 'rule') return el('hr');
        if (block.type === 'code')
          return el(
            'pre',
            { tabindex: '0', ...(block.lang ? { 'data-lang': block.lang } : {}) },
            say('code', '', block.text),
          );
        if (block.type === 'list') return list(block);
        if (block.type === 'table')
          return el(
            'div',
            {
              class: 'pg-table',
              tabindex: '0',
              role: 'region',
              'aria-label': t('playground.table'),
            },
            el(
              'table',
              {},
              el(
                'thead',
                {},
                el(
                  'tr',
                  {},
                  ...block.head.map((cell) => el('th', { scope: 'col' }, ...inline(cell))),
                ),
              ),
              el(
                'tbody',
                {},
                ...block.rows.map((cells) =>
                  el('tr', {}, ...cells.map((cell) => el('td', {}, ...inline(cell)))),
                ),
              ),
            ),
          );
        const tag =
          block.type === 'heading'
            ? `h${Math.min(6, block.level + 2)}`
            : block.type === 'quote'
              ? 'blockquote'
              : 'p';
        return el(tag, {}, ...inline(block.inline));
      }),
    );
  }

  function renderComposer() {
    if (state !== 'ready') return fill(composer);
    input.setAttribute('placeholder', t('playground.inputPlaceholder'));
    input.setAttribute('aria-label', t('playground.input'));
    picked.setAttribute('aria-label', t('playground.attach'));
    const owner = settingsOwner();
    fill(
      noticeBox,
      ...notices.map((notice) => say('p', 'pg-note', t(notice.key, notice.vars))),
      ...(stale
        ? [
            say('p', 'pg-note', t('playground.notice.stale')),
            button('reload-targets', t('playground.action.retryLoad'), () => void load(true), {
              icon: 'retry',
              kind: 'outline',
            }),
          ]
        : []),
    );
    fill(
      fileBox,
      ...owner.files.map((item, index) =>
        el(
          'span',
          { class: 'pg-file' },
          say('span', '', item.name),
          item.text === undefined
            ? say('span', 'pg-muted', t('playground.file.pending'))
            : undefined,
          button(
            `remove-file:${index}`,
            t('playground.removeFile', { name: item.name }),
            () => {
              owner.files = owner.files.filter((row) => row !== item);
              notices = notices.filter((notice) => notice.key !== 'playground.file.reading');
              renderComposer();
            },
            { icon: 'close', iconOnly: true },
          ),
        ),
      ),
    );
    fill(
      actionBox,
      button(
        'attach',
        t('playground.attach'),
        () => (picked as unknown as { click(): void }).click(),
        { icon: 'clip', iconOnly: true },
      ),
      running
        ? button(
            'stop',
            t('playground.stop'),
            () => {
              stop();
              renderSide();
              renderMain();
              input.focus();
            },
            { icon: 'stop', kind: 'outline' },
          )
        : button('send', t('playground.send'), send, { icon: 'send', kind: 'primary' }),
    );
    const chosen = target();
    fill(
      hintBox,
      button(
        'hint-target',
        t('playground.sendingTo', { target: chosen?.label ?? '' }),
        () => {
          settingsClosed = false;
          pane = 'settings';
          syncPanes();
          openPicker();
        },
        { kind: 'link' },
      ),
      say('span', '', t('playground.realRequest')),
    );
    // The textarea stays mounted so a draft, the caret and Korean composition survive.
    if (!env.root.getAttribute('data-composer')) {
      composer.replaceChildren(noticeBox, box, hintBox);
      env.root.setAttribute('data-composer', 'ready');
    }
  }
  function renderMain(toEnd = false) {
    if (state !== 'ready') env.root.removeAttribute('data-composer');
    renderHead();
    renderThread(toEnd);
    renderComposer();
  }

  function visibleTargets() {
    const query = picker?.query.trim().toLowerCase() ?? '';
    return targets.filter((item) =>
      `${item.id} ${item.label} ${item.detail}`.toLowerCase().includes(query),
    );
  }
  function openPicker() {
    const at = targets.findIndex((item) => item.id === settingsOwner().target);
    picker = { query: '', index: Math.max(0, at) };
    renderSettings();
    pickerInput?.focus();
  }
  function closePicker() {
    picker = undefined;
    renderSettings();
    focusKey(settings, 'target');
  }
  function choose(id: string) {
    settingsOwner().target = id;
    notices = [];
    save();
    closePicker();
    renderMain();
  }
  function renderOptions() {
    if (!picker || !pickerList) return;
    const found = visibleTargets();
    const { index } = picker;
    const rows: PlaygroundNode[] = [];
    let activeRow: PlaygroundNode | undefined;
    found.forEach((item, position) => {
      if (position === 0 || found[position - 1]?.kind !== item.kind)
        rows.push(
          say(
            'div',
            'pg-option-group',
            t(`playground.${item.kind === 'router' ? 'routers' : 'models'}`),
          ),
        );
      const option = el(
        'div',
        {
          class: 'pg-option',
          role: 'option',
          id: `pg-option-${position}`,
          'data-key': `target:${item.id}`,
          'aria-selected': String(item.id === settingsOwner().target),
          ...(position === index ? { 'data-active': '' } : {}),
        },
        say('span', '', item.label),
        say(
          'span',
          'pg-muted',
          item.kind === 'router' && ['priority', 'weighted', 'latency', 'jev'].includes(item.detail)
            ? t(`playground.strategy.${item.detail}`)
            : item.detail,
        ),
      );
      option.addEventListener('click', () => choose(item.id));
      if (position === index) activeRow = option;
      rows.push(option);
    });
    if (!found.length) rows.push(say('p', 'pg-muted', t('playground.noMatch')));
    pickerList.replaceChildren(...rows);
    if (found.length) pickerInput?.setAttribute('aria-activedescendant', `pg-option-${index}`);
    else pickerInput?.removeAttribute('aria-activedescendant');
    activeRow?.scrollIntoView?.({ block: 'nearest' });
  }
  function targetPicker() {
    const chosen = target();
    const trigger = button(
      'target',
      chosen?.label ?? t('playground.notice.noTarget'),
      () => (picker ? closePicker() : openPicker()),
      {
        icon: 'chevron',
        kind: 'select',
        attributes: { 'aria-haspopup': 'listbox', 'aria-expanded': String(Boolean(picker)) },
      },
    );
    pickerNode = el('div', { class: 'pg-picker' }, trigger);
    pickerInput = undefined;
    pickerList = undefined;
    if (!picker) return pickerNode;
    const search = el('input', {
      class: 'pg-field',
      type: 'text',
      role: 'combobox',
      autocomplete: 'off',
      'data-key': 'target-search',
      'aria-expanded': 'true',
      'aria-controls': 'pg-options',
      'aria-label': t('playground.searchTargets'),
      placeholder: t('playground.searchTargets'),
    });
    search.value = picker.query;
    search.addEventListener('input', () => {
      picker = { query: search.value, index: 0 };
      renderOptions();
    });
    search.addEventListener('keydown', (event) => {
      if (!picker || event.isComposing || event.keyCode === 229) return;
      const found = visibleTargets();
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step && found.length) {
        event.preventDefault();
        picker.index = (picker.index + step + found.length) % found.length;
        renderOptions();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const item = found[picker.index];
        if (item) choose(item.id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        (event as { stopPropagation?: () => void }).stopPropagation?.();
        closePicker();
      } else if (event.key === 'Tab') {
        picker = undefined;
        renderSettings();
      }
    });
    pickerInput = search;
    pickerList = el('div', {
      class: 'pg-options',
      role: 'listbox',
      id: 'pg-options',
      'aria-label': t('playground.target'),
    });
    pickerNode.append(el('div', { class: 'pg-popover' }, search, pickerList));
    renderOptions();
    return pickerNode;
  }
  function samplingRow(key: SamplingKey) {
    const row = sampling[key];
    const field = fields[key];
    const label = t(`playground.sampling.${key}`);
    const shown = say('span', 'pg-muted', row.on ? String(row.value) : t('playground.default'));
    const toggle = button(
      `sampling:${key}:switch`,
      label,
      () => {
        row.on = !row.on;
        save();
        renderSettings();
      },
      {
        iconOnly: true,
        kind: 'switch',
        attributes: { role: 'switch', 'aria-checked': String(row.on) },
      },
    );
    let control: PlaygroundNode | undefined;
    if (row.on) {
      control = el('input', {
        type: key === 'maxTokens' ? 'number' : 'range',
        class: key === 'maxTokens' ? 'pg-field' : 'pg-range',
        min: String(field.min),
        max: String(field.max),
        step: String(field.step),
        'data-key': `sampling:${key}`,
        'aria-label': label,
      });
      control.value = String(row.value);
      const node = control;
      node.addEventListener('input', () => {
        const value = Number(node.value);
        const valid =
          node.value.trim() !== '' &&
          value >= field.min &&
          value <= field.max &&
          (key !== 'maxTokens' || Number.isInteger(value));
        node.setAttribute('aria-invalid', String(!valid));
        if (!valid) return;
        row.value = value;
        shown.textContent = String(value);
        save();
      });
      // An unusable value is put back on leaving, so the shown value is always the sent one.
      node.addEventListener('change', () => {
        node.value = String(row.value);
        node.setAttribute('aria-invalid', 'false');
      });
    }
    return el(
      'div',
      { class: 'pg-setting' },
      el('div', { class: 'pg-setting-row' }, say('span', 'pg-label', label), shown, toggle),
      say('p', 'pg-muted', t(`playground.sampling.${key}.help`)),
      control,
    );
  }
  function apiExample() {
    const chosen = target();
    if (!chosen) return undefined;
    const externalBase = 'https://llm.sanhouse.kr/v1';
    const payload = JSON.stringify({
      model: chosen.id,
      messages: [{ role: 'user', content: 'Hello' }],
      stream: false,
    }).replaceAll("'", "'\\''");
    const curl = `curl '${externalBase}/chat/completions' -H 'Authorization: Bearer <proxy-token>' -H 'Content-Type: application/json' --data '${payload}'`;
    const pre = el('pre', {
      class: 'pg-api-pre',
      tabindex: '0',
      'data-key': 'api-example',
      'aria-label': t('playground.api.exampleLabel', { target: chosen.id }),
    });
    pre.textContent = `Base URL: ${externalBase}\nAuthorization: Bearer <proxy-token>\n${curl}`;
    let copyControl: PlaygroundNode | undefined;
    if (env.copy) {
      const label = say('span', '', t('playground.api.copy'));
      const node = el(
        'button',
        { type: 'button', class: 'pg-btn pg-btn-outline', 'data-key': 'copy-api-example' },
        icon('copy'),
        label,
      );
      node.addEventListener('click', () => {
        const show = (key: string) => {
          if (!alive) return;
          label.textContent = t(key);
          announce(t(key));
        };
        void (async () => {
          try {
            await env.copy?.(curl);
            show('playground.api.copied');
          } catch {
            show('playground.copyFailed');
          }
        })();
      });
      copyControl = node;
    }
    return el(
      'section',
      { class: 'pg-setting pg-api', 'aria-label': t('playground.api.title') },
      say('h3', 'pg-label', t('playground.api.title')),
      say('p', 'pg-muted', t('playground.api.iam')),
      pre,
      say('p', 'pg-muted', t('playground.api.endpoint')),
      copyControl,
    );
  }
  function renderSettings() {
    settings.setAttribute('aria-label', t('playground.settings'));
    const toggle = (closed: boolean) => () => {
      settingsClosed = closed;
      save();
      syncPanes();
      focusKey(settings, closed ? 'expand-settings' : 'collapse-settings');
    };
    const owner = settingsOwner();
    const customized = samplingKeys.some((key) => sampling[key].on) || owner.systemPrompt !== '';
    const system = el('textarea', {
      class: 'pg-field',
      rows: '5',
      'data-key': 'system',
      id: 'pg-system',
      placeholder: t('playground.systemPlaceholder'),
    });
    system.value = owner.systemPrompt;
    system.addEventListener('input', () => {
      settingsOwner().systemPrompt = system.value;
    });
    fill(
      settings,
      el(
        'div',
        { class: 'pg-strip', ...(customized ? { 'data-customized': '' } : {}) },
        button(
          'expand-settings',
          t(customized ? 'playground.showSettingsChanged' : 'playground.showSettings'),
          toggle(false),
          { icon: 'sliders', iconOnly: true },
        ),
      ),
      el(
        'div',
        { class: 'pg-pane' },
        el(
          'div',
          { class: 'pg-pane-head' },
          say('h2', 'pg-pane-title', t('playground.settings')),
          button('collapse-settings', t('playground.hideSettings'), toggle(true), {
            icon: 'collapseRight',
            iconOnly: true,
            kind: 'wide',
          }),
          button('close-settings', t('playground.close'), () => togglePane(''), {
            icon: 'close',
            iconOnly: true,
            kind: 'compact',
          }),
        ),
        ...(state === 'ready'
          ? [
              el(
                'div',
                { class: 'pg-setting' },
                say('span', 'pg-label', t('playground.target')),
                targetPicker(),
                say('p', 'pg-muted', t('playground.targetHelp')),
              ),
              el(
                'div',
                { class: 'pg-setting' },
                el('label', { class: 'pg-label', for: 'pg-system' }, t('playground.system')),
                system,
              ),
              ...samplingKeys.map(samplingRow),
              apiExample(),
            ]
          : [say('p', 'pg-muted', t('playground.settingsUnavailable'))]),
      ),
    );
  }
  function syncPanes() {
    env.root.setAttribute('data-conversations', conversationsClosed ? 'closed' : 'open');
    env.root.setAttribute('data-settings', settingsClosed ? 'closed' : 'open');
    env.root.setAttribute('data-pane', pane || 'none');
  }
  function renderAll(toEnd = false) {
    if (!alive) return;
    syncPanes();
    renderBar();
    renderSide();
    renderSettings();
    renderMain(toEnd);
  }

  input.addEventListener('input', () => {
    settingsOwner().input = input.value;
  });
  input.addEventListener('keydown', (event) => {
    // Enter during Hangul composition confirms a syllable; it must not send.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229)
      return;
    event.preventDefault();
    send();
  });
  input.addEventListener('paste', (event) => {
    if (!event.clipboardData?.files?.length) return;
    event.preventDefault();
    addFiles(event.clipboardData.files);
  });
  picked.addEventListener('change', () => {
    const chosen = Array.from(picked.files ?? []);
    picked.value = '';
    addFiles(chosen);
  });
  box.addEventListener('dragover', (event) => {
    event.preventDefault();
    box.setAttribute('data-drag', '');
  });
  box.addEventListener('dragleave', () => box.removeAttribute('data-drag'));
  box.addEventListener('drop', (event) => {
    event.preventDefault();
    box.removeAttribute('data-drag');
    addFiles(event.dataTransfer?.files);
  });
  backdrop.addEventListener('click', () => togglePane(''));
  // Regions are listened to, not the root: the root outlives this panel.
  const frame = el(
    'div',
    { class: 'pg-frame' },
    bar,
    side,
    el('section', { class: 'pg-main' }, head, thread, composer),
    settings,
    backdrop,
    live,
  );
  frame.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && pane) togglePane('');
  });
  frame.addEventListener('pointerdown', (event) => {
    if (!picker || pickerNode?.contains?.(event.target)) return;
    picker = undefined;
    renderSettings();
  });

  function dispose() {
    if (!alive) return;
    stop();
    alive = false;
    session.onClear = undefined;
  }

  env.root.setAttribute('class', 'pg');
  env.root.removeAttribute('data-composer');
  env.root.replaceChildren(frame);
  session.onClear = () => {
    memoryNotice = '';
    input.value = '';
    renderAll();
  };
  restore();
  input.value = settingsOwner().input;
  reportFiles();
  void load();
  return {
    refresh: () => renderAll(),
    dispose,
  };
}
