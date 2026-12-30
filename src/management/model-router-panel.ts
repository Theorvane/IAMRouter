import type { DashboardNode } from './builtin-management-dashboard.ts';

/** Sanitized account problem shared with the surrounding console, never raw provider payloads. */
export interface AccountIssue {
  readonly accountId: string;
  readonly code: string;
  readonly title: string;
}

/** Browser DTOs for the self-service contract; keep server modules out of browser builds. */
type ModelModality =
  | 'chat'
  | 'image'
  | 'video'
  | 'audio'
  | 'embeddings'
  | 'rerank'
  | 'moderation'
  | 'unknown';
interface ExecutionEligibility {
  liveEndpoint: '/v1/chat/completions' | null;
  canActivate: boolean;
  requiresConfirmation: boolean;
  routingEligibility: 'eligible' | 'model_disabled' | 'unsupported_modality';
}
type RouterPurpose =
  | 'chat'
  | 'embeddings'
  | 'rerank'
  | 'image'
  | 'audio-stt'
  | 'audio-tts'
  | 'completion'
  | 'other';
type HealthStatus =
  | 'ok'
  | 'not_found'
  | 'unauthorized'
  | 'rate_limited'
  | 'non_chat'
  | 'error'
  | 'unverified';
interface ModelHealth {
  status: HealthStatus;
  cooldownUntilMs: number | null;
  lastCheckedAtMs: number | null;
  reasonCode: string | null;
  httpStatus: number | null;
}
interface RegisteredModel {
  id: string;
  accountId: string;
  upstreamModelId: string;
  providerSlug?: string;
  displayName?: string;
  basePath: string;
  enabled: boolean;
  capabilities: string[];
  maxInputTokens: number;
  maxOutputTokens: number;
  liabilityCeilingUsd: string;
  timeoutMs: number;
  /** Read-only server-projected classification; never written back to registered-models/write. */
  modality?: ModelModality;
  subModality?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedEndpoints?: string[];
  classificationSource?: 'provider' | 'heuristic' | 'unknown';
  healthModality?: string;
  purpose?: RouterPurpose;
  chatOptIn?: true;
  health?: ModelHealth;
  execution?: ExecutionEligibility;
  /** Read-only server-projected revision digest for optimistic concurrency (CAS); never written inside model. */
  revision?: string;
}
interface Candidate {
  modelId: string;
  priority: number;
  weight: number;
}
type Strategy = 'priority' | 'weighted' | 'latency' | 'jev';
interface Router {
  id: string;
  displayName?: string;
  enabled: boolean;
  purpose: RouterPurpose;
  strategy: Strategy;
  candidates: Candidate[];
  maxAttempts: number;
  totalTimeoutMs: number;
  sharePrompt: boolean;
  /** The server could not read the saved row and keeps this router closed until it is saved. */
  unreadable?: true;
}
interface Account {
  id: string;
  kind: string;
  provider: string;
  label: string;
  /** Shown when the network blocks the account, so an operator knows what to allow. */
  host?: string;
  /** Closed reason code while the account cannot be used at all. */
  blocked?: string;
  /** Usable for listing, but calls need an administrator decision first. */
  notice?: string;
  /** API path of OpenAI-compatible accounts; other protocols have no configurable path. */
  basePath?: string;
}
/** Unsaved settings of one model, kept outside rendering so a redraw never loses them. */
interface SettingsDraft {
  /** Part of the control keys: a new draft never inherits focus or selection of an old one. */
  version: number;
  /** The saved record these edits were last compared with. */
  base: RegisteredModel;
  draft: RegisteredModel;
  /** Fields that were changed both here and in the saved record. */
  conflicts: Set<string>;
  /** Original pre-conflict baseline kept while a server-side CAS conflict is awaiting review. */
  conflictBase?: RegisteredModel;
  /** Untouched fields changed concurrently before a rejected CAS save (for example enablement). */
  externalChanges: Map<string, { before: unknown; after: unknown }>;
  /** True after a server-side revision conflict (409) until explicitly reviewed or discarded. */
  revisionConflict: boolean;
  /** While a save is pending the form is locked, so no later edit can be lost with it. */
  saving: boolean;
}
interface CatalogEntryDto {
  id: string;
  recommended?: boolean;
  basePath?: string;
  chat: boolean;
  modality: ModelModality;
  subModality?: string;
  inputModalities?: string[];
  outputModalities?: string[];
  supportedEndpoints: string[];
  classificationSource?: 'provider' | 'heuristic' | 'unknown';
}
interface Catalog {
  state: 'loading' | 'ready' | 'error' | 'policy';
  models: CatalogEntryDto[];
  reason?: string;
  policy?: {
    override: 'auto' | 'all' | 'reviewed';
    effective: 'all' | 'reviewed';
    status: 'available' | 'missing' | 'unavailable';
  };
}
interface ModelRow {
  key: string;
  account: Account | undefined;
  accountId: string;
  upstreamId: string;
  basePath?: string;
  chat: boolean;
  modality: ModelModality;
  subModality?: string;
  classificationSource?: 'provider' | 'heuristic' | 'unknown';
  inputModalities?: string[];
  outputModalities?: string[];
  model?: RegisteredModel;
  recommended?: boolean;
}
/** What the last action on the Models page did, shown where the user is working. */
interface Outcome {
  text: string;
  tone: 'ok' | 'bad' | '';
  /** Models that stay because a router uses them, with the router names. */
  used?: readonly string[];
  /** Offers the way from activated models to a router. */
  next?: boolean;
}
type PanelNode = DashboardNode & {
  setPointerCapture?(pointerId: number): void;
  scrollIntoView?(options: { block: 'nearest' }): void;
  getBoundingClientRect?(): { top: number; bottom: number };
  indeterminate?: boolean;
  scrollLeft?: number;
  readonly isConnected?: boolean;
  readonly selectionStart?: number | null;
  readonly selectionEnd?: number | null;
  readonly selectionDirection?: string | null;
  setSelectionRange?(start: number, end: number, direction?: string): void;
};
type PanelEvent = {
  preventDefault(): void;
  readonly key?: string;
  readonly clientY?: number;
  readonly pointerId?: number;
  readonly button?: number;
};

type PanelEvidenceLoad =
  | { readonly state: 'loading' | 'error' }
  | { readonly state: 'ready'; readonly data: Record<string, unknown> };
type PanelEvidenceForm = {
  sourceId: string;
  revision: string;
  inputRate: string;
  outputRate: string;
  task: string;
  tier: string;
};
type PanelEvidencePreview = {
  readonly action: 'import' | 'clear';
  readonly etag: string;
  readonly data: Record<string, unknown>;
};
type PanelSignalsLoad =
  | { readonly state: 'loading' | 'error' }
  | {
      readonly state: 'ready';
      readonly data: readonly Record<string, unknown>[];
      readonly coverage: string;
    };

export interface ModelRouterPanelEnv {
  readonly root: DashboardNode;
  readonly document: {
    createElement(tag: string): DashboardNode;
    readonly activeElement?: DashboardNode | null;
    readonly body?: DashboardNode;
    readonly documentElement?: { readonly clientHeight?: number };
  };
  readonly mode: 'models' | 'routing';
  readonly canWrite: boolean;
  /** False where the surrounding console already shows the page title. */
  readonly heading?: boolean;
  readonly locale: 'en' | 'ko';
  readonly providerCatalog?: readonly { readonly kind: string; readonly name: string }[];
  readonly unauthorized: () => void;
  /** Opens Routing & Fallback; left out when the principal cannot open that page. */
  readonly openRouting?: () => void;
  /** Receives the sanitized Models account issue snapshot after discovery settles. */
  readonly onAccountIssues?: (issues: readonly AccountIssue[]) => void;
  readonly copy?: (text: string) => Promise<void>;
  readonly request: (
    path: string,
    init?: { readonly method: 'POST'; readonly body: unknown; readonly signal?: AbortSignal },
  ) => Promise<{ readonly status: number; readonly ok: boolean; json(): Promise<unknown> }>;
}

/**
 * Models and Routing & Fallback for both consoles. Serialized by the built-in browser, so every
 * runtime dependency must stay inside this function.
 */
