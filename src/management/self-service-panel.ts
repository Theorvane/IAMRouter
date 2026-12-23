import type { DashboardNode } from './builtin-management-dashboard.ts';

/** Browser DTOs for the self-service contract; keep server modules out of browser builds. */
interface RegisteredModel {
  id: string;
  accountId: string;
  upstreamModelId: string;
  displayName?: string;
  basePath: string;
  enabled: boolean;
  capabilities: ('text' | 'tools')[];
  maxInputTokens: number;
  maxOutputTokens: number;
  liabilityCeilingUsd: string;
  timeoutMs: number;
}
interface RouterModel {
  id: string;
  displayName?: string;
  enabled: boolean;
  strategy: 'priority' | 'weighted' | 'latency' | 'jev';
  candidates: { modelId: string; priority: number; weight: number }[];
  maxAttempts: number;
  totalTimeoutMs: number;
  sharePrompt: boolean;
}

/** Browser-session admission only; the server remains the authoritative limiter. */
export function createProviderDiscoverySession(now: () => number = Date.now, scope = '') {
  let calls: number[] = [];
  let limitedUntil = 0;
  let generation = 0;
  const cache = new Map<string, { ids: string[]; at: number }>();
  const pending = new Map<string, { signal: AbortSignal; result: Promise<string[]> }>();
  return {
    scope,
    clear() {
      generation++;
      cache.clear();
      pending.clear();
      calls = [];
      limitedUntil = 0;
    },
    async discover(
      key: string,
      automatic: boolean,
      signal: AbortSignal,
      task: () => Promise<string[]>,
    ) {
      if (signal.aborted) throw new Error('disposed');
      const time = now();
      const saved = cache.get(key);
      if (automatic && saved && time - saved.at < 300000) return [...saved.ids];
      const active = pending.get(key);
      if (active && !active.signal.aborted) return active.result;
      calls = calls.filter((at) => time - at < 60000);
      if (time < limitedUntil) throw new Error('limited');
      // At most six automatic / eight total discoveries per rolling minute,
      // preserving at least four slots of the shared twelve-slot server window.
      if (calls.length >= (automatic ? 6 : 8)) throw new Error('deferred');
      calls.push(time);
      const epoch = generation;
      const result = task()
        .then((ids) => {
          if (signal.aborted || generation !== epoch) throw new Error('disposed');
          if (cache.size >= 64) {
            const first = cache.keys().next().value;
            if (first !== undefined) cache.delete(first);
          }
          cache.set(key, { ids: [...ids], at: now() });
          return ids;
        })
        .catch((error: unknown) => {
          if (error instanceof Error && error.message === 'limited') limitedUntil = now() + 60000;
          throw error;
        })
        .finally(() => {
          if (pending.get(key)?.result === result) pending.delete(key);
        });
      pending.set(key, { signal, result });
      return result;
    },
  };
}

export interface SelfServicePanelEnv {
  readonly root: DashboardNode;
  readonly document: {
    createElement(tag: string): DashboardNode;
    readonly activeElement?: DashboardNode | null;
    readonly body?: DashboardNode;
  };
  readonly mode: 'models' | 'routing' | 'playground';
  readonly canWrite: boolean;
  readonly locale: 'en' | 'ko';
  readonly discoverySession?: ReturnType<typeof createProviderDiscoverySession>;
  readonly providerCatalog?: readonly {
    kind: string;
    name: string;
    protocol: string;
    authMechanism: string;
    apiBasePath: string;
  }[];
  readonly unauthorized: () => void;
  readonly copy?: (text: string) => Promise<void>;
  readonly request: (
    path: string,
    init?: { readonly method: 'POST'; readonly body: unknown; readonly signal?: AbortSignal },
  ) => Promise<{
    readonly status: number;
    readonly ok: boolean;
    json(): Promise<unknown>;
  }>;
}

