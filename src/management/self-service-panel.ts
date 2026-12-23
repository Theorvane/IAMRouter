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
    init?: { readonly method: 'POST'; readonly body: unknown },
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
  }[] = [];
  let discovered: string[] = [];
  const catalogs = new Map<string, { ids: string[]; error: boolean }>();
  let selectedRouter = '';
  let selectedLive = '';
  let prompt = '';
  let outputTokens = 128;
  let liveResult: Record<string, unknown> | undefined;
  let editing = false;
  let dirty = false;
  let acceptedWrite = false;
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
  let pendingFocus: { node: DashboardNode; key: string; index: number } | undefined;
  let nextFocusKey: string | undefined;
  function register(control: DashboardNode, key: string) {
    controls.push(control);
    controlKeys.set(control, key);
  }
  function focusedControl() {
    const active = env.document.activeElement;
    const key = active ? controlKeys.get(active) : undefined;
    return active && key ? { node: active, key, index: controls.indexOf(active) } : undefined;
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
  async function request(path: string, body?: unknown) {
    const response = await env.request(
      `/management/v1/${path}`,
      body === undefined ? undefined : { method: 'POST', body },
    );
    if (!alive) throw new Error('disposed');
    if (response.status === 401) {
      alive = false;
      env.root.replaceChildren();
      env.unauthorized();
      throw new Error('session');
    }
    if (!response.ok) {
      if (response.status === 403) throw new Error('denied');
      if (response.status === 409) throw new Error('conflict');
      if (response.status === 400) throw new Error('invalid');
      if (response.status === 429) throw new Error('limited');
      throw new Error('unavailable');
    }
    if (path === 'registered-models/write' || path === 'router-models/save') acceptedWrite = true;
    return response.json();
  }
  function failure(error: unknown) {
    const code = error instanceof Error ? error.message : '';
    return code === 'conflict'
      ? tr(
          'Configuration changed. Your draft is retained; reload and reapply it.',
          '설정이 변경되었습니다. 초안을 유지합니다. 새로고침 후 다시 적용하세요.',
        )
      : code === 'denied'
        ? tr('Permission denied.', '권한이 없습니다.')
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
                'Operation unavailable. No success was confirmed.',
                '작업을 사용할 수 없습니다. 성공이 확인되지 않았습니다.',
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
    models = parseModels(await request('registered-models'));
  }
  async function discoverAccount(accountId: string) {
    try {
      const account = accounts.find((account) => account.accountId === accountId);
      const result = obj(
        await request('provider-accounts/discover-models', {
          accountId,
          basePath: account?.basePath ?? '/v1',
        }),
      );
      if (
        !Array.isArray(result?.data) ||
        result.data.length > 4096 ||
        !result.data.every((value) => str(obj(value)?.id))
      )
        throw new Error('unavailable');
      catalogs.set(accountId, {
        ids: [...new Set(result.data.map((value) => str(obj(value)?.id)))],
        error: false,
      });
    } catch (error) {
      if (!alive) throw error;
      catalogs.set(accountId, { ids: [], error: true });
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
    accounts = accountRows.map((a) => {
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
        supported:
          !env.providerCatalog ||
          (!!provider &&
            ['openai', 'openai_compat'].includes(provider.protocol) &&
            provider.kind !== 'openrouter' &&
            !['oauth_device', 'oauth_token', 'account_session'].includes(auth ?? '') &&
            !provider.apiBasePath.includes('{')),
      };
    });
    models = nextModels;
    routers = nextRouters.routers;
    generation = nextRouters.generation;
    draft = defaults();
    editing = false;
    discovered = [];
    dirty = false;
    state = 'ready';
    catalogs.clear();
    if (env.mode === 'models' && env.canWrite) {
      for (const account of accounts.filter((account) => account.enabled && account.supported))
        await discoverAccount(account.accountId);
    }
    const choices = liveChoices();
    if (!choices.some((choice) => choice.value === selectedLive))
      selectedLive = choices[0]?.value ?? '';
    if (!routers.some((router) => router.id === selectedRouter))
      selectedRouter = routers[0]?.id ?? '';
    liveResult = undefined;
  }
  function liveChoices() {
    return [
      ...models
        .filter((model) => model.enabled)
        .map((model) => ({ value: model.id, label: model.displayName ?? model.id })),
      ...routers
        .filter((router) => router.enabled)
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
    if (!accounts.length)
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
    for (const account of accounts) {
      const group = node('div', '', 'flex flex-col gap-2 text-sm');
      group.append(node('p', account.label, 'font-medium'));
      const catalog = catalogs.get(account.accountId);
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
            : !account.supported
              ? tr(
                  'This account uses a separate adapter. Automatic direct model discovery is unavailable here.',
                  '이 계정은 별도 어댑터를 사용합니다. 여기서는 자동 직접 모델 검색을 사용할 수 없습니다.',
                )
              : catalog?.error
                ? tr(
                    'Discovery unavailable for this account. Retry, check the account credentials and supported adapter, or manage existing models below.',
                    '이 계정의 모델 검색을 사용할 수 없습니다. 다시 시도하거나 자격 증명과 지원 어댑터를 확인하고 아래에서 기존 모델을 관리하세요.',
                  )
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
      if (account.enabled && account.supported)
        group.append(
          button(
            `${tr('Retry discovery', '모델 검색 재시도')} ${account.accountId}`,
            () => void run(() => discoverAccount(account.accountId)),
            true,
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
            const result = obj(
              await request('provider-accounts/discover-models', {
                accountId: draft.accountId,
                basePath: draft.basePath,
              }),
            );
            if (
              !Array.isArray(result?.data) ||
              result.data.length > 4096 ||
              !result.data.every((v) => str(obj(v)?.id))
            )
              throw new Error('unavailable');
            discovered = result.data.map((v) => str(obj(v)?.id));
            notice = tr(
              'Discovery complete. Choose a model and explicitly register it.',
              '검색이 완료되었습니다. 모델을 선택하고 명시적으로 등록하세요.',
            );
          }),
        true,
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
            await request('registered-models/write', {
              action: editing ? 'update' : 'create',
              model: draft,
            });
            await readModels();
            draft = defaults();
            editing = false;
            notice = tr('Model saved and read back.', '모델을 저장하고 다시 읽었습니다.');
          }),
        true,
      ),
      button(tr('New model', '새 모델'), () => {
        draft = defaults();
        editing = false;
        render();
      }),
    );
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
            draft = structuredClone(model);
            editing = true;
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
      for (const model of models.filter(
        (m) => m.enabled && !route.candidates.some((c) => c.modelId === m.id),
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
          `${index + 1}. ${candidate.modelId}${models.some((m) => m.id === candidate.modelId && m.enabled) ? '' : tr(' (unavailable)', ' (사용 불가)')}`,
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
    const focus = focusedControl() ?? pendingFocus;
    const active = env.document.activeElement;
    const restoreFocus =
      focus && (!active || active === env.document.body || active === focus.node);
    controls.length = 0;
    controlKeys.clear();
    const nodes: DashboardNode[] = [];
    if (notice) {
      const message = node('p', notice);
      message.setAttribute('role', 'status');
      nodes.push(message);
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
      (equivalent ?? successor)?.focus();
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
      env.root.replaceChildren();
    },
  };
}