export function mountModelRouterPanel(env: ModelRouterPanelEnv) {
  const doc = env.document;
  const tr = (en: string, ko: string) => (env.locale === 'ko' ? ko : en);
  const obj = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const lifecycle = new AbortController();
  let alive = true;
  let loaded = false;
  let issuesChecked = false;
  let issuesRefreshId = 0;
  let issuesSettledId = 0;
  let writing = 0;
  const locked = () => !env.canWrite || (env.mode === 'routing' && writing > 0);
  let models: RegisteredModel[] = [];
  let modelsById = new Map<string, RegisteredModel>();
  let limit: number | undefined;
  let accounts: Account[] = [];
  let routers: Router[] = [];
  let saved = '[]';
  let generation = 0;
  let current: Router | undefined;
  let conflict = false;
  let oldServer = false;
  const catalogs = new Map<string, Catalog>();
  const expanded = new Set<string>();
  let activeIssueCode: string | undefined;
  const selected = new Map<string, ModelRow>();
  const pinned = new Set<string>();
  let outcome: Outcome | undefined;
  let asking = false;
  let search = '';
  let shown: 'all' | 'on' | 'off' = 'all';
  let providerFilter = '';
  let showAllDiscovered = false;
  let modalityTab: ModelModality = 'chat';
  let modelSearch = '';
  let showOtherCandidates = false;
  let probeTarget:
    | {
        readonly id: string;
        readonly name: string;
        readonly revision: string;
        readonly trigger: string;
      }
    | undefined;
  let probeRunning = false;
  const evidenceLoads = new Map<string, PanelEvidenceLoad>();
  const evidenceForms = new Map<string, PanelEvidenceForm>();
  const evidencePreviews = new Map<string, PanelEvidencePreview>();
  const evidenceWriting = new Set<string>();
  const signalsLoads = new Map<string, PanelSignalsLoad>();
  const MODALITIES: readonly ModelModality[] = [
    'chat',
    'image',
    'video',
    'audio',
    'embeddings',
    'rerank',
    'moderation',
    'unknown',
  ];
  const modalitySet = new Set<string>(MODALITIES);
  const PURPOSES: readonly RouterPurpose[] = [
    'chat',
    'embeddings',
    'rerank',
    'image',
    'audio-stt',
    'audio-tts',
    'completion',
    'other',
  ];
  const purposeSet = new Set<string>(PURPOSES);
  const HEALTH_STATUSES: readonly HealthStatus[] = [
    'ok',
    'not_found',
    'unauthorized',
    'rate_limited',
    'non_chat',
    'error',
    'unverified',
  ];
  const healthStatusSet = new Set<string>(HEALTH_STATUSES);
  const HEALTH_REASONS = new Set<string>([
    'http_200',
    'http_404',
    'http_403',
    'http_401',
    'modality_mismatch',
    'http_400',
    'http_422',
    'http_429',
    'http_5xx',
    'timeout',
    'network_error',
    'unexpected_http_status',
    'unknown_error',
    'origin_blocked',
    'manual_reset',
  ]);
  function purposeLabel(purpose: RouterPurpose, router = false): string {
    const labels: Record<RouterPurpose, [string, string, string, string]> = {
      chat: ['Chat', '채팅', 'Chat router', '채팅 라우터'],
      embeddings: ['Embeddings', '임베딩', 'Embeddings router', '임베딩 라우터'],
      rerank: ['Rerank', '리랭크', 'Rerank router', '리랭크 라우터'],
      image: ['Image', '이미지', 'Image router', '이미지 라우터'],
      'audio-stt': [
        'Audio transcription',
        '오디오 음성 인식',
        'Audio transcription router',
        '오디오 음성 인식 라우터',
      ],
      'audio-tts': [
        'Audio speech',
        '오디오 음성 합성',
        'Audio speech router',
        '오디오 음성 합성 라우터',
      ],
      completion: [
        'Text completion',
        '텍스트 완성',
        'Text completion router',
        '텍스트 완성 라우터',
      ],
      other: ['Other', '기타', 'Other router', '기타 라우터'],
    };
    const pair = labels[purpose];
    return router ? tr(pair[2], pair[3]) : tr(pair[0], pair[1]);
  }
  function healthLabel(status: HealthStatus): string {
    const labels: Record<HealthStatus, [string, string]> = {
      ok: ['OK', '정상'],
      not_found: ['Not Found', '찾을 수 없음'],
      unauthorized: ['Unauthorized', '인증 실패'],
      rate_limited: ['Rate Limited', '요청 제한'],
      non_chat: ['Non-Chat', '비채팅'],
      error: ['Error', '오류'],
      unverified: ['Unverified', '미검증'],
    };
    const pair = labels[status];
    return tr(pair[0], pair[1]);
  }
  function formatTimestamp(ms: number): string {
    const iso = new Date(ms).toISOString();
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  }
  function modelPurposeOf(model: RegisteredModel): RouterPurpose {
    if (model.purpose && purposeSet.has(model.purpose)) return model.purpose;
    if (model.healthModality === 'unknown') return 'chat';
    if (
      model.healthModality === 'chat' ||
      model.healthModality === 'embeddings' ||
      model.healthModality === 'rerank' ||
      model.healthModality === 'image' ||
      model.healthModality === 'audio-stt' ||
      model.healthModality === 'audio-tts' ||
      model.healthModality === 'completion' ||
      model.healthModality === 'other'
    )
      return model.healthModality;
    const modality = modelModalityOf(model);
    if (modality === 'embeddings' || modality === 'rerank' || modality === 'image') return modality;
    if (modality === 'audio')
      return model.subModality === 'transcription'
        ? 'audio-stt'
        : model.subModality === 'speech'
          ? 'audio-tts'
          : 'other';
    if (modality === 'video' || modality === 'moderation') return 'other';
    return 'chat';
  }
  function modelFitsPurpose(purpose: RouterPurpose, model: RegisteredModel): boolean {
    const modality = modelModalityOf(model);
    if (purpose === 'chat') {
      if (isHardBlocked(modality, model.classificationSource)) return false;
      if (modelPurposeOf(model) === 'chat') return true;
      return model.chatOptIn === true;
    }
    return modelPurposeOf(model) === purpose;
  }
  function modalityLabel(modality: ModelModality, subModality?: string): string {
    if (modality === 'audio' && subModality === 'speech')
      return tr('Audio · Speech', '오디오 · 음성 합성');
    if (modality === 'audio' && subModality === 'transcription')
      return tr('Audio · Transcription', '오디오 · 음성 인식');
    if (modality === 'moderation' && subModality === 'decision')
      return tr('Moderation · Decision', '모더레이션 · 결정');
    const labels: Record<ModelModality, [string, string]> = {
      chat: ['Chat (LLM)', '채팅'],
      image: ['Image', '이미지'],
      video: ['Video', '비디오'],
      audio: ['Audio', '오디오'],
      embeddings: ['Embeddings', '임베딩'],
      rerank: ['Rerank', '리랭크'],
      moderation: ['Moderation', '모더레이션'],
      unknown: ['Unclassified', '미분류'],
    };
    const pair = labels[modality];
    return tr(pair[0], pair[1]);
  }
  const modelModalityOf = (model: RegisteredModel): ModelModality =>
    model.modality && modalitySet.has(model.modality) ? model.modality : 'chat';
  type SharedMetadataStatus = 'available' | 'missing' | 'unavailable';
  let sharedMetadata: SharedMetadataStatus | undefined;
  const parseSharedMetadata = (value: unknown): SharedMetadataStatus | undefined => {
    const raw = obj(value)?.sharedMetadata;
    return raw === 'available' || raw === 'missing' || raw === 'unavailable' ? raw : undefined;
  };
  let healthStorage: SharedMetadataStatus | undefined;
  const parseHealthStorage = (value: unknown): SharedMetadataStatus | undefined => {
    const raw = obj(value)?.healthStorage;
    return raw === 'available' || raw === 'missing' || raw === 'unavailable' ? raw : undefined;
  };
  const isHardBlocked = (modality: ModelModality, source?: 'provider' | 'heuristic' | 'unknown') =>
    modality !== 'chat' &&
    (source === 'provider' || (source === undefined && modality !== 'unknown'));
  const needsConfirm = (modality: ModelModality, source?: 'provider' | 'heuristic' | 'unknown') =>
    modality !== 'chat' && !isHardBlocked(modality, source);
  function executionOf(
    modality: ModelModality,
    source: RegisteredModel['classificationSource'],
    enabled: boolean,
  ): ExecutionEligibility {
    const blocked = isHardBlocked(modality, source);
    return {
      liveEndpoint: blocked ? null : '/v1/chat/completions',
      canActivate: !blocked,
      requiresConfirmation: needsConfirm(modality, source),
      routingEligibility: blocked
        ? 'unsupported_modality'
        : enabled
          ? 'eligible'
          : 'model_disabled',
    };
  }
  function validExecution(row: Record<string, unknown>) {
    if (row.execution === undefined) return true;
    const value = obj(row.execution);
    const expected = executionOf(
      (row.modality ?? 'chat') as ModelModality,
      row.classificationSource as RegisteredModel['classificationSource'],
      row.enabled === true,
    );
    return (
      value !== undefined &&
      Object.keys(value).length === 4 &&
      Object.entries(expected).every(([key, item]) => value[key] === item)
    );
  }
  const executionFor = (model: RegisteredModel) =>
    model.execution ??
    executionOf(modelModalityOf(model), model.classificationSource, model.enabled);
  function capabilityText(
    modality: ModelModality,
    source: RegisteredModel['classificationSource'],
    subModality?: string,
  ) {
    return source === 'provider'
      ? tr(
          `Provider-declared: ${modalityLabel(modality, subModality)}`,
          `공급자 명시: ${modalityLabel(modality, subModality)}`,
        )
      : source === 'heuristic'
        ? tr(
            `Inferred: ${modalityLabel(modality, subModality)}`,
            `추정: ${modalityLabel(modality, subModality)}`,
          )
        : tr('Capability: unclassified', '기능: 미분류');
  }
  let manualConfirm:
    | {
        accountId: string;
        upstreamId: string;
        slug: string;
        modality: ModelModality;
        basePath?: string;
        classificationSource?: 'provider' | 'heuristic' | 'unknown';
      }
    | undefined;
  function wireModel(model: RegisteredModel) {
    return {
      id: model.id,
      accountId: model.accountId,
      upstreamModelId: model.upstreamModelId,
      ...(model.providerSlug !== undefined ? { providerSlug: model.providerSlug } : {}),
      ...(model.displayName !== undefined ? { displayName: model.displayName } : {}),
      basePath: model.basePath,
      enabled: model.enabled,
      capabilities: [...model.capabilities],
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      liabilityCeilingUsd: model.liabilityCeilingUsd,
      timeoutMs: model.timeoutMs,
    };
  }

  const keyed = new Map<string, PanelNode>();
  const keyOf = new WeakMap<DashboardNode, string>();
  function el(tag: string, className = '', text = ''): PanelNode {
    const node = doc.createElement(tag);
    if (className) node.setAttribute('class', className);
    if (text) node.textContent = text;
    return node;
  }
  function track(node: PanelNode, key: string) {
    keyed.set(key, node);
    keyOf.set(node, key);
    return node;
  }
  function button(
    key: string,
    text: string,
    run: () => void,
    options: { className?: string; label?: string; write?: boolean; disabled?: boolean } = {},
  ) {
    const node = track(el('button', options.className ?? 'mr-btn', text), key);
    node.type = 'button';
    node.disabled = options.disabled === true || (options.write === true && locked());
    if (options.label) node.setAttribute('aria-label', options.label);
    node.addEventListener('click', () => {
      if (alive && !node.disabled) run();
    });
    return node;
  }
  function toggle(key: string, label: string, on: boolean, run: () => void, disabled = false) {
    const node = button(key, '', run, { className: 'mr-switch', label, write: true, disabled });
    node.setAttribute('role', 'switch');
    node.setAttribute('aria-checked', String(on));
    node.append(el('span', 'mr-switch-thumb'));
    return node;
  }
  function field(
    key: string,
    label: string,
    value: string,
    change: (value: string) => void,
    options: {
      type?: string;
      min?: number;
      max?: number;
      hint?: string;
      write?: boolean;
      disabled?: boolean;
      commit?: () => void;
    } = {},
  ) {
    const wrap = el('label', 'mr-field');
    const input = track(el('input', 'mr-input'), key);
    input.type = options.type ?? 'text';
    input.value = value;
    input.setAttribute('aria-label', label);
    if (options.min !== undefined) input.setAttribute('min', String(options.min));
    if (options.max !== undefined) input.setAttribute('max', String(options.max));
    input.disabled = options.disabled === true || (options.write !== false && locked());
    input.addEventListener('input', () => change(input.value));
    if (options.commit) input.addEventListener('change', options.commit);
    wrap.append(el('span', 'mr-field-label', label), input);
    if (options.hint) wrap.append(el('span', 'mr-hint', options.hint));
    return wrap;
  }
  function choose(
    key: string,
    label: string,
    value: string,
    options: readonly { value: string; label: string }[],
    change: (value: string) => void,
    write = true,
    disabled = false,
  ) {
    const wrap = el('label', 'mr-field');
    const input = track(el('select', 'mr-input'), key);
    input.setAttribute('aria-label', label);
    for (const option of options) {
      const item = el('option', '', option.label);
      item.value = option.value;
      if (option.value === value) item.setAttribute('selected', 'selected');
      input.append(item);
    }
    input.value = value;
    input.disabled = disabled || (write && locked());
    input.addEventListener('change', () => change(input.value));
    wrap.append(el('span', 'mr-field-label', label), input);
    return wrap;
  }
  function checkbox(
    key: string,
    label: string,
    on: boolean,
    change: (on: boolean) => void,
    disabled = false,
  ) {
    const wrap = el('label', 'mr-check');
    const input = track(el('input'), key);
    input.type = 'checkbox';
    input.checked = on;
    input.setAttribute('aria-label', label);
    input.disabled = disabled || locked();
    input.addEventListener('change', () => change(input.checked === true));
    wrap.append(input);
    return wrap;
  }
  let nextFocus: string | undefined;
  let heldFocus: string | undefined;
  function paint(region: PanelNode, ...nodes: PanelNode[]) {
    const active = doc.activeElement as PanelNode | null | undefined;
    const activeKey = active ? keyOf.get(active) : undefined;
    const key = nextFocus ?? activeKey;
    // Read before the field leaves the page; only text fields report a position.
    const start = active?.selectionStart ?? undefined;
    const end = active?.selectionEnd ?? undefined;
    const direction = active?.selectionDirection ?? undefined;
    region.replaceChildren(...nodes);
    // Focus that moved on, also to a control outside this panel, is never taken back.
    if (key !== undefined || (active && active !== doc.body)) heldFocus = undefined;
    const wanted = key ?? heldFocus;
    const target = wanted === undefined ? undefined : keyed.get(wanted);
    // A control that left the page cannot take focus; a later region may still paint its successor.
    if (!target || target.isConnected === false) return;
    if (target.disabled) heldFocus = wanted;
    else {
      heldFocus = undefined;
      nextFocus = undefined;
      if (doc.activeElement !== target) target.focus();
      if (
        target !== active &&
        wanted === activeKey &&
        target.value === active?.value &&
        start !== undefined &&
        end !== undefined
      )
        target.setSelectionRange?.(start, end, direction);
    }
  }
  function disclosure(key: string, label: string, content: () => PanelNode[], repaint: () => void) {
    const wrap = el('div', 'mr-disclosure');
    const open = expanded.has(key);
    const head = button(
      `open:${key}`,
      label,
      () => {
        if (!expanded.delete(key)) expanded.add(key);
        repaint();
      },
      { className: 'mr-disclosure-head' },
    );
    head.setAttribute('aria-expanded', String(open));
    wrap.append(head);
    if (open) {
      const body = el('div', 'mr-disclosure-body');
      body.append(...content());
      wrap.append(body);
    }
    return wrap;
  }
  const root = env.root;
  root.setAttribute('class', 'mr');
  const noticeRegion = el('div', 'mr-notice');
  noticeRegion.setAttribute('role', 'status');
  noticeRegion.setAttribute('aria-live', 'polite');
  const live = el('div', 'mr-sr');
  live.setAttribute('aria-live', 'assertive');
  const dialogRegion = el('div');
  function notify(text: string, tone: 'ok' | 'bad' | '' = '') {
    noticeRegion.setAttribute('class', `mr-notice${tone ? ` mr-notice-${tone}` : ''}`);
    noticeRegion.textContent = text;
  }
  function report(text: string, tone: Outcome['tone'], more: Partial<Outcome> = {}) {
    if (!alive) return;
    if (env.mode === 'routing') {
      notify(text, tone);
      return;
    }
    outcome = { text, tone, ...more };
    live.textContent = [text, ...(more.used ?? [])].join(' ');
    paintBulk();
  }
  const count = (value: number) => value.toLocaleString('en-US');

  function reasonText(
    code: string,
    host = tr('the provider', '공급자'),
  ): { title: string; fix: string } {
    const texts: Record<string, [string, string, string, string]> = {
      discovery_timeout: [
        'Cannot reach provider: timed out',
        'This server could not reach {host}. Outbound access to it may need to be allowed.',
        '공급자에 연결할 수 없음: 시간 초과',
        '서버가 {host}에 연결하지 못했습니다. 외부 접속 허용이 필요할 수 있습니다.',
      ],
      discovery_dns_failed: [
        'Address not found',
        'The provider host name could not be looked up. Check the account address.',
        '주소를 찾을 수 없음',
        '공급자 호스트 이름을 찾지 못했습니다. 계정 주소를 확인하세요.',
      ],
      discovery_address_blocked: [
        'Address blocked',
        'The host points to a private address, which is never contacted.',
        '차단된 주소',
        '호스트가 비공개 주소를 가리킵니다. 비공개 주소에는 연결하지 않습니다.',
      ],
      discovery_tls_failed: [
        'Certificate problem',
        'A secure connection could not be verified.',
        '인증서 문제',
        '보안 연결을 확인하지 못했습니다.',
      ],
      discovery_connection_failed: [
        'Cannot reach provider: connection failed',
        'This server could not reach {host}. Outbound access to it may need to be allowed.',
        '공급자에 연결할 수 없음: 연결 실패',
        '서버가 {host}에 연결하지 못했습니다. 외부 접속 허용이 필요할 수 있습니다.',
      ],
      discovery_unauthorized: [
        'Key rejected',
        'Replace the key in Providers & Keys.',
        '키 거부됨',
        '공급자 및 키에서 키를 교체하세요.',
      ],
      discovery_not_found: [
        'No model list',
        'This provider has no list at the expected address. Add model IDs by hand below.',
        '모델 목록 없음',
        '예상 주소에 목록이 없습니다. 아래에서 모델 ID를 직접 추가하세요.',
      ],
      discovery_rate_limited: [
        'Rate limited',
        'The provider asked us to slow down. Retry in a minute.',
        '요청 한도 초과',
        '공급자가 요청을 제한했습니다. 1분 후 다시 시도하세요.',
      ],
      discovery_server_error: [
        'Provider error',
        'The provider had a problem. Retry later.',
        '공급자 오류',
        '공급자 쪽에 문제가 있습니다. 나중에 다시 시도하세요.',
      ],
      discovery_rejected: [
        'Request refused',
        'The provider refused the list request. Add model IDs by hand below.',
        '요청 거절됨',
        '공급자가 목록 요청을 거절했습니다. 아래에서 모델 ID를 직접 추가하세요.',
      ],
      discovery_response_too_large: [
        'List too large',
        'Add the model IDs you need by hand below.',
        '목록이 너무 큼',
        '필요한 모델 ID를 아래에서 직접 추가하세요.',
      ],
      discovery_response_invalid: [
        'Unreadable list',
        'The list format is not recognised. Add model IDs by hand below.',
        '목록을 읽을 수 없음',
        '알 수 없는 목록 형식입니다. 아래에서 모델 ID를 직접 추가하세요.',
      ],
      discovery_credential_unavailable: [
        'Key cannot be read',
        'The stored key could not be opened, or it changed while loading. Retry, or save the key again.',
        '키를 읽을 수 없음',
        '저장된 키를 열지 못했거나 불러오는 중에 바뀌었습니다. 다시 시도하거나 키를 다시 저장하세요.',
      ],
      local_limited: [
        'Too many requests',
        'Retry in a minute.',
        '요청이 너무 많음',
        '1분 후 다시 시도하세요.',
      ],
      account_credential_missing: [
        'No key',
        'Add a key in Providers & Keys.',
        '키 없음',
        '공급자 및 키에서 키를 추가하세요.',
      ],
      account_origin_unsupported: [
        'Address not supported',
        'Use the provider’s public HTTPS address on port 443.',
        '지원하지 않는 주소',
        '443 포트의 공개 HTTPS 주소를 사용하세요.',
      ],
      account_cooldown: [
        'Paused',
        'The account is cooling down. Wait, or change it in Providers & Keys.',
        '일시 중지됨',
        '계정이 대기 중입니다. 기다리거나 공급자 및 키에서 변경하세요.',
      ],
      account_quota_unmeasurable: [
        'Quota cannot be measured',
        'Models are listed, but calls are refused. In Providers & Keys, set the quota in requests or tokens, or remove it.',
        '한도를 측정할 수 없음',
        '모델은 표시되지만 호출은 거부됩니다. 공급자 및 키에서 한도를 요청 수나 토큰 수로 바꾸거나 제거하세요.',
      ],
      account_protocol_unsupported: [
        'Not supported in routers yet',
        'This provider needs an adapter that routers do not have.',
        '라우터에서 아직 지원하지 않음',
        '이 공급자에 필요한 어댑터가 라우터에 없습니다.',
      ],
      account_auth_unsupported: [
        'Sign-in account',
        'Routers need an API key. Accounts that sign in through a browser are not supported.',
        '로그인 방식 계정',
        '라우터에는 API 키가 필요합니다. 브라우저 로그인 계정은 지원하지 않습니다.',
      ],
      account_disabled: [
        'Account is off',
        'Turn it on in Providers & Keys.',
        '계정 꺼짐',
        '공급자 및 키에서 켜세요.',
      ],
      account_provider_retired: [
        'Unavailable provider',
        'Saved records are preserved. This provider cannot discover or execute models.',
        '사용 불가 공급자',
        '저장된 기록은 유지됩니다. 이 공급자에서는 모델을 검색하거나 실행할 수 없습니다.',
      ],
      final_provider_required: [
        'Choose a provider',
        'OpenRouter models need one provider to run on.',
        '공급자 선택 필요',
        'OpenRouter 모델은 실행할 공급자를 하나 지정해야 합니다.',
      ],
      model_modality_unsupported: [
        'Not a chat model',
        'Only Chat (LLM) models can be activated or added to chat routers. Execution endpoints for other modalities are not available yet.',
        '채팅 모델이 아님',
        '채팅 모델만 활성화하거나 채팅 라우터에 추가할 수 있습니다. 다른 모달리티의 실행 엔드포인트는 아직 제공되지 않습니다.',
      ],
      management_audit_unavailable: [
        'Audit log unavailable',
        'Changes are refused until the audit log can be written. Ask an operator to check the database.',
        '감사 기록 불가',
        '감사 기록을 저장할 수 있을 때까지 변경이 거부됩니다. 운영자에게 데이터베이스 확인을 요청하세요.',
      ],
    };
    const text = Object.hasOwn(texts, code) ? texts[code] : undefined;
    return text
      ? { title: tr(text[0], text[2]), fix: tr(text[1], text[3]).replace('{host}', host) }
      : {
          title: tr('Could not load models', '모델을 불러오지 못함'),
          fix: tr('Retry in a moment.', '잠시 후 다시 시도하세요.'),
        };
  }
  function failureText(error: unknown): string {
    const code = error instanceof Error ? error.message : '';
    if (code === 'reason:embedding_binding_limit')
      return tr(
        'The embedding binding limit is reached. Existing bindings and routing remain editable.',
        '임베딩 바인딩 한도에 도달했습니다. 기존 바인딩과 라우팅은 계속 편집할 수 있습니다.',
      );
    if (code === 'reason:model_limit_reached') {
      const most = count(limit ?? 8192);
      const now = count(models.length);
      return tr(
        `The limit is ${most} saved models and ${now} are saved. Turning models off does not free places; remove models you no longer need.`,
        `저장할 수 있는 모델은 최대 ${most}개이고 현재 ${now}개가 저장되어 있습니다. 모델을 꺼도 자리가 생기지 않으니 필요 없는 모델을 제거하세요.`,
      );
    }
    if (code === 'reason:router_payload_too_large')
      return tr(
        'These router settings exceed the 4 MiB save limit after ranks and defaults are included. Save fewer routers or shorten their names.',
        '순위와 기본값을 포함한 라우터 설정이 저장 한도 4 MiB를 넘습니다. 라우터 수를 줄이거나 이름을 줄이세요.',
      );
    if (code === 'reason:model_in_router')
      return tr(
        'A model used in a router cannot be removed. Take it out of the ranking first.',
        '라우터에서 사용하는 모델은 제거할 수 없습니다. 먼저 순위에서 빼세요.',
      );
    if (code === 'reason:model_revision_conflict')
      return tr(
        'Someone else changed this model before your save completed. Your edits are still here. Review the latest saved values, then keep yours or discard them.',
        '저장이 완료되기 전에 다른 사용자가 이 모델을 변경했습니다. 편집한 내용은 그대로 있습니다. 최신 저장 값을 확인한 뒤 내 값을 유지하거나 취소하세요.',
      );
    if (code.startsWith('reason:')) {
      const { title, fix } = reasonText(code.slice(7));
      return `${title}. ${fix}`;
    }
    if (code === 'conflict')
      return tr(
        'Someone else changed this configuration. Your edits are still here.',
        '다른 사용자가 설정을 변경했습니다. 편집한 내용은 그대로 있습니다.',
      );
    if (code === 'denied')
      return tr('You do not have permission to do this.', '이 작업을 할 권한이 없습니다.');
    if (code === 'invalid')
      return tr(
        'The server did not accept these values. Check them and try again.',
        '서버가 이 값을 받아들이지 않았습니다. 확인한 후 다시 시도하세요.',
      );
    if (code === 'limited')
      return tr(
        'Too many requests. Retry in a minute.',
        '요청이 너무 많습니다. 1분 후 시도하세요.',
      );
    if (code === 'unverified') {
      const text = tr(
        'The change was sent, but the saved state could not be confirmed. Refresh before trying again.',
        '변경을 보냈지만 저장된 상태를 확인하지 못했습니다. 다시 시도하기 전에 새로고침하세요.',
      );
      const cause = error instanceof Error ? error.cause : undefined;
      return cause ? `${failureText(cause)} ${text}` : text;
    }
    if (code === 'old-server')
      return tr(
        'The server runs an older version than this page, and its rankings cannot be edited safely here. Nothing was changed. Update the server, then refresh.',
        '서버가 이 화면보다 이전 버전이라 여기에서 순위를 안전하게 편집할 수 없습니다. 변경된 내용은 없습니다. 서버를 업데이트한 후 새로고침하세요.',
      );
    if (code === 'model-conflict')
      return tr(
        'Someone else changed the same settings. Compare the values, then keep yours or discard them.',
        '다른 사용자가 같은 설정을 변경했습니다. 값을 비교한 후 내 값을 유지하거나 취소하세요.',
      );
    if (code === 'model-removed')
      return tr(
        'This model was removed by someone else. Nothing was saved.',
        '다른 사용자가 이 모델을 제거했습니다. 저장한 내용이 없습니다.',
      );
    if (code === 'not-found')
      return tr(
        'Not found. It may have been removed; refresh the page.',
        '찾을 수 없습니다. 삭제되었을 수 있으니 새로고침하세요.',
      );
    return tr(
      'Something went wrong. Refresh and try again.',
      '문제가 발생했습니다. 새로고침한 후 다시 시도하세요.',
    );
  }

  async function request(
    path: string,
    body?: unknown,
    signal: AbortSignal = lifecycle.signal,
  ): Promise<unknown> {
    if (path === 'registered-models') {
      let first: Record<string, unknown> | undefined;
      const data: unknown[] = [];
      const cursors = new Set<string>();
      let after = '';
      do {
        const page = obj(
          await request(
            `registered-models?pageSize=100${after ? `&after=${encodeURIComponent(after)}` : ''}`,
            undefined,
            signal,
          ),
        );
        if (!page || !Array.isArray(page.data) || page.data.length > 100)
          throw new Error('unavailable');
        first ??= page;
        data.push(...page.data);
        if (data.length > 8192) throw new Error('unavailable');
        if (page.next === undefined) return { ...first, data };
        if (
          typeof page.next !== 'string' ||
          !isId(page.next) ||
          cursors.has(page.next) ||
          page.data.length === 0
        )
          throw new Error('unavailable');
        after = page.next;
        cursors.add(after);
      } while (alive);
      throw new Error('disposed');
    }
    const response = await env.request(
      `/management/v1/${path}`,
      body === undefined ? undefined : { method: 'POST', body, signal },
    );
    if (!alive) throw new Error('disposed');
    if (response.status === 401) {
      dispose();
      root.replaceChildren();
      env.unauthorized();
      throw new Error('disposed');
    }
    if (response.ok) return response.json();
    // Only reviewed text for closed codes is rendered, never a server or upstream message.
    const payload = obj(await response.json().catch(() => undefined));
    const reason = str(payload?.reason);
    if (
      /^(?:discovery|account|management)_[a-z_]+$|^(?:final_provider_required|model_limit_reached|model_in_router|model_modality_unsupported|model_revision_conflict|router_payload_too_large)$/u.test(
        reason,
      )
    )
      throw new Error(
        `reason:${reason}`,
        reason === 'model_revision_conflict' && payload?.current !== undefined
          ? { cause: { current: payload.current } }
          : undefined,
      );
    const codes: Record<number, string> = {
      400: 'invalid',
      403: 'denied',
      404: 'not-found',
      409: 'conflict',
      429: 'limited',
    };
    throw new Error(codes[response.status] ?? 'unavailable');
  }
  /*
   * Reload validation. Each parser checks every field this panel relies on, with the limits of
   * contracts/self-service-models.md, and throws on the first bad row. Callers publish only after
   * all parts have passed, so a malformed answer never replaces the last valid state.
   */
  const filled = (value: unknown): value is string => typeof value === 'string' && value !== '';
  const optional = (value: unknown) => value === undefined || filled(value);
  const inside = (value: unknown, min: number, max: number) =>
    Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
  const isId = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+:/@-]{0,255}$/u.test(value);
  const isPath = (value: unknown) =>
    typeof value === 'string' && /^(?:\/[A-Za-z0-9_-]+)*$/u.test(value);
  const isRevision = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);
  function rowsFrom(
    value: unknown,
    key: string,
    valid: (row: Record<string, unknown>) => boolean,
  ): Record<string, unknown>[] {
    if (!Array.isArray(value)) throw new Error('unavailable');
    const seen = new Set<unknown>();
    return value.map((entry) => {
      const row = obj(entry);
      if (!row || !filled(row[key]) || seen.has(row[key]) || !valid(row))
        throw new Error('unavailable');
      seen.add(row[key]);
      return row;
    });
  }
  const isStringList = (value: unknown) =>
    value === undefined ||
    (Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry !== ''));
  const isPurpose = (value: unknown): value is RouterPurpose =>
    typeof value === 'string' && purposeSet.has(value);
  const isNullableNonNegativeInt = (value: unknown) =>
    value === null || value === undefined || inside(value, 0, Number.MAX_SAFE_INTEGER);
  const isValidHealth = (value: unknown) => {
    const health = obj(value);
    if (!health || Object.keys(health).length !== 5) return false;
    return (
      typeof health.status === 'string' &&
      healthStatusSet.has(health.status) &&
      (health.cooldownUntilMs === null ||
        inside(health.cooldownUntilMs, 0, Number.MAX_SAFE_INTEGER)) &&
      (health.lastCheckedAtMs === null ||
        inside(health.lastCheckedAtMs, 0, Number.MAX_SAFE_INTEGER)) &&
      (health.reasonCode === null ||
        (typeof health.reasonCode === 'string' && HEALTH_REASONS.has(health.reasonCode))) &&
      (health.httpStatus === null || inside(health.httpStatus, 100, 599))
    );
  };
  const isValidModelRow = (row: Record<string, unknown>) =>
    isId(row.id) &&
    filled(row.accountId) &&
    filled(row.upstreamModelId) &&
    optional(row.providerSlug) &&
    optional(row.displayName) &&
    isPath(row.basePath) &&
    typeof row.enabled === 'boolean' &&
    Array.isArray(row.capabilities) &&
    row.capabilities.length > 0 &&
    row.capabilities.every((entry) => entry === 'text' || entry === 'tools') &&
    inside(row.maxInputTokens, 1, 262144) &&
    inside(row.maxOutputTokens, 1, 32768) &&
    inside(row.timeoutMs, 500, 120000) &&
    typeof row.liabilityCeilingUsd === 'string' &&
    /^(?:0|[1-9]\d{0,2})(?:\.\d{1,8})?$/u.test(row.liabilityCeilingUsd) &&
    /[1-9]/u.test(row.liabilityCeilingUsd) &&
    (row.revision === undefined || isRevision(row.revision)) &&
    (row.modality === undefined ||
      (typeof row.modality === 'string' && modalitySet.has(row.modality))) &&
    optional(row.subModality) &&
    isStringList(row.inputModalities) &&
    isStringList(row.outputModalities) &&
    isStringList(row.supportedEndpoints) &&
    (row.purpose === undefined || isPurpose(row.purpose)) &&
    (row.healthModality === undefined ||
      (typeof row.healthModality === 'string' &&
        [
          'chat',
          'embeddings',
          'rerank',
          'image',
          'audio-stt',
          'audio-tts',
          'completion',
          'other',
          'unknown',
        ].includes(row.healthModality))) &&
    (row.chatOptIn === undefined || row.chatOptIn === true) &&
    (row.health === undefined || isValidHealth(row.health)) &&
    validExecution(row) &&
    (row.classificationSource === undefined ||
      row.classificationSource === 'provider' ||
      row.classificationSource === 'heuristic' ||
      row.classificationSource === 'unknown');
  function parseSingleModel(value: unknown): RegisteredModel | undefined {
    const row = obj(value);
    if (!row || !isValidModelRow(row)) return undefined;
    return row as unknown as RegisteredModel;
  }
  function parseModels(value: unknown): RegisteredModel[] {
    paintEmbeddingSection(obj(value)?.embeddings);
    return rowsFrom(obj(value)?.data, 'id', isValidModelRow) as unknown as RegisteredModel[];
  }
  function parseCatalog(value: unknown): Catalog['models'] {
    try {
      return rowsFrom(
        obj(value)?.data,
        'id',
        (row) =>
          (row.chat === undefined || typeof row.chat === 'boolean') &&
          (row.recommended === undefined || typeof row.recommended === 'boolean') &&
          (row.basePath === undefined || isPath(row.basePath)) &&
          (row.modality === undefined ||
            (typeof row.modality === 'string' && modalitySet.has(row.modality))) &&
          optional(row.subModality) &&
          isStringList(row.inputModalities) &&
          isStringList(row.outputModalities) &&
          isStringList(row.supportedEndpoints) &&
          (row.classificationSource === undefined ||
            row.classificationSource === 'provider' ||
            row.classificationSource === 'heuristic' ||
            row.classificationSource === 'unknown'),
      ).map((row) => {
        const modality: ModelModality =
          typeof row.modality === 'string' && modalitySet.has(row.modality)
            ? (row.modality as ModelModality)
            : row.chat === false
              ? 'unknown'
              : 'chat';
        const chat = row.chat === false ? false : modality === 'chat';
        return {
          id: str(row.id),
          ...(typeof row.recommended === 'boolean' ? { recommended: row.recommended } : {}),
          ...(typeof row.basePath === 'string' ? { basePath: row.basePath } : {}),
          chat,
          modality,
          ...(typeof row.subModality === 'string' ? { subModality: row.subModality } : {}),
          ...(Array.isArray(row.inputModalities)
            ? { inputModalities: row.inputModalities as string[] }
            : {}),
          ...(Array.isArray(row.outputModalities)
            ? { outputModalities: row.outputModalities as string[] }
            : {}),
          supportedEndpoints: Array.isArray(row.supportedEndpoints)
            ? (row.supportedEndpoints as string[])
            : chat
              ? ['/v1/chat/completions']
              : [],
          ...(row.classificationSource === 'provider' ||
          row.classificationSource === 'heuristic' ||
          row.classificationSource === 'unknown'
            ? { classificationSource: row.classificationSource }
            : {}),
        };
      });
    } catch {
      throw new Error('reason:discovery_response_invalid');
    }
  }
  const isRanked = (strategy: Strategy) => strategy === 'priority' || strategy === 'jev';
  function parseRouters(value: unknown): { generation: number; routers: Router[] } {
    const body = obj(value);
    if (!inside(body?.generation, 0, Number.MAX_SAFE_INTEGER)) throw new Error('unavailable');
    const rows = rowsFrom(
      body?.routers,
      'id',
      (row) =>
        isId(row.id) &&
        optional(row.displayName) &&
        typeof row.enabled === 'boolean' &&
        (row.purpose === undefined || isPurpose(row.purpose)) &&
        ['priority', 'weighted', 'latency', 'jev'].includes(str(row.strategy)) &&
        inside(row.maxAttempts, 1, 32) &&
        inside(row.totalTimeoutMs, 500, 120000) &&
        typeof row.sharePrompt === 'boolean' &&
        (row.unreadable === undefined || row.unreadable === true),
    );
    return {
      generation: Number(body?.generation),
      routers: rows.map((row) => {
        const candidates = rowsFrom(
          row.candidates,
          'modelId',
          (entry) =>
            isId(entry.modelId) && inside(entry.priority, 0, 8191) && inside(entry.weight, 1, 1000),
        );
        // Servers before this format had a switch on each entry. Saving without it would turn
        // switched-off models back on, so nothing from such a server is shown or saved.
        if (candidates.some((entry) => 'enabled' in entry)) {
          oldServer = true;
          throw new Error('old-server');
        }
        // A stored router can have lost every entry; it is shown empty so it can be repaired.
        if (candidates.length > 8192) throw new Error('unavailable');
        const router = {
          ...row,
          purpose: isPurpose(row.purpose) ? row.purpose : 'chat',
          candidates: candidates.map((entry) => ({
            modelId: str(entry.modelId),
            priority: Number(entry.priority),
            weight: Number(entry.weight),
          })),
        } as unknown as Router;
        // Show the order the server uses: numeric priority, keeping stored order within a tie.
        router.candidates.sort((a, b) => a.priority - b.priority);
        return router;
      }),
    };
  }
  function wire(list: readonly Router[]) {
    return list.map((router) => ({
      id: router.id,
      ...(router.displayName?.trim() ? { displayName: router.displayName.trim() } : {}),
      enabled: router.enabled,
      purpose: router.purpose,
      strategy: router.strategy,
      candidates: router.candidates.map((entry) => ({
        modelId: entry.modelId,
        priority: entry.priority,
        weight: entry.weight,
      })),
      maxAttempts: router.maxAttempts,
      totalTimeoutMs: router.totalTimeoutMs,
      sharePrompt: router.sharePrompt,
    }));
  }
  function acceptRouters(value: { generation: number; routers: Router[] }) {
    const previous = current?.id;
    routers = value.routers;
    generation = value.generation;
    saved = JSON.stringify(wire(routers));
    conflict = false;
    oldServer = false;
    current = routers.find((router) => router.id === previous) ?? routers[0];
  }
  const dirty = () => JSON.stringify(wire(routers)) !== saved;
  function parseAccounts(modelData: unknown, accountData: unknown): Account[] {
    const byId = (rows: Record<string, unknown>[]) =>
      new Map(rows.map((row) => [str(row.accountId), row]));
    const states = byId(
      rowsFrom(
        obj(modelData)?.accounts,
        'accountId',
        (row) =>
          (row.eligible === true || (row.eligible === false && filled(row.reason))) &&
          optional(row.notice) &&
          (row.basePath === undefined || isPath(row.basePath)),
      ),
    );
    // Undefined only for a reader without access to provider accounts.
    const details = byId(
      accountData === undefined
        ? []
        : rowsFrom(
            obj(accountData)?.data,
            'accountId',
            (row) =>
              filled(row.providerKind) &&
              filled(row.label) &&
              filled(row.origin) &&
              typeof row.enabled === 'boolean',
          ),
    );
    return [...new Set([...details.keys(), ...states.keys()])].map((id) => {
      const row = details.get(id);
      const state = states.get(id);
      const kind = str(row?.providerKind);
      const name = env.providerCatalog?.find((entry) => entry.kind === kind)?.name ?? '';
      const label = str(row?.label) || id;
      const host = str(row?.origin).replace(/^https:\/\//u, '');
      // Only an explicit server decision makes an account usable.
      const blocked =
        row?.enabled === false
          ? 'account_disabled'
          : state?.eligible === true
            ? ''
            : str(state?.reason) || 'unknown';
      return {
        id,
        kind,
        // Custom accounts are different providers, so each one is its own group.
        provider: kind === 'custom' || !name ? label : name,
        label,
        ...(host ? { host } : {}),
        ...(blocked ? { blocked } : {}),
        ...(str(state?.notice) ? { notice: str(state?.notice) } : {}),
        ...(typeof state?.basePath === 'string' ? { basePath: state.basePath } : {}),
      };
    });
  }
  const drafts = new Map<string, SettingsDraft>();
  let draftVersion = 0;
  const WRITABLE_MODEL_FIELDS: readonly (keyof RegisteredModel)[] = [
    'id',
    'accountId',
    'upstreamModelId',
    'providerSlug',
    'displayName',
    'basePath',
    'enabled',
    'capabilities',
    'maxInputTokens',
    'maxOutputTokens',
    'liabilityCeilingUsd',
    'timeoutMs',
  ];
  const fieldsOf = (...list: RegisteredModel[]) =>
    WRITABLE_MODEL_FIELDS.filter((key) => list.some((model) => model[key] !== undefined));
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(Array.isArray(a) ? [...a].sort() : a) ===
    JSON.stringify(Array.isArray(b) ? [...b].sort() : b);
  function draftOf(model: RegisteredModel): SettingsDraft {
    let entry = drafts.get(model.id);
    if (!entry) {
      entry = {
        version: ++draftVersion,
        base: structuredClone(model),
        draft: structuredClone(model),
        conflicts: new Set(),
        externalChanges: new Map(),
        revisionConflict: false,
        saving: false,
      };
      drafts.set(model.id, entry);
    }
    return entry;
  }
  function recomputeExternalChanges(entry: SettingsDraft) {
    entry.externalChanges.clear();
    const origin = entry.conflictBase;
    if (!origin) return;
    for (const key of fieldsOf(origin, entry.base)) {
      if (!same(origin[key], entry.base[key]) && !entry.conflicts.has(key))
        entry.externalChanges.set(key, {
          before: structuredClone(origin[key]),
          after: structuredClone(entry.base[key]),
        });
    }
  }
  function acceptModels(next: RegisteredModel[]) {
    models = next;
    modelsById = new Map(next.map((model) => [model.id, model]));
    for (const [id, entry] of [...drafts]) {
      const found = next.find((model) => model.id === id);
      if (!found) {
        drafts.delete(id);
        continue;
      }
      const { base, draft, conflicts } = entry;
      for (const key of fieldsOf(base, draft, found)) {
        if (same(draft[key], base[key]) || same(draft[key], found[key])) {
          conflicts.delete(key);
          if (found[key] === undefined) Reflect.deleteProperty(draft, key);
          else Reflect.set(draft, key, structuredClone(found[key]));
        } else if (entry.conflictBase && same(found[key], entry.conflictBase[key])) {
          conflicts.delete(key);
        } else if (!same(found[key], base[key])) conflicts.add(key);
      }
      if (
        found.accountId !== base.accountId &&
        expanded.delete(`settings:${base.accountId}\n${id}`)
      )
        expanded.add(`settings:${found.accountId}\n${id}`);
      entry.base = structuredClone(found);
      if (entry.conflictBase) recomputeExternalChanges(entry);
    }
  }
  function parseLimit(value: unknown): number | undefined {
    const reported = obj(value)?.limit;
    if (reported !== undefined && !inside(reported, 1, Number.MAX_SAFE_INTEGER))
      throw new Error('unavailable');
    return reported === undefined ? undefined : Number(reported);
  }
  async function readModels() {
    const data = await request('registered-models');
    const next = parseModels(data);
    limit = parseLimit(data);
    sharedMetadata = parseSharedMetadata(data);
    healthStorage = parseHealthStorage(data);
    acceptModels(next);
  }
  /**
   * Writes in order, then reads the saved state back even when a later write failed. Returns the
   * write failure next to the state that was read. Throws when that read failed: `models` is then
   * older than the action, so no caller may count or confirm anything from it.
   */
  async function attemptWrites(bodies: readonly unknown[]): Promise<unknown> {
    let failure: unknown;
    try {
      for (const body of bodies) await request('registered-models/write', body);
    } catch (error) {
      failure = error;
    }
    if (alive)
      await readModels().catch(() => {
        throw new Error('unverified', { cause: failure });
      });
    return failure;
  }
  function inBatches<T>(items: readonly T[], body: (part: T[]) => unknown) {
    const batches: unknown[] = [];
    for (let start = 0; start < items.length; start += 128)
      batches.push(body(items.slice(start, start + 128)));
    return batches;
  }
  async function readRouters() {
    return parseRouters(await request('router-models'));
  }
  async function pool<T>(items: readonly T[], size: number, run: (item: T) => Promise<void>) {
    const queue = [...items];
    await Promise.all(
      Array.from({ length: Math.min(size, queue.length) }, async () => {
        for (let item = queue.shift(); item !== undefined && alive; item = queue.shift())
          await run(item);
      }),
    );
  }
  let lane: Promise<void> = Promise.resolve();
  function act(task: () => Promise<void>, repaint: () => void) {
    writing++;
    repaint();
    lane = lane
      .then(task)
      .catch((error: unknown) => {
        report(failureText(error), 'bad');
      })
      .finally(() => {
        writing--;
        if (alive) repaint();
      });
    return lane;
  }
  function closeProbeDialog(restoreFocus = true) {
    const trigger = probeTarget?.trigger;
    probeTarget = undefined;
    probeRunning = false;
    if (restoreFocus && trigger) nextFocus = trigger;
    paintDialog();
    if (restoreFocus && alive && env.mode === 'models') paintModels();
  }
  function paintDialog() {
    if (!probeTarget) {
      paint(dialogRegion);
      return;
    }
    const target = probeTarget;
    const backdrop = el('div', 'mr-dialog-backdrop');
    const dialog = el('div', 'mr-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'mr-probe-dialog-title');
    const title = el('h3', 'mr-title', tr('Check model health?', '모델 상태를 확인할까요?'));
    title.setAttribute('id', 'mr-probe-dialog-title');
    dialog.append(
      title,
      el(
        'p',
        '',
        tr(
          `This sends one real test request to ${target.name} with a one-token response limit (max_tokens: 1). It may incur provider billing or consume quota such as requests per minute or per day.`,
          `${target.name}에 1토큰 응답 제한으로 실제 테스트 요청을 한 번 보냅니다. 공급자 과금이 발생하거나 분당·일일 요청 한도를 소모할 수 있습니다.`,
        ),
      ),
    );
    const actions = el('div', 'mr-actions');
    actions.append(
      button(
        'probe:cancel',
        tr('Cancel', '취소'),
        () => {
          if (!probeRunning) closeProbeDialog();
        },
        { className: 'mr-btn', disabled: probeRunning },
      ),
      button(
        'probe:confirm',
        probeRunning ? tr('Checking…', '확인 중…') : tr('Confirm check', '확인 후 확인'),
        () => runProbeCheck(),
        {
          className: 'mr-btn mr-btn-primary',
          write: true,
          disabled: probeRunning || !isRevision(target.revision),
        },
      ),
    );
    dialog.append(actions);
    dialog.addEventListener('keydown', (event) => {
      if (String(event.key ?? '') === 'Escape' && !probeRunning) closeProbeDialog();
    });
    backdrop.append(dialog);
    paint(dialogRegion, backdrop);
  }
  function openProbeDialog(row: ModelRow, model: RegisteredModel) {
    if (
      probeRunning ||
      writing > 0 ||
      typeof model.revision !== 'string' ||
      !isRevision(model.revision)
    )
      return;
    probeTarget = {
      id: model.id,
      name: rowName(row),
      revision: model.revision,
      trigger: `probe:${row.key}`,
    };
    nextFocus = 'probe:cancel';
    paintDialog();
  }
  function runProbeCheck() {
    if (probeRunning || !probeTarget) return;
    const target = probeTarget;
    probeRunning = true;
    paintDialog();
    void act(
      async () => {
        let failure: unknown;
        let result: Record<string, unknown> | undefined;
        try {
          result = obj(
            await request('registered-models/probe', {
              id: target.id,
              expectedRevision: target.revision,
              confirmBillingRisk: true,
            }),
          );
        } catch (error) {
          failure = error;
        }
        await readModels().catch((error: unknown) => {
          if (!failure) failure = new Error('unverified', { cause: error });
        });
        probeRunning = false;
        probeTarget = undefined;
        nextFocus = target.trigger;
        if (failure) throw failure;
        const outcome = obj(result?.outcome);
        const status = str(outcome?.status);
        const tone = status === 'ok' ? 'ok' : 'bad';
        report(
          status && healthStatusSet.has(status)
            ? tr(
                `Health check finished: ${healthLabel(status as HealthStatus)}`,
                `상태 확인 완료: ${healthLabel(status as HealthStatus)}`,
              )
            : tr('Health check finished.', '상태 확인을 완료했습니다.'),
          tone,
        );
      },
      () => {
        paintDialog();
        paintModels();
      },
    );
  }
  async function copyId(id: string) {
    try {
      if (!env.copy) throw new Error('unavailable');
      await env.copy(id);
      notify(tr(`Copied ${id}`, `${id} 복사됨`), 'ok');
    } catch {
      notify(tr(`Could not copy. The ID is ${id}`, `복사하지 못했습니다. ID: ${id}`), 'bad');
    }
  }

  function rankOf(router: Router, modelId: string) {
    return router.candidates.findIndex((entry) => entry.modelId === modelId) + 1;
  }
  const routerName = (router: Router) => router.displayName?.trim() || router.id;
  function newRouter(): Router {
    let n = 1;
    while (
      routers.some((router) => router.id === `router/custom-${n}`) ||
      models.some((model) => model.id === `router/custom-${n}`)
    )
      n++;
    return {
      id: `router/custom-${n}`,
      displayName: tr(`Router ${n}`, `라우터 ${n}`),
      enabled: true,
      purpose: 'chat',
      strategy: 'priority',
      candidates: [],
      maxAttempts: 32,
      totalTimeoutMs: 60000,
      sharePrompt: false,
    };
  }
  function addEntry(router: Router, modelId: string) {
    if (router.candidates.length >= 8192 || rankOf(router, modelId)) return;
    if (isRanked(router.strategy)) {
      let priority =
        router.candidates.reduce((max, entry) => Math.max(max, entry.priority), -1) + 1;
      if (priority > 8191) {
        const groups = [...new Set(router.candidates.map((entry) => entry.priority))].sort(
          (a, b) => a - b,
        );
        const compact = new Map(groups.map((value, index): [number, number] => [value, index]));
        for (const entry of router.candidates) entry.priority = compact.get(entry.priority) ?? 0;
        priority = groups.length;
      }
      router.candidates.push({ modelId, priority, weight: 1 });
      return;
    }
    router.candidates.push({
      modelId,
      // One shared group keeps weights and speed meaningful in unranked modes.
      priority: Math.max(0, ...router.candidates.map((entry) => entry.priority)),
      weight: 1,
    });
  }
  async function saveRouters() {
    if (oldServer) throw new Error('old-server');
    const intended = JSON.stringify(wire(routers));
    await request('router-models/save', {
      expectedGeneration: generation,
      routers: wire(routers),
    }).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'conflict') conflict = true;
      throw error;
    });
    // Success is reported only for the state another reader would now see.
    const next = await readRouters().catch(() => {
      throw new Error('unverified');
    });
    if (JSON.stringify(wire(next.routers)) !== intended) throw new Error('unverified');
    acceptRouters(next);
  }

  const regions = {
    summary: el('p', 'mr-sub'),
    issues: el('div'),
    modalityTabs: el('div', 'mr-tabs'),
    toolbar: el('div', 'mr-toolbar'),
    bulk: el('div'),
    groups: el('div', 'mr-groups'),
    empty: el('div'),
    more: el('div', 'mr-more'),
    tabs: el('div', 'mr-tabs'),
    card: el('div'),
    save: el('div'),
  };
  const tableSelection = el('p', 'mr-sub');
  tableSelection.setAttribute('role', 'status');
  tableSelection.setAttribute('aria-live', 'polite');
  const groupKey = (account: Account | undefined, accountId: string) =>
    !account ? 'missing' : account.kind === 'custom' ? `custom:${accountId}` : account.kind;
  function groupsInOrder() {
    const groups = new Map<string, { name: string; accounts: Account[] }>();
    for (const account of accounts) {
      const key = groupKey(account, account.id);
      const group = groups.get(key) ?? { name: account.provider, accounts: [] };
      group.accounts.push(account);
      groups.set(key, group);
    }
    if (models.some((model) => !accounts.some((account) => account.id === model.accountId)))
      groups.set('missing', { name: tr('Removed accounts', '삭제된 계정'), accounts: [] });
    return [...groups].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }
  function rowsOf(key: string): ModelRow[] {
    const rows: ModelRow[] = [];
    const seen = new Set<string>();
    const catalogIndex = new Map<string, Map<string, CatalogEntryDto>>();
    for (const account of accounts) {
      if (groupKey(account, account.id) !== key) continue;
      const entries = catalogs.get(account.id)?.models;
      if (entries?.length)
        catalogIndex.set(account.id, new Map(entries.map((entry) => [entry.id, entry])));
    }
    for (const model of models) {
      const account = accounts.find((entry) => entry.id === model.accountId);
      if (groupKey(account, model.accountId) !== key) continue;
      seen.add(`${model.accountId}\n${model.upstreamModelId}`);
      const discovered = catalogIndex.get(model.accountId)?.get(model.upstreamModelId);
      const modality: ModelModality =
        model.modality && modalitySet.has(model.modality)
          ? model.modality
          : (discovered?.modality ?? 'chat');
      const subModality = model.subModality ?? discovered?.subModality;
      const classificationSource = model.classificationSource ?? discovered?.classificationSource;
      const inputModalities = model.inputModalities ?? discovered?.inputModalities;
      const outputModalities = model.outputModalities ?? discovered?.outputModalities;
      rows.push({
        key: `${model.accountId}\n${model.id}`,
        account,
        accountId: model.accountId,
        upstreamId: model.upstreamModelId,
        chat: modality === 'chat',
        modality,
        ...(subModality ? { subModality } : {}),
        ...(classificationSource ? { classificationSource } : {}),
        ...(inputModalities ? { inputModalities } : {}),
        ...(outputModalities ? { outputModalities } : {}),
        model,
      });
    }
    for (const account of accounts) {
      if (groupKey(account, account.id) !== key) continue;
      for (const entry of catalogs.get(account.id)?.models ?? [])
        if (!seen.has(`${account.id}\n${entry.id}`))
          rows.push({
            key: `${account.id}\n${newModelId(account.id, entry.id)}`,
            account,
            accountId: account.id,
            upstreamId: entry.id,
            ...(entry.recommended === undefined ? {} : { recommended: entry.recommended }),
            ...(entry.basePath === undefined ? {} : { basePath: entry.basePath }),
            chat: entry.chat && entry.modality === 'chat',
            modality: entry.modality,
            ...(entry.subModality ? { subModality: entry.subModality } : {}),
            ...(entry.classificationSource
              ? { classificationSource: entry.classificationSource }
              : {}),
            ...(entry.inputModalities ? { inputModalities: entry.inputModalities } : {}),
            ...(entry.outputModalities ? { outputModalities: entry.outputModalities } : {}),
          });
    }
    // Rows that were on when the page loaded stay first; switching one never makes it jump.
    const first = (row: ModelRow) => (pinned.has(`${row.accountId}\n${row.upstreamId}`) ? 0 : 1);
    return rows.sort(
      (a, b) =>
        first(a) - first(b) || a.upstreamId.localeCompare(b.upstreamId, 'en', { numeric: true }),
    );
  }
  function matchesBaseFilters(row: ModelRow) {
    // Saved bindings, including disabled/legacy ones, are never hidden by discovery policy.
    if (!row.model && !showAllDiscovered && row.recommended === false) return false;
    const on = row.model?.enabled === true;
    if ((shown === 'on' && !on) || (shown === 'off' && on)) return false;
    if (providerFilter && groupKey(row.account, row.accountId) !== providerFilter) return false;
    const text =
      `${row.upstreamId} ${row.model?.id ?? ''} ${row.model?.displayName ?? ''} ${row.account?.provider ?? ''} ${row.account?.label ?? ''} ${row.accountId}`.toLowerCase();
    return search
      .toLowerCase()
      .split(/\s+/u)
      .every((word) => text.includes(word));
  }
  function matches(row: ModelRow) {
    if (row.modality !== modalityTab) return false;
    return matchesBaseFilters(row);
  }
  /** Stable alias derived from the binding, so a second activation finds the same model. */
  function newModelId(accountId: string, upstreamId: string) {
    return `model/${accountId}/${upstreamId.replace(/^@/u, '')}`.slice(0, 256);
  }
  const rowName = (row: ModelRow) => row.model?.displayName ?? row.upstreamId;
  function definition(row: ModelRow, providerSlug?: string) {
    return {
      id: newModelId(row.accountId, row.upstreamId),
      accountId: row.accountId,
      upstreamModelId: row.upstreamId,
      ...(providerSlug ? { providerSlug } : {}),
      ...(row.account?.basePath === undefined && row.basePath === undefined
        ? {}
        : { basePath: row.basePath ?? row.account?.basePath }),
    };
  }
  async function finalProviders(accountId: string, modelId: string): Promise<string[]> {
    return parseCatalog(
      await request('provider-accounts/discover-models', { accountId, modelId }),
    ).map(({ id }) => id);
  }
  /** Places left for new models; undefined when the server does not report its limit. */
  const places = () => (limit === undefined ? undefined : Math.max(0, limit - models.length));
  /** Turns rows on, reports the result and returns the IDs that the server confirmed. */
  async function turnOn(
    rows: readonly ModelRow[],
    providerSlug = '',
    allowUnclassified = false,
  ): Promise<string[]> {
    const canActivateRow = (row: ModelRow) =>
      !isHardBlocked(row.modality, row.classificationSource) &&
      (row.modality === 'chat' || allowUnclassified);
    const usable = rows.filter((row) => canActivateRow(row) && row.account && !row.account.blocked);
    const free = places();
    if (free !== undefined && usable.filter((row) => !row.model).length > free)
      throw new Error('reason:model_limit_reached');
    const pending: (ReturnType<typeof definition> | ReturnType<typeof wireModel>)[] = [];
    /** What the readback must show; an existing definition keeps its own path and provider. */
    const wanted: { id: string; [field: string]: unknown }[] = [];
    let unlisted = 0;
    let unknown = 0;
    let lookupFailure: unknown;
    await pool(usable, 4, async (row) => {
      if (row.model) {
        const { id, accountId, upstreamModelId } = row.model;
        wanted.push({ id, accountId, upstreamModelId });
        if (!row.model.enabled) pending.push(wireModel(row.model));
        return;
      }
      let slug = providerSlug;
      if (row.account?.kind === 'openrouter' && !slug) {
        // After "too many requests" every further lookup would be refused as well.
        if (lookupFailure instanceof Error && lookupFailure.message === 'limited') {
          unknown++;
          return;
        }
        try {
          slug = (await finalProviders(row.accountId, row.upstreamId))[0] ?? '';
        } catch (error) {
          if (rows.length === 1) throw error;
          if (!(lookupFailure instanceof Error && lookupFailure.message === 'limited'))
            lookupFailure = error;
          unknown++;
          return;
        }
        if (!slug) {
          unlisted++;
          return;
        }
      }
      const model = definition(row, slug);
      wanted.push({ ...model, providerSlug: slug || undefined });
      pending.push(model);
    });
    // Saved models need no place, so they go first and a full store still turns them on.
    const saved = new Map(models.map((model) => [model.id, model]));
    pending.sort((a, b) => Number(saved.has(b.id)) - Number(saved.has(a.id)));
    let failure = await attemptWrites(
      inBatches(pending, (part) => ({
        action: 'activate',
        models: part,
        ...(allowUnclassified ? { allowUnclassified: true } : {}),
      })),
    );
    const now = new Map(models.map((model) => [model.id, model]));
    const on = wanted.flatMap((want) => {
      const model = now.get(want.id);
      return model?.enabled &&
        Object.entries(want).every(([key, value]) => same(Reflect.get(model, key), value))
        ? [want.id]
        : [];
    });
    if (on.length < wanted.length) failure ??= new Error('unverified');
    if (rows.length === 1 && failure) throw failure;
    const left = rows.length - on.length;
    const next = on.length > 0;
    const only = rows.length === 1 ? rows[0] : undefined;
    if (only && on.length) {
      const slug = now.get(on[0] ?? '')?.providerSlug;
      const name = rowName(only);
      report(
        slug
          ? tr(`${name} is on, running on ${slug}.`, `${name} 켜짐. ${slug}에서 실행됩니다.`)
          : tr(`${name} is on.`, `${name} 켜짐.`),
        'ok',
        { next },
      );
    } else if (!left)
      report(
        tr(`${count(on.length)} models are on.`, `모델 ${count(on.length)}개를 켰습니다.`),
        'ok',
        { next },
      );
    else {
      const unsupportedModality = rows.filter((row) =>
        isHardBlocked(row.modality, row.classificationSource),
      ).length;
      const unconfirmedUnknown = allowUnclassified
        ? 0
        : rows.filter((row) => needsConfirm(row.modality, row.classificationSource)).length;
      const blocked = rows.filter(
        (row) => canActivateRow(row) && (!row.account || row.account.blocked),
      ).length;
      report(
        [
          tr(
            `${count(on.length)} of ${count(rows.length)} selected models are on. ${count(left)} were not turned on and stay selected.`,
            `선택한 모델 ${count(rows.length)}개 중 ${count(on.length)}개를 켰습니다. ${count(left)}개는 켜지 못했으며 선택된 상태로 남아 있습니다.`,
          ),
          ...(failure ? [failureText(failure)] : []),
          ...(unlisted
            ? [
                tr(
                  `${count(unlisted)} skipped: OpenRouter lists no provider for them.`,
                  `${count(unlisted)}개는 OpenRouter에 공급자가 없어 건너뛰었습니다.`,
                ),
              ]
            : []),
          ...(unknown
            ? [
                tr(
                  `The OpenRouter provider of ${count(unknown)} models could not be looked up. ${failureText(lookupFailure)}`,
                  `모델 ${count(unknown)}개는 OpenRouter 공급자를 조회하지 못했습니다. ${failureText(lookupFailure)}`,
                ),
              ]
            : []),
          ...(unsupportedModality
            ? [
                tr(
                  `${count(unsupportedModality)} skipped: non-chat models are not routable yet.`,
                  `${count(unsupportedModality)}개는 비채팅 모델이라 아직 라우팅할 수 없어 건너뛰었습니다.`,
                ),
              ]
            : []),
          ...(unconfirmedUnknown
            ? [
                tr(
                  `${count(unconfirmedUnknown)} skipped: unclassified models require explicit confirmation.`,
                  `${count(unconfirmedUnknown)}개는 미분류 모델이라 개별 확인이 필요해 건너뛰었습니다.`,
                ),
              ]
            : []),
          ...(blocked
            ? [
                tr(
                  `${count(blocked)} belong to an account that cannot be used now.`,
                  `${count(blocked)}개는 지금 사용할 수 없는 계정의 모델입니다.`,
                ),
              ]
            : []),
        ].join(' '),
        'bad',
        { next },
      );
    }
    return on;
  }
  async function turnOff(rows: readonly ModelRow[]) {
    const targets = rows.flatMap((row) => (row.model?.enabled ? [row.model] : []));
    let failure = await attemptWrites(
      inBatches(
        targets.map((model) => model.id),
        (ids) => ({ action: 'deactivate', ids }),
      ),
    );
    const now = new Map(models.map((model) => [model.id, model]));
    const off = targets.flatMap((target) => {
      const model = now.get(target.id);
      return model &&
        model.accountId === target.accountId &&
        model.upstreamModelId === target.upstreamModelId &&
        !model.enabled
        ? [target.id]
        : [];
    });
    if (off.length < targets.length) failure ??= new Error('unverified');
    if (rows.length === 1 && failure) throw failure;
    const inRouters = routers.filter((router) =>
      router.candidates.some((entry) => off.includes(entry.modelId)),
    ).length;
    const untouched = rows.length - targets.length;
    report(
      [
        failure
          ? tr(
              `${count(off.length)} of ${count(targets.length)} selected models are off. ${count(targets.length - off.length)} were not turned off and stay selected. ${failureText(failure)}`,
              `선택한 모델 ${count(targets.length)}개 중 ${count(off.length)}개를 껐습니다. ${count(targets.length - off.length)}개는 끄지 못했으며 선택된 상태로 남아 있습니다. ${failureText(failure)}`,
            )
          : off.length === 1 && rows.length === 1 && rows[0]
            ? tr(`${rowName(rows[0])} is off.`, `${rowName(rows[0])} 꺼짐.`)
            : tr(
                `${count(off.length)} ${off.length === 1 ? 'model is' : 'models are'} off.`,
                `모델 ${count(off.length)}개를 껐습니다.`,
              ),
        ...(inRouters
          ? [
              tr(
                `${inRouters === 1 ? '1 router keeps its place but skips it' : `${inRouters} routers keep their places but skip them`}.`,
                `라우터 ${inRouters}개에서 순위는 유지되지만 건너뜁니다.`,
              ),
            ]
          : []),
        ...(untouched
          ? [
              tr(
                `${count(untouched)} selected models were not on and stay selected.`,
                `이미 꺼져 있던 ${count(untouched)}개는 선택된 상태로 남아 있습니다.`,
              ),
            ]
          : []),
      ].join(' '),
      failure ? 'bad' : 'ok',
    );
    return off;
  }
  /** Splits rows into what may be removed and what a router still uses. */
  function removalPlan(rows: readonly ModelRow[]) {
    const names = new Map<string, string[]>();
    for (const router of routers)
      for (const { modelId } of router.candidates)
        names.set(modelId, [...(names.get(modelId) ?? []), routerName(router)]);
    const stored = rows.filter((row) => row.model);
    const removable = stored.filter((row) => !names.has(row.model?.id ?? ''));
    const used = stored.flatMap((row) => {
      const list = names.get(row.model?.id ?? '');
      return list ? [`${rowName(row)} (${list.join(', ')})`] : [];
    });
    // A model typed in by hand has no row to turn on again once its definition is gone.
    const unlisted = removable.filter(
      (row) => !catalogs.get(row.accountId)?.models.some(({ id }) => id === row.upstreamId),
    ).length;
    return { removable, used, unlisted, unsaved: rows.length - stored.length };
  }
  const usedText = (used: number) =>
    tr(
      `${count(used)} ${used === 1 ? 'model stays' : 'models stay'}: used in a router. Take ${used === 1 ? 'it' : 'them'} out of the ranking first.`,
      `${count(used)}개는 라우터에서 사용 중이라 제거하지 않습니다. 먼저 순위에서 빼세요.`,
    );
  /**
   * Removes saved definitions for good and returns the IDs that are confirmed gone. The result
   * also names models of the original selection that stay because a router uses them.
   */
  async function removeModels(
    rows: readonly ModelRow[],
    selection: readonly ModelRow[] = rows,
  ): Promise<string[]> {
    const targets = rows.flatMap((row) => (row.model ? [row.model.id] : []));
    let failure = targets.length
      ? await attemptWrites(inBatches(targets, (ids) => ({ action: 'remove', ids })))
      : undefined;
    // The refusal means that the rankings changed; read them, so the routers can be named.
    if (failure instanceof Error && failure.message === 'reason:model_in_router')
      await readRouters().then(acceptRouters, () => {});
    const now = new Set(models.map((model) => model.id));
    const gone = targets.filter((id) => !now.has(id));
    if (gone.length < targets.length) failure ??= new Error('unverified');
    const { used } = removalPlan(selection.filter((row) => row.model && now.has(row.model.id)));
    const saved =
      limit === undefined
        ? ''
        : tr(
            ` ${count(models.length)} of ${count(limit)} saved.`,
            ` ${count(limit)}개 중 ${count(models.length)}개 저장됨.`,
          );
    report(
      [
        failure
          ? tr(
              `${count(gone.length)} of ${count(targets.length)} models were removed.${saved} The others are unchanged. ${failureText(failure)}`,
              `모델 ${count(targets.length)}개 중 ${count(gone.length)}개를 제거했습니다.${saved} 나머지는 그대로입니다. ${failureText(failure)}`,
            )
          : tr(
              `${gone.length === 1 ? 'Model removed.' : `${count(gone.length)} models removed.`}${saved}`,
              `모델 ${count(gone.length)}개를 제거했습니다.${saved}`,
            ),
        ...(used.length ? [usedText(used.length)] : []),
      ].join(' '),
      failure ? 'bad' : 'ok',
      { used },
    );
    return gone;
  }
  const slugOptions = new Map<string, string[]>();
  async function saveSettings(id: string) {
    // Compare with the record as it is now, not as it was when the form was opened.
    await readModels();
    const entry = drafts.get(id);
    if (!entry) throw new Error('model-removed');
    if (entry.conflicts.size || entry.revisionConflict) throw new Error('model-conflict');
    const beforeBase = structuredClone(entry.base);
    const intended = structuredClone(entry.draft);
    if (intended.displayName) intended.displayName = intended.displayName.trim();
    const payload = {
      action: 'update' as const,
      ...(beforeBase.revision !== undefined ? { expectedRevision: beforeBase.revision } : {}),
      model: wireModel(intended),
    };
    try {
      await request('registered-models/write', payload);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'reason:model_revision_conflict' || code === 'conflict') {
        const parsedCurrent = parseSingleModel(
          obj(error instanceof Error ? error.cause : undefined)?.current,
        );
        const refreshed = await readModels()
          .then(() => true)
          .catch(() => false);
        if (!refreshed && parsedCurrent && parsedCurrent.id === id)
          acceptModels(models.map((model) => (model.id === id ? parsedCurrent : model)));
        const after = drafts.get(id);
        if (!after) throw new Error('model-removed');
        after.conflictBase ??= beforeBase;
        after.revisionConflict = true;
        recomputeExternalChanges(after);
        throw new Error('reason:model_revision_conflict');
      }
      if (code === 'not-found') {
        await readModels().catch(() => {});
        throw new Error('model-removed');
      }
      if (alive)
        await readModels().catch(() => {
          throw new Error('unverified', { cause: error });
        });
      throw error;
    }
    if (alive)
      await readModels().catch(() => {
        throw new Error('unverified');
      });
    const found = models.find((model) => model.id === id);
    if (!found || !fieldsOf(found, intended).every((key) => same(found[key], intended[key])))
      throw new Error('unverified');
    drafts.delete(id);
    expanded.delete(`settings:${found.accountId}\n${id}`);
    report(tr('Model settings saved.', '모델 설정을 저장했습니다.'), 'ok');
  }
  const evidenceNumber = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  function evidenceFormFor(id: string) {
    let form = evidenceForms.get(id);
    if (!form) {
      form = {
        sourceId: 'reviewed',
        revision: 'v1',
        inputRate: '0',
        outputRate: '0',
        task: 'chat',
        tier: 'mid',
      };
      evidenceForms.set(id, form);
    }
    return form;
  }
  function startEvidenceLoad(id: string, repaint: () => void) {
    if (evidenceLoads.has(id)) return;
    evidenceLoads.set(id, { state: 'loading' });
    void request(`registered-models/evidence?modelId=${encodeURIComponent(id)}`)
      .then((v) => {
        if (alive) evidenceLoads.set(id, { state: 'ready', data: obj(v) ?? {} });
      })
      .catch(() => {
        if (alive) evidenceLoads.set(id, { state: 'error' });
      })
      .finally(() => {
        if (alive) repaint();
      });
  }
  async function writeEvidence(
    id: string,
    action: 'import' | 'clear',
    dryRun: boolean,
    repaint: () => void,
  ) {
    if (evidenceWriting.has(id)) return;
    const loaded = evidenceLoads.get(id);
    const etag = str(loaded?.state === 'ready' ? loaded.data.etag : undefined);
    if (!etag) return;
    const f = evidenceFormFor(id);
    const now = Date.now();
    const sourceId = f.sourceId.trim() || 'reviewed';
    const revision = f.revision.trim() || 'v1';
    const body: Record<string, unknown> =
      action === 'import'
        ? {
            modelId: id,
            expectedEtag: etag,
            dryRun,
            action,
            reviewed: true,
            price: {
              sourceId,
              revision,
              inputRate: f.inputRate.trim() || '0',
              outputRate: f.outputRate.trim() || '0',
              observedAtMs: now,
              expiresAtMs: now + 3_600_000,
            },
            benchmarks: [
              {
                sourceId,
                revision,
                task: f.task,
                tier: f.tier,
                reviewedAtMs: now,
                expiresAtMs: now + 86_400_000,
              },
            ],
          }
        : {
            modelId: id,
            expectedEtag: etag,
            dryRun,
            action,
            price: true,
            tasks: ['chat', 'code', 'vision', 'reasoning'],
          };
    evidenceWriting.add(id);
    try {
      const result = obj(await request('registered-models/evidence/write', body)) ?? {};
      if (dryRun) evidencePreviews.set(id, { action, etag, data: result });
      else {
        evidencePreviews.delete(id);
        await readModels();
      }
    } catch {
      evidencePreviews.delete(id);
    } finally {
      evidenceWriting.delete(id);
      evidenceLoads.delete(id);
      startEvidenceLoad(id, repaint);
    }
    if (alive) repaint();
  }
  function evidenceSection(model: RegisteredModel, repaint: () => void): PanelNode {
    const box = el('div', 'mr-evidence');
    box.setAttribute('data-field', `model-evidence:${model.id}`);
    box.append(
      el('h4', 'mr-group-title', tr('Reviewed rates and benchmarks', '검토된 요금 및 벤치마크')),
    );
    const load = evidenceLoads.get(model.id);
    if (!load || load.state !== 'ready') {
      if (!load) startEvidenceLoad(model.id, repaint);
      box.append(
        el(
          'p',
          load?.state === 'error' ? 'mr-callout' : 'mr-hint',
          load?.state === 'error'
            ? tr('Evidence unavailable.', '근거 없음')
            : tr('Loading…', '로딩'),
        ),
      );
      return box;
    }
    const data = load.data;
    const price = obj(data.price);
    const availability = obj(data.availability);
    const benchmarks = Array.isArray(data.benchmarks) ? data.benchmarks : [];
    const summary = price
      ? `source ${str(price.sourceId) || '-'} expiry ${formatTimestamp(evidenceNumber(price.expiresAtMs))}`
      : `price ${str(availability?.prices) || 'unk'}`;
    box.append(
      el(
        'p',
        'mr-meta',
        tr(
          `Capability ${model.capabilities.join(',')} · ${summary}`,
          `기능 ${model.capabilities.join(',')} · ${summary}`,
        ),
      ),
      el('pre', 'mr-meta mono', JSON.stringify({ availability, price, benchmarks })),
    );
    const form = evidenceFormFor(model.id);
    const disabled = !env.canWrite || evidenceWriting.has(model.id);
    const grid = el('div', 'mr-grid');
    for (const [key, label, id] of [
      ['sourceId', 'Source', 'evidence-source'],
      ['revision', 'Revision', 'evidence-revision'],
      ['inputRate', 'Input USD/M', 'evidence-input'],
      ['outputRate', 'Output USD/M', 'evidence-output'],
      ['task', tr('Task', '작업'), 'evidence-task'],
      ['tier', tr('Tier', '등급'), 'evidence-tier'],
    ] as const)
      grid.append(
        field(
          `${id}:${model.id}`,
          label,
          form[key],
          (v) => {
            form[key] = v;
            evidencePreviews.delete(model.id);
          },
          { disabled, write: false },
        ),
      );
    const controls = el('div', 'mr-actions');
    controls.append(
      button(
        `evidence-preview-import:${model.id}`,
        tr('Preview import', '가져오기 미리보기'),
        () => {
          void writeEvidence(model.id, 'import', true, repaint);
        },
        { className: 'mr-btn mr-btn-small', write: true, disabled },
      ),
      button(
        `evidence-preview-clear:${model.id}`,
        tr('Preview clear', '삭제 미리보기'),
        () => {
          void writeEvidence(model.id, 'clear', true, repaint);
        },
        { className: 'mr-btn mr-btn-small', write: true, disabled },
      ),
    );
    const preview = evidencePreviews.get(model.id);
    if (preview)
      controls.append(
        button(
          `evidence-${preview.action}:${model.id}`,
          preview.action === 'import'
            ? tr('Confirm import', '가져오기')
            : tr('Confirm clear', '삭제'),
          () => {
            void writeEvidence(model.id, preview.action, false, repaint);
          },
          { className: 'mr-btn mr-btn-primary mr-btn-small', write: true, disabled },
        ),
      );
    box.append(grid, controls);
    return box;
  }
  function loadSignals(routerId: string, repaint: () => void) {
    if (signalsLoads.has(routerId)) return;
    signalsLoads.set(routerId, { state: 'loading' });
    void request(`routing/traces?alias=${encodeURIComponent(routerId)}&limit=10`)
      .then((value) => {
        if (!alive) return;
        const body = obj(value);
        const data = Array.isArray(body?.data)
          ? body.data.map(obj).filter((row): row is Record<string, unknown> => row !== undefined)
          : [];
        signalsLoads.set(routerId, {
          state: 'ready',
          data,
          coverage: str(body?.coverage) || 'process-local',
        });
      })
      .catch(() => {
        if (alive) signalsLoads.set(routerId, { state: 'error' });
      })
      .finally(() => {
        if (alive) repaint();
      });
  }
  function signalsSection(routerId: string, repaint: () => void): PanelNode[] {
    const load = signalsLoads.get(routerId);
    if (!load || load.state !== 'ready') {
      if (!load) loadSignals(routerId, repaint);
      return [
        el(
          'p',
          load?.state === 'error' ? 'mr-callout' : 'mr-hint',
          load?.state === 'error'
            ? tr('Traces unavailable.', '추적 없음.')
            : tr('Loading…', '로딩'),
        ),
      ];
    }
    return [
      el(
        'p',
        'mr-hint',
        tr(
          `process-local ${load.coverage}; rows stripped without config read`,
          `프로세스 로컬 ${load.coverage}; 설정 읽기 없으면 행 제거`,
        ),
      ),
      el('pre', 'mr-meta mono', JSON.stringify(load.data)),
    ];
  }
  function settings(row: ModelRow, model: RegisteredModel, repaint: () => void) {
    const entry = draftOf(model);
    const { draft, base, conflicts, externalChanges, revisionConflict, saving: disabled } = entry;
    const formKey = `${entry.version}:${row.key}`;
    const labels: Record<string, string> = {
      displayName: tr('Display name', '표시 이름'),
      enabled: tr('Enabled', '활성화'),
      maxInputTokens: tr('Most input tokens', '최대 입력 토큰'),
      maxOutputTokens: tr('Most output tokens', '최대 출력 토큰'),
      timeoutMs: tr('Timeout (ms)', '시간 제한(ms)'),
      liabilityCeilingUsd: tr('Cost reserved per attempt (USD)', '시도당 예약 비용(USD)'),
      basePath: tr('API path', 'API 경로'),
      providerSlug: tr('Runs on (OpenRouter provider)', '실행 공급자(OpenRouter)'),
      capabilities: tr('Allow tool requests', '도구 요청 허용'),
    };
    const labelOf = (key: string) => labels[key] ?? key;
    const box = el('div', 'mr-settings');
    const id = el('div', 'mr-id');
    id.append(
      el('span', 'mr-hint', tr('Model ID for API calls', 'API 호출용 모델 ID')),
      el('code', 'mr-code', model.id),
      button(`copy:${row.key}`, tr('Copy', '복사'), () => void copyId(model.id), {
        className: 'mr-btn mr-btn-small',
      }),
    );
    const grid = el('div', 'mr-grid');
    const number = (key: 'maxInputTokens' | 'maxOutputTokens' | 'timeoutMs', max: number) =>
      field(
        `${key}:${formKey}`,
        labelOf(key),
        Number.isFinite(draft[key]) ? String(draft[key]) : '',
        (value) => {
          draft[key] = value.trim() ? Number(value) : Number.NaN;
        },
        { type: 'number', min: key === 'timeoutMs' ? 500 : 1, max, disabled },
      );
    grid.append(
      field(
        `name:${formKey}`,
        labelOf('displayName'),
        draft.displayName ?? '',
        (value) => {
          if (value.trim()) draft.displayName = value;
          else delete draft.displayName;
        },
        { disabled },
      ),
      number('maxInputTokens', 262144),
      number('maxOutputTokens', 32768),
      number('timeoutMs', 120000),
      field(
        `ceiling:${formKey}`,
        labelOf('liabilityCeilingUsd'),
        draft.liabilityCeilingUsd,
        (value) => {
          draft.liabilityCeilingUsd = value.trim();
        },
        {
          disabled,
          hint: tr('A safety limit, not a price.', '가격이 아닌 안전 한도입니다.'),
        },
      ),
    );
    if (row.account?.basePath !== undefined)
      grid.append(
        field(
          `path:${formKey}`,
          labelOf('basePath'),
          draft.basePath,
          (value) => {
            draft.basePath = value.trim();
          },
          {
            disabled,
            hint: tr(
              `Usually ${row.account.basePath} for this provider.`,
              `이 공급자의 기본값은 ${row.account.basePath}입니다.`,
            ),
          },
        ),
      );
    if (row.account?.kind === 'openrouter') {
      const options = slugOptions.get(model.id);
      const known = [
        ...new Set([...(draft.providerSlug ? [draft.providerSlug] : []), ...(options ?? [])]),
      ];
      grid.append(
        choose(
          `slug:${formKey}`,
          labelOf('providerSlug'),
          draft.providerSlug ?? '',
          known.map((value) => ({ value, label: value })),
          (value) => {
            draft.providerSlug = value;
          },
          true,
          disabled,
        ),
      );
      if (!options && env.canWrite && !row.account.blocked) {
        slugOptions.set(model.id, []);
        void finalProviders(row.accountId, model.upstreamModelId)
          .then((slugs) => {
            slugOptions.set(model.id, slugs);
            if (alive) repaint();
          })
          .catch(() => slugOptions.delete(model.id));
      }
    }
    const tools = checkbox(
      `tools:${formKey}`,
      labelOf('capabilities'),
      draft.capabilities.includes('tools'),
      (on) => {
        draft.capabilities = on ? ['text', 'tools'] : ['text'];
      },
      disabled,
    );
    tools.append(el('span', '', labelOf('capabilities')));
    const actions = el('div', 'mr-actions');
    const confirming = expanded.has(`remove:${row.key}`);
    actions.append(
      button(
        `save:${row.key}`,
        tr('Save settings', '설정 저장'),
        () => {
          entry.saving = true;
          void act(
            () =>
              saveSettings(model.id).finally(() => {
                entry.saving = false;
              }),
            paintModels,
          );
        },
        {
          className: 'mr-btn mr-btn-primary',
          write: true,
          disabled: writing > 0 || conflicts.size > 0 || revisionConflict,
        },
      ),
      button(
        `discard:${row.key}`,
        tr('Discard edits', '편집 취소'),
        () => {
          drafts.delete(model.id);
          repaint();
        },
        { write: true, disabled: writing > 0 },
      ),
      button(
        `remove:${row.key}`,
        confirming
          ? tr('Confirm: remove this model and its settings', '확인: 이 모델과 설정 제거')
          : tr('Remove', '제거'),
        () => {
          if (!confirming) {
            expanded.add(`remove:${row.key}`);
            repaint();
            return;
          }
          void act(async () => {
            acceptRouters(await readRouters());
            const { used } = removalPlan([row]);
            if (used.length) report(usedText(1), 'bad', { used });
            else await removeModels([row]);
          }, repaint);
          expanded.delete(`remove:${row.key}`);
        },
        { className: 'mr-btn mr-btn-danger', write: true, disabled: writing > 0 },
      ),
    );
    box.append(
      id,
      grid,
      tools,
      el(
        'p',
        'mr-hint',
        tr(
          'Operator allowance for tool requests. Provider support is separate.',
          '운영자가 도구 요청을 허용하는 설정입니다. 공급자의 지원 여부와는 별개입니다.',
        ),
      ),
    );
    if (conflicts.size || revisionConflict) {
      const shownValue = (value: unknown) =>
        value === undefined || Number.isNaN(value)
          ? tr('empty', '비어 있음')
          : typeof value === 'boolean'
            ? value
              ? tr('on', '켜짐')
              : tr('off', '꺼짐')
            : Array.isArray(value)
              ? value.includes('tools')
                ? tr('yes', '예')
                : tr('no', '아니요')
              : String(value);
      const warning = el('div', 'mr-callout');
      const list = el('ul');
      let listCount = 0;
      for (const key of conflicts) {
        const theirs = shownValue(Reflect.get(base, key));
        const mine = shownValue(Reflect.get(draft, key));
        list.append(
          el(
            'li',
            '',
            tr(
              `${labelOf(key)}: saved ${theirs}, yours ${mine}`,
              `${labelOf(key)}: 저장된 값 ${theirs}, 내 값 ${mine}`,
            ),
          ),
        );
        listCount++;
      }
      for (const [key, diff] of externalChanges) {
        if (conflicts.has(key)) continue;
        const theirs = shownValue(diff.after);
        const prev = shownValue(diff.before);
        list.append(
          el(
            'li',
            '',
            tr(
              `${labelOf(key)}: saved ${theirs} (was ${prev})`,
              `${labelOf(key)}: 저장된 값 ${theirs} (이전: ${prev})`,
            ),
          ),
        );
        listCount++;
      }
      warning.append(
        el('strong', '', tr('Changed by someone else', '다른 사용자가 변경함')),
        ...(revisionConflict
          ? [
              el(
                'p',
                'mr-hint',
                tr(
                  'Another administrator saved changes before your update completed. Your edits were kept below.',
                  '저장이 완료되기 전에 다른 관리자가 변경을 저장했습니다. 편집한 내용은 아래에 유지되어 있습니다.',
                ),
              ),
            ]
          : []),
        ...(listCount ? [list] : []),
        button(
          `keep:${row.key}`,
          tr('Keep my values', '내 값 유지'),
          () => {
            conflicts.clear();
            externalChanges.clear();
            delete entry.conflictBase;
            entry.revisionConflict = false;
            nextFocus = `save:${row.key}`;
            repaint();
          },
          { className: 'mr-btn mr-btn-small', write: true, disabled: writing > 0 },
        ),
      );
      box.append(warning);
    }
    box.append(actions, evidenceSection(model, repaint));
    return box;
  }
  function modelRow(row: ModelRow, showAccount: boolean, repaint: () => void) {
    const line = el('tr', 'mr-model-row');
    line.setAttribute('data-state', selected.has(row.key) ? 'selected' : '');
    const name = rowName(row);
    const on = row.model?.enabled === true;
    const blocked = row.account ? row.account.blocked : 'account_disabled';
    const select = checkbox(
      `select:${row.key}`,
      tr(`Select ${name}`, `${name} 선택`),
      selected.has(row.key),
      (checked) => {
        if (checked) selected.set(row.key, row);
        else selected.delete(row.key);
        line.setAttribute('data-state', checked ? 'selected' : '');
        paintBulk();
        paintTableSelection();
      },
      !row.chat && !row.model,
    );
    const main = el('td', 'mr-model-name');
    main.append(el('span', 'mr-name', name));
    const execution = row.model
      ? executionFor(row.model)
      : executionOf(row.modality, row.classificationSource, false);
    main.append(
      el(
        'span',
        'mr-meta',
        capabilityText(row.modality, row.classificationSource, row.subModality),
      ),
    );
    if (row.inputModalities?.length)
      main.append(
        el(
          'span',
          'mr-meta',
          tr(
            `Inputs: ${row.inputModalities.join(', ')}`,
            `입력: ${row.inputModalities.join(', ')}`,
          ),
        ),
      );
    if (row.outputModalities?.length)
      main.append(
        el(
          'span',
          'mr-meta',
          tr(
            `Outputs: ${row.outputModalities.join(', ')}`,
            `출력: ${row.outputModalities.join(', ')}`,
          ),
        ),
      );
    main.append(
      el(
        'span',
        'mr-meta',
        execution.liveEndpoint
          ? tr('Live API: Chat completions', '실행 API: 채팅 완성')
          : tr('Live API: unavailable', '실행 API: 미지원'),
      ),
    );
    main.append(
      el(
        'span',
        'mr-meta',
        on ? tr('Activation: on', '활성화: 켜짐') : tr('Activation: off', '활성화: 꺼짐'),
      ),
    );
    main.append(
      el(
        'span',
        'mr-meta',
        execution.routingEligibility === 'eligible'
          ? tr(
              'Routing: eligible after account and access checks',
              '라우팅: 계정 및 접근 확인 후 사용 가능',
            )
          : execution.routingEligibility === 'model_disabled'
            ? tr('Routing: model is off', '라우팅: 모델이 꺼져 있음')
            : tr('Routing: unsupported modality', '라우팅: 미지원 모달리티'),
      ),
    );
    const meta = [
      ...(row.model?.displayName ? [row.upstreamId] : []),
      ...(showAccount && row.account ? [row.account.label] : []),
      ...(row.model?.providerSlug
        ? [tr(`runs on ${row.model.providerSlug}`, `${row.model.providerSlug}에서 실행`)]
        : []),
    ];
    if (meta.length) main.append(el('span', 'mr-meta', meta.join(' · ')));
    const rowHardBlocked = isHardBlocked(row.modality, row.classificationSource);
    const rowNeedsConfirm = needsConfirm(row.modality, row.classificationSource);
    const healthWritable = healthStorage !== 'missing' && healthStorage !== 'unavailable';
    const hasRevision = typeof row.model?.revision === 'string' && isRevision(row.model.revision);
    if (rowHardBlocked) {
      main.append(
        el(
          'span',
          'mr-meta mr-meta-warn',
          tr(
            'Chat execution is unavailable for this modality. Enable and add controls are disabled.',
            '이 모달리티는 채팅 실행을 지원하지 않아 활성화 및 추가를 사용할 수 없습니다.',
          ),
        ),
      );
    }
    const health = row.model?.health;
    if (row.model && healthWritable) {
      const status: HealthStatus =
        health && healthStatusSet.has(health.status) ? health.status : 'unverified';
      main.append(
        el(
          'span',
          'mr-meta',
          health?.cooldownUntilMs !== null && health?.cooldownUntilMs !== undefined
            ? tr(
                `Cooldown until ${formatTimestamp(health.cooldownUntilMs)}`,
                `쿨다운 만료 ${formatTimestamp(health.cooldownUntilMs)}`,
              )
            : tr('No active cooldown', '활성 쿨다운 없음'),
        ),
      );
    }
    const chips = el('span', 'mr-chips');
    if (row.model && healthWritable) {
      const status: HealthStatus =
        health && healthStatusSet.has(health.status) ? health.status : 'unverified';
      const badge = el(
        'span',
        `mr-chip mr-chip-health mr-chip-health-${status}`,
        healthLabel(status),
      );
      badge.setAttribute(
        'aria-label',
        tr(`Health status: ${healthLabel(status)}`, `상태: ${healthLabel(status)}`),
      );
      chips.append(badge);
    }
    if (rowHardBlocked) {
      chips.append(
        el('span', 'mr-chip mr-chip-modality', modalityLabel(row.modality, row.subModality)),
        el('span', 'mr-chip mr-chip-warn', tr('Not routable yet', '아직 라우팅 불가')),
      );
    } else if (rowNeedsConfirm) {
      chips.append(
        el('span', 'mr-chip mr-chip-modality', modalityLabel(row.modality, row.subModality)),
        ...(on
          ? []
          : [
              el(
                'span',
                'mr-chip mr-chip-warn',
                row.modality === 'unknown'
                  ? tr('Unclassified — confirm to enable', '미분류 — 확인 후 켜기')
                  : tr('Confirm to enable', '확인 후 켜기'),
              ),
            ]),
      );
    }
    if (row.model) {
      if (on && (blocked || row.account?.notice))
        chips.append(
          el(
            'span',
            'mr-chip mr-chip-warn',
            reasonText(blocked ?? row.account?.notice ?? '').title,
          ),
        );
      for (const router of routers) {
        const rank = rankOf(router, row.model.id);
        if (rank)
          chips.append(
            el(
              'span',
              'mr-chip',
              isRanked(router.strategy) ? `${routerName(router)} #${rank}` : routerName(router),
            ),
          );
      }
    }
    main.append(chips);
    const actions = el('div', 'mr-row-actions');
    const settingsKey = `settings:${row.key}`;
    const confirmKey = `confirm-unclassified:${row.key}`;
    if (row.model) {
      const model = row.model;
      const node = button(
        `open:${settingsKey}`,
        tr('Settings', '설정'),
        () => {
          if (!expanded.delete(settingsKey)) expanded.add(settingsKey);
          repaint();
        },
        {
          className: 'mr-btn mr-btn-small mr-btn-quiet',
          label: tr(`Settings for ${name}`, `${name} 설정`),
        },
      );
      node.setAttribute('aria-expanded', String(expanded.has(settingsKey)));
      actions.append(node);
      if (rowNeedsConfirm && !rowHardBlocked) {
        const optWrap = el('div', 'mr-id');
        const optButton = toggle(
          `chatoptin:${row.key}`,
          tr(`Chat opt-in for ${name}`, `${name} 채팅 허용`),
          model.chatOptIn === true,
          () => {
            void act(async () => {
              await request('registered-models/chat-opt-in', {
                id: model.id,
                expectedRevision: model.revision,
                enabled: model.chatOptIn !== true,
              });
              await readModels();
              report(
                model.chatOptIn === true
                  ? tr(`Chat opt-in disabled for ${name}.`, `${name}의 채팅 허용을 해제했습니다.`)
                  : tr(`Chat opt-in enabled for ${name}.`, `${name}의 채팅 허용을 켰습니다.`),
                'ok',
              );
            }, paintModels);
          },
          writing > 0 || !hasRevision,
        );
        optWrap.append(optButton, el('span', 'mr-meta', tr('Chat opt-in', '채팅 허용')));
        actions.append(optWrap);
      }
      const resetButton = button(
        `reset-health:${row.key}`,
        tr('Reset cooldown', '쿨다운 초기화'),
        () => {
          void act(async () => {
            await request('registered-models/reset-health', {
              id: model.id,
              expectedRevision: model.revision,
            });
            await readModels();
            report(tr(`Cooldown reset for ${name}.`, `${name}의 쿨다운을 초기화했습니다.`), 'ok');
          }, paintModels);
        },
        {
          className: 'mr-btn mr-btn-small',
          write: true,
          disabled: writing > 0 || !healthWritable || !hasRevision,
        },
      );
      resetButton.setAttribute(
        'title',
        tr(`Reset health cooldown for ${name}`, `${name} 상태 쿨다운 초기화`),
      );
      const probeChatEligible =
        !rowHardBlocked && !(modelPurposeOf(model) !== 'chat' && model.chatOptIn !== true);
      const probeDisabledReason = !probeChatEligible
        ? tr(
            'Check model health is disabled: only a chat-compatible model can be checked.',
            '모델 상태 확인이 비활성화됨: 채팅 호환 모델에서만 확인할 수 있습니다.',
          )
        : !model.enabled
          ? tr(
              'Check model health is disabled while the model is off. Turn this model on first.',
              '모델 상태 확인이 비활성화됨: 모델이 꺼져 있습니다. 먼저 이 모델을 활성화하세요.',
            )
          : undefined;
      if (probeDisabledReason) main.append(el('span', 'mr-meta', probeDisabledReason));
      const probeButton = button(
        `probe:${row.key}`,
        tr('Check model health', '모델 상태 확인'),
        () => openProbeDialog(row, model),
        {
          className: 'mr-btn mr-btn-small',
          write: true,
          disabled:
            writing > 0 || !healthWritable || !hasRevision || probeDisabledReason !== undefined,
        },
      );
      probeButton.setAttribute(
        'title',
        probeDisabledReason
          ? tr(
              `Check model health for ${name}: ${probeDisabledReason}`,
              `${name} 모델 상태 확인: ${probeDisabledReason}`,
            )
          : tr(`Check model health for ${name}`, `${name} 모델 상태 확인`),
      );
      actions.append(resetButton, probeButton);
    }
    if (!row.chat && !row.model) {
      const note = tr(
        'This non-chat model cannot be selected or enabled for chat execution.',
        '이 비채팅 모델은 채팅 실행을 위해 선택하거나 활성화할 수 없습니다.',
      );
      select.setAttribute('title', note);
      keyed.get(`select:${row.key}`)?.setAttribute('title', note);
    }
    const switchNode = toggle(
      `switch:${row.key}`,
      tr(`${name} on`, `${name} 켜기`),
      on,
      () => {
        if (on) {
          expanded.delete(confirmKey);
          void act(() => turnOff([row]).then(() => {}), paintModels);
          return;
        }
        if (rowNeedsConfirm) {
          expanded.add(confirmKey);
          nextFocus = `confirm-on:${row.key}`;
          repaint();
          return;
        }
        void act(() => turnOn([row]).then(() => {}), paintModels);
      },
      writing > 0 || (!on && (rowHardBlocked || blocked !== undefined)),
    );
    if (!on && rowHardBlocked)
      switchNode.setAttribute(
        'title',
        tr(
          'Non-chat models cannot be enabled for chat execution.',
          '비채팅 모델은 채팅 실행을 위해 활성화할 수 없습니다.',
        ),
      );
    const enabled = el('td');
    enabled.append(switchNode);
    const selection = el('td');
    selection.append(select);
    const tools = el('td');
    tools.append(actions);
    line.append(
      selection,
      main,
      el('td', '', row.account?.provider ?? tr('Removed account', '삭제된 계정')),
      el('td', '', row.account?.label ?? row.accountId),
      enabled,
      tools,
    );
    const result = [line];
    if (!on && rowNeedsConfirm && expanded.has(confirmKey)) {
      const confirmRow = el('tr');
      const cell = el('td');
      cell.setAttribute('colspan', '6');
      const box = el('div', 'mr-callout');
      box.append(
        el(
          'p',
          '',
          row.modality === 'unknown'
            ? tr(
                `${name} is unclassified. Confirm that this model supports chat completions before turning it on.`,
                `${name}은(는) 미분류 모델입니다. 채팅 완료를 지원하는지 확인한 뒤 켜세요.`,
              )
            : tr(
                `${name} was inferred as ${modalityLabel(row.modality, row.subModality)} from its name without provider metadata. Confirm that this model supports chat completions before turning it on.`,
                `${name}은(는) 공급자 메타데이터 없이 이름으로만 ${modalityLabel(row.modality, row.subModality)} 모델로 추정되었습니다. 채팅 완료를 지원하는지 확인한 뒤 켜세요.`,
              ),
        ),
      );
      const confirmActions = el('div', 'mr-actions');
      confirmActions.append(
        button(
          `confirm-on:${row.key}`,
          tr('Confirm and turn on', '확인 후 켜기'),
          () => {
            expanded.delete(confirmKey);
            void act(() => turnOn([row], '', true).then(() => {}), paintModels);
          },
          { className: 'mr-btn mr-btn-primary mr-btn-small', write: true, disabled: writing > 0 },
        ),
        button(
          `cancel-on:${row.key}`,
          tr('Cancel', '취소'),
          () => {
            expanded.delete(confirmKey);
            nextFocus = `switch:${row.key}`;
            repaint();
          },
          { className: 'mr-btn mr-btn-small mr-btn-quiet' },
        ),
      );
      box.append(confirmActions);
      cell.append(box);
      confirmRow.append(cell);
      result.push(confirmRow);
    }
    if (row.model && expanded.has(settingsKey)) {
      const detail = el('tr');
      const cell = el('td');
      cell.setAttribute('colspan', '6');
      cell.append(settings(row, row.model, repaint));
      detail.append(cell);
      result.push(detail);
    }
    return result;
  }
  function allModelRows() {
    return groupsInOrder()
      .flatMap(([key]) => rowsOf(key))
      .sort(
        (a, b) =>
          Number(pinned.has(b.accountId + '\n' + b.upstreamId)) -
            Number(pinned.has(a.accountId + '\n' + a.upstreamId)) ||
          a.upstreamId.localeCompare(b.upstreamId, 'en', { numeric: true }) ||
          a.key.localeCompare(b.key),
      );
  }
  let filteredSelect: PanelNode | undefined;
  function paintModalityTabs(rows: readonly ModelRow[]) {
    const counts = new Map<ModelModality, number>();
    for (const mod of MODALITIES) counts.set(mod, 0);
    for (const row of rows) counts.set(row.modality, (counts.get(row.modality) ?? 0) + 1);
    regions.modalityTabs.setAttribute('role', 'group');
    regions.modalityTabs.setAttribute('aria-label', tr('Model modality', '모델 모달리티'));
    const visible = MODALITIES.filter(
      (mod) => mod === 'chat' || mod === modalityTab || (counts.get(mod) ?? 0) > 0,
    );
    paint(
      regions.modalityTabs,
      ...visible.map((mod) => {
        const total = counts.get(mod) ?? 0;
        const label = `${modalityLabel(mod)} (${count(total)})`;
        const node = button(
          `modality:${mod}`,
          label,
          () => {
            modalityTab = mod;
            paintModels();
          },
          { className: 'mr-tab' },
        );
        node.setAttribute('aria-pressed', String(modalityTab === mod));
        return node;
      }),
    );
  }
  function paintTableSelection(allRows?: readonly ModelRow[]) {
    const rows = allRows ?? allModelRows();
    const matching = rows.filter(matches);
    const selectable = matching.filter((row) => row.chat || Boolean(row.model));
    const chosen = selectable.filter((row) => selected.has(row.key)).length;
    if (filteredSelect) {
      filteredSelect.checked = selectable.length > 0 && chosen === selectable.length;
      filteredSelect.indeterminate = chosen > 0 && chosen < selectable.length;
      filteredSelect.setAttribute(
        'aria-checked',
        filteredSelect.indeterminate ? 'mixed' : String(filteredSelect.checked),
      );
      filteredSelect.disabled = locked() || selectable.length === 0;
    }
    tableSelection.textContent = tr(
      selected.size + ' selected · ' + matching.length + ' matching · ' + rows.length + ' total',
      selected.size + '개 선택됨 · ' + matching.length + '개 일치 · 전체 ' + rows.length + '개',
    );
  }
  function paintModelTable(allRows?: readonly ModelRow[]) {
    const all = allRows ?? allModelRows();
    const rows = all.filter(matches);
    const table = el('table', 'mr-model-table');
    table.append(el('caption', '', tr('Available models', '사용 가능한 모델')));
    const head = el('thead');
    const header = el('tr');
    const selection = el('th');
    selection.setAttribute('scope', 'col');
    const wrapper = checkbox(
      'select:filtered',
      tr('Select all filtered models', '필터된 모델 모두 선택'),
      false,
      (checked) => {
        for (const row of allModelRows().filter(matches)) {
          if (!row.chat && !row.model) continue;
          if (checked) selected.set(row.key, row);
          else selected.delete(row.key);
        }
        paintGroups();
        paintBulk();
      },
    );
    filteredSelect = keyed.get('select:filtered');
    selection.append(wrapper);
    header.append(selection);
    for (const label of [
      tr('Model', '모델'),
      tr('Provider', '공급자'),
      tr('Account', '계정'),
      tr('Enabled', '활성화'),
      tr('Actions', '작업'),
    ]) {
      const cell = el('th', '', label);
      cell.setAttribute('scope', 'col');
      header.append(cell);
    }
    head.append(header);
    const body = el('tbody');
    const limit = expanded.has('table:all') ? rows.length : 50;
    for (const row of rows.slice(0, limit)) body.append(...modelRow(row, false, paintGroups));
    table.append(head, body);
    const scrollLeft = keyed.get('table:scroll')?.scrollLeft ?? 0;
    const scroll = track(el('div', 'mr-model-table-scroll'), 'table:scroll');
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', tr('Model table', '모델 표'));
    scroll.setAttribute('tabindex', '0');
    scroll.append(table);
    const nodes: PanelNode[] = [];
    if (sharedMetadata === 'missing' || sharedMetadata === 'unavailable') {
      nodes.push(
        el(
          'div',
          'mr-callout',
          tr(
            'Shared model metadata is not active. Console discovery and the public gateway can classify provider-declared models differently until contracts/sql/self-service-model-metadata.sql and its grants are applied.',
            '공유 모델 메타데이터 테이블이 활성화되지 않았습니다. 관리자가 선택형 메타데이터 테이블과 권한을 적용하기 전까지 콘솔과 공개 게이트웨이의 분류 결과가 다를 수 있습니다.',
          ),
        ),
      );
    }
    if (healthStorage === 'missing' || healthStorage === 'unavailable') {
      nodes.push(
        el(
          'div',
          'mr-callout',
          tr(
            'Model health storage is not active, so model health cannot be recorded, reset or probed until contracts/sql/model-health.sql and its grants are applied. This is separate from an unverified model status.',
            '모델 상태 저장소가 활성화되지 않아 contracts/sql/model-health.sql과 권한을 적용하기 전까지 상태를 기록·초기화·확인할 수 없습니다. 이는 모델의 미검증 상태와 별개입니다.',
          ),
        ),
      );
    }
    if (modalityTab === 'unknown') {
      nodes.push(
        el(
          'div',
          'mr-callout',
          tr(
            'Unclassified models are kept out of automatic discovery sync. If you know a model supports chat completions, you can explicitly confirm and turn it on manually.',
            '미분류 모델은 자동 검색 동기화에서 제외됩니다. 채팅 완료를 지원하는 모델임을 알고 있다면 직접 확인한 뒤 수동으로 켤 수 있습니다.',
          ),
        ),
      );
    } else if (modalityTab !== 'chat') {
      nodes.push(
        el(
          'div',
          'mr-callout',
          tr(
            `${modalityLabel(modalityTab)} models are separated from Chat (LLM). Provider-declared non-chat models cannot be activated or added to chat routers yet. Name-inferred models can be explicitly confirmed if you know they support chat completions, and pre-existing saved rows can be turned off or removed.`,
            `${modalityLabel(modalityTab)} 모델은 채팅 모델과 분리되어 있습니다. 공급자가 비채팅으로 선언한 모델은 아직 활성화하거나 채팅 라우터에 추가할 수 없습니다. 이름만으로 추정된 모델은 채팅 완료를 지원하는 경우 확인 후 수동으로 켤 수 있으며, 기존에 저장된 항목은 끄거나 제거할 수 있습니다.`,
          ),
        ),
      );
    }
    nodes.push(
      tableSelection,
      el(
        'p',
        'mr-hint',
        tr(
          'Select-all applies to filter matches. Bulk actions apply to all selected rows, including hidden selections.',
          '전체 선택은 필터에 일치하는 모델에 적용됩니다. 일괄 작업은 필터에 숨겨진 선택을 포함해 선택한 모든 모델에 적용됩니다.',
        ),
      ),
      scroll,
    );
    if (rows.length > 50)
      nodes.push(
        button(
          'table:all',
          expanded.has('table:all')
            ? tr('Show fewer', '접기')
            : tr('Show all ' + rows.length, rows.length + '개 모두 보기'),
          () => {
            if (!expanded.delete('table:all')) expanded.add('table:all');
            paintGroups();
          },
        ),
      );
    paint(regions.groups, ...nodes);
    scroll.scrollLeft = scrollLeft;
    paintTableSelection(all);
    return rows.length;
  }
  /** Warns before sending when the selection needs more places than are left. */
  function capacityNote(adding: number): { text: string; full: boolean } | undefined {
    const free = places();
    if (limit === undefined || free === undefined || !adding) return undefined;
    return adding <= free
      ? {
          full: false,
          text: tr(
            `Turning on needs ${count(adding)} new ${adding === 1 ? 'place' : 'places'}; ${count(free)} of ${count(limit)} are free.`,
            `켜려면 새 자리 ${count(adding)}개가 필요합니다. ${count(limit)}자리 중 ${count(free)}자리가 비어 있습니다.`,
          ),
        }
      : {
          full: true,
          text: tr(
            `${count(adding)} selected models are not saved yet, but only ${count(free)} ${free === 1 ? 'place is' : 'places are'} left (${count(models.length)} of ${count(limit)} saved). Select fewer, or remove saved models. Turning models off does not free places.`,
            `선택한 모델 중 ${count(adding)}개가 아직 저장되지 않았지만 ${count(free)}자리만 남았습니다(${count(limit)}개 중 ${count(models.length)}개 저장됨). 선택을 줄이거나 저장된 모델을 제거하세요. 모델을 꺼도 자리가 생기지 않습니다.`,
          ),
        };
  }
  function usedList(used: readonly string[]) {
    const list = el('ul', 'mr-used');
    list.setAttribute('tabindex', '0');
    list.setAttribute('aria-label', tr('Models used in routers', '라우터에서 사용 중인 모델'));
    for (const entry of used) list.append(el('li', '', entry));
    return list;
  }
  function outcomeBox({ text, tone, used, next }: Outcome) {
    const box = el('div', `mr-outcome${tone ? ` mr-notice-${tone}` : ''}`);
    const main = el('div', 'mr-main');
    main.append(el('p', '', text));
    if (used?.length) main.append(usedList(used));
    box.append(main);
    if (writing > 0) return [box];
    box.append(
      button(
        'bulk:dismiss',
        tr('Dismiss', '닫기'),
        () => {
          outcome = undefined;
          paintBulk();
        },
        { className: 'mr-btn mr-btn-small mr-btn-quiet' },
      ),
    );
    if (!next) return [box];
    const step = el('div', 'mr-actions');
    if (env.openRouting)
      step.append(
        button('bulk:next', tr('Next: create a router', '다음: 라우터 만들기'), env.openRouting, {
          className: 'mr-btn mr-btn-small',
        }),
      );
    step.append(
      el(
        'span',
        'mr-hint',
        tr(
          'A router tries several models in order. Apps can also call one model directly by its ID.',
          '라우터는 여러 모델을 순서대로 시도합니다. 앱에서 모델 ID로 한 모델을 직접 호출할 수도 있습니다.',
        ),
      ),
    );
    return [box, step];
  }
  /** Rows picked while the action is running were not part of it and stay selected. */
  function runBulk(working: string, all: readonly ModelRow[], task: () => Promise<string[]>) {
    asking = false;
    report(working, '');
    void act(async () => {
      try {
        const confirmed = new Set(await task());
        for (const row of all)
          if (confirmed.has(row.model?.id ?? newModelId(row.accountId, row.upstreamId)))
            selected.delete(row.key);
      } finally {
        // The pressed button is gone or disabled; the result, also a failure, is read next.
        if (!doc.activeElement || doc.activeElement === doc.body) heldFocus = 'bulk:dismiss';
      }
    }, paintModels);
  }
  function removalQuestion(rows: readonly ModelRow[]) {
    const { removable, used, unlisted, unsaved } = removalPlan(rows);
    const size = removable.length;
    const box = el('div', 'mr-main');
    box.append(
      el(
        'strong',
        '',
        size
          ? tr(
              `Remove ${count(size)} ${size === 1 ? 'model' : 'models'}?`,
              `모델 ${count(size)}개를 제거할까요?`,
            )
          : tr('None of these models can be removed.', '제거할 수 있는 모델이 없습니다.'),
      ),
    );
    if (size)
      box.append(
        el(
          'p',
          'mr-hint',
          tr(
            'Their custom limits and settings are deleted. If you turn one on again, it starts with the default settings.',
            '직접 정한 한도와 설정이 삭제됩니다. 다시 켜면 기본 설정으로 시작합니다.',
          ),
        ),
      );
    if (unlisted)
      box.append(
        el(
          'p',
          'mr-hint',
          tr(
            `${count(unlisted)} ${unlisted === 1 ? 'is' : 'are'} not in a provider list now and must be added again by hand.`,
            `${count(unlisted)}개는 지금 공급자 목록에 없어 다시 쓰려면 직접 추가해야 합니다.`,
          ),
        ),
      );
    if (used.length) box.append(el('p', '', usedText(used.length)), usedList(used));
    if (unsaved)
      box.append(
        el(
          'p',
          'mr-hint',
          tr(
            `${count(unsaved)} selected ${unsaved === 1 ? 'model is' : 'models are'} not saved, so there is nothing to remove.`,
            `선택한 모델 중 ${count(unsaved)}개는 저장되지 않아 제거할 것이 없습니다.`,
          ),
        ),
      );
    const actions = el('div', 'mr-actions');
    if (size)
      actions.append(
        button(
          'bulk:confirm',
          tr(
            `Remove ${count(size)} ${size === 1 ? 'model' : 'models'}`,
            `모델 ${count(size)}개 제거`,
          ),
          () =>
            runBulk(tr('Removing models…', '모델 제거 중…'), removable, () =>
              removeModels(removable, rows),
            ),
          { className: 'mr-btn mr-btn-danger', write: true, disabled: writing > 0 },
        ),
      );
    actions.append(
      button('bulk:cancel', tr('Cancel', '취소'), () => {
        asking = false;
        nextFocus = 'bulk:remove';
        paintBulk();
      }),
    );
    return [box, actions];
  }
  function paintBulk() {
    const rows = [...selected.values()];
    if (!rows.some((row) => row.model)) asking = false;
    // Selections follow the latest definitions and never include rows that disappeared.
    if (!rows.length && !outcome) {
      paint(regions.bulk);
      regions.bulk.setAttribute('class', 'mr-hidden');
      return;
    }
    regions.bulk.setAttribute('class', 'mr-bulk');
    const nodes = outcome ? outcomeBox(outcome) : [];
    if (rows.length && asking) nodes.push(...removalQuestion(rows));
    else if (rows.length) {
      const usable = rows.filter((row) => row.chat && row.account && !row.account.blocked);
      const note = capacityNote(usable.filter((row) => !row.model).length);
      if (note) nodes.push(el('p', note.full ? 'mr-warn' : 'mr-hint', note.text));
      const bar = el('div', 'mr-actions');
      bar.append(
        el('strong', '', tr(`${count(rows.length)} selected`, `${count(rows.length)}개 선택됨`)),
        button(
          'bulk:on',
          tr('Turn on', '켜기'),
          () => runBulk(tr('Turning models on…', '모델 켜는 중…'), rows, () => turnOn(rows)),
          {
            className: 'mr-btn mr-btn-primary',
            write: true,
            disabled: writing > 0 || !usable.length || note?.full === true,
          },
        ),
        button(
          'bulk:off',
          tr('Turn off', '끄기'),
          () => runBulk(tr('Turning models off…', '모델 끄는 중…'), rows, () => turnOff(rows)),
          { write: true, disabled: writing > 0 || !rows.some((row) => row.model?.enabled) },
        ),
        button(
          'bulk:remove',
          tr('Remove', '제거'),
          () => {
            outcome = undefined;
            // The question names routers, so it starts from the rankings as they are now.
            void act(async () => {
              acceptRouters(await readRouters());
              asking = true;
              nextFocus = 'bulk:cancel';
            }, paintModels);
          },
          {
            className: 'mr-btn mr-btn-danger',
            write: true,
            disabled: writing > 0 || !rows.some((row) => row.model),
          },
        ),
        button(
          'bulk:clear',
          tr('Clear', '선택 해제'),
          () => {
            selected.clear();
            paintModels();
          },
          { className: 'mr-btn mr-btn-quiet' },
        ),
      );
      nodes.push(bar);
    }
    paint(regions.bulk, ...nodes);
  }
  function problems() {
    return accounts.flatMap((account) => {
      const code = account.blocked ?? catalogs.get(account.id)?.reason ?? account.notice;
      if (!code) return [];
      return [
        {
          account,
          code,
          kind:
            code === 'account_disabled'
              ? ('off' as const)
              : code === 'account_protocol_unsupported' || code === 'account_auth_unsupported'
                ? ('unsupported' as const)
                : ('attention' as const),
        },
      ];
    });
  }
  function paintIssues() {
    const list = problems();
    const loading = [...catalogs.values()].some((entry) => entry.state === 'loading');
    if (
      alive &&
      env.mode === 'models' &&
      env.onAccountIssues &&
      issuesChecked &&
      issuesRefreshId === issuesSettledId &&
      !loading
    )
      env.onAccountIssues(
        list.map(({ account, code }) => ({
          accountId: account.id,
          code,
          title: reasonText(code, account.host).title,
        })),
      );
    if (activeIssueCode && !list.some((entry) => entry.code === activeIssueCode))
      activeIssueCode = undefined;
    const attention = list.filter((entry) => entry.kind === 'attention');
    const unsupported = list.filter((entry) => entry.kind === 'unsupported').length;
    const off = list.filter((entry) => entry.kind === 'off').length;
    const failed = list.filter((entry) => catalogs.get(entry.account.id)?.state === 'error');
    if (!list.length) {
      activeIssueCode = undefined;
      paint(regions.issues);
      regions.issues.setAttribute('class', 'mr-hidden');
      return;
    }
    regions.issues.setAttribute('class', `mr-issues${attention.length ? ' mr-issues-warn' : ''}`);
    const parts = [
      ...(attention.length
        ? [
            tr(
              `${attention.length} ${attention.length === 1 ? 'account needs' : 'accounts need'} attention`,
              `계정 ${attention.length}개 확인 필요`,
            ),
          ]
        : []),
      ...(unsupported ? [tr(`${unsupported} not supported`, `${unsupported}개 미지원`)] : []),
      ...(off ? [tr(`${off} off`, `${off}개 꺼짐`)] : []),
    ];
    const groups = new Map<string, typeof list>();
    for (const entry of list) {
      const entries = groups.get(entry.code);
      if (entries) entries.push(entry);
      else groups.set(entry.code, [entry]);
    }
    const baseName = (account: Account) =>
      account.provider === account.label ? account.label : `${account.provider} · ${account.label}`;
    const nameCounts = new Map<string, number>();
    for (const account of accounts) {
      const name = baseName(account);
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    const displayName = (account: Account) => {
      const name = baseName(account);
      return (nameCounts.get(name) ?? 0) > 1 ? `${name} (${account.id})` : name;
    };
    const reasons = el('div', 'mr-issues-reasons');
    reasons.setAttribute('role', 'group');
    reasons.setAttribute('aria-label', tr('Affected accounts', '영향받는 계정'));
    reasons.append(el('span', 'mr-meta', tr('Affected accounts', '영향받는 계정')));
    const all = button(
      'issues:all',
      tr('All affected accounts', '문제가 있는 모든 계정'),
      () => {
        activeIssueCode = undefined;
        paintIssues();
      },
      { className: 'mr-btn mr-btn-small mr-issue-all' },
    );
    all.setAttribute('aria-pressed', String(activeIssueCode === undefined));
    reasons.append(all);
    for (const [code, entries] of groups) {
      const { title } = reasonText(code, entries[0]?.account.host);
      const names: string[] = [];
      for (const entry of entries) {
        if (names.length >= 2) break;
        const name = displayName(entry.account);
        if (!names.includes(name)) names.push(name);
      }
      const more = entries.length - names.length;
      const label = `${title} ${entries.length}${names.length ? ` · ${names.join(', ')}` : ''}${
        more > 0 ? ` ${tr(`+${more} more`, `외 ${more}개`)}` : ''
      }`;
      const reason = button(
        `issues:code:${code}`,
        label,
        () => {
          activeIssueCode = activeIssueCode === code ? undefined : code;
          if (activeIssueCode) expanded.add('issues');
          paintIssues();
        },
        { className: 'mr-btn mr-btn-small mr-issue-reason' },
      );
      reason.setAttribute('aria-pressed', String(activeIssueCode === code));
      reasons.append(reason);
    }
    const head = el('div', 'mr-issues-head');
    const text = el('div', 'mr-main');
    text.append(el('strong', '', parts.join(' · ')), reasons);
    const open = expanded.has('issues');
    const details = button(
      'issues:open',
      open ? tr('Hide details', '세부 정보 숨기기') : tr('Details', '세부 정보'),
      () => {
        if (!expanded.delete('issues')) expanded.add('issues');
        paintIssues();
      },
      { className: 'mr-btn mr-btn-small' },
    );
    details.setAttribute('aria-expanded', String(open));
    const actions = el('div', 'mr-actions');
    actions.append(details);
    if (failed.length)
      actions.append(
        button(
          'issues:retry',
          tr('Retry all', '모두 다시 시도'),
          () =>
            void loadCatalogs(
              failed.map((entry) => entry.account),
              true,
            ),
          { className: 'mr-btn mr-btn-small', write: true },
        ),
      );
    head.append(text, actions);
    const body = el('ul', 'mr-list');
    const shown = activeIssueCode ? list.filter((entry) => entry.code === activeIssueCode) : list;
    if (open)
      for (const { account, code } of shown) {
        const { title, fix } = reasonText(code, account.host);
        const item = el('li', 'mr-item');
        const row = el('div', 'mr-row');
        const main = el('div', 'mr-main');
        const chips = el('div', 'mr-chips');
        chips.append(el('span', 'mr-chip mr-chip-warn', title));
        main.append(
          el('span', 'mr-name', displayName(account)),
          chips,
          el('span', 'mr-meta', fix),
          el('span', 'mr-meta mr-account-id', account.id),
        );
        row.append(main);
        if (catalogs.get(account.id)?.state === 'error')
          row.append(
            button(
              `retry:${account.id}`,
              tr('Retry', '다시 시도'),
              () => void loadCatalogs([account], true),
              {
                className: 'mr-btn mr-btn-small',
                label: tr(`Retry ${account.label}`, `${account.label} 다시 시도`),
                write: true,
              },
            ),
          );
        item.append(row);
        body.append(item);
      }
    paint(regions.issues, head, ...(open ? [body] : []));
  }
  function paintSummary(allRows?: readonly ModelRow[]) {
    const loading = [...catalogs.values()].filter((entry) => entry.state === 'loading').length;
    const on = models.filter((model) => model.enabled).length;
    const compatible = models.filter(
      (model) => executionFor(model).routingEligibility === 'eligible',
    ).length;
    const rows = allRows ?? allModelRows();
    const known = rows.filter((row) => row.modality === modalityTab).length;
    regions.summary.textContent = `${tr(`${count(on)} activated · ${count(compatible)} chat-compatible · ${count(known)} in this modality`, `${count(on)}개 활성화 · ${count(compatible)}개 채팅 호환 · 이 모달리티 ${count(known)}개`)}${
      limit === undefined
        ? ''
        : tr(
            ` · ${count(models.length)} of ${count(limit)} saved`,
            ` · ${count(limit)}개 중 ${count(models.length)}개 저장됨`,
          )
    }${
      loading
        ? tr(
            ` · loading ${catalogs.size - loading} of ${catalogs.size} accounts`,
            ` · 계정 ${catalogs.size}개 중 ${catalogs.size - loading}개 불러옴`,
          )
        : ''
    }`;
  }
  function paintEmpty(visible: number) {
    const loading = [...catalogs.values()].some((entry) => entry.state === 'loading');
    if (visible || !loaded) {
      paint(regions.empty);
      regions.empty.setAttribute('class', 'mr-hidden');
      return;
    }
    regions.empty.setAttribute('class', 'mr-empty');
    const filtered = search || shown !== 'all' || providerFilter;
    regions.empty.replaceChildren(
      el(
        'p',
        '',
        loading
          ? tr('Loading models…', '모델 불러오는 중…')
          : !accounts.length
            ? tr(
                'No provider accounts yet. Add one in Providers & Keys.',
                '공급자 계정이 없습니다. 공급자 및 키에서 추가하세요.',
              )
            : filtered
              ? tr('No models match these filters.', '필터에 맞는 모델이 없습니다.')
              : tr(
                  'No models found. Check the accounts above, or add a model ID by hand.',
                  '모델이 없습니다. 위의 계정을 확인하거나 모델 ID를 직접 추가하세요.',
                ),
      ),
    );
  }
  function paintGroups(allRows?: readonly ModelRow[]) {
    const rows = allRows ?? allModelRows();
    paintModalityTabs(rows);
    paintEmpty(paintModelTable(rows));
  }
  const manual = { accountId: '', modelId: '', slug: '' };
  function paintMore() {
    const usable = accounts.filter((account) => !account.blocked);
    if (!usable.some((account) => account.id === manual.accountId))
      manual.accountId = usable[0]?.id ?? '';
    const openRouter =
      usable.find((account) => account.id === manual.accountId)?.kind === 'openrouter';
    const nodes: PanelNode[] = [];
    for (const account of accounts) {
      const policy = catalogs.get(account.id)?.policy;
      if (!policy) continue;
      const box = el('div', 'mr-grid');
      box.append(
        el(
          'p',
          'mr-hint',
          tr(
            `${account.label}: ${policy.effective} discovery · Policy storage: ${policy.status}. Missing price is unknown.`,
            `${account.label}: ${policy.effective} 검색 · 정책 저장소: ${policy.status}. 가격 누락은 알 수 없음입니다.`,
          ),
        ),
      );
      if (env.canWrite)
        box.append(
          choose(
            `discovery-policy:${account.id}`,
            tr(`Discovery policy for ${account.label}`, `${account.label} 검색 정책`),
            policy.override,
            [
              { value: 'auto', label: tr('Provider default', '공급자 기본값') },
              { value: 'all', label: tr('All discovered candidates', '발견된 모든 후보') },
              {
                value: 'reviewed',
                label: tr('Reviewed candidates', '검토된 후보'),
              },
            ],
            (value) =>
              act(
                async () => {
                  await request('registered-models/write', {
                    action: 'discovery-policy',
                    accountId: account.id,
                    policy: value,
                  });
                  // Reuses cached raw discovery; the server recomputes policy and reads back the override.
                  if (account.blocked) await readPreference(account);
                  else await loadCatalogs([account], false, true);
                  const confirmed = catalogs.get(account.id)?.policy;
                  if (confirmed?.status !== 'available' || confirmed.override !== value)
                    throw new Error('unverified');
                  report(tr('Discovery policy saved.', '검색 정책을 저장했습니다.'), 'ok');
                },
                () => {
                  paintModels();
                  paintMore();
                },
              ),
          ),
        );
      nodes.push(box);
    }
    if (usable.length && env.canWrite)
      nodes.push(
        disclosure(
          'manual',
          tr('Add a model ID by hand', '모델 ID 직접 추가'),
          () => {
            const grid = el('div', 'mr-grid');
            grid.append(
              choose(
                'manual:account',
                tr('Account', '계정'),
                manual.accountId,
                usable.map((account) => ({
                  value: account.id,
                  label:
                    account.provider === account.label
                      ? account.label
                      : `${account.provider} · ${account.label}`,
                })),
                (value) => {
                  manual.accountId = value;
                  paintMore();
                },
              ),
              field(
                'manual:model',
                tr('Model ID at the provider', '공급자의 모델 ID'),
                manual.modelId,
                (value) => {
                  manual.modelId = value;
                  manualConfirm = undefined;
                },
                { commit: () => paintMore() },
              ),
            );
            if (openRouter)
              grid.append(
                field(
                  'manual:slug',
                  tr('Runs on (OpenRouter provider)', '실행 공급자(OpenRouter)'),
                  manual.slug,
                  (value) => {
                    manual.slug = value;
                  },
                  {
                    hint: tr(
                      'Leave empty to use the first one OpenRouter lists.',
                      '비워 두면 OpenRouter 목록의 첫 공급자를 사용합니다.',
                    ),
                  },
                ),
              );
            const typedId = manual.modelId.trim();
            const typedModel = models.find(
              (entry) => entry.accountId === manual.accountId && entry.upstreamModelId === typedId,
            );
            const typedDiscovered = catalogs
              .get(manual.accountId)
              ?.models.find((entry) => entry.id === typedId);
            const typedModality: ModelModality =
              typedModel?.modality && modalitySet.has(typedModel.modality)
                ? typedModel.modality
                : (typedDiscovered?.modality ?? 'unknown');
            const typedSource =
              typedModel?.classificationSource ??
              typedDiscovered?.classificationSource ??
              (typedModality === 'unknown' ? 'unknown' : undefined);
            const manualHardBlocked = typedId !== '' && isHardBlocked(typedModality, typedSource);
            const manualNodes: PanelNode[] = [grid];
            if (manualHardBlocked)
              manualNodes.push(
                el(
                  'div',
                  'mr-callout',
                  tr(
                    'This model is declared non-chat by the provider. It cannot be turned on for chat execution.',
                    '이 모델은 공급자가 비채팅으로 선언했습니다. 채팅 실행을 위해 켤 수 없습니다.',
                  ),
                ),
              );
            const manualAdd = button(
              'manual:add',
              tr('Turn on model', '모델 켜기'),
              () => {
                const upstreamId = manual.modelId.trim();
                const accountId = manual.accountId;
                const typed = { ...manual };
                if (!/^[A-Za-z0-9@][A-Za-z0-9._+:/@-]{0,200}$/u.test(upstreamId)) {
                  report(tr('Enter a valid model ID.', '올바른 모델 ID를 입력하세요.'), 'bad');
                  return;
                }
                const account = usable.find((entry) => entry.id === accountId);
                const model = models.find(
                  (entry) => entry.accountId === accountId && entry.upstreamModelId === upstreamId,
                );
                const discovered = catalogs
                  .get(accountId)
                  ?.models.find((entry) => entry.id === upstreamId);
                const modality: ModelModality =
                  model?.modality && modalitySet.has(model.modality)
                    ? model.modality
                    : (discovered?.modality ?? 'unknown');
                const classificationSource =
                  model?.classificationSource ??
                  discovered?.classificationSource ??
                  (modality === 'unknown' ? 'unknown' : undefined);
                if (isHardBlocked(modality, classificationSource)) {
                  report(reasonText('model_modality_unsupported').title, 'bad');
                  return;
                }
                const slug = openRouter ? typed.slug.trim() : '';
                if (needsConfirm(modality, classificationSource)) {
                  manualConfirm = {
                    accountId,
                    upstreamId,
                    slug,
                    modality,
                    ...(discovered?.basePath ? { basePath: discovered.basePath } : {}),
                    ...(classificationSource ? { classificationSource } : {}),
                  };
                  nextFocus = 'manual:confirm';
                  paintMore();
                  return;
                }
                const row: ModelRow = {
                  key: `${accountId}\n${newModelId(accountId, upstreamId)}`,
                  account,
                  accountId,
                  upstreamId,
                  ...(discovered?.basePath ? { basePath: discovered.basePath } : {}),
                  chat: true,
                  modality: 'chat',
                  ...(classificationSource ? { classificationSource } : {}),
                  ...(model ? { model } : {}),
                };
                void act(async () => {
                  await turnOn([row], slug);
                  pinned.add(`${accountId}\n${upstreamId}`);
                  if (manual.modelId === typed.modelId) manual.modelId = '';
                  if (manual.slug === typed.slug) manual.slug = '';
                  paintMore();
                }, paintModels);
              },
              {
                className: 'mr-btn mr-btn-primary',
                write: true,
                disabled: manualHardBlocked,
              },
            );
            if (manualHardBlocked)
              manualAdd.setAttribute(
                'title',
                tr(
                  'Non-chat models cannot be enabled for chat execution.',
                  '비채팅 모델은 채팅 실행을 위해 활성화할 수 없습니다.',
                ),
              );
            manualNodes.push(manualAdd);
            if (manualConfirm) {
              const pending = manualConfirm;
              const box = el('div', 'mr-callout');
              box.append(
                el(
                  'p',
                  '',
                  tr(
                    `${pending.upstreamId} is not confirmed as a chat model by the provider. Confirm that it supports chat completions before turning it on.`,
                    `${pending.upstreamId}은(는) 공급자가 채팅 모델로 확인하지 않은 모델입니다. 채팅 완료를 지원하는지 확인한 뒤 켜세요.`,
                  ),
                ),
              );
              const confirmActions = el('div', 'mr-actions');
              confirmActions.append(
                button(
                  'manual:confirm',
                  tr('Confirm and turn on', '확인 후 켜기'),
                  () => {
                    const account = usable.find((entry) => entry.id === pending.accountId);
                    const model = models.find(
                      (entry) =>
                        entry.accountId === pending.accountId &&
                        entry.upstreamModelId === pending.upstreamId,
                    );
                    const row: ModelRow = {
                      key: `${pending.accountId}\n${newModelId(pending.accountId, pending.upstreamId)}`,
                      account,
                      accountId: pending.accountId,
                      upstreamId: pending.upstreamId,
                      ...(pending.basePath ? { basePath: pending.basePath } : {}),
                      chat: false,
                      modality: pending.modality,
                      ...(pending.classificationSource
                        ? { classificationSource: pending.classificationSource }
                        : {}),
                      ...(model ? { model } : {}),
                    };
                    manualConfirm = undefined;
                    void act(async () => {
                      await turnOn([row], pending.slug, true);
                      pinned.add(`${pending.accountId}\n${pending.upstreamId}`);
                      if (manual.modelId.trim() === pending.upstreamId) manual.modelId = '';
                      if (manual.slug.trim() === pending.slug) manual.slug = '';
                      paintMore();
                    }, paintModels);
                  },
                  {
                    className: 'mr-btn mr-btn-primary mr-btn-small',
                    write: true,
                    disabled: writing > 0,
                  },
                ),
                button(
                  'manual:cancel',
                  tr('Cancel', '취소'),
                  () => {
                    manualConfirm = undefined;
                    nextFocus = 'manual:add';
                    paintMore();
                  },
                  { className: 'mr-btn mr-btn-small mr-btn-quiet' },
                ),
              );
              box.append(confirmActions);
              manualNodes.push(box);
            }
            return manualNodes;
          },
          paintMore,
        ),
      );
    nodes.push(
      disclosure(
        'help',
        tr('Use these models from an app', '앱에서 이 모델 사용하기'),
        () => [
          el(
            'p',
            '',
            tr(
              'Send a POST to /v1/chat/completions with an IAMRouter token. Set "model" to a router ID to use its ranking, or to one model ID to call only that model.',
              'IAMRouter 토큰으로 /v1/chat/completions에 POST 요청을 보내세요. "model"에 라우터 ID를 넣으면 순위대로 사용하고, 모델 ID를 넣으면 그 모델만 호출합니다.',
            ),
          ),
          el(
            'p',
            'mr-hint',
            tr(
              'Streaming and the Responses API are not available for these models yet.',
              '이 모델들은 아직 스트리밍과 Responses API를 지원하지 않습니다.',
            ),
          ),
        ],
        paintMore,
      ),
    );
    paint(regions.more, ...nodes);
  }
  /** Points the selection at the latest definitions and drops rows that disappeared. */
  function syncSelection(allRows?: readonly ModelRow[]) {
    if (!selected.size) return;
    // One pass over all rows; a full selection must not search the whole list for every row.
    const rows = new Map((allRows ?? allModelRows()).map((row) => [row.key, row] as const));
    for (const key of [...selected.keys()]) {
      const next = rows.get(key);
      if (next && (next.chat || next.model)) selected.set(key, next);
      else selected.delete(key);
    }
  }
  function paintModels() {
    if (!alive || !loaded) return;
    const rows = allModelRows();
    syncSelection(rows);
    paintSummary(rows);
    paintIssues();
    paintBulk();
    paintGroups(rows);
  }
  const scans = new Map<string, AbortController>();
  function stopScans() {
    for (const scan of scans.values()) scan.abort();
    scans.clear();
  }
  function parseDiscoveryPolicy(value: unknown): Catalog['policy'] {
    const policy = obj(obj(value)?.policy);
    return policy &&
      policy.version === 1 &&
      ['auto', 'all', 'reviewed'].includes(str(policy.override)) &&
      ['all', 'reviewed'].includes(str(policy.effective)) &&
      ['available', 'missing', 'unavailable'].includes(str(policy.status))
      ? {
          override: policy.override as 'auto' | 'all' | 'reviewed',
          effective: policy.effective as 'all' | 'reviewed',
          status: policy.status as 'available' | 'missing' | 'unavailable',
        }
      : undefined;
  }
  async function readPreference(account: Account) {
    const policy = parseDiscoveryPolicy(
      await request('provider-accounts/discover-models', {
        accountId: account.id,
        policyOnly: true,
      }),
    );
    if (alive && accounts.includes(account) && policy) {
      const previous = catalogs.get(account.id);
      catalogs.set(account.id, {
        state: previous?.state ?? 'policy',
        models: previous?.models ?? [],
        ...(previous?.reason ? { reason: previous.reason } : {}),
        policy,
      });
    }
    return policy;
  }
  async function loadCatalogs(list: readonly Account[], refresh: boolean, inWrite = false) {
    const own = new Map<string, AbortController>();
    for (const account of list) {
      // The newest load of an account owns its list; an older answer can no longer replace it.
      scans.get(account.id)?.abort();
      const scan = new AbortController();
      own.set(account.id, scan);
      scans.set(account.id, scan);
      catalogs.set(account.id, {
        state: 'loading',
        models: catalogs.get(account.id)?.models ?? [],
      });
    }
    paintSummary();
    paintIssues();
    paintModels();
    await pool(list, 6, async (account) => {
      const scan = own.get(account.id);
      const obsolete = () => !alive || !scan || scans.get(account.id) !== scan;
      if (obsolete()) return;
      try {
        const response = await request(
          'provider-accounts/discover-models',
          { accountId: account.id, ...(refresh ? { refresh: true } : {}) },
          scan?.signal,
        );
        const found = parseCatalog(response);
        const policy = parseDiscoveryPolicy(response);
        if (obsolete()) return;
        catalogs.set(account.id, { state: 'ready', models: found, ...(policy ? { policy } : {}) });
      } catch (error) {
        if (obsolete()) return;
        const code = error instanceof Error ? error.message : '';
        // A failed/full catalogue must not strand an override: this read never contacts a
        // provider or synchronizes inventory, and uses the same authorization boundary.
        const policy = await request(
          'provider-accounts/discover-models',
          { accountId: account.id, policyOnly: true },
          scan?.signal,
        ).then(parseDiscoveryPolicy, () => undefined);
        if (obsolete()) return;
        catalogs.set(account.id, {
          state: 'error',
          models: catalogs.get(account.id)?.models ?? [],
          ...(policy ? { policy } : {}),
          reason: code.startsWith('reason:')
            ? code.slice(7)
            : code === 'limited'
              ? 'local_limited'
              : 'unknown',
        });
      }
      syncSelection();
      paintGroups();
      paintBulk();
      paintSummary();
      paintIssues();
    });
    if (alive) {
      // Discovery may have populated disabled registrations; publish their authoritative IDs.
      if (inWrite) await readModels();
      else await readInTurn(readModels);
      paintModels();
      paintMore();
      paintEmpty(allModelRows().filter(matches).length);
    }
  }
  /** Reads the saved state after running writes, so an old answer never replaces a newer one. */
  function readInTurn<T>(read: () => Promise<T>): Promise<T> {
    const turn = lane.then(read);
    lane = turn.then(
      () => {},
      () => {},
    );
    return turn;
  }
  async function loadModels(refresh: boolean) {
    const myRefreshId = ++issuesRefreshId;
    let current = false;
    try {
      await readInTurn(async () => {
        const [modelData, routerData, accountData] = await Promise.all([
          request('registered-models'),
          request('router-models'),
          request('provider-accounts'),
        ]);
        // Validate everything first; one malformed part leaves the previous state in place.
        const nextModels = parseModels(modelData);
        const nextLimit = parseLimit(modelData);
        const nextRouters = parseRouters(routerData);
        accounts = parseAccounts(modelData, accountData);
        limit = nextLimit;
        sharedMetadata = parseSharedMetadata(modelData);
        healthStorage = parseHealthStorage(modelData);
        acceptModels(nextModels);
        acceptRouters(nextRouters);
        pinned.clear();
        for (const model of models)
          if (model.enabled) pinned.add(`${model.accountId}\n${model.upstreamModelId}`);
        loaded = true;
        stopScans();
        // Earlier lists stay until their replacement arrives, so a refresh keeps the selection.
        for (const id of [...catalogs.keys()])
          if (!accounts.some((account) => account.id === id && !account.blocked))
            catalogs.delete(id);
        buildToolbar();
        paintMore();
        paintModels();
      });
      if (env.canWrite) {
        await loadCatalogs(
          accounts.filter((account) => !account.blocked),
          refresh,
        );
        // Cooldown blocks discovery, not preference management. Read only metadata here;
        // saving that account's policy also stays on this provider-free path.
        await pool(
          accounts.filter((account) => account.blocked === 'account_cooldown'),
          6,
          async (account) => {
            await readPreference(account).catch(() => undefined);
          },
        );
      }
    } finally {
      current = myRefreshId === issuesRefreshId;
      if (current) issuesSettledId = myRefreshId;
    }
    if (alive && current) {
      issuesChecked = true;
      paintMore();
      paintModels();
    }
  }
  function buildToolbar() {
    const find = field(
      'search',
      tr('Search models', '모델 검색'),
      search,
      (value) => {
        search = value.trim();
        paintGroups();
      },
      { type: 'search', write: false },
    );
    find.setAttribute('class', 'mr-field mr-search');
    const filters = el('div', 'mr-segments');
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', tr('Show', '표시'));
    const paintFilters = () =>
      paint(
        filters,
        ...(
          [
            ['all', tr('All', '전체')],
            ['on', tr('On', '켜짐')],
            ['off', tr('Off', '꺼짐')],
          ] as const
        ).map(([value, label]) => {
          const node = button(
            `show:${value}`,
            label,
            () => {
              shown = value;
              paintFilters();
              paintGroups();
            },
            { className: 'mr-segment' },
          );
          node.setAttribute('aria-pressed', String(shown === value));
          return node;
        }),
      );
    paintFilters();
    const showAll = button(
      'show-all-discovered',
      tr('Show all discovered candidates', '발견된 후보 모두 표시'),
      () => {
        showAllDiscovered = !showAllDiscovered;
        buildToolbar();
        paintModels();
      },
      { className: showAllDiscovered ? 'mr-btn mr-btn-primary' : 'mr-btn' },
    );
    showAll.setAttribute('aria-pressed', String(showAllDiscovered));
    regions.toolbar.replaceChildren(
      find,
      choose(
        'provider',
        tr('Provider', '공급자'),
        providerFilter,
        [
          { value: '', label: tr('All providers', '모든 공급자') },
          ...groupsInOrder().map(([value, group]) => ({ value, label: group.name })),
        ],
        (value) => {
          providerFilter = value;
          paintGroups();
        },
        false,
      ),
      filters,
      showAll,
    );
  }

  const strategies = (): { value: Strategy; label: string; text: string }[] => [
    {
      value: 'priority',
      label: tr('Priority', '우선순위'),
      text: tr(
        'Always tries #1 first. If it is rate limited, times out, or has a server or network error, #2 is tried, and so on. A rejected key or unknown model stops the request.',
        '항상 1순위부터 시도합니다. 요청 한도, 시간 초과, 서버·네트워크 오류가 나면 2순위로 넘어갑니다. 키가 거부되거나 모델을 찾을 수 없으면 요청을 중단합니다.',
      ),
    },
    {
      value: 'jev',
      label: 'Jev',
      text: tr(
        'Jev Choice accepts 2–8 eligible targets with IDs up to 160 characters, within 1,200 characters of decision state, a 384-token head limit (350 compact), and 512 rendered tokens (400 compact). It only considers the lowest numeric priority and best verification tier; a singleton skips Jev and runs first. Your ranking is the backup order; the complete eligible set stays available.',
        'Jev Choice는 사용 가능한 대상 2–8개(ID당 최대 160자)를 판단 상태 1,200자, 헤드 토큰 350개, 렌더링 토큰 400개 한도 안에서 선택합니다. 가장 낮은 우선순위와 가장 검증된 등급만 고려하며 대상이 하나뿐이면 Jev를 건너뜁니다. Jev를 사용할 수 없으면 기존 순위가 대체 순서로 사용됩니다.',
      ),
    },
    {
      value: 'weighted',
      label: tr('Split by weight', '가중치 분배'),
      text: tr(
        'Shares requests by weight. The order of this list has no effect.',
        '가중치에 따라 요청을 나눕니다. 목록 순서는 영향을 주지 않습니다.',
      ),
    },
    {
      value: 'latency',
      label: tr('Fastest', '가장 빠른 모델'),
      text: tr(
        'Prefers the model that has been answering fastest. The order of this list has no effect.',
        '최근 가장 빠르게 응답한 모델을 우선합니다. 목록 순서는 영향을 주지 않습니다.',
      ),
    },
  ];
  const modelName = (id: string) => {
    const model = modelsById.get(id);
    return model?.displayName ?? model?.upstreamModelId ?? id;
  };
  function changed() {
    notify('');
    paintSave();
  }
  function move(router: Router, from: number, to: number) {
    const target = router.candidates[to];
    const [entry] = router.candidates.slice(from, from + 1);
    if (!target || !entry || from === to || locked()) return;
    // Groups stay contiguous in modes that do not rank; a ranked move reindexes only this router.
    if (!isRanked(router.strategy)) entry.priority = target.priority;
    router.candidates.splice(from, 1);
    router.candidates.splice(to, 0, entry);
    if (isRanked(router.strategy))
      router.candidates.forEach((row, index) => {
        row.priority = index;
      });
    live.textContent = tr(
      `${modelName(entry.modelId)} is now ${to + 1} of ${router.candidates.length}`,
      `${modelName(entry.modelId)}: ${router.candidates.length}개 중 ${to + 1}순위`,
    );
    changed();
    paintCard();
  }
  let rowNodes: PanelNode[] = [];
  function dragHandle(router: Router, index: number) {
    const entry = router.candidates[index];
    const name = modelName(entry?.modelId ?? '');
    const handle = button(`drag:${entry?.modelId}`, '⠿', () => {}, {
      className: 'mr-handle',
      label: tr(
        `Move ${name}, rank ${index + 1}. Drag, or press the up and down arrow keys.`,
        `${name} 이동, ${index + 1}순위. 끌거나 위·아래 화살표 키를 누르세요.`,
      ),
      write: true,
    });
    const on = (type: string, run: (event: PanelEvent) => void) =>
      handle.addEventListener(
        type,
        run as unknown as Parameters<DashboardNode['addEventListener']>[1],
      );
    on('keydown', (event) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      if (!step || handle.disabled) return;
      event.preventDefault();
      move(router, index, index + step);
    });
    let target: number | undefined;
    const clear = () => {
      for (const [at, node] of rowNodes.entries())
        node.setAttribute(
          'class',
          at === index && target !== undefined ? 'mr-item mr-dragging' : 'mr-item',
        );
    };
    on('pointerdown', (event) => {
      if (handle.disabled || (event.button ?? 0) !== 0 || event.pointerId === undefined) return;
      event.preventDefault();
      handle.focus();
      handle.setPointerCapture?.(event.pointerId);
      target = index;
      clear();
    });
    on('pointermove', (event) => {
      if (target === undefined || event.clientY === undefined) return;
      const y = event.clientY;
      let next = 0;
      for (const [at, node] of rowNodes.entries()) {
        const box = node.getBoundingClientRect?.();
        if (box && at !== index && y > (box.top + box.bottom) / 2) next++;
      }
      target = next;
      clear();
      const row = rowNodes[next];
      if (row && next !== index)
        row.setAttribute('class', `mr-item ${next < index ? 'mr-drop-before' : 'mr-drop-after'}`);
      // Scroll only at the screen edges, so rows never slide away under a finger mid-list.
      const height = doc.documentElement?.clientHeight ?? 0;
      if (height && y > height - 48) rowNodes[next + 1]?.scrollIntoView?.({ block: 'nearest' });
      else if (height && y < 96) rowNodes[next - 1]?.scrollIntoView?.({ block: 'nearest' });
    });
    on('pointerup', () => {
      const to = target;
      target = undefined;
      clear();
      if (to !== undefined) move(router, index, to);
    });
    on('pointercancel', () => {
      target = undefined;
      clear();
    });
    return handle;
  }
  /** Whether the server would plan this entry; anything else is left out before weights and tries. */
  function callable(entry: Candidate) {
    const model = modelsById.get(entry.modelId);
    return (
      model?.enabled === true &&
      executionFor(model).routingEligibility === 'eligible' &&
      accounts.some((account) => account.id === model.accountId && !account.blocked)
    );
  }
  function entryRow(
    router: Router,
    entry: Candidate,
    index: number,
    ordered: boolean,
    before: number,
  ) {
    const item = el('li', 'mr-item');
    const line = el('div', 'mr-row mr-entry');
    const name = modelName(entry.modelId);
    const model = modelsById.get(entry.modelId);
    const account = accounts.find((row) => row.id === model?.accountId);
    const ranked = isRanked(router.strategy);
    if (ordered) {
      const lead = el('div', 'mr-lead');
      const groups = [...new Set(router.candidates.map((row) => row.priority))];
      const rank = el(
        'span',
        `mr-rank${callable(entry) ? '' : ' mr-rank-off'}`,
        ranked
          ? String(index + 1)
          : tr(
              `Group ${groups.indexOf(entry.priority) + 1}`,
              `그룹 ${groups.indexOf(entry.priority) + 1}`,
            ),
      );
      lead.append(dragHandle(router, index), rank);
      line.append(lead);
    }
    const main = el('div', 'mr-main');
    main.append(el('span', 'mr-name', name));
    const provider = account
      ? account.provider === account.label
        ? account.label
        : `${account.provider} · ${account.label}`
      : '';
    const meta = [
      provider,
      model?.providerSlug
        ? tr(`runs on ${model.providerSlug}`, `${model.providerSlug}에서 실행`)
        : '',
    ].filter(Boolean);
    if (meta.length) main.append(el('span', 'mr-meta', meta.join(' · ')));
    const modality = model ? modelModalityOf(model) : undefined;
    if (model && modality) {
      main.append(
        el(
          'span',
          'mr-meta',
          capabilityText(modality, model.classificationSource, model.subModality),
        ),
      );
      main.append(
        el(
          'span',
          'mr-meta',
          executionFor(model).liveEndpoint
            ? tr('Live API: Chat completions', '실행 API: 채팅 완성')
            : tr('Live API: unavailable', '실행 API: 미지원'),
        ),
      );
    }
    const fitsPurpose = model ? modelFitsPurpose(router.purpose, model) : false;
    const warning = !model
      ? tr('Model was removed', '삭제된 모델')
      : modality && isHardBlocked(modality, model.classificationSource)
        ? tr('Skipped: not a chat model', '건너뜀: 채팅 모델이 아님')
        : !fitsPurpose
          ? router.purpose === 'chat'
            ? tr('Skipped: not a chat model', '건너뜀: 채팅 모델이 아님')
            : tr('Skipped: different purpose', '건너뜀: 다른 용도')
          : !model.enabled
            ? tr('Skipped: model is off', '건너뜀: 모델이 꺼져 있음')
            : account?.blocked || account?.notice
              ? tr(
                  `Skipped: ${reasonText(account.blocked ?? account.notice ?? '').title}`,
                  `건너뜀: ${reasonText(account.blocked ?? account.notice ?? '').title}`,
                )
              : ranked && before >= router.maxAttempts
                ? tr(
                    `Not reached: only ${router.maxAttempts} tries per request`,
                    `도달하지 않음: 요청당 ${router.maxAttempts}번만 시도`,
                  )
                : '';
    if (warning || (modality && needsConfirm(modality, model?.classificationSource))) {
      const chips = el('span', 'mr-chips');
      if (modality && needsConfirm(modality, model?.classificationSource))
        chips.append(
          el('span', 'mr-chip mr-chip-modality', modalityLabel(modality, model?.subModality)),
        );
      if (warning) chips.append(el('span', 'mr-chip mr-chip-warn', warning));
      main.append(chips);
    }
    line.append(main);
    const actions = el('div', 'mr-row-actions');
    if (router.strategy === 'weighted') {
      const share = el('span', 'mr-meta');
      const same = router.candidates.filter(
        (row) => callable(row) && row.priority === entry.priority,
      );
      const total = same.reduce((sum, row) => sum + row.weight, 0);
      share.textContent =
        callable(entry) && total ? `${Math.round((entry.weight / total) * 100)}%` : '0%';
      const weight = field(
        `weight:${entry.modelId}`,
        tr(`Weight of ${name}`, `${name} 가중치`),
        String(entry.weight),
        (value) => {
          entry.weight = Number(value);
          changed();
        },
        { type: 'number', min: 1, max: 1000, commit: () => paintCard() },
      );
      weight.setAttribute('class', 'mr-field mr-weight');
      actions.append(share, weight);
    }
    if (ordered)
      for (const [step, glyph, text] of [
        [-1, '↑', tr(`Move ${name} up`, `${name} 위로`)],
        [1, '↓', tr(`Move ${name} down`, `${name} 아래로`)],
      ] as const)
        actions.append(
          button(
            `move${step}:${entry.modelId}`,
            glyph,
            () => {
              // At either end this button becomes disabled; keep focus on the moved entry.
              const to = index + step;
              if (to === 0 || to === router.candidates.length - 1)
                nextFocus = `drag:${entry.modelId}`;
              move(router, index, to);
            },
            {
              className: 'mr-icon',
              label: text,
              write: true,
              disabled: router.candidates[index + step] === undefined,
            },
          ),
        );
    if (ordered && ranked) {
      const previous = router.candidates[index - 1];
      const samePriority = previous !== undefined && entry.priority === previous.priority;
      const sameControl = checkbox(
        `same-priority:${entry.modelId}`,
        tr(`Same priority as previous for ${name}`, `${name}: 이전 대상과 같은 우선순위`),
        samePriority,
        (on) => {
          if (!previous || locked()) return;
          if (on) {
            entry.priority = previous.priority;
          } else {
            let next = Math.min(8191, previous.priority + 1);
            while (
              next < 8191 &&
              router.candidates.some((row) => row !== entry && row.priority === next)
            )
              next++;
            entry.priority = next;
          }
          changed();
          paintCard();
        },
        previous === undefined || writing > 0,
      );
      sameControl.append(
        el('span', 'mr-meta', tr('Same priority as previous', '이전과 같은 우선순위')),
      );
      actions.append(sameControl);
    }
    actions.append(
      button(
        `drop:${entry.modelId}`,
        '✕',
        () => {
          router.candidates.splice(index, 1);
          const next = router.candidates[index] ?? router.candidates[index - 1];
          nextFocus = next ? `drop:${next.modelId}` : `mode:${router.strategy}`;
          live.textContent = tr(`${name} removed`, `${name} 제거됨`);
          changed();
          paintCard();
        },
        {
          className: 'mr-icon',
          label: tr(`Remove ${name} from this router`, `이 라우터에서 ${name} 제거`),
          write: true,
        },
      ),
    );
    line.append(actions);
    item.append(line);
    return item;
  }
  /** Models that are on but missing from this router. They are only shown; adding stays a choice. */
  function unranked(router: Router): PanelNode {
    const box = el('section', 'mr-unranked');
    const ranked = isRanked(router.strategy);
    const title = ranked
      ? tr('On, not ranked in this router', '켜져 있지만 이 라우터 순위에 없음')
      : tr('On, not in this router', '켜져 있지만 이 라우터에 없음');
    const usable = (model: RegisteredModel) =>
      accounts.some((account) => account.id === model.accountId && !account.blocked);
    const enabledNotRanked = models.filter((model) => model.enabled && !rankOf(router, model.id));
    const purposeMatched = enabledNotRanked.filter((model) =>
      modelFitsPurpose(router.purpose, model),
    );
    const exceptions =
      router.purpose === 'chat'
        ? purposeMatched.filter((model) => modelPurposeOf(model) !== 'chat')
        : [];
    const waiting = purposeMatched.filter(
      (model) => showOtherCandidates || !exceptions.includes(model),
    );
    const excludedCount = enabledNotRanked.filter(
      (model) =>
        !modelFitsPurpose(router.purpose, model) ||
        (router.purpose === 'chat' && !showOtherCandidates && modelPurposeOf(model) !== 'chat'),
    ).length;
    const offered = waiting.filter(usable);
    const refused = waiting.filter((model) => !usable(model));
    const full = router.candidates.length >= 8192;
    const list = el('ul', 'mr-list');
    list.setAttribute('aria-label', title);
    const row = (model: RegisteredModel, next: RegisteredModel | undefined) => {
      const account = accounts.find((entry) => entry.id === model.accountId);
      const name = modelName(model.id);
      const item = el('li', 'mr-item');
      const line = el('div', 'mr-row mr-offer');
      const main = el('div', 'mr-main');
      main.append(
        el('span', 'mr-offer-name', name),
        el(
          'span',
          'mr-meta',
          account && account.provider !== account.label
            ? `${account.provider} · ${account.label}`
            : (account?.label ?? model.accountId),
        ),
      );
      const offerModality = modelModalityOf(model);
      if (needsConfirm(offerModality, model.classificationSource)) {
        const chips = el('span', 'mr-chips');
        chips.append(
          el('span', 'mr-chip mr-chip-modality', modalityLabel(offerModality, model.subModality)),
        );
        main.append(chips);
      }
      line.append(
        main,
        button(
          `add:${model.id}`,
          tr('+ Add', '+ 추가'),
          () => {
            addEntry(router, model.id);
            // With nothing left to add, continue with the new entry, or with the mode if unordered.
            nextFocus = next
              ? `add:${next.id}`
              : ranked
                ? `drag:${model.id}`
                : `mode:${router.strategy}`;
            live.textContent = tr(
              `${name} added as ${router.candidates.length}`,
              `${name}: ${router.candidates.length}번째로 추가됨`,
            );
            changed();
            paintCard();
          },
          {
            className: 'mr-btn mr-btn-small',
            label: tr(`Add ${name}`, `${name} 추가`),
            write: true,
            disabled: full,
          },
        ),
      );
      item.append(line);
      return item;
    };
    const rows = () => {
      const words = modelSearch.toLowerCase().split(/\s+/u);
      const open = offered.filter((model) => {
        const account = accounts.find((entry) => entry.id === model.accountId);
        const text =
          `${model.id} ${model.displayName ?? ''} ${account?.provider ?? ''} ${account?.label ?? ''}`.toLowerCase();
        return words.every((word) => text.includes(word));
      });
      const note = !models.some((model) => model.enabled)
        ? tr('Turn on models on the Models page first.', '먼저 모델 페이지에서 모델을 켜세요.')
        : !purposeMatched.length
          ? tr('Every model that is on is already here.', '켜진 모델이 모두 추가되어 있습니다.')
          : !open.length && modelSearch
            ? tr('No models that are on match.', '켜진 모델 중 일치하는 항목이 없습니다.')
            : open.length > 50
              ? tr(
                  `${open.length - 50} more. Search to narrow the list.`,
                  `${open.length - 50}개 더 있습니다. 검색으로 좁히세요.`,
                )
              : '';
      return [
        ...open.slice(0, 50).map((model, at) => row(model, open[at + 1] ?? open[at - 1])),
        ...(note ? [el('li', 'mr-empty', note)] : []),
      ];
    };
    const head = el('div', 'mr-main');
    head.append(el('h3', 'mr-group-title', title));
    if (offered.length)
      head.append(
        el(
          'span',
          'mr-hint',
          full
            ? tr('This router is full (8192 models).', '이 라우터가 가득 찼습니다(모델 8192개).')
            : ranked
              ? tr(
                  'Not used by this router until you add them. Added models go last.',
                  '추가하기 전에는 이 라우터에서 사용하지 않습니다. 추가하면 마지막 순위가 됩니다.',
                )
              : tr(
                  'Not used by this router until you add them.',
                  '추가하기 전에는 이 라우터에서 사용하지 않습니다.',
                ),
        ),
      );
    if (excludedCount > 0)
      head.append(
        el(
          'p',
          'mr-hint',
          router.purpose === 'chat'
            ? tr(
                `${count(excludedCount)} non-chat excluded`,
                `비-채팅 ${count(excludedCount)}개 제외됨`,
              )
            : tr(
                `${count(excludedCount)} different purpose excluded`,
                `다른 용도 ${count(excludedCount)}개 제외됨`,
              ),
        ),
      );
    box.append(head);
    if (exceptions.length > 0) {
      const toggleNode = button(
        'show-other-candidates',
        tr('Show unclassified / other', '미분류 / 기타 표시'),
        () => {
          showOtherCandidates = !showOtherCandidates;
          paintCard();
        },
        { className: showOtherCandidates ? 'mr-btn mr-btn-primary' : 'mr-btn' },
      );
      toggleNode.setAttribute('aria-pressed', String(showOtherCandidates));
      box.append(toggleNode);
    }
    if (offered.length > 6 || modelSearch)
      box.append(
        field(
          'picker-search',
          tr('Search models that are on', '켜진 모델 검색'),
          modelSearch,
          (value) => {
            modelSearch = value.trim();
            paint(list, ...rows());
          },
          { type: 'search', write: false },
        ),
      );
    if (offered.length)
      box.append(
        button(
          'add-matching',
          tr('Add all matching models', '검색 결과 모두 추가'),
          () => {
            const words = modelSearch.toLowerCase().split(/\s+/u);
            for (const model of offered) {
              const account = accounts.find((entry) => entry.id === model.accountId);
              const text = [
                model.id,
                model.displayName ?? '',
                account?.provider ?? '',
                account?.label ?? '',
              ]
                .join(' ')
                .toLowerCase();
              if (words.every((word) => text.includes(word))) addEntry(router, model.id);
            }
            nextFocus = `mode:${router.strategy}`;
            live.textContent = tr(
              `${router.candidates.length} models in this router`,
              `라우터에 모델 ${router.candidates.length}개`,
            );
            changed();
            paintCard();
          },
          { write: true, disabled: full },
        ),
      );
    const items = rows();
    if (items.length) {
      list.append(...items);
      box.append(list);
    }
    if (refused.length) {
      const names = refused.slice(0, 5).map((model) => modelName(model.id));
      if (refused.length > 5) names.push(`+${refused.length - 5}`);
      box.append(
        el(
          'p',
          'mr-hint',
          tr(
            `Cannot be added: ${names.join(', ')}. Their accounts cannot be used. See the Models page.`,
            `추가할 수 없음: ${names.join(', ')}. 계정을 사용할 수 없습니다. 모델 페이지를 확인하세요.`,
          ),
        ),
      );
    }
    return box;
  }
  function paintTabs() {
    paint(
      regions.tabs,
      ...routers.map((router, index) => {
        const node = button(
          `tab:${index}`,
          routerName(router),
          () => {
            current = router;
            modelSearch = '';
            showOtherCandidates = false;
            expanded.delete('delete-router');
            paintRouting();
          },
          { className: 'mr-tab' },
        );
        node.setAttribute('aria-pressed', String(router === current));
        if (!router.enabled) node.append(el('span', 'mr-meta', tr(' off', ' 꺼짐')));
        return node;
      }),
      button(
        'new-router',
        tr('+ New router', '+ 새 라우터'),
        () => {
          current = newRouter();
          routers.push(current);
          nextFocus = 'router-name';
          changed();
          paintRouting();
        },
        { className: 'mr-tab mr-tab-new', write: true, disabled: routers.length >= 128 },
      ),
    );
  }
  function paintCard() {
    const router = current;
    if (!router) {
      paint(
        regions.card,
        el(
          'p',
          'mr-empty',
          tr(
            'No routers yet. Create one, then rank the models it should try.',
            '라우터가 없습니다. 새로 만든 후 시도할 모델의 순위를 정하세요.',
          ),
        ),
      );
      return;
    }
    const card = el('section', 'mr-card');
    const head = el('div', 'mr-card-head');
    const name = field(
      'router-name',
      tr('Router name', '라우터 이름'),
      router.displayName ?? '',
      (value) => {
        if (value.trim()) router.displayName = value;
        else delete router.displayName;
        changed();
        paintTabs();
      },
    );
    const id = el('div', 'mr-id');
    id.append(
      el('span', 'mr-hint', tr('Use as "model" in API calls', 'API 호출의 "model" 값')),
      el('code', 'mr-code', router.id),
      el('span', 'mr-chip mr-chip-purpose', purposeLabel(router.purpose, true)),
      button('copy-router', tr('Copy', '복사'), () => void copyId(router.id), {
        className: 'mr-btn mr-btn-small',
        label: tr(`Copy ${router.id}`, `${router.id} 복사`),
      }),
    );
    const state = el('div', 'mr-id');
    state.append(
      el(
        'span',
        'mr-hint',
        router.enabled ? tr('Router on', '라우터 켜짐') : tr('Router off', '라우터 꺼짐'),
      ),
      toggle('router-on', tr('Router on', '라우터 켜기'), router.enabled, () => {
        router.enabled = !router.enabled;
        changed();
        paintRouting();
      }),
    );
    const purposeSelector = choose(
      'router-purpose',
      tr('Router purpose', '라우터 용도'),
      router.purpose,
      PURPOSES.map((value) => ({ value, label: purposeLabel(value) })),
      (value) => {
        if (!isPurpose(value)) return;
        router.purpose = value;
        showOtherCandidates = false;
        changed();
        paintTabs();
        paintCard();
      },
      true,
    );
    head.append(name, purposeSelector, id, state);
    const modes = el('div', 'mr-segments');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', tr('How to choose a model', '모델 선택 방식'));
    for (const option of strategies()) {
      const node = button(
        `mode:${option.value}`,
        option.label,
        () => {
          // Separate stages would silently turn weights and speed into strict priority.
          if (isRanked(router.strategy) && !isRanked(option.value))
            for (const entry of router.candidates) entry.priority = 0;
          router.strategy = option.value;
          changed();
          paintCard();
        },
        { className: 'mr-segment', write: true },
      );
      node.setAttribute('aria-pressed', String(option.value === router.strategy));
      modes.append(node);
    }
    const ranked = isRanked(router.strategy);
    const grouped = !ranked && new Set(router.candidates.map((entry) => entry.priority)).size > 1;
    const explain = el(
      'p',
      'mr-explain',
      grouped
        ? tr(
            `${router.strategy === 'weighted' ? 'Shares requests by weight' : 'Prefers the fastest model'} inside group 1. Later groups are used only after every model in the earlier group has failed.`,
            `그룹 1 안에서 ${router.strategy === 'weighted' ? '가중치에 따라 요청을 나눕니다' : '가장 빠른 모델을 우선합니다'}. 다음 그룹은 앞 그룹의 모델이 모두 실패했을 때만 사용합니다.`,
          )
        : (strategies().find((option) => option.value === router.strategy)?.text ?? ''),
    );
    const singletonHint =
      router.strategy === 'jev'
        ? el(
            'p',
            'mr-hint',
            tr(
              'Jev Choice only considers targets in the lowest numeric priority and best verification tier. If that group has one target, Jev is skipped and that target is tried first. Saved priorities are never renumbered automatically; use the same-priority control to create a tie.',
              'Jev Choice는 숫자가 가장 낮은 우선순위와 그 안에서 가장 검증된 등급의 대상만 고려합니다. 그 그룹에 대상이 하나뿐이면 Jev를 건너뛰고 그 대상부터 시도합니다. 저장된 우선순위는 자동으로 다시 번호가 매겨지지 않으며, 동일 우선순위 컨트롤로 같은 순위를 만들 수 있습니다.',
            ),
          )
        : null;
    const incompatible = router.candidates.flatMap((entry) => {
      const model = modelsById.get(entry.modelId);
      return model && !modelFitsPurpose(router.purpose, model) ? [{ entry, model }] : [];
    });
    const incompatibleNodes: PanelNode[] = [];
    if (incompatible.length) {
      const box = el('div', 'mr-callout mr-incompatible');
      const summary = el(
        'p',
        '',
        tr(
          `${count(incompatible.length)} saved models are incompatible with this ${purposeLabel(router.purpose, true)} and are skipped at runtime. They stay saved until you remove them.`,
          `저장된 모델 ${count(incompatible.length)}개가 이 ${purposeLabel(router.purpose, true)}와 호환되지 않아 실행 시 건너뜁니다. 제거하기 전까지 저장된 상태로 유지됩니다.`,
        ),
      );
      const reviewKey = `incompatible:${router.id}`;
      const open = expanded.has(reviewKey);
      const review = button(
        reviewKey,
        open
          ? tr(
              `Hide incompatible (${count(incompatible.length)})`,
              `호환되지 않는 항목 숨기기 (${count(incompatible.length)})`,
            )
          : tr(
              `Review incompatible (${count(incompatible.length)})`,
              `호환되지 않는 항목 검토 (${count(incompatible.length)})`,
            ),
        () => {
          if (!expanded.delete(reviewKey)) expanded.add(reviewKey);
          paintCard();
        },
        { className: 'mr-btn mr-btn-small' },
      );
      review.setAttribute('aria-expanded', String(open));
      box.append(summary, review);
      if (open) {
        const rowsList = el('ul', 'mr-list');
        for (const { entry, model } of incompatible.slice(0, 50)) {
          const item = el('li', 'mr-item');
          const row = el('div', 'mr-row');
          const main = el('div', 'mr-main');
          main.append(el('span', 'mr-name', modelName(model.id)));
          const itemChips = el('span', 'mr-chips');
          itemChips.append(
            el(
              'span',
              'mr-chip mr-chip-modality',
              modalityLabel(modelModalityOf(model), model.subModality),
            ),
            el(
              'span',
              'mr-chip mr-chip-warn',
              tr('Incompatible saved entry', '호환되지 않는 저장 항목'),
            ),
          );
          main.append(itemChips);
          row.append(
            main,
            button(
              `remove-incompatible:${entry.modelId}`,
              tr('Remove', '제거'),
              () => {
                router.candidates = router.candidates.filter(
                  (candidate) => candidate.modelId !== entry.modelId,
                );
                changed();
                paintCard();
              },
              {
                className: 'mr-btn mr-btn-small mr-btn-danger',
                write: true,
                label: tr(
                  `Remove incompatible ${modelName(model.id)}`,
                  `호환되지 않는 ${modelName(model.id)} 제거`,
                ),
              },
            ),
          );
          item.append(row);
          rowsList.append(item);
        }
        if (incompatible.length > 50)
          box.append(
            el(
              'p',
              'mr-hint',
              tr(
                `Showing 50 of ${count(incompatible.length)}. Use Remove all incompatible or edit the router candidates.`,
                `${count(incompatible.length)}개 중 50개만 표시합니다. 호환되지 않는 항목 모두 제거를 사용하거나 라우터 후보를 편집하세요.`,
              ),
            ),
          );
        if (incompatible.length > 0) box.append(rowsList);
        const confirmKey = `incompatible-confirm:${router.id}`;
        const confirming = expanded.has(confirmKey);
        box.append(
          button(
            'incompatible-remove-all',
            confirming
              ? tr(
                  `Confirm: remove all incompatible (${count(incompatible.length)})`,
                  `확인: 호환되지 않는 항목 모두 제거 (${count(incompatible.length)})`,
                )
              : tr(
                  `Remove all incompatible (${count(incompatible.length)})`,
                  `호환되지 않는 항목 모두 제거 (${count(incompatible.length)})`,
                ),
            () => {
              if (!confirming) {
                expanded.add(confirmKey);
                paintCard();
                return;
              }
              expanded.delete(confirmKey);
              router.candidates = router.candidates.filter((candidate) => {
                const model = modelsById.get(candidate.modelId);
                return !model || modelFitsPurpose(router.purpose, model);
              });
              changed();
              paintCard();
            },
            { className: 'mr-btn mr-btn-danger mr-btn-small', write: true },
          ),
        );
      }
      incompatibleNodes.push(box);
    }
    const list = el('ol', 'mr-list');
    list.setAttribute(
      'aria-label',
      ranked ? tr('Ranked models', '모델 순위') : tr('Models in this router', '이 라우터의 모델'),
    );
    // Count eligible predecessors once. Rechecking every prefix for every row was cubic in the
    // catalogue size because callable() also resolves the model binding.
    let before = 0;
    rowNodes = router.candidates.map((entry, index) => {
      const row = entryRow(router, entry, index, ranked || grouped, before);
      if (callable(entry)) before++;
      return row;
    });
    if (rowNodes.length) list.append(...rowNodes);
    else
      list.append(
        el(
          'li',
          'mr-empty',
          tr('Add at least one model below.', '아래에서 모델을 하나 이상 추가하세요.'),
        ),
      );
    const nodes: PanelNode[] = [modes, explain, singletonHint, ...incompatibleNodes, list].filter(
      (node): node is PanelNode => node !== null,
    );
    if (router.purpose !== 'chat')
      nodes.push(
        el(
          'p',
          'mr-hint',
          tr(
            'Non-chat router purposes are saved as configuration only and are not executed by chat requests yet.',
            '비채팅 라우터 용도는 설정으로만 저장되며 아직 채팅 요청으로 실행되지 않습니다.',
          ),
        ),
      );
    if (router.unreadable)
      nodes.unshift(
        el(
          'div',
          'mr-callout',
          tr(
            'The saved settings of this router could not be read, so it is off and calls nothing. Add models, turn it on and save, or delete it.',
            '이 라우터의 저장된 설정을 읽을 수 없어 꺼져 있으며 아무 모델도 호출하지 않습니다. 모델을 추가하고 켠 후 저장하거나 삭제하세요.',
          ),
        ),
      );
    const active = router.candidates.filter(callable).length;
    if (active > router.maxAttempts) {
      const limit = el('div', 'mr-callout');
      limit.append(
        el(
          'span',
          '',
          tr(
            `This router stops after ${router.maxAttempts} tries, but has ${active} models.`,
            `이 라우터는 모델이 ${active}개지만 ${router.maxAttempts}번 시도 후 중단합니다.`,
          ),
        ),
        button(
          'try-all',
          active > 32
            ? tr('Allow up to 32 tries', '최대 32번 시도하도록 변경')
            : tr('Allow all', '모두 시도하도록 변경'),
          () => {
            router.maxAttempts = 32;
            nextFocus = `mode:${router.strategy}`;
            changed();
            paintCard();
          },
          { className: 'mr-btn mr-btn-small', write: true, disabled: router.maxAttempts >= 32 },
        ),
      );
      nodes.push(limit);
    }
    nodes.push(unranked(router));
    nodes.push(
      disclosure(
        'router-advanced',
        tr('Advanced settings', '고급 설정'),
        () => {
          const grid = el('div', 'mr-grid');
          grid.append(
            field(
              'router-id',
              tr('Router ID', '라우터 ID'),
              router.id,
              (value) => {
                router.id = value.trim();
                changed();
              },
              {
                hint: tr(
                  'Apps that use the old ID stop working.',
                  '이전 ID를 쓰는 앱은 더 이상 동작하지 않습니다.',
                ),
              },
            ),
            field(
              'router-attempts',
              tr('Most tries per request', '요청당 최대 시도'),
              String(router.maxAttempts),
              (value) => {
                router.maxAttempts = Number(value);
                changed();
              },
              { type: 'number', min: 1, max: 32 },
            ),
            field(
              'router-timeout',
              tr('Total time limit (ms)', '전체 시간 제한(ms)'),
              String(router.totalTimeoutMs),
              (value) => {
                router.totalTimeoutMs = Number(value);
                changed();
              },
              { type: 'number', min: 500, max: 120000 },
            ),
          );
          const nodes: PanelNode[] = [grid];
          if (router.strategy === 'jev') {
            const label = tr('Send request text to Jev', '요청 내용을 Jev에 전송');
            const share = checkbox('router-share', label, router.sharePrompt, (on) => {
              router.sharePrompt = on;
              changed();
            });
            share.append(el('span', '', label));
            nodes.push(share);
          }
          const confirming = expanded.has('delete-router');
          nodes.push(
            button(
              'delete-router',
              confirming
                ? tr('Confirm: delete this router', '확인: 이 라우터 삭제')
                : tr('Delete router', '라우터 삭제'),
              () => {
                if (!confirming) {
                  expanded.add('delete-router');
                  paintCard();
                  return;
                }
                expanded.delete('delete-router');
                routers = routers.filter((entry) => entry !== router);
                current = routers[0];
                nextFocus = 'new-router';
                changed();
                paintRouting();
              },
              { className: 'mr-btn mr-btn-danger', write: true },
            ),
          );
          return nodes;
        },
        paintCard,
      ),
    );
    if (!signalsLoads.has(router.id)) loadSignals(router.id, paintCard);
    nodes.push(
      disclosure(
        `jev-signals:${router.id}`,
        tr('Signals sent to Jev', 'Jev에 전달한 신호'),
        () => signalsSection(router.id, paintCard),
        paintCard,
      ),
    );
    card.append(head, ...nodes);
    paint(regions.card, card);
  }
  /** The first problem that would make the server refuse the whole set. */
  function invalid(): string {
    const ids = new Set<string>();
    for (const router of routers) {
      const name = routerName(router);
      if (!router.candidates.length)
        return tr(
          `Add a model to ${name} before saving.`,
          `저장하기 전에 ${name}에 모델을 추가하세요.`,
        );
      if (!isId(router.id) || ids.has(router.id) || models.some((model) => model.id === router.id))
        return tr(
          `${name} needs a unique ID without spaces.`,
          `${name}에는 공백 없는 고유 ID가 필요합니다.`,
        );
      ids.add(router.id);
      if (
        !inside(router.maxAttempts, 1, 32) ||
        !inside(router.totalTimeoutMs, 500, 120000) ||
        router.candidates.some((entry) => !inside(entry.weight, 1, 1000))
      )
        return tr(
          `Check the numbers in ${name}: 1–32 tries, 500–120000 ms, weights 1–1000.`,
          `${name}의 숫자를 확인하세요: 시도 1–32, 시간 500–120000ms, 가중치 1–1000.`,
        );
    }
    return '';
  }
  function paintSave() {
    if (!dirty()) {
      paint(regions.save);
      regions.save.setAttribute('class', 'mr-hidden');
      return;
    }
    regions.save.setAttribute('class', 'mr-save');
    const problem = oldServer
      ? tr(
          'Update the server and refresh before saving.',
          '저장하기 전에 서버를 업데이트하고 새로고침하세요.',
        )
      : invalid();
    paint(
      regions.save,
      el('span', 'mr-main', problem || tr('Unsaved changes', '저장하지 않은 변경 사항')),
      button(
        'discard',
        conflict
          ? tr('Drop my edits and load latest', '편집 취소하고 최신 상태 불러오기')
          : tr('Discard', '취소'),
        () =>
          void act(async () => {
            acceptRouters(await readRouters());
            notify('');
          }, paintRouting),
        { disabled: writing > 0 },
      ),
      button(
        'save',
        writing > 0 ? tr('Saving…', '저장 중…') : tr('Save', '저장'),
        () =>
          void act(async () => {
            await saveRouters();
            notify(
              tr('Saved. New requests use this order.', '저장했습니다. 새 요청부터 적용됩니다.'),
              'ok',
            );
          }, paintRouting),
        {
          className: 'mr-btn mr-btn-primary',
          write: true,
          disabled: writing > 0 || Boolean(problem),
        },
      ),
    );
  }
  function paintRouting() {
    if (!alive || !loaded) return;
    paintTabs();
    paintCard();
    paintSave();
  }
  async function loadRouting() {
    await readInTurn(async () => {
      const [modelData, routerData, accountData] = await Promise.all([
        request('registered-models'),
        request('router-models'),
        // Labels only; a reader without provider access still sees and edits routers.
        request('provider-accounts').catch((error: unknown) => {
          // Any other failure during a refresh keeps the labels that are already shown.
          const code = error instanceof Error ? error.message : '';
          if (code === 'disposed' || (loaded && code !== 'denied')) throw error;
          return undefined;
        }),
      ]);
      const nextModels = parseModels(modelData);
      const nextRouters = parseRouters(routerData);
      accounts = parseAccounts(modelData, accountData);
      healthStorage = parseHealthStorage(modelData);
      acceptModels(nextModels);
      // Edits made while this was loading stay; saving them still checks the generation.
      if (!loaded || !dirty()) acceptRouters(nextRouters);
      oldServer = false;
      loaded = true;
      paintRouting();
    });
  }

  let embeddingBusy = false;
  let embeddingPage = 0;
  function paintEmbeddingSection(value: unknown) {
    embeddingSection.replaceChildren();
    const state = obj(value);
    embeddingSection.setAttribute(
      'class',
      state?.available === true ? 'mr-card' : 'mr-card mr-hidden',
    );
    if (state?.available !== true) return;
    const config = obj(state.routing);
    const bindings = Array.isArray(state.models) ? state.models.map(obj) : [];
    if (
      !config ||
      !Array.isArray(state.models) ||
      (state.bindingLimit !== undefined && !inside(state.bindingLimit, 1, 8192)) ||
      bindings.some((row) => {
        const execution = obj(row?.execution);
        return (
          !row ||
          !isId(row.accountId) ||
          typeof row.enabled !== 'boolean' ||
          row.upstreamModelId !== 'text-embedding-3-small' ||
          row.family !== 'text-embedding-3-small' ||
          row.dimensions !== 1536 ||
          !execution ||
          Object.keys(execution).length !== 4 ||
          execution.liveEndpoint !== '/v1/embeddings' ||
          execution.canActivate !== true ||
          execution.requiresConfirmation !== false ||
          execution.routingEligibility !== (row.enabled ? 'eligible' : 'model_disabled')
        );
      }) ||
      !Array.isArray(config.candidates) ||
      config.candidates.length > 3 ||
      !config.candidates.every(isId) ||
      !inside(config.generation, 0, Number.MAX_SAFE_INTEGER) ||
      !inside(config.maxAttempts, 1, 3) ||
      !inside(config.totalTimeoutMs, 500, 30000) ||
      typeof config.liabilityCeilingUsd !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,8})?$/u.test(config.liabilityCeilingUsd)
    ) {
      embeddingSection.append(
        el(
          'p',
          'mr-callout',
          tr('Embedding configuration unavailable.', '임베딩 설정을 사용할 수 없습니다.'),
        ),
      );
      return;
    }
    embeddingSection.append(
      el('h3', 'mr-title', tr('Embeddings · OpenAI', '임베딩 · OpenAI')),
      el('p', 'mr-sub', 'text-embedding-3-small · 1536 · /v1/embeddings'),
    );
    const mutate = async (path: string, body: unknown) => {
      if (embeddingBusy || locked()) return;
      embeddingBusy = true;
      try {
        const next = await request(path, body);
        if (alive) paintEmbeddingSection(next);
      } catch (error) {
        notify(failureText(error), 'bad');
      } finally {
        embeddingBusy = false;
      }
    };
    if (env.mode === 'models') {
      embeddingPage = Math.min(embeddingPage, Math.max(0, Math.ceil(bindings.length / 128) - 1));
      const creationLimit = typeof state.bindingLimit === 'number' ? state.bindingLimit : undefined;
      if (creationLimit !== undefined)
        embeddingSection.append(
          el(
            'p',
            'mr-hint',
            tr(
              `${count(bindings.length)} saved · New binding limit: ${count(creationLimit)}. Disabled bindings still occupy a place.`,
              `${count(bindings.length)}개 저장됨 · 새 바인딩 한도: ${count(creationLimit)}개. 꺼진 바인딩도 자리를 차지합니다.`,
            ),
          ),
        );
      embeddingSection.append(
        el(
          'p',
          'mr-hint',
          tr(
            'Activation does not change routing. Only registered OpenAI accounts are supported.',
            '활성화해도 라우팅은 변경되지 않습니다. 등록된 OpenAI 계정만 지원합니다.',
          ),
        ),
      );
      for (const row of bindings.slice(embeddingPage * 128, (embeddingPage + 1) * 128)) {
        if (!row) continue;
        const id = str(row.accountId);
        const line = el('div', 'mr-actions');
        line.append(
          el('span', 'mr-sub', `${id} · ${row.enabled ? tr('On', '켜짐') : tr('Off', '꺼짐')}`),
          button(
            `embedding-${id}`,
            row.enabled
              ? tr(`Disable embedding ${id}`, `임베딩 끄기 ${id}`)
              : tr(`Enable embedding ${id}`, `임베딩 켜기 ${id}`),
            () =>
              void mutate('registered-models/write', {
                action: 'embedding-activation',
                accountId: id,
                enabled: !row.enabled,
              }),
            { write: true },
          ),
        );
        embeddingSection.append(line);
      }
      if (bindings.length > 128)
        embeddingSection.append(
          button(
            'embedding-previous',
            tr('Previous embedding bindings', '이전 임베딩 바인딩'),
            () => {
              embeddingPage--;
              paintEmbeddingSection(value);
            },
            { disabled: embeddingPage === 0 },
          ),
          el('span', 'mr-hint', `${embeddingPage + 1} / ${Math.ceil(bindings.length / 128)}`),
          button(
            'embedding-next',
            tr('Next embedding bindings', '다음 임베딩 바인딩'),
            () => {
              embeddingPage++;
              paintEmbeddingSection(value);
            },
            { disabled: (embeddingPage + 1) * 128 >= bindings.length },
          ),
        );
      let accountId = '';
      embeddingSection.append(
        field(
          'embedding-account',
          tr('Registered OpenAI account ID', '등록된 OpenAI 계정 ID'),
          '',
          (value) => {
            accountId = value;
          },
        ),
        button(
          'embedding-add',
          tr('Enable embedding binding', '임베딩 바인딩 켜기'),
          () =>
            void mutate('registered-models/write', {
              action: 'embedding-activation',
              accountId,
              enabled: true,
            }),
          {
            write: true,
            disabled: creationLimit !== undefined && bindings.length >= creationLimit,
          },
        ),
      );
    } else {
      let candidates = config.candidates.join(', '),
        maxAttempts = String(config.maxAttempts),
        timeout = String(config.totalTimeoutMs),
        ceiling = config.liabilityCeilingUsd;
      embeddingSection.append(
        el(
          'p',
          'mr-hint',
          tr(
            'Ordered account IDs, at most three. Models alone activates bindings. Fallback stops after possible upstream contact.',
            '계정 ID 순서, 최대 3개. 바인딩 활성화는 모델 화면에서만 가능합니다. 업스트림 접촉 가능성이 있으면 폴백을 중지합니다.',
          ),
        ),
        field(
          'embedding-candidates',
          tr('Embedding route candidates', '임베딩 라우트 후보'),
          candidates,
          (value) => {
            candidates = value;
          },
        ),
        field(
          'embedding-attempts',
          tr('Embedding maximum attempts', '임베딩 최대 시도'),
          maxAttempts,
          (value) => {
            maxAttempts = value;
          },
          { type: 'number', min: 1, max: 3 },
        ),
        field(
          'embedding-timeout',
          tr('Embedding total timeout (ms)', '임베딩 총 제한 시간 (ms)'),
          timeout,
          (value) => {
            timeout = value;
          },
          { type: 'number', min: 500, max: 30000 },
        ),
        field(
          'embedding-ceiling',
          tr('Embedding liability ceiling per attempt (USD)', '임베딩 시도당 책임 한도 (USD)'),
          ceiling,
          (value) => {
            ceiling = value;
          },
        ),
        button(
          'embedding-save',
          tr('Save embedding routing', '임베딩 라우팅 저장'),
          () =>
            void mutate('router-models/save', {
              action: 'embedding-routing',
              expectedGeneration: config.generation,
              candidates: candidates
                .split(',')
                .map((value) => value.trim())
                .filter(Boolean),
              maxAttempts: Number(maxAttempts),
              totalTimeoutMs: Number(timeout),
              liabilityCeilingUsd: ceiling,
            }),
          { write: true },
        ),
      );
    }
  }
  const embeddingSection = el('section', 'mr-card mr-hidden');
  function dispose() {
    alive = false;
    issuesRefreshId++;
    lifecycle.abort();
    stopScans();
  }
  async function start(refresh: boolean) {
    notify('');
    asking = false;
    if (env.mode === 'models') activeIssueCode = undefined;
    if (!writing) outcome = undefined;
    const waiting = env.mode === 'models' ? regions.empty : regions.card;
    if (!loaded) waiting.replaceChildren(el('p', 'mr-empty', tr('Loading…', '로딩')));
    try {
      await (env.mode === 'models' ? loadModels(refresh) : loadRouting());
    } catch (error) {
      if (!alive) return;
      if (!loaded) waiting.replaceChildren();
      // An older server can be met here; Save must show that at once.
      else if (env.mode === 'routing') paintSave();
      notify(failureText(error), 'bad');
    }
  }
  const header = el('div', 'mr-header');
  const titles = el('div', 'mr-main');
  if (env.heading !== false)
    titles.append(
      el(
        'h2',
        'mr-title',
        env.mode === 'models' ? tr('Models', '모델') : tr('Routing & Fallback', '라우팅 및 폴백'),
      ),
    );
  titles.append(
    env.mode === 'models'
      ? regions.summary
      : el(
          'p',
          'mr-sub',
          tr(
            'Each router has its own ranking of the models you turned on.',
            '라우터마다 켜 둔 모델의 순위를 따로 정합니다.',
          ),
        ),
  );
  header.append(
    titles,
    button('refresh', tr('Refresh', '새로고침'), () => {
      // An older server blocks saving, so a refresh must stay possible; it keeps the edits.
      if (env.mode === 'routing' && dirty() && !oldServer) {
        notify(
          tr('Save or discard your changes first.', '먼저 변경 사항을 저장하거나 취소하세요.'),
          'bad',
        );
        return;
      }
      void start(true);
    }),
  );
  const body =
    env.mode === 'models'
      ? [
          regions.issues,
          regions.modalityTabs,
          regions.toolbar,
          regions.groups,
          regions.empty,
          regions.bulk,
          regions.more,
        ]
      : [regions.tabs, regions.card, regions.save];
  root.replaceChildren(
    header,
    ...(env.canWrite
      ? []
      : [
          el(
            'div',
            'mr-callout',
            tr('You can view this, but not change it.', '보기만 가능하며 변경할 수 없습니다.'),
          ),
        ]),
    noticeRegion,
    live,
    ...body,
    dialogRegion,
    embeddingSection,
  );
  void start(false);
  return { dispose };
}