/** Serialized by the built-in browser; keep all runtime dependencies inside this function. */
export function mountSelfServicePanel(env: SelfServicePanelEnv) {
  env.root.setAttribute('class', 'dash-form flex flex-col gap-4 mb-6');
  let alive = true;
  const lifecycle = new AbortController();
  const discoverySession = env.discoverySession ?? createProviderDiscoverySession();
  let catalogAbort = new AbortController();
  let busy = false;
  let state: 'loading' | 'ready' | 'denied' | 'unavailable' = 'loading';
  let notice = '';
  let generation = 0;
  let models: RegisteredModel[] = [];
  let routers: RouterModel[] = [];
  let accounts: {
    accountId: string;
    enabled: boolean;
    label: string;
    basePath: string;
    supported: boolean;
    fingerprint: string;
  }[] = [];
  let catalogAccounts: typeof accounts = [];
  let accountProblems: { accountId: string; reason: string }[] = [];
  let eligibleAccountIds: Set<string> | undefined;
  let discovered: string[] = [];
  const catalogs = new Map<
    string,
    { ids: string[]; error: boolean; message?: string; loading?: boolean }
  >();
  let selectedRouter = '';
  let selectedLive = '';
  let prompt = '';
  let outputTokens = 128;
  let liveResult: Record<string, unknown> | undefined;
  let editing = false;
  let dirty = false;
  let acceptedWrite = false;
  let advancedDetails: (DashboardNode & { readonly open?: boolean }) | undefined;
  let advancedOpen = false;
  let dirtyStatus: DashboardNode | undefined;
  const defaults = (): RegisteredModel => ({
    id: '',
    accountId: accounts.find((a) => a.enabled)?.accountId ?? '',
    upstreamModelId: '',
    basePath: '/v1',
    enabled: true,
    capabilities: ['text'],
    maxInputTokens: 32768,
    maxOutputTokens: 4096,
    liabilityCeilingUsd: '1',
    timeoutMs: 30000,
  });
  let draft = defaults();
  let draftVersion = 0;
  let editingBaseline: RegisteredModel | undefined;
  let editedModelMissing = false;
  const editConflicts = new Set<keyof RegisteredModel>();
  const modelFields = [
    'id',
    'accountId',
    'upstreamModelId',
    'displayName',
    'basePath',
    'enabled',
    'capabilities',
    'maxInputTokens',
    'maxOutputTokens',
    'liabilityCeilingUsd',
    'timeoutMs',
  ] as const;
  function resetModelDraft(model?: RegisteredModel) {
    draftVersion++;
    draft = model ? structuredClone(model) : defaults();
    editing = model !== undefined;
    editingBaseline = model ? structuredClone(model) : undefined;
    editedModelMissing = false;
    editConflicts.clear();
  }
  function reconcileModelDraft(savedModels: readonly RegisteredModel[]) {
    if (!editing || !editingBaseline) return;
    const saved = savedModels.find((model) => model.id === editingBaseline?.id);
    editedModelMissing = !saved;
    if (!saved) return;
    for (const key of modelFields) {
      const local = JSON.stringify(draft[key]);
      const previous = JSON.stringify(editingBaseline[key]);
      const current = JSON.stringify(saved[key]);
      if (local === previous) {
        if (saved[key] === undefined) Reflect.deleteProperty(draft, key);
        else Object.assign(draft, { [key]: structuredClone(saved[key]) });
        editConflicts.delete(key);
      } else if (local === current) editConflicts.delete(key);
      else if (current !== previous) editConflicts.add(key);
    }
    editingBaseline = structuredClone(saved);
  }
  const tr = (en: string, ko: string) => (env.locale === 'ko' ? ko : en);
  const obj = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const str = (value: unknown) => (typeof value === 'string' ? value : '');
  const node = (tag: string, text = '', classes = '') => {
    const element = env.document.createElement(tag);
    element.textContent = text;
    if (classes) element.setAttribute('class', classes);
    return element;
  };
  const controls: DashboardNode[] = [];
  const controlKeys = new Map<DashboardNode, string>();
  const fieldDraftVersions = new Map<DashboardNode, number>();
  type DraftSelection = {
    version: number;
    value: string;
    start: number;
    end: number;
    direction: 'forward' | 'backward' | 'none';
  };
  let pendingFocus:
    | { node: DashboardNode; key: string; index: number; selection?: DraftSelection }
    | undefined;
  let nextFocusKey: string | undefined;
  function register(control: DashboardNode, key: string) {
    controls.push(control);
    controlKeys.set(control, key);
  }
  function focusedControl() {
    const active = env.document.activeElement;
    const key = active ? controlKeys.get(active) : undefined;
    if (!active || !key) return undefined;
    const input = active as DashboardNode & {
      selectionStart?: number | null;
      selectionEnd?: number | null;
      selectionDirection?: string | null;
    };
    const version = fieldDraftVersions.get(active);
    const selection: DraftSelection | undefined =
      version !== undefined &&
      typeof input.selectionStart === 'number' &&
      typeof input.selectionEnd === 'number'
        ? {
            version,
            value: input.value,
            start: input.selectionStart,
            end: input.selectionEnd,
            direction:
              input.selectionDirection === 'backward' || input.selectionDirection === 'forward'
                ? input.selectionDirection
                : 'none',
          }
        : undefined;
    return {
      node: active,
      key,
      index: controls.indexOf(active),
      ...(selection ? { selection } : {}),
    };
  }
  function button(label: string, run: () => void, write = false, unavailable = false) {
    const element = node(
      'button',
      label,
      'btn-secondary rounded-md border px-3 py-2 text-sm min-h-11',
    );
    element.type = 'button';
    element.disabled = busy || unavailable || (write && !env.canWrite);
    register(element, `button:${label}`);
    element.addEventListener('click', () => {
      if (!element.disabled && alive) run();
    });
    return element;
  }
  function field(
    label: string,
    value: string | number,
    change: (value: string) => void,
    type = 'text',
    min?: number,
    max?: number,
  ) {
    const wrap = node('label', '', 'field flex flex-col gap-1 text-sm');
    const input = node('input', '', 'input rounded-md border bg-background px-3 py-2 min-h-11');
    input.type = type;
    input.value = String(value);
    input.setAttribute('aria-label', label);
    if (min !== undefined) input.setAttribute('min', String(min));
    if (max !== undefined) input.setAttribute('max', String(max));
    input.disabled = busy || !env.canWrite;
    register(input, `field:${label}`);
    if (env.mode === 'models') fieldDraftVersions.set(input, draftVersion);
    input.addEventListener('input', () => change(input.value));
    wrap.append(node('span', label, 'field-label'), input);
    return wrap;
  }
  function select(
    label: string,
    value: string,
    options: readonly { value: string; label: string }[],
    change: (value: string) => void,
    write = true,
  ) {
    const wrap = node('label', '', 'field flex flex-col gap-1 text-sm');
    const input = node('select', '', 'input rounded-md border bg-background px-3 py-2 min-h-11');
    input.setAttribute('aria-label', label);
    for (const option of options) {
      const item = node('option', option.label);
      item.value = option.value;
      if (option.value === value) item.setAttribute('selected', 'selected');
      input.append(item);
    }
    input.value = value;
    input.disabled = busy || (write && !env.canWrite);
    register(input, `select:${label}`);
    input.addEventListener('change', () => change(input.value));
    wrap.append(node('span', label, 'field-label'), input);
    return wrap;
  }
  function check(label: string, value: boolean, change: (value: boolean) => void) {
    const wrap = node('label', '', 'dash-checkbox-row flex items-center gap-2 text-sm');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = value;
    input.setAttribute('aria-label', label);
    input.disabled = busy || !env.canWrite;
    register(input, `check:${label}`);
    input.addEventListener('change', () => change(input.checked === true));
    wrap.append(input, node('span', label));
    return wrap;
  }
  function section(title: string) {
    const el = node(
      'section',
      '',
      'dash-card dash-form rounded-xl border bg-card p-4 flex flex-col gap-4',
    );
    el.append(node('h2', title, 'dash-card-title text-lg font-semibold'));
    return el;
  }
  function reasonMessage(code: string): string | undefined {
    const messages: Record<string, string> = {
      management_audit_unavailable: tr(
        'Management audit could not be saved. Ask an operator to check audit INSERT, SELECT(event_id), sequence grants and durable storage. Reload saved state before retrying.',
        '관리 감사 기록을 저장하지 못했습니다. 운영자에게 감사 INSERT, SELECT(event_id), 시퀀스 권한 및 영구 저장소 확인을 요청하세요. 다시 시도하기 전에 저장 상태를 새로고침하세요.',
      ),
      account_not_found: tr(
        'Provider account no longer exists. Reload Providers & Keys.',
        '공급자 계정이 없습니다. 공급자 및 키를 새로고침하세요.',
      ),
      account_disabled: tr(
        'Enable this account in Providers & Keys before registering a model.',
        '모델 등록 전에 공급자 및 키에서 계정을 활성화하세요.',
      ),
      account_credential_missing: tr(
        'Configure this account credential in Providers & Keys.',
        '공급자 및 키에서 계정 인증 정보를 설정하세요.',
      ),
      account_protocol_unsupported: tr(
        'Choose an OpenAI-compatible account. Native protocols and OpenRouter use their existing adapters.',
        'OpenAI 호환 계정을 선택하세요. 네이티브 프로토콜과 OpenRouter는 기존 어댑터를 사용합니다.',
      ),
      account_auth_unsupported: tr(
        'Choose an API-key or supported keyless account. OAuth and account-session connections require their existing adapters.',
        'API 키 또는 지원되는 키 없는 계정을 선택하세요. OAuth 및 계정 세션 연결은 기존 어댑터가 필요합니다.',
      ),
      account_origin_unsupported: tr(
        'Use a public HTTPS hostname on port 443, without an IP literal or trailing dot. Update the account origin in Providers & Keys.',
        '공개 HTTPS 호스트 이름과 443 포트를 사용하세요. IP 주소나 끝의 점은 지원하지 않습니다. 공급자 및 키에서 원본 주소를 수정하세요.',
      ),
      account_cooldown: tr(
        'Account cooldown is active. Wait or update it in Providers & Keys.',
        '계정 대기 시간이 적용 중입니다. 기다리거나 공급자 및 키에서 수정하세요.',
      ),
      discovery_endpoint_unavailable: tr(
        'Discovery could not reach a permitted public HTTPS endpoint. Check DNS, TLS and the API base path; private destinations are blocked.',
        '검색이 허용된 공개 HTTPS 엔드포인트에 연결하지 못했습니다. DNS, TLS 및 API 기본 경로를 확인하세요. 비공개 주소는 차단됩니다.',
      ),
      discovery_credential_unavailable: tr(
        'Discovery could not read the encrypted credential. Ask an operator to check key custody and database grants.',
        '검색이 암호화된 인증 정보를 읽지 못했습니다. 운영자에게 키 보관 설정과 데이터베이스 권한 확인을 요청하세요.',
      ),
      discovery_rejected: tr(
        'Provider rejected model discovery. Check the credential and API base path, or register a known model ID manually.',
        '공급자가 모델 검색을 거부했습니다. 인증 정보와 API 기본 경로를 확인하거나 알려진 모델 ID를 직접 등록하세요.',
      ),
      discovery_response_invalid: tr(
        'Provider returned an unsupported model list. Register a known model ID manually.',
        '공급자가 지원하지 않는 모델 목록을 반환했습니다. 알려진 모델 ID를 직접 등록하세요.',
      ),
    };
    return Object.hasOwn(messages, code) ? messages[code] : undefined;
  }
  async function request(path: string, body?: unknown, signal = lifecycle.signal) {
    const response = await env.request(
      `/management/v1/${path}`,
      body === undefined ? undefined : { method: 'POST', body, signal },
    );
    if (!alive || signal.aborted) throw new Error('disposed');
    if (response.status === 401) {
      alive = false;
      lifecycle.abort();
      catalogAbort.abort();
      discoverySession.clear();
      env.root.replaceChildren();
      env.unauthorized();
      throw new Error('session');
    }
    if (!response.ok) {
      // Render only our reviewed messages, never upstream/server exception text.
      try {
        const reason = str(obj(await response.json())?.reason);
        if (reasonMessage(reason)) throw new Error(`reason:${reason}`);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('reason:')) throw error;
      }
      if (response.status === 403) throw new Error('denied');
      if (response.status === 409) throw new Error('conflict');
      if (response.status === 400) throw new Error('invalid');
      if (response.status === 429) throw new Error('limited');
      if (response.status === 404) throw new Error('not-found');
      throw new Error('unavailable');
    }
    if (path === 'registered-models/write' || path === 'router-models/save') acceptedWrite = true;
    return response.json();
  }
  function failure(error: unknown) {
    const code = error instanceof Error ? error.message : '';
    const reason = code.startsWith('reason:') ? reasonMessage(code.slice(7)) : undefined;
    if (reason) return reason;
    if (code === 'not-found')
      return tr(
        'Self-service endpoint not found. Ask an operator to enable the capability and check the deployed version, then reload.',
        '등록 모델 엔드포인트가 없습니다. 운영자에게 기능 활성화 및 배포 버전 확인을 요청한 후 새로고침하세요.',
      );
    return code === 'conflict'
      ? tr(
          'Configuration changed. Your draft is retained; reload and reapply it.',
          '설정이 변경되었습니다. 초안을 유지합니다. 새로고침 후 다시 적용하세요.',
        )
      : code === 'denied'
        ? tr(
            'Permission denied or session verification failed. Reload and check IAM permissions before retrying.',
            '권한이 없거나 세션 검증에 실패했습니다. 새로고침하고 IAM 권한을 확인한 후 다시 시도하세요.',
          )
        : code === 'invalid'
          ? tr(
              'Check the model, candidates and bounds. The server rejected this change.',
              '모델, 후보 및 제한을 확인하세요. 서버가 변경을 거부했습니다.',
            )
          : code === 'limited'
            ? tr(
                'Rate limit reached. Try again later.',
                '요청 한도에 도달했습니다. 나중에 다시 시도하세요.',
              )
            : tr(
                'Operation failed. Ask an operator to check self-service database grants, audit storage and key custody. Reload saved state before retrying.',
                '작업에 실패했습니다. 운영자에게 등록 모델 데이터베이스 권한, 감사 저장소 및 키 보관 설정 확인을 요청하세요. 다시 시도하기 전에 저장 상태를 새로고침하세요.',
              );
  }
  async function run(task: () => Promise<void>) {
    if (busy || !alive) return;
    pendingFocus = focusedControl();
    busy = true;
    acceptedWrite = false;
    notice = '';
    for (const control of controls) control.disabled = true;
    try {
      await task();
    } catch (error) {
      if (alive)
        notice = acceptedWrite
          ? tr(
              'Write accepted; readback unavailable or changed. Reload saved state before resubmitting.',
              '쓰기는 승인되었지만 다시 읽지 못했거나 상태가 변경되었습니다. 다시 제출하기 전에 저장 상태를 새로고침하세요.',
            )
          : failure(error);
    } finally {
      busy = false;
      if (alive) render();
    }
  }
  function parseModels(value: unknown): RegisteredModel[] {
    const data = obj(value)?.data;
    if (!Array.isArray(data) || data.length > 1024) throw new Error('unavailable');
    return data.map((value) => {
      const row = obj(value);
      if (
        !row ||
        !str(row.id) ||
        !str(row.accountId) ||
        !str(row.upstreamModelId) ||
        typeof row.enabled !== 'boolean' ||
        !Array.isArray(row.capabilities) ||
        !row.capabilities.every((c) => c === 'text' || c === 'tools') ||
        !['maxInputTokens', 'maxOutputTokens', 'timeoutMs'].every(
          (key) => typeof row[key] === 'number' && Number.isSafeInteger(row[key]),
        ) ||
        typeof row.liabilityCeilingUsd !== 'string' ||
        typeof row.basePath !== 'string'
      )
        throw new Error('unavailable');
      return {
        id: str(row.id),
        accountId: str(row.accountId),
        upstreamModelId: str(row.upstreamModelId),
        enabled: row.enabled,
        capabilities: row.capabilities as ('text' | 'tools')[],
        basePath: row.basePath,
        maxInputTokens: row.maxInputTokens as number,
        maxOutputTokens: row.maxOutputTokens as number,
        timeoutMs: row.timeoutMs as number,
        liabilityCeilingUsd: row.liabilityCeilingUsd,
        ...(typeof row.displayName === 'string' ? { displayName: row.displayName } : {}),
      };
    });
  }
  function parseRouters(value: unknown) {
    const row = obj(value);
    if (
      !row ||
      !Number.isSafeInteger(row.generation) ||
      Number(row.generation) < 0 ||
      !Array.isArray(row.routers) ||
      row.routers.length > 128
    )
      throw new Error('unavailable');
    const parsed = row.routers.map((value): RouterModel => {
      const r = obj(value);
      if (
        !r ||
        !str(r.id) ||
        !['priority', 'weighted', 'latency', 'jev'].includes(str(r.strategy)) ||
        typeof r.enabled !== 'boolean' ||
        typeof r.sharePrompt !== 'boolean' ||
        !Array.isArray(r.candidates) ||
        r.candidates.length > 32 ||
        !Number.isSafeInteger(r.maxAttempts) ||
        !Number.isSafeInteger(r.totalTimeoutMs)
      )
        throw new Error('unavailable');
      const candidates = r.candidates.map((value) => {
        const c = obj(value);
        if (
          !c ||
          !str(c.modelId) ||
          !Number.isSafeInteger(c.priority) ||
          !Number.isSafeInteger(c.weight)
        )
          throw new Error('unavailable');
        return { modelId: str(c.modelId), priority: Number(c.priority), weight: Number(c.weight) };
      });
      return {
        id: str(r.id),
        strategy: r.strategy as RouterModel['strategy'],
        enabled: r.enabled,
        sharePrompt: r.sharePrompt,
        maxAttempts: Number(r.maxAttempts),
        totalTimeoutMs: Number(r.totalTimeoutMs),
        candidates,
        ...(typeof r.displayName === 'string' ? { displayName: r.displayName } : {}),
      };
    });
    return { generation: Number(row.generation), routers: parsed };
  }
  async function readModels() {
    const nextModels = parseModels(await request('registered-models'));
    reconcileModelDraft(nextModels);
    models = nextModels;
  }
  async function fetchCatalog(
    accountId: string,
    basePath: string,
    automatic: boolean,
    signal: AbortSignal,
  ) {
    const account = accounts.find((account) => account.accountId === accountId);
    return discoverySession.discover(
      `${accountId}:${basePath}:${account?.fingerprint ?? ''}`,
      automatic,
      signal,
      async () => {
        const result = obj(
          await request('provider-accounts/discover-models', { accountId, basePath }, signal),
        );
        if (
          !Array.isArray(result?.data) ||
          result.data.length > 4096 ||
          !result.data.every((value) => str(obj(value)?.id))
        )
          throw new Error('unavailable');
        return [...new Set(result.data.map((value) => str(obj(value)?.id)))];
      },
    );
  }
  async function discoverAccount(
    accountId: string,
    automatic = true,
    signal = catalogAbort.signal,
  ) {
    if (!alive || signal.aborted) return;
    catalogs.set(accountId, { ids: [], error: false, loading: true });
    render();
    try {
      const account = accounts.find((account) => account.accountId === accountId);
      const ids = await fetchCatalog(accountId, account?.basePath ?? '/v1', automatic, signal);
      if (alive && !signal.aborted) catalogs.set(accountId, { ids, error: false });
    } catch (error) {
      if (!alive || signal.aborted) return;
      catalogs.set(accountId, {
        ids: [],
        error: true,
        message:
          error instanceof Error && error.message === 'deferred'
            ? tr(
                'Automatic discovery deferred to preserve live testing capacity. Retry after a minute or reload later.',
                '실시간 테스트 한도를 남기기 위해 자동 검색을 연기했습니다. 1분 후 다시 시도하거나 나중에 새로고침하세요.',
              )
            : failure(error),
      });
    }
    if (alive && !signal.aborted) render();
  }
  function startCatalogs() {
    catalogAbort.abort();
    catalogAbort = new AbortController();
    const signal = catalogAbort.signal;
    const queue = accounts.filter((account) => account.enabled && account.supported);
    const workerCount = Math.min(2, queue.length);
    for (let index = 0; index < workerCount; index++) {
      void (async () => {
        while (alive && !signal.aborted) {
          const account = queue.shift();
          if (!account) return;
          await discoverAccount(account.accountId, true, signal);
        }
      })();
    }
  }
  async function load() {
    const [modelData, routerData, accountData] = await Promise.all([
      request('registered-models'),
      request('router-models'),
      env.mode === 'models' ? request('provider-accounts') : Promise.resolve({ data: [] }),
    ]);
    const nextModels = parseModels(modelData);
    const nextRouters = parseRouters(routerData);
    const accountRows = obj(accountData)?.data;
    if (!Array.isArray(accountRows)) throw new Error('unavailable');
    let nextAccounts = accountRows.map((a) => {
      const row = obj(a);
      if (!row || !str(row.accountId) || typeof row.enabled !== 'boolean')
        throw new Error('unavailable');
      const provider = env.providerCatalog?.find((provider) => provider.kind === row.providerKind);
      const auth = str(row.authMechanism) || provider?.authMechanism;
      return {
        accountId: str(row.accountId),
        enabled: row.enabled,
        label: `${provider?.name || str(row.providerKind) || str(row.accountId)}${str(row.label) && str(row.label) !== provider?.name ? ` · ${str(row.label)}` : ''} (${str(row.accountId)})`,
        basePath: provider?.apiBasePath ?? '/v1',
        fingerprint: JSON.stringify([
          row.accountId,
          row.providerKind,
          row.origin,
          row.authMechanism,
          row.enabled,
          row.updatedAtMs,
          row.credentialUpdatedAtMs,
          row.credentialKeyVersion,
          row.credentialConfigured,
          row.cooldownUntilMs,
        ]),
        supported:
          !env.providerCatalog ||
          (!!provider &&
            ['openai', 'openai_compat'].includes(provider.protocol) &&
            provider.kind !== 'openrouter' &&
            !['oauth_device', 'oauth_token', 'account_session'].includes(auth ?? '') &&
            !provider.apiBasePath.includes('{')),
      };
    });
    const nextCatalogAccounts = nextAccounts;
    const eligibility = obj(modelData)?.accounts;
    const nextAccountProblems: { accountId: string; reason: string }[] = [];
    let nextEligibleAccountIds: Set<string> | undefined;
    if (eligibility !== undefined) {
      if (!Array.isArray(eligibility)) throw new Error('unavailable');
      const eligibleIds = new Set<string>();
      for (const value of eligibility) {
        const row = obj(value);
        if (!row || !str(row.accountId) || typeof row.eligible !== 'boolean')
          throw new Error('unavailable');
        if (row.eligible) eligibleIds.add(str(row.accountId));
        else nextAccountProblems.push({ accountId: str(row.accountId), reason: str(row.reason) });
      }
      nextAccounts = nextAccounts.filter((a) => eligibleIds.has(a.accountId));
      nextEligibleAccountIds = eligibleIds;
    }
    accounts = nextAccounts;
    catalogAccounts = nextCatalogAccounts;
    accountProblems = nextAccountProblems;
    eligibleAccountIds = nextEligibleAccountIds;
    models = nextModels;
    routers = nextRouters.routers;
    generation = nextRouters.generation;
    resetModelDraft();
    discovered = [];
    dirty = false;
    state = 'ready';
    catalogs.clear();
    const choices = liveChoices();
    if (!choices.some((choice) => choice.value === selectedLive))
      selectedLive = choices[0]?.value ?? '';
    if (!routers.some((router) => router.id === selectedRouter))
      selectedRouter = routers[0]?.id ?? '';
    liveResult = undefined;
    // Saved definitions become interactive before any upstream request completes.
    if (env.mode === 'models' && env.canWrite)
      queueMicrotask(() => {
        if (alive) startCatalogs();
      });
  }
  function callableModels() {
    return models.filter(
      (model) => model.enabled && (eligibleAccountIds?.has(model.accountId) ?? true),
    );
  }
  function liveChoices() {
    const callable = callableModels();
    return [
      ...callable.map((model) => ({ value: model.id, label: model.displayName ?? model.id })),
      ...routers
        .filter(
          (router) =>
            router.enabled &&
            router.candidates.some((candidate) =>
              callable.some((model) => model.id === candidate.modelId),
            ),
        )
        .map((router) => ({ value: router.id, label: router.displayName ?? router.id })),
    ];
  }
  function renderModels() {
    const catalogBox = section(tr('Available models', '사용 가능한 모델'));
    catalogBox.append(
      node(
        'p',
        tr(
          'Available models load automatically from enabled accounts. Check a model to enable it with bounded defaults; uncheck to disable it. Edit advanced settings below when needed.',
          '활성 계정에서 사용 가능한 모델을 자동으로 불러옵니다. 모델을 선택하면 제한된 기본값으로 활성화되고 선택을 해제하면 비활성화됩니다. 필요한 경우 아래에서 고급 설정을 수정하세요.',
        ),
      ),
    );
    catalogBox.append(
      node(
        'p',
        tr(
          'New models use a liability ceiling of USD 1 per attempt, 32,768 input tokens, 4,096 output tokens and a 30-second timeout. Existing model bounds are preserved. These are limits, not provider price estimates.',
          '새 모델은 시도별 비용 책임 한도 USD 1, 입력 32,768 토큰, 출력 4,096 토큰, 시간 제한 30초를 사용합니다. 기존 모델의 제한은 유지됩니다. 이는 한도이며 공급자 가격 추정이 아닙니다.',
        ),
      ),
    );
    if (!catalogAccounts.length)
      catalogBox.append(
        node(
          'p',
          tr(
            'Add a provider account in Providers & Keys first.',
            '먼저 공급자 및 키에서 공급자 계정을 추가하세요.',
          ),
        ),
      );
    const modelRows: { key: string; node: DashboardNode }[] = [];
    const discoveryStatus = node('details');
    discoveryStatus.append(
      node('summary', tr('Provider discovery status and retry', '공급자 검색 상태 및 재시도')),
    );
    for (const account of catalogAccounts) {
      const group = node('div', '', 'flex flex-col gap-2 text-sm');
      group.append(node('p', account.label, 'font-medium'));
      const catalog = catalogs.get(account.accountId);
      const eligible = eligibleAccountIds?.has(account.accountId) ?? true;
      if (catalog?.error || catalog?.ids.length === 0) discoveryStatus.setAttribute('open', '');
      const existing = models.filter((model) => model.accountId === account.accountId);
      const ids = [
        ...new Set([...(catalog?.ids ?? []), ...existing.map((model) => model.upstreamModelId)]),
      ];
      group.append(
        node(
          'p',
          !account.enabled
            ? tr(
                'Account disabled. Enable it in Providers & Keys to discover available models.',
                '계정이 비활성화되었습니다. 공급자 및 키에서 활성화하면 모델을 검색합니다.',
              )
            : !eligible
              ? (reasonMessage(
                  accountProblems.find((problem) => problem.accountId === account.accountId)
                    ?.reason ?? '',
                ) ?? tr('Account unavailable.', '계정을 사용할 수 없습니다.'))
              : !account.supported
                ? tr(
                    'This account uses a separate adapter. Automatic direct model discovery is unavailable here.',
                    '이 계정은 별도 어댑터를 사용합니다. 여기서는 자동 직접 모델 검색을 사용할 수 없습니다.',
                  )
                : catalog?.error
                  ? `${tr(
                      'Discovery unavailable for this account. Retry, check the account credentials and supported adapter, or manage existing models below.',
                      '이 계정의 모델 검색을 사용할 수 없습니다. 다시 시도하거나 자격 증명과 지원 어댑터를 확인하고 아래에서 기존 모델을 관리하세요.',
                    )} ${catalog.message ?? ''}`
                  : catalog?.loading
                    ? tr('Discovering available models…', '사용 가능한 모델 검색 중…')
                    : !catalog
                      ? tr(
                          'Discovery requires configuration write permission.',
                          '모델 검색에는 설정 쓰기 권한이 필요합니다.',
                        )
                      : !catalog.ids.length
                        ? tr(
                            'The provider returned an empty catalog. Existing registrations are retained.',
                            '공급자가 빈 목록을 반환했습니다. 기존 등록은 유지됩니다.',
                          )
                        : tr('Choose enabled models.', '활성화할 모델을 선택하세요.'),
        ),
      );
      if (account.enabled && account.supported && eligible)
        group.append(
          button(
            `${tr('Retry discovery', '모델 검색 재시도')} ${account.accountId}`,
            () => void discoverAccount(account.accountId, false),
            true,
            catalog?.loading === true,
          ),
        );
      for (const upstreamId of ids) {
        const registrations = existing.filter((model) => model.upstreamModelId === upstreamId);
        // Keep every existing alias independently manageable; never overwrite its explicit bounds.
        const entries = registrations.length ? registrations : [undefined];
        for (const registration of entries) {
          const label = `${tr('Enable', '활성화')} ${upstreamId} ${tr('on', '계정')} ${account.accountId}${registrations.length > 1 ? ` (${registration?.id})` : ''}`;
          const row = node('li', '', 'rounded-md border p-3 flex flex-col gap-1');
          row.append(
            check(
              label,
              registration?.enabled ?? false,
              (enabled) =>
                void run(async () => {
                  const intendedId = registration?.id ?? `model/${account.accountId}/${upstreamId}`;
                  if (registration) {
                    await request('registered-models/write', {
                      action: 'set-enabled',
                      id: registration.id,
                      enabled,
                    });
                  } else {
                    const id = `model/${account.accountId}/${upstreamId}`;
                    if (id.length > 256 || models.some((model) => model.id === id))
                      throw new Error('invalid');
                    await request('registered-models/write', {
                      action: 'create',
                      model: {
                        ...defaults(),
                        id,
                        accountId: account.accountId,
                        upstreamModelId: upstreamId,
                        basePath: account.basePath,
                        enabled,
                      },
                    });
                  }
                  await readModels();
                  if (
                    !models.some(
                      (model) =>
                        model.id === intendedId &&
                        model.accountId === account.accountId &&
                        model.upstreamModelId === upstreamId &&
                        model.enabled === enabled,
                    )
                  )
                    throw new Error('conflict');
                  notice = tr(
                    'Model selection saved and read back.',
                    '모델 선택을 저장하고 다시 읽었습니다.',
                  );
                }),
            ),
            node('p', account.label, 'text-sm text-muted-foreground'),
          );
          modelRows.push({
            key: `${upstreamId}\u0000${account.accountId}\u0000${registration?.id ?? ''}`,
            node: row,
          });
        }
      }
      discoveryStatus.append(group);
    }
    const list = node('ul', '', 'flex flex-col gap-2');
    list.setAttribute('aria-label', tr('Available models', '사용 가능한 모델'));
    for (const row of modelRows.sort((left, right) => left.key.localeCompare(right.key)))
      list.append(row.node);
    if (!modelRows.length) discoveryStatus.setAttribute('open', '');
    catalogBox.append(list, discoveryStatus);
    const box = section(tr('Register executable models', '실행 모델 등록'));
    box.append(
      node(
        'p',
        tr(
          'First add an enabled OpenAI-compatible account in Providers & Keys. Discovery only lists IDs; registration requires your confirmation. OpenRouter and native protocol accounts use their existing adapters.',
          '먼저 공급자 및 키에서 OpenAI 호환 계정을 활성화하세요. 검색은 ID만 표시하며 등록은 명시적으로 수행합니다. OpenRouter 및 네이티브 프로토콜은 기존 어댑터를 사용합니다.',
        ),
      ),
    );
    box.append(
      select(
        tr('Provider account', '공급자 계정'),
        draft.accountId,
        accounts.filter((a) => a.enabled).map((a) => ({ value: a.accountId, label: a.accountId })),
        (value) => {
          draft.accountId = value;
          discovered = [];
          draft.upstreamModelId = '';
          render();
        },
      ),
      field(tr('API base path', 'API 기본 경로'), draft.basePath, (v) => {
        draft.basePath = v;
        discovered = [];
      }),
      button(
        tr('Discover models', '모델 검색'),
        () =>
          void run(async () => {
            discovered = await fetchCatalog(
              draft.accountId,
              draft.basePath,
              false,
              lifecycle.signal,
            );
            notice = tr(
              'Discovery complete. Choose a model and explicitly register it.',
              '검색이 완료되었습니다. 모델을 선택하고 명시적으로 등록하세요.',
            );
          }),
        true,
        !draft.accountId,
      ),
    );
    if (discovered.length)
      box.append(
        select(
          tr('Discovered model', '검색된 모델'),
          '',
          [
            { value: '', label: tr('Choose a discovered model', '검색된 모델 선택') },
            ...discovered.map((id) => ({ value: id, label: id })),
          ],
          (v) => {
            draft.upstreamModelId = v;
            render();
          },
        ),
      );
    const grid = node('div', '', 'dash-form-grid grid grid-cols-1 gap-3 sm:grid-cols-2');
    grid.append(
      field(tr('Model ID', '모델 ID'), draft.id, (v) => {
        draft.id = v;
      }),
      field(tr('Upstream model ID', '업스트림 모델 ID'), draft.upstreamModelId, (v) => {
        draft.upstreamModelId = v;
      }),
      field(tr('Display name', '표시 이름'), draft.displayName ?? '', (v) => {
        if (v.trim()) draft.displayName = v;
        else delete draft.displayName;
      }),
      field(
        tr('Maximum input tokens', '최대 입력 토큰'),
        draft.maxInputTokens,
        (v) => {
          draft.maxInputTokens = Number(v);
        },
        'number',
        1,
        262144,
      ),
      field(
        tr('Maximum output tokens', '최대 출력 토큰'),
        draft.maxOutputTokens,
        (v) => {
          draft.maxOutputTokens = Number(v);
        },
        'number',
        1,
        32768,
      ),
      field(
        tr('Timeout (ms)', '시간 제한 (ms)'),
        draft.timeoutMs,
        (v) => {
          draft.timeoutMs = Number(v);
        },
        'number',
        500,
        120000,
      ),
      field(
        tr('Per-attempt liability ceiling (USD)', '시도별 비용 책임 한도 (USD)'),
        draft.liabilityCeilingUsd,
        (v) => {
          draft.liabilityCeilingUsd = v;
        },
      ),
      check(tr('Tools supported', '도구 지원'), draft.capabilities.includes('tools'), (v) => {
        draft.capabilities = v ? ['text', 'tools'] : ['text'];
      }),
      check(tr('Enabled', '활성화'), draft.enabled, (v) => {
        draft.enabled = v;
      }),
    );
    box.append(
      grid,
      button(
        editing ? tr('Update model', '모델 수정') : tr('Register model', '모델 등록'),
        () =>
          void run(async () => {
            if (editing) {
              if (!editingBaseline || draft.id !== editingBaseline.id) throw new Error('invalid');
              await readModels();
              if (editedModelMissing || editConflicts.size) throw new Error('conflict');
            }
            const intended = structuredClone(draft);
            await request('registered-models/write', {
              action: editing ? 'update' : 'create',
              model: draft,
            });
            await readModels();
            const saved = models.find((model) => model.id === intended.id);
            if (
              !saved ||
              !modelFields.every((key) =>
                key === 'displayName'
                  ? saved.displayName === intended.displayName?.trim()
                  : JSON.stringify(saved[key]) === JSON.stringify(intended[key]),
              )
            )
              throw new Error('conflict');
            resetModelDraft();
            notice = tr('Model saved and read back.', '모델을 저장하고 다시 읽었습니다.');
          }),
        true,
        !draft.accountId || editedModelMissing || editConflicts.size > 0,
      ),
      button(tr('New model', '새 모델'), () => {
        resetModelDraft();
        render();
      }),
    );
    if (editedModelMissing)
      box.append(
        node(
          'p',
          tr(
            'The edited model no longer exists. Your draft is retained; choose New or another saved model.',
            '편집 중인 모델이 더 이상 없습니다. 초안을 유지합니다. 새 모델 또는 다른 저장된 모델을 선택하세요.',
          ),
        ),
      );
    if (editConflicts.size) {
      box.append(
        node(
          'p',
          tr(
            'Saved model changed. Review conflicting fields before updating (saved → draft):',
            '저장된 모델이 변경되었습니다. 수정 전에 충돌하는 필드를 확인하세요 (저장값 → 초안):',
          ),
        ),
      );
      for (const key of editConflicts)
        box.append(
          node(
            'p',
            `${key}: ${JSON.stringify(editingBaseline?.[key]) ?? '—'} → ${JSON.stringify(draft[key]) ?? '—'}`,
          ),
        );
      box.append(
        button(
          tr('Reconfirm model edits', '모델 수정 재확인'),
          () => {
            editConflicts.clear();
            render();
          },
          true,
          editedModelMissing,
        ),
      );
    }
    for (const model of models) {
      const row = section(model.displayName ?? model.id);
      row.append(
        node(
          'p',
          `${model.id} · ${model.accountId} · ${model.upstreamModelId} · ${model.enabled ? tr('Enabled', '활성화') : tr('Disabled', '비활성화')}`,
        ),
        button(
          `${tr('Edit', '수정')} ${model.id}`,
          () => {
            resetModelDraft(model);
            render();
          },
          true,
        ),
        button(
          `${model.enabled ? tr('Disable', '비활성화') : tr('Enable', '활성화')} ${model.id}`,
          () =>
            void run(async () => {
              await request('registered-models/write', {
                action: 'set-enabled',
                id: model.id,
                enabled: !model.enabled,
              });
              await readModels();
            }),
          true,
        ),
        button(
          `${tr('Delete', '삭제')} ${model.id}`,
          () => {
            notice = tr(
              'Confirm model deletion. Saved routers will immediately lose this destination.',
              '모델 삭제를 확인하세요. 저장된 라우터에서 이 대상이 즉시 제외됩니다.',
            );
            render();
            env.root.append(
              button(
                `${tr('Confirm delete', '삭제 확인')} ${model.id}`,
                () =>
                  void run(async () => {
                    await request('registered-models/write', { action: 'delete', id: model.id });
                    await readModels();
                  }),
                true,
              ),
            );
          },
          true,
        ),
      );
      box.append(row);
    }
    const advanced = node('details');
    if (advancedOpen) advanced.setAttribute('open', '');
    advancedDetails = advanced;
    advanced.append(node('summary', tr('Advanced model management', '고급 모델 관리')), box);
    const container = node('div', '', 'flex flex-col gap-4');
    container.append(catalogBox, advanced);
    return container;
  }
  function renderRouters() {
    const box = section(tr('Callable router models', '호출 가능한 라우터 모델'));
    box.append(
      node(
        'p',
        tr(
          'Choose registered models independently for each router. Lower stage numbers run first; weights and latency choose within a stage. Save applies the complete router set atomically.',
          '각 라우터의 등록 모델을 별도로 선택하세요. 낮은 단계부터 실행하며 가중치와 지연은 단계 내 선택에 적용됩니다. 저장은 전체 라우터 설정을 원자적으로 적용합니다.',
        ),
      ),
    );
    for (const [strategy, name] of [
      ['jev', 'Jev'],
      ['priority', 'Priority'],
      ['weighted', 'Weighted'],
      ['latency', 'Latency'],
    ] as const) {
      box.append(
        button(
          `${tr('Configure', '설정')} ${name}`,
          () => {
            selectedRouter = `router/${strategy}`;
            if (!routers.some((r) => r.id === selectedRouter)) {
              routers.push({
                id: selectedRouter,
                displayName: name,
                enabled: true,
                strategy,
                candidates: [],
                maxAttempts: 4,
                totalTimeoutMs: 60000,
                sharePrompt: false,
              });
              dirty = true;
            }
            render();
          },
          true,
        ),
      );
    }
    box.append(
      button(
        tr('Add custom router', '사용자 정의 라우터 추가'),
        () => {
          let n = 1;
          while (routers.some((r) => r.id === `router/custom-${n}`)) n++;
          selectedRouter = `router/custom-${n}`;
          routers.push({
            id: selectedRouter,
            enabled: true,
            strategy: 'priority',
            candidates: [],
            maxAttempts: 4,
            totalTimeoutMs: 60000,
            sharePrompt: false,
          });
          dirty = true;
          render();
        },
        true,
      ),
    );
    if (routers.length)
      box.append(
        select(
          tr('Router', '라우터'),
          selectedRouter || routers[0]?.id || '',
          routers.map((r) => ({ value: r.id, label: `${r.displayName ?? r.id} (${r.id})` })),
          (v) => {
            selectedRouter = v;
            render();
          },
          false,
        ),
      );
    const route = routers.find((r) => r.id === selectedRouter) ?? routers[0];
    if (route) {
      const change = () => {
        dirty = true;
        if (dirtyStatus)
          dirtyStatus.textContent = tr('Unsaved router changes', '저장되지 않은 라우터 변경');
      };
      box.append(
        field(tr('Router model ID', '라우터 모델 ID'), route.id, (v) => {
          route.id = v;
          selectedRouter = v;
          change();
        }),
        field(tr('Router display name', '라우터 표시 이름'), route.displayName ?? '', (v) => {
          if (v.trim()) route.displayName = v;
          else delete route.displayName;
          change();
        }),
        select(
          tr('Strategy', '전략'),
          route.strategy,
          ['priority', 'weighted', 'latency', 'jev'].map((v) => ({ value: v, label: v })),
          (v) => {
            route.strategy = v as RouterModel['strategy'];
            change();
            render();
          },
        ),
        check(tr('Router enabled', '라우터 활성화'), route.enabled, (v) => {
          route.enabled = v;
          change();
        }),
        field(
          tr('Maximum attempts', '최대 시도 횟수'),
          route.maxAttempts,
          (v) => {
            route.maxAttempts = Number(v);
            change();
          },
          'number',
          1,
          32,
        ),
        field(
          tr('Total timeout (ms)', '전체 시간 제한 (ms)'),
          route.totalTimeoutMs,
          (v) => {
            route.totalTimeoutMs = Number(v);
            change();
          },
          'number',
          500,
          120000,
        ),
      );
      if (route.strategy === 'jev')
        box.append(
          check(tr('Share prompt with Jev', 'Jev와 프롬프트 공유'), route.sharePrompt, (v) => {
            route.sharePrompt = v;
            change();
          }),
          node(
            'p',
            tr(
              'Configure Jev below. Leave its decision model blank to use the server default.',
              '아래에서 Jev를 설정하세요. 결정 모델을 비워 두면 서버 기본값을 사용합니다.',
            ),
          ),
        );
      for (const model of callableModels().filter(
        (m) => !route.candidates.some((c) => c.modelId === m.id),
      )) {
        box.append(
          button(
            `${tr('Add', '추가')} ${model.id}`,
            () => {
              route.candidates.push({
                modelId: model.id,
                priority: Math.min(128, route.candidates.length),
                weight: 1,
              });
              change();
              nextFocusKey = `field:${model.id} ${tr('stage', '단계')}`;
              render();
            },
            true,
          ),
        );
      }
      for (const [index, candidate] of route.candidates.entries()) {
        const row = section(
          `${index + 1}. ${candidate.modelId}${callableModels().some((m) => m.id === candidate.modelId) ? '' : tr(' (unavailable)', ' (사용 불가)')}`,
        );
        row.append(
          field(
            `${candidate.modelId} ${tr('stage', '단계')}`,
            candidate.priority,
            (v) => {
              candidate.priority = Number(v);
              change();
            },
            'number',
            0,
            128,
          ),
          field(
            `${candidate.modelId} ${tr('weight', '가중치')}`,
            candidate.weight,
            (v) => {
              candidate.weight = Number(v);
              change();
            },
            'number',
            1,
            1000,
          ),
          button(
            `${tr('Move up', '위로 이동')} ${candidate.modelId}`,
            () => {
              if (index > 0) {
                const before = route.candidates[index - 1];
                if (before) {
                  const priority = before.priority;
                  before.priority = candidate.priority;
                  candidate.priority = priority;
                  route.candidates.splice(index - 1, 2, candidate, before);
                  change();
                  render();
                }
              }
            },
            true,
          ),
          button(
            `${tr('Remove', '제거')} ${candidate.modelId}`,
            () => {
              route.candidates.splice(index, 1);
              change();
              const successor = route.candidates[index] ?? route.candidates[index - 1];
              nextFocusKey = successor
                ? `field:${successor.modelId} ${tr('stage', '단계')}`
                : `button:${tr('Add', '추가')} ${candidate.modelId}`;
              render();
            },
            true,
          ),
        );
        box.append(row);
      }
      box.append(
        button(
          `${tr('Remove router', '라우터 제거')} ${route.id}`,
          () => {
            routers = routers.filter((r) => r !== route);
            selectedRouter = '';
            dirty = true;
            nextFocusKey = routers.length
              ? `select:${tr('Router', '라우터')}`
              : `button:${tr('Add custom router', '사용자 정의 라우터 추가')}`;
            render();
          },
          true,
        ),
      );
    }
    dirtyStatus = node(
      'p',
      dirty
        ? tr('Unsaved router changes', '저장되지 않은 라우터 변경')
        : tr('Saved router state', '저장된 라우터 상태'),
    );
    box.append(
      dirtyStatus,
      button(
        tr('Save routers', '라우터 저장'),
        () =>
          void run(async () => {
            const result = parseRouters(
              await request('router-models/save', { expectedGeneration: generation, routers }),
            );
            // Confirm the server's authoritative state rather than claiming optimistic persistence.
            const readback = parseRouters(await request('router-models'));
            if (readback.generation !== result.generation) throw new Error('conflict');
            routers = readback.routers;
            generation = readback.generation;
            dirty = false;
            notice = tr('Routers saved and read back.', '라우터를 저장하고 다시 읽었습니다.');
          }),
        true,
      ),
    );
    return box;
  }
  function renderLive() {
    const box = section(tr('Live inference', '실시간 추론'));
    box.append(
      node(
        'p',
        tr(
          'This sends a real request and may incur provider charges. Dry-run simulation remains separate below. Missing billed usage remains unverified.',
          '실제 요청을 전송하므로 공급자 비용이 발생할 수 있습니다. 아래의 모의 실행과 구분됩니다. 청구 사용량이 없으면 미검증 상태로 남습니다.',
        ),
      ),
      select(
        tr('Live model or router', '실시간 모델 또는 라우터'),
        selectedLive,
        liveChoices(),
        (v) => {
          selectedLive = v;
          liveResult = undefined;
          render();
        },
      ),
      field(tr('Prompt', '프롬프트'), prompt, (v) => {
        prompt = v;
      }),
      field(
        tr('Live maximum output tokens', '실시간 최대 출력 토큰'),
        outputTokens,
        (v) => {
          outputTokens = Number(v);
        },
        'number',
        1,
        32768,
      ),
      button(
        tr('Run live test', '실시간 테스트 실행'),
        () =>
          void run(async () => {
            liveResult = undefined;
            if (!liveChoices().some((choice) => choice.value === selectedLive) || !prompt.trim())
              throw new Error('invalid');
            const result = obj(
              await request('playground/test', {
                model: selectedLive,
                messages: [{ role: 'user', content: prompt }],
                max_tokens: outputTokens,
              }),
            );
            if (!result || !obj(result.response) || !obj(result.trace))
              throw new Error('unavailable');
            liveResult = result;
          }),
        true,
        !liveChoices().some((choice) => choice.value === selectedLive),
      ),
    );
    if (liveResult) {
      const response = obj(liveResult.response);
      const choices = response?.choices;
      const content = Array.isArray(choices) ? obj(obj(choices[0])?.message)?.content : undefined;
      box.append(
        node(
          'p',
          `${tr('Selected model', '선택 모델')}: ${str(liveResult.selectedModel)} · ${tr('Provider', '공급자')}: ${str(liveResult.selectedProvider)} · ${String(liveResult.totalLatencyMs)} ms · ${tr('Billing unverified', '청구 미검증')}`,
        ),
        node(
          'pre',
          typeof content === 'string' ? content : JSON.stringify(response?.choices ?? [], null, 2),
          'dash-pre whitespace-pre-wrap break-words',
        ),
      );
      const attempts = obj(liveResult.trace)?.attempts;
      box.append(node('h3', tr('Fallback trace', '폴백 추적')));
      if (Array.isArray(attempts))
        for (const value of attempts.slice(0, 32)) {
          const attempt = obj(value);
          if (!attempt) continue;
          box.append(
            node(
              'p',
              [
                str(attempt.candidateId),
                str(attempt.providerId),
                str(attempt.status),
                typeof attempt.httpStatus === 'number' ? String(attempt.httpStatus) : '',
                str(attempt.fallbackReason),
                str(attempt.errorClass),
                `${Number(attempt.latencyMs) || 0} ms`,
              ]
                .filter(Boolean)
                .join(' · '),
            ),
          );
        }
    }
    return box;
  }
  function guidance() {
    const externalBase = 'https://llm.sanhouse.kr/v1';
    const box = section(tr('External API access', '외부 API 접근'));
    const id =
      env.mode === 'routing'
        ? selectedRouter || routers[0]?.id || 'router/priority'
        : selectedLive || liveChoices()[0]?.value || 'model/id';
    const example = `curl '${externalBase}/chat/completions' -H 'Authorization: Bearer <proxy-token>' -H 'Content-Type: application/json' --data '${JSON.stringify({ model: id, messages: [{ role: 'user', content: 'Hello' }], stream: false }).replaceAll("'", "'\\''")}'`;
    box.append(
      node(
        'p',
        tr(
          'Grant llm:InvokeModel on the router and each candidate model, and llm:UseProvider on each account. Issue a scoped proxy token in API Tokens. Administrator status does not bypass inference IAM.',
          '라우터와 각 후보 모델에 llm:InvokeModel, 각 계정에 llm:UseProvider 권한을 부여하세요. API 토큰에서 범위가 지정된 프록시 토큰을 발급하세요. 관리자도 추론 IAM을 우회할 수 없습니다.',
        ),
      ),
      node(
        'pre',
        `Base URL: ${externalBase}\nAuthorization: Bearer <proxy-token>\n${example}`,
        'dash-pre whitespace-pre-wrap break-words',
      ),
      node(
        'p',
        tr(
          'Use /v1 for external Bearer clients. /api/v1 is protected by the deployment SSO boundary. This self-service path supports nonstream chat; Responses and streaming are not certified.',
          '외부 Bearer 클라이언트는 /v1을 사용하세요. /api/v1은 배포 SSO 경계로 보호됩니다. 이 경로는 비스트리밍 채팅을 지원하며 Responses와 스트리밍은 인증되지 않았습니다.',
        ),
      ),
    );
    if (env.copy)
      box.append(
        button(
          tr('Copy API example', 'API 예제 복사'),
          () =>
            void run(async () => {
              await env.copy?.(example);
              notice = tr('API example copied.', 'API 예제를 복사했습니다.');
            }),
        ),
      );
    return box;
  }
  function render() {
    if (!alive) return;
    if (advancedDetails?.open !== undefined) advancedOpen = advancedDetails.open;
    const focus = focusedControl() ?? pendingFocus;
    const active = env.document.activeElement;
    const restoreFocus =
      focus && (!active || active === env.document.body || active === focus.node);
    controls.length = 0;
    controlKeys.clear();
    fieldDraftVersions.clear();
    const nodes: DashboardNode[] = [];
    if (notice) {
      const message = node('p', notice);
      message.setAttribute('role', 'status');
      nodes.push(message);
    }
    if (state === 'ready' && accountProblems.length) {
      for (const problem of accountProblems)
        nodes.push(
          node(
            'p',
            `${problem.accountId}: ${reasonMessage(problem.reason) ?? tr('Account unavailable.', '계정을 사용할 수 없습니다.')}`,
          ),
        );
      nodes.push(
        node(
          'p',
          tr(
            'Review Providers & Keys, then reload saved state.',
            '공급자 및 키를 확인한 후 저장 상태를 새로고침하세요.',
          ),
        ),
      );
    }
    if (state === 'ready')
      nodes.push(
        env.mode === 'models'
          ? renderModels()
          : env.mode === 'routing'
            ? renderRouters()
            : renderLive(),
        guidance(),
      );
    else
      nodes.push(
        node(
          'p',
          state === 'loading'
            ? tr('Loading registered models…', '등록 모델 로딩 중…')
            : state === 'denied'
              ? tr('Permission denied.', '권한이 없습니다.')
              : tr('Self-service models unavailable.', '등록 모델을 사용할 수 없습니다.'),
        ),
      );
    if (state !== 'loading')
      nodes.push(
        button(
          dirty
            ? tr('Discard draft and reload', '초안 버리고 새로고침')
            : tr('Reload saved state', '저장 상태 새로고침'),
          () => void run(load),
        ),
      );
    env.root.replaceChildren(...nodes);
    if (restoreFocus) {
      const equivalent = controls.find(
        (control) => !control.disabled && controlKeys.get(control) === (nextFocusKey ?? focus.key),
      );
      const successor =
        controls.slice(focus.index).find((control) => !control.disabled) ??
        controls
          .slice(0, focus.index)
          .reverse()
          .find((control) => !control.disabled);
      const target = equivalent ?? successor;
      target?.focus();
      const selection = focus.selection;
      if (
        target &&
        equivalent === target &&
        selection &&
        controlKeys.get(target) === focus.key &&
        fieldDraftVersions.get(target) === selection.version &&
        target.value === selection.value
      ) {
        const input = target as DashboardNode & {
          setSelectionRange?: (
            start: number,
            end: number,
            direction: 'forward' | 'backward' | 'none',
          ) => void;
        };
        input.setSelectionRange?.(selection.start, selection.end, selection.direction);
      }
    }
    pendingFocus = undefined;
    nextFocusKey = undefined;
  }
  render();
  void run(async () => {
    try {
      await load();
    } catch (error) {
      state = error instanceof Error && error.message === 'denied' ? 'denied' : 'unavailable';
      throw error;
    }
  });
  return {
    dispose() {
      alive = false;
      lifecycle.abort();
      catalogAbort.abort();
      env.root.replaceChildren();
    },
  };
}
