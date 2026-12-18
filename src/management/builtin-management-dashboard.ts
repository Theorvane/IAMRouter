/**
 * Built-in /management admin dashboard.
 *
 * This function is serialized with Function.prototype.toString() into /management.js, so it
 * must stay self-contained: no imports, no module-scope values, only erasable type syntax.
 * Every browser capability arrives through `env`, which keeps it testable with a fake DOM.
 * All text is written with textContent; no HTML parsing, inline styles or handlers are used.
 */

export interface DashboardEvent {
  preventDefault(): void;
  readonly key?: string;
}
export interface DashboardNode {
  textContent: string | null;
  value: string;
  checked?: boolean;
  disabled: boolean;
  type: string;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: (DashboardNode | string)[]): void;
  replaceChildren(...nodes: DashboardNode[]): void;
  addEventListener(type: string, listener: (event: DashboardEvent) => void): void;
  focus(): void;
}
export interface DashboardDocument {
  createElement(tag: string): DashboardNode;
  createElementNS(namespace: string, tag: string): DashboardNode;
}
export interface DashboardResponse {
  readonly status: number;
  readonly ok: boolean;
  json(): Promise<unknown>;
  text(): Promise<string>;
  readonly headers: { get(name: string): string | null };
}
export interface DashboardSession {
  readonly principalId: string;
  readonly authMethod: 'standard' | 'sso';
  readonly capabilities: {
    readonly usage: boolean;
    readonly audit: boolean;
    readonly routingConfiguration: boolean;
    readonly approvedRegistry: boolean;
    readonly tokenWrites: boolean;
    readonly routingWrites: boolean;
    readonly providerAccounts?: boolean;
    readonly iam?: boolean;
    readonly iamWrites?: boolean;
    readonly overview?: boolean;
    readonly accountSessions?: boolean;
    readonly passwordChange?: boolean;
    readonly routingDryRun?: boolean;
    readonly routingState?: boolean;
    readonly routingTraces?: boolean;
    readonly jevChoice?: boolean;
    readonly jevConfigWrites?: boolean;
  };
  readonly jevChoice?: {
    readonly configured: boolean;
    readonly origin?: string;
    readonly source?: 'database' | 'environment';
    readonly model?: string;
  };
  readonly permissions?: {
    readonly isAdmin: boolean;
    readonly iamRead: boolean;
    readonly iamWrite: boolean;
    readonly usageReadAll: boolean;
    readonly usageReadSelf: boolean;
    readonly tokenManage: boolean;
    readonly tokenManageSelf: boolean;
    readonly routingRead: boolean;
    readonly routingWrite: boolean;
    readonly auditRead: boolean;
  };
}
export interface DashboardI18n {
  getLocale(): 'en' | 'ko';
  setLocale(locale: 'en' | 'ko'): void;
  t(key: string, fallback: string, vars?: Record<string, string | number>): string;
  translateDynamic?(key: string, fallback: string, vars?: Record<string, string | number>): string;
  translateErrorCode?(code: string | undefined): string | undefined;
  subscribe?(listener: (locale: 'en' | 'ko') => void): () => void;
}
export interface DashboardTheme {
  getPreference(): 'system' | 'light' | 'dark';
  getResolved(): 'light' | 'dark';
  setPreference(next: 'system' | 'light' | 'dark'): void;
  subscribe?(
    listener: (state: {
      preference: 'system' | 'light' | 'dark';
      resolved: 'light' | 'dark';
    }) => void,
  ): () => void;
}
export interface DashboardEnv {
  readonly document: DashboardDocument;
  readonly root: DashboardNode;
  /** Same-origin private request; the host adds markers and the session CSRF header. */
  readonly request: (
    path: string,
    init?: { readonly method: 'POST' | 'PUT' | 'DELETE'; readonly body?: unknown },
  ) => Promise<DashboardResponse>;
  readonly now: () => number;
  readonly unauthorized: () => void;
  readonly signOut: () => void;
  /** Invoked when a password change rotates the session CSRF token seamlessly. */
  readonly onSessionRotated?: (csrf: string) => void;
  readonly download: (filename: string, text: string) => void;
  readonly copy: (text: string) => Promise<void>;
  /** Optional initial section restored from a bookmarked hash fragment. */
  readonly initialView?: string;
  /** Optional callback invoked when the user navigates between sections. */
  readonly onNavigate?: (view: string) => void;
  /** Optional shared i18n controller for en/ko localization. */
  readonly i18n?: DashboardI18n;
  /** Optional shared theme controller for system/light/dark appearance. */
  readonly theme?: DashboardTheme;
}
export interface DashboardController {
  open(session: DashboardSession): void;
  close(): void;
  clearSecrets(): void;
}

export function mountManagementDashboard(env: DashboardEnv): DashboardController {
  const doc = env.document;
  const svgNs = 'http://www.w3.org/2000/svg';
  function tr(key: string, fallback: string, vars?: Record<string, string | number>): string {
    if (env.i18n) {
      if (typeof env.i18n.translateDynamic === 'function') {
        return env.i18n.translateDynamic(key, fallback, vars);
      }
      return env.i18n.t(key, fallback, vars);
    }
    if (!vars) return fallback;
    return fallback.replace(/\{\{(\w+)\}\}/gu, (match, name: string) =>
      Object.hasOwn(vars, name) ? String(vars[name]) : match,
    );
  }
  function trErr(errorCode: string | undefined, fallback: string): string {
    const mapped = env.i18n?.translateErrorCode?.(errorCode);
    return mapped ?? fallback;
  }
  type Child = DashboardNode | string | null | undefined | false;
  type Json = Record<string, unknown>;
  type ViewId =
    | 'overview'
    | 'models'
    | 'routing'
    | 'playground'
    | 'providers'
    | 'tokens'
    | 'history'
    | 'iam'
    | 'account'
    | 'settings';
  type DraftRouteStrategy =
    | 'administrator-priority'
    | 'priority'
    | 'weighted'
    | 'latency'
    | 'jev-research'
    | 'jev';
  type DraftCandidate = {
    id: string;
    transportProviderId: string;
    providerId: string;
    upstreamModelId: string;
    providerSlug: string | null;
    priority: number;
    weight?: number;
    description?: string;
  };
  type DraftRoute = {
    id: string;
    alias: string;
    strategy: DraftRouteStrategy;
    maxAttempts?: number;
    totalTimeoutMs?: number;
    sharePrompt: boolean;
    jevEnabled?: boolean;
    minProbability?: number;
    minMargin?: number;
    timeoutMs?: number;
    question?: string;
    onUndecided?: 'priority' | 'weighted' | 'latency';
    candidates: DraftCandidate[];
  };
  type Load<T> =
    | { readonly state: 'idle' | 'loading' }
    | { readonly state: 'ready'; readonly data: T }
    | { readonly state: 'error'; readonly status: number };
  type Settled =
    | { readonly state: 'idle' }
    | { readonly state: 'ready'; readonly data: unknown }
    | {
        readonly state: 'error';
        readonly status: number;
        readonly errorCode?: string;
        readonly message?: string;
      };

  const views: readonly {
    id: ViewId;
    labelKey: string;
    labelFallback: string;
    route: string;
    subtitleKey: string;
    subtitleFallback: string;
  }[] = [
    {
      id: 'overview',
      labelKey: 'nav.overview.label',
      labelFallback: 'Overview',
      route: '/overview',
      subtitleKey: 'nav.overview.subtitle',
      subtitleFallback:
        'Observed usage, recorded outcomes, authorized models and capability boundaries.',
    },
    {
      id: 'models',
      labelKey: 'nav.models.label',
      labelFallback: 'Models',
      route: '/models',
      subtitleKey: 'nav.models.subtitle',
      subtitleFallback:
        'Authorized model catalog with published metadata and ordered fallback chains.',
    },
    {
      id: 'routing',
      labelKey: 'nav.routing.label',
      labelFallback: 'Routing & Fallbacks',
      route: '/routing',
      subtitleKey: 'nav.routing.subtitleV4',
      subtitleFallback:
        'Configure multi-stage fallback chains, stage strategies, cooldown/circuit status, and immutable revisions.',
    },
    {
      id: 'playground',
      labelKey: 'nav.playground.label',
      labelFallback: 'Playground',
      route: '/playground',
      subtitleKey: 'nav.playground.subtitle',
      subtitleFallback:
        'Test dry-run multi-stage routing plans, Jev Choice fallbacks, and failure waterfalls without calling upstream providers.',
    },
    {
      id: 'providers',
      labelKey: 'nav.providers.label',
      labelFallback: 'Providers & Keys',
      route: '/providers',
      subtitleKey: 'nav.providers.subtitle',
      subtitleFallback:
        'Approved provider destinations and owner-scoped write-only encrypted credentials.',
    },
    {
      id: 'history',
      labelKey: 'nav.history.label',
      labelFallback: 'Analytics & Logs',
      route: '/analytics',
      subtitleKey: 'nav.history.subtitle',
      subtitleFallback:
        'Durable request analytics, latency, cost attribution and gateway audit logs.',
    },
    {
      id: 'tokens',
      labelKey: 'nav.tokens.label',
      labelFallback: 'Proxy Tokens',
      route: '/proxy-tokens',
      subtitleKey: 'nav.tokens.subtitle',
      subtitleFallback: 'Issue and revoke proxy credentials under iam:Manage or token:ManageSelf.',
    },
    {
      id: 'iam',
      labelKey: 'nav.iam.label',
      labelFallback: 'IAM',
      route: '/iam',
      subtitleKey: 'nav.iam.subtitle',
      subtitleFallback:
        'Users, groups, assumable roles, composable JSON policies, and policy simulator.',
    },
    {
      id: 'account',
      labelKey: 'nav.account.label',
      labelFallback: 'Account',
      route: '/account',
      subtitleKey: 'nav.account.subtitle',
      subtitleFallback: 'Signed-in principal, native session policy and operational boundaries.',
    },
    {
      id: 'settings',
      labelKey: 'nav.settings.label',
      labelFallback: 'Settings',
      route: '/settings',
      subtitleKey: 'nav.settings.subtitle',
      subtitleFallback: 'Display language, color theme, and local browser preferences.',
    },
  ];

  function resolveViewId(raw: string | undefined): ViewId {
    if (!raw) return 'overview';
    const normalized = raw.replace(/^#/u, '').toLowerCase();
    if (normalized === 'analytics') return 'history';
    const match = views.find((item) => item.id === normalized);
    return match ? match.id : 'overview';
  }

  let session: DashboardSession | undefined;
  let epoch = 0;
  let view: ViewId = 'overview';
  let models: Load<Json[]> = { state: 'idle' };
  let overviewUsage: Load<Json[]> = { state: 'idle' };
  let overviewSummary: Load<Json> = { state: 'idle' };
  let tokenList: Load<Json[]> = { state: 'idle' };
  let iamTab: 'users' | 'groups' | 'roles' | 'policies' | 'simulator' = 'users';
  let iamUsers: Load<Json[]> = { state: 'idle' };
  let iamGroups: Load<Json[]> = { state: 'idle' };
  let iamRoles: Load<Json[]> = { state: 'idle' };
  let iamPolicies: Load<Json[]> = { state: 'idle' };
  let iamCatalog: Load<Json> = { state: 'idle' };
  let iamSelectedUser: string | undefined;
  let iamSelectedGroup: string | undefined;
  let iamSelectedRole: string | undefined;
  let iamSelectedPolicy: string | undefined;
  let iamPolicyFilter: 'all' | 'custom' | 'managed' = 'all';
  let iamPolicySearch = '';
  let iamUserPolicySearch = '';
  let iamUserPolicyFilter: 'all' | 'managed' | 'custom' = 'all';
  let iamGroupPolicySearch = '';
  let iamGroupPolicyFilter: 'all' | 'managed' | 'custom' = 'all';
  let iamRolePolicySearch = '';
  let iamRolePolicyFilter: 'all' | 'managed' | 'custom' = 'all';
  let iamEditorMode: 'visual' | 'json' = 'visual';
  let iamEditorDoc: Json | undefined;
  let iamEditorText = '';
  let iamEditorBaselineText = '';
  let iamEditorErrors: string[] = [];
  let iamActionPickerOpen: number | null = null;
  let iamActionSearch = '';
  let iamImpactPreview: string[] | undefined;
  let iamSimPrincipal = '';
  let iamSimAction = 'route:Invoke';
  let iamSimResource = 'arn:iamrouter::route/auto';
  const iamSimContext: Record<string, string> = {
    'iam:SpendTodayUsd': '',
    'iam:RequestsLastMinute': '',
    'iam:InputTokens': '',
    'jev:PromptShared': '',
    'sso:Group': '',
    'iam:SourceIp': '',
  };
  let iamSimResult: Load<Json> = { state: 'idle' };
  let iamNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let publication: Load<Json> = { state: 'idle' };
  let publishedConfig: Load<Json | undefined> = { state: 'idle' };
  let modelDetail: { alias: string; load: Load<Json> } | undefined;
  let modelFilter = { search: '', input: '', output: '', parameter: '', sort: 'alias-asc' };
  let historyMode: 'usage' | 'audit' = 'usage';
  let historyFilters = { principal: '', model: '', requestId: '', from: '', to: '' };
  let historyCursor: string | null = null;
  let historyCursors: (string | null)[] = [];
  let historyPage: Load<{ data: Json[]; nextCursor: string | null }> = { state: 'idle' };
  let revisions: Load<Json[]> = { state: 'idle' };
  let inspected: { revision: number; load: Load<Json> } | undefined;
  let registry: Load<Json> = { state: 'idle' };
  let draftRoutes: DraftRoute[] | undefined;
  let draftSourceLabel: string | undefined;
  let showRawJson = false;
  let routingStates: Load<Json[]> = { state: 'idle' };
  let routingStateJev: { configured: boolean; origin?: string; source?: string } | null = null;
  let jevConfigLoad: Load<Json> = { state: 'idle' };
  let jevForm = {
    enabled: false,
    endpointUrl: '',
    token: '',
    clearToken: false,
    model: '',
    timeoutMs: '3000',
    defaultSharePrompt: false,
  };
  let jevFormSynced = false;
  let jevSaving = false;
  let jevTesting = false;
  let jevResetting = false;
  let jevNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let jevTestResult:
    | {
        readonly ok: boolean;
        readonly latencyMs: number;
        readonly status: number | null;
        readonly modelUsed: string | null;
        readonly error: string | null;
      }
    | undefined;
  let routingTraces: Load<Json[]> = { state: 'idle' };
  let playgroundAlias = '';
  let playgroundUseDraft = false;
  let playgroundSeed = '1';
  let playgroundJevMode = 'ok';
  let playgroundJevModeUserSet = false;
  let playgroundFailures: Record<string, string> = {};
  let playgroundResult: Load<Json> = { state: 'idle' };
  let overviewUsageMode: 'all' | 'free' = 'all';
  let overviewQuotaFilter: 'all' | 'free' = 'all';
  let overviewQuotaSort: 'low' | 'high' = 'low';
  let providerCatalog: Load<Json[]> = { state: 'idle' };
  let providerModal: 'closed' | 'catalog' | 'catalog-connect' | 'custom' = 'closed';
  let providerCatalogFilter: 'all' | 'free_tier' | 'account_plan' | 'standard' = 'all';
  let providerCatalogSearch = '';
  let providerDraftKind = 'openai';
  let providerDraftOrigin = '';
  let providerDraftAccountId = '';
  let providerDraftAccountIdManual = false;
  let providerDraftLabel = '';
  let providerDraftAccountIdentifier = '';
  let providerDraftKeyless = false;
  let providerDraftQuotaLimit = '';
  let providerDraftQuotaUnit = 'RPD';
  let providerDraftQuotaReset = 'midnight_utc';
  let providerAccounts: Load<Json[]> = { state: 'idle' };
  let providerFilter: { search: string; tab: 'all' | 'enabled' | 'disabled' | 'custom' } = {
    search: '',
    tab: 'all',
  };
  let providerNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let providerModalNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let settingsAccountId: string | undefined;
  let settingsFocusSection: 'general' | 'rotate' = 'general';
  let settingsDraft:
    | {
        accountId: string;
        label: string;
        enabled: boolean;
        origin: string;
        quotaLimit: string;
        quotaUnit: string;
        quotaReset: string;
        rotateKeyless: boolean;
        rotateAccountIdentifier: string;
      }
    | undefined;
  let deletingAccountId: string | undefined;
  /** Advanced whenever secrets are cleared; a late issuance response must match to be shown. */
  let secretEpoch = 0;
  let issuedSecret: { credentialId: string; token: string } | undefined;
  let tokenNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let routingNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let accountSessions: Load<Json[]> = { state: 'idle' };
  let accountSessionsNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let accountPasswordNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let pendingIssue: { principalId: string; expiresAt: number } | undefined;
  let pendingRevoke: string | undefined;
  let pendingPublish:
    | { revision: number; expectedRevision: number | null; expectedGeneration: number }
    | undefined;
  let createDraft = '';
  let busy = false;

  // ---------- small safe helpers ----------
  function el(tag: string, className?: string, ...children: Child[]): DashboardNode {
    const node = doc.createElement(tag);
    if (className) node.setAttribute('class', className);
    for (const child of children) if (child) node.append(child);
    return node;
  }
  function text(tag: string, className: string | undefined, value: string): DashboardNode {
    const node = el(tag, className);
    node.textContent = value;
    return node;
  }
  function svg(tag: string, attributes: Record<string, string>): DashboardNode {
    const node = doc.createElementNS(svgNs, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }
  function button(label: string, className: string, onClick: () => void): DashboardNode {
    const node = text('button', className, label);
    node.setAttribute('type', 'button');
    node.addEventListener('click', (event) => {
      event.preventDefault();
      onClick();
    });
    return node;
  }
  function badge(
    label: string,
    tone: 'pass' | 'error' | 'muted' | 'secure' | 'dashed' | 'warn' | 'vio',
  ) {
    return text('span', `badge badge-${tone}`, label);
  }
  function ticks(node: DashboardNode): DashboardNode {
    for (const corner of ['tl', 'tr', 'bl', 'br']) {
      const tick = el('span', `tick tick-${corner}`);
      tick.setAttribute('aria-hidden', 'true');
      node.append(tick);
    }
    return node;
  }
  function panel(className: string, ...children: Child[]): DashboardNode {
    return ticks(el('div', `form-panel ${className}`.trim(), ...children));
  }
  function card(title: string, tag: string | undefined, ...children: Child[]): DashboardNode {
    const head = el('div', 'dash-card-head', text('h2', 'dash-card-title', title));
    if (tag) head.append(text('span', 'dash-card-tag', tag));
    return el('section', 'dash-card', head, ...children);
  }
  function field(label: string, input: DashboardNode, hint?: string): DashboardNode {
    const id = `dash-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${++fieldSeq}`;
    input.setAttribute('id', id);
    const caption = text('label', 'field-label', label);
    caption.setAttribute('for', id);
    return el('div', 'field', caption, input, hint ? text('span', 'field-hint', hint) : null);
  }
  let fieldSeq = 0;
  function input(value: string, placeholder: string, type = 'text'): DashboardNode {
    const node = el('input', 'input');
    node.type = type;
    node.value = value;
    node.setAttribute('placeholder', placeholder);
    node.setAttribute('autocomplete', 'off');
    return node;
  }
  function obj(value: unknown): Json | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Json)
      : undefined;
  }
  function str(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
  }
  function num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }
  function list(value: unknown): Json[] {
    return Array.isArray(value)
      ? value.map(obj).filter((item): item is Json => item !== undefined)
      : [];
  }
  function strings(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  }
  function integer(value: number): string {
    const digits = String(Math.trunc(Math.abs(value)));
    let out = '';
    for (let index = 0; index < digits.length; index++) {
      if (index > 0 && (digits.length - index) % 3 === 0) out += ',';
      out += digits[index];
    }
    return (value < 0 ? '-' : '') + out;
  }
  function utc(ms: unknown): string {
    const value = num(ms);
    if (value === undefined) return tr('common.unknown', 'Unknown');
    return `${new Date(value).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
  }
  /** Sum validated decimal strings per currency without floating-point money. */
  function moneyTotals(rows: readonly Json[], key: 'estimatedCost' | 'upstreamBilledCost'): string {
    const totals = new Map<string, { units: bigint; scale: number }>();
    let counted = 0;
    for (const row of rows) {
      const cost = obj(row[key]);
      const amount = str(cost?.amountDecimal);
      const currency = str(cost?.currency);
      if (!amount || !currency || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount)) continue;
      counted++;
      const [whole = '0', fraction = ''] = amount.split('.');
      const previous = totals.get(currency) ?? { units: 0n, scale: 0 };
      const scale = Math.max(previous.scale, fraction.length);
      totals.set(currency, {
        units:
          previous.units * 10n ** BigInt(scale - previous.scale) +
          BigInt(whole + fraction) * 10n ** BigInt(scale - fraction.length),
        scale,
      });
    }
    if (counted === 0) return tr('common.noneReported', 'None reported');
    return [...totals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, { units, scale }]) => {
        const digits = units.toString().padStart(scale + 1, '0');
        const decimal =
          scale === 0
            ? digits
            : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
                .replace(/0+$/, '')
                .replace(/\.$/, '');
        return `${decimal} ${currency}`;
      })
      .join(' · ');
  }
  function statusMessage(status: number, subject: string): { label: string; detail: string } {
    if (status === 403)
      return {
        label: tr('common.denied', 'Denied'),
        detail: tr('error.deniedDetail', 'Your IAM policy does not allow {{subject}}.', {
          subject,
        }),
      };
    if (status === 404)
      return {
        label: tr('common.notAvailable', 'Not available'),
        detail: tr('error.notAvailableDetail', '{{subject}} is not configured on this runtime.', {
          subject,
        }),
      };
    if (status === 400)
      return {
        label: tr('common.invalid', 'Invalid'),
        detail: tr('error.invalidDetail', 'The request was rejected. Check the filters.'),
      };
    if (status === 409)
      return {
        label: tr('common.conflict', 'Conflict'),
        detail: tr(
          'error.conflictDetail',
          'Publication changed since it was read. Refresh and review again.',
        ),
      };
    return {
      label: tr('common.unavailable', 'Unavailable'),
      detail: tr(
        'error.unavailableDetail',
        '{{subject}} is unavailable: backend, database grant or durable audit not ready.',
        { subject },
      ),
    };
  }
  function errorState(status: number, subject: string): DashboardNode {
    const message = statusMessage(status, subject);
    const node = el(
      'div',
      status === 404 ? 'dash-state' : 'dash-state is-error',
      badge(message.label, status === 404 ? 'dashed' : 'error'),
      text('span', 'dash-state-text', message.detail),
    );
    node.setAttribute('role', 'status');
    return node;
  }
  function emptyState(label: string, detail: string): DashboardNode {
    return el('div', 'dash-state', badge(label, 'dashed'), text('span', 'dash-state-text', detail));
  }
  function loadingState(): DashboardNode {
    return el(
      'div',
      'dash-state',
      badge(tr('common.loading', 'Loading'), 'muted'),
      text('span', 'dash-state-text', '…'),
    );
  }
  function notice(value: { tone: 'pass' | 'error' | 'info'; text: string } | undefined) {
    if (!value) return null;
    const node = el(
      'div',
      `dash-notice is-${value.tone}`,
      badge(
        value.tone === 'pass'
          ? tr('common.done', 'Done')
          : value.tone === 'error'
            ? tr('common.error', 'Error')
            : tr('common.info', 'Info'),
        value.tone === 'pass' ? 'pass' : value.tone === 'error' ? 'error' : 'muted',
      ),
      text('span', 'dash-state-text', value.text),
    );
    node.setAttribute('role', 'status');
    node.setAttribute('aria-live', 'polite');
    return node;
  }
  function table(headers: readonly string[], rows: readonly Child[][]): DashboardNode {
    const head = el('tr', undefined);
    for (const header of headers) {
      const cell = text('th', undefined, header);
      cell.setAttribute('scope', 'col');
      head.append(cell);
    }
    const body = el('tbody', undefined);
    for (const row of rows) {
      const tr = el('tr', undefined);
      for (const value of row) {
        const cell = el('td', undefined);
        if (value) cell.append(value);
        tr.append(cell);
      }
      body.append(tr);
    }
    return el(
      'div',
      'dash-table-wrap',
      el('table', 'dash-table', el('thead', undefined, head), body),
    );
  }
  function mono(value: string): DashboardNode {
    return text('span', 'mono', value);
  }
  function definitions(pairs: readonly [string, Child][]): DashboardNode {
    const dl = el('dl', 'dash-dl');
    for (const [term, value] of pairs) {
      dl.append(el('div', 'dash-dl-row', text('dt', undefined, term), el('dd', undefined, value)));
    }
    return dl;
  }

  // ---------- data ----------
  async function read(
    path: string,
    body?: unknown,
    methodOverride?: 'POST' | 'PUT' | 'DELETE',
  ): Promise<Settled> {
    const started = epoch;
    try {
      const response = await env.request(
        path,
        methodOverride !== undefined
          ? { method: methodOverride, ...(body !== undefined ? { body } : {}) }
          : body === undefined
            ? undefined
            : { method: 'POST', body },
      );
      if (started !== epoch) return { state: 'idle' };
      if (response.status === 401) {
        env.unauthorized();
        return { state: 'idle' };
      }
      if (!response.ok) {
        let errorCode: string | undefined;
        let message: string | undefined;
        try {
          const payload = obj(await response.json());
          errorCode = str(payload?.error);
          message = str(payload?.message);
          if (!message && Array.isArray(payload?.details)) {
            const firstDetail = payload.details.find(
              (item): item is string => typeof item === 'string',
            );
            if (firstDetail) message = firstDetail;
          }
        } catch {
          // Non-JSON or empty error response.
        }
        return started === epoch
          ? {
              state: 'error',
              status: response.status,
              ...(errorCode ? { errorCode } : {}),
              ...(message ? { message } : {}),
            }
          : { state: 'idle' };
      }
      const data = await response.json();
      return started === epoch ? { state: 'ready', data } : { state: 'idle' };
    } catch {
      return started === epoch ? { state: 'error', status: 503 } : { state: 'idle' };
    }
  }
  function current(started: number): boolean {
    return started === epoch && session !== undefined;
  }
  async function loadModels() {
    const started = epoch;
    models = { state: 'loading' };
    render();
    const result = await read('/management/v1/models');
    if (!current(started) || result.state === 'idle') return;
    models =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  async function loadOverviewUsage() {
    const started = epoch;
    if (!session?.capabilities.usage) {
      overviewUsage = { state: 'error', status: 404 };
      return;
    }
    overviewUsage = { state: 'loading' };
    const result = await read('/management/v1/usage?limit=100');
    if (!current(started) || result.state === 'idle') return;
    overviewUsage =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  function summarizeOutcomes(rows: readonly Json[]) {
    const requestIds = new Set<string>();
    let succeeded = 0;
    let failed = 0;
    let unknown = 0;
    for (const row of rows) {
      const reqId = str(row.requestId);
      if (reqId) requestIds.add(reqId);
      const outcome = str(row.outcome);
      if (outcome === 'succeeded') succeeded += 1;
      else if (outcome === 'failed') failed += 1;
      else unknown += 1;
    }
    return { requests: requestIds.size, succeeded, failed, unknown };
  }
  function summarizeLatency(rows: readonly Json[]) {
    let count = 0;
    let sum = 0;
    let minMs = Number.POSITIVE_INFINITY;
    let maxMs = Number.NEGATIVE_INFINITY;
    for (const row of rows) {
      const latency = num(row.latencyMs);
      if (latency !== undefined && latency >= 0) {
        count += 1;
        sum += latency;
        if (latency < minMs) minMs = latency;
        if (latency > maxMs) maxMs = latency;
      }
    }
    return count === 0 ? null : { count, minMs, avgMs: Math.round(sum / count), maxMs };
  }
  function publishedRouteFor(alias: string): Json | undefined {
    if (publishedConfig.state !== 'ready' || !publishedConfig.data) return undefined;
    return list(publishedConfig.data.routes).find((route) => str(route.alias) === alias);
  }
  function sortedCandidates(route: Json): Json[] {
    return list(route.candidates).sort(
      (a, b) =>
        (num(a.priority) ?? 0) - (num(b.priority) ?? 0) ||
        ((str(a.id) ?? '') < (str(b.id) ?? '') ? -1 : 1),
    );
  }
  function extractDraftRoutes(configuration: Json): DraftRoute[] {
    return list(configuration.routes).map((route) => {
      const alias = str(route.alias) ?? '';
      const id = str(route.id) ?? alias;
      const rawStrategy = str(route.strategy);
      const strategy: DraftRouteStrategy =
        rawStrategy === 'priority' ||
        rawStrategy === 'weighted' ||
        rawStrategy === 'latency' ||
        rawStrategy === 'jev-research' ||
        rawStrategy === 'jev'
          ? rawStrategy
          : 'administrator-priority';
      const policy = obj(route.policy);
      const research = obj(route.research);
      const candidates = sortedCandidates(route).map((cand, index) => {
        const w = num(cand.weight);
        const desc = str(cand.description);
        return {
          id: str(cand.id) ?? `candidate-${index + 1}`,
          transportProviderId: str(cand.transportProviderId) ?? '',
          providerId: str(cand.providerId) ?? '',
          upstreamModelId: str(cand.upstreamModelId) ?? '',
          providerSlug: str(cand.providerSlug) ?? null,
          priority: num(cand.priority) ?? index * 10,
          ...(w !== undefined ? { weight: w } : {}),
          ...(desc !== undefined ? { description: desc } : {}),
        };
      });
      const onUndecidedRaw = str(research?.onUndecided);
      const onUndecided =
        onUndecidedRaw === 'weighted' || onUndecidedRaw === 'latency'
          ? onUndecidedRaw
          : onUndecidedRaw === 'priority'
            ? 'priority'
            : undefined;
      const maxAttempts = num(policy?.maxAttempts);
      const totalTimeoutMs = num(policy?.totalTimeoutMs);
      const timeoutMs = num(research?.timeoutMs);
      const question = str(research?.question);
      return {
        id,
        alias,
        strategy,
        ...(maxAttempts !== undefined ? { maxAttempts } : {}),
        ...(totalTimeoutMs !== undefined ? { totalTimeoutMs } : {}),
        sharePrompt: research?.sharePrompt === true,
        ...(research?.enabled === true ? { jevEnabled: true } : {}),
        ...(typeof research?.minProbability === 'number'
          ? { minProbability: research.minProbability }
          : {}),
        ...(typeof research?.minMargin === 'number' ? { minMargin: research.minMargin } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(question !== undefined ? { question } : {}),
        ...(onUndecided !== undefined ? { onUndecided } : {}),
        candidates,
      };
    });
  }
  function syncJevFormFromPayload(payload: Json) {
    jevForm = {
      enabled: payload.enabled === true,
      endpointUrl: str(payload.endpointUrl) ?? str(payload.origin) ?? '',
      token: '',
      clearToken: false,
      model: str(payload.model) ?? '',
      timeoutMs: String(num(payload.timeoutMs) ?? 3000),
      defaultSharePrompt: payload.defaultSharePrompt === true,
    };
    jevFormSynced = true;
    const active = payload.enabled === true && payload.tokenConfigured === true;
    const jevOrigin = str(payload.origin);
    const jevSource = str(payload.source);
    routingStateJev = {
      configured: active,
      ...(jevOrigin ? { origin: jevOrigin } : {}),
      ...(jevSource ? { source: jevSource } : {}),
    };
    if (active && !playgroundJevModeUserSet) {
      playgroundJevMode = 'live';
    } else if (!active && playgroundJevMode === 'live') {
      playgroundJevMode = 'ok';
    }
  }
  async function loadJevConfig(forceFormSync = false) {
    if (session?.capabilities.routingState === false) return;
    const started = epoch;
    jevConfigLoad = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing/jev');
    if (!current(started) || result.state === 'idle') return;
    if (result.state === 'ready') {
      const payload = obj(result.data);
      if (payload && typeof payload.source === 'string') {
        jevConfigLoad = { state: 'ready', data: payload };
        if (!jevFormSynced || forceFormSync) {
          syncJevFormFromPayload(payload);
        }
      } else {
        jevConfigLoad = { state: 'idle' };
      }
    } else {
      jevConfigLoad = result;
    }
    render();
  }
  async function saveJevConfig() {
    if (jevSaving) return;
    const endpoint = jevForm.endpointUrl.trim();
    if (!endpoint) {
      jevNotice = {
        tone: 'error',
        text: tr(
          'routing.jevConfig.endpointRequired',
          'Enter a public HTTPS endpoint URL before saving.',
        ),
      };
      render();
      return;
    }
    const timeoutVal = Number.parseInt(jevForm.timeoutMs, 10);
    if (!Number.isSafeInteger(timeoutVal) || timeoutVal < 500 || timeoutVal > 30000) {
      jevNotice = {
        tone: 'error',
        text: tr(
          'routing.jevConfig.timeoutRangeError',
          'Timeout must be an integer between 500 and 30000 ms.',
        ),
      };
      render();
      return;
    }
    jevSaving = true;
    jevNotice = undefined;
    render();
    try {
      const payload: Record<string, unknown> = {
        enabled: jevForm.enabled,
        endpointUrl: endpoint,
        model: jevForm.model.trim() || null,
        timeoutMs: timeoutVal,
        defaultSharePrompt: jevForm.defaultSharePrompt,
        ...(jevForm.token.trim() ? { token: jevForm.token.trim() } : {}),
        ...(jevForm.clearToken ? { clearToken: true } : {}),
      };
      const result = await mutateMethod('PUT', '/management/v1/routing/jev', payload);
      if (result.state === 'idle') return;
      if (result.state === 'ready') {
        const data = obj(result.data) ?? {};
        jevConfigLoad = { state: 'ready', data };
        syncJevFormFromPayload(data);
        jevNotice = {
          tone: 'pass',
          text: tr(
            'routing.jevConfig.savedNotice',
            'Jev Choice configuration saved and activated.',
          ),
        };
      } else {
        jevNotice = {
          tone: 'error',
          text:
            result.message ??
            tr('routing.jevConfig.saveFailed', 'Could not save Jev Choice configuration.'),
        };
      }
    } finally {
      jevSaving = false;
      render();
    }
  }
  async function testJevConnection() {
    if (jevTesting) return;
    jevTesting = true;
    jevTestResult = undefined;
    jevNotice = undefined;
    render();
    try {
      const timeoutVal = Number.parseInt(jevForm.timeoutMs, 10);
      const body: Record<string, unknown> = {
        ...(jevForm.endpointUrl.trim() ? { endpointUrl: jevForm.endpointUrl.trim() } : {}),
        ...(jevForm.token.trim() ? { token: jevForm.token.trim() } : {}),
        ...(jevForm.clearToken ? { clearToken: true } : {}),
        model: jevForm.model.trim() || null,
        ...(Number.isSafeInteger(timeoutVal) && timeoutVal >= 500 && timeoutVal <= 30000
          ? { timeoutMs: timeoutVal }
          : {}),
      };
      const result = await mutateMethod('POST', '/management/v1/routing/jev/test', body);
      if (result.state === 'idle') return;
      if (result.state === 'ready') {
        const data = obj(result.data) ?? {};
        jevTestResult = {
          ok: data.ok === true,
          latencyMs: num(data.latencyMs) ?? 0,
          status: num(data.status) ?? null,
          modelUsed: str(data.modelUsed) ?? null,
          error: str(data.error) ?? null,
        };
      } else {
        jevNotice = {
          tone: 'error',
          text:
            result.message ?? tr('routing.jevConfig.testFailed', 'Connection test request failed.'),
        };
      }
    } finally {
      jevTesting = false;
      render();
    }
  }
  async function resetJevConfig() {
    if (jevResetting) return;
    jevResetting = true;
    jevNotice = undefined;
    jevTestResult = undefined;
    render();
    try {
      const result = await mutateMethod('DELETE', '/management/v1/routing/jev');
      if (result.state === 'idle') return;
      if (result.state === 'ready') {
        const data = obj(result.data) ?? {};
        jevConfigLoad = { state: 'ready', data };
        syncJevFormFromPayload(data);
        jevNotice = {
          tone: 'pass',
          text: tr(
            'routing.jevConfig.resetNotice',
            'Database override removed; reverted to fallback configuration.',
          ),
        };
      } else {
        jevNotice = {
          tone: 'error',
          text:
            result.message ??
            tr('routing.jevConfig.resetFailed', 'Could not reset Jev Choice configuration.'),
        };
      }
    } finally {
      jevResetting = false;
      render();
    }
  }
  async function loadRoutingStates() {
    if (session?.capabilities.routingState === false) return;
    const started = epoch;
    routingStates = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing/state');
    if (!current(started) || result.state === 'idle') return;
    if (result.state === 'ready') {
      const payload = obj(result.data);
      routingStates = { state: 'ready', data: list(payload?.targets) };
      const stateJev = obj(payload?.jev);
      const stateCaps = obj(payload?.capabilities);
      if (stateJev || stateCaps) {
        const configured = stateJev?.configured === true || stateCaps?.jevChoice === true;
        const jevOrigin = str(stateJev?.origin);
        routingStateJev = { configured, ...(jevOrigin ? { origin: jevOrigin } : {}) };
        if (configured && !playgroundJevModeUserSet) {
          playgroundJevMode = 'live';
        }
      }
    } else {
      routingStates = result;
    }
    render();
  }
  async function resetRoutingState(targetKey?: string) {
    const result = await mutate(
      '/management/v1/routing/state/reset',
      targetKey ? { targetKey } : {},
    );
    if (result.state === 'ready') {
      routingStates = { state: 'ready', data: list(obj(result.data)?.targets) };
      routingNotice = {
        tone: 'pass',
        text: targetKey
          ? tr('routing.resetTargetNotice', 'Reset cooldown/circuit state for {{target}}.', {
              target: targetKey,
            })
          : tr('routing.resetAllNotice', 'Reset all target cooldown/circuit states.'),
      };
    } else if (result.state === 'error') {
      routingNotice = {
        tone: 'error',
        text: statusMessage(result.status, 'routing state reset').detail,
      };
    }
    render();
  }
  async function loadRoutingTraces() {
    if (session?.capabilities.routingTraces === false) return;
    const started = epoch;
    routingTraces = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing/traces?limit=25');
    if (!current(started) || result.state === 'idle') return;
    routingTraces =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  async function runPlaygroundDryRun(routeObj: DraftRoute | Json | undefined, isDraft: boolean) {
    if (!routeObj) return;
    const started = epoch;
    playgroundResult = { state: 'loading' };
    render();
    const alias = str(routeObj.alias) ?? playgroundAlias;
    const seed = Number.parseInt(playgroundSeed, 10);
    const cands = Array.isArray(routeObj.candidates) ? (routeObj.candidates as Json[]) : [];
    const body: Record<string, unknown> = {
      alias,
      seed: Number.isSafeInteger(seed) && seed >= 0 ? seed : 1,
      simulatedFailures: Object.fromEntries(
        cands.map((c) => {
          const cid = str(c.id) ?? '';
          return [cid, playgroundFailures[cid] ?? 'ok'];
        }),
      ),
    };
    const strat = str(routeObj.strategy) ?? 'priority';
    if (strat === 'jev' || strat === 'jev-research') {
      if (playgroundJevMode === 'live') {
        body.liveJev = true;
      } else {
        body.simulatedJev = { mode: playgroundJevMode };
      }
    }
    if (isDraft) {
      const dr = routeObj as DraftRoute;
      body.draftRoute = {
        id: dr.id,
        alias: dr.alias,
        strategy: dr.strategy,
        candidates: dr.candidates.map((c) => ({
          id: c.id,
          transportProviderId: c.transportProviderId,
          providerId: c.providerId,
          upstreamModelId: c.upstreamModelId,
          providerSlug: c.providerSlug,
          priority: c.priority,
          ...(c.weight !== undefined ? { weight: c.weight } : {}),
          ...(c.description ? { description: c.description } : {}),
        })),
        ...(dr.maxAttempts || dr.totalTimeoutMs
          ? {
              policy: {
                ...(dr.maxAttempts ? { maxAttempts: dr.maxAttempts } : {}),
                ...(dr.totalTimeoutMs ? { totalTimeoutMs: dr.totalTimeoutMs } : {}),
              },
            }
          : {}),
        research: {
          enabled: Boolean(dr.jevEnabled),
          sharePrompt: dr.sharePrompt,
          ...(dr.minProbability !== undefined ? { minProbability: dr.minProbability } : {}),
          ...(dr.minMargin !== undefined ? { minMargin: dr.minMargin } : {}),
          ...(dr.timeoutMs !== undefined ? { timeoutMs: dr.timeoutMs } : {}),
          ...(dr.question ? { question: dr.question } : {}),
          ...(dr.onUndecided ? { onUndecided: dr.onUndecided } : {}),
        },
      };
    }
    const result = await mutate('/management/v1/routing/dry-run', body);
    if (!current(started) || result.state === 'idle') return;
    playgroundResult =
      result.state === 'ready' ? { state: 'ready', data: obj(result.data) ?? {} } : result;
    render();
  }
  async function loadPublishedConfiguration(revision: number) {
    const started = epoch;
    publishedConfig = { state: 'loading' };
    const result = await read('/management/v1/routing-configurations/read', { revision });
    if (!current(started) || result.state === 'idle') return;
    publishedConfig =
      result.state === 'ready'
        ? { state: 'ready', data: obj(obj(result.data)?.configuration) }
        : result;
    render();
  }
  async function loadPublication() {
    const started = epoch;
    if (!session?.capabilities.routingConfiguration) {
      publication = { state: 'error', status: 404 };
      publishedConfig = { state: 'error', status: 404 };
      return;
    }
    publication = { state: 'loading' };
    const result = await read('/management/v1/routing-configurations/read', { revision: null });
    if (!current(started) || result.state === 'idle') return;
    publication =
      result.state === 'ready'
        ? { state: 'ready', data: obj(obj(result.data)?.publication) ?? {} }
        : result;
    if (publication.state === 'ready') {
      const rev = num(publication.data.revision);
      if (rev !== undefined) void loadPublishedConfiguration(rev);
      else publishedConfig = { state: 'ready', data: undefined };
    }
    render();
  }
  async function loadProviderCatalog() {
    const started = epoch;
    providerCatalog = { state: 'loading' };
    const result = await read('/management/v1/providers/catalog');
    if (!current(started) || result.state === 'idle') return;
    if (result.state === 'ready') {
      providerCatalog = { state: 'ready', data: list(obj(result.data)?.data) };
    } else {
      providerCatalog = { state: 'ready', data: [] };
    }
    render();
  }
  async function loadProviderAccounts() {
    const started = epoch;
    if (!session?.capabilities.providerAccounts) {
      providerAccounts = { state: 'error', status: 404 };
      render();
      return;
    }
    providerAccounts = { state: 'loading' };
    render();
    const result = await read('/management/v1/provider-accounts');
    if (!current(started) || result.state === 'idle') return;
    providerAccounts =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  async function loadRevisions() {
    const started = epoch;
    if (!session?.capabilities.routingConfiguration) {
      revisions = { state: 'error', status: 404 };
      return;
    }
    revisions = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing-configurations/read', {
      view: 'revisions',
      limit: 20,
      cursor: null,
    });
    if (!current(started) || result.state === 'idle') return;
    revisions =
      result.state === 'ready'
        ? { state: 'ready', data: list(obj(result.data)?.revisions) }
        : result;
    render();
  }
  async function inspect(revision: number) {
    const started = epoch;
    inspected = { revision, load: { state: 'loading' } };
    render();
    const result = await read('/management/v1/routing-configurations/read', { revision });
    if (!current(started) || result.state === 'idle') return;
    inspected = {
      revision,
      load: result.state === 'ready' ? { state: 'ready', data: obj(result.data) ?? {} } : result,
    };
    render();
  }
  async function loadRegistry() {
    const started = epoch;
    registry = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing-configurations/read', {
      view: 'approved-registry',
    });
    if (!current(started) || result.state === 'idle') return;
    registry =
      result.state === 'ready'
        ? { state: 'ready', data: obj(obj(result.data)?.registry) ?? {} }
        : result;
    render();
  }
  async function openModel(alias: string) {
    const started = epoch;
    modelDetail = { alias, load: { state: 'loading' } };
    render();
    const result = await read(`/management/v1/models/${encodeURIComponent(alias)}`);
    if (!current(started) || result.state === 'idle') return;
    modelDetail = {
      alias,
      load: result.state === 'ready' ? { state: 'ready', data: obj(result.data) ?? {} } : result,
    };
    render();
  }
  function historyQuery(format: 'json' | 'csv'): string {
    const params: string[] = ['limit=25'];
    const add = (key: string, value: string) => {
      if (value.trim()) params.push(`${key}=${encodeURIComponent(value.trim())}`);
    };
    add('principal_id', historyFilters.principal);
    add('model', historyFilters.model);
    add('request_id', historyFilters.requestId);
    add('from_ms', historyFilters.from);
    add('to_ms', historyFilters.to);
    if (historyCursor) params.push(`cursor=${encodeURIComponent(historyCursor)}`);
    if (format === 'csv') params.push('format=csv');
    return `/management/v1/${historyMode}?${params.join('&')}`;
  }
  async function loadHistory() {
    const started = epoch;
    if (!session?.capabilities[historyMode]) {
      historyPage = { state: 'error', status: 404 };
      render();
      return;
    }
    historyPage = { state: 'loading' };
    render();
    const result = await read(historyQuery('json'));
    if (!current(started) || result.state === 'idle') return;
    if (result.state === 'ready') {
      const body = obj(result.data);
      historyPage = {
        state: 'ready',
        data: { data: list(body?.data), nextCursor: str(body?.next_cursor) ?? null },
      };
    } else historyPage = result;
    render();
  }
  async function exportHistory() {
    const started = epoch;
    try {
      const response = await env.request(historyQuery('csv'));
      if (!current(started)) return;
      if (response.status === 401) {
        env.unauthorized();
        return;
      }
      if (!response.ok) {
        historyPage = { state: 'error', status: response.status };
        render();
        return;
      }
      env.download(`${historyMode}-current-page.csv`, await response.text());
    } catch {
      historyPage = { state: 'error', status: 503 };
      render();
    }
  }
  async function mutate(path: string, body: unknown): Promise<Settled> {
    busy = true;
    render();
    try {
      return await read(path, body);
    } finally {
      busy = false;
    }
  }
  async function mutateMethod(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<Settled> {
    busy = true;
    render();
    try {
      return await read(path, body, method);
    } finally {
      busy = false;
    }
  }

  async function loadOverviewSummary() {
    const started = epoch;
    if (!session?.capabilities.overview) {
      overviewSummary = { state: 'idle' };
      return;
    }
    overviewSummary = { state: 'loading' };
    render();
    const result = await read('/management/v1/overview');
    if (!current(started) || result.state === 'idle') return;
    overviewSummary =
      result.state === 'ready' ? { state: 'ready', data: obj(result.data) ?? {} } : result;
    render();
  }
  async function loadTokenList() {
    const started = epoch;
    if (!session?.capabilities.overview) {
      tokenList = { state: 'idle' };
      return;
    }
    tokenList = { state: 'loading' };
    render();
    const result = await read('/management/v1/proxy-tokens/list');
    if (!current(started) || result.state === 'idle') return;
    tokenList =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  async function loadAccountSessions() {
    const started = epoch;
    if (!session?.capabilities.accountSessions) {
      accountSessions = { state: 'error', status: 404 };
      render();
      return;
    }
    accountSessions = { state: 'loading' };
    render();
    const result = await read('/management/v1/account/sessions');
    if (!current(started) || result.state === 'idle') return;
    accountSessions =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.data) } : result;
    render();
  }
  async function loadIamAll() {
    const started = epoch;
    if (!session?.capabilities.iam) {
      iamUsers = { state: 'error', status: 404 };
      iamGroups = { state: 'error', status: 404 };
      iamRoles = { state: 'error', status: 404 };
      iamPolicies = { state: 'error', status: 404 };
      render();
      return;
    }
    iamUsers = { state: 'loading' };
    iamGroups = { state: 'loading' };
    iamRoles = { state: 'loading' };
    iamPolicies = { state: 'loading' };
    render();
    const [uRes, gRes, rRes, pRes, cRes] = await Promise.all([
      read('/management/v1/iam/users'),
      read('/management/v1/iam/groups'),
      read('/management/v1/iam/roles'),
      read('/management/v1/iam/policies'),
      read('/management/v1/iam/catalog'),
    ]);
    if (!current(started)) return;
    if (uRes.state !== 'idle') {
      iamUsers =
        uRes.state === 'ready' ? { state: 'ready', data: list(obj(uRes.data)?.data) } : uRes;
    }
    if (gRes.state !== 'idle') {
      iamGroups =
        gRes.state === 'ready' ? { state: 'ready', data: list(obj(gRes.data)?.data) } : gRes;
    }
    if (rRes.state !== 'idle') {
      iamRoles =
        rRes.state === 'ready' ? { state: 'ready', data: list(obj(rRes.data)?.data) } : rRes;
    }
    if (pRes.state !== 'idle') {
      iamPolicies =
        pRes.state === 'ready' ? { state: 'ready', data: list(obj(pRes.data)?.data) } : pRes;
    }
    if (cRes.state === 'ready') {
      iamCatalog = { state: 'ready', data: obj(cRes.data) ?? {} };
    }
    if (!iamSimPrincipal && iamUsers.state === 'ready' && iamUsers.data.length > 0) {
      iamSimPrincipal = str(iamUsers.data[0]?.principalId) ?? '';
    }
    render();
  }
  function isViewAllowed(id: ViewId): boolean {
    if (!session) return false;
    const perms = session.permissions;
    if (id === 'iam') {
      return perms ? perms.isAdmin || perms.iamRead : session.capabilities.iam === true;
    }
    if (perms && !perms.isAdmin) {
      if (id === 'routing' && !perms.routingRead) return false;
      if (id === 'providers' && !perms.routingRead) return false;
    }
    return true;
  }
  function validateClientPolicyDoc(raw: unknown): string[] {
    const errors: string[] = [];
    const docObj = obj(raw);
    if (!docObj) return [tr('iam.val.mustBeObject', 'Policy document must be a JSON object')];
    const hasCtrl = (value: string): boolean => {
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 32 || code === 127) return true;
      }
      return false;
    };
    const isValidSid = (value: unknown): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= 128 && !hasCtrl(value);
    const isValidPattern = (value: unknown): value is string =>
      typeof value === 'string' && value.length > 0 && value.length <= 512 && !hasCtrl(value);
    const isValidIpv4 = (address: string): boolean => {
      if (!/^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/u.test(address)) return false;
      return address.split('.').every((p) => {
        const n = Number(p);
        return Number.isInteger(n) && n >= 0 && n <= 255;
      });
    };
    const isValidIpv6 = (address: string): boolean => {
      if (!address.includes(':') || address.length > 45 || /[^0-9a-fA-F:.]/u.test(address)) {
        return false;
      }
      const lower = address.toLowerCase();
      const parts = lower.split('::');
      if (parts.length > 2) return false;
      const countSeg = (seg: string, allowV4: boolean): number => {
        if (seg === '') return 0;
        const pieces = seg.split(':');
        let groups = 0;
        for (let i = 0; i < pieces.length; i++) {
          const piece = pieces[i] ?? '';
          if (piece.includes('.')) {
            if (!allowV4 || i !== pieces.length - 1 || !isValidIpv4(piece)) return -1;
            groups += 2;
          } else {
            if (!/^[0-9a-f]{1,4}$/u.test(piece)) return -1;
            groups += 1;
          }
        }
        return groups;
      };
      const hasDouble = parts.length === 2;
      const left = countSeg(parts[0] ?? '', !hasDouble);
      const right = hasDouble ? countSeg(parts[1] ?? '', true) : 0;
      if (left < 0 || right < 0) return false;
      return hasDouble ? left + right < 8 : left === 8;
    };
    const isValidCidr = (value: unknown): boolean => {
      if (typeof value !== 'string' || value.length === 0 || value.length > 64 || hasCtrl(value)) {
        return false;
      }
      const slash = value.indexOf('/');
      const ipPart = slash < 0 ? value : value.slice(0, slash);
      const prefixPart = slash < 0 ? undefined : value.slice(slash + 1);
      const isV4 = isValidIpv4(ipPart);
      const isV6 = !isV4 && isValidIpv6(ipPart);
      if (!isV4 && !isV6) return false;
      if (prefixPart !== undefined) {
        if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(prefixPart)) return false;
        const prefix = Number(prefixPart);
        const maxBits = isV4 ? 32 : 128;
        if (!Number.isInteger(prefix) || prefix < 0 || prefix > maxBits) return false;
      }
      return true;
    };

    const allowedTop = ['Version', 'Id', 'Statement'];
    for (const k of Object.keys(docObj)) {
      if (!allowedTop.includes(k))
        errors.push(tr('iam.val.unknownField', 'Unknown policy field "{{field}}"', { field: k }));
    }
    if (docObj.Version !== '2026-12-17' && docObj.Version !== '2012-10-17') {
      errors.push(tr('iam.val.invalidVersion', 'Version must be "2026-12-17" or "2012-10-17"'));
    }
    if (docObj.Id !== undefined && !isValidSid(docObj.Id)) {
      errors.push(tr('iam.val.invalidId', 'Id must be a non-empty string (max 128 chars)'));
    }
    const stmts = Array.isArray(docObj.Statement) ? docObj.Statement : null;
    if (!stmts || stmts.length === 0 || stmts.length > 256) {
      errors.push(
        tr(
          'iam.val.invalidStatementArray',
          'Statement must be a non-empty array of up to 256 statements',
        ),
      );
      return errors;
    }
    const allowedStmt = ['Sid', 'Effect', 'Action', 'Resource', 'Condition'];
    const numericOps = [
      'NumericEquals',
      'NumericNotEquals',
      'NumericLessThan',
      'NumericLessThanEquals',
      'NumericGreaterThan',
      'NumericGreaterThanEquals',
    ];
    const stringOps = ['StringEquals', 'StringNotEquals', 'StringLike', 'StringNotLike'];
    const ipOps = ['IpAddress', 'NotIpAddress'];
    const allowedOps = [...numericOps, ...stringOps, 'Bool', ...ipOps];
    const condKeyRe = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/u;
    stmts.forEach((rawStmt, idx) => {
      const s = obj(rawStmt);
      if (!s) {
        errors.push(
          tr('iam.val.stmtMustBeObject', 'Statement[{{index}}] must be an object', { index: idx }),
        );
        return;
      }
      for (const k of Object.keys(s)) {
        if (!allowedStmt.includes(k))
          errors.push(
            tr('iam.val.stmtUnknownField', 'Statement[{{index}}]: unknown field "{{field}}"', {
              index: idx,
              field: k,
            }),
          );
      }
      if (s.Sid !== undefined && !isValidSid(s.Sid)) {
        errors.push(
          tr(
            'iam.val.stmtInvalidSid',
            'Statement[{{index}}].Sid must be a non-empty string (max 128 chars)',
            { index: idx },
          ),
        );
      }
      if (s.Effect !== 'Allow' && s.Effect !== 'Deny') {
        errors.push(
          tr('iam.val.stmtInvalidEffect', 'Statement[{{index}}].Effect must be Allow or Deny', {
            index: idx,
          }),
        );
      }
      const actions = Array.isArray(s.Action) ? s.Action : s.Action !== undefined ? [s.Action] : [];
      const resources = Array.isArray(s.Resource)
        ? s.Resource
        : s.Resource !== undefined
          ? [s.Resource]
          : [];
      if (
        actions.length === 0 ||
        actions.length > 1024 ||
        actions.some((a) => !isValidPattern(a))
      ) {
        errors.push(
          tr(
            'iam.val.stmtInvalidAction',
            'Statement[{{index}}].Action must be a non-empty string or string array',
            { index: idx },
          ),
        );
      }
      if (
        resources.length === 0 ||
        resources.length > 1024 ||
        resources.some((r) => !isValidPattern(r))
      ) {
        errors.push(
          tr(
            'iam.val.stmtInvalidResource',
            'Statement[{{index}}].Resource must be a non-empty string or string array',
            { index: idx },
          ),
        );
      }
      if (s.Condition !== undefined) {
        const cond = obj(s.Condition);
        const condEntriesList = cond ? Object.entries(cond) : [];
        if (!cond || condEntriesList.length === 0 || condEntriesList.length > 32) {
          errors.push(
            tr(
              'iam.val.stmtInvalidCondition',
              'Statement[{{index}}].Condition must contain 1 to 32 operators',
              { index: idx },
            ),
          );
        } else {
          for (const [op, rawKmap] of condEntriesList) {
            if (!allowedOps.includes(op)) {
              errors.push(
                tr(
                  'iam.val.stmtUnknownOp',
                  'Statement[{{index}}].Condition: unknown operator "{{op}}"',
                  { index: idx, op },
                ),
              );
              continue;
            }
            const kmap = obj(rawKmap);
            const kEntries = kmap ? Object.entries(kmap) : [];
            if (!kmap || kEntries.length === 0 || kEntries.length > 64) {
              errors.push(
                tr(
                  'iam.val.stmtInvalidOpMap',
                  'Statement[{{index}}].Condition.{{op}} must map 1 to 64 keys',
                  { index: idx, op },
                ),
              );
              continue;
            }
            for (const [ck, rawVal] of kEntries) {
              if (!condKeyRe.test(ck)) {
                errors.push(
                  tr(
                    'iam.val.stmtInvalidCondKey',
                    'Statement[{{index}}].Condition.{{op}}: invalid condition key "{{key}}"',
                    { index: idx, op, key: ck },
                  ),
                );
                continue;
              }
              const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
              if (vals.length === 0 || vals.length > 64) {
                errors.push(
                  tr(
                    'iam.val.stmtInvalidOperand',
                    'Statement[{{index}}].Condition.{{op}}.{{key}}: operand must be non-empty (max 64 values)',
                    { index: idx, op, key: ck },
                  ),
                );
                continue;
              }
              for (const item of vals) {
                if (numericOps.includes(op)) {
                  const okNum =
                    (typeof item === 'number' && Number.isFinite(item)) ||
                    (typeof item === 'string' &&
                      item.trim().length > 0 &&
                      item.length <= 64 &&
                      Number.isFinite(Number(item)));
                  if (!okNum) {
                    errors.push(
                      tr(
                        'iam.val.stmtInvalidNumber',
                        'Statement[{{index}}].Condition.{{op}}.{{key}}: value must be a finite number',
                        { index: idx, op, key: ck },
                      ),
                    );
                    break;
                  }
                } else if (op === 'Bool') {
                  const okBool = typeof item === 'boolean' || item === 'true' || item === 'false';
                  if (!okBool) {
                    errors.push(
                      tr(
                        'iam.val.stmtInvalidBool',
                        'Statement[{{index}}].Condition.{{op}}.{{key}}: value must be a boolean',
                        { index: idx, op, key: ck },
                      ),
                    );
                    break;
                  }
                } else if (ipOps.includes(op)) {
                  if (!isValidCidr(item)) {
                    errors.push(
                      tr(
                        'iam.val.stmtInvalidCidr',
                        'Statement[{{index}}].Condition.{{op}}.{{key}}: value must be a valid IPv4/IPv6 or CIDR',
                        { index: idx, op, key: ck },
                      ),
                    );
                    break;
                  }
                } else if (stringOps.includes(op)) {
                  if (typeof item !== 'string' || item.length > 512 || hasCtrl(item)) {
                    errors.push(
                      tr(
                        'iam.val.stmtInvalidString',
                        'Statement[{{index}}].Condition.{{op}}.{{key}}: value must be a valid string',
                        { index: idx, op, key: ck },
                      ),
                    );
                    break;
                  }
                }
              }
            }
          }
        }
      }
    });
    return errors;
  }

  // ---------- shell (v4 console layout) ----------
  const iconPaths: Record<string, string> = {
    overview: 'M4 11l8-7 8 7M6 10v9h12v-9',
    models: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
    routing: 'M5 12h4c4 0 4-6 8-6h2M9 12c4 0 4 6 8 6h2',
    playground: 'M7 5l11 7-11 7z',
    providers: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 01-12 0zM12 17v4',
    history: 'M5 20v-8M12 20V5M19 20v-5',
    tokens: 'M14.5 9.5a4 4 0 11-4-4 4 4 0 014 4zM13.3 12.3L20 19M17 16l-2 2',
    iam: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
    account: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4.5 20c1-4 4-5.5 7.5-5.5s6.5 1.5 7.5 5.5',
    settings:
      'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z',
  };
  function strokeIcon(name: string, size = 16): DashboardNode {
    const icon = svg('svg', {
      width: String(size),
      height: String(size),
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '1.8',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    icon.append(svg('path', { d: iconPaths[name] ?? iconPaths.overview ?? '' }));
    return icon;
  }
  const rail = el('nav', 'console-nav');
  rail.setAttribute('aria-label', tr('shell.navAria', 'Management sections'));
  const titleNode = text('h1', 'console-title', tr('nav.overview.label', 'Overview'));
  const subtitleNode = text('p', 'console-subtitle', '');
  const avatarNode = text('span', 'console-avatar', 'U');
  avatarNode.setAttribute('aria-hidden', 'true');
  const principalNode = text('span', 'console-principal mono', '');
  principalNode.setAttribute('id', 'principal-name');
  const roleFootNode = text('span', 'console-rail-foot', tr('shell.roleMember', 'Member'));
  const methodNode = text('span', 'badge badge-secure', tr('shell.authStandard', 'AUTH: STANDARD'));
  methodNode.setAttribute('id', 'principal-method');
  // Kept for session tests only; not shown (#1182 clean-up: no decorative session chips).
  methodNode.setAttribute('hidden', '');
  const signOutNode = button(tr('shell.signOut', 'Sign out'), 'btn-secondary btn-compact', () =>
    env.signOut(),
  );
  signOutNode.setAttribute('id', 'signout-btn');
  const content = el('div', 'console-content');
  content.setAttribute('id', 'console-content');
  const emblem = svg('svg', {
    viewBox: '0 0 64 64',
    width: '28',
    height: '28',
    fill: 'none',
    'aria-hidden': 'true',
  });
  emblem.append(
    svg('path', {
      d: 'M14 0H50A14 14 0 0 1 64 14V50A14 14 0 0 1 50 64H14A14 14 0 0 1 0 50V14A14 14 0 0 1 14 0Z',
      fill: '#0F172A',
    }),
    svg('path', {
      d: 'M22 18.5C26.5 18.5 30.2 19.9 32.5 21.4C33.3 21.9 33.8 22.8 33.8 23.8V30.4C33.8 38.4 28.6 43.3 22 46C15.4 43.3 10.2 38.4 10.2 30.4V23.8C10.2 22.8 10.7 21.9 11.5 21.4C13.8 19.9 17.5 18.5 22 18.5Z',
      stroke: '#FFFFFF',
      'stroke-width': '3.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svg('path', {
      d: 'M33.8 32H43.5',
      stroke: '#FFFFFF',
      'stroke-width': '3.6',
      'stroke-linecap': 'round',
    }),
    svg('path', {
      d: 'M43.5 32L52.5 23M47.2 23H52.5V28.3',
      stroke: '#FFFFFF',
      'stroke-width': '3.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svg('path', {
      d: 'M43.5 32L52.5 41M47.2 41H52.5V35.7',
      stroke: '#FFFFFF',
      'stroke-width': '3.6',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
    svg('circle', { cx: '43.5', cy: '32', r: '3.6', fill: '#38BDF8' }),
  );
  const brand = el(
    'div',
    'console-brand',
    el('div', 'emblem', emblem),
    text('span', 'wordmark', 'IAMRouter'),
  );
  const userFoot = el(
    'div',
    'console-user-foot',
    el(
      'div',
      'console-user-row',
      avatarNode,
      el('div', 'console-user-meta', principalNode, roleFootNode, methodNode),
    ),
    signOutNode,
  );
  const shell = el(
    'div',
    'console-shell',
    el('aside', 'console-rail', brand, rail, userFoot),
    el(
      'div',
      'console-main',
      el(
        'header',
        'console-topbar',
        el('div', 'console-heading', el('div', 'console-title-row', titleNode), subtitleNode),
      ),
      content,
    ),
  );
  const navGroups: readonly {
    readonly key: string;
    readonly fallback: string;
    readonly items: readonly ViewId[];
  }[] = [
    { key: 'nav.group.overview', fallback: 'Overview', items: ['overview'] },
    {
      key: 'nav.group.routingModels',
      fallback: 'Routing & Models',
      items: ['models', 'routing', 'playground', 'providers'],
    },
    { key: 'nav.group.observability', fallback: 'Observability', items: ['history'] },
    {
      key: 'nav.group.access',
      fallback: 'Access',
      items: ['iam', 'tokens', 'account', 'settings'],
    },
  ];
  const navButtons = new Map<ViewId, { button: DashboardNode; label: DashboardNode }>();
  const navGroupHeadings = new Map<
    string,
    { node: DashboardNode; key: string; fallback: string; items: readonly ViewId[] }
  >();
  for (const group of navGroups) {
    const headingNode = text('div', 'console-nav-group', tr(group.key, group.fallback));
    navGroupHeadings.set(group.key, {
      node: headingNode,
      key: group.key,
      fallback: group.fallback,
      items: group.items,
    });
    rail.append(headingNode);
    for (const viewId of group.items) {
      const item = views.find((v) => v.id === viewId);
      if (!item) continue;
      const labelNode = text('span', undefined, tr(item.labelKey, item.labelFallback));
      const node = el('button', 'console-nav-btn', strokeIcon(item.id, 16), labelNode);
      node.setAttribute('type', 'button');
      node.setAttribute('data-view', item.id);
      node.addEventListener('click', (event) => {
        event.preventDefault();
        navigate(item.id);
      });
      navButtons.set(item.id, { button: node, label: labelNode });
      rail.append(node);
    }
  }

  function navigate(next: ViewId) {
    if (next !== view) {
      secretEpoch++;
      issuedSecret = undefined;
      pendingIssue = undefined;
      pendingRevoke = undefined;
      pendingPublish = undefined;
      settingsAccountId = undefined;
      settingsDraft = undefined;
      deletingAccountId = undefined;
      providerModal = 'closed';
      providerModalNotice = undefined;
      // Keep a notice produced while away until the tokens view has shown it.
      if (view === 'tokens') tokenNotice = undefined;
      jevForm = { ...jevForm, token: '', clearToken: false };
      jevNotice = undefined;
      jevTestResult = undefined;
      routingNotice = undefined;
      providerNotice = undefined;
      accountPasswordNotice = undefined;
      accountSessionsNotice = undefined;
    }
    view = next;
    if (env.onNavigate) env.onNavigate(next);
    if (next === 'models' && models.state === 'idle') void loadModels();
    if (next === 'routing') {
      if (revisions.state === 'idle') void loadRevisions();
      if (session?.capabilities.approvedRegistry && registry.state === 'idle') void loadRegistry();
      if (session?.capabilities.routingState && routingStates.state === 'idle')
        void loadRoutingStates();
      if (jevConfigLoad.state === 'idle') void loadJevConfig();
    }
    if (next === 'playground') {
      if (publication.state === 'idle') void loadPublication();
      if (session?.capabilities.routingTraces && routingTraces.state === 'idle')
        void loadRoutingTraces();
    }
    if (next === 'providers') {
      if (providerCatalog.state === 'idle') void loadProviderCatalog();
      if (session?.capabilities.providerAccounts && providerAccounts.state === 'idle')
        void loadProviderAccounts();
      if (session?.capabilities.approvedRegistry && registry.state === 'idle') void loadRegistry();
    }
    if (next === 'history' && historyPage.state === 'idle') void loadHistory();
    if (next === 'tokens' && session?.capabilities.overview && tokenList.state === 'idle')
      void loadTokenList();
    if (next === 'iam' && iamUsers.state === 'idle') void loadIamAll();
    if (
      next === 'account' &&
      session?.capabilities.accountSessions &&
      accountSessions.state === 'idle'
    )
      void loadAccountSessions();
    render();
    navButtons.get(next)?.button.focus();
  }

  // ---------- views ----------
  function providerBar(rows: readonly Json[]): DashboardNode {
    const fixed: Record<string, number> = { openai: 1, anthropic: 2, google: 3, openrouter: 4 };
    const buckets = new Map<string, { tokens: number; requests: number }>();
    let total = 0;
    let excluded = 0;
    for (const row of rows) {
      const usage = obj(row.usage);
      const tokens = num(usage?.totalTokens);
      const status = str(usage?.status);
      if (tokens === undefined || (status !== 'reported' && status !== 'partial')) {
        excluded++;
        continue;
      }
      const provider = str(row.actualInferenceProviderId) ?? 'unattributed';
      const bucket = buckets.get(provider) ?? { tokens: 0, requests: 0 };
      bucket.tokens += tokens;
      bucket.requests += 1;
      buckets.set(provider, bucket);
      total += tokens;
    }
    const used = new Set<number>();
    const slots = new Map<string, number>();
    for (const provider of [...buckets.keys()].sort()) {
      const known = fixed[provider];
      if (known !== undefined) {
        slots.set(provider, known);
        used.add(known);
      }
    }
    for (const provider of [...buckets.keys()].sort()) {
      if (slots.has(provider)) continue;
      let slot = 0;
      for (let candidate = 5; candidate <= 8; candidate++)
        if (!used.has(candidate)) {
          slot = candidate;
          break;
        }
      slots.set(provider, slot);
      if (slot) used.add(slot);
    }
    const segments = [...buckets.entries()]
      .map(([provider, bucket]) => ({ provider, ...bucket, slot: slots.get(provider) ?? 0 }))
      .sort((a, b) => b.tokens - a.tokens || (a.provider < b.provider ? -1 : 1));
    const figure = el('div', 'dash-bar-frame');
    const header = el(
      'div',
      'dash-bar-meta mono',
      text(
        'span',
        undefined,
        tr(
          'overview.providerBar.meta',
          '{{tokens}} observed tokens · {{providers}} providers · {{records}} reported records',
          {
            tokens: integer(total),
            providers: segments.length,
            records: rows.length - excluded,
          },
        ),
      ),
      text(
        'span',
        undefined,
        tr('overview.providerBar.totalQuotaNotAvailable', 'Total quota: not available'),
      ),
    );
    const chart = svg('svg', {
      viewBox: '0 0 1000 12',
      preserveAspectRatio: 'none',
      class: 'dash-bar',
      role: 'img',
      'aria-label': tr(
        'overview.providerBar.aria',
        'Observed tokens by inference provider, {{tokens}} total',
        { tokens: integer(total) },
      ),
    });
    if (total === 0) {
      chart.append(
        svg('rect', { x: '0', y: '0', width: '1000', height: '12', rx: '4', class: 'seg-empty' }),
      );
    } else {
      let x = 0;
      const gap = segments.length > 1 ? 2 : 0;
      const available = 1000 - gap * (segments.length - 1);
      segments.forEach((segment, index) => {
        const width =
          index === segments.length - 1
            ? 1000 - x
            : Math.max(1, Math.round((segment.tokens / total) * available));
        const rect = svg('rect', {
          x: String(x),
          y: '0',
          width: String(Math.max(0, width)),
          height: '12',
          rx: '2',
          class: segment.slot ? `seg seg-${segment.slot}` : 'seg seg-other',
        });
        const tip = svg('title', {});
        tip.textContent = tr(
          'overview.providerBar.tooltip',
          '{{provider}}: {{tokens}} tokens, {{requests}} requests',
          {
            provider: segment.provider,
            tokens: integer(segment.tokens),
            requests: segment.requests,
          },
        );
        rect.append(tip);
        chart.append(rect);
        x += width + gap;
      });
    }
    const legend = el('ul', 'dash-legend');
    for (const segment of segments) {
      legend.append(
        el(
          'li',
          'dash-legend-item',
          el('span', segment.slot ? `swatch swatch-${segment.slot}` : 'swatch swatch-other'),
          text('span', 'dash-legend-label', segment.provider),
          text(
            'span',
            'dash-legend-value mono',
            tr('overview.providerBar.legendValue', '{{tokens}} tok · {{requests}} req · {{pct}}%', {
              tokens: integer(segment.tokens),
              requests: segment.requests,
              pct: total ? ((segment.tokens / total) * 100).toFixed(1) : '0.0',
            }),
          ),
        ),
      );
    }
    figure.append(header, chart);
    if (total === 0)
      figure.append(
        text(
          'p',
          'dash-muted',
          tr('overview.providerBar.empty', 'No reported token usage on the current page yet.'),
        ),
      );
    else figure.append(legend);
    if (excluded > 0)
      figure.append(
        text(
          'p',
          'dash-muted',
          tr(
            'overview.providerBar.excluded',
            '{{count}} records without reported usage are excluded; missing usage is never counted as zero.',
            { count: excluded },
          ),
        ),
      );
    return panel('dash-bar-panel', figure);
  }

  function renderOverview(): DashboardNode[] {
    const caps = session?.capabilities;
    const usageRows = overviewUsage.state === 'ready' ? overviewUsage.data : [];
    const tokens = usageRows.reduce((sum, row) => {
      const usage = obj(row.usage);
      const value = num(usage?.totalTokens);
      return value !== undefined && (usage?.status === 'reported' || usage?.status === 'partial')
        ? sum + value
        : sum;
    }, 0);
    const kpi = (label: string, tag: string, value: string, ...lines: Child[]) =>
      el(
        'article',
        'dash-kpi',
        el(
          'div',
          'dash-kpi-head',
          text('span', 'dash-kpi-label', label),
          text('span', 'dash-card-tag', tag),
        ),
        text('p', 'dash-kpi-value mono', value),
        ...lines,
      );
    const overviewOutcomes = summarizeOutcomes(usageRows);
    const liveReadTag = tr('common.tagLiveRead', 'LIVE READ');
    const usageSubj = tr('subject.usageHistory', 'usage history');
    const catalogSubj = tr('subject.catalog', 'the catalog');
    const usageKpi =
      overviewUsage.state === 'ready'
        ? kpi(
            tr('overview.observedUsage', 'Observed usage'),
            liveReadTag,
            tr('overview.tokensCount', '{{count}} tokens', { count: integer(tokens) }),
            text(
              'p',
              'dash-kpi-line',
              tr('overview.reqOkFail', '{{requests}} req · {{succeeded}} ok · {{failed}} fail', {
                requests: integer(overviewOutcomes.requests),
                succeeded: overviewOutcomes.succeeded,
                failed: overviewOutcomes.failed,
              }),
            ),
            text(
              'p',
              'dash-kpi-line',
              tr('overview.estLine', 'Est. {{value}}', {
                value: moneyTotals(usageRows, 'estimatedCost'),
              }),
            ),
            text(
              'p',
              'dash-kpi-line',
              tr('overview.billedLine', 'Billed {{value}}', {
                value: moneyTotals(usageRows, 'upstreamBilledCost'),
              }),
            ),
            text(
              'p',
              'dash-kpi-foot',
              tr(
                'overview.currentPageFoot',
                'Current page only — not an invoice or all-pages total',
              ),
            ),
          )
        : kpi(
            tr('overview.observedUsage', 'Observed usage'),
            liveReadTag,
            overviewUsage.state === 'error'
              ? statusMessage(overviewUsage.status, usageSubj).label
              : tr('common.loading', 'Loading'),
            overviewUsage.state === 'error'
              ? text('p', 'dash-kpi-line', statusMessage(overviewUsage.status, usageSubj).detail)
              : null,
          );
    const quota = kpi(
      tr('overview.orgQuota', 'Organization quota'),
      tr('common.tagNotAvailable', 'NOT AVAILABLE'),
      tr('common.notAvailable', 'Not available'),
      el('div', 'dash-track-empty'),
      text(
        'p',
        'dash-kpi-line',
        tr('overview.noQuotaApi', 'No quota, plan or spend-limit API exists. Remaining: unknown.'),
      ),
    );
    const modelCount =
      models.state === 'ready'
        ? kpi(
            tr('overview.authorizedModels', 'Authorized models'),
            liveReadTag,
            integer(models.data.length),
            text(
              'p',
              'dash-kpi-line',
              tr('overview.iamFiltered', 'IAM-filtered for this principal.'),
            ),
          )
        : kpi(
            tr('overview.authorizedModels', 'Authorized models'),
            liveReadTag,
            models.state === 'error'
              ? statusMessage(models.status, catalogSubj).label
              : tr('common.loading', 'Loading'),
          );
    const sessionKpi = kpi(
      tr('overview.signedInSession', 'Signed-in session'),
      liveReadTag,
      session?.authMethod === 'sso'
        ? tr('shell.authSso', 'AUTH: SSO')
        : tr('shell.authStandard', 'AUTH: STANDARD'),
      text('p', 'dash-kpi-line mono', session?.principalId ?? ''),
      text(
        'p',
        'dash-kpi-line',
        session?.authMethod === 'sso'
          ? tr('overview.ssoLifetime', 'Fixed lifetime ≤ 300 s, no sliding refresh.')
          : tr('overview.standardLifetime', '15 min idle · 8 h absolute.'),
      ),
    );
    const compactCount = (n: number): string => {
      if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/u, '')}M`;
      if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
      return integer(n);
    };
    const formatDurationShort = (ms: number): string => {
      const sec = Math.max(1, Math.ceil(ms / 1000));
      if (sec < 60) return `${sec}s`;
      const totalMin = Math.ceil(sec / 60);
      if (totalMin < 60) return `${totalMin}m`;
      const hours = Math.floor(totalMin / 60);
      const mins = totalMin % 60;
      if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
      return `${Math.ceil(hours / 24)}d`;
    };
    const formatResetNote = (
      resetAtMs: number | undefined,
      cooldownUntilMs: number | undefined,
      resetPolicy: string | undefined,
    ): string => {
      const nowMs = env.now();
      const formatResetPart = () => {
        if (resetPolicy === 'midnight_utc' || resetPolicy === 'midnight_pt') {
          if (cooldownUntilMs && cooldownUntilMs > nowMs) {
            return tr('overview.remainingQuota.midnightReset', 'Resets at midnight');
          }
        }
        if (resetAtMs === undefined)
          return tr('overview.remainingQuota.midnightReset', 'Resets at midnight');
        const diff = Math.max(1000, resetAtMs - nowMs);
        const sec = Math.ceil(diff / 1000);
        if (sec < 60)
          return tr('overview.remainingQuota.resetInSec', 'Resets in {{sec}}s', { sec });
        const totalMin = Math.ceil(sec / 60);
        if (totalMin < 60)
          return tr('overview.remainingQuota.resetInMin', 'Resets in {{min}}m', { min: totalMin });
        const hours = Math.floor(totalMin / 60);
        const mins = totalMin % 60;
        if (hours < 48) {
          return tr('overview.remainingQuota.resetInHourMin', 'Resets in {{hours}}h {{min}}m', {
            hours,
            min: mins,
          });
        }
        return tr('overview.remainingQuota.resetInDays', 'Resets in {{days}}d', {
          days: Math.ceil(hours / 24),
        });
      };
      const resetText = formatResetPart();
      if (cooldownUntilMs !== undefined && cooldownUntilMs > nowMs) {
        return tr(
          'overview.remainingQuota.cooldownWithReset',
          'Cooldown ends in {{cooldown}} · {{reset}}',
          {
            cooldown: formatDurationShort(cooldownUntilMs - nowMs),
            reset: resetText,
          },
        );
      }
      return resetText;
    };

    const freeTierKinds = new Set([
      'google',
      'openrouter',
      'groq',
      'cerebras',
      'nvidia',
      'mistral',
      'cohere',
      'cloudflare',
      'huggingface',
      'ollama',
      'zhipu',
      'puter',
      'pollinations',
      'kilo',
      'ovh',
      'aihorde',
      'llm7',
      'routeway',
      'requesty',
      'navy',
      'xkiro',
      'sealion',
      'iteracompute',
      'onomeo',
      'siliconflow',
      'longcat',
      'modelscope',
      'unorouter',
      'orcarouter',
      'cheapllm',
      'llmkiwi',
      'powertokens',
      'bazaarlink',
      'aion',
      'typhoon',
      'zro',
      'electronhub',
      'opencode',
      'codex',
    ]);

    const ovDataForBar = overviewSummary.state === 'ready' ? overviewSummary.data : undefined;
    const ovProviderUsage = obj(ovDataForBar?.providerUsage);
    const ovFreePool = obj(ovProviderUsage?.freePool);

    const buildUsageBarBody = (): DashboardNode => {
      if (overviewUsageMode === 'free') {
        const poolCap = num(ovFreePool?.totalCapacity) ?? 0;
        const poolUsed = num(ovFreePool?.totalUsed) ?? 0;
        const poolPct = num(ovFreePool?.usedPct) ?? 0;
        const poolUnit = str(ovFreePool?.unit) ?? 'RPD';
        const poolProviders = list(ovFreePool?.providers);
        const figure = el('div', 'dash-bar-frame');
        const header = el(
          'div',
          'dash-bar-meta mono',
          text(
            'span',
            undefined,
            tr('overview.usageBar.summaryFreeLabel', 'Used vs. free capacity'),
          ),
          text(
            'strong',
            undefined,
            tr(
              'overview.usageBar.summaryFreeValue',
              '{{used}} / {{capacity}} {{unit}} ({{pct}}%)',
              {
                used: integer(poolUsed),
                capacity: integer(poolCap),
                unit: poolUnit,
                pct: poolPct,
              },
            ),
          ),
        );
        const track = el('div', 'ov-stacked-track');
        const chart = svg('svg', {
          viewBox: '0 0 1000 14',
          preserveAspectRatio: 'none',
          class: 'dash-bar',
          role: 'img',
          'aria-label': tr(
            'overview.usageBar.freeBarAria',
            'Free-tier usage {{used}} of {{capacity}} {{unit}} ({{pct}}%)',
            { used: integer(poolUsed), capacity: integer(poolCap), unit: poolUnit, pct: poolPct },
          ),
        });
        if (poolCap > 0 && poolProviders.length > 0) {
          let x = 0;
          const active = poolProviders.filter((p) => (num(p.used) ?? 0) > 0);
          active.forEach((p, idx) => {
            const pUsed = num(p.used) ?? 0;
            const slot = num(p.colorSlot) ?? (idx % 8) + 1;
            const rawWidth = Math.round((pUsed / poolCap) * 1000);
            const width = Math.max(2, Math.min(rawWidth, 1000 - x));
            if (width <= 0) return;
            const rect = svg('rect', {
              x: String(x),
              y: '0',
              width: String(width),
              height: '14',
              rx: '2',
              class: `seg seg-${slot}`,
            });
            const tip = svg('title', {});
            tip.textContent = tr(
              'overview.usageBar.freeTooltip',
              '{{provider}}: {{used}} {{unit}} ({{pct}}% of free pool)',
              {
                provider: str(p.displayName) ?? str(p.providerId) ?? '?',
                used: integer(pUsed),
                unit: poolUnit,
                pct: Math.round((pUsed / poolCap) * 100),
              },
            );
            rect.append(tip);
            chart.append(rect);
            x += width + (idx < active.length - 1 ? 2 : 0);
          });
        }
        track.append(chart);
        figure.append(header, track);
        if (poolCap === 0 || poolProviders.length === 0) {
          figure.append(
            text(
              'p',
              'dash-muted',
              tr(
                'overview.usageBar.freeEmpty',
                'No quota-limited free-tier provider accounts configured yet.',
              ),
            ),
          );
        } else {
          const legend = el('ul', 'ov-legend-grid');
          for (let i = 0; i < poolProviders.length; i++) {
            const p = poolProviders[i];
            if (!p) continue;
            const pUsed = num(p.used) ?? 0;
            const pct = poolCap > 0 ? Math.round((pUsed / poolCap) * 100) : 0;
            const slot = num(p.colorSlot) ?? (i % 8) + 1;
            const name = str(p.displayName) ?? str(p.providerId) ?? '?';
            legend.append(
              el(
                'li',
                'ov-leg-item',
                el(
                  'div',
                  'ov-leg-left',
                  el('span', `swatch swatch-${slot}`),
                  text('span', 'ov-leg-name', name),
                ),
                el(
                  'div',
                  'ov-leg-val',
                  text('strong', undefined, `${compactCount(pUsed)} ${poolUnit}`),
                  ` ${pct}%`,
                ),
              ),
            );
          }
          figure.append(legend);
          const otherUnitCount = num(ovFreePool?.otherUnitCount) ?? 0;
          if (otherUnitCount > 0) {
            figure.append(
              text(
                'p',
                'dash-muted',
                tr(
                  'overview.usageBar.otherUnitsNote',
                  '{{count}} additional free-tier account(s) with other quota units (TPD/RPM/neurons) are listed in Remaining Quota below.',
                  { count: otherUnitCount },
                ),
              ),
            );
          }
        }
        return panel('dash-bar-panel', figure);
      }

      // All usage mode: render finalized v6 stacked bar + Free / Pay-as-you-go tier pills whenever overview summary provides breakdown
      const legendItems = ovProviderUsage ? list(ovProviderUsage.providers) : [];
      if (legendItems.length > 0) {
        const totTok = num(ovProviderUsage?.totalTokens) ?? 0;
        const totReq = num(ovProviderUsage?.totalRequests) ?? 0;
        if (totTok > 0) {
          const figure = el('div', 'dash-bar-frame');
          const header = el(
            'div',
            'dash-bar-meta mono',
            text(
              'span',
              undefined,
              tr('overview.usageBar.summaryAllLabel', 'Total recorded usage'),
            ),
            text(
              'strong',
              undefined,
              tr('overview.usageBar.summaryAllValue', '{{tokens}} tokens · {{requests}} reqs', {
                tokens: compactCount(totTok),
                requests: integer(totReq),
              }),
            ),
          );
          const track = el('div', 'ov-stacked-track');
          const chart = svg('svg', {
            viewBox: '0 0 1000 14',
            preserveAspectRatio: 'none',
            class: 'dash-bar',
            role: 'img',
            'aria-label': tr(
              'overview.providerBar.aria',
              'Observed tokens by inference provider, {{tokens}} total',
              { tokens: integer(totTok) },
            ),
          });
          let x = 0;
          const gap = legendItems.length > 1 ? 2 : 0;
          const avail = 1000 - gap * (legendItems.length - 1);
          legendItems.forEach((p, idx) => {
            const pTok = num(p.tokens) ?? 0;
            const slot = num(p.colorSlot) ?? (idx % 8) + 1;
            const width =
              idx === legendItems.length - 1
                ? Math.max(0, 1000 - x)
                : Math.max(1, Math.round((pTok / totTok) * avail));
            const rect = svg('rect', {
              x: String(x),
              y: '0',
              width: String(width),
              height: '14',
              rx: '2',
              class: `seg seg-${slot}`,
            });
            chart.append(rect);
            x += width + gap;
          });
          track.append(chart);
          const legend = el('ul', 'ov-legend-grid');
          legendItems.forEach((p, idx) => {
            const pTok = num(p.tokens) ?? 0;
            const pct = Math.round((pTok / totTok) * 100);
            const slot = num(p.colorSlot) ?? (idx % 8) + 1;
            const isFree =
              p.isFreeTier === true || freeTierKinds.has((str(p.providerId) ?? '').toLowerCase());
            const tierLabel = isFree
              ? tr('overview.usageBar.badgeFree', 'Free')
              : tr('overview.usageBar.badgePayg', 'Pay-as-you-go');
            legend.append(
              el(
                'li',
                'ov-leg-item',
                el(
                  'div',
                  'ov-leg-left',
                  el('span', `swatch swatch-${slot}`),
                  text('span', 'ov-leg-name', str(p.displayName) ?? str(p.providerId) ?? '?'),
                  text('span', isFree ? 'ov-tier-pill is-free' : 'ov-tier-pill', tierLabel),
                ),
                el('div', 'ov-leg-val', text('strong', undefined, compactCount(pTok)), ` ${pct}%`),
              ),
            );
          });
          figure.append(header, track, legend);
          return panel('dash-bar-panel', figure);
        }
      }
      return providerBar(usageRows);
    };

    const umodeAllBtn = button(tr('overview.usageBar.modeAll', 'All usage'), '', () => {
      overviewUsageMode = 'all';
      render();
    });
    umodeAllBtn.setAttribute('data-overview-umode', 'all');
    umodeAllBtn.setAttribute('aria-pressed', overviewUsageMode === 'all' ? 'true' : 'false');
    const umodeFreeBtn = button(tr('overview.usageBar.modeFree', 'Free only'), '', () => {
      overviewUsageMode = 'free';
      render();
    });
    umodeFreeBtn.setAttribute('data-overview-umode', 'free');
    umodeFreeBtn.setAttribute('aria-pressed', overviewUsageMode === 'free' ? 'true' : 'false');
    const umodeSeg = el('div', 'dash-seg', umodeAllBtn, umodeFreeBtn);
    umodeSeg.setAttribute('role', 'group');
    umodeSeg.setAttribute('aria-label', tr('overview.usageBar.modeAria', 'Usage view filter'));

    const barCard = card(
      tr('overview.usageBar.title', 'Token Usage by Provider'),
      liveReadTag,
      el(
        'div',
        'ov-card-head',
        text(
          'p',
          'ov-card-sub',
          overviewUsageMode === 'all'
            ? tr('overview.usageBar.subAll', 'Share of actual usage recorded across all providers')
            : tr(
                'overview.usageBar.subFree',
                'Used volume against total available free-tier capacity',
              ),
        ),
        umodeSeg,
      ),
      overviewUsage.state === 'ready' || ovProviderUsage !== undefined
        ? buildUsageBarBody()
        : overviewUsage.state === 'error'
          ? errorState(overviewUsage.status, usageSubj)
          : loadingState(),
      text(
        'p',
        'dash-kpi-foot',
        tr(
          'overview.providerBar.latestFoot',
          'Latest 100 records for this principal. Current page only — not an invoice or all-pages total.',
        ),
      ),
    );

    const ovProviderQuotas = list(ovDataForBar?.providerQuotas);
    const remainingQuotaCard =
      ovDataForBar !== undefined
        ? (() => {
            const freeAccountOnlyCount = ovProviderQuotas.filter(
              (q) => str(q.kind) === 'free' || str(q.kind) === 'account',
            ).length;
            const visibleQuotas = ovProviderQuotas
              .filter(
                (q) =>
                  overviewQuotaFilter === 'all' ||
                  str(q.kind) === 'free' ||
                  str(q.kind) === 'account',
              )
              .sort((a, b) => {
                const pa = num(a.remainingPct) ?? 0;
                const pb = num(b.remainingPct) ?? 0;
                return overviewQuotaSort === 'low' ? pa - pb : pb - pa;
              });

            const fAllBtn = button(
              tr('overview.remainingQuota.filterAll', 'All limited ({{count}})', {
                count: ovProviderQuotas.length,
              }),
              '',
              () => {
                overviewQuotaFilter = 'all';
                render();
              },
            );
            fAllBtn.setAttribute('data-quota-filter', 'all');
            fAllBtn.setAttribute('aria-pressed', overviewQuotaFilter === 'all' ? 'true' : 'false');
            const fFreeBtn = button(
              tr('overview.remainingQuota.filterFree', 'Free & Account only ({{count}})', {
                count: freeAccountOnlyCount,
              }),
              '',
              () => {
                overviewQuotaFilter = 'free';
                render();
              },
            );
            fFreeBtn.setAttribute('data-quota-filter', 'free');
            fFreeBtn.setAttribute(
              'aria-pressed',
              overviewQuotaFilter === 'free' ? 'true' : 'false',
            );
            const filterSeg = el('div', 'dash-seg', fAllBtn, fFreeBtn);
            filterSeg.setAttribute('role', 'group');
            filterSeg.setAttribute(
              'aria-label',
              tr('overview.remainingQuota.filterAria', 'Quota filter'),
            );

            const sLowBtn = button(
              tr('overview.remainingQuota.sortLow', 'Lowest remaining'),
              '',
              () => {
                overviewQuotaSort = 'low';
                render();
              },
            );
            sLowBtn.setAttribute('data-quota-sort', 'low');
            sLowBtn.setAttribute('aria-pressed', overviewQuotaSort === 'low' ? 'true' : 'false');
            const sHighBtn = button(
              tr('overview.remainingQuota.sortHigh', 'Most remaining'),
              '',
              () => {
                overviewQuotaSort = 'high';
                render();
              },
            );
            sHighBtn.setAttribute('data-quota-sort', 'high');
            sHighBtn.setAttribute('aria-pressed', overviewQuotaSort === 'high' ? 'true' : 'false');
            const sortSeg = el('div', 'dash-seg', sLowBtn, sHighBtn);
            sortSeg.setAttribute('role', 'group');
            sortSeg.setAttribute(
              'aria-label',
              tr('overview.remainingQuota.sortAria', 'Quota sort'),
            );

            const listNode =
              visibleQuotas.length === 0
                ? emptyState(
                    tr('common.empty', 'Empty'),
                    ovProviderQuotas.length === 0
                      ? tr(
                          'overview.remainingQuota.empty',
                          'No quota-limited provider accounts configured. Unlimited pay-as-you-go APIs are excluded.',
                        )
                      : tr(
                          'overview.remainingQuota.emptyFiltered',
                          'No free or account-plan providers match this filter.',
                        ),
                  )
                : el(
                    'div',
                    'quota-bar-list',
                    ...visibleQuotas.map((q) => {
                      const st = str(q.status) ?? 'ok';
                      const cdUntil = num(q.cooldownUntilMs);
                      const inCooldown = cdUntil !== undefined && cdUntil > env.now();
                      const stCls = st === 'out' ? 'is-out' : st === 'warn' ? 'is-warn' : 'is-ok';
                      const stText =
                        st === 'out'
                          ? inCooldown
                            ? tr('overview.remainingQuota.statusOut', 'Cooldown')
                            : tr('overview.remainingQuota.statusExhausted', 'Exhausted')
                          : st === 'warn'
                            ? tr('overview.remainingQuota.statusWarn', 'Low')
                            : tr('overview.remainingQuota.statusOk', 'Available');
                      const pct = Math.min(100, Math.max(0, num(q.remainingPct) ?? 0));
                      const remain = num(q.remaining) ?? 0;
                      const limit = num(q.limit) ?? 0;
                      const unit = str(q.unit) ?? 'RPD';
                      const label = str(q.label) ?? str(q.displayName) ?? str(q.accountId) ?? '?';
                      const acctId = str(q.accountId) ?? '';
                      const resetText = formatResetNote(
                        num(q.resetAtMs),
                        num(q.cooldownUntilMs),
                        str(q.resetPolicy),
                      );

                      const barSvg = svg('svg', {
                        viewBox: '0 0 1000 8',
                        preserveAspectRatio: 'none',
                        class: 'quota-track-svg',
                        role: 'img',
                        'aria-label': tr(
                          'overview.remainingQuota.barAria',
                          '{{label}}: {{remaining}} of {{limit}} {{unit}} remaining ({{pct}}%)',
                          {
                            label,
                            remaining: compactCount(remain),
                            limit: compactCount(limit),
                            unit,
                            pct,
                          },
                        ),
                      });
                      if (pct > 0) {
                        barSvg.append(
                          svg('rect', {
                            x: '0',
                            y: '0',
                            width: String(Math.round(pct * 10)),
                            height: '8',
                            rx: '4',
                            class: `quota-fill ${stCls}`,
                          }),
                        );
                      }

                      const row = el(
                        'div',
                        'quota-bar-row',
                        el(
                          'div',
                          'quota-row-label',
                          el(
                            'div',
                            'quota-row-title',
                            text('span', undefined, label),
                            text('span', `quota-status ${stCls}`, stText),
                          ),
                          text('div', 'quota-row-meta', acctId),
                        ),
                        el(
                          'div',
                          'quota-track-wrap',
                          el('div', 'quota-track', barSvg),
                          text('div', 'quota-reset-note', resetText),
                        ),
                        el(
                          'div',
                          `quota-num ${stCls}`,
                          `${compactCount(remain)} / ${compactCount(limit)} ${unit}`,
                          text(
                            'small',
                            'quota-num-sub',
                            tr('overview.remainingQuota.pctRemaining', '{{pct}}% remaining', {
                              pct,
                            }),
                          ),
                        ),
                      );
                      row.setAttribute('data-quota-account', acctId);
                      return row;
                    }),
                  );

            return card(
              tr('overview.remainingQuota.title', 'Remaining Quota (Quota-Limited Providers)'),
              tr('common.tagLiveRead', 'LIVE READ'),
              el(
                'div',
                'ov-card-head',
                text(
                  'p',
                  'ov-card-sub',
                  tr(
                    'overview.remainingQuota.subtitle',
                    'Remaining limit and reset schedule per free-tier or capped account',
                  ),
                ),
                el('div', 'ov-controls', filterSeg, sortSeg),
              ),
              listNode,
            );
          })()
        : null;
    const recent =
      overviewUsage.state === 'ready'
        ? usageRows.length === 0
          ? emptyState(
              tr('common.empty', 'Empty'),
              tr('overview.recentUsage.empty', 'No usage records for this principal yet.'),
            )
          : table(
              [
                tr('overview.recentUsage.colOccurred', 'Occurred (UTC)'),
                tr('overview.recentUsage.colModelProvider', 'Model / provider'),
                tr('overview.recentUsage.colTokens', 'Tokens'),
                tr('overview.recentUsage.colEstBilled', 'Est. / billed'),
                tr('overview.recentUsage.colOutcome', 'Outcome'),
              ],
              usageRows.slice(0, 6).map((row) => {
                const usage = obj(row.usage);
                const tokenValue = num(usage?.totalTokens);
                return [
                  mono(utc(row.occurredAt).slice(5, 16)),
                  text(
                    'span',
                    undefined,
                    `${str(row.modelAlias) ?? '?'} / ${str(row.actualInferenceProviderId) ?? 'unattributed'}`,
                  ),
                  mono(
                    tokenValue === undefined
                      ? `${str(usage?.status) ?? 'missing'}`
                      : integer(tokenValue),
                  ),
                  mono(
                    `${moneyTotals([row], 'estimatedCost')} / ${moneyTotals([row], 'upstreamBilledCost')}`,
                  ),
                  badge(
                    str(row.outcome) ?? 'unknown',
                    row.outcome === 'succeeded'
                      ? 'pass'
                      : row.outcome === 'failed'
                        ? 'error'
                        : 'muted',
                  ),
                ];
              }),
            )
        : overviewUsage.state === 'error'
          ? errorState(overviewUsage.status, usageSubj)
          : loadingState();
    const routingStrip =
      publication.state === 'ready'
        ? (() => {
            const revision = num(publication.data.revision);
            const generation = num(publication.data.generation);
            return el(
              'div',
              'dash-strip',
              badge(
                revision === undefined
                  ? tr('common.unpublished', 'Unpublished')
                  : tr('overview.routing.publishedRev', 'Published rev {{revision}}', { revision }),
                revision === undefined ? 'muted' : 'secure',
              ),
              badge(
                tr('overview.routing.generation', 'Generation {{generation}}', {
                  generation: generation ?? '?',
                }),
                'secure',
              ),
              badge(
                tr('overview.routing.activationNotWired', 'Runtime activation: not wired'),
                'dashed',
              ),
            );
          })()
        : publication.state === 'error'
          ? errorState(
              publication.status,
              tr('subject.ownedRouting', 'owned routing configuration'),
            )
          : loadingState();
    const modelPreview =
      models.state === 'ready'
        ? models.data.length === 0
          ? emptyState(
              tr('common.empty', 'Empty'),
              tr(
                'overview.modelsSnapshot.empty',
                'No models are currently permitted for this principal.',
              ),
            )
          : el(
              'ul',
              'dash-mini-list',
              ...models.data
                .slice(0, 5)
                .map((model) =>
                  el(
                    'li',
                    'dash-mini-row',
                    mono(str(model.id) ?? ''),
                    text(
                      'span',
                      'dash-muted',
                      `${num(model.context_length) ? `${integer(num(model.context_length) ?? 0)} ctx` : tr('overview.modelsSnapshot.ctxNotPublished', 'ctx not published')} · ${strings(obj(model.architecture)?.input_modalities).join('+') || tr('overview.modelsSnapshot.modalitiesNotPublished', 'modalities not published')}`,
                    ),
                  ),
                ),
            )
        : models.state === 'error'
          ? errorState(models.status, catalogSubj)
          : loadingState();
    const boundaryEntries: readonly [string, boolean][] = [
      [
        caps?.overview
          ? tr('overview.boundaries.overviewEnabled', 'Quota & usage overview: enabled')
          : tr('overview.boundaries.quotaNotAvailable', 'Quota / plan API: not available'),
        Boolean(caps?.overview),
      ],
      [
        caps?.overview
          ? tr('overview.boundaries.tokenInventoryEnabled', 'Proxy-token inventory: enabled')
          : tr(
              'overview.boundaries.tokenInventoryNotAvailable',
              'Proxy-token inventory: not available',
            ),
        Boolean(caps?.overview),
      ],
      [
        caps?.iam
          ? tr('overview.boundaries.iamEnabled', 'IAM management: enabled')
          : tr('overview.boundaries.iamNotConfigured', 'IAM management: not configured'),
        Boolean(caps?.iam),
      ],
      [tr('overview.boundaries.liveHealthUnknown', 'Live provider health: unknown'), false],
      [
        tr('overview.boundaries.routingActivationNotWired', 'Owned routing activation: not wired'),
        false,
      ],
      [
        caps?.tokenWrites
          ? tr('overview.boundaries.tokenWritesEnabled', 'Token writes: enabled')
          : tr('overview.boundaries.tokenWritesNotConfigured', 'Token writes: not configured'),
        Boolean(caps?.tokenWrites),
      ],
      [
        caps?.routingWrites
          ? tr('overview.boundaries.routingWritesEnabled', 'Routing writes: enabled')
          : tr('overview.boundaries.routingWritesNotConfigured', 'Routing writes: not configured'),
        Boolean(caps?.routingWrites),
      ],
      [
        caps?.providerAccounts
          ? tr('overview.boundaries.providerCustodyEnabled', 'Provider key custody: enabled')
          : tr(
              'overview.boundaries.providerCustodyNotConfigured',
              'Provider key custody: not configured',
            ),
        Boolean(caps?.providerAccounts),
      ],
    ];
    const boundaries = el(
      'div',
      'dash-strip',
      ...boundaryEntries.map(([label, enabled]) => badge(label, enabled ? 'secure' : 'dashed')),
    );
    const ovData = overviewSummary.state === 'ready' ? overviewSummary.data : undefined;
    const ovKpis = obj(ovData?.kpis);
    const ovQuota = obj(ovData?.quota);
    const ovScope = str(ovData?.scope);
    const isSelfScope =
      ovScope === 'self' ||
      (session?.permissions !== undefined &&
        !session.permissions.isAdmin &&
        !session.permissions.usageReadAll);

    const progressMeter = (pct: number | null, label: string) => {
      if (pct === null) {
        return el('div', 'dash-track-empty');
      }
      const p = el(
        'progress',
        pct >= 90
          ? 'dash-progress is-danger'
          : pct >= 70
            ? 'dash-progress is-warn'
            : 'dash-progress',
      );
      p.setAttribute('max', '100');
      p.setAttribute('value', String(Math.min(100, Math.max(0, pct))));
      p.setAttribute('aria-label', label);
      return p;
    };

    const quotaSection =
      ovQuota !== undefined
        ? (() => {
            const mode = str(ovQuota.mode) ?? 'unlimited';
            const reqLimit = num(ovQuota.requestsLimit);
            const reqUsed = num(ovQuota.requestsUsed) ?? 0;
            const reqRemaining = num(ovQuota.requestsRemaining);
            const reqPct = num(ovQuota.requestsUtilizationPct) ?? null;
            const tokUsed = num(ovQuota.tokensUsed) ?? 0;
            const budgets = list(ovQuota.budgetByCurrency);
            const configuredPrincipals = num(ovQuota.configuredPrincipals) ?? 0;
            const tiles: DashboardNode[] = [
              el(
                'div',
                'dash-quota-tile',
                el(
                  'div',
                  'dash-quota-head',
                  text(
                    'span',
                    undefined,
                    isSelfScope
                      ? tr('overview.quota.personalRequestQuota', 'Personal request quota')
                      : tr('overview.quota.totalRequestLimit', 'Total request limit & usage'),
                  ),
                  badge(
                    mode === 'configured' && reqLimit !== undefined
                      ? tr('overview.quota.pctUsed', '{{pct}}% used', { pct: reqPct ?? 0 })
                      : tr('overview.quota.unlimitedNotConfigured', 'Unlimited / Not configured'),
                    mode === 'configured' && reqLimit !== undefined
                      ? (reqPct ?? 0) >= 90
                        ? 'error'
                        : 'secure'
                      : 'muted',
                  ),
                ),
                text(
                  'p',
                  'dash-kpi-value mono',
                  reqLimit !== undefined
                    ? tr('overview.quota.reqOfLimit', '{{used}} / {{limit}} req', {
                        used: integer(reqUsed),
                        limit: integer(reqLimit),
                      })
                    : tr('overview.quota.reqNoLimit', '{{used}} req (no limit set)', {
                        used: integer(reqUsed),
                      }),
                ),
                progressMeter(
                  reqPct,
                  tr('overview.quota.utilizationAria', 'Request quota utilization'),
                ),
                text(
                  'p',
                  'dash-kpi-line',
                  reqRemaining !== undefined
                    ? isSelfScope
                      ? tr(
                          'overview.quota.remainingPersonal',
                          'Remaining: {{remaining}} requests',
                          {
                            remaining: integer(reqRemaining),
                          },
                        )
                      : tr(
                          'overview.quota.remainingGlobal',
                          'Remaining: {{remaining}} requests across {{principals}} configured principals',
                          {
                            remaining: integer(reqRemaining),
                            principals: integer(configuredPrincipals),
                          },
                        )
                    : tr(
                        'overview.quota.noLimitConfigured',
                        'Measured usage only; no request limit is configured.',
                      ),
                ),
              ),
              el(
                'div',
                'dash-quota-tile',
                el(
                  'div',
                  'dash-quota-head',
                  text(
                    'span',
                    undefined,
                    isSelfScope
                      ? tr('overview.quota.personalTokenUsage', 'Personal token usage')
                      : tr('overview.quota.totalTokenUsage', 'Total token usage'),
                  ),
                  badge(tr('overview.quota.measuredUnlimited', 'Measured · Unlimited'), 'muted'),
                ),
                text(
                  'p',
                  'dash-kpi-value mono',
                  tr('overview.tokensCount', '{{count}} tokens', { count: integer(tokUsed) }),
                ),
                el('div', 'dash-track-empty'),
                text(
                  'p',
                  'dash-kpi-line',
                  tr(
                    'overview.quota.promptCompletionNoCap',
                    'Prompt {{prompt}} · Completion {{completion}} (no token cap configured)',
                    {
                      prompt: integer(num(ovKpis?.promptTokens) ?? 0),
                      completion: integer(num(ovKpis?.completionTokens) ?? 0),
                    },
                  ),
                ),
              ),
            ];
            for (const b of budgets) {
              const curr = str(b.currency) ?? 'USD';
              const lim = str(b.limit) ?? '0';
              const used = str(b.used) ?? '0';
              const rem = str(b.remaining) ?? '0';
              const pct = num(b.utilizationPct) ?? 0;
              tiles.push(
                el(
                  'div',
                  'dash-quota-tile',
                  el(
                    'div',
                    'dash-quota-head',
                    text(
                      'span',
                      undefined,
                      isSelfScope
                        ? tr('overview.quota.budgetPersonal', 'Personal budget ({{currency}})', {
                            currency: curr,
                          })
                        : tr('overview.quota.budgetGlobal', 'Total budget ({{currency}})', {
                            currency: curr,
                          }),
                    ),
                    badge(
                      tr('overview.quota.pctUsed', '{{pct}}% used', { pct }),
                      pct >= 90 ? 'error' : 'secure',
                    ),
                  ),
                  text('p', 'dash-kpi-value mono', `${used} / ${lim} ${curr}`),
                  progressMeter(
                    pct,
                    tr(
                      'overview.quota.budgetUtilizationAria',
                      'Budget utilization ({{currency}})',
                      {
                        currency: curr,
                      },
                    ),
                  ),
                  text(
                    'p',
                    'dash-kpi-line',
                    tr('overview.quota.budgetRemaining', 'Remaining: {{remaining}} {{currency}}', {
                      remaining: rem,
                      currency: curr,
                    }),
                  ),
                ),
              );
            }
            return card(
              isSelfScope
                ? tr('overview.quota.titlePersonal', 'Total Available Limit & Usage (Personal)')
                : tr(
                    'overview.quota.titleGlobal',
                    'Total Available Limit & Usage (Global Aggregate)',
                  ),
              mode === 'configured'
                ? tr('common.tagConfiguredQuota', 'CONFIGURED QUOTA')
                : tr('common.tagUnlimited', 'UNLIMITED'),
              el('div', 'dash-quota-grid', ...tiles),
            );
          })()
        : null;

    const richKpis =
      ovKpis !== undefined
        ? (() => {
            const totalReq = num(ovKpis.totalRequests) ?? 0;
            const okReq = num(ovKpis.succeededRequests) ?? 0;
            const failReq = num(ovKpis.failedRequests) ?? 0;
            const succPct = num(ovKpis.successRatePct);
            const errPct = num(ovKpis.errorRatePct);
            const avgLat = num(ovKpis.avgLatencyMs);
            const p95Lat = num(ovKpis.p95LatencyMs);
            const totTok = num(ovKpis.totalTokens) ?? 0;
            const inTok = num(ovKpis.promptTokens) ?? 0;
            const outTok = num(ovKpis.completionTokens) ?? 0;
            const scopeTag = isSelfScope
              ? tr('common.tagPersonal', 'PERSONAL')
              : tr('common.tagGlobal', 'GLOBAL');
            return el(
              'div',
              'dash-kpis',
              kpi(
                isSelfScope
                  ? tr('overview.kpi.myTotalRequests', 'My total requests')
                  : tr('overview.kpi.totalRequests', 'Total requests'),
                scopeTag,
                integer(totalReq),
                text(
                  'p',
                  'dash-kpi-line',
                  tr(
                    'overview.kpi.succeededFailed',
                    '{{succeeded}} succeeded · {{failed}} failed',
                    {
                      succeeded: integer(okReq),
                      failed: integer(failReq),
                    },
                  ),
                ),
              ),
              kpi(
                isSelfScope
                  ? tr('overview.kpi.mySuccessError', 'My success / error rate')
                  : tr('overview.kpi.successError', 'Success / error rate'),
                scopeTag,
                succPct === undefined
                  ? tr('overview.kpi.noRequests', 'No requests')
                  : tr('overview.kpi.pctOk', '{{pct}}% ok', { pct: succPct }),
                text(
                  'p',
                  'dash-kpi-line',
                  errPct === undefined
                    ? tr('overview.kpi.waitingAttempts', 'Waiting for recorded attempts')
                    : tr('overview.kpi.errorRate', 'Error rate: {{pct}}%', { pct: errPct }),
                ),
              ),
              kpi(
                isSelfScope
                  ? tr('overview.kpi.myLatency', 'My latency (avg / P95)')
                  : tr('overview.kpi.latency', 'Latency (avg / P95)'),
                scopeTag,
                avgLat === undefined
                  ? tr('overview.kpi.noData', 'No data')
                  : tr('overview.kpi.msAvg', '{{ms}} ms avg', { ms: integer(avgLat) }),
                text(
                  'p',
                  'dash-kpi-line',
                  p95Lat === undefined ? 'P95: —' : `P95: ${integer(p95Lat)} ms`,
                ),
              ),
              kpi(
                isSelfScope
                  ? tr('overview.kpi.myTotalTokens', 'My total tokens')
                  : tr('overview.kpi.totalTokens', 'Total tokens'),
                scopeTag,
                tr('overview.tokShort', '{{count}} tok', { count: integer(totTok) }),
                text(
                  'p',
                  'dash-kpi-line',
                  tr('overview.kpi.inputOutput', 'Input {{input}} · Output {{output}}', {
                    input: integer(inTok),
                    output: integer(outTok),
                  }),
                ),
              ),
            );
          })()
        : null;

    const topModelsCard =
      ovData !== undefined
        ? (() => {
            const top = list(ovData.topModels);
            const act = list(ovData.recentActivity);
            const scopeTag = isSelfScope
              ? tr('common.tagPersonal', 'PERSONAL')
              : tr('common.tagGlobal', 'GLOBAL');
            return el(
              'div',
              'dash-grid-2',
              card(
                isSelfScope
                  ? tr('overview.topModels.titlePersonal', 'My top models & routes')
                  : tr('overview.topModels.titleGlobal', 'Top models & routes'),
                scopeTag,
                top.length === 0
                  ? emptyState(
                      tr('overview.topModels.emptyTitle', 'No model usage yet'),
                      tr(
                        'overview.topModels.emptyDetail',
                        'Requests will populate top model breakdown here.',
                      ),
                    )
                  : table(
                      [
                        tr('overview.topModels.colModel', 'Model / Route'),
                        tr('overview.topModels.colRequests', 'Requests'),
                        tr('overview.topModels.colOkFail', 'Ok / Fail'),
                        tr('overview.topModels.colTokens', 'Tokens'),
                        tr('overview.topModels.colAvgLatency', 'Avg latency'),
                      ],
                      top.map((m) => [
                        mono(str(m.modelAlias) ?? '?'),
                        mono(integer(num(m.requests) ?? 0)),
                        mono(`${integer(num(m.succeeded) ?? 0)} / ${integer(num(m.failed) ?? 0)}`),
                        mono(integer(num(m.totalTokens) ?? 0)),
                        mono(
                          num(m.avgLatencyMs) !== undefined
                            ? `${integer(num(m.avgLatencyMs) ?? 0)} ms`
                            : '—',
                        ),
                      ]),
                    ),
              ),
              card(
                isSelfScope
                  ? tr('overview.activity.titlePersonal', 'My recent request activity')
                  : tr('overview.activity.titleGlobal', 'Recent request activity'),
                scopeTag,
                act.length === 0
                  ? emptyState(
                      tr('overview.activity.emptyTitle', 'No activity yet'),
                      tr('overview.activity.emptyDetail', 'No requests recorded yet.'),
                    )
                  : table(
                      isSelfScope
                        ? [
                            tr('overview.activity.colTime', 'Time (UTC)'),
                            tr('overview.activity.colModel', 'Model'),
                            tr('overview.activity.colLatency', 'Latency'),
                            tr('overview.activity.colTokens', 'Tokens'),
                            tr('overview.activity.colOutcome', 'Outcome'),
                          ]
                        : [
                            tr('overview.activity.colTime', 'Time (UTC)'),
                            tr('overview.activity.colPrincipal', 'Principal'),
                            tr('overview.activity.colModel', 'Model'),
                            tr('overview.activity.colLatency', 'Latency'),
                            tr('overview.activity.colOutcome', 'Outcome'),
                          ],
                      act.map((a) =>
                        isSelfScope
                          ? [
                              mono(utc(a.occurredAt).slice(5, 16)),
                              mono(str(a.modelAlias) ?? '?'),
                              mono(
                                num(a.latencyMs) !== undefined
                                  ? `${integer(num(a.latencyMs) ?? 0)} ms`
                                  : '—',
                              ),
                              mono(
                                num(a.totalTokens) !== undefined
                                  ? integer(num(a.totalTokens) ?? 0)
                                  : 'missing',
                              ),
                              badge(
                                str(a.outcome) ?? 'unknown',
                                a.outcome === 'succeeded'
                                  ? 'pass'
                                  : a.outcome === 'failed'
                                    ? 'error'
                                    : 'muted',
                              ),
                            ]
                          : [
                              mono(utc(a.occurredAt).slice(5, 16)),
                              mono(str(a.principalId) ?? '?'),
                              mono(str(a.modelAlias) ?? '?'),
                              mono(
                                num(a.latencyMs) !== undefined
                                  ? `${integer(num(a.latencyMs) ?? 0)} ms`
                                  : '—',
                              ),
                              badge(
                                str(a.outcome) ?? 'unknown',
                                a.outcome === 'succeeded'
                                  ? 'pass'
                                  : a.outcome === 'failed'
                                    ? 'error'
                                    : 'muted',
                              ),
                            ],
                      ),
                    ),
              ),
            );
          })()
        : null;

    const overviewCards: DashboardNode[] = [
      el(
        'div',
        'dash-badges',
        badge(tr('overview.runtimeReadinessUnknown', 'Runtime readiness: unknown'), 'muted'),
        badge(tr('overview.publicationNotActivation', 'Publication ≠ activation'), 'dashed'),
        ...(ovScope
          ? [
              badge(
                isSelfScope
                  ? tr('overview.viewPersonal', 'View: Regular User (Personal)')
                  : tr('overview.viewGlobal', 'View: Administrator (Global)'),
                'secure',
              ),
            ]
          : []),
      ),
    ];
    if (quotaSection) overviewCards.push(quotaSection);
    if (richKpis) overviewCards.push(richKpis);
    else overviewCards.push(el('div', 'dash-kpis', usageKpi, quota, modelCount, sessionKpi));
    if (topModelsCard) overviewCards.push(topModelsCard);
    overviewCards.push(barCard);
    if (remainingQuotaCard) overviewCards.push(remainingQuotaCard);
    overviewCards.push(
      el(
        'div',
        'dash-grid-2',
        card(
          tr('overview.recentUsage.title', 'Recent usage'),
          liveReadTag,
          recent,
          el(
            'div',
            'dash-actions',
            button(
              tr('overview.recentUsage.openAnalytics', 'Open Analytics & Logs'),
              'inline-switch-btn',
              () => navigate('history'),
            ),
          ),
        ),
        card(
          isSelfScope
            ? tr('overview.authorizedModels', 'Authorized models')
            : tr('overview.modelsSnapshot.title', 'Models & routing snapshot'),
          liveReadTag,
          modelPreview,
          ...(isSelfScope ? [] : [routingStrip]),
          el(
            'div',
            'dash-actions',
            button(tr('nav.models.label', 'Models'), 'inline-switch-btn', () => navigate('models')),
            ...(isViewAllowed('routing')
              ? [
                  button(tr('nav.routing.label', 'Routing & Fallbacks'), 'inline-switch-btn', () =>
                    navigate('routing'),
                  ),
                ]
              : []),
            ...(isViewAllowed('providers')
              ? [
                  button(tr('nav.providers.label', 'Providers & Keys'), 'inline-switch-btn', () =>
                    navigate('providers'),
                  ),
                ]
              : []),
            ...(isViewAllowed('iam')
              ? [button(tr('nav.iam.label', 'IAM'), 'inline-switch-btn', () => navigate('iam'))]
              : []),
            button(tr('nav.tokens.label', 'Proxy Tokens'), 'inline-switch-btn', () =>
              navigate('tokens'),
            ),
          ),
        ),
      ),
      card(
        tr('overview.boundaries.title', 'Capability boundaries'),
        tr('common.tagHonestBoundary', 'HONEST BOUNDARY'),
        boundaries,
      ),
    );
    return overviewCards;
  }

  function renderModelDetail(detail: { alias: string; load: Load<Json> }): DashboardNode[] {
    const back = button(tr('models.backToModels', 'Back to models'), 'inline-switch-btn', () => {
      modelDetail = undefined;
      render();
    });
    const detailTag = tr('common.tagDetail', 'DETAIL');
    if (detail.load.state !== 'ready')
      return [
        card(
          detail.alias,
          detailTag,
          back,
          detail.load.state === 'error'
            ? errorState(detail.load.status, tr('subject.thisModel', 'this model'))
            : loadingState(),
        ),
      ];
    const model = detail.load.data;
    const pricing = obj(model.pricing);
    const top = obj(model.top_provider);
    const architecture = obj(model.architecture);
    const notPub = tr('common.notPublished', 'Not published');
    const value = (input: unknown, unit = '') =>
      input === undefined
        ? text('span', 'dash-muted', notPub)
        : input === null
          ? text('span', 'dash-muted', tr('common.unknownNull', 'Unknown (null)'))
          : mono(`${typeof input === 'number' ? integer(input) : String(input)}${unit}`);
    const route = publishedRouteFor(str(model.id) ?? detail.alias);
    const candidates = route ? sortedCandidates(route) : [];
    const fallbackCard = card(
      tr('models.orderedFallbackChain', 'Ordered fallback chain'),
      route
        ? tr('common.tagPublishedRevision', 'PUBLISHED REVISION')
        : tr('common.tagUnrouted', 'UNROUTED'),
      route
        ? table(
            [
              tr('models.colOrder', 'Order'),
              tr('models.colCandidate', 'Candidate'),
              tr('models.colTransport', 'Transport'),
              tr('models.colFinalProvider', 'Final provider'),
              tr('models.colUpstreamModel', 'Upstream model'),
              tr('models.colPriority', 'Priority'),
            ],
            candidates.map((cand, index) => [
              badge(
                index === 0
                  ? tr('models.primaryOrder', '#1 Primary')
                  : tr('models.fallbackOrder', '#{{index}} Fallback', { index: index + 1 }),
                index === 0 ? 'pass' : 'secure',
              ),
              mono(str(cand.id) ?? ''),
              mono(str(cand.transportProviderId) ?? ''),
              mono(str(cand.providerSlug) ?? str(cand.providerId) ?? ''),
              mono(str(cand.upstreamModelId) ?? ''),
              mono(String(num(cand.priority) ?? 0)),
            ]),
          )
        : emptyState(
            tr('models.notInPublishedRev', 'Not in published revision'),
            session?.capabilities.routingConfiguration
              ? tr(
                  'models.noPublishedRouteForAlias',
                  'No published owned route currently targets this model alias.',
                )
              : tr(
                  'models.routingNotEnabled',
                  'Owned routing configuration is not enabled on this runtime.',
                ),
          ),
      session?.capabilities.routingWrites
        ? el(
            'div',
            'dash-actions',
            button(
              tr('models.editRoutingFallbacks', 'Edit routing & fallbacks'),
              'btn-primary btn-compact',
              () => {
                if (publishedConfig.state === 'ready' && publishedConfig.data) {
                  draftRoutes = extractDraftRoutes(publishedConfig.data);
                  draftSourceLabel = tr(
                    'routing.publishedRevisionSource',
                    'Published revision {{revision}}',
                    {
                      revision:
                        num(
                          publication.state === 'ready' ? publication.data.revision : undefined,
                        ) ?? '?',
                    },
                  );
                } else {
                  draftRoutes = [];
                  draftSourceLabel = tr('routing.newBlankDraft', 'New blank draft');
                }
                modelDetail = undefined;
                navigate('routing');
              },
            ),
          )
        : null,
    );
    return [
      card(
        str(model.name) ?? detail.alias,
        detailTag,
        back,
        el(
          'div',
          'dash-notice is-info',
          badge(tr('models.publishedMetadataBadge', 'Published metadata'), 'muted'),
          text(
            'span',
            'dash-state-text',
            tr(
              'models.publishedMetadataNotice',
              'Administrator-published information only; not live capability, health or effective routing limits.',
            ),
          ),
        ),
        definitions([
          [tr('models.fieldAlias', 'Alias'), mono(str(model.id) ?? detail.alias)],
          [tr('models.fieldName', 'Name'), value(model.name)],
          [
            tr('models.fieldDescription', 'Description'),
            model.description === undefined
              ? text('span', 'dash-muted', notPub)
              : str(model.description) === ''
                ? text('span', 'dash-muted', tr('models.emptyDescription', 'Empty description'))
                : text('span', 'dash-pre', str(model.description) ?? ''),
          ],
          [
            tr('models.fieldCreated', 'Created'),
            value(
              num(model.created) === undefined ? undefined : utc((num(model.created) ?? 0) * 1000),
            ),
          ],
          [
            tr('models.fieldContextLength', 'Context length'),
            value(model.context_length, ' tokens'),
          ],
          [
            tr('models.fieldInputModalities', 'Input modalities'),
            value(
              architecture
                ? strings(architecture.input_modalities).join(', ') ||
                    tr('common.noneLower', 'none')
                : undefined,
            ),
          ],
          [
            tr('models.fieldOutputModalities', 'Output modalities'),
            value(
              architecture
                ? strings(architecture.output_modalities).join(', ') ||
                    tr('common.noneLower', 'none')
                : undefined,
            ),
          ],
          [
            tr('models.fieldSupportedParameters', 'Supported parameters'),
            value(
              Array.isArray(model.supported_parameters)
                ? strings(model.supported_parameters).join(', ') || tr('common.noneLower', 'none')
                : undefined,
            ),
          ],
          [
            tr('models.fieldProviderContextBound', 'Provider context bound'),
            value(top ? top.context_length : undefined),
          ],
          [
            tr('models.fieldProviderMaxCompletion', 'Provider max completion'),
            value(top ? top.max_completion_tokens : undefined),
          ],
          [
            tr('models.fieldPromptBasePrice', 'Base prompt price (USD/token)'),
            value(pricing?.prompt),
          ],
          [
            tr('models.fieldCompletionBasePrice', 'Base completion price (USD/token)'),
            value(pricing?.completion),
          ],
          [
            tr('models.fieldLiveHealth', 'Live health'),
            badge(tr('models.liveHealthUnknownNotMonitored', 'Unknown — not monitored'), 'dashed'),
          ],
        ]),
      ),
      fallbackCard,
    ];
  }

  function renderModels(): DashboardNode[] {
    if (modelDetail) return renderModelDetail(modelDetail);
    const liveReadTag = tr('common.tagLiveRead', 'LIVE READ');
    if (models.state !== 'ready')
      return [
        card(
          tr('overview.authorizedModels', 'Authorized models'),
          liveReadTag,
          models.state === 'error'
            ? errorState(models.status, tr('subject.catalog', 'the catalog'))
            : loadingState(),
        ),
      ];
    const all = models.data;
    const inputs = [
      ...new Set(all.flatMap((m) => strings(obj(m.architecture)?.input_modalities))),
    ].sort();
    const outputs = [
      ...new Set(all.flatMap((m) => strings(obj(m.architecture)?.output_modalities))),
    ].sort();
    const parameters = [...new Set(all.flatMap((m) => strings(m.supported_parameters)))].sort();
    const search = input(
      modelFilter.search,
      tr('models.searchPlaceholder', 'Search alias or name'),
      'search',
    );
    search.addEventListener('input', () => {
      modelFilter = { ...modelFilter, search: search.value };
      renderModelRows();
    });
    const select = (current: string, options: readonly string[], allLabel: string) => {
      const node = el('select', 'input');
      const anyOpt = text('option', undefined, allLabel);
      anyOpt.setAttribute('value', '');
      node.append(anyOpt);
      for (const option of options) {
        const item = text('option', undefined, option);
        item.setAttribute('value', option);
        node.append(item);
      }
      node.value = current;
      return node;
    };
    const inputSelect = select(
      modelFilter.input,
      inputs,
      tr('models.anyInputModality', 'Any input modality'),
    );
    inputSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, input: inputSelect.value };
      renderModelRows();
    });
    const outputSelect = select(
      modelFilter.output,
      outputs,
      tr('models.anyOutputModality', 'Any output modality'),
    );
    outputSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, output: outputSelect.value };
      renderModelRows();
    });
    const parameterSelect = select(
      modelFilter.parameter,
      parameters,
      tr('models.anySupportedParameter', 'Any supported parameter'),
    );
    parameterSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, parameter: parameterSelect.value };
      renderModelRows();
    });
    const sortSelect = el('select', 'input');
    for (const [val, lbl] of [
      ['alias-asc', tr('models.sortAliasAsc', 'Alias (A → Z)')],
      ['alias-desc', tr('models.sortAliasDesc', 'Alias (Z → A)')],
      ['context-desc', tr('models.sortContextDesc', 'Context (High → Low)')],
    ] as const) {
      const opt = text('option', undefined, lbl);
      opt.setAttribute('value', val);
      sortSelect.append(opt);
    }
    sortSelect.value = modelFilter.sort;
    sortSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, sort: sortSelect.value };
      renderModelRows();
    });
    const counter = text('span', 'dash-muted mono', '');
    const rowsHost = el('div', 'dash-model-rows');
    function renderModelRows() {
      const query = modelFilter.search.trim().toLowerCase();
      const filtered = all
        .filter(
          (model) =>
            (!query ||
              (str(model.id) ?? '').toLowerCase().includes(query) ||
              (str(model.name) ?? '').toLowerCase().includes(query)) &&
            (!modelFilter.input ||
              strings(obj(model.architecture)?.input_modalities).includes(modelFilter.input)) &&
            (!modelFilter.output ||
              strings(obj(model.architecture)?.output_modalities).includes(modelFilter.output)) &&
            (!modelFilter.parameter ||
              strings(model.supported_parameters).includes(modelFilter.parameter)),
        )
        .sort((a, b) => {
          const aid = str(a.id) ?? '';
          const bid = str(b.id) ?? '';
          if (modelFilter.sort === 'alias-desc') return bid.localeCompare(aid);
          if (modelFilter.sort === 'context-desc')
            return (
              (num(b.context_length) ?? -1) - (num(a.context_length) ?? -1) ||
              aid.localeCompare(bid)
            );
          return aid.localeCompare(bid);
        });
      counter.textContent = tr('models.showingCount', '{{filtered}} of {{total}} models', {
        filtered: filtered.length,
        total: all.length,
      });
      const notPub = tr('common.notPublished', 'Not published');
      rowsHost.replaceChildren(
        filtered.length === 0
          ? emptyState(
              tr('common.empty', 'Empty'),
              all.length === 0
                ? tr(
                    'overview.modelsSnapshot.empty',
                    'No models are currently permitted for this principal.',
                  )
                : tr('models.noMatchingModels', 'No models match the filters.'),
            )
          : table(
              [
                tr('models.colAlias', 'Alias'),
                tr('models.colName', 'Name'),
                tr('models.colFallbackChain', 'Fallback chain'),
                tr('models.colContext', 'Context'),
                tr('models.colModalities', 'Modalities'),
                tr('models.colBasePriceInOut', 'Base price in / out'),
                tr('models.colHealth', 'Health'),
              ],
              filtered.map((model) => {
                const alias = str(model.id) ?? '';
                const pricing = obj(model.pricing);
                const route = publishedRouteFor(alias);
                const chain = route ? sortedCandidates(route) : [];
                const chainSummary =
                  chain.length > 0
                    ? `${chain.length} ${chain.length === 1 ? tr('models.candidateSingular', 'candidate') : tr('models.candidatePlural', 'candidates')} · ${chain.map((c) => str(c.providerSlug) ?? str(c.providerId) ?? '?').join(' → ')}`
                    : publishedConfig.state === 'ready'
                      ? tr('models.notInPublishedRevShort', 'Not in published rev')
                      : '—';
                return [
                  button(alias, 'link-btn mono', () => void openModel(alias)),
                  text('span', undefined, str(model.name) ?? notPub),
                  mono(chainSummary),
                  mono(
                    num(model.context_length) === undefined
                      ? '—'
                      : integer(num(model.context_length) ?? 0),
                  ),
                  text(
                    'span',
                    undefined,
                    obj(model.architecture)
                      ? `${strings(obj(model.architecture)?.input_modalities).join('+')} → ${strings(obj(model.architecture)?.output_modalities).join('+')}`
                      : notPub,
                  ),
                  mono(pricing ? `${str(pricing.prompt)} / ${str(pricing.completion)}` : '—'),
                  badge(tr('common.unknown', 'Unknown'), 'dashed'),
                ];
              }),
            ),
      );
    }
    renderModelRows();
    const filters = panel(
      'dash-filters',
      el(
        'div',
        'dash-filter-row',
        field(tr('models.filterSearch', 'Search'), search),
        field(tr('models.filterInputModality', 'Input modality'), inputSelect),
        field(tr('models.filterOutputModality', 'Output modality'), outputSelect),
        field(tr('models.filterSupportedParameter', 'Supported parameter'), parameterSelect),
        field(tr('models.filterSort', 'Sort'), sortSelect),
      ),
      el(
        'div',
        'dash-actions',
        counter,
        button(tr('models.clearFilters', 'Clear filters'), 'inline-switch-btn', () => {
          modelFilter = { search: '', input: '', output: '', parameter: '', sort: 'alias-asc' };
          render();
        }),
        button(tr('models.refreshModels', 'Refresh models'), 'inline-switch-btn', () => {
          void loadModels();
        }),
      ),
    );
    return [
      card(
        tr('overview.authorizedModels', 'Authorized models'),
        liveReadTag,
        filters,
        rowsHost,
        text(
          'p',
          'dash-kpi-foot',
          tr(
            'models.footerDisclaimer',
            'Health is not monitored by any backend; prices are published base prices, not billed cost.',
          ),
        ),
      ),
    ];
  }

  function renderConfiguration(data: Json): DashboardNode[] {
    const configuration = obj(data.configuration);
    if (!configuration)
      return [
        emptyState(
          tr('common.empty', 'Empty'),
          tr('routing.noConfigBody', 'This revision has no configuration body.'),
        ),
      ];
    const providers = list(configuration.providers);
    const routes = list(configuration.routes);
    const providerGrid = el(
      'div',
      'dash-provider-grid',
      ...providers.map((provider) =>
        panel(
          'dash-provider',
          el(
            'div',
            'dash-provider-head',
            mono(str(provider.id) ?? '?'),
            badge(
              provider.kind === 'openrouter'
                ? 'OpenRouter'
                : tr('routing.directKind', 'Direct · {{kind}}', {
                    kind: str(provider.kind) ?? '?',
                  }),
              'secure',
            ),
          ),
          text('p', 'dash-muted mono', str(provider.origin) ?? ''),
          text(
            'p',
            'dash-muted',
            tr(
              'routing.credRefWithheld',
              'Credential reference withheld; secrets stay in the secret manager.',
            ),
          ),
        ),
      ),
    );
    const routeCards = routes.map((route) => {
      const research = obj(route.research);
      const candidates = sortedCandidates(route);
      return panel(
        'dash-route',
        el(
          'div',
          'dash-provider-head',
          mono(str(route.alias) ?? '?'),
          badge(
            tr('routing.strategyBadge', 'Strategy: {{strategy}}', {
              strategy: str(route.strategy) ?? '?',
            }),
            'secure',
          ),
          badge(
            research?.sharePrompt === true
              ? tr('routing.promptSharingEnabled', 'Prompt sharing: enabled')
              : tr('routing.promptSharingDisabled', 'Prompt sharing: disabled'),
            'muted',
          ),
        ),
        table(
          [
            tr('models.colOrder', 'Order'),
            tr('models.colPriority', 'Priority'),
            tr('models.colCandidate', 'Candidate'),
            tr('models.colTransport', 'Transport'),
            tr('models.colFinalProvider', 'Final provider'),
            tr('models.colUpstreamModel', 'Upstream model'),
          ],
          candidates.map((candidate, index) => [
            badge(
              index === 0
                ? tr('models.primaryOrder', '#1 Primary')
                : tr('models.fallbackOrder', '#{{index}} Fallback', { index: index + 1 }),
              index === 0 ? 'pass' : 'secure',
            ),
            mono(String(num(candidate.priority) ?? '?')),
            mono(str(candidate.id) ?? ''),
            mono(str(candidate.transportProviderId) ?? ''),
            mono(str(candidate.providerSlug) ?? str(candidate.providerId) ?? ''),
            mono(str(candidate.upstreamModelId) ?? ''),
          ]),
        ),
      );
    });
    return [
      text('h3', 'dash-subhead', tr('routing.registeredDestinations', 'Registered destinations')),
      providers.length
        ? providerGrid
        : emptyState(
            tr('common.empty', 'Empty'),
            tr('routing.noProvidersInRevision', 'No providers in this revision.'),
          ),
      text('h3', 'dash-subhead', tr('routing.orderedRouteCandidates', 'Ordered route candidates')),
      ...routeCards,
    ];
  }

  function renderRouting(): DashboardNode[] {
    const caps = session?.capabilities;
    const liveReadTag = tr('common.tagLiveRead', 'LIVE READ');
    const notAvailTag = tr('common.tagNotAvailable', 'NOT AVAILABLE');
    if (!caps?.routingConfiguration)
      return [
        card(
          tr('routing.ownedRoutingConfig', 'Owned routing configuration'),
          notAvailTag,
          errorState(404, tr('subject.ownedRoutingCap', 'Owned routing configuration')),
        ),
      ];
    const pub = publication.state === 'ready' ? publication.data : undefined;
    const published = num(pub?.revision);
    const generation = num(pub?.generation);
    const banner = card(
      tr('routing.publication', 'Publication'),
      liveReadTag,
      publication.state === 'error'
        ? errorState(publication.status, tr('subject.ownedRouting', 'owned routing configuration'))
        : el(
            'div',
            'dash-strip',
            badge(
              published === undefined
                ? tr('common.unpublished', 'Unpublished')
                : tr('routing.publishedRevision', 'Published revision {{revision}}', {
                    revision: published,
                  }),
              published === undefined ? 'muted' : 'pass',
            ),
            badge(
              tr('overview.routing.generation', 'Generation {{generation}}', {
                generation: generation ?? '?',
              }),
              'secure',
            ),
            badge(tr('overview.runtimeReadinessUnknown', 'Runtime readiness: unknown'), 'dashed'),
          ),
      text(
        'p',
        'dash-muted',
        tr(
          'routing.publicationPointerNote',
          'Publishing records a revision pointer only. It does not activate owned routing in the inference gateway.',
        ),
      ),
      el(
        'div',
        'dash-actions',
        button(tr('routing.refreshPublication', 'Refresh publication'), 'inline-switch-btn', () => {
          void loadPublication();
          void loadRevisions();
        }),
        caps.routingWrites &&
          published !== undefined &&
          publishedConfig.state === 'ready' &&
          publishedConfig.data
          ? button(
              tr('routing.editPublishedRevision', 'Edit published revision'),
              'btn-primary btn-compact',
              () => {
                if (publishedConfig.state === 'ready' && publishedConfig.data) {
                  draftRoutes = extractDraftRoutes(publishedConfig.data);
                  draftSourceLabel = tr(
                    'routing.copiedFromPublished',
                    'Copied from published revision {{revision}}',
                    { revision: published },
                  );
                  if (caps.approvedRegistry && registry.state === 'idle') void loadRegistry();
                  routingNotice = undefined;
                  render();
                }
              },
            )
          : null,
      ),
    );
    const lookup = input('', tr('routing.revisionNumberPlaceholder', 'Revision number'), 'number');
    lookup.setAttribute('min', '1');
    const lookupForm = el(
      'form',
      'dash-inline-form',
      field(tr('routing.savedRevisionLookup', 'Saved revision lookup'), lookup),
      text('button', 'inline-switch-btn', tr('common.inspect', 'Inspect')),
    );
    lookupForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = Number(lookup.value);
      if (Number.isSafeInteger(value) && value >= 1) void inspect(value);
    });
    const history = card(
      tr('routing.revisionHistory', 'Revision history'),
      liveReadTag,
      revisions.state === 'ready'
        ? revisions.data.length === 0
          ? emptyState(
              tr('common.empty', 'Empty'),
              tr('routing.noSavedRevisions', 'No saved revisions yet.'),
            )
          : el(
              'div',
              'dash-strip',
              ...revisions.data.map((row) => {
                const revision = num(row.revision) ?? 0;
                return button(
                  revision === published
                    ? tr('routing.revPillPublished', 'rev {{revision}} · published', { revision })
                    : tr('routing.revPill', 'rev {{revision}}', { revision }),
                  inspected?.revision === revision ? 'pill-btn is-active' : 'pill-btn',
                  () => void inspect(revision),
                );
              }),
            )
        : revisions.state === 'error'
          ? errorState(revisions.status, tr('subject.revisionHistory', 'revision history'))
          : loadingState(),
      lookupForm,
    );
    const inspectedConfig =
      inspected && inspected.load.state === 'ready'
        ? obj(inspected.load.data.configuration)
        : undefined;
    const inspection = inspected
      ? card(
          tr('routing.revisionLabel', 'Revision {{revision}}', { revision: inspected.revision }),
          liveReadTag,
          caps.routingWrites
            ? el(
                'div',
                'dash-actions',
                inspectedConfig
                  ? button(
                      tr('routing.copyToDraftEditor', 'Copy to draft editor'),
                      'inline-switch-btn',
                      () => {
                        if (!inspectedConfig || !inspected) return;
                        draftRoutes = extractDraftRoutes(inspectedConfig);
                        draftSourceLabel = tr(
                          'routing.copiedFromRevision',
                          'Copied from revision {{revision}}',
                          { revision: inspected.revision },
                        );
                        if (caps.approvedRegistry && registry.state === 'idle') void loadRegistry();
                        routingNotice = undefined;
                        render();
                      },
                    )
                  : null,
                inspected.revision !== published
                  ? button(
                      tr('routing.publishRev', 'Publish rev {{revision}}', {
                        revision: inspected.revision,
                      }),
                      'btn-primary btn-compact',
                      () => {
                        if (!inspected) return;
                        pendingPublish = {
                          revision: inspected.revision,
                          expectedRevision: published ?? null,
                          expectedGeneration: generation ?? 0,
                        };
                        render();
                      },
                    )
                  : badge(tr('routing.currentlyPublished', 'Currently published'), 'pass'),
              )
            : null,
          ...(inspected.load.state === 'ready'
            ? renderConfiguration(inspected.load.data)
            : inspected.load.state === 'error'
              ? [
                  errorState(
                    inspected.load.status,
                    tr('subject.revisionNum', 'revision {{revision}}', {
                      revision: inspected.revision,
                    }),
                  ),
                ]
              : [loadingState()]),
        )
      : card(
          tr('routing.inspectRevisionTitle', 'Inspect a revision'),
          undefined,
          emptyState(
            tr('common.select', 'Select'),
            tr(
              'routing.inspectRevisionEmpty',
              'Choose a revision to view its destinations and ordered fallbacks.',
            ),
          ),
        );
    const jevData = jevConfigLoad.state === 'ready' ? jevConfigLoad.data : undefined;
    const jevSource =
      str(jevData?.source) ??
      (caps.jevChoice || routingStateJev?.configured ? 'environment' : 'unconfigured');
    const jevTokenConfigured = jevData ? jevData.tokenConfigured === true : caps.jevChoice === true;
    const jevHasWritePerm = session?.permissions?.routingWrite === true;
    const jevStorageWritable = jevData ? jevData.writable === true : caps.jevConfigWrites === true;
    const jevWritable = jevStorageWritable && jevHasWritePerm;
    const jevCanTest = jevHasWritePerm;
    const jevConfigured =
      jevData !== undefined
        ? jevData.enabled === true && jevTokenConfigured
        : caps.jevChoice === true || routingStateJev?.configured === true;
    const jevOrigin = str(jevData?.origin) ?? session?.jevChoice?.origin ?? routingStateJev?.origin;
    const jevSourceLabel =
      jevSource === 'database'
        ? tr('routing.jevConfig.sourceDatabase', 'Database')
        : jevSource === 'environment'
          ? tr('routing.jevConfig.sourceEnvironment', 'Environment')
          : tr('routing.jevConfig.sourceUnconfigured', 'Unconfigured');

    const jevEnableInput = el('input');
    jevEnableInput.setAttribute('type', 'checkbox');
    jevEnableInput.setAttribute('data-field', 'jev-enabled');
    jevEnableInput.checked = jevForm.enabled;
    if (!jevWritable) jevEnableInput.setAttribute('disabled', '');
    jevEnableInput.addEventListener('change', () => {
      jevForm = { ...jevForm, enabled: Boolean(jevEnableInput.checked) };
      render();
    });

    const jevEndpointInput = input(
      jevForm.endpointUrl,
      tr('routing.jevConfig.endpointPlaceholder', 'jev.example.com/v1/decisions (public HTTPS)'),
      'text',
    );
    jevEndpointInput.setAttribute('data-field', 'jev-endpoint-url');
    if (!jevWritable) jevEndpointInput.setAttribute('disabled', '');
    jevEndpointInput.addEventListener('input', () => {
      jevForm = { ...jevForm, endpointUrl: jevEndpointInput.value };
    });

    const jevClearTokenInput = el('input');
    jevClearTokenInput.setAttribute('type', 'checkbox');
    jevClearTokenInput.setAttribute('data-field', 'jev-clear-token');
    jevClearTokenInput.checked = jevForm.clearToken;
    if (!jevWritable || !jevTokenConfigured) jevClearTokenInput.setAttribute('disabled', '');
    jevClearTokenInput.addEventListener('change', () => {
      const clear = Boolean(jevClearTokenInput.checked);
      jevForm = { ...jevForm, clearToken: clear, ...(clear ? { token: '' } : {}) };
      render();
    });

    const jevTokenInput = input(
      jevForm.token,
      jevTokenConfigured
        ? tr('routing.jevConfig.tokenKeepPlaceholder', 'Leave blank to keep stored encrypted token')
        : tr('routing.jevConfig.tokenPlaceholder', 'Paste Bearer token to set or rotate'),
      'password',
    );
    jevTokenInput.setAttribute('data-field', 'jev-token');
    jevTokenInput.setAttribute('autocomplete', 'off');
    if (!jevWritable) jevTokenInput.setAttribute('disabled', '');
    jevTokenInput.addEventListener('input', () => {
      const hasTypedToken = jevTokenInput.value.trim().length > 0;
      jevForm = {
        ...jevForm,
        token: jevTokenInput.value,
        ...(hasTypedToken ? { clearToken: false } : {}),
      };
      if (hasTypedToken) {
        jevClearTokenInput.checked = false;
      }
    });

    const jevModelInput = input(
      jevForm.model,
      tr('routing.jevConfig.modelPlaceholder', 'Leave blank to use Jev server default'),
      'text',
    );
    jevModelInput.setAttribute('data-field', 'jev-model');
    if (!jevWritable) jevModelInput.setAttribute('disabled', '');
    jevModelInput.addEventListener('input', () => {
      jevForm = { ...jevForm, model: jevModelInput.value };
    });

    const jevTimeoutInput = input(jevForm.timeoutMs, '3000', 'number');
    jevTimeoutInput.setAttribute('data-field', 'jev-timeout-ms');
    jevTimeoutInput.setAttribute('min', '500');
    jevTimeoutInput.setAttribute('max', '30000');
    if (!jevWritable) jevTimeoutInput.setAttribute('disabled', '');
    jevTimeoutInput.addEventListener('input', () => {
      jevForm = { ...jevForm, timeoutMs: jevTimeoutInput.value };
    });

    const jevSharePromptInput = el('input');
    jevSharePromptInput.setAttribute('type', 'checkbox');
    jevSharePromptInput.setAttribute('data-field', 'jev-default-share-prompt');
    jevSharePromptInput.checked = jevForm.defaultSharePrompt;
    if (!jevWritable) jevSharePromptInput.setAttribute('disabled', '');
    jevSharePromptInput.addEventListener('change', () => {
      jevForm = { ...jevForm, defaultSharePrompt: Boolean(jevSharePromptInput.checked) };
      render();
    });

    const jevSaveBtn = button(
      jevSaving
        ? tr('routing.jevConfig.savingBtn', 'Saving…')
        : tr('routing.jevConfig.saveBtn', 'Save configuration'),
      'btn-primary btn-compact',
      () => void saveJevConfig(),
    );
    jevSaveBtn.setAttribute('data-action', 'jev-save');
    if (!jevWritable || jevSaving) jevSaveBtn.disabled = true;

    const jevTestBtn = button(
      jevTesting
        ? tr('routing.jevConfig.testingBtn', 'Testing…')
        : tr('routing.jevConfig.testBtn', 'Test connection'),
      'inline-switch-btn',
      () => void testJevConnection(),
    );
    jevTestBtn.setAttribute('data-action', 'jev-test');
    if (!jevCanTest || jevTesting) jevTestBtn.disabled = true;

    const jevResetBtn =
      jevSource === 'database' && jevWritable
        ? (() => {
            const b = button(
              jevResetting
                ? tr('routing.jevConfig.resettingBtn', 'Resetting…')
                : tr('routing.jevConfig.resetBtn', 'Reset to environment'),
              'inline-switch-btn',
              () => void resetJevConfig(),
            );
            b.setAttribute('data-action', 'jev-reset');
            if (jevResetting) b.disabled = true;
            return b;
          })()
        : null;

    const jevTestNode = jevTestResult
      ? notice({
          tone: jevTestResult.ok ? 'pass' : 'error',
          text: jevTestResult.ok
            ? jevTestResult.modelUsed
              ? tr(
                  'routing.jevConfig.testOkModel',
                  'Connected ({{ms}} ms · HTTP {{status}} · model: {{model}})',
                  {
                    ms: jevTestResult.latencyMs,
                    status: jevTestResult.status ?? 200,
                    model: jevTestResult.modelUsed,
                  },
                )
              : tr('routing.jevConfig.testOk', 'Connected ({{ms}} ms · HTTP {{status}})', {
                  ms: jevTestResult.latencyMs,
                  status: jevTestResult.status ?? 200,
                })
            : tr('routing.jevConfig.testError', 'Connection failed ({{error}} · {{ms}} ms)', {
                error: jevTestResult.error ?? 'error',
                ms: jevTestResult.latencyMs,
              }),
        })
      : null;

    const jevPanelBody = el(
      'div',
      'dash-jev-config-panel',
      el(
        'div',
        'dash-actions',
        badge(
          jevConfigured
            ? tr('routing.jevResearchConfigured', 'Research-only · configured')
            : tr('routing.jevResearchDisabled', 'Research-only · disabled'),
          jevConfigured ? 'pass' : 'dashed',
        ),
        badge(jevSourceLabel, jevSource === 'database' ? 'secure' : 'muted'),
        badge(
          jevTokenConfigured
            ? tr('routing.jevConfig.tokenConfigured', 'Configured')
            : tr('routing.jevConfig.tokenNotConfigured', 'Not configured'),
          jevTokenConfigured ? 'pass' : 'muted',
        ),
        jevConfigured && jevOrigin ? mono(jevOrigin) : null,
      ),
      text(
        'p',
        'dash-muted',
        tr(
          'routing.jevConfig.subtitle',
          'Configure Jev decision routing directly with AES-256-GCM encrypted token storage and live hot-reload.',
        ),
      ),
      notice(jevNotice),
      jevTestNode,
      jevConfigLoad.state === 'loading' && !jevFormSynced
        ? loadingState()
        : el(
            'div',
            'dash-form-grid',
            el(
              'label',
              'dash-checkbox-row',
              jevEnableInput,
              text('span', undefined, tr('routing.jevConfig.enableLabel', 'Enable Jev Choice')),
            ),
            el(
              'label',
              'dash-checkbox-row',
              jevSharePromptInput,
              text(
                'span',
                undefined,
                tr('routing.jevConfig.sharePromptLabel', 'Default Share Prompt'),
              ),
            ),
            field(tr('routing.jevConfig.endpointLabel', 'Endpoint URL'), jevEndpointInput),
            field(tr('routing.jevConfig.modelLabel', 'Decision Model (optional)'), jevModelInput),
            field(tr('routing.jevConfig.tokenLabel', 'API Token (write-only)'), jevTokenInput),
            field(tr('routing.jevConfig.timeoutLabel', 'Timeout (ms)'), jevTimeoutInput),
            jevTokenConfigured && jevWritable
              ? el(
                  'label',
                  'dash-checkbox-row',
                  jevClearTokenInput,
                  text(
                    'span',
                    undefined,
                    tr('routing.jevConfig.clearTokenLabel', 'Clear stored token on save'),
                  ),
                )
              : null,
          ),
      text(
        'p',
        'dash-muted',
        !jevWritable
          ? !jevHasWritePerm
            ? tr(
                'routing.jevConfig.readOnlyPermissionNote',
                'You have read-only access. routing:WriteConfiguration is required to edit or test.',
              )
            : tr(
                'routing.jevConfig.readOnlyStorageNote',
                'Encrypted database storage is not wired on this runtime; showing read-only status.',
              )
          : tr(
              'routing.jevConfig.tokenEncryptedNote',
              'Stored write-only with AES-256-GCM envelope encryption. Never displayed again.',
            ),
      ),
      el('div', 'dash-actions', jevSaveBtn, jevTestBtn, jevResetBtn),
    );
    jevPanelBody.setAttribute('data-panel', 'jev-config');
    const jev = card(
      tr('routing.jevConfig.title', 'Jev Choice Configuration'),
      jevSourceLabel.toUpperCase(),
      jevPanelBody,
    );
    const registryCard = caps.approvedRegistry
      ? card(
          tr('routing.approvedRegistry', 'Approved registry'),
          liveReadTag,
          registry.state === 'ready'
            ? el(
                'div',
                undefined,
                definitions([
                  [tr('routing.fieldVersion', 'Version'), mono(str(registry.data.version) ?? '?')],
                  [
                    tr('routing.fieldProviders', 'Providers'),
                    mono(String(list(registry.data.providers).length)),
                  ],
                  [
                    tr('routing.fieldVerifiedMappings', 'Verified mappings'),
                    mono(String(list(registry.data.mappings).length)),
                  ],
                ]),
              )
            : registry.state === 'error'
              ? errorState(registry.status, tr('subject.approvedRegistry', 'the approved registry'))
              : registry.state === 'loading'
                ? loadingState()
                : button(
                    tr('routing.loadApprovedRegistry', 'Load approved registry'),
                    'inline-switch-btn',
                    () => void loadRegistry(),
                  ),
        )
      : card(
          tr('routing.approvedRegistry', 'Approved registry'),
          notAvailTag,
          errorState(404, tr('subject.approvedRegistryCap', 'The approved registry')),
        );
    const writes = caps.routingWrites
      ? renderRoutingWrites(published ?? null, generation ?? 0)
      : card(
          tr('routing.createAndPublish', 'Create & publish'),
          tr('common.tagReadOnlyRuntime', 'READ-ONLY RUNTIME'),
          emptyState(
            tr('common.notConfigured', 'Not configured'),
            tr(
              'routing.writesNotConfigured',
              'Routing writes need a separate writer role and a trusted registry loader. No write controls are shown.',
            ),
          ),
        );
    const stateRows = routingStates.state === 'ready' ? routingStates.data : [];
    const stateCard = caps.routingState
      ? card(
          tr('routing.cooldownTitle', 'Cooldown & circuit breaker status'),
          tr('routing.cooldownTag', 'LIVE STATE'),
          stateRows.length === 0
            ? text(
                'p',
                'dash-muted',
                tr(
                  'routing.cooldownEmpty',
                  'All routing targets are healthy (closed). Targets appear here once cooldowns, circuits, or latency samples are recorded.',
                ),
              )
            : table(
                [
                  tr('routing.colTarget', 'Target'),
                  tr('routing.colCircuit', 'Circuit'),
                  tr('routing.colReason', 'Reason'),
                  tr('routing.colLatencyEma', 'Latency EMA'),
                  tr('providers.colActions', 'Actions'),
                ],
                stateRows.map((st) => {
                  const key = str(st.targetKey) ?? '?';
                  const circuit = str(st.circuit) ?? 'closed';
                  const reason = str(st.reason) ?? '—';
                  const ema = num(st.latencyEmaMs);
                  const samples = num(st.samples) ?? 0;
                  return [
                    mono(key),
                    badge(
                      circuit === 'closed'
                        ? tr('routing.circuitHealthy', 'Healthy')
                        : circuit === 'half-open'
                          ? tr('routing.circuitProbing', 'Probing')
                          : reason === 'rate-limit'
                            ? tr('routing.circuitCooldown', 'Cooldown')
                            : tr('routing.circuitOpen', 'Circuit open'),
                      circuit === 'closed' ? 'pass' : 'dashed',
                    ),
                    text('span', 'dash-muted', reason),
                    mono(ema !== undefined ? `${ema}ms (${samples})` : '—'),
                    caps.routingWrites && circuit !== 'closed'
                      ? button(
                          tr('routing.resetBtn', 'Reset'),
                          'inline-switch-btn',
                          () => void resetRoutingState(key),
                        )
                      : text('span', 'dash-muted', '—'),
                  ];
                }),
              ),
          el(
            'div',
            'dash-actions',
            button(
              tr('routing.refreshStatus', 'Refresh status'),
              'inline-switch-btn',
              () => void loadRoutingStates(),
            ),
            caps.routingWrites && stateRows.length > 0
              ? button(
                  tr('routing.resetAllStatesBtn', 'Reset all states'),
                  'inline-switch-btn',
                  () => void resetRoutingState(),
                )
              : null,
          ),
        )
      : null;
    return [
      banner,
      ...(stateCard ? [stateCard] : []),
      writes,
      el('div', 'dash-grid-2', history, jev),
      inspection,
      registryCard,
    ];
  }

  function renderRoutingWrites(published: number | null, generation: number): DashboardNode {
    const regProviders = registry.state === 'ready' ? list(registry.data.providers) : [];
    const regMappings = registry.state === 'ready' ? list(registry.data.mappings) : [];
    const fallbackProviders =
      regProviders.length > 0
        ? regProviders
        : publishedConfig.state === 'ready' && publishedConfig.data
          ? list(publishedConfig.data.providers)
          : [];

    function sortDraftCandidates(candidates: DraftCandidate[]): DraftCandidate[] {
      return [...candidates].sort(
        (a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    }

    function moveDraftCandidate(routeId: string, candidateId: string, delta: -1 | 1) {
      if (!draftRoutes) return;
      draftRoutes = draftRoutes.map((route) => {
        if (route.id !== routeId) return route;
        const ordered = sortDraftCandidates(route.candidates);
        const idx = ordered.findIndex((c) => c.id === candidateId);
        const nextIdx = idx + delta;
        if (idx < 0 || nextIdx < 0 || nextIdx >= ordered.length) return route;
        const swapped = [...ordered];
        const currentItem = swapped[idx];
        const targetItem = swapped[nextIdx];
        if (!currentItem || !targetItem) return route;
        swapped[idx] = targetItem;
        swapped[nextIdx] = currentItem;
        return {
          ...route,
          candidates: swapped.map((c, order) => ({ ...c, priority: order * 10 })),
        };
      });
      render();
    }

    async function saveVisualDraft() {
      if (!draftRoutes || draftRoutes.length === 0) {
        routingNotice = {
          tone: 'error',
          text: tr(
            'routing.errAddRouteBeforeSave',
            'Add at least one approved route before saving.',
          ),
        };
        render();
        return;
      }
      for (const route of draftRoutes) {
        if (route.candidates.length === 0) {
          routingNotice = {
            tone: 'error',
            text: tr(
              'routing.errRouteNeedsCandidate',
              'Route {{alias}} requires at least one candidate.',
              { alias: route.alias },
            ),
          };
          render();
          return;
        }
        if (route.candidates.some((c) => !Number.isSafeInteger(c.priority))) {
          routingNotice = {
            tone: 'error',
            text: tr(
              'routing.errPrioritySafeInt',
              'Every candidate priority must be a safe integer.',
            ),
          };
          render();
          return;
        }
      }
      const neededIds = new Set<string>();
      for (const route of draftRoutes) {
        for (const cand of route.candidates) neededIds.add(cand.transportProviderId);
      }
      const providers = fallbackProviders
        .filter((provider) => neededIds.has(str(provider.id) ?? ''))
        .map((provider) => ({
          id: str(provider.id) ?? '',
          kind: str(provider.kind) ?? '',
          origin: str(provider.origin) ?? '',
        }));
      if (providers.length !== neededIds.size) {
        routingNotice = {
          tone: 'error',
          text: tr(
            'routing.errMissingProviders',
            'One or more providers are missing from the approved registry. Reload the registry and review.',
          ),
        };
        render();
        return;
      }
      const configuration = {
        schemaVersion: 1,
        providers,
        routes: draftRoutes.map((route) => {
          const isJev = route.strategy === 'jev' || route.strategy === 'jev-research';
          const hasPolicy = route.maxAttempts !== undefined || route.totalTimeoutMs !== undefined;
          return {
            id: route.id,
            alias: route.alias,
            strategy: route.strategy ?? 'administrator-priority',
            candidates: sortDraftCandidates(route.candidates).map((c) => ({
              id: c.id,
              transportProviderId: c.transportProviderId,
              providerId: c.providerId,
              upstreamModelId: c.upstreamModelId,
              providerSlug: c.providerSlug,
              priority: c.priority,
              ...(c.weight !== undefined && c.weight !== 1 ? { weight: c.weight } : {}),
              ...(c.description ? { description: c.description } : {}),
            })),
            ...(hasPolicy
              ? {
                  policy: {
                    ...(route.maxAttempts !== undefined ? { maxAttempts: route.maxAttempts } : {}),
                    ...(route.totalTimeoutMs !== undefined
                      ? { totalTimeoutMs: route.totalTimeoutMs }
                      : {}),
                  },
                }
              : {}),
            research: {
              enabled: isJev ? Boolean(route.jevEnabled) : false,
              environment: 'research',
              sharePrompt: route.sharePrompt,
              ...(isJev && route.minProbability !== undefined
                ? { minProbability: route.minProbability }
                : {}),
              ...(isJev && route.minMargin !== undefined ? { minMargin: route.minMargin } : {}),
              ...(isJev && route.timeoutMs !== undefined ? { timeoutMs: route.timeoutMs } : {}),
              ...(isJev && route.onUndecided !== undefined
                ? { onUndecided: route.onUndecided }
                : {}),
              ...(isJev && route.question ? { question: route.question } : {}),
            },
          };
        }),
      };
      const result = await mutate('/management/v1/routing-configurations/create', {
        configuration,
      });
      if (result.state === 'idle') return;
      if (result.state === 'ready') {
        const createdRev = num(obj(result.data)?.revision);
        draftRoutes = undefined;
        draftSourceLabel = undefined;
        routingNotice = {
          tone: 'pass',
          text: tr(
            'routing.savedRevisionNotice',
            'Saved revision {{revision}}. Review and publish to activate pointer.',
            { revision: createdRev ?? '?' },
          ),
        };
        void loadRevisions();
        if (createdRev !== undefined) void inspect(createdRev);
      } else {
        routingNotice = {
          tone: 'error',
          text: statusMessage(result.status, tr('subject.routingWrites', 'routing writes')).detail,
        };
      }
      render();
    }

    const toolbar = el(
      'div',
      'dash-actions',
      published !== null && publishedConfig.state === 'ready' && publishedConfig.data
        ? button(
            tr('routing.loadPublishedIntoDraft', 'Load published into draft'),
            'inline-switch-btn',
            () => {
              if (publishedConfig.state === 'ready' && publishedConfig.data) {
                draftRoutes = extractDraftRoutes(publishedConfig.data);
                draftSourceLabel = tr(
                  'routing.copiedFromPublished',
                  'Copied from published revision {{revision}}',
                  { revision: published },
                );
                if (session?.capabilities.approvedRegistry && registry.state === 'idle')
                  void loadRegistry();
                routingNotice = undefined;
                render();
              }
            },
          )
        : null,
      button(tr('routing.startBlankDraft', 'Start blank draft'), 'inline-switch-btn', () => {
        draftRoutes = [];
        draftSourceLabel = tr('routing.newBlankDraft', 'New blank draft');
        if (session?.capabilities.approvedRegistry && registry.state === 'idle')
          void loadRegistry();
        routingNotice = undefined;
        render();
      }),
      draftRoutes !== undefined
        ? button(tr('routing.discardDraft', 'Discard draft'), 'inline-switch-btn', () => {
            draftRoutes = undefined;
            draftSourceLabel = undefined;
            render();
          })
        : null,
      button(
        showRawJson
          ? tr('routing.hideRawJson', 'Hide raw JSON')
          : tr('routing.rawJsonEditor', 'Raw JSON editor'),
        'inline-switch-btn',
        () => {
          showRawJson = !showRawJson;
          render();
        },
      ),
    );

    const editorBlocks: Child[] = [];
    if (draftRoutes !== undefined) {
      const existingAliases = new Set(draftRoutes.map((r) => r.alias));
      const availableAliases = [
        ...new Set(regMappings.map((m) => str(m.alias) ?? '').filter(Boolean)),
      ]
        .filter((alias) => !existingAliases.has(alias))
        .sort();
      const aliasSelect = el('select', 'input');
      aliasSelect.setAttribute('data-field', 'draft-alias-select');
      for (const alias of availableAliases) {
        const opt = text('option', undefined, alias);
        opt.setAttribute('value', alias);
        aliasSelect.append(opt);
      }
      aliasSelect.value = availableAliases[0] ?? '';
      const addRouteBar =
        availableAliases.length > 0
          ? el(
              'div',
              'dash-inline-form',
              field(tr('routing.addApprovedAlias', 'Add approved model alias'), aliasSelect),
              button(tr('routing.addRoute', 'Add route'), 'inline-switch-btn', () => {
                const alias = aliasSelect.value;
                if (!alias || !draftRoutes) return;
                const mappings = regMappings.filter((m) => str(m.alias) === alias);
                if (mappings.length === 0) return;
                let routeId = `route-${alias.replace(/[^A-Za-z0-9._-]/gu, '-')}`;
                for (let n = 1; draftRoutes.some((r) => r.id === routeId); n++)
                  routeId = `route-${n}`;
                draftRoutes = [
                  ...draftRoutes,
                  {
                    id: routeId,
                    alias,
                    strategy: 'administrator-priority',
                    sharePrompt: false,
                    candidates: mappings.map((m, idx) => ({
                      id: `candidate-${idx + 1}`,
                      transportProviderId: str(m.transportProviderId) ?? '',
                      providerId: str(m.providerId) ?? '',
                      upstreamModelId: str(m.upstreamModelId) ?? '',
                      providerSlug: str(m.providerSlug) ?? null,
                      priority: idx * 10,
                      weight: 1,
                    })),
                  },
                ];
                routingNotice = {
                  tone: 'info',
                  text: tr(
                    'routing.addedRouteNotice',
                    'Added route {{alias}} with {{count}} approved candidates.',
                    { alias, count: mappings.length },
                  ),
                };
                render();
              }),
            )
          : text(
              'p',
              'dash-muted',
              registry.state === 'ready'
                ? tr(
                    'routing.allAliasesInDraft',
                    'All approved aliases in the registry are already in this draft.',
                  )
                : tr(
                    'routing.loadRegistryForAliases',
                    'Load the approved registry to add additional aliases.',
                  ),
            );

      const routeEditors = draftRoutes.map((route) => {
        const ordered = sortDraftCandidates(route.candidates);
        const usedKeys = new Set(
          ordered.map((c) =>
            JSON.stringify([c.transportProviderId, c.providerId, c.upstreamModelId]),
          ),
        );
        const unusedMappings = regMappings.filter(
          (m) =>
            str(m.alias) === route.alias &&
            !usedKeys.has(
              JSON.stringify([
                str(m.transportProviderId) ?? '',
                str(m.providerId) ?? '',
                str(m.upstreamModelId) ?? '',
              ]),
            ),
        );
        const addCandSelect = el('select', 'input');
        unusedMappings.forEach((m, i) => {
          const opt = text(
            'option',
            undefined,
            `${str(m.transportProviderId) ?? '?'} → ${str(m.providerSlug) ?? str(m.providerId) ?? '?'} / ${str(m.upstreamModelId) ?? '?'}`,
          );
          opt.setAttribute('value', String(i));
          addCandSelect.append(opt);
        });
        addCandSelect.value = unusedMappings.length > 0 ? '0' : '';

        const strategyButtons = (
          [
            ['administrator-priority', tr('routing.strategyPriority', 'Priority')],
            ['weighted', tr('routing.strategyWeighted', 'Weighted')],
            ['latency', tr('routing.strategyLatency', 'Latency')],
            ['jev-research', tr('routing.strategyJevChoice', 'Jev Choice')],
          ] as const
        ).map(([stratId, label]) => {
          const isSelected =
            route.strategy === stratId ||
            (stratId === 'administrator-priority' && route.strategy === 'priority') ||
            (stratId === 'jev-research' && route.strategy === 'jev');
          const b = button(label, 'dash-seg-btn', () => {
            if (!draftRoutes) return;
            draftRoutes = draftRoutes.map((r) =>
              r.id === route.id ? { ...r, strategy: stratId } : r,
            );
            render();
          });
          b.setAttribute('aria-pressed', String(isSelected));
          b.setAttribute('data-strategy', stratId);
          return b;
        });

        const stagesMap = new Map<number, DraftCandidate[]>();
        for (const c of ordered) {
          const bucket = stagesMap.get(c.priority) ?? [];
          bucket.push(c);
          stagesMap.set(c.priority, bucket);
        }
        const stageEntries = [...stagesMap.entries()].sort(([a], [b]) => a - b);
        const stateByKey = new Map(
          (routingStates.state === 'ready' ? routingStates.data : []).map((st) => [
            str(st.targetKey) ?? '',
            st,
          ]),
        );
        const stagePipeline = el(
          'div',
          'dash-pipe',
          ...stageEntries.map(([stageNum, stageCands], sIdx) =>
            el(
              'div',
              'dash-stage-lane',
              el(
                'div',
                'dash-stage-head',
                text(
                  'span',
                  undefined,
                  tr('routing.stageLabel', 'Stage {{index}} (prio {{prio}})', {
                    index: sIdx + 1,
                    prio: stageNum,
                  }),
                ),
                badge(`${stageCands.length}`, 'muted'),
              ),
              ...stageCands.map((c) => {
                const st = stateByKey.get(c.id);
                const circuit = str(st?.circuit) ?? 'closed';
                return el(
                  'div',
                  'dash-stage-card',
                  el(
                    'div',
                    'dash-strip',
                    mono(c.id),
                    badge(`w=${c.weight ?? 1}`, 'muted'),
                    circuit !== 'closed' ? badge(str(st?.reason) ?? circuit, 'dashed') : null,
                  ),
                  text(
                    'span',
                    'dash-muted',
                    `${c.providerSlug ?? c.providerId} / ${c.upstreamModelId}`,
                  ),
                );
              }),
            ),
          ),
        );

        const maxAttemptsInput = input(
          String(route.maxAttempts ?? Math.max(1, Math.min(4, ordered.length))),
          '4',
          'number',
        );
        maxAttemptsInput.setAttribute('class', 'input dash-prio-input');
        maxAttemptsInput.addEventListener('change', () => {
          const parsed = Number(maxAttemptsInput.value);
          if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 32 || !draftRoutes) return;
          draftRoutes = draftRoutes.map((r) =>
            r.id === route.id ? { ...r, maxAttempts: parsed } : r,
          );
          render();
        });
        const budgetInput = input(String(route.totalTimeoutMs ?? 45000), '45000', 'number');
        budgetInput.setAttribute('class', 'input dash-prio-input');
        budgetInput.addEventListener('change', () => {
          const parsed = Number(budgetInput.value);
          if (!Number.isSafeInteger(parsed) || parsed < 1000 || parsed > 300000 || !draftRoutes)
            return;
          draftRoutes = draftRoutes.map((r) =>
            r.id === route.id ? { ...r, totalTimeoutMs: parsed } : r,
          );
          render();
        });

        return panel(
          'dash-route',
          el(
            'div',
            'dash-provider-head',
            mono(route.alias),
            badge(tr('routing.routeIdBadge', 'Route ID: {{id}}', { id: route.id }), 'secure'),
            el('div', 'dash-seg', ...strategyButtons),
            button(tr('routing.dryRunDraft', 'Dry-run draft'), 'inline-switch-btn', () => {
              playgroundAlias = route.alias;
              playgroundUseDraft = true;
              playgroundFailures = {};
              navigate('playground');
              void runPlaygroundDryRun(route, true);
            }),
            button(
              route.sharePrompt
                ? tr('routing.withdrawPromptConsent', 'Withdraw prompt consent')
                : tr('routing.recordPromptConsent', 'Record prompt consent'),
              'inline-switch-btn',
              () => {
                if (!draftRoutes) return;
                draftRoutes = draftRoutes.map((r) =>
                  r.id === route.id ? { ...r, sharePrompt: !r.sharePrompt } : r,
                );
                render();
              },
            ),
            button(tr('routing.removeRoute', 'Remove route'), 'inline-switch-btn', () => {
              if (!draftRoutes) return;
              draftRoutes = draftRoutes.filter((r) => r.id !== route.id);
              render();
            }),
          ),
          el(
            'div',
            'dash-inline-form',
            field(tr('routing.maxAttempts', 'Max attempts'), maxAttemptsInput),
            field(tr('routing.totalDeadlineMs', 'Total deadline (ms)'), budgetInput),
          ),
          stagePipeline,
          table(
            [
              tr('models.colOrder', 'Order'),
              tr('models.colCandidate', 'Candidate'),
              tr('models.colTransport', 'Transport'),
              tr('models.colFinalProvider', 'Final provider'),
              tr('models.colUpstreamModel', 'Upstream model'),
              tr('routing.colStagePriority', 'Stage / Priority'),
              tr('routing.colWeight', 'Weight'),
              tr('routing.colReorder', 'Reorder'),
            ],
            ordered.map((cand, idx) => {
              const prioInput = input(String(cand.priority), '0', 'number');
              prioInput.setAttribute('class', 'input dash-prio-input');
              prioInput.addEventListener('change', () => {
                const parsed = Number(prioInput.value);
                if (!Number.isSafeInteger(parsed) || !draftRoutes) return;
                draftRoutes = draftRoutes.map((r) =>
                  r.id === route.id
                    ? {
                        ...r,
                        candidates: r.candidates.map((item) =>
                          item.id === cand.id ? { ...item, priority: parsed } : item,
                        ),
                      }
                    : r,
                );
                render();
              });
              const weightInput = input(String(cand.weight ?? 1), '1', 'number');
              weightInput.setAttribute('class', 'input dash-prio-input');
              weightInput.setAttribute('min', '1');
              weightInput.addEventListener('change', () => {
                const parsed = Number(weightInput.value);
                if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1000 || !draftRoutes)
                  return;
                draftRoutes = draftRoutes.map((r) =>
                  r.id === route.id
                    ? {
                        ...r,
                        candidates: r.candidates.map((item) =>
                          item.id === cand.id ? { ...item, weight: parsed } : item,
                        ),
                      }
                    : r,
                );
                render();
              });
              const upBtn = button(tr('routing.moveUp', 'Move up'), 'inline-switch-btn', () =>
                moveDraftCandidate(route.id, cand.id, -1),
              );
              upBtn.setAttribute('data-action', `move-up:${route.id}:${cand.id}`);
              if (idx === 0) upBtn.disabled = true;
              const downBtn = button(tr('routing.moveDown', 'Move down'), 'inline-switch-btn', () =>
                moveDraftCandidate(route.id, cand.id, 1),
              );
              downBtn.setAttribute('data-action', `move-down:${route.id}:${cand.id}`);
              if (idx === ordered.length - 1) downBtn.disabled = true;
              const rmBtn = button(tr('common.remove', 'Remove'), 'inline-switch-btn', () => {
                if (!draftRoutes) return;
                if (ordered.length < 2) {
                  routingNotice = {
                    tone: 'error',
                    text: tr(
                      'routing.errMinOneCandidate',
                      'A route requires at least one candidate. Remove the route instead.',
                    ),
                  };
                  render();
                  return;
                }
                draftRoutes = draftRoutes.map((r) =>
                  r.id === route.id
                    ? { ...r, candidates: r.candidates.filter((item) => item.id !== cand.id) }
                    : r,
                );
                render();
              });
              rmBtn.setAttribute('data-action', `remove:${route.id}:${cand.id}`);
              return [
                badge(
                  idx === 0
                    ? tr('models.primaryOrder', '#1 Primary')
                    : tr('models.fallbackOrder', '#{{index}} Fallback', { index: idx + 1 }),
                  idx === 0 ? 'pass' : 'secure',
                ),
                mono(cand.id),
                mono(cand.transportProviderId),
                mono(cand.providerSlug ?? cand.providerId),
                mono(cand.upstreamModelId),
                prioInput,
                weightInput,
                el('div', 'dash-actions', upBtn, downBtn, rmBtn),
              ];
            }),
          ),
          unusedMappings.length > 0
            ? el(
                'div',
                'dash-inline-form',
                field(
                  tr('routing.addApprovedCandidate', 'Add approved fallback candidate'),
                  addCandSelect,
                ),
                button(tr('routing.addCandidate', 'Add candidate'), 'inline-switch-btn', () => {
                  const chosen = unusedMappings[Number(addCandSelect.value)];
                  if (!chosen || !draftRoutes) return;
                  const maxPrio = ordered.reduce((m, c) => Math.max(m, c.priority), -10);
                  let candId = `candidate-${ordered.length + 1}`;
                  for (let n = 1; ordered.some((c) => c.id === candId); n++)
                    candId = `candidate-${ordered.length + 1 + n}`;
                  draftRoutes = draftRoutes.map((r) =>
                    r.id === route.id
                      ? {
                          ...r,
                          candidates: [
                            ...r.candidates,
                            {
                              id: candId,
                              transportProviderId: str(chosen.transportProviderId) ?? '',
                              providerId: str(chosen.providerId) ?? '',
                              upstreamModelId: str(chosen.upstreamModelId) ?? '',
                              providerSlug: str(chosen.providerSlug) ?? null,
                              priority: maxPrio + 10,
                            },
                          ],
                        }
                      : r,
                  );
                  render();
                }),
              )
            : null,
        );
      });

      editorBlocks.push(
        panel(
          'dash-editor',
          el(
            'div',
            'dash-provider-head',
            text('h3', 'dash-subhead', tr('routing.editorTitle', 'Route & fallback editor')),
            draftSourceLabel ? badge(draftSourceLabel, 'muted') : null,
            badge(tr('routing.serverBindsCredRef', 'Server binds credentialRef'), 'secure'),
          ),
          text(
            'p',
            'dash-muted',
            tr(
              'routing.editorHint',
              'Lower priority wins (#1 Primary first). Saving creates a complete immutable revision; credential references are bound server-side from the approved registry.',
            ),
          ),
          addRouteBar,
          ...(routeEditors.length > 0
            ? routeEditors
            : [
                emptyState(
                  tr('routing.emptyDraftTitle', 'Empty draft'),
                  tr('routing.emptyDraftDetail', 'Add at least one approved model alias above.'),
                ),
              ]),
          el(
            'div',
            'dash-actions',
            button(
              tr('routing.saveNewRevision', 'Save new revision'),
              'btn-primary btn-compact',
              () => void saveVisualDraft(),
            ),
          ),
        ),
      );
    }

    const area = el('textarea', 'input dash-textarea');
    area.value = createDraft;
    area.setAttribute('rows', '8');
    area.setAttribute('spellcheck', 'false');
    area.addEventListener('input', () => {
      createDraft = area.value;
    });
    const createForm = el(
      'form',
      'dash-form',
      field(
        tr('routing.configJsonLabel', 'Configuration JSON (schemaVersion 1)'),
        area,
        tr(
          'routing.configJsonHint',
          'Validated against the approved registry on the server. Cleared after a successful save.',
        ),
      ),
      text(
        'button',
        'btn-primary btn-compact',
        tr('routing.saveJsonRevision', 'Save JSON revision'),
      ),
    );
    createForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      let configuration: unknown;
      try {
        configuration = JSON.parse(createDraft);
      } catch {
        routingNotice = {
          tone: 'error',
          text: tr('routing.errInvalidJson', 'Configuration is not valid JSON.'),
        };
        render();
        return;
      }
      const result = await mutate('/management/v1/routing-configurations/create', {
        configuration,
      });
      if (result.state === 'idle') return;
      if (result.state === 'ready') {
        createDraft = '';
        const rev = num(obj(result.data)?.revision);
        routingNotice = {
          tone: 'pass',
          text: tr('routing.savedJsonNotice', 'Saved revision {{revision}}. Not published.', {
            revision: rev ?? '?',
          }),
        };
        void loadRevisions();
        if (rev !== undefined) void inspect(rev);
      } else
        routingNotice = {
          tone: 'error',
          text: statusMessage(result.status, tr('subject.routingWrites', 'routing writes')).detail,
        };
      render();
    });

    const target = input('', tr('routing.publishPlaceholder', 'Revision to publish'), 'number');
    target.setAttribute('min', '1');
    const publishForm = el(
      'form',
      'dash-inline-form',
      field(
        tr('routing.publishRevisionLabel', 'Publish revision'),
        target,
        tr('routing.publishCurrentHint', 'Current: {{current}} · generation {{generation}}', {
          current:
            published === null
              ? tr('common.unpublished', 'unpublished')
              : tr('routing.revPill', 'rev {{revision}}', { revision: published }),
          generation,
        }),
      ),
      text('button', 'inline-switch-btn', tr('routing.reviewPublication', 'Review publication')),
    );
    publishForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const revision = Number(target.value);
      if (!Number.isSafeInteger(revision) || revision < 1) {
        routingNotice = {
          tone: 'error',
          text: tr('routing.errPositiveRevision', 'Enter a positive revision number.'),
        };
        render();
        return;
      }
      pendingPublish = { revision, expectedRevision: published, expectedGeneration: generation };
      render();
    });
    const confirm = pendingPublish
      ? panel(
          `dash-confirm${pendingPublish.expectedRevision !== null && pendingPublish.revision < pendingPublish.expectedRevision ? ' is-danger' : ''}`,
          text(
            'p',
            'dash-confirm-text',
            pendingPublish.expectedRevision !== null &&
              pendingPublish.revision < pendingPublish.expectedRevision
              ? tr(
                  'routing.rollbackWarning',
                  'Rollback warning: publication moves from revision {{from}} back to older revision {{to}}.',
                  { from: pendingPublish.expectedRevision, to: pendingPublish.revision },
                )
              : tr(
                  'routing.publishConfirmText',
                  'Publish revision {{revision}} (expected current {{expected}}, generation {{generation}}).',
                  {
                    revision: pendingPublish.revision,
                    expected:
                      pendingPublish.expectedRevision ?? tr('common.unpublished', 'unpublished'),
                    generation: pendingPublish.expectedGeneration,
                  },
                ),
          ),
          el(
            'div',
            'dash-actions',
            button(
              tr('routing.confirmPublication', 'Confirm publication'),
              'btn-primary btn-compact',
              async () => {
                const body = pendingPublish;
                if (!body || busy) return;
                const result = await mutate('/management/v1/routing-configurations/publish', body);
                pendingPublish = undefined;
                if (result.state === 'idle') return;
                routingNotice =
                  result.state === 'ready'
                    ? {
                        tone: 'pass',
                        text: tr(
                          'routing.publishedSuccess',
                          'Published revision {{revision}} at generation {{generation}}. Not activated.',
                          {
                            revision: num(obj(result.data)?.revision) ?? '?',
                            generation: num(obj(result.data)?.generation) ?? '?',
                          },
                        ),
                      }
                    : {
                        tone: 'error',
                        text: statusMessage(
                          result.status,
                          tr('subject.routingPublication', 'routing publication'),
                        ).detail,
                      };
                void loadPublication();
                render();
              },
            ),
            button(tr('common.cancel', 'Cancel'), 'inline-switch-btn', () => {
              pendingPublish = undefined;
              render();
            }),
          ),
        )
      : null;
    return card(
      tr('routing.editorTitle', 'Route & fallback editor'),
      tr('common.tagOptInWrite', 'OPT-IN WRITE'),
      notice(routingNotice),
      toolbar,
      ...editorBlocks,
      showRawJson ? createForm : null,
      publishForm,
      confirm,
    );
  }

  function renderProviders(): DashboardNode[] {
    const caps = session?.capabilities;
    const cards: DashboardNode[] = [];
    const fallbackCatalog: readonly Json[] = [
      {
        kind: 'openai',
        name: 'OpenAI',
        category: 'standard',
        billingTier: 'payg',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: null,
      },
      {
        kind: 'anthropic',
        name: 'Anthropic',
        category: 'standard',
        billingTier: 'payg',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: null,
      },
      {
        kind: 'google',
        name: 'Google AI Studio',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 1500, resetPolicy: 'midnight_pt' },
      },
      {
        kind: 'openrouter',
        name: 'OpenRouter',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 50, resetPolicy: 'midnight_utc' },
      },
      {
        kind: 'groq',
        name: 'Groq',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 1000, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'cerebras',
        name: 'Cerebras',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'TPD', limit: 1000000, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'nvidia',
        name: 'NVIDIA NIM',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPM', limit: 40, resetPolicy: 'rolling_1m' },
      },
      {
        kind: 'mistral',
        name: 'Mistral',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'TPD', limit: 500000, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'cohere',
        name: 'Cohere',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'api_key',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 1000, resetPolicy: 'monthly_utc' },
      },
      {
        kind: 'cloudflare',
        name: 'Cloudflare Workers AI',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'account_id_token',
        keylessAllowed: false,
        requiresAccountId: true,
        defaultQuota: { unit: 'NEURONS_DAY', limit: 10000, resetPolicy: 'midnight_utc' },
      },
      {
        kind: 'huggingface',
        name: 'HuggingFace Router',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'oauth_token',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 300, resetPolicy: 'monthly_utc' },
      },
      {
        kind: 'ollama',
        name: 'Ollama Cloud',
        category: 'free_tier',
        billingTier: 'account',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'account_session',
        keylessAllowed: false,
        defaultQuota: { unit: 'REQ_5H', limit: 100, resetPolicy: 'rolling_5h' },
      },
      {
        kind: 'puter',
        name: 'Puter',
        category: 'account_plan',
        billingTier: 'account',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'account_session',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 500, resetPolicy: 'monthly_utc' },
      },
      {
        kind: 'kilo',
        name: 'Kilo Gateway',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'keyless_or_api_key',
        keylessAllowed: true,
        defaultQuota: { unit: 'RPH', limit: 200, resetPolicy: 'rolling_1h' },
      },
      {
        kind: 'ovh',
        name: 'OVH AI Endpoints',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'keyless_or_api_key',
        keylessAllowed: true,
        defaultQuota: { unit: 'RPD', limit: 120, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'aihorde',
        name: 'AI Horde',
        category: 'free_tier',
        billingTier: 'free',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'keyless_or_api_key',
        keylessAllowed: true,
        defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'opencode',
        name: 'OpenCode Zen',
        category: 'account_plan',
        billingTier: 'account',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'oauth_device',
        keylessAllowed: false,
        defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
      },
      {
        kind: 'codex',
        name: 'Codex Account',
        category: 'account_plan',
        billingTier: 'account',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'oauth_device',
        keylessAllowed: false,
        defaultQuota: { unit: 'REQ_5H', limit: 100, resetPolicy: 'rolling_5h' },
      },
      {
        kind: 'custom',
        name: 'Custom (OpenAI-compatible)',
        category: 'custom',
        billingTier: 'payg',
        defaultOrigin: '',
        signupUrl: '',
        authMechanism: 'keyless_or_api_key',
        keylessAllowed: true,
        defaultQuota: null,
      },
    ];
    const catalogEntries =
      providerCatalog.state === 'ready' && providerCatalog.data.length > 0
        ? providerCatalog.data
        : fallbackCatalog;
    const catalogByKind = new Map<string, Json>();
    for (const entry of catalogEntries) {
      const k = str(entry.kind);
      if (k) catalogByKind.set(k, entry);
    }

    const authModeLabel = (mode: string): string => {
      if (mode === 'oauth_token') return tr('providers.auth.oauth_token', 'OAuth / Access Token');
      if (mode === 'oauth_device')
        return tr('providers.auth.oauth_device', 'OAuth / Device Account');
      if (mode === 'account_session')
        return tr('providers.auth.account_session', 'Account Session Token');
      if (mode === 'account_id_token')
        return tr('providers.auth.account_id_token', 'Account ID + API Token');
      if (mode === 'keyless_or_api_key')
        return tr('providers.auth.keyless_or_api_key', 'Keyless or API Key');
      return tr('providers.auth.api_key', 'API Key');
    };
    const authGuideText = (mode: string): string => {
      if (mode === 'oauth_token')
        return tr(
          'providers.guide.oauth_token',
          'Sign in to the provider portal, create a personal/OAuth access token, and paste it below. Stored write-only encrypted.',
        );
      if (mode === 'oauth_device')
        return tr(
          'providers.guide.oauth_device',
          'Complete sign-in / device authorization in the provider account portal and paste the resulting session token below.',
        );
      if (mode === 'account_session')
        return tr(
          'providers.guide.account_session',
          'Use a dedicated free account session token from the provider dashboard. Stored write-only encrypted and never returned on read.',
        );
      if (mode === 'account_id_token')
        return tr(
          'providers.guide.account_id_token',
          'Enter both your provider Account ID and API Token. Both values are combined and encrypted together inside the envelope store.',
        );
      if (mode === 'keyless_or_api_key')
        return tr(
          'providers.guide.keyless_or_api_key',
          'Works anonymously without an API key, or paste an optional key to raise rate limits.',
        );
      return tr(
        'providers.guide.api_key',
        'Generate an API key in the provider portal and paste it below. Stored write-only encrypted (AES-256-GCM).',
      );
    };
    const resetPolicyLabel = (policy: string): string => {
      if (policy === 'midnight_pt') return tr('providers.reset.midnight_pt', 'Midnight PT');
      if (policy === 'rolling_24h') return tr('providers.reset.rolling_24h', 'Rolling 24h');
      if (policy === 'rolling_5h') return tr('providers.reset.rolling_5h', 'Rolling 5h');
      if (policy === 'rolling_1h') return tr('providers.reset.rolling_1h', 'Rolling 1h');
      if (policy === 'rolling_1m') return tr('providers.reset.rolling_1m', 'Rolling 1m');
      if (policy === 'weekly_utc') return tr('providers.reset.weekly_utc', 'Weekly (UTC)');
      if (policy === 'monthly_utc') return tr('providers.reset.monthly_utc', 'Monthly (UTC)');
      return tr('providers.reset.midnight_utc', 'Midnight UTC');
    };

    const quotaUnitOptions = [
      'RPD',
      'TPD',
      'RPM',
      'TPM',
      'RPH',
      'REQ_5H',
      'TPM_MONTH',
      'NEURONS_DAY',
      'CREDITS',
    ] as const;
    const resetPolicyOptions = [
      'midnight_utc',
      'midnight_pt',
      'rolling_24h',
      'rolling_5h',
      'rolling_1h',
      'rolling_1m',
      'weekly_utc',
      'monthly_utc',
    ] as const;

    const slugifyCustomId = (rawName: string): string => {
      const ascii = rawName
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '');
      const base = ascii ? `custom-${ascii}` : 'custom-provider';
      return base.slice(0, 64).replace(/-+$/u, '') || 'custom-provider';
    };

    const isBlockedIpv4Host = (host: string): boolean => {
      const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
      if (!match) return false;
      const octets = match.slice(1).map(Number);
      if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
      const a = octets[0] ?? 0;
      const b = octets[1] ?? 0;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 192 && b === 0) return true;
      if (a === 198 && (b === 18 || b === 19)) return true;
      if (a >= 224) return true;
      return false;
    };

    const isValidPublicHttpsOrigin = (raw: string): boolean => {
      const val = raw.trim();
      if (!val || val.length > 2048) return false;
      let parsed: URL;
      try {
        parsed = new URL(val);
      } catch {
        return false;
      }
      if (
        parsed.protocol !== 'https:' ||
        parsed.origin !== val ||
        parsed.username !== '' ||
        parsed.password !== ''
      ) {
        return false;
      }
      const rawHost = parsed.hostname.toLowerCase();
      const bareHost =
        rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
      const host = bareHost.replace(/\.+$/u, '');
      if (!host) return false;
      if (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host.endsWith('.local') ||
        host.endsWith('.internal')
      ) {
        return false;
      }
      if (host.includes(':')) {
        if (host === '::' || host === '::1') return false;
        if (
          host.startsWith('fe8') ||
          host.startsWith('fe9') ||
          host.startsWith('fea') ||
          host.startsWith('feb') ||
          host.startsWith('fc') ||
          host.startsWith('fd') ||
          host.startsWith('ff') ||
          host.startsWith('::ffff:')
        ) {
          return false;
        }
        return true;
      }
      if (/^\d+(?:\.\d+)*$/u.test(host)) {
        if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host)) return false;
        return !isBlockedIpv4Host(host);
      }
      return host.includes('.');
    };

    const isValidAcctIdent = (value: string): boolean => /^[A-Za-z0-9_-]{8,64}$/u.test(value);
    const isValidCombinedCred = (value: string): boolean => {
      const idx = value.indexOf(':');
      if (idx <= 0 || idx === value.length - 1) return false;
      const id = value.slice(0, idx);
      const token = value.slice(idx + 1);
      return isValidAcctIdent(id) && token.length > 0 && !/[\s\r\n]/u.test(token);
    };

    if (!caps?.providerAccounts) {
      cards.push(
        card(
          tr('providers.title', 'Provider accounts & encrypted credentials'),
          tr('common.tagNotConfigured', 'NOT CONFIGURED'),
          emptyState(
            tr('common.unavailable', 'Unavailable'),
            tr(
              'providers.notConfiguredDetail',
              'Encrypted credential custody is not wired on this runtime. Provider account writes and write-only key storage remain disabled until a reviewed encrypted-storage custody port is configured.',
            ),
          ),
        ),
      );
    } else {
      const allAccounts = providerAccounts.state === 'ready' ? providerAccounts.data : [];
      const connectedByKind = new Map<string, number>();
      for (const acct of allAccounts) {
        const k = str(acct.providerKind) ?? '';
        connectedByKind.set(k, (connectedByKind.get(k) ?? 0) + 1);
      }

      const openCustomModal = () => {
        providerDraftKind = 'custom';
        providerDraftOrigin = '';
        providerDraftAccountId = '';
        providerDraftAccountIdManual = false;
        providerDraftLabel = '';
        providerDraftAccountIdentifier = '';
        providerDraftKeyless = false;
        providerDraftQuotaLimit = '';
        providerDraftQuotaUnit = 'RPD';
        providerDraftQuotaReset = 'midnight_utc';
        providerModalNotice = undefined;
        providerModal = 'custom';
        render();
      };

      const selectCatalogProvider = (entry: Json) => {
        const kind = str(entry.kind) ?? 'openai';
        if (kind === 'custom') {
          openCustomModal();
          return;
        }
        const dq = obj(entry.defaultQuota);
        providerDraftKind = kind;
        providerDraftOrigin = str(entry.defaultOrigin) ?? '';
        providerDraftAccountId = `acct-${kind}-01`;
        providerDraftAccountIdManual = true;
        providerDraftLabel = str(entry.name) ?? kind;
        providerDraftAccountIdentifier = '';
        providerDraftKeyless = entry.keylessAllowed === true;
        providerDraftQuotaLimit = dq && num(dq.limit) !== undefined ? String(num(dq.limit)) : '';
        providerDraftQuotaUnit = str(dq?.unit) ?? 'RPD';
        providerDraftQuotaReset = str(dq?.resetPolicy) ?? 'midnight_utc';
        providerModalNotice = undefined;
        providerModal = 'catalog-connect';
        render();
      };

      const openInlineSettings = (acct: Json, focus: 'general' | 'rotate') => {
        const accountId = str(acct.accountId) ?? '';
        if (
          settingsAccountId === accountId &&
          settingsFocusSection === focus &&
          focus === 'general'
        ) {
          settingsAccountId = undefined;
          settingsDraft = undefined;
          deletingAccountId = undefined;
          render();
          return;
        }
        settingsAccountId = accountId;
        settingsFocusSection = focus;
        deletingAccountId = undefined;
        const preserveExistingDraft = settingsDraft?.accountId === accountId;
        if (!preserveExistingDraft) {
          settingsDraft = {
            accountId,
            label: str(acct.label) ?? '',
            enabled: acct.enabled === true,
            origin: str(acct.origin) ?? '',
            quotaLimit: num(acct.quotaLimit) !== undefined ? String(num(acct.quotaLimit)) : '',
            quotaUnit: str(acct.quotaUnit) ?? 'RPD',
            quotaReset: str(acct.quotaResetPolicy) ?? 'midnight_utc',
            rotateKeyless:
              acct.credentialConfigured !== true &&
              str(acct.authMechanism) === 'keyless_or_api_key',
            rotateAccountIdentifier: '',
          };
        }
        providerNotice = undefined;
        render();
      };

      const accountsBody: Child[] = [notice(providerNotice)];

      if (providerAccounts.state === 'loading' || providerAccounts.state === 'idle') {
        accountsBody.push(loadingState());
      } else if (providerAccounts.state === 'error') {
        accountsBody.push(
          errorState(providerAccounts.status, tr('subject.providerAccounts', 'provider accounts')),
        );
      } else if (providerAccounts.state === 'ready') {
        const counts = {
          all: allAccounts.length,
          enabled: allAccounts.filter((a) => a.enabled === true).length,
          disabled: allAccounts.filter((a) => a.enabled !== true).length,
          custom: allAccounts.filter((a) => str(a.providerKind) === 'custom').length,
        };

        const searchInput = input(
          providerFilter.search,
          tr('providers.searchPlaceholder', 'Search by name, kind, account ID, or origin…'),
          'search',
        );
        searchInput.setAttribute('class', 'input prov-search-input');
        searchInput.setAttribute('data-field', 'pa-list-search');

        const filterPill = (tab: 'all' | 'enabled' | 'disabled' | 'custom', label: string) => {
          const btn = button(label, '', () => {
            providerFilter = { ...providerFilter, tab };
            render();
          });
          btn.setAttribute('data-provider-tab', tab);
          btn.setAttribute('aria-pressed', providerFilter.tab === tab ? 'true' : 'false');
          return btn;
        };

        const filterSeg = el(
          'div',
          'dash-seg',
          filterPill('all', tr('providers.filterAll', 'All ({{count}})', { count: counts.all })),
          filterPill(
            'enabled',
            tr('providers.filterEnabled', 'Enabled ({{count}})', { count: counts.enabled }),
          ),
          filterPill(
            'disabled',
            tr('providers.filterDisabled', 'Disabled ({{count}})', { count: counts.disabled }),
          ),
          filterPill(
            'custom',
            tr('providers.filterCustom', 'Custom ({{count}})', { count: counts.custom }),
          ),
        );

        const addProviderBtn = button(
          tr('providers.addProviderCta', '+ Add Provider'),
          'btn-primary btn-compact',
          () => {
            providerModalNotice = undefined;
            providerModal = 'catalog';
            render();
          },
        );
        addProviderBtn.setAttribute('data-action', 'pa-open-catalog');

        const addCustomBtn = button(
          tr('providers.addCustomCta', '+ Custom Provider'),
          'btn-secondary btn-compact',
          () => openCustomModal(),
        );
        addCustomBtn.setAttribute('data-action', 'pa-open-custom');

        const refreshBtn = button(
          tr('providers.refreshAccounts', 'Refresh accounts'),
          'inline-switch-btn',
          () => void loadProviderAccounts(),
        );
        refreshBtn.setAttribute('data-action', 'pa-refresh');

        const showingLabel = text('span', 'dash-muted mono', '');
        const listContainer = el('div', 'prov-list-container');

        const renderFilteredList = () => {
          const q = providerFilter.search.trim().toLowerCase();
          const filtered = allAccounts.filter((acct) => {
            if (providerFilter.tab === 'enabled' && acct.enabled !== true) return false;
            if (providerFilter.tab === 'disabled' && acct.enabled === true) return false;
            if (providerFilter.tab === 'custom' && str(acct.providerKind) !== 'custom')
              return false;
            if (!q) return true;
            const kind = str(acct.providerKind) ?? '';
            const catalogName = str(catalogByKind.get(kind)?.name) ?? '';
            return (
              (str(acct.accountId) ?? '').toLowerCase().includes(q) ||
              (str(acct.label) ?? '').toLowerCase().includes(q) ||
              kind.toLowerCase().includes(q) ||
              catalogName.toLowerCase().includes(q) ||
              (str(acct.origin) ?? '').toLowerCase().includes(q)
            );
          });

          showingLabel.textContent = tr(
            'providers.showingCount',
            '{{filtered}} of {{total}} accounts',
            {
              filtered: filtered.length,
              total: allAccounts.length,
            },
          );

          if (filtered.length === 0) {
            listContainer.replaceChildren(
              emptyState(
                tr('common.empty', 'Empty'),
                allAccounts.length === 0
                  ? tr(
                      'providers.emptyNoneRegistered',
                      'No provider accounts have been registered yet.',
                    )
                  : tr('providers.emptyNoMatch', 'No provider accounts match the current filters.'),
              ),
            );
            return;
          }

          const headRow = el(
            'tr',
            undefined,
            text('th', undefined, tr('providers.colProvider', 'Provider')),
            text('th', undefined, tr('providers.colType', 'Type')),
            text('th', undefined, tr('providers.colKeyStatus', 'Key status')),
            text('th', undefined, tr('providers.colQuotaCap', 'Quota cap')),
            text('th', undefined, tr('providers.colEnabled', 'Enabled')),
            text('th', undefined, tr('providers.colActions', 'Actions')),
          );
          const tbody = el('tbody');

          for (const acct of filtered) {
            const accountId = str(acct.accountId) ?? '';
            const providerKind = str(acct.providerKind) ?? '';
            const labelVal = str(acct.label) ?? accountId;
            const originVal = str(acct.origin) ?? '';
            const enabled = acct.enabled === true;
            const configured = acct.credentialConfigured === true;
            const keyVer = str(acct.credentialKeyVersion);
            const authMode = str(acct.authMechanism) ?? 'api_key';
            const billingTier = str(acct.billingTier) ?? 'payg';
            const quotaLimit = num(acct.quotaLimit);
            const quotaUnit = str(acct.quotaUnit) ?? 'RPD';
            const cooldownUntil = num(acct.cooldownUntilMs);
            const inCooldown = cooldownUntil !== undefined && cooldownUntil > env.now();
            const catEntry = catalogByKind.get(providerKind);
            const catalogName = str(catEntry?.name) ?? providerKind;
            const isCustom = providerKind === 'custom';
            const isKeyless = !configured && authMode === 'keyless_or_api_key';

            const typeBadge = isCustom
              ? badge(tr('providers.typeBadgeCustom', 'Custom'), 'vio')
              : isKeyless
                ? badge(tr('providers.typeBadgeKeyless', 'Keyless'), 'muted')
                : billingTier === 'free' || billingTier === 'account'
                  ? badge(tr('providers.typeBadgeFree', 'Free'), 'secure')
                  : badge(tr('providers.typeBadgePayg', 'Pay-as-you-go'), 'muted');

            const keyStatusBadge = configured
              ? badge(
                  tr('providers.encryptedBadge', 'Encrypted · {{version}}', {
                    version: keyVer ?? tr('providers.configuredLower', 'configured'),
                  }),
                  'pass',
                )
              : isKeyless
                ? badge(tr('providers.keylessBadge', 'Keyless'), 'muted')
                : badge(tr('providers.unconfigured', 'Unconfigured'), 'dashed');

            const switchThumb = el('span', 'prov-switch-thumb');
            const toggleBtn = el('button', 'prov-switch', switchThumb);
            toggleBtn.setAttribute('type', 'button');
            toggleBtn.setAttribute('role', 'switch');
            toggleBtn.setAttribute('aria-checked', enabled ? 'true' : 'false');
            toggleBtn.setAttribute(
              'aria-label',
              tr('providers.toggleEnabledAria', 'Toggle {{accountId}} enabled state', {
                accountId,
              }),
            );
            toggleBtn.setAttribute('data-action', `pa-toggle:${accountId}`);
            toggleBtn.addEventListener('click', async (event) => {
              event.preventDefault();
              const res = await mutate('/management/v1/provider-accounts/write', {
                action: 'set-enabled',
                accountId,
                enabled: !enabled,
              });
              if (res.state === 'idle') return;
              providerNotice =
                res.state === 'ready'
                  ? {
                      tone: 'pass',
                      text: tr('providers.toggledNotice', '{{accountId}} {{state}}.', {
                        accountId,
                        state: !enabled
                          ? tr('common.enabled', 'enabled')
                          : tr('common.disabled', 'disabled'),
                      }),
                    }
                  : {
                      tone: 'error',
                      text: statusMessage(
                        res.status,
                        tr('subject.providerAccountUpdate', 'provider account update'),
                      ).detail,
                    };
              void loadProviderAccounts();
            });

            const settingsBtn = button(
              tr('providers.settingsAction', 'Settings'),
              'inline-switch-btn',
              () => openInlineSettings(acct, 'general'),
            );
            settingsBtn.setAttribute('data-action', `pa-settings:${accountId}`);
            settingsBtn.setAttribute(
              'aria-expanded',
              settingsAccountId === accountId ? 'true' : 'false',
            );

            const rotateBtn = button(
              tr('providers.rotateKey', 'Rotate key'),
              'inline-switch-btn',
              () => openInlineSettings(acct, 'rotate'),
            );
            rotateBtn.setAttribute('data-action', `pa-rotate:${accountId}`);

            const deleteBtn = button(
              tr('providers.deleteAction', 'Delete'),
              'inline-switch-btn is-danger',
              () => {
                deletingAccountId = deletingAccountId === accountId ? undefined : accountId;
                providerNotice = undefined;
                render();
              },
            );
            deleteBtn.setAttribute('data-action', `pa-delete:${accountId}`);

            const quotaChildren: Child[] = [
              quotaLimit !== undefined
                ? mono(`${integer(quotaLimit)} ${quotaUnit}`)
                : text('span', 'dash-muted', tr('providers.unlimitedLabel', 'Unlimited')),
            ];
            if (inCooldown) {
              quotaChildren.push(badge(tr('providers.cooldownActive', 'In cooldown'), 'error'));
              const clearCdBtn = button(
                tr('providers.clearCooldown', 'Clear cooldown'),
                'inline-switch-btn',
                async () => {
                  const res = await mutate('/management/v1/provider-accounts/write', {
                    action: 'set-cooldown',
                    accountId,
                    cooldownUntilMs: null,
                  });
                  if (res.state === 'idle') return;
                  providerNotice =
                    res.state === 'ready'
                      ? {
                          tone: 'pass',
                          text: tr(
                            'providers.cooldownClearedNotice',
                            'Cleared cooldown for {{accountId}}.',
                            { accountId },
                          ),
                        }
                      : {
                          tone: 'error',
                          text: statusMessage(
                            res.status,
                            tr('subject.providerAccountUpdate', 'provider account update'),
                          ).detail,
                        };
                  void loadProviderAccounts();
                },
              );
              clearCdBtn.setAttribute('data-action', `pa-clear-cooldown:${accountId}`);
              quotaChildren.push(clearCdBtn);
            }

            const primaryTitleChildren: Child[] = [text('span', undefined, labelVal)];
            if (catalogName && catalogName.toLowerCase() !== labelVal.toLowerCase()) {
              primaryTitleChildren.push(text('span', 'dash-muted', catalogName));
            }
            const subLine = isCustom && originVal ? `${accountId} · ${originVal}` : accountId;

            const row = el(
              'tr',
              undefined,
              el(
                'td',
                undefined,
                el(
                  'div',
                  'prov-primary-cell',
                  el('div', 'prov-primary-title', ...primaryTitleChildren),
                  text('span', 'prov-primary-sub', subLine),
                ),
              ),
              el('td', undefined, typeBadge),
              el('td', undefined, keyStatusBadge),
              el('td', undefined, el('div', 'dash-actions', ...quotaChildren)),
              el(
                'td',
                undefined,
                el(
                  'div',
                  'prov-switch-wrap',
                  toggleBtn,
                  text(
                    'span',
                    'prov-switch-label',
                    enabled ? tr('common.enabled', 'Enabled') : tr('common.disabled', 'Disabled'),
                  ),
                ),
              ),
              el('td', undefined, el('div', 'dash-actions', settingsBtn, rotateBtn, deleteBtn)),
            );
            row.setAttribute('data-account-row', accountId);
            tbody.append(row);

            // Inline Delete confirmation row (when triggered directly from list row)
            if (deletingAccountId === accountId && settingsAccountId !== accountId) {
              const confirmDelBtn = button(
                tr('providers.confirmDelete', 'Confirm delete'),
                'btn-danger btn-compact',
                async () => {
                  const res = await mutate('/management/v1/provider-accounts/write', {
                    action: 'delete',
                    accountId,
                  });
                  deletingAccountId = undefined;
                  if (res.state === 'idle') return;
                  providerNotice =
                    res.state === 'ready'
                      ? {
                          tone: 'pass',
                          text: tr(
                            'providers.deletedNotice',
                            'Deleted provider account {{accountId}}.',
                            { accountId },
                          ),
                        }
                      : {
                          tone: 'error',
                          text: statusMessage(
                            res.status,
                            tr('subject.accountUpdate', 'account update'),
                          ).detail,
                        };
                  void loadProviderAccounts();
                },
              );
              confirmDelBtn.setAttribute('data-action', `pa-delete-confirm:${accountId}`);
              const cancelDelBtn = button(
                tr('common.cancel', 'Cancel'),
                'inline-switch-btn',
                () => {
                  deletingAccountId = undefined;
                  render();
                },
              );
              const delTd = el(
                'td',
                undefined,
                el(
                  'div',
                  'prov-settings-panel',
                  el(
                    'div',
                    'prov-delete-bar is-confirming',
                    text(
                      'span',
                      undefined,
                      tr(
                        'providers.deleteConfirmCopy',
                        'Delete {{accountId}} and permanently remove its encrypted credential?',
                        { accountId },
                      ),
                    ),
                    el('div', 'dash-actions', confirmDelBtn, cancelDelBtn),
                  ),
                ),
              );
              delTd.setAttribute('colspan', '6');
              tbody.append(el('tr', 'prov-settings-row', delTd));
            }

            // Inline Expandable Settings Panel directly beneath this row
            if (settingsAccountId === accountId) {
              const draft =
                settingsDraft && settingsDraft.accountId === accountId
                  ? settingsDraft
                  : {
                      accountId,
                      label: labelVal,
                      enabled,
                      origin: originVal,
                      quotaLimit: quotaLimit !== undefined ? String(quotaLimit) : '',
                      quotaUnit,
                      quotaReset: str(acct.quotaResetPolicy) ?? 'midnight_utc',
                      rotateKeyless: isKeyless,
                      rotateAccountIdentifier: '',
                    };
              settingsDraft = draft;

              const editLabelInput = input(
                draft.label,
                tr('providers.displayLabelPlaceholder', 'Display label'),
              );
              editLabelInput.setAttribute('data-field', 'pa-edit-label');
              editLabelInput.addEventListener('input', () => {
                draft.label = editLabelInput.value;
              });

              const editEnabledCheck = el('input');
              editEnabledCheck.type = 'checkbox';
              editEnabledCheck.setAttribute('data-field', 'pa-edit-enabled');
              if (draft.enabled) editEnabledCheck.setAttribute('checked', 'checked');
              editEnabledCheck.addEventListener('change', () => {
                draft.enabled = !draft.enabled;
              });

              const editOriginInput = input(
                draft.origin,
                tr('providers.customOriginPlaceholder', 'Exact public HTTPS origin (no path)'),
              );
              editOriginInput.setAttribute('data-field', 'pa-edit-origin');
              editOriginInput.addEventListener('input', () => {
                draft.origin = editOriginInput.value;
              });

              const editQuotaLimitInput = input(
                draft.quotaLimit,
                tr('providers.quotaLimitPlaceholder', 'e.g. 1000'),
              );
              editQuotaLimitInput.setAttribute('data-field', 'pa-edit-quota-limit');
              editQuotaLimitInput.addEventListener('input', () => {
                draft.quotaLimit = editQuotaLimitInput.value;
              });

              const editQuotaUnitSelect = el('select', 'input');
              editQuotaUnitSelect.setAttribute('data-field', 'pa-edit-quota-unit');
              for (const u of quotaUnitOptions) {
                const opt = text('option', undefined, u);
                opt.setAttribute('value', u);
                editQuotaUnitSelect.append(opt);
              }
              editQuotaUnitSelect.value = draft.quotaUnit;
              editQuotaUnitSelect.addEventListener('change', () => {
                draft.quotaUnit = editQuotaUnitSelect.value;
              });

              const editQuotaResetSelect = el('select', 'input');
              editQuotaResetSelect.setAttribute('data-field', 'pa-edit-quota-reset');
              for (const rp of resetPolicyOptions) {
                const opt = text('option', undefined, resetPolicyLabel(rp));
                opt.setAttribute('value', rp);
                editQuotaResetSelect.append(opt);
              }
              editQuotaResetSelect.value = draft.quotaReset;
              editQuotaResetSelect.addEventListener('change', () => {
                draft.quotaReset = editQuotaResetSelect.value;
              });

              const clearQuotaBtn = button(
                tr('providers.clearToUnlimited', 'Clear to Unlimited'),
                'inline-switch-btn',
                () => {
                  draft.quotaLimit = '';
                  editQuotaLimitInput.value = '';
                },
              );
              clearQuotaBtn.setAttribute('data-action', 'pa-clear-quota');

              const generalForm = el(
                'form',
                settingsFocusSection === 'general'
                  ? 'prov-settings-section is-focused'
                  : 'prov-settings-section',
                text(
                  'h4',
                  'prov-section-heading',
                  tr('providers.settingsGeneralSection', 'General, origin & quota'),
                ),
                field(tr('providers.colLabel', 'Label'), editLabelInput),
                el(
                  'label',
                  'dash-actions',
                  editEnabledCheck,
                  text('span', undefined, tr('providers.enabledToggleLabel', 'Account enabled')),
                ),
                isCustom
                  ? field(
                      tr('providers.customOriginLabel', 'Public HTTPS Base URL / Origin'),
                      editOriginInput,
                      tr(
                        'providers.customOriginHint',
                        'Public HTTPS origin only (no path). Loopback, private IPs, and non-HTTPS URLs are blocked.',
                      ),
                    )
                  : el(
                      'div',
                      'field',
                      text(
                        'span',
                        'field-label',
                        tr('providers.pinnedOriginReadonly', 'Pinned canonical origin'),
                      ),
                      text('div', 'prov-readonly-box', originVal),
                    ),
                el(
                  'div',
                  'prov-quota-row',
                  field(
                    tr('providers.quotaLimitLabel', 'Quota limit (blank = unlimited)'),
                    editQuotaLimitInput,
                  ),
                  field(tr('providers.quotaUnitLabel', 'Quota unit'), editQuotaUnitSelect),
                  field(tr('providers.quotaResetLabel', 'Reset policy'), editQuotaResetSelect),
                ),
                el(
                  'div',
                  'dash-actions',
                  text(
                    'button',
                    'btn-primary btn-compact',
                    tr('providers.saveSettings', 'Save settings'),
                  ),
                  clearQuotaBtn,
                ),
              );
              generalForm.setAttribute('data-form', 'pa-settings-update');
              generalForm.addEventListener('submit', async (event) => {
                event.preventDefault();
                const nextLabel = editLabelInput.value.trim();
                if (!nextLabel) {
                  providerNotice = {
                    tone: 'error',
                    text: tr('providers.errEmptyLabel', 'Enter a non-empty label.'),
                  };
                  render();
                  return;
                }
                const payload: Record<string, unknown> = {
                  action: 'update',
                  accountId,
                  label: nextLabel,
                  enabled: draft.enabled,
                };
                if (isCustom) {
                  const nextOrigin = editOriginInput.value.trim();
                  if (!isValidPublicHttpsOrigin(nextOrigin)) {
                    providerNotice = {
                      tone: 'error',
                      text: tr(
                        'providers.errInvalidPublicOrigin',
                        'Enter a valid public HTTPS origin (loopback, private IP, localhost, and non-HTTPS URLs are blocked).',
                      ),
                    };
                    render();
                    return;
                  }
                  payload.origin = nextOrigin;
                }
                const rawLim = editQuotaLimitInput.value.trim();
                if (rawLim === '') {
                  payload.quotaLimit = null;
                  payload.quotaUnit = null;
                  payload.quotaResetPolicy = null;
                } else {
                  const parsedLim = /^[1-9][0-9]*$/u.test(rawLim) ? Number(rawLim) : Number.NaN;
                  if (!Number.isSafeInteger(parsedLim) || parsedLim <= 0) {
                    providerNotice = {
                      tone: 'error',
                      text: tr(
                        'providers.errInvalidQuotaLimit',
                        'Quota limit must be a positive whole number or left blank for unlimited.',
                      ),
                    };
                    render();
                    return;
                  }
                  payload.quotaLimit = parsedLim;
                  payload.quotaUnit = editQuotaUnitSelect.value;
                  payload.quotaResetPolicy = editQuotaResetSelect.value;
                }
                const res = await mutate('/management/v1/provider-accounts/write', payload);
                if (res.state === 'idle') return;
                if (res.state === 'ready') {
                  settingsAccountId = undefined;
                  settingsDraft = undefined;
                  providerNotice = {
                    tone: 'pass',
                    text: tr(
                      'providers.updatedMetadataNotice',
                      'Updated metadata for {{accountId}}.',
                      { accountId },
                    ),
                  };
                  void loadProviderAccounts();
                } else {
                  providerNotice = {
                    tone: 'error',
                    text: statusMessage(res.status, tr('subject.accountUpdate', 'account update'))
                      .detail,
                  };
                  render();
                }
              });

              const rotateNeedsAccountId = catEntry?.requiresAccountId === true;
              const rotateAllowsKeyless = catEntry?.keylessAllowed === true;
              const rotateAcctIdentInput = input(
                draft.rotateAccountIdentifier,
                tr('providers.accountIdentifierPlaceholder', 'e.g. Cloudflare 32-char account ID'),
              );
              rotateAcctIdentInput.setAttribute('data-field', 'pa-rotate-account-identifier');
              rotateAcctIdentInput.addEventListener('input', () => {
                draft.rotateAccountIdentifier = rotateAcctIdentInput.value;
              });

              const rotateKeylessCheck = el('input');
              rotateKeylessCheck.type = 'checkbox';
              rotateKeylessCheck.setAttribute('data-field', 'pa-rotate-keyless');
              if (draft.rotateKeyless) rotateKeylessCheck.setAttribute('checked', 'checked');
              rotateKeylessCheck.addEventListener('change', () => {
                draft.rotateKeyless = !draft.rotateKeyless;
              });

              const secretInput = input(
                '',
                tr('providers.rotatePlaceholder', 'Paste replacement provider API key'),
                'password',
              );
              secretInput.setAttribute('data-field', 'pa-rotate-secret');

              const rotateForm = el(
                'form',
                settingsFocusSection === 'rotate'
                  ? 'prov-settings-section is-focused'
                  : 'prov-settings-section',
                text(
                  'h4',
                  'prov-section-heading',
                  tr('providers.settingsCredentialSection', 'Credential rotation (write-only)'),
                ),
                text(
                  'p',
                  'dash-muted',
                  tr(
                    'providers.rotateConfirmCopy',
                    'Rotate write-only encrypted credential for {{accountId}}. The submitted key is encrypted server-side and never displayed again.',
                    { accountId },
                  ),
                ),
                ...(rotateNeedsAccountId
                  ? [
                      field(
                        tr(
                          'providers.rotateAccountIdentifierLabel',
                          'Provider Account ID (required for rotation)',
                        ),
                        rotateAcctIdentInput,
                      ),
                    ]
                  : []),
                ...(rotateAllowsKeyless
                  ? [
                      el(
                        'label',
                        'dash-actions',
                        rotateKeylessCheck,
                        text(
                          'span',
                          undefined,
                          tr(
                            'providers.switchToKeylessLabel',
                            'Switch to keyless mode (no API key)',
                          ),
                        ),
                      ),
                    ]
                  : []),
                field(
                  tr('providers.rotateFieldLabel', 'New provider API key (write-only)'),
                  secretInput,
                ),
                el(
                  'div',
                  'dash-actions',
                  text(
                    'button',
                    'btn-primary btn-compact',
                    tr('providers.confirmKeyRotation', 'Confirm key rotation'),
                  ),
                ),
              );
              rotateForm.setAttribute('data-form', 'pa-rotate');
              rotateForm.addEventListener('submit', async (event) => {
                event.preventDefault();
                const credential = secretInput.value;
                const rotateAcctIdent = rotateAcctIdentInput.value.trim();
                const isKeylessRotate = rotateAllowsKeyless && draft.rotateKeyless && !credential;
                secretInput.value = '';
                if (!isKeylessRotate && !credential) {
                  providerNotice = {
                    tone: 'error',
                    text: tr('providers.errEmptyKey', 'Enter a non-empty provider key.'),
                  };
                  render();
                  return;
                }
                if (
                  rotateNeedsAccountId &&
                  !(
                    (rotateAcctIdent !== '' && isValidAcctIdent(rotateAcctIdent)) ||
                    (rotateAcctIdent === '' && isValidCombinedCred(credential))
                  )
                ) {
                  providerNotice = {
                    tone: 'error',
                    text: tr(
                      'providers.errAccountIdentifierRequired',
                      'Enter both the provider Account ID and API token.',
                    ),
                  };
                  render();
                  return;
                }
                const rotatePayload: Record<string, unknown> = {
                  action: 'rotate-credential',
                  accountId,
                  ...(isKeylessRotate ? { keyless: true } : { credential }),
                };
                if (rotateAcctIdent) {
                  rotatePayload.accountIdentifier = rotateAcctIdent;
                }
                const res = await mutate('/management/v1/provider-accounts/write', rotatePayload);
                if (res.state === 'idle') return;
                const updatedVer = str(
                  obj(obj(res.state === 'ready' ? res.data : undefined)?.account)
                    ?.credentialKeyVersion,
                );
                if (res.state === 'ready') {
                  settingsAccountId = undefined;
                  settingsDraft = undefined;
                  providerNotice = {
                    tone: 'pass',
                    text: tr(
                      'providers.rotatedNotice',
                      'Rotated encrypted credential for {{accountId}} ({{version}}). Key value withheld.',
                      {
                        accountId,
                        version: updatedVer ?? tr('providers.updatedLower', 'updated'),
                      },
                    ),
                  };
                  void loadProviderAccounts();
                } else {
                  providerNotice = {
                    tone: 'error',
                    text: statusMessage(
                      res.status,
                      tr('subject.credentialRotation', 'credential rotation'),
                    ).detail,
                  };
                  render();
                }
              });

              const closeSettingsBtn = button(
                tr('providers.closeSettings', 'Close'),
                'inline-switch-btn',
                () => {
                  settingsAccountId = undefined;
                  settingsDraft = undefined;
                  deletingAccountId = undefined;
                  render();
                },
              );

              const inlineDeleteBar =
                deletingAccountId === accountId
                  ? el(
                      'div',
                      'prov-delete-bar is-confirming',
                      text(
                        'span',
                        undefined,
                        tr(
                          'providers.deleteConfirmCopy',
                          'Delete {{accountId}} and permanently remove its encrypted credential?',
                          { accountId },
                        ),
                      ),
                      el(
                        'div',
                        'dash-actions',
                        (() => {
                          const cBtn = button(
                            tr('providers.confirmDelete', 'Confirm delete'),
                            'btn-danger btn-compact',
                            async () => {
                              const res = await mutate('/management/v1/provider-accounts/write', {
                                action: 'delete',
                                accountId,
                              });
                              deletingAccountId = undefined;
                              settingsAccountId = undefined;
                              settingsDraft = undefined;
                              if (res.state === 'idle') return;
                              providerNotice =
                                res.state === 'ready'
                                  ? {
                                      tone: 'pass',
                                      text: tr(
                                        'providers.deletedNotice',
                                        'Deleted provider account {{accountId}}.',
                                        { accountId },
                                      ),
                                    }
                                  : {
                                      tone: 'error',
                                      text: statusMessage(
                                        res.status,
                                        tr('subject.accountUpdate', 'account update'),
                                      ).detail,
                                    };
                              void loadProviderAccounts();
                            },
                          );
                          cBtn.setAttribute('data-action', `pa-delete-confirm:${accountId}`);
                          return cBtn;
                        })(),
                        button(tr('common.cancel', 'Cancel'), 'inline-switch-btn', () => {
                          deletingAccountId = undefined;
                          render();
                        }),
                      ),
                    )
                  : el(
                      'div',
                      'prov-delete-bar',
                      text('span', 'dash-muted mono', `${accountId} · ${providerKind}`),
                      button(
                        tr('providers.deleteAction', 'Delete'),
                        'inline-switch-btn is-danger',
                        () => {
                          deletingAccountId = accountId;
                          render();
                        },
                      ),
                    );

              const settingsTd = el(
                'td',
                undefined,
                el(
                  'div',
                  'prov-settings-panel',
                  el(
                    'div',
                    'prov-settings-head',
                    text(
                      'h3',
                      'prov-settings-title',
                      tr('providers.settingsTitle', 'Settings · {{accountId}}', { accountId }),
                    ),
                    closeSettingsBtn,
                  ),
                  el('div', 'prov-settings-grid', generalForm, rotateForm),
                  inlineDeleteBar,
                ),
              );
              settingsTd.setAttribute('colspan', '6');
              const settingsTr = el('tr', 'prov-settings-row', settingsTd);
              settingsTr.setAttribute('data-settings-panel', accountId);
              tbody.append(settingsTr);
            }
          }

          listContainer.replaceChildren(
            el(
              'div',
              'dash-table-wrap',
              el('table', 'dash-table', el('thead', undefined, headRow), tbody),
            ),
          );
        };

        searchInput.addEventListener('input', () => {
          providerFilter = { ...providerFilter, search: searchInput.value };
          renderFilteredList();
        });

        renderFilteredList();

        accountsBody.push(
          el(
            'div',
            'prov-toolbar',
            el('div', 'prov-toolbar-left', searchInput, filterSeg),
            el('div', 'prov-toolbar-actions', addProviderBtn, addCustomBtn),
          ),
          el('div', 'prov-toolbar-meta', showingLabel, refreshBtn),
          listContainer,
        );
      }

      cards.push(
        card(
          tr('providers.title', 'Provider accounts & encrypted credentials'),
          tr('common.tagWriteOnlyCustody', 'WRITE-ONLY CUSTODY'),
          ...accountsBody,
        ),
      );

      // Modal overlays (only rendered when explicitly opened via + Add Provider or + Custom Provider)
      const closeModal = () => {
        providerModal = 'closed';
        providerModalNotice = undefined;
        render();
      };

      if (providerModal === 'catalog') {
        const catCounts = {
          all: catalogEntries.length,
          free_tier: catalogEntries.filter((e) => str(e.category) === 'free_tier').length,
          account_plan: catalogEntries.filter(
            (e) =>
              str(e.category) === 'account_plan' ||
              str(e.authMechanism) === 'oauth_token' ||
              str(e.authMechanism) === 'oauth_device' ||
              str(e.authMechanism) === 'account_session',
          ).length,
          standard: catalogEntries.filter(
            (e) => str(e.category) === 'standard' || str(e.category) === 'custom',
          ).length,
        };
        const catFilterBtn = (
          val: 'all' | 'free_tier' | 'account_plan' | 'standard',
          label: string,
        ) => {
          const b = button(label, '', () => {
            providerCatalogFilter = val;
            render();
          });
          b.setAttribute('data-catalog-filter', val);
          b.setAttribute('aria-pressed', providerCatalogFilter === val ? 'true' : 'false');
          return b;
        };
        const catSeg = el(
          'div',
          'dash-seg',
          catFilterBtn(
            'all',
            tr('providers.catalogFilterAll', 'All ({{count}})', { count: catCounts.all }),
          ),
          catFilterBtn(
            'free_tier',
            tr('providers.catalogFilterFree', 'Free tier ({{count}})', {
              count: catCounts.free_tier,
            }),
          ),
          catFilterBtn(
            'account_plan',
            tr('providers.catalogFilterAccount', 'Account / OAuth ({{count}})', {
              count: catCounts.account_plan,
            }),
          ),
          catFilterBtn(
            'standard',
            tr('providers.catalogFilterStandard', 'Standard API ({{count}})', {
              count: catCounts.standard,
            }),
          ),
        );
        const catSearchInput = input(
          providerCatalogSearch,
          tr('providers.catalogSearchPlaceholder', 'Filter catalog by provider name or auth mode…'),
          'search',
        );
        catSearchInput.setAttribute('data-field', 'pa-catalog-search');
        const catalogGridWrap = el('div', 'prov-modal-catalog-list');

        const renderCatalogItems = () => {
          const cq = providerCatalogSearch.trim().toLowerCase();
          const visibleCatalog = catalogEntries.filter((e) => {
            const cat = str(e.category) ?? '';
            const auth = str(e.authMechanism) ?? 'api_key';
            if (providerCatalogFilter === 'free_tier' && cat !== 'free_tier') return false;
            if (
              providerCatalogFilter === 'account_plan' &&
              cat !== 'account_plan' &&
              auth !== 'oauth_token' &&
              auth !== 'oauth_device' &&
              auth !== 'account_session'
            ) {
              return false;
            }
            if (providerCatalogFilter === 'standard' && cat !== 'standard' && cat !== 'custom') {
              return false;
            }
            if (
              cq &&
              !(str(e.name) ?? '').toLowerCase().includes(cq) &&
              !(str(e.kind) ?? '').toLowerCase().includes(cq) &&
              !auth.toLowerCase().includes(cq) &&
              !(str(e.defaultOrigin) ?? '').toLowerCase().includes(cq)
            ) {
              return false;
            }
            return true;
          });

          catalogGridWrap.replaceChildren(
            ...visibleCatalog.map((entry) => {
              const kind = str(entry.kind) ?? '';
              const name = str(entry.name) ?? kind;
              const auth = str(entry.authMechanism) ?? 'api_key';
              const dq = obj(entry.defaultQuota);
              const connected = connectedByKind.get(kind) ?? 0;
              const isCustomEntry = kind === 'custom';
              const isFree =
                str(entry.billingTier) === 'free' || str(entry.billingTier) === 'account';
              const connectBtn = button(
                tr('providers.connectAction', 'Connect'),
                'inline-switch-btn',
                () => selectCatalogProvider(entry),
              );
              connectBtn.setAttribute('data-action', `pa-catalog-connect:${kind}`);
              return el(
                'div',
                'prov-catalog-card',
                el(
                  'div',
                  'prov-catalog-head',
                  text('span', 'prov-catalog-name', name),
                  text(
                    'span',
                    isFree ? 'ov-tier-pill is-free' : 'ov-tier-pill',
                    isCustomEntry
                      ? tr('providers.typeBadgeCustom', 'Custom')
                      : isFree
                        ? tr('overview.usageBar.badgeFree', 'Free')
                        : tr('overview.usageBar.badgePayg', 'Pay-as-you-go'),
                  ),
                ),
                text('span', 'prov-catalog-meta', authModeLabel(auth)),
                text(
                  'span',
                  'prov-catalog-meta mono',
                  dq && num(dq.limit) !== undefined
                    ? `${integer(num(dq.limit) ?? 0)} ${str(dq.unit) ?? 'RPD'}`
                    : tr('providers.unlimitedLabel', 'Unlimited'),
                ),
                el(
                  'div',
                  'prov-catalog-foot',
                  connected > 0
                    ? badge(
                        tr('providers.connectedCount', '{{count}} connected', { count: connected }),
                        'pass',
                      )
                    : text('span', 'prov-catalog-meta mono', kind),
                  connectBtn,
                ),
              );
            }),
          );
        };

        catSearchInput.addEventListener('input', () => {
          providerCatalogSearch = catSearchInput.value;
          renderCatalogItems();
        });
        renderCatalogItems();

        const modalCloseBtn = button(
          tr('providers.closeSettings', 'Close'),
          'inline-switch-btn',
          closeModal,
        );
        modalCloseBtn.setAttribute('data-action', 'pa-modal-close');
        const switchCustomBtn = button(
          tr('providers.addCustomCta', '+ Custom Provider'),
          'btn-secondary btn-compact',
          openCustomModal,
        );

        const dialog = el(
          'div',
          'prov-modal',
          el(
            'div',
            'prov-modal-head',
            el(
              'div',
              undefined,
              text('h3', 'prov-modal-title', tr('providers.catalogModalTitle', 'Add Provider')),
              text(
                'p',
                'prov-modal-sub',
                tr(
                  'providers.catalogModalSubtitle',
                  'Pick a built-in provider to prefill its canonical HTTPS origin and default quota, or add a custom OpenAI-compatible endpoint.',
                ),
              ),
            ),
            el('div', 'dash-actions', switchCustomBtn, modalCloseBtn),
          ),
          catSeg,
          catSearchInput,
          catalogGridWrap,
        );
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('data-modal', 'pa-catalog');
        cards.push(el('div', 'prov-modal-backdrop', dialog));
      } else if (providerModal === 'catalog-connect' || providerModal === 'custom') {
        const isCustomModal = providerModal === 'custom' || providerDraftKind === 'custom';
        const selectedEntry =
          catalogEntries.find((e) => str(e.kind) === providerDraftKind) ?? catalogEntries[0];
        const selectedAuth = str(selectedEntry?.authMechanism) ?? 'api_key';
        const selectedNeedsAccountId = selectedEntry?.requiresAccountId === true;
        const selectedKeylessAllowed = isCustomModal || selectedEntry?.keylessAllowed === true;
        const selectedPortalUrl = str(selectedEntry?.signupUrl) ?? '';

        const acctIdInput = input(
          providerDraftAccountId,
          isCustomModal
            ? 'custom-my-vllm'
            : tr('providers.accountIdPlaceholder', 'e.g. openai-prod'),
        );
        acctIdInput.setAttribute('data-field', 'pa-account-id');
        acctIdInput.addEventListener('input', () => {
          providerDraftAccountId = acctIdInput.value;
          providerDraftAccountIdManual = true;
        });

        const kindSelect = el('select', 'input');
        kindSelect.setAttribute('data-field', 'pa-kind');
        for (const entry of catalogEntries) {
          const val = str(entry.kind) ?? '';
          const lbl = str(entry.name) ?? val;
          const opt = text('option', undefined, lbl);
          opt.setAttribute('value', val);
          kindSelect.append(opt);
        }
        kindSelect.value = isCustomModal ? 'custom' : providerDraftKind;
        kindSelect.addEventListener('change', () => {
          const nextEntry = catalogEntries.find((e) => str(e.kind) === kindSelect.value);
          if (nextEntry) {
            selectCatalogProvider(nextEntry);
          } else {
            providerDraftKind = kindSelect.value;
            render();
          }
        });

        const labelInput = input(
          providerDraftLabel,
          isCustomModal
            ? tr('providers.customDisplayNamePlaceholder', 'e.g. My vLLM Cluster')
            : tr('providers.labelPlaceholder', 'e.g. OpenAI Production'),
        );
        labelInput.setAttribute('data-field', 'pa-label');
        labelInput.addEventListener('input', () => {
          providerDraftLabel = labelInput.value;
          if (isCustomModal && !providerDraftAccountIdManual) {
            const slug = labelInput.value.trim() ? slugifyCustomId(labelInput.value) : '';
            providerDraftAccountId = slug;
            acctIdInput.value = slug;
          }
        });

        const originInput = input(
          providerDraftOrigin,
          isCustomModal
            ? tr('providers.customOriginPlaceholder', 'Exact public HTTPS origin (no path)')
            : tr('providers.originPlaceholder', 'Exact HTTPS origin (no path)'),
        );
        originInput.setAttribute('data-field', 'pa-origin');
        originInput.addEventListener('input', () => {
          providerDraftOrigin = originInput.value;
        });

        const acctIdentifierInput = input(
          providerDraftAccountIdentifier,
          tr('providers.accountIdentifierPlaceholder', 'e.g. Cloudflare 32-char account ID'),
        );
        acctIdentifierInput.setAttribute('data-field', 'pa-account-identifier');
        acctIdentifierInput.addEventListener('input', () => {
          providerDraftAccountIdentifier = acctIdentifierInput.value;
        });

        const keyInput = input(
          '',
          tr('providers.keyPlaceholder', 'Write-only provider API key'),
          'password',
        );
        keyInput.setAttribute('data-field', 'pa-credential');

        const quotaLimitInput = input(
          providerDraftQuotaLimit,
          tr('providers.quotaLimitPlaceholder', 'e.g. 1000'),
        );
        quotaLimitInput.setAttribute('data-field', 'pa-quota-limit');
        quotaLimitInput.addEventListener('input', () => {
          providerDraftQuotaLimit = quotaLimitInput.value;
        });

        const quotaUnitSelect = el('select', 'input');
        quotaUnitSelect.setAttribute('data-field', 'pa-quota-unit');
        for (const u of quotaUnitOptions) {
          const opt = text('option', undefined, u);
          opt.setAttribute('value', u);
          quotaUnitSelect.append(opt);
        }
        quotaUnitSelect.value = providerDraftQuotaUnit;
        quotaUnitSelect.addEventListener('change', () => {
          providerDraftQuotaUnit = quotaUnitSelect.value;
        });

        const quotaResetSelect = el('select', 'input');
        quotaResetSelect.setAttribute('data-field', 'pa-quota-reset');
        for (const rp of resetPolicyOptions) {
          const opt = text('option', undefined, resetPolicyLabel(rp));
          opt.setAttribute('value', rp);
          quotaResetSelect.append(opt);
        }
        quotaResetSelect.value = providerDraftQuotaReset;
        quotaResetSelect.addEventListener('change', () => {
          providerDraftQuotaReset = quotaResetSelect.value;
        });

        const keylessCheckbox = el('input');
        keylessCheckbox.type = 'checkbox';
        keylessCheckbox.setAttribute('data-field', 'pa-keyless');
        if (providerDraftKeyless) keylessCheckbox.setAttribute('checked', 'checked');
        keylessCheckbox.addEventListener('change', () => {
          providerDraftKeyless = !providerDraftKeyless;
        });

        const onboardNodes: Child[] = [];
        if (!isCustomModal) {
          onboardNodes.push(
            text('strong', undefined, authModeLabel(selectedAuth)),
            text('span', undefined, authGuideText(selectedAuth)),
          );
          if (selectedPortalUrl?.startsWith(`https:${'//'}`)) {
            const portalLink = text(
              'a',
              'prov-portal-link',
              `${tr('providers.getCredentialLink', 'Open provider portal')} ↗`,
            );
            portalLink.setAttribute('href', selectedPortalUrl);
            portalLink.setAttribute('target', '_blank');
            portalLink.setAttribute('rel', 'noopener noreferrer');
            onboardNodes.push(portalLink);
          }
        }

        const createForm = el(
          'form',
          'dash-form',
          notice(providerModalNotice),
          ...(!isCustomModal && onboardNodes.length > 0
            ? [el('div', 'prov-onboard-box', ...onboardNodes)]
            : []),
          isCustomModal
            ? el(
                'div',
                'dash-filter-row',
                field(tr('providers.customDisplayNameLabel', 'Display name'), labelInput),
                field(
                  tr('providers.colAccountId', 'Account ID'),
                  acctIdInput,
                  tr(
                    'providers.customAccountIdHint',
                    'Auto-slugged from display name; editable (1–64 chars).',
                  ),
                ),
              )
            : el(
                'div',
                'dash-filter-row',
                field(tr('providers.providerLabel', 'Provider'), kindSelect),
                field(
                  tr('providers.colAccountId', 'Account ID'),
                  acctIdInput,
                  tr('providers.accountIdHint', '1–64 letters, digits, dot, underscore or hyphen.'),
                ),
                field(tr('providers.colLabel', 'Label'), labelInput),
              ),
          field(
            isCustomModal
              ? tr('providers.customOriginLabel', 'Public HTTPS Base URL / Origin')
              : tr('providers.httpsOriginLabel', 'HTTPS origin'),
            originInput,
            isCustomModal
              ? tr(
                  'providers.customOriginHint',
                  'Public HTTPS origin only (no path). Loopback, private IPs, and non-HTTPS URLs are blocked.',
                )
              : tr(
                  'providers.httpsOriginHint',
                  'Strict HTTPS origin only; no trailing slash or path.',
                ),
          ),
          ...(selectedNeedsAccountId
            ? [
                field(
                  tr('providers.accountIdentifierLabel', 'Provider Account ID'),
                  acctIdentifierInput,
                ),
              ]
            : []),
          ...(selectedKeylessAllowed
            ? [
                el(
                  'label',
                  'dash-actions',
                  keylessCheckbox,
                  text(
                    'span',
                    undefined,
                    tr('providers.keylessToggleLabel', 'Connect anonymously (no API key required)'),
                  ),
                ),
              ]
            : []),
          field(
            tr('providers.apiKeyLabel', 'Provider API key (write-only)'),
            keyInput,
            tr(
              'providers.apiKeyHint',
              'Encrypted at rest via the configured custody port. Cleared immediately on submit and never returned by read APIs.',
            ),
          ),
          el(
            'div',
            'prov-quota-row',
            field(
              tr('providers.quotaLimitLabel', 'Quota limit (blank = unlimited)'),
              quotaLimitInput,
            ),
            field(tr('providers.quotaUnitLabel', 'Quota unit'), quotaUnitSelect),
            field(tr('providers.quotaResetLabel', 'Reset policy'), quotaResetSelect),
          ),
          el(
            'div',
            'dash-actions',
            text(
              'button',
              'btn-primary btn-compact',
              isCustomModal
                ? tr('providers.customAddSubmit', 'Add custom provider')
                : tr('providers.registerAccount', 'Register provider account'),
            ),
            button(tr('common.cancel', 'Cancel'), 'inline-switch-btn', closeModal),
          ),
        );
        createForm.setAttribute('data-form', 'pa-create');
        createForm.addEventListener('submit', async (event) => {
          event.preventDefault();
          const accountId = acctIdInput.value.trim();
          const providerKind = isCustomModal ? 'custom' : kindSelect.value;
          const label = labelInput.value.trim();
          const originVal = originInput.value.trim();
          const accountIdentifier = acctIdentifierInput.value.trim();
          const credential = keyInput.value;
          const entryOnSubmit = catalogEntries.find((e) => str(e.kind) === providerKind);
          const isKeylessSubmit =
            (providerKind === 'custom' || entryOnSubmit?.keylessAllowed === true) &&
            providerDraftKeyless &&
            !credential;
          keyInput.value = '';
          if (!accountId || !label || !originVal || (!isKeylessSubmit && !credential)) {
            providerModalNotice = {
              tone: 'error',
              text: tr(
                'providers.errAllFieldsRequired',
                'Account ID, provider, label, HTTPS origin, and API key are all required.',
              ),
            };
            render();
            return;
          }
          if (providerKind === 'custom' && !isValidPublicHttpsOrigin(originVal)) {
            providerModalNotice = {
              tone: 'error',
              text: tr(
                'providers.errInvalidPublicOrigin',
                'Enter a valid public HTTPS origin (loopback, private IP, localhost, and non-HTTPS URLs are blocked).',
              ),
            };
            render();
            return;
          }
          if (
            entryOnSubmit?.requiresAccountId === true &&
            !(
              (accountIdentifier !== '' && isValidAcctIdent(accountIdentifier)) ||
              (accountIdentifier === '' && isValidCombinedCred(credential))
            )
          ) {
            providerModalNotice = {
              tone: 'error',
              text: tr(
                'providers.errAccountIdentifierRequired',
                'Enter both the provider Account ID and API token.',
              ),
            };
            render();
            return;
          }
          const rawLim = quotaLimitInput.value.trim();
          let parsedLim: number | null = null;
          if (rawLim !== '') {
            const candidate = /^[1-9][0-9]*$/u.test(rawLim) ? Number(rawLim) : Number.NaN;
            if (!Number.isSafeInteger(candidate) || candidate <= 0) {
              providerModalNotice = {
                tone: 'error',
                text: tr(
                  'providers.errInvalidQuotaLimit',
                  'Quota limit must be a positive whole number or left blank for unlimited.',
                ),
              };
              render();
              return;
            }
            parsedLim = candidate;
          }
          const payload: Record<string, unknown> = {
            action: 'create',
            accountId,
            providerKind,
            label,
            origin: originVal,
            enabled: true,
          };
          if (isKeylessSubmit) {
            payload.keyless = true;
          } else {
            payload.credential = credential;
          }
          if (accountIdentifier) {
            payload.accountIdentifier = accountIdentifier;
          }
          if (parsedLim === null) {
            payload.quotaLimit = null;
            payload.quotaUnit = null;
            payload.quotaResetPolicy = null;
          } else {
            payload.quotaLimit = parsedLim;
            payload.quotaUnit = quotaUnitSelect.value;
            payload.quotaResetPolicy = quotaResetSelect.value;
          }
          const res = await mutate('/management/v1/provider-accounts/write', payload);
          if (res.state === 'idle') return;
          if (res.state === 'ready') {
            providerDraftAccountId = '';
            providerDraftAccountIdManual = false;
            providerDraftLabel = '';
            providerDraftOrigin = '';
            providerDraftAccountIdentifier = '';
            providerDraftQuotaLimit = '';
            providerModalNotice = undefined;
            providerModal = 'closed';
            providerNotice = {
              tone: 'pass',
              text: tr(
                'providers.registeredNotice',
                'Registered provider account {{accountId}}. Credential stored encrypted and redacted.',
                { accountId },
              ),
            };
            void loadProviderAccounts();
          } else {
            providerModalNotice = {
              tone: 'error',
              text: statusMessage(
                res.status,
                tr('subject.providerRegistration', 'provider account registration'),
              ).detail,
            };
            render();
          }
        });

        const modalCloseBtn = button(
          tr('providers.closeSettings', 'Close'),
          'inline-switch-btn',
          closeModal,
        );
        modalCloseBtn.setAttribute('data-action', 'pa-modal-close');
        const backBtn = !isCustomModal
          ? button(
              `← ${tr('providers.backToCatalog', 'Back to catalog')}`,
              'inline-switch-btn',
              () => {
                providerModalNotice = undefined;
                providerModal = 'catalog';
                render();
              },
            )
          : null;

        const dialog = el(
          'div',
          'prov-modal is-compact',
          el(
            'div',
            'prov-modal-head',
            el(
              'div',
              undefined,
              text(
                'h3',
                'prov-modal-title',
                isCustomModal
                  ? tr('providers.customModalTitle', 'Add Custom Provider')
                  : `${tr('providers.catalogModalTitle', 'Add Provider')} · ${str(selectedEntry?.name) ?? providerDraftKind}`,
              ),
              text(
                'p',
                'prov-modal-sub',
                isCustomModal
                  ? tr(
                      'providers.customModalSubtitle',
                      'Connect any public HTTPS OpenAI-compatible endpoint with write-only encrypted API key storage or optional keyless access.',
                    )
                  : tr(
                      'providers.apiKeyHint',
                      'Encrypted at rest via the configured custody port. Cleared immediately on submit and never returned by read APIs.',
                    ),
              ),
            ),
            el('div', 'dash-actions', backBtn, modalCloseBtn),
          ),
          createForm,
        );
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('data-modal', isCustomModal ? 'pa-custom' : 'pa-catalog-connect');
        cards.push(el('div', 'prov-modal-backdrop', dialog));
      }
    }

    const regProviders =
      registry.state === 'ready'
        ? list(registry.data.providers)
        : publishedConfig.state === 'ready' && publishedConfig.data
          ? list(publishedConfig.data.providers)
          : [];
    if (regProviders.length > 0) {
      cards.push(
        card(
          tr('providers.approvedDestinationsTitle', 'Approved routing destinations'),
          tr('common.tagLiveRead', 'LIVE READ'),
          el(
            'div',
            'dash-provider-grid',
            ...regProviders.map((provider) =>
              panel(
                'dash-provider',
                el(
                  'div',
                  'dash-provider-head',
                  mono(str(provider.id) ?? '?'),
                  badge(
                    provider.kind === 'openrouter'
                      ? 'OpenRouter'
                      : tr('routing.directKind', 'Direct · {{kind}}', {
                          kind: str(provider.kind) ?? '?',
                        }),
                    'secure',
                  ),
                ),
                text('p', 'dash-muted mono', str(provider.origin) ?? ''),
                text(
                  'p',
                  'dash-muted',
                  tr(
                    'providers.secretRefNote',
                    'Secret references stay server-side and are never disclosed to the browser.',
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
    return cards;
  }

  function renderTokens(): DashboardNode[] {
    const caps = session?.capabilities;
    const policy = el(
      'div',
      'dash-notice is-info',
      badge(tr('tokens.policyBadge', 'Policy'), 'secure'),
      text(
        'span',
        'dash-state-text',
        tr(
          'tokens.policyText',
          'Server enforces iam:Manage on the target principal, mandatory decision audit, and lifetime caps of 30 days (human) or 90 days (service).',
        ),
      ),
    );
    const selfOnlyTokens =
      session?.permissions !== undefined &&
      !session.permissions.tokenManage &&
      session.permissions.tokenManageSelf;
    const inventory =
      tokenList.state === 'ready'
        ? card(
            selfOnlyTokens
              ? tr('tokens.myApiKeys', 'My API keys')
              : tr('tokens.activeInventory', 'Active token inventory'),
            tr('common.tagLiveRead', 'LIVE READ'),
            tokenList.data.length === 0
              ? emptyState(
                  tr('tokens.noApiKeysTitle', 'No API keys'),
                  tr('tokens.noApiKeysDetail', 'No proxy tokens have been issued yet.'),
                )
              : table(
                  [
                    tr('tokens.colCredentialId', 'Credential ID'),
                    tr('tokens.colPrincipal', 'Principal'),
                    tr('tokens.colExpiresUtc', 'Expires (UTC)'),
                    tr('tokens.colStatus', 'Status'),
                  ],
                  tokenList.data.map((row) => [
                    mono(str(row.credentialId) ?? ''),
                    mono(str(row.principalId) ?? ''),
                    mono(utc(row.expiresAt)),
                    badge(
                      str(row.status) ?? 'active',
                      row.status === 'active'
                        ? 'pass'
                        : row.status === 'revoked'
                          ? 'error'
                          : 'muted',
                    ),
                  ]),
                ),
          )
        : card(
            tr('tokens.activeInventory', 'Active token inventory'),
            tr('common.tagNotAvailable', 'NOT AVAILABLE'),
            emptyState(
              tr('common.notAvailable', 'Not available'),
              tr(
                'tokens.inventoryNotWired',
                'No proxy-token listing API is wired. Track credential IDs at issuance; no rows are shown.',
              ),
            ),
          );
    if (!caps?.tokenWrites)
      return [
        card(
          tr('tokens.title', 'Proxy tokens'),
          tr('common.tagReadOnlyRuntime', 'READ-ONLY RUNTIME'),
          policy,
          emptyState(
            tr('common.notConfigured', 'Not configured'),
            tr(
              'tokens.notConfiguredDetail',
              'Token issue and revoke need IAMROUTER_MANAGEMENT_TOKEN_WRITES=1 and a separate writer role. No write controls are shown.',
            ),
          ),
        ),
        inventory,
      ];
    const principal = input(
      selfOnlyTokens ? (session?.principalId ?? '') : '',
      tr('tokens.principalPlaceholder', 'principal ID, e.g. service:ci'),
    );
    if (selfOnlyTokens) principal.disabled = true;
    const days = input('7', tr('tokens.daysPlaceholder', 'days'), 'number');
    days.setAttribute('min', '1');
    days.setAttribute('max', selfOnlyTokens ? '30' : '90');
    const issueForm = el(
      'form',
      'dash-form',
      field(tr('tokens.targetPrincipalLabel', 'Target principal ID'), principal),
      field(
        tr('tokens.lifetimeDaysLabel', 'Lifetime (days)'),
        days,
        tr(
          'tokens.lifetimeHint',
          'Expiry is computed from now in UTC; the server rejects lifetimes above the cap.',
        ),
      ),
      text('button', 'inline-switch-btn', tr('tokens.reviewIssuance', 'Review issuance')),
    );
    issueForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const count = Number(days.value);
      if (!principal.value.trim() || !Number.isInteger(count) || count < 1 || count > 90) {
        tokenNotice = {
          tone: 'error',
          text: tr(
            'tokens.errPrincipalAndDays',
            'Enter a principal ID and a lifetime of 1 to 90 days.',
          ),
        };
        render();
        return;
      }
      pendingIssue = {
        principalId: principal.value.trim(),
        expiresAt: env.now() + count * 86_400_000,
      };
      tokenNotice = undefined;
      render();
    });
    const issueConfirm = pendingIssue
      ? panel(
          'dash-confirm',
          text(
            'p',
            'dash-confirm-text',
            tr(
              'tokens.issueConfirmText',
              'Issue a proxy token for {{principalId}}, expiring {{expiresAt}}.',
              {
                principalId: pendingIssue.principalId,
                expiresAt: utc(pendingIssue.expiresAt),
              },
            ),
          ),
          el(
            'div',
            'dash-actions',
            button(
              tr('tokens.confirmIssuance', 'Confirm issuance'),
              'btn-primary btn-compact',
              async () => {
                const body = pendingIssue;
                if (!body || busy) return;
                const started = secretEpoch;
                const result = await mutate('/management/v1/proxy-tokens', body);
                if (result.state === 'idle') return;
                if (pendingIssue === body) pendingIssue = undefined;
                if (result.state === 'ready') {
                  const data = obj(result.data);
                  const credentialId = str(data?.credentialId);
                  const token = str(data?.token);
                  if (credentialId && started !== secretEpoch) {
                    tokenNotice = {
                      tone: 'info',
                      text: tr(
                        'tokens.discardedNotice',
                        'Credential {{credentialId}} was issued after its one-time token was cleared, so the token was discarded. Revoke this credential and issue a new one.',
                        { credentialId },
                      ),
                    };
                  } else if (credentialId && token) {
                    issuedSecret = { credentialId, token };
                    tokenNotice = undefined;
                  } else
                    tokenNotice = {
                      tone: 'error',
                      text: tr('tokens.unexpectedTokenResponse', 'Unexpected issuance response.'),
                    };
                } else
                  tokenNotice = {
                    tone: 'error',
                    text: statusMessage(
                      result.status,
                      tr('subject.tokenIssuance', 'token issuance'),
                    ).detail,
                  };
                render();
              },
            ),
            button(tr('common.cancel', 'Cancel'), 'inline-switch-btn', () => {
              pendingIssue = undefined;
              render();
            }),
          ),
        )
      : null;
    const reveal = issuedSecret
      ? el(
          'div',
          'dash-secret',
          text(
            'p',
            'dash-secret-label',
            tr(
              'tokens.oneTimeBanner',
              'One-time token — copy it now. It is held only in this page and cleared when you leave this view.',
            ),
          ),
          definitions([
            [tr('tokens.colCredentialId', 'Credential ID'), mono(issuedSecret.credentialId)],
            [
              tr('tokens.fieldToken', 'Token'),
              text('code', 'dash-secret-value', issuedSecret.token),
            ],
          ]),
          el(
            'div',
            'dash-actions',
            button(tr('tokens.copyToken', 'Copy token'), 'inline-switch-btn', () => {
              const secret = issuedSecret;
              if (secret) void env.copy(secret.token).catch(() => {});
            }),
            button(tr('tokens.clearSecret', 'Clear secret'), 'inline-switch-btn', () => {
              issuedSecret = undefined;
              render();
            }),
          ),
        )
      : null;
    const credential = input('', tr('tokens.credentialIdPlaceholder', 'credential ID'));
    const revokeForm = el(
      'form',
      'dash-form',
      field(
        tr('tokens.colCredentialId', 'Credential ID'),
        credential,
        tr('tokens.credentialIdHint', 'Non-secret identifier returned at issuance.'),
      ),
      text('button', 'inline-switch-btn', tr('tokens.reviewRevocation', 'Review revocation')),
    );
    revokeForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!credential.value.trim()) {
        tokenNotice = {
          tone: 'error',
          text: tr('tokens.errEnterCredentialId', 'Enter a credential ID.'),
        };
        render();
        return;
      }
      pendingRevoke = credential.value.trim();
      render();
    });
    const revokeConfirm =
      pendingRevoke !== undefined
        ? panel(
            'dash-confirm is-danger',
            text(
              'p',
              'dash-confirm-text',
              tr(
                'tokens.revokeConfirmText',
                'Revoke credential {{credentialId}}. Requests using it will be rejected.',
                { credentialId: pendingRevoke },
              ),
            ),
            el(
              'div',
              'dash-actions',
              button(
                tr('tokens.confirmRevocation', 'Confirm revocation'),
                'btn-primary btn-compact',
                async () => {
                  const credentialId = pendingRevoke;
                  if (credentialId === undefined || busy) return;
                  const result = await mutate('/management/v1/proxy-tokens/revoke', {
                    credentialId,
                  });
                  pendingRevoke = undefined;
                  if (result.state === 'idle') return;
                  tokenNotice =
                    result.state === 'ready'
                      ? obj(result.data)?.revoked === true
                        ? {
                            tone: 'pass',
                            text: tr('tokens.revokedNotice', 'Revoked {{credentialId}}.', {
                              credentialId,
                            }),
                          }
                        : {
                            tone: 'info',
                            text: tr(
                              'tokens.alreadyRevokedNotice',
                              '{{credentialId}} was already revoked or does not exist.',
                              { credentialId },
                            ),
                          }
                      : {
                          tone: 'error',
                          text: statusMessage(
                            result.status,
                            tr('subject.tokenRevocation', 'token revocation'),
                          ).detail,
                        };
                  render();
                },
              ),
              button(tr('common.cancel', 'Cancel'), 'inline-switch-btn', () => {
                pendingRevoke = undefined;
                render();
              }),
            ),
          )
        : null;
    const csrfTwoStep = tr('common.tagCsrfTwoStep', 'CSRF · 2-STEP');
    return [
      card(
        tr('tokens.title', 'Proxy tokens'),
        tr('common.tagOptInWrite', 'OPT-IN WRITE'),
        policy,
        notice(tokenNotice),
      ),
      el(
        'div',
        'dash-grid-2',
        card(
          tr('tokens.issueCardTitle', 'Issue proxy token'),
          csrfTwoStep,
          issueForm,
          issueConfirm,
          reveal,
        ),
        card(
          tr('tokens.revokeCardTitle', 'Revoke proxy token'),
          csrfTwoStep,
          revokeForm,
          revokeConfirm,
        ),
      ),
      inventory,
    ];
  }

  function renderHistory(): DashboardNode[] {
    const tabs = el('div', 'tabs dash-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('data-active', historyMode === 'usage' ? 'standard' : 'sso');
    const indicator = el('div', 'tab-indicator');
    indicator.setAttribute('aria-hidden', 'true');
    tabs.append(indicator);
    for (const mode of ['usage', 'audit'] as const) {
      const tab = button(
        mode === 'usage' ? tr('history.tabUsage', 'Usage') : tr('history.tabAudit', 'Audit'),
        'tab-btn',
        () => {
          if (historyMode === mode) return;
          historyMode = mode;
          historyCursor = null;
          historyCursors = [];
          void loadHistory();
        },
      );
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(historyMode === mode));
      tabs.append(tab);
    }
    const principal = input(
      historyFilters.principal,
      tr('history.principalPlaceholder', 'empty = yourself'),
    );
    const model = input(historyFilters.model, tr('history.modelPlaceholder', 'model alias'));
    const requestId = input(
      historyFilters.requestId,
      tr('history.requestIdPlaceholder', 'request ID'),
    );
    const from = input(historyFilters.from, 'UTC ms', 'number');
    const to = input(historyFilters.to, 'UTC ms', 'number');
    const form = el(
      'form',
      'dash-filters-form',
      el(
        'div',
        'dash-filter-row',
        field(tr('tokens.colPrincipal', 'Principal'), principal),
        field(tr('overview.activity.colModel', 'Model'), model),
        field(tr('history.requestIdPlaceholder', 'Request ID'), requestId),
        field(tr('history.fromLabel', 'From (UTC ms)'), from),
        field(tr('history.toLabel', 'To (UTC ms)'), to),
      ),
      el(
        'div',
        'dash-actions',
        text('button', 'btn-primary btn-compact', tr('history.applyFilters', 'Apply filters')),
        button(tr('common.clear', 'Clear'), 'inline-switch-btn', () => {
          historyFilters = { principal: '', model: '', requestId: '', from: '', to: '' };
          historyCursor = null;
          historyCursors = [];
          void loadHistory();
        }),
        button(tr('common.refresh', 'Refresh'), 'inline-switch-btn', () => void loadHistory()),
        button(tr('history.exportCsv', 'Export current page CSV'), 'inline-switch-btn', () => {
          void exportHistory();
        }),
      ),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      historyFilters = {
        principal: principal.value,
        model: model.value,
        requestId: requestId.value,
        from: from.value,
        to: to.value,
      };
      historyCursor = null;
      historyCursors = [];
      void loadHistory();
    });
    const body: Child[] = [];
    if (historyPage.state === 'ready') {
      const rows = historyPage.data.data;
      if (historyMode === 'usage') {
        const tile = (label: string, ...lines: string[]) =>
          el(
            'article',
            'dash-kpi',
            text('span', 'dash-kpi-label', label),
            ...lines.map((line) => text('p', 'dash-kpi-line', line)),
          );
        const outcomes = summarizeOutcomes(rows);
        const latency = summarizeLatency(rows);
        const modelGroups = new Map<string, Json[]>();
        const providerGroups = new Map<string, Json[]>();
        for (const row of rows) {
          const alias = str(row.modelAlias) ?? 'unknown';
          const mGroup = modelGroups.get(alias);
          if (mGroup) mGroup.push(row);
          else modelGroups.set(alias, [row]);
          const prov = str(row.actualInferenceProviderId) ?? 'unattributed';
          const pGroup = providerGroups.get(prov);
          if (pGroup) pGroup.push(row);
          else providerGroups.set(prov, [row]);
        }
        const summarizeGroupTokens = (group: Json[]) => {
          let sum = 0;
          let measured = 0;
          for (const r of group) {
            const u = obj(r.usage);
            const t = num(u?.totalTokens);
            if (t !== undefined && (u?.status === 'reported' || u?.status === 'partial')) {
              sum += t;
              measured += 1;
            }
          }
          return { total: measured === 0 ? null : sum, measured };
        };
        const formatGroupTokens = (
          tokens: { total: number | null; measured: number },
          attempts: number,
        ): string =>
          tokens.total === null || tokens.measured === 0
            ? tr('common.unknown', 'Unknown')
            : tokens.measured < attempts
              ? tr('history.groupTokensPartial', '{{tokens}} ({{measured}} of {{attempts}})', {
                  tokens: integer(tokens.total),
                  measured: tokens.measured,
                  attempts,
                })
              : integer(tokens.total);
        const modelRows = [...modelGroups.entries()]
          .map(([alias, group]) => {
            const mo = summarizeOutcomes(group);
            const ml = summarizeLatency(group);
            const mTok = summarizeGroupTokens(group);
            return { alias, group, mo, ml, mTok };
          })
          .sort((a, b) => b.group.length - a.group.length || a.alias.localeCompare(b.alias));
        const providerRows = [...providerGroups.entries()]
          .map(([providerId, group]) => {
            const po = summarizeOutcomes(group);
            const pTok = summarizeGroupTokens(group);
            return { providerId, group, po, pTok };
          })
          .sort(
            (a, b) =>
              (b.pTok.total ?? -1) - (a.pTok.total ?? -1) ||
              a.providerId.localeCompare(b.providerId),
          );

        body.push(
          text(
            'p',
            'dash-kpi-foot',
            tr('overview.currentPageFoot', 'Current page only — not an invoice or all-pages total'),
          ),
          el(
            'div',
            'dash-kpis',
            tile(
              tr('history.recordedOutcomes', 'Recorded outcomes'),
              tr('history.distinctRequests', 'Distinct requests: {{count}}', {
                count: outcomes.requests,
              }),
              tr(
                'history.outcomesBreakdown',
                'Succeeded: {{succeeded}} · Failed: {{failed}} · Unknown: {{unknown}}',
                {
                  succeeded: outcomes.succeeded,
                  failed: outcomes.failed,
                  unknown: outcomes.unknown,
                },
              ),
            ),
            tile(
              tr('history.measuredLatency', 'Measured latency'),
              latency
                ? tr(
                    'history.latencyMinAvgMax',
                    'Min {{min}} ms · Avg {{avg}} ms · Max {{max}} ms',
                    {
                      min: integer(latency.minMs),
                      avg: integer(latency.avgMs),
                      max: integer(latency.maxMs),
                    },
                  )
                : tr('common.noneReported', 'None reported'),
              latency
                ? tr('history.attemptsMeasured', '{{measured}} of {{total}} attempts measured', {
                    measured: latency.count,
                    total: rows.length,
                  })
                : tr('history.noLatencyValues', 'No latency values on page'),
            ),
            tile(
              tr('history.estimatedCost', 'Estimated cost'),
              moneyTotals(rows, 'estimatedCost'),
              tr('history.recordsEstimated', '{{count}} of {{total}} records estimated', {
                count: rows.filter((r) => r.estimatedCost).length,
                total: rows.length,
              }),
            ),
            tile(
              tr('history.providerBilledCost', 'Provider-billed cost'),
              moneyTotals(rows, 'upstreamBilledCost'),
              tr('history.recordsReported', '{{count}} of {{total}} records reported', {
                count: rows.filter((r) => r.upstreamBilledCost).length,
                total: rows.length,
              }),
            ),
            tile(
              tr('history.usageAvailability', 'Usage availability'),
              ...(['reported', 'partial', 'missing', 'invalid'] as const).map(
                (state) => `${state}: ${rows.filter((r) => obj(r.usage)?.status === state).length}`,
              ),
            ),
            tile(
              tr('history.accountingFlags', 'Accounting flags'),
              tr('history.possiblyBilledCount', 'Possibly billed: {{count}}', {
                count: rows.filter((r) => r.possiblyBilled === true).length,
              }),
              tr(
                'history.possibleDuplicatesIncluded',
                'Possible duplicates: {{count}} (included, not deduplicated)',
                { count: rows.filter((r) => r.possibleDuplicate === true).length },
              ),
            ),
          ),
        );
        if (rows.length === 0) {
          body.push(
            emptyState(
              tr('common.empty', 'Empty'),
              tr('history.noUsageMatch', 'No usage records match.'),
            ),
          );
        } else {
          body.push(
            text('h3', 'dash-subhead', tr('history.byProvider', 'By inference provider')),
            providerBar(rows),
            table(
              [
                tr('history.colProvider', 'Provider'),
                tr('history.colAttempts', 'Attempts'),
                tr('history.colSucceededFailed', 'Succeeded / Failed'),
                tr('overview.topModels.colTokens', 'Tokens'),
                tr('overview.recentUsage.colEstBilled', 'Est. / billed'),
              ],
              providerRows.map(({ providerId, group, po, pTok }) => [
                mono(providerId),
                mono(String(group.length)),
                mono(`${po.succeeded} / ${po.failed}${po.unknown ? ` (${po.unknown} unk)` : ''}`),
                mono(formatGroupTokens(pTok, group.length)),
                mono(
                  `${moneyTotals(group, 'estimatedCost')} / ${moneyTotals(group, 'upstreamBilledCost')}`,
                ),
              ]),
            ),
            text('h3', 'dash-subhead', tr('history.byModel', 'By model')),
            table(
              [
                tr('overview.activity.colModel', 'Model'),
                tr('history.colDistinctReqs', 'Distinct reqs'),
                tr('history.colAttempts', 'Attempts'),
                tr('history.colOutcomes', 'Outcomes (ok/fail/unk)'),
                tr('overview.topModels.colTokens', 'Tokens'),
                tr('overview.topModels.colAvgLatency', 'Avg latency'),
                tr('overview.recentUsage.colEstBilled', 'Est. / billed'),
              ],
              modelRows.map(({ alias, group, mo, ml, mTok }) => [
                mono(alias),
                mono(String(mo.requests)),
                mono(String(group.length)),
                mono(`${mo.succeeded} / ${mo.failed} / ${mo.unknown}`),
                mono(formatGroupTokens(mTok, group.length)),
                mono(ml ? `${integer(ml.avgMs)} ms` : '—'),
                mono(
                  `${moneyTotals(group, 'estimatedCost')} / ${moneyTotals(group, 'upstreamBilledCost')}`,
                ),
              ]),
            ),
            text('h3', 'dash-subhead', tr('history.recordedAttempts', 'Recorded attempts')),
            table(
              [
                tr('history.colOccurred', 'Occurred'),
                tr('overview.activity.colModel', 'Model'),
                tr('history.colProvider', 'Provider'),
                tr('overview.topModels.colTokens', 'Tokens'),
                tr('overview.activity.colLatency', 'Latency'),
                tr('overview.recentUsage.colEstBilled', 'Est. / billed'),
                tr('overview.activity.colOutcome', 'Outcome'),
                tr('history.colFlags', 'Flags'),
                tr('history.colRequest', 'Request'),
              ],
              rows.map((row) => {
                const usage = obj(row.usage);
                const tokens = num(usage?.totalTokens);
                const lat = num(row.latencyMs);
                return [
                  mono(utc(row.occurredAt)),
                  mono(str(row.modelAlias) ?? ''),
                  mono(str(row.actualInferenceProviderId) ?? 'unattributed'),
                  mono(
                    tokens === undefined
                      ? (str(usage?.status) ?? 'missing')
                      : `${integer(tokens)} (${str(usage?.status) ?? '?'})`,
                  ),
                  mono(lat === undefined ? '—' : `${integer(lat)} ms`),
                  mono(
                    `${moneyTotals([row], 'estimatedCost')} / ${moneyTotals([row], 'upstreamBilledCost')}`,
                  ),
                  badge(
                    str(row.outcome) ?? 'unknown',
                    row.outcome === 'succeeded'
                      ? 'pass'
                      : row.outcome === 'failed'
                        ? 'error'
                        : 'muted',
                  ),
                  el(
                    'span',
                    'dash-flags',
                    row.possiblyBilled === true
                      ? badge(tr('history.possiblyBilled', 'Possibly billed'), 'muted')
                      : null,
                    row.possibleDuplicate === true
                      ? badge(tr('history.possibleDuplicate', 'Possible duplicate'), 'error')
                      : null,
                  ),
                  mono(str(row.requestId) ?? ''),
                ];
              }),
            ),
          );
        }
      } else {
        body.push(
          rows.length === 0
            ? emptyState(
                tr('common.empty', 'Empty'),
                tr('history.noAuditMatch', 'No audit events match.'),
              )
            : table(
                [
                  tr('history.colEvent', 'Event'),
                  tr('history.colOccurred', 'Occurred'),
                  tr('history.colKind', 'Kind'),
                  tr('history.colRequest', 'Request'),
                  tr('tokens.colPrincipal', 'Principal'),
                  tr('history.colDetails', 'Details'),
                ],
                rows.map((row) => [
                  mono(String(row.eventId ?? '')),
                  mono(utc(row.occurredAt)),
                  badge(
                    str(row.kind) ?? '?',
                    String(row.kind ?? '').includes('denied') ? 'error' : 'secure',
                  ),
                  mono(str(row.requestId) ?? ''),
                  mono(str(row.principalId) ?? '—'),
                  text('code', 'dash-code', JSON.stringify(row.details ?? {}).slice(0, 240)),
                ]),
              ),
        );
      }
      const page = historyPage.data;
      body.push(
        el(
          'div',
          'dash-actions',
          historyCursors.length > 0
            ? button(tr('history.previousPage', 'Previous page'), 'inline-switch-btn', () => {
                historyCursor = historyCursors.pop() ?? null;
                void loadHistory();
              })
            : null,
          page.nextCursor
            ? button(tr('history.nextPage', 'Next page'), 'inline-switch-btn', () => {
                historyCursors.push(historyCursor);
                historyCursor = page.nextCursor;
                void loadHistory();
              })
            : text('span', 'dash-muted', tr('history.endOfResults', 'End of results')),
        ),
      );
    } else if (historyPage.state === 'error') {
      body.push(
        errorState(
          historyPage.status,
          historyMode === 'usage'
            ? tr('subject.usageHistory', 'usage history')
            : tr('subject.auditHistory', 'audit history'),
        ),
      );
    } else body.push(loadingState());
    return [
      card(
        tr('nav.history.label', 'Analytics & Logs'),
        tr('common.tagLiveRead', 'LIVE READ'),
        tabs,
        panel('dash-filters', form),
        ...body,
      ),
    ];
  }

  function utf8ByteLength(value: string): number {
    return new TextEncoder().encode(value).length;
  }

  function renderPlayground(): DashboardNode[] {
    const pubRoutes =
      publishedConfig.state === 'ready' && publishedConfig.data
        ? list(publishedConfig.data.routes)
        : [];
    const hasDraft = Boolean(draftRoutes && draftRoutes.length > 0);
    if (!hasDraft) playgroundUseDraft = false;
    const sourceRoutes: (DraftRoute | Json)[] =
      playgroundUseDraft && draftRoutes ? draftRoutes : pubRoutes;
    if (!playgroundAlias && sourceRoutes.length > 0) {
      playgroundAlias = str(sourceRoutes[0]?.alias) ?? '';
    }
    const activeRoute =
      sourceRoutes.find((r) => str(r.alias) === playgroundAlias) ?? sourceRoutes[0];
    const activeCands = activeRoute
      ? Array.isArray(activeRoute.candidates)
        ? (activeRoute.candidates as Json[])
        : []
      : [];

    const routeSelect = el('select', 'input');
    routeSelect.setAttribute('data-field', 'playground-route');
    for (const r of sourceRoutes) {
      const a = str(r.alias) ?? '';
      const s = str(r.strategy) ?? 'priority';
      const opt = text('option', undefined, `${a} (${s})`);
      opt.setAttribute('value', a);
      routeSelect.append(opt);
    }
    routeSelect.value = str(activeRoute?.alias) ?? '';
    routeSelect.addEventListener('change', () => {
      playgroundAlias = routeSelect.value;
      playgroundFailures = {};
      render();
    });

    const seedInput = input(playgroundSeed, '1', 'number');
    seedInput.setAttribute('data-field', 'playground-seed');
    seedInput.addEventListener('input', () => {
      playgroundSeed = seedInput.value;
    });

    const jevConfigured =
      session?.capabilities.jevChoice === true || routingStateJev?.configured === true;
    const jevSelect = el('select', 'input');
    jevSelect.setAttribute('data-field', 'playground-jev-mode');
    const jevOptions: readonly (readonly [string, string])[] = [
      ...(jevConfigured
        ? ([['live', tr('playground.jevOpt.live', 'Live Jev Choice (configured API)')]] as const)
        : []),
      ['ok', tr('playground.jevOpt.ok', 'Auto / Selected')],
      ['low-confidence', tr('playground.jevOpt.low-confidence', 'Low confidence (fallback)')],
      ['timeout', tr('playground.jevOpt.timeout', 'Timeout (fallback)')],
      ['error', tr('playground.jevOpt.error', 'Jev error (fallback)')],
      ['disabled', tr('playground.jevOpt.disabled', 'Disabled (fallback)')],
    ];
    for (const [val, lbl] of jevOptions) {
      const opt = text('option', undefined, lbl);
      opt.setAttribute('value', val);
      jevSelect.append(opt);
    }
    if (playgroundJevMode === 'live' && !jevConfigured) playgroundJevMode = 'ok';
    jevSelect.value = playgroundJevMode;
    jevSelect.addEventListener('change', () => {
      playgroundJevModeUserSet = true;
      playgroundJevMode = jevSelect.value;
    });

    const failureControls = activeCands.map((cand) => {
      const cid = str(cand.id) ?? '?';
      const sel = el('select', 'input');
      sel.setAttribute('data-failure-candidate', cid);
      for (const [val, lbl] of [
        ['ok', tr('playground.failOpt.ok', 'OK (200)')],
        ['429', tr('playground.failOpt.429', '429 Rate Limit')],
        ['503', tr('playground.failOpt.503', '503 Service Unavailable')],
        ['500', tr('playground.failOpt.500', '500 Internal Error')],
        ['timeout', tr('playground.failOpt.timeout', 'Timeout (504)')],
        ['400', tr('playground.failOpt.400', '400 Bad Request')],
        ['401', tr('playground.failOpt.401', '401 Unauthorized')],
        ['content-cut', tr('playground.failOpt.content-cut', 'Mid-stream Cut')],
      ] as const) {
        const opt = text('option', undefined, lbl);
        opt.setAttribute('value', val);
        sel.append(opt);
      }
      sel.value = playgroundFailures[cid] ?? 'ok';
      sel.addEventListener('change', () => {
        playgroundFailures = { ...playgroundFailures, [cid]: sel.value };
      });
      return [
        mono(cid),
        badge(
          tr('routing.stageNum', 'Stage {{stage}}', { stage: num(cand.priority) ?? 0 }),
          'muted',
        ),
        mono(str(cand.upstreamModelId) ?? '?'),
        sel,
      ];
    });

    const controlsCard = card(
      tr('playground.scenarioTitle', 'Dry-run scenario'),
      tr('playground.scenarioTag', 'ZERO LLM CALLS'),
      hasDraft
        ? el(
            'div',
            'dash-actions',
            button(
              tr('playground.publishedRoutesBtn', 'Published routes'),
              playgroundUseDraft ? 'inline-switch-btn' : 'btn-primary btn-compact',
              () => {
                playgroundUseDraft = false;
                playgroundAlias = '';
                render();
              },
            ),
            button(
              tr('playground.currentDraftBtn', 'Current draft'),
              playgroundUseDraft ? 'btn-primary btn-compact' : 'inline-switch-btn',
              () => {
                playgroundUseDraft = true;
                playgroundAlias = '';
                render();
              },
            ),
          )
        : null,
      el(
        'div',
        'dash-inline-form',
        field(tr('playground.routeAlias', 'Route alias'), routeSelect),
        field(tr('playground.rngSeedLower', 'RNG seed'), seedInput),
        field(tr('playground.jevModeLabel', 'Jev Choice mode'), jevSelect),
      ),
      activeCands.length > 0
        ? table(
            [
              tr('models.colCandidate', 'Candidate'),
              tr('playground.colStage', 'Stage'),
              tr('models.colUpstreamModel', 'Upstream model'),
              tr('playground.colSimulatedOutcome', 'Simulated outcome'),
            ],
            failureControls,
          )
        : emptyState(
            tr('playground.noRouteLoadedTitle', 'No route loaded'),
            tr(
              'playground.noRouteLoadedDesc',
              'Publish a routing configuration or load a draft first.',
            ),
          ),
      el(
        'div',
        'dash-actions',
        button(
          tr('playground.runDryRunPlan', 'Run dry-run plan'),
          'btn-primary btn-compact',
          () => {
            void runPlaygroundDryRun(activeRoute, playgroundUseDraft);
          },
        ),
        button(
          tr('playground.refreshTraces', 'Refresh traces'),
          'inline-switch-btn',
          () => void loadRoutingTraces(),
        ),
        (() => {
          const cfgBtn = button(
            tr('playground.configureJev', 'Configure Jev'),
            'inline-switch-btn',
            () => navigate('routing'),
          );
          cfgBtn.setAttribute('data-action', 'playground-configure-jev');
          return cfgBtn;
        })(),
      ),
    );

    const resultNodes: Child[] = [];
    if (playgroundResult.state === 'loading') {
      resultNodes.push(loadingState());
    } else if (playgroundResult.state === 'error') {
      resultNodes.push(
        errorState(playgroundResult.status, tr('playground.subjectDryRun', 'routing dry-run')),
      );
    } else if (playgroundResult.state === 'ready') {
      const res = playgroundResult.data;
      const trace = obj(res.trace);
      const attempts = list(trace?.attempts);
      const excluded = list(res.excluded);
      const planned = list(res.attemptsPlanned);
      const jev = obj(res.jev);
      const totalMs = Math.max(1, num(trace?.totalDurationMs) ?? 1);
      const outcome = str(trace?.outcome) ?? 'planned';

      resultNodes.push(
        el(
          'div',
          'dash-strip',
          badge(
            tr('playground.aliasBadge', 'Alias: {{alias}}', { alias: str(res.alias) ?? '?' }),
            'secure',
          ),
          badge(
            tr('routing.strategyBadge', 'Strategy: {{strategy}}', {
              strategy: str(res.strategy) ?? '?',
            }),
            'secure',
          ),
          badge(
            tr('playground.outcomeBadge', 'Outcome: {{outcome}}', { outcome }),
            outcome === 'succeeded' || outcome === 'planned' ? 'pass' : 'dashed',
          ),
          badge(
            tr('playground.plannedExcludedBadge', '{{planned}} planned · {{excluded}} excluded', {
              planned: planned.length,
              excluded: excluded.length,
            }),
            'muted',
          ),
        ),
      );
      if (excluded.length > 0) {
        resultNodes.push(
          table(
            [
              tr('playground.colExcludedCand', 'Excluded candidate'),
              tr('playground.colStage', 'Stage'),
              tr('history.colProvider', 'Provider'),
              tr('routing.colReason', 'Reason'),
            ],
            excluded.map((e) => [
              mono(str(e.candidateId) ?? '?'),
              mono(String(num(e.stage) ?? 0)),
              mono(str(e.providerId) ?? '?'),
              badge(str(e.reason) ?? 'excluded', 'dashed'),
            ]),
          ),
        );
      }
      if (jev) {
        const opts = list(jev.options);
        const jevMode = str(jev.mode);
        const jevLatency = num(jev.latencyMs);
        const jevFallbackReason = str(jev.fallbackReason);
        const jevUncalibrated = jev.probabilities_calibrated === false;
        resultNodes.push(
          panel(
            'dash-slot',
            el(
              'div',
              'dash-strip',
              ...(jevMode
                ? [
                    badge(
                      jevMode === 'live'
                        ? tr('playground.jevModeLive', 'Live')
                        : tr('playground.jevModeSimulated', 'Simulated'),
                      jevMode === 'live' ? 'pass' : 'muted',
                    ),
                  ]
                : []),
              badge(
                tr('playground.jevChoiceBadge', 'Jev Choice: {{outcome}}', {
                  outcome: str(jev.outcome) ?? '?',
                }),
                'secure',
              ),
              ...(jevLatency !== undefined
                ? [
                    badge(
                      tr('playground.jevLatencyBadge', '{{ms}} ms', { ms: jevLatency }),
                      'muted',
                    ),
                  ]
                : []),
              ...(jevUncalibrated
                ? [badge(tr('playground.jevUncalibrated', 'Uncalibrated'), 'dashed')]
                : []),
              ...(jevFallbackReason
                ? [
                    badge(
                      tr('playground.jevFallbackReasonBadge', 'Reason: {{reason}}', {
                        reason: jevFallbackReason,
                      }),
                      'dashed',
                    ),
                  ]
                : []),
              badge(
                tr('playground.fallbackBadge', 'Fallback: {{strategy}}', {
                  strategy: str(jev.fallbackStrategy) ?? 'priority',
                }),
                'muted',
              ),
            ),
            ...opts.map((opt) => {
              const prob = typeof opt.probability === 'number' ? opt.probability : 0;
              const pct = Math.min(100, Math.max(0, Math.round(prob * 100)));
              const bar = svg('svg', {
                class: 'dash-wf-svg',
                viewBox: '0 0 100 10',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
              });
              bar.append(
                svg('rect', {
                  class: 'dash-wf-fill is-jev',
                  x: '0',
                  y: '0',
                  width: String(pct),
                  height: '10',
                  rx: '2',
                }),
              );
              return el(
                'div',
                'dash-wf-row',
                mono(str(opt.candidateId) ?? '?'),
                el('div', 'dash-wf-track', bar),
                mono(`${pct}%`),
              );
            }),
          ),
        );
      }
      if (attempts.length > 0) {
        resultNodes.push(
          el(
            'div',
            undefined,
            ...attempts.map((a) => {
              const ms = num(a.latencyMs) ?? 0;
              const statusVal = str(a.status) ?? 'failed';
              const ok = statusVal === 'succeeded';
              const skipped = statusVal === 'skipped';
              const pct = Math.max(4, Math.min(100, Math.round((ms / totalMs) * 100)));
              const bar = svg('svg', {
                class: 'dash-wf-svg',
                viewBox: '0 0 100 10',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
              });
              bar.append(
                svg('rect', {
                  class: ok
                    ? 'dash-wf-fill'
                    : skipped
                      ? 'dash-wf-fill is-jev'
                      : 'dash-wf-fill is-fail',
                  x: '0',
                  y: '0',
                  width: String(pct),
                  height: '10',
                  rx: '2',
                }),
              );
              const statusTag = ok
                ? 'HTTP 200 · OK'
                : skipped
                  ? tr('playground.skippedReason', 'skipped ({{reason}})', {
                      reason: str(a.fallbackReason) ?? 'unavailable',
                    })
                  : `HTTP ${num(a.httpStatus) ?? '?'} · ${str(a.disposition) ?? 'stop'} (${str(a.fallbackReason) ?? str(a.errorClass) ?? 'error'})`;
              return el(
                'div',
                'dash-wf-row',
                text(
                  'span',
                  undefined,
                  skipped
                    ? `Skipped ${str(a.candidateId) ?? '?'} (S${num(a.stage) ?? 0})`
                    : `#${num(a.attemptNumber) ?? 1} ${str(a.candidateId) ?? '?'} (S${num(a.stage) ?? 0})`,
                ),
                el('div', 'dash-wf-track', bar),
                text('span', 'dash-muted', `${ms}ms · ${statusTag}`),
              );
            }),
          ),
        );
      }
    } else {
      resultNodes.push(
        emptyState(
          tr('playground.readyTitle', 'Ready'),
          tr(
            'playground.readyDesc',
            'Configure a route and simulated failures above, then click Run dry-run plan.',
          ),
        ),
      );
    }

    const planCard = card(
      tr('playground.waterfallTitle', 'Step-by-step routing plan & trace waterfall'),
      tr('playground.waterfallTag', 'UNIFIED PLANNER'),
      ...resultNodes,
    );

    const traceRows = routingTraces.state === 'ready' ? routingTraces.data : [];
    const tracesCard = card(
      tr('playground.tracesTitle', 'Recent per-attempt routing traces'),
      tr('playground.tracesTag', 'NON-SECRET TELEMETRY'),
      traceRows.length === 0
        ? text(
            'p',
            'dash-muted',
            tr(
              'playground.tracesEmptyBuiltin',
              'No live routing traces recorded on this runtime yet.',
            ),
          )
        : table(
            [
              tr('playground.colRequestId', 'Request ID'),
              tr('models.colAlias', 'Alias'),
              tr('routing.fieldStrategy', 'Strategy'),
              tr('overview.activity.colOutcome', 'Outcome'),
              tr('history.colAttempts', 'Attempts'),
              tr('playground.colDuration', 'Duration'),
              tr('playground.colFinalTarget', 'Final Target'),
            ],
            traceRows.map((row) => [
              mono(str(row.requestId) ?? '?'),
              mono(str(row.modelAlias) ?? '?'),
              badge(str(row.strategy) ?? 'priority', 'secure'),
              badge(str(row.outcome) ?? '?', str(row.outcome) === 'succeeded' ? 'pass' : 'dashed'),
              mono(String(list(row.attempts).length)),
              mono(`${num(row.totalDurationMs) ?? 0}ms`),
              mono(str(row.finalCandidateId) ?? '—'),
            ]),
          ),
    );

    return [controlsCard, planCard, tracesCard];
  }

  function renderAccount(): DashboardNode[] {
    const isSso = session?.authMethod === 'sso';
    const canChangePassword = !isSso && session?.capabilities.passwordChange === true;
    const hasSessionsApi = session?.capabilities.accountSessions === true;

    let passwordCard: DashboardNode;
    if (isSso) {
      passwordCard = card(
        tr('account.changePasswordTitle', 'Change password'),
        tr('common.tagSsoAccount', 'SSO ACCOUNT'),
        emptyState(
          tr('account.managedBySso', 'Managed by SSO'),
          tr(
            'account.ssoPasswordDetail',
            'You signed in with SSO. Local password changes are only available for built-in standard accounts.',
          ),
        ),
      );
    } else if (!canChangePassword) {
      passwordCard = card(
        tr('account.changePasswordTitle', 'Change password'),
        tr('common.tagNotAvailable', 'NOT AVAILABLE'),
        emptyState(
          tr('common.notAvailable', 'Not available'),
          tr(
            'account.passwordUnavailableDetail',
            'Self-service password change requires IAM write support (IAMROUTER_MANAGEMENT_IAM_WRITES=1) on this runtime.',
          ),
        ),
      );
    } else {
      const currentPwInput = input(
        '',
        tr('account.currentPassword', 'Current password'),
        'password',
      );
      currentPwInput.setAttribute('data-field', 'account-current-password');
      currentPwInput.setAttribute('autocomplete', 'current-password');
      const newPwInput = input(
        '',
        tr('account.newPasswordPlaceholder', 'New password (12+ UTF-8 bytes)'),
        'password',
      );
      newPwInput.setAttribute('data-field', 'account-new-password');
      newPwInput.setAttribute('autocomplete', 'new-password');
      const confirmPwInput = input(
        '',
        tr('account.confirmNewPassword', 'Confirm new password'),
        'password',
      );
      confirmPwInput.setAttribute('data-field', 'account-confirm-password');
      confirmPwInput.setAttribute('autocomplete', 'new-password');
      const pwSubmitBtn = text(
        'button',
        'btn-primary btn-compact',
        tr('account.updatePassword', 'Update password'),
      );
      pwSubmitBtn.setAttribute('type', 'submit');
      pwSubmitBtn.disabled = busy;
      const pwForm = el(
        'form',
        'dash-form',
        field(tr('account.currentPassword', 'Current password'), currentPwInput),
        field(
          tr('account.newPassword', 'New password'),
          newPwInput,
          tr(
            'account.newPasswordHint',
            'Must be 12 to 1024 UTF-8 bytes, without NUL characters, and different from your current password.',
          ),
        ),
        field(tr('account.confirmNewPassword', 'Confirm new password'), confirmPwInput),
        el('div', 'dash-actions', pwSubmitBtn),
      );
      pwForm.addEventListener('submit', (event) => {
        event.preventDefault();
        if (busy) return;
        const cur = currentPwInput.value;
        const nextPw = newPwInput.value;
        const confirmPw = confirmPwInput.value;
        if (!cur) {
          accountPasswordNotice = {
            tone: 'error',
            text: tr('account.errEnterCurrentPassword', 'Enter your current password.'),
          };
          render();
          return;
        }
        const nextBytes = utf8ByteLength(nextPw);
        if (nextBytes < 12 || nextBytes > 1024 || nextPw.includes('\0')) {
          accountPasswordNotice = {
            tone: 'error',
            text: tr(
              'account.errPasswordBytes',
              'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
            ),
          };
          render();
          return;
        }
        if (nextPw !== confirmPw) {
          accountPasswordNotice = {
            tone: 'error',
            text: tr('account.errConfirmMismatch', 'New password confirmation does not match.'),
          };
          render();
          return;
        }
        if (nextPw === cur) {
          accountPasswordNotice = {
            tone: 'error',
            text: tr(
              'account.errSamePassword',
              'New password must be different from your current password.',
            ),
          };
          render();
          return;
        }
        currentPwInput.value = '';
        newPwInput.value = '';
        confirmPwInput.value = '';
        void (async () => {
          const res = await mutate('/management/v1/account/password', {
            currentPassword: cur,
            newPassword: nextPw,
          });
          if (res.state === 'idle') return;
          if (res.state === 'ready') {
            const payload = obj(res.data);
            const nextCsrf = str(payload?.csrf);
            if (nextCsrf && env.onSessionRotated) env.onSessionRotated(nextCsrf);
            const revokedOther = num(payload?.revokedOtherSessions) ?? 0;
            accountPasswordNotice = {
              tone: 'pass',
              text:
                revokedOther > 0
                  ? tr(
                      'account.passwordUpdatedRevoked',
                      'Password updated. Current session rotated and {{count}} other session(s) signed out.',
                      { count: integer(revokedOther) },
                    )
                  : tr('account.passwordUpdated', 'Password updated and current session rotated.'),
            };
            if (hasSessionsApi) await loadAccountSessions();
            else render();
          } else {
            accountPasswordNotice = {
              tone: 'error',
              text: trErr(
                res.errorCode,
                res.message ??
                  statusMessage(res.status, tr('subject.passwordChange', 'password change')).detail,
              ),
            };
            render();
          }
        })();
      });
      passwordCard = card(
        tr('account.changePasswordTitle', 'Change password'),
        tr('common.tagCsrfRotatesSession', 'CSRF · ROTATES SESSION'),
        notice(accountPasswordNotice),
        pwForm,
      );
    }

    let sessionsCard: DashboardNode;
    const loadedSessions = accountSessions;
    if (!hasSessionsApi) {
      sessionsCard = card(
        tr('account.sessionsTitle', 'Sessions'),
        tr('common.tagNotAvailable', 'NOT AVAILABLE'),
        emptyState(
          tr('common.notAvailable', 'Not available'),
          tr(
            'account.sessionsNotAvailable',
            'No session inventory or remote sign-out API exists. Sessions are process-local and end on sign-out, expiry or restart.',
          ),
        ),
      );
    } else if (loadedSessions.state === 'loading' || loadedSessions.state === 'idle') {
      sessionsCard = card(
        tr('account.activeSessionsTitle', 'Active sessions'),
        tr('common.tagLoading', 'LOADING'),
        loadingState(),
      );
    } else if (loadedSessions.state === 'error') {
      sessionsCard = card(
        tr('account.activeSessionsTitle', 'Active sessions'),
        tr('common.tagError', 'ERROR'),
        notice(accountSessionsNotice),
        errorState(loadedSessions.status, tr('subject.activeSessions', 'active sessions')),
      );
    } else if (loadedSessions.state === 'ready') {
      const items = loadedSessions.data;
      const otherCount = items.filter((item) => item.isCurrent !== true).length;
      const revokeOther = (scope: 'single' | 'others', sessionId?: string) => {
        if (busy) return;
        void (async () => {
          const res = await mutate(
            '/management/v1/account/sessions/revoke',
            scope === 'others' ? { scope: 'others' } : { scope: 'single', sessionId },
          );
          if (res.state === 'idle') return;
          if (res.state === 'ready') {
            const count = num(obj(res.data)?.revokedCount) ?? 0;
            accountSessionsNotice = {
              tone: 'pass',
              text:
                scope === 'others'
                  ? tr(
                      'account.revokedOthersNotice',
                      'Signed out {{count}} other active session(s).',
                      { count: integer(count) },
                    )
                  : tr('account.revokedSingleNotice', 'Revoked selected session.'),
            };
            await loadAccountSessions();
          } else {
            accountSessionsNotice = {
              tone: 'error',
              text: trErr(
                res.errorCode,
                res.message ??
                  statusMessage(res.status, tr('subject.sessionRevocation', 'session revocation'))
                    .detail,
              ),
            };
            render();
          }
        })();
      };
      const sessionRows = items.map((item) => {
        const sid = str(item.sessionId) ?? '';
        const masked = str(item.maskedId) ?? sid;
        const isSsoRow = str(item.authMethod) === 'sso';
        const method = isSsoRow ? tr('common.sso', 'SSO') : tr('common.standard', 'Standard');
        const isCurrent = item.isCurrent === true;
        const revokeBtn = button(tr('common.revoke', 'Revoke'), 'inline-switch-btn', () =>
          revokeOther('single', sid),
        );
        revokeBtn.setAttribute('data-action', `revoke-session:${sid}`);
        revokeBtn.disabled = busy;
        return [
          mono(masked),
          badge(method, isSsoRow ? 'secure' : 'muted'),
          text('span', 'mono', utc(item.createdAt)),
          text('span', 'mono', utc(item.lastSeenAt)),
          text('span', 'mono', utc(item.expiresAt)),
          isCurrent ? badge(tr('common.current', 'Current'), 'pass') : revokeBtn,
        ];
      });
      const signOutOthersBtn = button(
        tr('account.signOutOtherSessions', 'Sign out all other sessions'),
        'btn-secondary btn-compact',
        () => revokeOther('others'),
      );
      signOutOthersBtn.setAttribute('data-action', 'revoke-other-sessions');
      signOutOthersBtn.disabled = busy || otherCount === 0;
      sessionsCard = card(
        tr('account.activeSessionsTitle', 'Active sessions'),
        tr('account.sessionsLiveTag', '{{count}} LIVE', { count: integer(items.length) }),
        notice(accountSessionsNotice),
        el(
          'div',
          'dash-actions',
          button(tr('account.refreshSessions', 'Refresh sessions'), 'inline-switch-btn', () => {
            void loadAccountSessions();
          }),
          signOutOthersBtn,
        ),
        items.length === 0
          ? emptyState(
              tr('account.noActiveSessionsTitle', 'No active sessions'),
              tr('account.noActiveSessionsDetail', 'No live management sessions were returned.'),
            )
          : table(
              [
                tr('account.colSession', 'Session'),
                tr('account.colMethod', 'Method'),
                tr('account.colCreated', 'Created'),
                tr('account.colLastSeen', 'Last seen'),
                tr('account.colExpires', 'Expires'),
                tr('account.colAction', 'Action'),
              ],
              sessionRows,
            ),
      );
    } else {
      sessionsCard = card(
        tr('account.activeSessionsTitle', 'Active sessions'),
        tr('common.tagLoading', 'LOADING'),
        loadingState(),
      );
    }

    return [
      el(
        'div',
        'dash-grid-2',
        card(
          tr('account.authenticatedPrincipal', 'Authenticated principal'),
          tr('common.tagLiveRead', 'LIVE READ'),
          definitions([
            [tr('account.fieldPrincipalId', 'Principal ID'), mono(session?.principalId ?? '')],
            [tr('account.fieldKind', 'Kind'), mono('human')],
            [
              tr('account.fieldAuthMethod', 'Auth method'),
              badge(
                isSso
                  ? tr('shell.authSso', 'AUTH: SSO')
                  : tr('shell.authStandard', 'AUTH: STANDARD'),
                'secure',
              ),
            ],
            [
              tr('account.fieldSessionPolicy', 'Session policy'),
              text(
                'span',
                undefined,
                isSso
                  ? tr(
                      'account.sessionPolicySso',
                      'Absolute lifetime ≤ 300 s from the identity token; no sliding refresh.',
                    )
                  : tr(
                      'account.sessionPolicyStandard',
                      '15 minutes idle, 8 hours absolute; restart invalidates every session.',
                    ),
              ),
            ],
            [
              tr('account.fieldIamScope', 'IAM scope'),
              text(
                'span',
                undefined,
                tr(
                  'account.iamScopeNote',
                  'Signing in grants no rights. usage:ReadAll, audit:Read, routing:* and iam:Manage are evaluated per request.',
                ),
              ),
            ],
          ]),
          el(
            'div',
            'dash-actions',
            button(tr('shell.signOut', 'Sign out'), 'btn-secondary btn-compact', () =>
              env.signOut(),
            ),
          ),
        ),
        passwordCard,
      ),
      sessionsCard,
      card(
        tr('account.offlineImportTitle', 'Offline provider account import (#1125)'),
        tr('common.tagHonestBoundary', 'HONEST BOUNDARY'),
        panel(
          'dash-slot',
          text(
            'p',
            'dash-muted',
            tr(
              'account.offlineImportDetail',
              'Provider account import runs only through the offline operator CLI (npm run protected-import). It stages strictly inactive rows and never accepts secrets in the browser.',
            ),
          ),
          definitions([
            [
              tr('account.snapshotStatus', 'Snapshot status'),
              badge(tr('account.httpSummaryNotWired', 'HTTP summary not wired'), 'dashed'),
            ],
            [
              tr('account.credentialHealth', 'Credential health'),
              badge(tr('common.unknown', 'Unknown'), 'dashed'),
            ],
          ]),
        ),
      ),
      session?.capabilities.iam
        ? card(
            tr('account.iamAdminTitle', 'IAM administration'),
            tr('common.tagAvailable', 'AVAILABLE'),
            text(
              'p',
              'dash-muted',
              tr(
                'account.iamAdminDetail',
                'Manage Users, Groups, assumable Roles, versioned JSON Policies, and the Policy Simulator from the IAM section.',
              ),
            ),
          )
        : card(
            tr('account.operatorAccountsTitle', 'Operator accounts & IAM policy'),
            tr('common.tagNotAvailable', 'NOT AVAILABLE'),
            emptyState(
              tr('common.notAvailable', 'Not available'),
              tr(
                'account.operatorAccountsDetail',
                'Accounts are enrolled with the operator CLI; IAM policy editing is not configured on this server.',
              ),
            ),
          ),
    ];
  }

  function renderSettings(): DashboardNode[] {
    const activeLocale: 'en' | 'ko' = env.i18n ? env.i18n.getLocale() : 'en';
    const activeThemePref: 'system' | 'light' | 'dark' = env.theme
      ? env.theme.getPreference()
      : 'system';
    const resolvedTheme: 'light' | 'dark' = env.theme ? env.theme.getResolved() : 'light';

    const localeOptions: readonly { id: 'ko' | 'en'; title: string; subtitle: string }[] = [
      { id: 'ko', title: tr('lang.ko', '한국어'), subtitle: 'Korean (ko)' },
      { id: 'en', title: tr('lang.en', 'English'), subtitle: 'English (en)' },
    ];
    const localeGroup = el('div', 'settings-option-grid');
    localeGroup.setAttribute('role', 'group');
    localeGroup.setAttribute('aria-label', tr('lang.switchAria', 'Select interface language'));
    for (const opt of localeOptions) {
      const btn = el(
        'button',
        'settings-option-card',
        text('span', 'settings-option-title', opt.title),
        text('span', 'settings-option-desc mono', opt.subtitle),
      );
      btn.setAttribute('type', 'button');
      btn.setAttribute('data-locale-option', opt.id);
      btn.setAttribute('aria-pressed', String(activeLocale === opt.id));
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        if (env.i18n) {
          env.i18n.setLocale(opt.id);
          if (!env.i18n.subscribe) render();
        } else {
          render();
        }
      });
      localeGroup.append(btn);
    }

    const themeOptions: readonly {
      id: 'system' | 'light' | 'dark';
      title: string;
      desc: string;
    }[] = [
      {
        id: 'system',
        title: tr('theme.system', 'System'),
        desc: tr('theme.systemDesc', 'Follow your operating system color scheme automatically.'),
      },
      {
        id: 'light',
        title: tr('theme.light', 'Light'),
        desc: tr('theme.lightDesc', 'Clean high-contrast light surfaces for bright environments.'),
      },
      {
        id: 'dark',
        title: tr('theme.dark', 'Dark'),
        desc: tr('theme.darkDesc', 'High-contrast dark surfaces designed for low-glare reading.'),
      },
    ];
    const themeGroup = el('div', 'settings-option-grid');
    themeGroup.setAttribute('role', 'group');
    themeGroup.setAttribute('aria-label', tr('theme.switchAria', 'Select color theme'));
    for (const opt of themeOptions) {
      const btn = el(
        'button',
        'settings-option-card',
        text('span', 'settings-option-title', opt.title),
        text('span', 'settings-option-desc', opt.desc),
      );
      btn.setAttribute('type', 'button');
      btn.setAttribute('data-theme-option', opt.id);
      btn.setAttribute('aria-pressed', String(activeThemePref === opt.id));
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        if (env.theme) {
          env.theme.setPreference(opt.id);
          if (!env.theme.subscribe) render();
        } else {
          render();
        }
      });
      themeGroup.append(btn);
    }

    return [
      card(
        tr('lang.cardTitle', 'Language'),
        tr('lang.cardTag', 'BROWSER LOCAL'),
        text(
          'p',
          'dash-muted',
          tr(
            'lang.cardDescription',
            'Choose the display language for the management login screen and console. Saved only in this browser.',
          ),
        ),
        localeGroup,
        text(
          'p',
          'dash-kpi-foot',
          tr(
            'lang.autoDetectedNote',
            'On first visit, your browser language is detected automatically (ko* → 한국어, otherwise English).',
          ),
        ),
      ),
      card(
        tr('theme.cardTitle', 'Theme'),
        tr('theme.cardTag', 'APPEARANCE'),
        text(
          'p',
          'dash-muted',
          tr(
            'theme.cardDescription',
            'Choose between System, Light, and Dark appearance. Saved only in this browser.',
          ),
        ),
        themeGroup,
        el(
          'div',
          'dash-badges',
          badge(
            tr('theme.effectiveStatus', 'Effective theme: {{resolved}}', {
              resolved:
                resolvedTheme === 'dark' ? tr('theme.dark', 'Dark') : tr('theme.light', 'Light'),
            }),
            'secure',
          ),
        ),
      ),
      el(
        'div',
        'dash-notice is-info',
        badge(tr('common.info', 'Info'), 'muted'),
        text(
          'span',
          'dash-state-text',
          tr(
            'settings.localOnlyNote',
            'Language and theme preferences are stored locally in this browser only and never sent to the server or mixed with authentication state.',
          ),
        ),
      ),
    ];
  }

  function renderIam(): DashboardNode[] {
    const canWrite =
      session?.capabilities.iamWrites === true &&
      (session.permissions === undefined ||
        session.permissions.iamWrite ||
        session.permissions.isAdmin);

    const fallbackCategories = [
      'Routes & Models',
      'Providers & Keys',
      'Proxy Tokens',
      'IAM & Access',
      'Usage & Overview',
      'Audit & Logs',
    ];
    const fallbackActions: readonly {
      id: string;
      label: string;
      category: string;
      resourcePrefix: string;
    }[] = [
      {
        id: 'route:Invoke',
        label: 'Invoke routes',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::route/*',
      },
      {
        id: 'model:Use',
        label: 'Use upstream models',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::model/*',
      },
      {
        id: 'jev:Ask',
        label: 'Ask Jev selector',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::route/*',
      },
      {
        id: 'route:Read',
        label: 'Read routing config',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::route/*',
      },
      {
        id: 'route:Write',
        label: 'Write routing drafts',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::route/*',
      },
      {
        id: 'route:Publish',
        label: 'Publish routing config',
        category: 'Routes & Models',
        resourcePrefix: 'arn:iamrouter::route/*',
      },
      {
        id: 'llm:InvokeModel',
        label: 'Invoke model (legacy)',
        category: 'Routes & Models',
        resourcePrefix: 'model:*',
      },
      {
        id: 'provider:Use',
        label: 'Use inference providers',
        category: 'Providers & Keys',
        resourcePrefix: 'arn:iamrouter::provider/*',
      },
      {
        id: 'provider:Write',
        label: 'Manage provider accounts & keys',
        category: 'Providers & Keys',
        resourcePrefix: 'arn:iamrouter::provider/*',
      },
      {
        id: 'llm:UseProvider',
        label: 'Use provider (legacy)',
        category: 'Providers & Keys',
        resourcePrefix: 'provider:*',
      },
      {
        id: 'routing:ReadConfiguration',
        label: 'Read routing & registry',
        category: 'Providers & Keys',
        resourcePrefix: 'routing-configuration:organization',
      },
      {
        id: 'routing:WriteConfiguration',
        label: 'Write routing & providers',
        category: 'Providers & Keys',
        resourcePrefix: 'routing-configuration:organization',
      },
      {
        id: 'routing:PublishConfiguration',
        label: 'Publish routing revision',
        category: 'Providers & Keys',
        resourcePrefix: 'routing-configuration:organization',
      },
      {
        id: 'token:ManageSelf',
        label: 'Manage own API keys',
        category: 'Proxy Tokens',
        resourcePrefix: 'arn:iamrouter::user/${iam:username}',
      },
      {
        id: 'token:Manage',
        label: 'Manage all API keys',
        category: 'Proxy Tokens',
        resourcePrefix: 'arn:iamrouter::user/*',
      },
      {
        id: 'iam:Read',
        label: 'Read IAM configuration',
        category: 'IAM & Access',
        resourcePrefix: 'arn:iamrouter::iam/*',
      },
      {
        id: 'iam:Write',
        label: 'Write IAM configuration',
        category: 'IAM & Access',
        resourcePrefix: 'arn:iamrouter::iam/*',
      },
      {
        id: 'iam:AssumeRole',
        label: 'Assume temporary role',
        category: 'IAM & Access',
        resourcePrefix: 'arn:iamrouter::role/*',
      },
      {
        id: 'iam:Manage',
        label: 'Manage IAM (legacy)',
        category: 'IAM & Access',
        resourcePrefix: 'arn:iamrouter::iam/*',
      },
      {
        id: 'usage:ReadSelf',
        label: 'Read own usage & overview',
        category: 'Usage & Overview',
        resourcePrefix: 'arn:iamrouter::user/${iam:username}',
      },
      {
        id: 'usage:ReadAll',
        label: 'Read organization usage',
        category: 'Usage & Overview',
        resourcePrefix: '*',
      },
      {
        id: 'reservations:ReadSelf',
        label: 'Read own quota reservations',
        category: 'Usage & Overview',
        resourcePrefix: 'principal:${iam:username}',
      },
      {
        id: 'health:Read',
        label: 'Read gateway health',
        category: 'Usage & Overview',
        resourcePrefix: '*',
      },
      { id: 'audit:Read', label: 'Read audit logs', category: 'Audit & Logs', resourcePrefix: '*' },
    ];
    const fallbackOperators: readonly { id: string; label: string; valueType: string }[] = [
      { id: 'NumericEquals', label: 'Numeric Equals (=)', valueType: 'number' },
      { id: 'NumericNotEquals', label: 'Numeric Not Equals (≠)', valueType: 'number' },
      { id: 'NumericLessThan', label: 'Numeric Less Than (<)', valueType: 'number' },
      { id: 'NumericLessThanEquals', label: 'Numeric Less Than or Equal (≤)', valueType: 'number' },
      { id: 'NumericGreaterThan', label: 'Numeric Greater Than (>)', valueType: 'number' },
      {
        id: 'NumericGreaterThanEquals',
        label: 'Numeric Greater Than or Equal (≥)',
        valueType: 'number',
      },
      { id: 'StringEquals', label: 'String Equals', valueType: 'string' },
      { id: 'StringNotEquals', label: 'String Not Equals', valueType: 'string' },
      { id: 'StringLike', label: 'String Like (glob *)', valueType: 'string' },
      { id: 'StringNotLike', label: 'String Not Like (glob *)', valueType: 'string' },
      { id: 'Bool', label: 'Boolean', valueType: 'boolean' },
      { id: 'IpAddress', label: 'IP Address / CIDR', valueType: 'cidr' },
      { id: 'NotIpAddress', label: 'Not IP Address / CIDR', valueType: 'cidr' },
    ];
    const fallbackConditionKeys: readonly {
      id: string;
      label: string;
      valueType: string;
      placeholder: string;
    }[] = [
      {
        id: 'iam:SpendTodayUsd',
        label: 'Daily Spend (USD)',
        valueType: 'number',
        placeholder: '5.0',
      },
      {
        id: 'iam:RequestsLastMinute',
        label: 'Requests / Minute',
        valueType: 'number',
        placeholder: '30',
      },
      { id: 'iam:RequestsToday', label: 'Requests Today', valueType: 'number', placeholder: '500' },
      {
        id: 'iam:InputTokens',
        label: 'Estimated Input Tokens',
        valueType: 'number',
        placeholder: '200000',
      },
      {
        id: 'jev:CallsToday',
        label: 'Jev Decisions Today',
        valueType: 'number',
        placeholder: '1000',
      },
      {
        id: 'jev:PromptShared',
        label: 'Jev Prompt Shared',
        valueType: 'boolean',
        placeholder: 'true',
      },
      { id: 'sso:Group', label: 'SSO Group', valueType: 'string', placeholder: 'engineering' },
      {
        id: 'iam:SourceIp',
        label: 'Client Source IP / CIDR',
        valueType: 'cidr',
        placeholder: '10.0.0.0/8',
      },
    ];
    const fallbackTemplates: readonly {
      id: string;
      name: string;
      category: string;
      description: string;
      document: Json;
    }[] = [
      {
        id: 'DenyHighCostModels',
        name: 'Deny High-Cost Models',
        category: 'Guardrail',
        description:
          'Block frontier high-cost models (Opus, o1/o3-pro) while allowing standard models.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'DenyFrontierHighCostModels',
              Effect: 'Deny',
              Action: ['model:Use', 'llm:InvokeModel'],
              Resource: [
                'arn:iamrouter::model/anthropic/claude-opus*',
                'arn:iamrouter::model/openai/o1*',
                'arn:iamrouter::model/openai/o3-pro*',
                'model:anthropic/claude-opus*',
                'model:claude-opus*',
                'model:openai/o1*',
                'model:openai/o3-pro*',
              ],
            },
          ],
        },
      },
      {
        id: 'DailyBudgetCap',
        name: 'Daily Budget Cap ($5)',
        category: 'Guardrail',
        description: 'Explicitly deny route invocation once daily spend reaches $5 USD.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'StopAtDailyBudget',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
            },
          ],
        },
      },
      {
        id: 'RateLimitGuardrail',
        name: 'Per-Minute Rate Limit',
        category: 'Guardrail',
        description: 'Explicitly deny route invocation above 30 requests per minute.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'SlowDownBurstTraffic',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThan: { 'iam:RequestsLastMinute': 30 } },
            },
          ],
        },
      },
      {
        id: 'InputTokenLimit',
        name: 'Input Token Ceiling (200K)',
        category: 'Guardrail',
        description: 'Block oversized prompts exceeding 200,000 estimated input tokens.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'CapInputTokens',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThan: { 'iam:InputTokens': 200000 } },
            },
          ],
        },
      },
      {
        id: 'RestrictToCorporateIp',
        name: 'Corporate Network Only',
        category: 'Guardrail',
        description: 'Deny route invocation from outside trusted private CIDR ranges.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'RequirePrivateNetwork',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NotIpAddress: { 'iam:SourceIp': ['10.0.0.0/8', '192.168.0.0/16'] } },
            },
          ],
        },
      },
      {
        id: 'RouteInvokeScoped',
        name: 'Scoped Developer Route Access',
        category: 'Access',
        description:
          'Allow calling auto and auto:coding routes across approved models and providers.',
        document: {
          Version: '2026-12-17',
          Statement: [
            {
              Sid: 'CallApprovedRoutes',
              Effect: 'Allow',
              Action: ['route:Invoke', 'jev:Ask', 'llm:InvokeModel'],
              Resource: [
                'arn:iamrouter::route/auto',
                'arn:iamrouter::route/auto:coding',
                'model:auto',
                'model:auto:coding',
              ],
            },
            {
              Sid: 'UseApprovedTargets',
              Effect: 'Allow',
              Action: ['model:Use', 'provider:Use', 'llm:UseProvider'],
              Resource: ['arn:iamrouter::model/*', 'arn:iamrouter::provider/*', 'provider:*'],
            },
          ],
        },
      },
    ];

    const catData = iamCatalog.state === 'ready' ? iamCatalog.data : undefined;
    const actionCategories =
      catData && strings(catData.actionCategories).length > 0
        ? strings(catData.actionCategories)
        : fallbackCategories;
    const catalogActions =
      catData && list(catData.actions).length > 0
        ? list(catData.actions).map((a) => ({
            id: str(a.id) ?? '',
            label: str(a.label) ?? str(a.id) ?? '',
            category: str(a.category) ?? 'Other',
            resourcePrefix: str(a.resourcePrefix) ?? '*',
          }))
        : fallbackActions;
    const catalogOperators =
      catData && list(catData.conditionOperators).length > 0
        ? list(catData.conditionOperators).map((o) => ({
            id: str(o.id) ?? '',
            label: str(o.label) ?? str(o.id) ?? '',
            valueType: str(o.valueType) ?? 'string',
          }))
        : fallbackOperators;
    const catalogConditionKeys =
      catData && list(catData.conditionKeys).length > 0
        ? list(catData.conditionKeys).map((k) => ({
            id: str(k.id) ?? '',
            label: str(k.label) ?? str(k.id) ?? '',
            valueType: str(k.valueType) ?? 'string',
            placeholder: str(k.placeholder) ?? '',
          }))
        : fallbackConditionKeys;
    const catalogTemplates =
      catData && list(catData.templates).length > 0
        ? list(catData.templates).map((t) => ({
            id: str(t.id) ?? '',
            name: str(t.name) ?? str(t.id) ?? '',
            category: str(t.category) ?? 'Guardrail',
            description: str(t.description) ?? '',
            document: obj(t.document) ?? {},
          }))
        : fallbackTemplates;

    const liveModelAliases =
      models.state === 'ready'
        ? models.data
            .map((m) => str(m.id) ?? '')
            .filter(Boolean)
            .slice(0, 8)
        : [];
    const resourceQuickChips = [
      '*',
      'arn:iamrouter::route/*',
      ...liveModelAliases.map((alias) => `arn:iamrouter::route/${alias}`),
      'arn:iamrouter::model/*',
      'arn:iamrouter::provider/*',
      'routing-configuration:organization',
      'arn:iamrouter::user/${iam:username}',
      'arn:iamrouter::user/*',
      'arn:iamrouter::iam/settings',
    ].filter((val, idx, arr) => arr.indexOf(val) === idx);

    const usersList = iamUsers.state === 'ready' ? iamUsers.data : [];
    const groupsList = iamGroups.state === 'ready' ? iamGroups.data : [];
    const rolesList = iamRoles.state === 'ready' ? iamRoles.data : [];
    const policiesList = iamPolicies.state === 'ready' ? iamPolicies.data : [];

    const asStrArr = (raw: unknown): string[] =>
      Array.isArray(raw)
        ? raw.filter((x): x is string => typeof x === 'string')
        : typeof raw === 'string' && raw
          ? [raw]
          : [];
    const shortRes = (r: string) =>
      r === '*' ? tr('iam.allResources', 'All resources') : r.replace(/^arn:iamrouter::/u, '');
    const locPolicyDesc = (pid: string, kind: string, desc: string): string =>
      kind === 'managed' ? tr(`managedPolicy.${pid}.desc`, desc) : desc;
    const locActionCat = (cat: string): string => tr(`actionCategory.${cat}`, cat);
    const locActionLabel = (id: string, label: string): string => tr(`action.${id}`, label);
    const locCondOpLabel = (id: string, label: string): string => tr(`conditionOp.${id}`, label);
    const locCondKeyLabel = (id: string, label: string): string => tr(`conditionKey.${id}`, label);
    const locTplName = (id: string, name: string): string => tr(`template.${id}.name`, name);
    const locTplDesc = (id: string, desc: string): string => tr(`template.${id}.desc`, desc);
    const locTplCat = (cat: string): string => tr(`templateCategory.${cat}`, cat);
    const summarizeStmt = (s: Json): string => {
      const acts = asStrArr(s.Action);
      const ress = asStrArr(s.Resource);
      const actText =
        acts.length === 0
          ? tr('iam.noAction', 'No action')
          : acts.slice(0, 2).join(', ') + (acts.length > 2 ? ` +${acts.length - 2}` : '');
      const resText =
        ress.length === 0
          ? '*'
          : ress.slice(0, 2).map(shortRes).join(', ') +
            (ress.length > 2 ? ` +${ress.length - 2}` : '');
      const condObj = obj(s.Condition);
      const condSuffix =
        condObj && Object.keys(condObj).length > 0
          ? ` · ${tr('iam.summaryIf', 'if {{keys}}', { keys: Object.keys(condObj).join(', ') })}`
          : '';
      return `${actText} → ${resText}${condSuffix}`;
    };

    const subtabs = el('div', 'iam-subtabs');
    subtabs.setAttribute('role', 'tablist');
    for (const [key, label] of [
      ['users', tr('iam.tabUsers', 'Users ({{count}})', { count: usersList.length })],
      ['groups', tr('iam.tabGroups', 'Groups ({{count}})', { count: groupsList.length })],
      ['roles', tr('iam.tabRoles', 'Roles ({{count}})', { count: rolesList.length })],
      ['policies', tr('iam.tabPolicies', 'Policies ({{count}})', { count: policiesList.length })],
      ['simulator', tr('iam.tabSimulator', 'Policy Simulator')],
    ] as const) {
      const btn = button(label, 'iam-subtab', () => {
        iamTab = key;
        iamNotice = undefined;
        render();
      });
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(iamTab === key));
      btn.setAttribute('data-iam-tab', key);
      subtabs.append(btn);
    }

    const headerActions = el(
      'div',
      'dash-actions',
      button(tr('iam.refreshIam', 'Refresh IAM'), 'inline-switch-btn', () => void loadIamAll()),
    );

    async function iamMutate(
      path: string,
      body: unknown,
      successMsg: string,
      onSuccess?: () => void,
    ) {
      if (busy) return;
      const res = await mutate(path, body);
      if (res.state === 'idle') return;
      if (res.state === 'ready') {
        iamNotice = { tone: 'pass', text: successMsg };
        if (onSuccess) onSuccess();
        await loadIamAll();
      } else {
        iamNotice = {
          tone: 'error',
          text:
            res.status === 409
              ? tr(
                  'iam.conflictDetail',
                  'Conflict: action blocked (e.g., last-admin lockout protection, duplicate ID, or attached/managed policy).',
                )
              : trErr(
                  res.errorCode,
                  statusMessage(res.status, tr('subject.iamMutation', 'IAM mutation')).detail,
                ),
        };
        render();
      }
    }

    const openPolicyInEditor = (pol: Json) => {
      const pid = str(pol.policyId) ?? '';
      iamSelectedPolicy = pid;
      iamEditorDoc = JSON.parse(JSON.stringify(obj(pol.document) ?? {})) as Json;
      iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
      iamEditorBaselineText = iamEditorText;
      iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
      iamImpactPreview = undefined;
      iamActionPickerOpen = null;
      iamActionSearch = '';
      iamTab = 'policies';
      render();
    };

    const uniqueCustomPolicyId = (base: string): string => {
      const existing = new Set(policiesList.map((p) => str(p.policyId) ?? ''));
      const cleanBase = base.replace(/[^A-Za-z0-9._-]/gu, '') || 'CustomPolicy';
      if (!existing.has(cleanBase)) return cleanBase;
      const customCandidate = `${cleanBase}-Custom`;
      if (!existing.has(customCandidate)) return customCandidate;
      let idx = 2;
      while (existing.has(`${customCandidate}-${idx}`)) idx++;
      return `${customCandidate}-${idx}`;
    };

    const clonePolicyAsCustom = (sourceId: string, sourceDesc: string, sourceDoc: Json) => {
      if (!canWrite) return;
      const nextId = uniqueCustomPolicyId(`${sourceId}-Custom`);
      void iamMutate(
        '/management/v1/iam/policies/write',
        {
          action: 'create',
          policyId: nextId,
          description: sourceDesc
            ? `Cloned from ${sourceId}: ${sourceDesc}`
            : `Cloned from ${sourceId}`,
          document: sourceDoc,
        },
        tr('iam.clonedNotice', 'Cloned {{sourceId}} into custom policy {{nextId}}.', {
          sourceId,
          nextId,
        }),
        () => {
          iamSelectedPolicy = nextId;
          iamEditorDoc = JSON.parse(JSON.stringify(sourceDoc)) as Json;
          iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
          iamEditorBaselineText = iamEditorText;
          iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
          iamTab = 'policies';
        },
      );
    };

    const selectEl = (options: readonly [string, string][], selected: string) => {
      const s = el('select', 'input');
      for (const [val, lbl] of options) {
        const o = text('option', undefined, lbl);
        o.setAttribute('value', val);
        if (val === selected) o.setAttribute('selected', 'selected');
        s.append(o);
      }
      s.value = selected;
      return s;
    };

    /** Searchable multi-policy picker showing Managed vs Custom badges, Allow/Deny summaries, and instant Attach/Detach. */
    function renderPolicyPicker(
      scope: 'user' | 'group' | 'role',
      attachedIds: readonly string[],
      onAttach: (policyId: string) => void,
      onDetach: (policyId: string) => void,
    ): DashboardNode {
      const getSearch = () =>
        scope === 'user'
          ? iamUserPolicySearch
          : scope === 'group'
            ? iamGroupPolicySearch
            : iamRolePolicySearch;
      const setSearch = (v: string) => {
        if (scope === 'user') iamUserPolicySearch = v;
        else if (scope === 'group') iamGroupPolicySearch = v;
        else iamRolePolicySearch = v;
      };
      const getFilter = () =>
        scope === 'user'
          ? iamUserPolicyFilter
          : scope === 'group'
            ? iamGroupPolicyFilter
            : iamRolePolicyFilter;
      const setFilter = (f: 'all' | 'managed' | 'custom') => {
        if (scope === 'user') iamUserPolicyFilter = f;
        else if (scope === 'group') iamGroupPolicyFilter = f;
        else iamRolePolicyFilter = f;
      };

      const searchInput = input(
        getSearch(),
        tr('iam.pickerSearchPlaceholder', 'Search policies by name, action, or description…'),
      );
      searchInput.setAttribute('data-iam-policy-search', scope);
      searchInput.setAttribute('class', 'input v4-picker-search');

      const listContainer = el('div', 'v4-picker-list');
      const renderList = () => {
        const q = getSearch().trim().toLowerCase();
        const filt = getFilter();
        const matched = policiesList
          .filter((p) => {
            const kind = str(p.kind) ?? 'custom';
            if (filt !== 'all' && kind !== filt) return false;
            if (!q) return true;
            const pid = str(p.policyId) ?? '';
            const desc = locPolicyDesc(pid, kind, str(p.description) ?? '');
            const hay =
              `${pid} ${str(p.description) ?? ''} ${desc} ${JSON.stringify(p.document ?? {})}`.toLowerCase();
            return hay.includes(q);
          })
          .sort((a, b) => {
            const aAtt = attachedIds.includes(str(a.policyId) ?? '') ? 0 : 1;
            const bAtt = attachedIds.includes(str(b.policyId) ?? '') ? 0 : 1;
            return aAtt - bAtt || (str(a.policyId) ?? '').localeCompare(str(b.policyId) ?? '');
          });

        if (matched.length === 0) {
          listContainer.replaceChildren(
            emptyState(
              tr('iam.pickerNoMatchTitle', 'No matching policies'),
              tr(
                'iam.pickerNoMatchDetail',
                'Adjust your search or filter to see available policies.',
              ),
            ),
          );
          return;
        }

        const nodes = matched.map((p) => {
          const pid = str(p.policyId) ?? '';
          const kind = str(p.kind) ?? 'custom';
          const ver = str(p.version) ?? 'v1';
          const desc = locPolicyDesc(pid, kind, str(p.description) ?? '');
          const isAttached = attachedIds.includes(pid);
          const docObj = obj(p.document);
          const stmts = list(docObj?.Statement);
          const allowCount = stmts.filter((s) => str(s.Effect) === 'Allow').length;
          const denyCount = stmts.filter((s) => str(s.Effect) === 'Deny').length;

          const topRow = el(
            'div',
            'v4-pkl-top',
            button(pid, 'link-btn mono', () => openPolicyInEditor(p)),
            badge(
              kind === 'managed' ? tr('common.managed', 'Managed') : tr('common.custom', 'Custom'),
              kind === 'managed' ? 'secure' : 'muted',
            ),
            badge(ver, 'muted'),
            allowCount > 0
              ? badge(tr('iam.allowCountBadge', '{{count}} Allow', { count: allowCount }), 'pass')
              : null,
            denyCount > 0
              ? badge(tr('iam.denyCountBadge', '{{count}} Deny', { count: denyCount }), 'error')
              : null,
          );
          const summaryRow = el(
            'div',
            'v4-pkl-summary',
            text(
              'span',
              undefined,
              desc ||
                (stmts[0] ? summarizeStmt(stmts[0]) : tr('iam.noStatements', 'No statements')),
            ),
          );
          const actionBtn = canWrite
            ? isAttached
              ? (() => {
                  const b = button(
                    tr('common.detach', 'Detach'),
                    'inline-switch-btn is-danger',
                    () => onDetach(pid),
                  );
                  b.setAttribute('data-detach-policy', pid);
                  return b;
                })()
              : (() => {
                  const b = button(tr('common.attach', '+ Attach'), 'btn-primary btn-compact', () =>
                    onAttach(pid),
                  );
                  b.setAttribute('data-attach-policy', pid);
                  return b;
                })()
            : isAttached
              ? badge(tr('common.attached', 'Attached'), 'pass')
              : null;

          return el(
            'div',
            `v4-pkl-row${isAttached ? ' is-attached' : ''}`,
            el('div', 'v4-pkl-info', topRow, summaryRow),
            actionBtn,
          );
        });
        listContainer.replaceChildren(...nodes);
      };

      searchInput.addEventListener('input', () => {
        setSearch(searchInput.value);
        renderList();
      });

      const filterSeg = el('div', 'v4-seg');
      filterSeg.setAttribute('role', 'group');
      for (const [f, lbl] of [
        ['all', tr('common.all', 'All')],
        ['managed', tr('common.managed', 'Managed')],
        ['custom', tr('common.custom', 'Custom')],
      ] as const) {
        const fb = button(lbl, 'v4-seg-btn', () => {
          setFilter(f);
          render();
        });
        fb.setAttribute('aria-pressed', String(getFilter() === f));
        filterSeg.append(fb);
      }

      renderList();
      return el(
        'div',
        'v4-picker',
        el('div', 'v4-picker-bar', searchInput, filterSeg),
        listContainer,
      );
    }

    /** v4 Side-by-side Composed Deny vs Allow summary across attached policies. */
    function renderComposedSummary(
      attachedPolicyIds: readonly string[],
      extraInlinePolicies: readonly Json[] = [],
      groupPolicyPairs: readonly { groupId: string; policyIds: readonly string[] }[] = [],
    ): DashboardNode {
      const items: { source: string; policyId: string; stmt: Json }[] = [];
      const pushPolicy = (source: string, policyId: string) => {
        const pol = policiesList.find((p) => str(p.policyId) === policyId);
        const stmts = list(obj(pol?.document)?.Statement);
        for (const s of stmts) items.push({ source, policyId, stmt: s });
      };
      for (const pid of attachedPolicyIds) pushPolicy(tr('common.direct', 'Direct'), pid);
      for (const grp of groupPolicyPairs) {
        for (const pid of grp.policyIds)
          pushPolicy(tr('iam.groupSource', 'Group {{groupId}}', { groupId: grp.groupId }), pid);
      }
      for (const inl of extraInlinePolicies) {
        const nm = str(inl.name) ?? 'inline';
        for (const s of list(obj(inl.document)?.Statement)) {
          items.push({ source: tr('common.inline', 'Inline'), policyId: nm, stmt: s });
        }
      }
      const denies = items.filter((x) => str(x.stmt.Effect) === 'Deny');
      const allows = items.filter((x) => str(x.stmt.Effect) === 'Allow');
      const buildCol = (effect: 'Deny' | 'Allow', title: string, sub: string, rows: typeof items) =>
        el(
          'div',
          `v4-cmp ${effect === 'Deny' ? 'is-deny' : 'is-allow'}`,
          el(
            'div',
            'v4-cmp-head',
            badge(title, effect === 'Deny' ? 'error' : 'pass'),
            text('span', 'v4-cmp-sub', sub),
          ),
          ...(rows.length === 0
            ? [text('p', 'dash-muted', tr('common.none', 'None'))]
            : rows.map((x) =>
                el(
                  'div',
                  'v4-cmp-item',
                  text('span', 'v4-cmp-item-title', summarizeStmt(x.stmt)),
                  text(
                    'span',
                    'v4-cmp-item-meta',
                    `${x.policyId}${str(x.stmt.Sid) ? ` / ${str(x.stmt.Sid)}` : ''} · ${x.source}`,
                  ),
                ),
              )),
        );

      return card(
        tr('iam.composedTitle', 'Composed Effective Rules'),
        tr('iam.composedTag', '{{denies}} DENY · {{allows}} ALLOW', {
          denies: denies.length,
          allows: allows.length,
        }),
        el(
          'div',
          'v4-cmpw',
          buildCol(
            'Deny',
            tr('iam.composedExplicitDeny', 'Explicit Deny'),
            tr('iam.composedDenySub', 'Evaluated first — always wins'),
            denies,
          ),
          buildCol(
            'Allow',
            tr('common.allow', 'Allow'),
            tr('iam.composedAllowSub', 'Evaluated if no Deny matches'),
            allows,
          ),
        ),
        text(
          'p',
          'dash-muted',
          tr(
            'iam.composedImplicitNote',
            'Requests matching neither Deny nor Allow are implicitly denied.',
          ),
        ),
      );
    }

    const bodyCards: DashboardNode[] = [];

    if (iamTab === 'users') {
      if (iamUsers.state === 'error') {
        bodyCards.push(
          card(
            tr('iam.usersTitle', 'Users'),
            tr('common.tagError', 'ERROR'),
            errorState(iamUsers.status, tr('subject.iamUsers', 'IAM users')),
          ),
        );
      } else if (iamUsers.state === 'loading' || iamUsers.state === 'idle') {
        bodyCards.push(
          card(tr('iam.usersTitle', 'Users'), tr('common.tagLoading', 'LOADING'), loadingState()),
        );
      } else {
        const rows = usersList.map((u) => {
          const pid = str(u.principalId) ?? '';
          const kind = str(u.kind) ?? 'human';
          const active = u.active === true;
          const isAdm = u.isAdmin === true;
          const grps = strings(u.groups);
          const pols = strings(u.directPolicyIds);
          const inl = list(u.inlinePolicies);
          const grpPolCount = grps.reduce((sum, gid) => {
            const grp = groupsList.find((g) => str(g.groupId) === gid);
            return sum + strings(grp?.policyIds).length;
          }, 0);
          return [
            button(pid, 'link-btn mono', () => {
              iamSelectedUser = pid;
              render();
            }),
            badge(
              kind === 'service' ? tr('common.service', 'Service') : tr('common.human', 'Human'),
              kind === 'service' ? 'vio' : 'muted',
            ),
            text('span', 'mono', grps.join(', ') || '—'),
            text(
              'span',
              'mono',
              tr(
                'iam.userPolicyBreakdown',
                '{{direct}} direct · {{group}} group · {{inline}} inline',
                { direct: pols.length, group: grpPolCount, inline: inl.length },
              ),
            ),
            badge(
              active
                ? isAdm
                  ? tr('iam.activeAdmin', 'Active · Admin')
                  : tr('common.active', 'Active')
                : tr('common.disabled', 'Disabled'),
              active ? 'pass' : 'error',
            ),
          ];
        });
        const createChildren: Child[] = [];
        if (canWrite) {
          const pidInput = input('', 'human:dev01 or service:ci-bot');
          const kindSel = selectEl(
            [
              ['human', tr('iam.humanUser', 'Human user')],
              ['service', tr('iam.serviceAccount', 'Service account')],
            ],
            'human',
          );
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field(tr('iam.colPrincipalId', 'Principal ID'), pidInput),
              field(tr('account.fieldKind', 'Kind'), kindSel),
            ),
            text('button', 'btn-primary btn-compact', tr('iam.createUser', 'Create user')),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!pidInput.value.trim()) return;
            const createdId = pidInput.value.trim();
            void iamMutate(
              '/management/v1/iam/users/write',
              { action: 'create', principalId: createdId, kind: kindSel.value },
              tr('iam.createdUserNotice', 'Created user {{principalId}}.', {
                principalId: createdId,
              }),
              () => {
                iamSelectedUser = createdId;
              },
            );
          });
          createChildren.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            tr('iam.usersAndServicesTitle', 'Users & Service Accounts'),
            tr('iam.totalTag', '{{count}} TOTAL', { count: integer(usersList.length) }),
            ...createChildren,
            usersList.length === 0
              ? emptyState(
                  tr('iam.noUsersTitle', 'No users'),
                  tr('iam.noUsersDetail', 'No IAM principals found.'),
                )
              : table(
                  [
                    tr('iam.colPrincipalId', 'Principal ID'),
                    tr('account.fieldKind', 'Kind'),
                    tr('iam.colGroups', 'Groups'),
                    tr('iam.colAttachedPolicies', 'Attached policies'),
                    tr('providers.colStatus', 'Status'),
                  ],
                  rows,
                ),
          ),
        );

        const selUser = usersList.find((u) => str(u.principalId) === iamSelectedUser);
        if (selUser) {
          const pid = str(selUser.principalId) ?? '';
          const userKind = str(selUser.kind) ?? 'human';
          const active = selUser.active === true;
          const hasLocalPassword = selUser.hasLocalPassword === true;
          const grps = strings(selUser.groups);
          const directPols = strings(selUser.directPolicyIds);
          const inlPols = list(selUser.inlinePolicies);
          const grpPairs = grps.map((gid) => ({
            groupId: gid,
            policyIds: strings(groupsList.find((g) => str(g.groupId) === gid)?.policyIds),
          }));

          const attachedChips =
            directPols.length === 0
              ? text(
                  'p',
                  'dash-muted',
                  tr(
                    'iam.noDirectPolicies',
                    'No direct policies attached yet. Pick from the catalog below.',
                  ),
                )
              : el(
                  'div',
                  'iam-chips',
                  ...directPols.map((p) => {
                    const polObj = policiesList.find((x) => str(x.policyId) === p);
                    const rmBtn = canWrite
                      ? button('×', 'iam-chip-rm', () => {
                          void iamMutate(
                            '/management/v1/iam/users/write',
                            { action: 'detach-policy', principalId: pid, policyId: p },
                            tr('iam.detachedFrom', 'Detached {{policyId}} from {{target}}.', {
                              policyId: p,
                              target: pid,
                            }),
                          );
                        })
                      : null;
                    return el(
                      'span',
                      'iam-chip',
                      polObj
                        ? button(p, 'link-btn mono', () => openPolicyInEditor(polObj))
                        : text('span', undefined, p),
                      rmBtn,
                    );
                  }),
                );

          const leftCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.attachedPoliciesFor', 'Attached Policies · {{target}}', { target: pid }),
              tr('iam.directTag', '{{count}} DIRECT', { count: directPols.length }),
              attachedChips,
              renderPolicyPicker(
                'user',
                directPols,
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/users/write',
                    { action: 'attach-policy', principalId: pid, policyId },
                    tr('iam.attachedTo', 'Attached {{policyId}} to {{target}}.', {
                      policyId,
                      target: pid,
                    }),
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/users/write',
                    { action: 'detach-policy', principalId: pid, policyId },
                    tr('iam.detachedFrom', 'Detached {{policyId}} from {{target}}.', {
                      policyId,
                      target: pid,
                    }),
                  );
                },
              ),
            ),
            renderComposedSummary(directPols, inlPols, grpPairs),
          );

          const rightCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.userControlsFor', 'User Controls · {{principalId}}', { principalId: pid }),
              active ? tr('common.tagActive', 'ACTIVE') : tr('common.tagDisabled', 'DISABLED'),
              el(
                'div',
                'dash-actions',
                button(
                  tr('iam.simulatePermissions', 'Simulate permissions'),
                  'btn-primary btn-compact',
                  () => {
                    iamSimPrincipal = pid;
                    iamTab = 'simulator';
                    render();
                  },
                ),
                canWrite
                  ? button(
                      active
                        ? tr('iam.disableUser', 'Disable user')
                        : tr('iam.enableUser', 'Enable user'),
                      active ? 'inline-switch-btn is-danger' : 'inline-switch-btn',
                      () => {
                        void iamMutate(
                          '/management/v1/iam/users/write',
                          { action: 'set-active', principalId: pid, active: !active },
                          active
                            ? tr('iam.disabledTargetNotice', 'Disabled {{principalId}}.', {
                                principalId: pid,
                              })
                            : tr('iam.enabledTargetNotice', 'Enabled {{principalId}}.', {
                                principalId: pid,
                              }),
                        );
                      },
                    )
                  : null,
              ),
            ),
            card(
              tr('iam.groupMemberships', 'Group Memberships'),
              tr('iam.groupsTag', '{{count}} GROUPS', { count: grps.length }),
              groupsList.length === 0
                ? text('p', 'dash-muted', tr('iam.noGroupsConfigured', 'No groups configured yet.'))
                : el(
                    'div',
                    'iam-chips',
                    ...groupsList.map((g) => {
                      const gid = str(g.groupId) ?? '';
                      const member = grps.includes(gid);
                      return button(
                        `${member ? '✓ ' : '+ '}${gid}`,
                        member ? 'v4-action-chip is-selected' : 'v4-action-chip',
                        () => {
                          if (!canWrite) return;
                          const nextGroups = member
                            ? grps.filter((x) => x !== gid)
                            : [...grps, gid];
                          void iamMutate(
                            '/management/v1/iam/users/write',
                            { action: 'set-groups', principalId: pid, groupIds: nextGroups },
                            tr('iam.updatedGroupsNotice', 'Updated groups for {{principalId}}.', {
                              principalId: pid,
                            }),
                          );
                        },
                      );
                    }),
                  ),
            ),
            card(
              tr('iam.inlinePolicies', 'Inline Policies'),
              `${inlPols.length}`,
              inlPols.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    tr(
                      'iam.inlinePoliciesHint',
                      'Single-principal rules only. Prefer reusable managed or custom policies when sharing rules.',
                    ),
                  )
                : el(
                    'div',
                    'iam-chips',
                    ...inlPols.map((ip) => {
                      const nm = str(ip.name) ?? '';
                      return el(
                        'span',
                        'iam-chip',
                        text('span', undefined, nm),
                        canWrite
                          ? button('×', 'iam-chip-rm', () => {
                              void iamMutate(
                                '/management/v1/iam/users/write',
                                { action: 'delete-inline-policy', principalId: pid, name: nm },
                                tr('iam.deletedInlineNotice', 'Deleted inline policy {{name}}.', {
                                  name: nm,
                                }),
                              );
                            })
                          : null,
                      );
                    }),
                  ),
            ),
          );
          if (canWrite && userKind === 'human') {
            if (!hasLocalPassword) {
              rightCol.append(
                card(
                  tr('iam.resetLocalPassword', 'Reset local password'),
                  tr('common.tagNoLocalPassword', 'NO LOCAL PASSWORD'),
                  text(
                    'p',
                    'dash-muted',
                    tr(
                      'iam.noLocalPasswordDetail',
                      'This user has no enabled local management credential (SSO-only or not enrolled).',
                    ),
                  ),
                ),
              );
            } else {
              const resetPwInput = input(
                '',
                tr('account.newPasswordPlaceholder', 'New password (12+ UTF-8 bytes)'),
                'password',
              );
              resetPwInput.setAttribute('data-field', 'iam-reset-password');
              resetPwInput.setAttribute('autocomplete', 'new-password');
              const resetConfirmInput = input(
                '',
                tr('account.confirmNewPassword', 'Confirm new password'),
                'password',
              );
              resetConfirmInput.setAttribute('data-field', 'iam-reset-password-confirm');
              resetConfirmInput.setAttribute('autocomplete', 'new-password');
              const resetSubmitBtn = text(
                'button',
                'btn-primary btn-compact',
                tr('iam.resetPasswordBtn', 'Reset password'),
              );
              resetSubmitBtn.setAttribute('type', 'submit');
              resetSubmitBtn.disabled = busy;
              const resetForm = el(
                'form',
                'dash-form',
                el(
                  'div',
                  'dash-filter-row',
                  field(tr('account.newPassword', 'New password'), resetPwInput),
                  field(
                    tr('account.confirmNewPassword', 'Confirm new password'),
                    resetConfirmInput,
                  ),
                ),
                text(
                  'p',
                  'field-hint',
                  tr(
                    'iam.resetPasswordHint',
                    'Resets the local password and immediately revokes all active management sessions for this user.',
                  ),
                ),
                el('div', 'dash-actions', resetSubmitBtn),
              );
              resetForm.addEventListener('submit', (event) => {
                event.preventDefault();
                if (busy) return;
                const nextPw = resetPwInput.value;
                const confirmPw = resetConfirmInput.value;
                const nextBytes = utf8ByteLength(nextPw);
                if (nextBytes < 12 || nextBytes > 1024 || nextPw.includes('\0')) {
                  iamNotice = {
                    tone: 'error',
                    text: tr(
                      'account.errPasswordBytes',
                      'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
                    ),
                  };
                  render();
                  return;
                }
                if (nextPw !== confirmPw) {
                  iamNotice = {
                    tone: 'error',
                    text: tr(
                      'iam.errPasswordConfirmMismatch',
                      'Password confirmation does not match.',
                    ),
                  };
                  render();
                  return;
                }
                resetPwInput.value = '';
                resetConfirmInput.value = '';
                void (async () => {
                  const res = await mutate('/management/v1/iam/users/write', {
                    action: 'reset-password',
                    principalId: pid,
                    newPassword: nextPw,
                  });
                  if (res.state === 'idle') return;
                  if (res.state === 'ready') {
                    const revoked = num(obj(res.data)?.revokedSessions) ?? 0;
                    iamNotice = {
                      tone: 'pass',
                      text: tr(
                        'iam.resetPasswordSuccess',
                        'Reset local password for {{principalId}} and revoked {{count}} active session(s).',
                        { principalId: pid, count: integer(revoked) },
                      ),
                    };
                    if (pid === session?.principalId) {
                      env.unauthorized();
                      return;
                    }
                    await loadIamAll();
                  } else {
                    iamNotice = {
                      tone: 'error',
                      text: trErr(
                        res.errorCode,
                        res.message ??
                          statusMessage(res.status, tr('subject.passwordReset', 'password reset'))
                            .detail,
                      ),
                    };
                    render();
                  }
                })();
              });
              rightCol.append(
                card(
                  tr('iam.resetLocalPassword', 'Reset local password'),
                  tr('common.tagCsrfRevokesSessions', 'CSRF · REVOKES SESSIONS'),
                  resetForm,
                ),
              );
            }
          }

          bodyCards.push(el('div', 'v4-g21', leftCol, rightCol));
        }

        bodyCards.push(
          el(
            'div',
            'v4-how',
            el(
              'div',
              'v4-how-step',
              text('span', 'v4-how-num', '1'),
              el(
                'div',
                undefined,
                text(
                  'strong',
                  'v4-how-title',
                  tr('iam.howStep1Title', 'Compose reusable JSON policies'),
                ),
                text(
                  'span',
                  'v4-how-desc',
                  tr(
                    'iam.howStep1Desc',
                    'Use pre-built managed presets or build small Allow and Deny guardrails visually or in JSON.',
                  ),
                ),
              ),
            ),
            el(
              'div',
              'v4-how-step',
              text('span', 'v4-how-num', '2'),
              el(
                'div',
                undefined,
                text(
                  'strong',
                  'v4-how-title',
                  tr('iam.howStep2Title', 'Attach to Users, Groups & Roles'),
                ),
                text(
                  'span',
                  'v4-how-desc',
                  tr(
                    'iam.howStep2Desc',
                    'Stack multiple policies on any principal or group with instant searchable attachment.',
                  ),
                ),
              ),
            ),
            el(
              'div',
              'v4-how-step',
              text('span', 'v4-how-num', '3'),
              el(
                'div',
                undefined,
                text(
                  'strong',
                  'v4-how-title',
                  tr('iam.howStep3Title', 'Fail-closed evaluation order'),
                ),
                text(
                  'span',
                  'v4-how-desc',
                  tr(
                    'iam.howStep3Desc',
                    'Explicit Deny always overrides Allow; unmatched requests are implicitly denied.',
                  ),
                ),
              ),
            ),
          ),
        );
      }
    } else if (iamTab === 'groups') {
      if (iamGroups.state === 'error') {
        bodyCards.push(
          card(
            tr('iam.groupsTitle', 'Groups'),
            tr('common.tagError', 'ERROR'),
            errorState(iamGroups.status, tr('subject.iamGroups', 'IAM groups')),
          ),
        );
      } else if (iamGroups.state === 'loading' || iamGroups.state === 'idle') {
        bodyCards.push(
          card(tr('iam.groupsTitle', 'Groups'), tr('common.tagLoading', 'LOADING'), loadingState()),
        );
      } else {
        const createGroupUi: Child[] = [];
        if (canWrite) {
          const gidInput = input('', 'developers');
          const descInput = input('', tr('iam.groupDescPlaceholder', 'Group description'));
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field(tr('iam.groupIdLabel', 'Group ID'), gidInput),
              field(tr('iam.colDescription', 'Description'), descInput),
            ),
            text('button', 'btn-primary btn-compact', tr('iam.createGroup', 'Create group')),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!gidInput.value.trim()) return;
            const createdGid = gidInput.value.trim();
            void iamMutate(
              '/management/v1/iam/groups/write',
              {
                action: 'create',
                groupId: createdGid,
                description: descInput.value.trim(),
              },
              tr('iam.createdGroupNotice', 'Created group {{groupId}}.', { groupId: createdGid }),
              () => {
                iamSelectedGroup = createdGid;
              },
            );
          });
          createGroupUi.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            tr('iam.groupsTitle', 'Groups'),
            tr('iam.totalTag', '{{count}} TOTAL', { count: integer(groupsList.length) }),
            ...createGroupUi,
            groupsList.length === 0
              ? emptyState(
                  tr('iam.noGroupsTitle', 'No groups'),
                  tr(
                    'iam.noGroupsDetail',
                    'Create a group to attach composable policies to collections of users.',
                  ),
                )
              : table(
                  [
                    tr('iam.groupIdLabel', 'Group ID'),
                    tr('iam.colDescription', 'Description'),
                    tr('iam.colMembers', 'Members'),
                    tr('iam.colAttachedPolicies', 'Attached policies'),
                  ],
                  groupsList.map((g) => {
                    const gid = str(g.groupId) ?? '';
                    return [
                      button(gid, 'link-btn mono', () => {
                        iamSelectedGroup = gid;
                        render();
                      }),
                      text('span', undefined, str(g.description) ?? '—'),
                      text('span', 'mono', strings(g.members).join(', ') || '—'),
                      text('span', 'mono', strings(g.policyIds).join(', ') || '—'),
                    ];
                  }),
                ),
          ),
        );

        const selGroup = groupsList.find((g) => str(g.groupId) === iamSelectedGroup);
        if (selGroup) {
          const gid = str(selGroup.groupId) ?? '';
          const pols = strings(selGroup.policyIds);
          const members = strings(selGroup.members);
          const leftCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.attachedPoliciesFor', 'Attached Policies · {{target}}', { target: gid }),
              tr('iam.policiesTag', '{{count}} POLICIES', { count: pols.length }),
              pols.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    tr('iam.noGroupPolicies', 'No policies attached to this group yet.'),
                  )
                : el(
                    'div',
                    'iam-chips',
                    ...pols.map((p) => {
                      const polObj = policiesList.find((x) => str(x.policyId) === p);
                      return el(
                        'span',
                        'iam-chip',
                        polObj
                          ? button(p, 'link-btn mono', () => openPolicyInEditor(polObj))
                          : text('span', undefined, p),
                        canWrite
                          ? button('×', 'iam-chip-rm', () => {
                              void iamMutate(
                                '/management/v1/iam/groups/write',
                                { action: 'detach-policy', groupId: gid, policyId: p },
                                tr(
                                  'iam.detachedFromGroup',
                                  'Detached {{policyId}} from group {{groupId}}.',
                                  { policyId: p, groupId: gid },
                                ),
                              );
                            })
                          : null,
                      );
                    }),
                  ),
              renderPolicyPicker(
                'group',
                pols,
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/groups/write',
                    { action: 'attach-policy', groupId: gid, policyId },
                    tr('iam.attachedToGroup', 'Attached {{policyId}} to group {{groupId}}.', {
                      policyId,
                      groupId: gid,
                    }),
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/groups/write',
                    { action: 'detach-policy', groupId: gid, policyId },
                    tr('iam.detachedFromGroup', 'Detached {{policyId}} from group {{groupId}}.', {
                      policyId,
                      groupId: gid,
                    }),
                  );
                },
              ),
            ),
            renderComposedSummary(pols),
          );

          const rightCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.groupMembers', 'Group Members'),
              tr('iam.membersTag', '{{count}} MEMBERS', { count: members.length }),
              usersList.length === 0
                ? text('p', 'dash-muted', tr('iam.noUsersAvailable', 'No users available.'))
                : el(
                    'div',
                    'iam-chips',
                    ...usersList.map((u) => {
                      const uid = str(u.principalId) ?? '';
                      const isMem = members.includes(uid);
                      const userGrps = strings(u.groups);
                      return button(
                        `${isMem ? '✓ ' : '+ '}${uid}`,
                        isMem ? 'v4-action-chip is-selected' : 'v4-action-chip',
                        () => {
                          if (!canWrite) return;
                          const nextGroups = isMem
                            ? userGrps.filter((x) => x !== gid)
                            : [...userGrps, gid];
                          void iamMutate(
                            '/management/v1/iam/users/write',
                            { action: 'set-groups', principalId: uid, groupIds: nextGroups },
                            isMem
                              ? tr(
                                  'iam.removedMemberNotice',
                                  'Removed {{principalId}} from {{groupId}}.',
                                  { principalId: uid, groupId: gid },
                                )
                              : tr(
                                  'iam.addedMemberNotice',
                                  'Added {{principalId}} to {{groupId}}.',
                                  { principalId: uid, groupId: gid },
                                ),
                          );
                        },
                      );
                    }),
                  ),
              canWrite
                ? el(
                    'div',
                    'dash-actions',
                    button(
                      tr('iam.deleteGroup', 'Delete group'),
                      'inline-switch-btn is-danger',
                      () => {
                        void iamMutate(
                          '/management/v1/iam/groups/write',
                          { action: 'delete', groupId: gid },
                          tr('iam.deletedGroupNotice', 'Deleted group {{groupId}}.', {
                            groupId: gid,
                          }),
                          () => {
                            iamSelectedGroup = undefined;
                          },
                        );
                      },
                    ),
                  )
                : null,
            ),
          );

          bodyCards.push(el('div', 'v4-g21', leftCol, rightCol));
        }
      }
    } else if (iamTab === 'roles') {
      if (iamRoles.state === 'error') {
        bodyCards.push(
          card(
            tr('iam.rolesTitleLower', 'Assumable roles'),
            tr('common.tagError', 'ERROR'),
            errorState(iamRoles.status, tr('subject.iamRoles', 'IAM roles')),
          ),
        );
      } else if (iamRoles.state === 'loading' || iamRoles.state === 'idle') {
        bodyCards.push(
          card(
            tr('iam.rolesTitleLower', 'Assumable roles'),
            tr('common.tagLoading', 'LOADING'),
            loadingState(),
          ),
        );
      } else {
        const createRoleUi: Child[] = [];
        if (canWrite) {
          const ridInput = input('', 'coding-agent');
          const descInput = input('', tr('iam.roleDescPlaceholder', 'Temporary role description'));
          const maxSecInput = input('3600', '3600', 'number');
          const trustInput = el('textarea', 'iam-json-editor');
          trustInput.value = JSON.stringify(
            {
              Version: '2026-12-17',
              Statement: [
                {
                  Sid: 'AllowTrustedPrincipals',
                  Effect: 'Allow',
                  Principal: {
                    IAM: [`arn:iamrouter::user/${session?.principalId ?? 'human:owner'}`],
                  },
                  Action: 'iam:AssumeRole',
                },
              ],
            },
            null,
            2,
          );
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field(tr('iam.roleIdLabel', 'Role ID'), ridInput),
              field(tr('iam.colDescription', 'Description'), descInput),
              field(tr('iam.maxSessionLabel', 'Max session (seconds)'), maxSecInput),
            ),
            field(tr('iam.trustPolicyJsonLabel', 'Trust policy JSON'), trustInput),
            text('button', 'btn-primary btn-compact', tr('iam.createRole', 'Create role')),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!ridInput.value.trim()) return;
            try {
              const trustPolicy = JSON.parse(trustInput.value);
              const createdRid = ridInput.value.trim();
              void iamMutate(
                '/management/v1/iam/roles/write',
                {
                  action: 'create',
                  roleId: createdRid,
                  description: descInput.value.trim(),
                  maxSessionSeconds: Number(maxSecInput.value) || 3600,
                  trustPolicy,
                },
                tr('iam.createdRoleNotice', 'Created role {{roleId}}.', { roleId: createdRid }),
                () => {
                  iamSelectedRole = createdRid;
                },
              );
            } catch {
              iamNotice = {
                tone: 'error',
                text: tr('iam.errTrustPolicyJson', 'Trust policy must be valid JSON.'),
              };
              render();
            }
          });
          createRoleUi.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            tr('iam.rolesTitle', 'Assumable Roles'),
            tr('iam.totalTag', '{{count}} TOTAL', { count: integer(rolesList.length) }),
            ...createRoleUi,
            rolesList.length === 0
              ? emptyState(
                  tr('iam.noRolesTitle', 'No roles'),
                  tr(
                    'iam.noRolesDetail',
                    'Create a temporary assumable role with an explicit trust policy and max session duration.',
                  ),
                )
              : table(
                  [
                    tr('iam.roleIdLabel', 'Role ID'),
                    tr('iam.colDescription', 'Description'),
                    tr('iam.colAttachedPolicies', 'Attached policies'),
                    tr('iam.colMaxSession', 'Max session'),
                    tr('iam.colActiveSessions', 'Active sessions'),
                  ],
                  rolesList.map((r) => {
                    const rid = str(r.roleId) ?? '';
                    return [
                      button(rid, 'link-btn mono', () => {
                        iamSelectedRole = rid;
                        render();
                      }),
                      text('span', undefined, str(r.description) ?? '—'),
                      text('span', 'mono', strings(r.policyIds).join(', ') || '—'),
                      mono(`${integer(num(r.maxSessionSeconds) ?? 3600)}s`),
                      mono(integer(num(r.activeSessions) ?? 0)),
                    ];
                  }),
                ),
          ),
        );

        const selRole = rolesList.find((r) => str(r.roleId) === iamSelectedRole);
        if (selRole) {
          const rid = str(selRole.roleId) ?? '';
          const pols = strings(selRole.policyIds);
          const leftCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.attachedPoliciesFor', 'Attached Policies · {{target}}', { target: rid }),
              tr('iam.policiesTag', '{{count}} POLICIES', { count: pols.length }),
              pols.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    tr('iam.noRolePolicies', 'No policies attached to this role yet.'),
                  )
                : el(
                    'div',
                    'iam-chips',
                    ...pols.map((p) => {
                      const polObj = policiesList.find((x) => str(x.policyId) === p);
                      return el(
                        'span',
                        'iam-chip',
                        polObj
                          ? button(p, 'link-btn mono', () => openPolicyInEditor(polObj))
                          : text('span', undefined, p),
                        canWrite
                          ? button('×', 'iam-chip-rm', () => {
                              void iamMutate(
                                '/management/v1/iam/roles/write',
                                { action: 'detach-policy', roleId: rid, policyId: p },
                                tr(
                                  'iam.detachedFromRole',
                                  'Detached {{policyId}} from role {{roleId}}.',
                                  { policyId: p, roleId: rid },
                                ),
                              );
                            })
                          : null,
                      );
                    }),
                  ),
              renderPolicyPicker(
                'role',
                pols,
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/roles/write',
                    { action: 'attach-policy', roleId: rid, policyId },
                    tr('iam.attachedToRole', 'Attached {{policyId}} to role {{roleId}}.', {
                      policyId,
                      roleId: rid,
                    }),
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/roles/write',
                    { action: 'detach-policy', roleId: rid, policyId },
                    tr('iam.detachedFromRole', 'Detached {{policyId}} from role {{roleId}}.', {
                      policyId,
                      roleId: rid,
                    }),
                  );
                },
              ),
            ),
            renderComposedSummary(pols),
          );
          const rightCol = el(
            'div',
            'v4-col',
            card(
              tr('iam.roleControlsFor', 'Role Controls · {{roleId}}', { roleId: rid }),
              tr('iam.maxSecTag', '{{seconds}}s MAX', {
                seconds: integer(num(selRole.maxSessionSeconds) ?? 3600),
              }),
              el(
                'div',
                'dash-actions',
                button(
                  tr('iam.simulateAsRole', 'Simulate as this role'),
                  'btn-primary btn-compact',
                  () => {
                    iamSimPrincipal = `role:${rid}`;
                    iamTab = 'simulator';
                    render();
                  },
                ),
              ),
              text(
                'p',
                'dash-muted',
                tr(
                  'iam.trustPolicyNote',
                  'Only principals explicitly allowed by the trust policy can assume this role.',
                ),
              ),
              text('pre', 'dash-pre mono', JSON.stringify(selRole.trustPolicy ?? null, null, 2)),
            ),
          );
          bodyCards.push(el('div', 'v4-g21', leftCol, rightCol));
        }
      }
    } else if (iamTab === 'policies') {
      if (iamPolicies.state === 'error') {
        bodyCards.push(
          card(
            tr('iam.policiesTitle', 'Policies'),
            tr('common.tagError', 'ERROR'),
            errorState(iamPolicies.status, tr('subject.iamPolicies', 'IAM policies')),
          ),
        );
      } else if (iamPolicies.state === 'loading' || iamPolicies.state === 'idle') {
        bodyCards.push(
          card(
            tr('iam.policiesTitle', 'Policies'),
            tr('common.tagLoading', 'LOADING'),
            loadingState(),
          ),
        );
      } else {
        const filterSeg = el('div', 'v4-seg');
        filterSeg.setAttribute('role', 'group');
        for (const [f, lbl] of [
          ['all', tr('iam.allPolicies', 'All policies')],
          ['custom', tr('common.custom', 'Custom')],
          ['managed', tr('common.managed', 'Managed')],
        ] as const) {
          const fb = button(lbl, 'v4-seg-btn', () => {
            iamPolicyFilter = f;
            render();
          });
          fb.setAttribute('aria-pressed', String(iamPolicyFilter === f));
          filterSeg.append(fb);
        }
        const polSearch = input(
          iamPolicySearch,
          tr('iam.filterPoliciesPlaceholder', 'Filter policies by ID or description…'),
        );
        polSearch.setAttribute('class', 'input v4-picker-search');
        polSearch.addEventListener('change', () => {
          iamPolicySearch = polSearch.value;
          render();
        });
        const filterRow = el('div', 'v4-picker-bar', filterSeg, polSearch);

        const qPol = iamPolicySearch.trim().toLowerCase();
        const filtered = policiesList.filter((p) => {
          const kind = str(p.kind) ?? 'custom';
          if (iamPolicyFilter !== 'all' && kind !== iamPolicyFilter) return false;
          if (!qPol) return true;
          const pid = str(p.policyId) ?? '';
          const locDesc = locPolicyDesc(pid, kind, str(p.description) ?? '');
          return `${pid} ${str(p.description) ?? ''} ${locDesc}`.toLowerCase().includes(qPol);
        });

        const createPolicyUi: Child[] = [];
        if (canWrite) {
          const nameInput = input('', 'DevLimits');
          const descInput = input(
            '',
            tr('iam.policyDescPlaceholder', 'Composable JSON policy description'),
          );
          const tplSelect = selectEl(
            [
              ['__blank__', tr('iam.blankStarter', 'Blank Allow Route starter')],
              ...catalogTemplates.map(
                (t) =>
                  [t.id, `${locTplName(t.id, t.name)} (${locTplCat(t.category)})`] as [
                    string,
                    string,
                  ],
              ),
            ],
            '__blank__',
          );
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field(tr('iam.newCustomPolicyId', 'New custom policy ID'), nameInput),
              field(tr('iam.startFromTemplate', 'Start from template'), tplSelect),
              field(tr('iam.colDescription', 'Description'), descInput),
            ),
            text(
              'button',
              'btn-primary btn-compact',
              tr('iam.createCustomPolicy', 'Create custom policy'),
            ),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!nameInput.value.trim()) return;
            const chosenTpl = catalogTemplates.find((t) => t.id === tplSelect.value);
            const starterDoc: Json = chosenTpl
              ? (JSON.parse(JSON.stringify(chosenTpl.document)) as Json)
              : {
                  Version: '2026-12-17',
                  Statement: [
                    {
                      Sid: 'AllowAutoRoute',
                      Effect: 'Allow',
                      Action: ['route:Invoke'],
                      Resource: ['arn:iamrouter::route/auto'],
                    },
                  ],
                };
            const createdPid = nameInput.value.trim();
            void iamMutate(
              '/management/v1/iam/policies/write',
              {
                action: 'create',
                policyId: createdPid,
                description: descInput.value.trim() || chosenTpl?.description || '',
                document: starterDoc,
              },
              tr('iam.createdPolicyNotice', 'Created policy {{policyId}}.', {
                policyId: createdPid,
              }),
              () => {
                iamSelectedPolicy = createdPid;
                iamEditorDoc = starterDoc;
                iamEditorText = JSON.stringify(starterDoc, null, 2);
                iamEditorBaselineText = iamEditorText;
                iamEditorErrors = validateClientPolicyDoc(starterDoc);
              },
            );
          });
          createPolicyUi.push(panel('dash-filters', form));
        }

        bodyCards.push(
          card(
            tr('iam.composablePoliciesTitle', 'Composable JSON Policies'),
            tr('iam.shownTag', '{{count}} SHOWN', { count: integer(filtered.length) }),
            filterRow,
            ...createPolicyUi,
            table(
              [
                tr('iam.colPolicyId', 'Policy ID'),
                tr('account.fieldKind', 'Kind'),
                tr('iam.colStatements', 'Statements'),
                tr('iam.colAttachedTo', 'Attached to'),
                tr('iam.colVersion', 'Version'),
                tr('providers.colActions', 'Actions'),
              ],
              filtered.map((p) => {
                const pid = str(p.policyId) ?? '';
                const kind = str(p.kind) ?? 'custom';
                const rawDesc = str(p.description) ?? '';
                const desc = locPolicyDesc(pid, kind, rawDesc);
                const stmts = list(obj(p.document)?.Statement);
                const att = obj(p.attachedTo);
                const attCount =
                  strings(att?.users).length +
                  strings(att?.groups).length +
                  strings(att?.roles).length;
                const stmtPreview = el(
                  'div',
                  'dash-badges',
                  ...stmts
                    .slice(0, 2)
                    .map((s) =>
                      el(
                        'span',
                        'iam-chip',
                        badge(
                          str(s.Effect) === 'Deny' ? 'Deny' : 'Allow',
                          str(s.Effect) === 'Deny' ? 'error' : 'pass',
                        ),
                        text('span', undefined, summarizeStmt(s)),
                      ),
                    ),
                  stmts.length > 2
                    ? text(
                        'span',
                        'dash-muted',
                        tr('iam.moreCount', '+{{count}} more', { count: stmts.length - 2 }),
                      )
                    : null,
                );
                const cloneBtn = canWrite
                  ? (() => {
                      const b = button(tr('common.clone', 'Clone'), 'inline-switch-btn', () =>
                        clonePolicyAsCustom(pid, rawDesc, obj(p.document) ?? {}),
                      );
                      b.setAttribute('data-clone-policy', pid);
                      return b;
                    })()
                  : null;
                return [
                  el(
                    'div',
                    undefined,
                    button(pid, 'link-btn mono', () => openPolicyInEditor(p)),
                    desc ? text('p', 'dash-muted', desc) : null,
                  ),
                  badge(
                    kind === 'managed'
                      ? tr('common.managed', 'Managed')
                      : tr('common.custom', 'Custom'),
                    kind === 'managed' ? 'secure' : 'muted',
                  ),
                  stmtPreview,
                  mono(tr('iam.attachedCount', '{{count}} attached', { count: attCount })),
                  mono(str(p.version) ?? 'v1'),
                  el(
                    'div',
                    'dash-actions',
                    button(tr('common.inspect', 'Inspect'), 'inline-switch-btn', () =>
                      openPolicyInEditor(p),
                    ),
                    cloneBtn,
                  ),
                ];
              }),
            ),
          ),
        );

        // One-click Starter Templates & Guardrails Catalog
        bodyCards.push(
          card(
            tr('iam.templatesTitle', 'Policy Templates & Guardrail Presets'),
            tr('iam.templatesTag', '{{count}} TEMPLATES', { count: catalogTemplates.length }),
            text(
              'p',
              'dash-muted',
              tr(
                'iam.templatesDesc',
                'Start a custom reusable policy in one click from AWS-style guardrail and access templates.',
              ),
            ),
            el(
              'div',
              'v4-tpl-grid',
              ...catalogTemplates.map((tpl) => {
                const stmts = list(tpl.document.Statement);
                const firstEff = str(stmts[0]?.Effect) === 'Deny' ? 'Deny' : 'Allow';
                const useBtn = canWrite
                  ? (() => {
                      const b = button(
                        tr('iam.useTemplate', 'Use template'),
                        'inline-switch-btn',
                        () => {
                          const nextId = uniqueCustomPolicyId(tpl.id);
                          void iamMutate(
                            '/management/v1/iam/policies/write',
                            {
                              action: 'create',
                              policyId: nextId,
                              description: tpl.description,
                              document: tpl.document,
                            },
                            tr(
                              'iam.createdFromTemplateNotice',
                              'Created custom policy {{policyId}} from template {{templateId}}.',
                              { policyId: nextId, templateId: tpl.id },
                            ),
                            () => {
                              iamSelectedPolicy = nextId;
                              iamEditorDoc = JSON.parse(JSON.stringify(tpl.document)) as Json;
                              iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                              iamEditorBaselineText = iamEditorText;
                              iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                            },
                          );
                        },
                      );
                      b.setAttribute('data-use-template', tpl.id);
                      return b;
                    })()
                  : null;
                return el(
                  'div',
                  'v4-tpl-card',
                  el(
                    'div',
                    'dash-card-head',
                    text('strong', 'mono', tpl.id),
                    badge(firstEff, firstEff === 'Deny' ? 'error' : 'pass'),
                  ),
                  text('span', 'dash-muted', locTplDesc(tpl.id, tpl.description)),
                  el('div', 'dash-actions', badge(locTplCat(tpl.category), 'muted'), useBtn),
                );
              }),
            ),
          ),
        );

        const selPol = policiesList.find((p) => str(p.policyId) === iamSelectedPolicy);
        if (selPol) {
          const pid = str(selPol.policyId) ?? '';
          const polDesc = str(selPol.description) ?? '';
          const isManaged = str(selPol.kind) === 'managed';
          const readonlyPol = isManaged || !canWrite;
          const versions = list(selPol.versions);
          const att = obj(selPol.attachedTo);
          const attUsers = strings(att?.users);
          const attGroups = strings(att?.groups);
          const attRoles = strings(att?.roles);

          if (!iamEditorDoc) {
            iamEditorDoc = JSON.parse(JSON.stringify(obj(selPol.document) ?? {})) as Json;
            iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
            iamEditorBaselineText = iamEditorText;
            iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
          }

          const syncDocToText = () => {
            iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
            iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
          };

          const statusBadgeEl = badge(
            iamEditorErrors.length === 0
              ? tr('iam.schemaValid', 'Schema valid')
              : tr('iam.validationErrorsCount', '{{count}} validation error(s)', {
                  count: iamEditorErrors.length,
                }),
            iamEditorErrors.length === 0 ? 'pass' : 'error',
          );
          const errorSlotEl = el('div', 'iam-editor-errors');
          const syncErrorSlot = () => {
            const errNode =
              iamEditorErrors.length > 0
                ? notice({ tone: 'error', text: iamEditorErrors.join(' · ') })
                : null;
            if (errNode) errorSlotEl.replaceChildren(errNode);
            else errorSlotEl.replaceChildren();
          };
          syncErrorSlot();

          const saveBtnEl = button(
            tr('iam.saveNewVersion', 'Save new version & apply'),
            'btn-primary btn-compact',
            () => {
              if (iamEditorErrors.length > 0 || !iamEditorDoc) return;
              void iamMutate(
                '/management/v1/iam/policies/write',
                {
                  action: 'create-version',
                  policyId: pid,
                  document: iamEditorDoc,
                  setAsDefault: true,
                },
                tr(
                  'iam.savedNewVersionNotice',
                  'Saved and activated new version of {{policyId}}.',
                  {
                    policyId: pid,
                  },
                ),
                () => {
                  iamEditorBaselineText = JSON.stringify(iamEditorDoc, null, 2);
                },
              );
            },
          );
          saveBtnEl.disabled = iamEditorErrors.length > 0;

          const modeSeg = el('div', 'v4-seg');
          modeSeg.setAttribute('role', 'group');
          const visBtn = button(
            tr('iam.visualBuilder', 'Visual Rule Builder'),
            'v4-seg-btn',
            () => {
              if (iamEditorMode === 'json') {
                if (iamEditorErrors.length > 0) {
                  iamNotice = {
                    tone: 'error',
                    text: tr(
                      'iam.fixJsonBeforeVisual',
                      'Fix JSON validation error before switching to Visual Builder: {{error}}',
                      { error: iamEditorErrors[0] ?? '' },
                    ),
                  };
                  render();
                  return;
                }
                try {
                  iamEditorDoc = JSON.parse(iamEditorText) as Json;
                } catch {}
              }
              iamEditorMode = 'visual';
              render();
            },
          );
          visBtn.setAttribute('aria-pressed', String(iamEditorMode === 'visual'));
          const jsonBtn = button(tr('iam.jsonEditor', 'JSON Editor'), 'v4-seg-btn', () => {
            if (iamEditorMode === 'visual' && iamEditorDoc) {
              syncDocToText();
            }
            iamEditorMode = 'json';
            render();
          });
          jsonBtn.setAttribute('aria-pressed', String(iamEditorMode === 'json'));
          modeSeg.append(visBtn, jsonBtn);

          const testSimBtn = button(
            tr('iam.testInSimulator', 'Test in Simulator'),
            'inline-switch-btn',
            () => {
              const firstStmt = list(iamEditorDoc?.Statement)[0];
              const firstAct = asStrArr(firstStmt?.Action)[0];
              const firstRes = asStrArr(firstStmt?.Resource)[0];
              if (firstAct && firstAct !== '*') iamSimAction = firstAct;
              if (firstRes && firstRes !== '*') iamSimResource = firstRes;
              if (attUsers[0]) iamSimPrincipal = attUsers[0];
              else if (attRoles[0]) iamSimPrincipal = `role:${attRoles[0]}`;
              iamTab = 'simulator';
              render();
            },
          );

          const cloneDetailBtn = canWrite
            ? (() => {
                const b = button(
                  tr('iam.cloneAsCustom', 'Clone as Custom Policy'),
                  'inline-switch-btn',
                  () => {
                    if (iamEditorErrors.length > 0) return;
                    clonePolicyAsCustom(pid, polDesc, iamEditorDoc ?? obj(selPol.document) ?? {});
                  },
                );
                b.setAttribute('data-clone-policy', pid);
                b.disabled = iamEditorErrors.length > 0;
                return b;
              })()
            : null;

          const formatJsonBtn =
            iamEditorMode === 'json' && !readonlyPol
              ? button(tr('iam.formatJson', 'Format JSON'), 'inline-switch-btn', () => {
                  try {
                    const parsed = JSON.parse(iamEditorText);
                    iamEditorErrors = validateClientPolicyDoc(parsed);
                    iamEditorText = JSON.stringify(parsed, null, 2);
                    if (iamEditorErrors.length === 0) iamEditorDoc = parsed as Json;
                    render();
                  } catch {
                    iamEditorErrors = [tr('iam.invalidJsonSyntax', 'Invalid JSON syntax')];
                    render();
                  }
                })
              : null;

          const copyJsonBtn =
            iamEditorMode === 'json'
              ? button(tr('iam.copyJson', 'Copy JSON'), 'inline-switch-btn', () => {
                  void env.copy(iamEditorText).then(
                    () => {
                      iamNotice = {
                        tone: 'pass',
                        text: tr('iam.copiedJsonNotice', 'Copied policy JSON to clipboard.'),
                      };
                      render();
                    },
                    () => {
                      iamNotice = {
                        tone: 'info',
                        text: tr(
                          'iam.manualCopyJsonNotice',
                          'Select the JSON text to copy manually.',
                        ),
                      };
                      render();
                    },
                  );
                })
              : null;

          const modeBar = el(
            'div',
            'dash-actions',
            modeSeg,
            statusBadgeEl,
            isManaged
              ? badge(tr('iam.managedReadOnlyBadge', 'Managed · Read-only'), 'secure')
              : null,
            formatJsonBtn,
            copyJsonBtn,
            testSimBtn,
            cloneDetailBtn,
          );

          const editorBody: Child[] = [modeBar, errorSlotEl];

          if (iamEditorMode === 'json') {
            const ta = el('textarea', 'iam-json-editor');
            ta.setAttribute('aria-label', tr('iam.policyJsonEditorAria', 'Policy JSON editor'));
            ta.setAttribute('spellcheck', 'false');
            ta.value = iamEditorText;
            if (readonlyPol) ta.disabled = true;
            ta.addEventListener('input', () => {
              iamEditorText = ta.value;
              try {
                const parsed = JSON.parse(ta.value);
                iamEditorErrors = validateClientPolicyDoc(parsed);
                if (iamEditorErrors.length === 0) iamEditorDoc = parsed as Json;
              } catch {
                iamEditorErrors = [tr('iam.invalidJsonSyntax', 'Invalid JSON syntax')];
              }
              // Update validation status & Save button in place so textarea preserves focus & cursor.
              statusBadgeEl.textContent =
                iamEditorErrors.length === 0
                  ? tr('iam.schemaValid', 'Schema valid')
                  : tr('iam.validationErrorsCount', '{{count}} validation error(s)', {
                      count: iamEditorErrors.length,
                    });
              statusBadgeEl.setAttribute(
                'class',
                `badge badge-${iamEditorErrors.length === 0 ? 'pass' : 'error'}`,
              );
              saveBtnEl.disabled = iamEditorErrors.length > 0;
              if (cloneDetailBtn) cloneDetailBtn.disabled = iamEditorErrors.length > 0;
              syncErrorSlot();
            });
            editorBody.push(ta);
          } else {
            const stmts = Array.isArray(iamEditorDoc?.Statement)
              ? (iamEditorDoc.Statement as Json[])
              : [];
            stmts.forEach((st, idx) => {
              const eff = str(st.Effect) === 'Deny' ? 'Deny' : 'Allow';
              const actionsArr = asStrArr(st.Action);
              const resArr = asStrArr(st.Resource);
              const condEntries: {
                op: string;
                key: string;
                val: string;
                raw?: unknown;
                wasArray?: boolean;
                edited?: boolean;
              }[] = [];
              const condObj = obj(st.Condition);
              if (condObj) {
                for (const [op, kmap] of Object.entries(condObj)) {
                  const km = obj(kmap);
                  if (!km) continue;
                  for (const [ck, cv] of Object.entries(km)) {
                    const serialized = Array.isArray(cv) ? cv.map(String).join(', ') : String(cv);
                    condEntries.push({
                      op,
                      key: ck,
                      val: serialized,
                      raw: cv,
                      wasArray: Array.isArray(cv),
                    });
                  }
                }
              }

              const writeConditionEntries = (
                rows: {
                  op: string;
                  key: string;
                  val: string;
                  raw?: unknown;
                  wasArray?: boolean;
                  edited?: boolean;
                }[],
              ): boolean => {
                const seenPairs = new Set<string>();
                for (const row of rows) {
                  const pairKey = `${row.op}\u0000${row.key}`;
                  if (seenPairs.has(pairKey)) {
                    iamNotice = {
                      tone: 'error',
                      text: tr(
                        'iam.duplicateConditionNotice',
                        'Condition "{{op}}" for "{{key}}" already exists on this statement. Edit the existing clause or choose a different operator.',
                        { op: row.op, key: row.key },
                      ),
                    };
                    return false;
                  }
                  seenPairs.add(pairKey);
                }
                if (rows.length === 0) {
                  delete st.Condition;
                } else {
                  const nextCond: Record<string, Record<string, unknown>> = {};
                  for (const row of rows) {
                    let val: unknown;
                    if (!row.edited && row.raw !== undefined) {
                      val = row.raw;
                    } else {
                      const opMeta = catalogOperators.find((o) => o.id === row.op);
                      const vt = opMeta?.valueType ?? 'string';
                      const shouldSplit = vt === 'cidr' || vt === 'number' || row.wasArray === true;
                      const rawParts = shouldSplit
                        ? row.val
                            .split(',')
                            .map((x) => x.trim())
                            .filter(Boolean)
                        : [row.val];
                      const convert = (s: string): unknown => {
                        if (vt === 'boolean') return s === 'true';
                        if (vt === 'number') {
                          const n = Number(s);
                          return s !== '' && Number.isFinite(n) ? n : s;
                        }
                        return s;
                      };
                      val =
                        rawParts.length > 1
                          ? rawParts.map(convert)
                          : convert(rawParts[0] ?? row.val);
                    }
                    const bucket = nextCond[row.op] ?? {};
                    bucket[row.key] = val;
                    nextCond[row.op] = bucket;
                  }
                  st.Condition = nextCond;
                }
                syncDocToText();
                return true;
              };

              const effSeg = el('div', 'v4-seg');
              effSeg.setAttribute('role', 'group');
              for (const effectOpt of ['Allow', 'Deny'] as const) {
                const eb = button(
                  effectOpt,
                  `v4-seg-btn ${effectOpt === 'Allow' ? 'is-allow' : 'is-deny'}`,
                  () => {
                    if (readonlyPol) return;
                    st.Effect = effectOpt;
                    syncDocToText();
                    render();
                  },
                );
                eb.setAttribute('aria-pressed', String(eff === effectOpt));
                if (readonlyPol) eb.disabled = true;
                effSeg.append(eb);
              }

              const sidInput = input(
                str(st.Sid) ?? '',
                tr('iam.sidPlaceholder', 'Statement Sid (e.g., AllowCodingRoutes)'),
              );
              sidInput.setAttribute('class', 'input v4-stc-sid');
              if (readonlyPol) sidInput.disabled = true;
              sidInput.addEventListener('change', () => {
                const clean = sidInput.value.trim();
                if (clean) st.Sid = clean;
                else delete st.Sid;
                syncDocToText();
                render();
              });

              const dupBtn = !readonlyPol
                ? (() => {
                    const b = button(
                      tr('common.duplicate', 'Duplicate'),
                      'inline-switch-btn',
                      () => {
                        const cloned = JSON.parse(JSON.stringify(st)) as Json;
                        if (typeof cloned.Sid === 'string' && cloned.Sid) {
                          cloned.Sid = `${cloned.Sid}Copy`;
                        }
                        stmts.splice(idx + 1, 0, cloned);
                        syncDocToText();
                        render();
                      },
                    );
                    b.setAttribute('data-stmt-duplicate', String(idx));
                    return b;
                  })()
                : null;

              const removeStmtBtn =
                !readonlyPol && stmts.length > 1
                  ? button(tr('common.remove', 'Remove'), 'inline-switch-btn is-danger', () => {
                      stmts.splice(idx, 1);
                      if (iamActionPickerOpen === idx) iamActionPickerOpen = null;
                      syncDocToText();
                      render();
                    })
                  : null;

              // Actions Row + Grouped Action Picker
              const actionChips = el(
                'div',
                'iam-chips',
                ...actionsArr.map((act, aIdx) =>
                  el(
                    'span',
                    'iam-chip',
                    text('span', undefined, act),
                    !readonlyPol
                      ? button('×', 'iam-chip-rm', () => {
                          const next = actionsArr.filter((_, i) => i !== aIdx);
                          st.Action = next;
                          syncDocToText();
                          render();
                        })
                      : null,
                  ),
                ),
                !readonlyPol
                  ? button(
                      iamActionPickerOpen === idx
                        ? tr('iam.hideActionCatalog', 'Hide action catalog')
                        : tr('iam.chooseActions', '+ Choose actions'),
                      'inline-switch-btn',
                      () => {
                        iamActionPickerOpen = iamActionPickerOpen === idx ? null : idx;
                        iamActionSearch = '';
                        render();
                      },
                    )
                  : null,
              );

              const actionBodyChildren: Child[] = [actionChips];
              if (!readonlyPol && iamActionPickerOpen === idx) {
                const actSearchInput = input(
                  iamActionSearch,
                  tr(
                    'iam.searchActionsPlaceholder',
                    'Search actions (e.g., route, model, token, iam)…',
                  ),
                );
                const catContainer = el('div', 'v4-col');
                const renderActionCatalog = () => {
                  const q = iamActionSearch.trim().toLowerCase();
                  const groupsNodes: DashboardNode[] = [];
                  // Wildcard '*' quick toggle
                  if (!q || '*'.includes(q) || 'all'.includes(q)) {
                    const allSelected = actionsArr.includes('*');
                    groupsNodes.push(
                      el(
                        'div',
                        'v4-cat-group',
                        el(
                          'div',
                          'v4-cat-head',
                          text('span', undefined, tr('iam.globalWildcard', 'Global Wildcard')),
                        ),
                        el(
                          'div',
                          'v4-chip-grid',
                          button(
                            allSelected
                              ? tr('iam.allActionsSelected', '✓ * (All actions)')
                              : tr('iam.allActionsAdd', '+ * (All actions)'),
                            allSelected ? 'v4-action-chip is-selected' : 'v4-action-chip',
                            () => {
                              st.Action = allSelected ? actionsArr.filter((x) => x !== '*') : ['*'];
                              syncDocToText();
                              render();
                            },
                          ),
                        ),
                      ),
                    );
                  }
                  for (const cat of actionCategories) {
                    const locCat = locActionCat(cat);
                    const items = catalogActions.filter(
                      (a) =>
                        a.category === cat &&
                        (!q ||
                          a.id.toLowerCase().includes(q) ||
                          a.label.toLowerCase().includes(q) ||
                          locActionLabel(a.id, a.label).toLowerCase().includes(q) ||
                          cat.toLowerCase().includes(q) ||
                          locCat.toLowerCase().includes(q)),
                    );
                    if (items.length === 0) continue;
                    const catIds = items.map((a) => a.id);
                    const allCatSelected = catIds.every((id) => actionsArr.includes(id));
                    groupsNodes.push(
                      el(
                        'div',
                        'v4-cat-group',
                        el(
                          'div',
                          'v4-cat-head',
                          text('span', undefined, locCat),
                          button(
                            allCatSelected
                              ? tr('iam.clearCategory', 'Clear category')
                              : tr('iam.selectAll', 'Select all'),
                            'link-btn',
                            () => {
                              const next = allCatSelected
                                ? actionsArr.filter((x) => !catIds.includes(x))
                                : [...new Set([...actionsArr.filter((x) => x !== '*'), ...catIds])];
                              st.Action = next;
                              syncDocToText();
                              render();
                            },
                          ),
                        ),
                        el(
                          'div',
                          'v4-chip-grid',
                          ...items.map((a) => {
                            const on = actionsArr.includes(a.id);
                            return button(
                              `${on ? '✓ ' : ''}${a.id}`,
                              on ? 'v4-action-chip is-selected' : 'v4-action-chip',
                              () => {
                                const next = on
                                  ? actionsArr.filter((x) => x !== a.id)
                                  : [...actionsArr.filter((x) => x !== '*'), a.id];
                                st.Action = next;
                                syncDocToText();
                                render();
                              },
                            );
                          }),
                        ),
                      ),
                    );
                  }
                  catContainer.replaceChildren(...groupsNodes);
                };
                actSearchInput.addEventListener('input', () => {
                  iamActionSearch = actSearchInput.value;
                  renderActionCatalog();
                });
                const customActInput = input(
                  '',
                  tr('iam.customActionPlaceholder', 'Custom wildcard action (e.g., route:*)'),
                );
                const addCustomActRow = el(
                  'div',
                  'dash-actions',
                  customActInput,
                  button(tr('iam.addCustom', '+ Add custom'), 'inline-switch-btn', () => {
                    const v = customActInput.value.trim();
                    if (!v || actionsArr.includes(v)) return;
                    st.Action = [...actionsArr, v];
                    syncDocToText();
                    render();
                  }),
                );
                renderActionCatalog();
                actionBodyChildren.push(
                  el('div', 'v4-action-drawer', actSearchInput, catContainer, addCustomActRow),
                );
              }

              // Resources Row + Quick Chips + Custom Input
              const resChips = el(
                'div',
                'iam-chips',
                ...resArr.map((resVal, rIdx) =>
                  el(
                    'span',
                    'iam-chip',
                    text('span', undefined, resVal),
                    !readonlyPol
                      ? button('×', 'iam-chip-rm', () => {
                          st.Resource = resArr.filter((_, i) => i !== rIdx);
                          syncDocToText();
                          render();
                        })
                      : null,
                  ),
                ),
              );
              const resQuickRow = !readonlyPol
                ? el(
                    'div',
                    'v4-chip-grid',
                    ...resourceQuickChips
                      .filter((r) => !resArr.includes(r))
                      .slice(0, 10)
                      .map((r) =>
                        button(`+ ${shortRes(r)}`, 'v4-action-chip', () => {
                          st.Resource = [...resArr, r];
                          syncDocToText();
                          render();
                        }),
                      ),
                  )
                : null;
              const customResInput = input(
                '',
                tr(
                  'iam.customResourcePlaceholder',
                  'Custom ARN or resource (e.g., arn:iamrouter::model/openai/*)',
                ),
              );
              const customResRow = !readonlyPol
                ? el(
                    'div',
                    'dash-actions',
                    customResInput,
                    button(tr('iam.addResource', '+ Add resource'), 'inline-switch-btn', () => {
                      const v = customResInput.value.trim();
                      if (!v || resArr.includes(v)) return;
                      st.Resource = [...resArr, v];
                      syncDocToText();
                      render();
                    }),
                  )
                : null;

              // Structured Condition Builder Row
              const condNodes: Child[] = condEntries.map((ce, cIdx) => {
                const keyOptions: [string, string][] = [
                  ...catalogConditionKeys.map(
                    (k) =>
                      [k.id, `${k.id} (${locCondKeyLabel(k.id, k.label)})`] as [string, string],
                  ),
                  ...(catalogConditionKeys.some((k) => k.id === ce.key)
                    ? []
                    : [[ce.key, ce.key] as [string, string]]),
                ];
                const keySel = selectEl(keyOptions, ce.key);
                const opSel = selectEl(
                  catalogOperators.map((o) => [o.id, locCondOpLabel(o.id, o.label)]),
                  ce.op,
                );
                const opMeta = catalogOperators.find((o) => o.id === ce.op);
                const valCtrl =
                  opMeta?.valueType === 'boolean'
                    ? selectEl(
                        [
                          ['true', 'true'],
                          ['false', 'false'],
                        ],
                        ce.val === 'false' ? 'false' : 'true',
                      )
                    : input(
                        ce.val,
                        opMeta?.valueType === 'cidr'
                          ? '10.0.0.0/8'
                          : tr('iam.conditionValuesPlaceholder', 'Value(s), comma-separated'),
                      );
                if (readonlyPol) {
                  keySel.disabled = true;
                  opSel.disabled = true;
                  valCtrl.disabled = true;
                }
                const updateCond = () => {
                  const nextRows = condEntries.map((row, i) =>
                    i === cIdx
                      ? {
                          key: keySel.value,
                          op: opSel.value,
                          val: valCtrl.value,
                          ...(row.wasArray === undefined ? {} : { wasArray: row.wasArray }),
                          edited: true,
                        }
                      : row,
                  );
                  writeConditionEntries(nextRows);
                  render();
                };
                keySel.addEventListener('change', () => {
                  const nextKeyId = keySel.value;
                  const keyMeta = catalogConditionKeys.find((k) => k.id === nextKeyId);
                  const usedOpsForKey = new Set(
                    condEntries
                      .filter((r, i) => i !== cIdx && r.key === nextKeyId)
                      .map((r) => r.op),
                  );
                  const targetType = keyMeta?.valueType ?? 'string';
                  const matchingOp = catalogOperators.find(
                    (o) => o.valueType === targetType && !usedOpsForKey.has(o.id),
                  );
                  if (!matchingOp) {
                    iamNotice = {
                      tone: 'error',
                      text: tr(
                        'iam.allOpsUsedNotice',
                        'Condition for "{{key}}" already exists with all matching operators on this statement.',
                        { key: nextKeyId },
                      ),
                    };
                    render();
                    return;
                  }
                  const nextRows = condEntries.map((row, i) =>
                    i === cIdx
                      ? {
                          key: nextKeyId,
                          op: matchingOp.id,
                          val: keyMeta?.placeholder ?? row.val,
                          edited: true,
                        }
                      : row,
                  );
                  writeConditionEntries(nextRows);
                  render();
                });
                opSel.addEventListener('change', updateCond);
                valCtrl.addEventListener('change', updateCond);
                return el(
                  'div',
                  'v4-cnd-row',
                  opSel,
                  keySel,
                  valCtrl,
                  !readonlyPol
                    ? button('×', 'iam-chip-rm', () => {
                        const nextRows = condEntries.filter((_, i) => i !== cIdx);
                        writeConditionEntries(nextRows);
                        render();
                      })
                    : null,
                );
              });
              if (condNodes.length === 0) {
                condNodes.push(
                  text(
                    'span',
                    'dash-muted',
                    tr('iam.noConditions', 'Always applies (no conditions).'),
                  ),
                );
              }
              if (!readonlyPol) {
                condNodes.push(
                  el(
                    'div',
                    'dash-actions',
                    button(tr('iam.addCondition', '+ Add condition'), 'inline-switch-btn', () => {
                      const usedPairs = new Set(condEntries.map((c) => `${c.op}\u0000${c.key}`));
                      let chosenKey = catalogConditionKeys.find(
                        (k) => !condEntries.some((c) => c.key === k.id),
                      );
                      let chosenOp = chosenKey
                        ? catalogOperators.find((o) => o.valueType === chosenKey?.valueType)
                        : undefined;
                      if (!chosenKey || !chosenOp) {
                        for (const keyMeta of catalogConditionKeys) {
                          const opMeta = catalogOperators.find(
                            (o) =>
                              o.valueType === keyMeta.valueType &&
                              !usedPairs.has(`${o.id}\u0000${keyMeta.id}`),
                          );
                          if (opMeta) {
                            chosenKey = keyMeta;
                            chosenOp = opMeta;
                            break;
                          }
                        }
                      }
                      if (!chosenKey || !chosenOp) {
                        iamNotice = {
                          tone: 'error',
                          text: tr(
                            'iam.allCondPairsUsedNotice',
                            'All catalog condition (operator, key) combinations already exist on this statement.',
                          ),
                        };
                        render();
                        return;
                      }
                      const nextRows = [
                        ...condEntries,
                        {
                          op: chosenOp.id,
                          key: chosenKey.id,
                          val: chosenKey.placeholder,
                          edited: true,
                        },
                      ];
                      writeConditionEntries(nextRows);
                      render();
                    }),
                  ),
                );
              }

              editorBody.push(
                el(
                  'div',
                  `iam-stmt-card ${eff === 'Deny' ? 'is-deny' : 'is-allow'}`,
                  el('div', 'v4-stc-head', effSeg, sidInput, dupBtn, removeStmtBtn),
                  el(
                    'div',
                    'v4-sr',
                    text('span', 'v4-sr-label', tr('iam.labelActions', 'Actions')),
                    el('div', 'v4-sr-body', ...actionBodyChildren),
                  ),
                  el(
                    'div',
                    'v4-sr',
                    text('span', 'v4-sr-label', tr('iam.labelResources', 'Resources')),
                    el('div', 'v4-sr-body', resChips, resQuickRow, customResRow),
                  ),
                  el(
                    'div',
                    'v4-sr',
                    text('span', 'v4-sr-label', tr('iam.labelConditions', 'Conditions')),
                    el('div', 'v4-sr-body', ...condNodes),
                  ),
                ),
              );
            });

            if (!readonlyPol) {
              const addBlock = (label: string, stmt: Json) =>
                button(`+ ${label}`, 'pill-btn', () => {
                  const arr = Array.isArray(iamEditorDoc?.Statement)
                    ? (iamEditorDoc.Statement as Json[])
                    : [];
                  arr.push(stmt);
                  if (iamEditorDoc) iamEditorDoc.Statement = arr;
                  syncDocToText();
                  render();
                });
              editorBody.push(
                el(
                  'div',
                  'v4-blk',
                  text('span', 'v4-blk-title', tr('iam.quickRuleBlocks', 'Quick rule blocks')),
                  addBlock(tr('iam.blockAllowRoute', 'Allow Route'), {
                    Sid: 'AllowRoute',
                    Effect: 'Allow',
                    Action: ['route:Invoke', 'jev:Ask'],
                    Resource: ['arn:iamrouter::route/auto'],
                  }),
                  addBlock(tr('iam.blockAllowModelsProviders', 'Allow Models & Providers'), {
                    Sid: 'AllowModelsAndProviders',
                    Effect: 'Allow',
                    Action: ['model:Use', 'provider:Use'],
                    Resource: ['arn:iamrouter::model/*', 'arn:iamrouter::provider/*'],
                  }),
                  addBlock(tr('iam.blockDailyBudgetCap', 'Daily Budget Cap (Deny)'), {
                    Sid: 'StopAtBudget',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
                  }),
                  addBlock(tr('iam.blockRateLimit', 'Rate Limit (Deny)'), {
                    Sid: 'SlowDown',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NumericGreaterThan: { 'iam:RequestsLastMinute': 30 } },
                  }),
                  addBlock(tr('iam.blockDenyHighCost', 'Deny High-Cost Models'), {
                    Sid: 'DenyHighCostModels',
                    Effect: 'Deny',
                    Action: ['model:Use', 'llm:InvokeModel'],
                    Resource: [
                      'arn:iamrouter::model/anthropic/claude-opus*',
                      'arn:iamrouter::model/openai/o1*',
                      'arn:iamrouter::model/openai/o3-pro*',
                      'model:anthropic/claude-opus*',
                      'model:claude-opus*',
                      'model:openai/o1*',
                      'model:openai/o3-pro*',
                    ],
                  }),
                  addBlock(tr('iam.blockCorporateIp', 'Corporate IP Only (Deny)'), {
                    Sid: 'RequireCorporateNetwork',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NotIpAddress: { 'iam:SourceIp': ['10.0.0.0/8'] } },
                  }),
                  addBlock(tr('iam.blockBlankStatement', 'Blank Statement'), {
                    Sid: `Statement${stmts.length + 1}`,
                    Effect: 'Allow',
                    Action: ['route:Invoke'],
                    Resource: ['*'],
                  }),
                ),
              );
            }
          }

          if (!readonlyPol) {
            const hasChanges = iamEditorText !== iamEditorBaselineText;
            editorBody.push(
              el(
                'div',
                'v4-pubbar',
                el(
                  'div',
                  undefined,
                  text(
                    'strong',
                    undefined,
                    hasChanges
                      ? tr('iam.unsavedChanges', 'Unsaved policy changes')
                      : tr('iam.editingVersion', 'Editing {{policyId}} ({{version}})', {
                          policyId: pid,
                          version: str(selPol.version) ?? 'v1',
                        }),
                  ),
                  text(
                    'span',
                    'v4-pubbar-sub',
                    iamEditorErrors.length > 0
                      ? tr(
                          'iam.resolveErrorsBeforeSave',
                          'Resolve schema validation errors before saving.',
                        )
                      : tr(
                          'iam.saveImmutableHint',
                          'Saving creates a new immutable version and activates it atomically.',
                        ),
                  ),
                ),
                el(
                  'div',
                  'dash-actions',
                  button(
                    tr('iam.previewImpact', 'Preview impact (dry run)'),
                    'inline-switch-btn',
                    async () => {
                      if (iamEditorErrors.length > 0 || !iamEditorDoc) return;
                      const res = await mutate('/management/v1/iam/policies/write', {
                        action: 'create-version',
                        policyId: pid,
                        document: iamEditorDoc,
                        dryRun: true,
                      });
                      if (res.state === 'ready') {
                        iamImpactPreview = strings(obj(res.data)?.impacts);
                        render();
                      }
                    },
                  ),
                  hasChanges
                    ? button(tr('common.revert', 'Revert'), 'inline-switch-btn', () =>
                        openPolicyInEditor(selPol),
                      )
                    : null,
                  saveBtnEl,
                ),
              ),
            );
          }

          if (iamImpactPreview !== undefined) {
            editorBody.push(
              notice({
                tone: 'info',
                text:
                  iamImpactPreview.length === 0
                    ? tr(
                        'iam.impactNone',
                        'Impact preview: no effective permission changes detected on probed resources.',
                      )
                    : tr('iam.impactChanges', 'Impact preview: {{changes}}', {
                        changes: iamImpactPreview.join('; '),
                      }),
              }),
            );
          }

          // Attached Entities Card
          const attachedChips: DashboardNode[] = [
            ...attUsers.map((uid) =>
              button(
                tr('iam.userChipPrefix', 'User · {{id}}', { id: uid }),
                'v4-action-chip',
                () => {
                  iamSelectedUser = uid;
                  iamTab = 'users';
                  render();
                },
              ),
            ),
            ...attGroups.map((gid) =>
              button(
                tr('iam.groupChipPrefix', 'Group · {{id}}', { id: gid }),
                'v4-action-chip',
                () => {
                  iamSelectedGroup = gid;
                  iamTab = 'groups';
                  render();
                },
              ),
            ),
            ...attRoles.map((rid) =>
              button(
                tr('iam.roleChipPrefix', 'Role · {{id}}', { id: rid }),
                'v4-action-chip',
                () => {
                  iamSelectedRole = rid;
                  iamTab = 'roles';
                  render();
                },
              ),
            ),
          ];
          editorBody.push(
            card(
              tr('iam.attachedEntities', 'Attached Entities'),
              tr('iam.attachmentsTag', '{{count}} ATTACHMENTS', { count: attachedChips.length }),
              attachedChips.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    tr(
                      'iam.noAttachedEntities',
                      'Not attached to any user, group, or role yet. Attach this policy from the Users, Groups, or Roles tab.',
                    ),
                  )
                : el('div', 'iam-chips', ...attachedChips),
            ),
          );

          // Immutable version history + set-default rollback
          if (versions.length > 0) {
            editorBody.push(
              card(
                tr('iam.policyVersions', 'Policy Versions'),
                tr('iam.versionsTag', '{{count}} VERSIONS', { count: versions.length }),
                table(
                  [
                    tr('iam.colVersion', 'Version'),
                    tr('iam.colAuthor', 'Author'),
                    tr('providers.colStatus', 'Status'),
                    tr('account.colAction', 'Action'),
                  ],
                  versions.map((v) => {
                    const vn = num(v.versionNumber) ?? 1;
                    const isDef = vn === num(selPol.defaultVersion);
                    return [
                      mono(str(v.versionLabel) ?? `v${vn}`),
                      mono(str(v.createdBy) ?? ''),
                      badge(
                        isDef
                          ? tr('iam.defaultActive', 'Default (Active)')
                          : tr('iam.archived', 'Archived'),
                        isDef ? 'pass' : 'muted',
                      ),
                      !isDef && !readonlyPol
                        ? button(
                            tr('iam.setAsDefault', 'Set as default'),
                            'inline-switch-btn',
                            () => {
                              void iamMutate(
                                '/management/v1/iam/policies/write',
                                { action: 'set-default', policyId: pid, versionNumber: vn },
                                tr(
                                  'iam.switchedDefaultNotice',
                                  'Switched {{policyId}} default to v{{version}}.',
                                  { policyId: pid, version: vn },
                                ),
                                () => {
                                  iamEditorDoc = undefined;
                                  iamEditorText = '';
                                  iamEditorBaselineText = '';
                                  iamEditorErrors = [];
                                  iamImpactPreview = undefined;
                                },
                              );
                            },
                          )
                        : text(
                            'span',
                            'dash-muted',
                            isDef
                              ? tr('common.active', 'Active')
                              : tr('common.readOnly', 'Read-only'),
                          ),
                    ];
                  }),
                ),
              ),
            );
          }

          bodyCards.unshift(
            card(
              tr('iam.policyEditorTitle', 'Policy editor: {{policyId}}', { policyId: pid }),
              readonlyPol
                ? tr('common.tagManagedReadOnly', 'MANAGED · READ-ONLY')
                : tr('iam.activeVersionTag', 'ACTIVE {{version}}', {
                    version: str(selPol.version) ?? 'v1',
                  }),
              ...editorBody,
            ),
          );
        }
      }
    } else if (iamTab === 'simulator') {
      const principalOptions: [string, string][] = [
        ...usersList.map(
          (u) =>
            [
              str(u.principalId) ?? '',
              tr('iam.simUserOption', 'User: {{id}}', { id: str(u.principalId) ?? '' }),
            ] as [string, string],
        ),
        ...rolesList.map(
          (r) =>
            [
              `role:${str(r.roleId) ?? ''}`,
              tr('iam.simRoleOption', 'Role: {{id}}', { id: str(r.roleId) ?? '' }),
            ] as [string, string],
        ),
      ];
      if (!iamSimPrincipal && principalOptions.length > 0) {
        iamSimPrincipal = principalOptions[0]?.[0] ?? '';
      }

      const presets: readonly {
        label: string;
        action: string;
        resource: string;
        ctx: Record<string, string>;
      }[] = [
        {
          label: tr('iam.simPresetNormal', 'Route invoke (normal)'),
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto',
          ctx: { 'iam:SpendTodayUsd': '1.2', 'iam:RequestsLastMinute': '4' },
        },
        {
          label: tr('iam.simPresetOverBudget', 'Over $5 budget cap'),
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto',
          ctx: { 'iam:SpendTodayUsd': '5.5' },
        },
        {
          label: tr('iam.simPresetHighCost', 'High-cost model check'),
          action: 'model:Use',
          resource: 'arn:iamrouter::model/anthropic/claude-opus-4',
          ctx: {},
        },
        {
          label: tr('iam.simPresetSelfKeys', 'Self-service own keys'),
          action: 'token:ManageSelf',
          resource: `arn:iamrouter::user/${iamSimPrincipal || 'human:alice'}`,
          ctx: {},
        },
        {
          label: tr('iam.simPresetJevPrompt', 'Jev with prompt shared'),
          action: 'jev:Ask',
          resource: 'arn:iamrouter::route/auto',
          ctx: { 'jev:PromptShared': 'true' },
        },
      ];

      const presetBar = el(
        'div',
        'v4-pre',
        ...presets.map((pr) =>
          button(pr.label, 'pill-btn', () => {
            iamSimAction = pr.action;
            iamSimResource = pr.resource;
            for (const key of Object.keys(iamSimContext)) iamSimContext[key] = '';
            for (const [k, v] of Object.entries(pr.ctx)) iamSimContext[k] = v;
            render();
          }),
        ),
      );

      const pSel =
        principalOptions.length > 0
          ? selectEl(principalOptions, iamSimPrincipal)
          : input(iamSimPrincipal, 'human:alice or role:auditor');
      const aInput = input(iamSimAction, 'route:Invoke');
      const aQuick = selectEl(
        [
          ['', tr('iam.simQuickPickAction', 'Quick pick action…')],
          ...catalogActions.map(
            (a) => [a.id, `${a.id} · ${locActionLabel(a.id, a.label)}`] as [string, string],
          ),
        ],
        '',
      );
      aQuick.addEventListener('change', () => {
        if (!aQuick.value) return;
        iamSimAction = aQuick.value;
        const found = catalogActions.find((a) => a.id === aQuick.value);
        if (found?.resourcePrefix) iamSimResource = found.resourcePrefix;
        render();
      });
      const rInput = input(iamSimResource, 'arn:iamrouter::route/auto');

      const ctxInputs: Record<string, DashboardNode> = {};
      const ctxFields: DashboardNode[] = [];
      for (const ck of catalogConditionKeys.filter((k) =>
        [
          'iam:SpendTodayUsd',
          'iam:RequestsLastMinute',
          'iam:InputTokens',
          'jev:PromptShared',
          'sso:Group',
          'iam:SourceIp',
        ].includes(k.id),
      )) {
        const inp = input(
          iamSimContext[ck.id] ?? '',
          ck.placeholder || tr('common.optional', 'optional'),
        );
        ctxInputs[ck.id] = inp;
        ctxFields.push(field(`${locCondKeyLabel(ck.id, ck.label)} (${ck.id})`, inp));
      }

      const simForm = el(
        'form',
        'dash-form',
        el(
          'div',
          'dash-filter-row',
          field(tr('iam.simPrincipalLabel', 'Principal (User or Role)'), pSel),
          field(tr('iam.simQuickActionLabel', 'Quick action'), aQuick),
        ),
        el(
          'div',
          'dash-filter-row',
          field(tr('iam.simActionLabel', 'Action'), aInput),
          field(tr('iam.simResourceLabel', 'Resource'), rInput),
        ),
        el('div', 'dash-filter-row', ...ctxFields),
        text('button', 'btn-primary btn-compact', tr('iam.simRunBtn', 'Run policy simulation')),
      );
      simForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        iamSimPrincipal = pSel.value.trim();
        iamSimAction = aInput.value.trim();
        iamSimResource = rInput.value.trim();
        const context: Record<string, string | number | boolean> = {};
        for (const [k, node] of Object.entries(ctxInputs)) {
          const val = node.value.trim();
          iamSimContext[k] = val;
          if (!val) continue;
          if (val === 'true') context[k] = true;
          else if (val === 'false') context[k] = false;
          else if (
            /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(val) &&
            k !== 'iam:SourceIp' &&
            k !== 'sso:Group'
          ) {
            context[k] = Number(val);
          } else {
            context[k] = val;
          }
        }
        iamSimResult = { state: 'loading' };
        render();
        const res = await mutate('/management/v1/iam/simulate', {
          principalId: iamSimPrincipal,
          action: iamSimAction,
          resource: iamSimResource,
          ...(Object.keys(context).length > 0 ? { context } : {}),
        });
        if (res.state === 'idle') return;
        iamSimResult = res.state === 'ready' ? { state: 'ready', data: obj(res.data) ?? {} } : res;
        render();
      });

      const simResultNodes: Child[] = [];
      if (iamSimResult.state === 'ready') {
        const d = iamSimResult.data;
        const eff = str(d.effect) ?? 'Deny';
        const reason = str(d.reason) ?? 'implicit-deny';
        const deciding = obj(d.decidingStatement);
        const stmts = list(d.statements);
        const denyStmts = stmts.filter((s) => str(s.effect) === 'Deny');
        const allowStmts = stmts.filter((s) => str(s.effect) === 'Allow');
        const hitDenies = denyStmts.filter((s) => str(s.match) === 'matched').length;
        const hitAllows = allowStmts.filter((s) => str(s.match) === 'matched').length;

        const verdictClass =
          eff === 'Allow'
            ? 'iam-verdict is-allow'
            : reason === 'explicit-deny' || reason === 'trust-denied' || reason === 'inactive'
              ? 'iam-verdict is-deny'
              : 'iam-verdict is-implicit';
        const verdictTitle =
          eff === 'Allow'
            ? tr('iam.simVerdictAllow', 'ALLOW')
            : reason === 'explicit-deny'
              ? tr('iam.simVerdictExplicitDeny', 'EXPLICIT DENY')
              : reason === 'trust-denied'
                ? tr('iam.simVerdictTrustDenied', 'TRUST POLICY DENIED')
                : reason === 'inactive'
                  ? tr('iam.simVerdictInactive', 'PRINCIPAL INACTIVE (DENY)')
                  : tr('iam.simVerdictImplicitDeny', 'IMPLICIT DENY');
        simResultNodes.push(
          el(
            'div',
            verdictClass,
            text('strong', undefined, verdictTitle),
            text(
              'span',
              'mono',
              deciding
                ? tr(
                    'iam.simDecidedBy',
                    'Decided by {{policyId}} ({{policyVersion}}) / {{sid}} via {{source}}',
                    {
                      policyId: str(deciding.policyId) ?? '',
                      policyVersion: str(deciding.policyVersion) ?? '',
                      sid: str(deciding.sid) ?? `#${num(deciding.statementIndex) ?? 0}`,
                      source: str(deciding.source) ?? '',
                    },
                  )
                : tr(
                    'iam.simNoMatchingAllow',
                    'No matching Allow statement found across attached policies.',
                  ),
            ),
          ),
        );

        // v4 4-step Evaluation Pipeline
        const step = (cls: string, label: string, detail: string) =>
          el('li', cls, text('strong', undefined, label), text('span', undefined, detail));
        simResultNodes.push(
          el(
            'ol',
            'v4-evs',
            step(
              reason === 'inactive' ? 'is-stop-bad' : 'is-done',
              tr('iam.simStep1', '1. Principal Status'),
              reason === 'inactive'
                ? tr('iam.simStep1Disabled', 'Disabled (stop)')
                : tr('common.active', 'Active'),
            ),
            step(
              reason === 'inactive' ? '' : reason === 'explicit-deny' ? 'is-stop-bad' : 'is-done',
              tr('iam.simStep2', '2. Explicit Deny'),
              reason === 'inactive'
                ? tr('iam.simStepSkipped', 'Skipped')
                : tr('iam.simStepMatched', '{{hits}}/{{total}} matched', {
                    hits: hitDenies,
                    total: denyStmts.length,
                  }),
            ),
            step(
              eff === 'Allow' ? 'is-stop-ok' : reason === 'implicit-deny' ? 'is-done' : '',
              tr('iam.simStep3', '3. Allow'),
              reason === 'explicit-deny' || reason === 'inactive'
                ? tr('iam.simStepSkipped', 'Skipped')
                : tr('iam.simStepMatched', '{{hits}}/{{total}} matched', {
                    hits: hitAllows,
                    total: allowStmts.length,
                  }),
            ),
            step(
              reason === 'implicit-deny' ? 'is-stop-mut' : '',
              tr('iam.simStep4', '4. Implicit Deny'),
              reason === 'implicit-deny'
                ? tr('iam.simStepDefaultDeny', 'Default deny')
                : tr('iam.simStepNotReached', 'Not reached'),
            ),
          ),
        );

        // Grouped Per-Policy Statement Trace Cards
        if (stmts.length > 0) {
          const grouped = new Map<string, Json[]>();
          for (const st of stmts) {
            const key = `${str(st.source) ?? ''}|${str(st.policyId) ?? ''}|${str(st.policyVersion) ?? ''}`;
            const bucket = grouped.get(key) ?? [];
            bucket.push(st);
            grouped.set(key, bucket);
          }
          for (const [, rows] of grouped) {
            const first = rows[0] ?? {};
            const pId = str(first.policyId) ?? '';
            const pVer = str(first.policyVersion) ?? '';
            const src = str(first.source) ?? '';
            const isDecidingGroup =
              deciding !== undefined &&
              str(deciding.policyId) === pId &&
              str(deciding.source) === src;
            const polMatch = policiesList.find((p) => str(p.policyId) === pId);
            simResultNodes.push(
              el(
                'div',
                `v4-tr1${isDecidingGroup ? ' is-deciding' : ''}`,
                el(
                  'div',
                  'v4-trh',
                  polMatch
                    ? button(`${pId} (${pVer})`, 'link-btn mono', () =>
                        openPolicyInEditor(polMatch),
                      )
                    : text('strong', 'mono', `${pId} (${pVer})`),
                  badge(src, 'muted'),
                  isDecidingGroup
                    ? badge(
                        tr('iam.simDecidingPolicy', 'Deciding policy'),
                        eff === 'Allow' ? 'pass' : 'error',
                      )
                    : null,
                ),
                ...rows.map((s) => {
                  const sEff = str(s.effect) ?? 'Deny';
                  const sMatch = str(s.match) ?? 'not-applicable';
                  const matchTone =
                    sMatch === 'matched'
                      ? sEff === 'Allow'
                        ? 'pass'
                        : 'error'
                      : sMatch === 'condition-failed' || sMatch === 'condition-missing'
                        ? 'warn'
                        : 'muted';
                  return el(
                    'div',
                    'v4-tr-row',
                    el(
                      'div',
                      'dash-actions',
                      badge(sEff, sEff === 'Allow' ? 'pass' : 'error'),
                      text(
                        'span',
                        'mono',
                        str(s.sid) ??
                          tr('iam.simStatementNum', 'Statement #{{index}}', {
                            index: num(s.statementIndex) ?? 0,
                          }),
                      ),
                    ),
                    badge(tr(`iam.simMatch.${sMatch}`, sMatch), matchTone),
                  );
                }),
              ),
            );
          }
        }
      } else if (iamSimResult.state === 'error') {
        simResultNodes.push(
          errorState(iamSimResult.status, tr('subject.policySimulation', 'policy simulation')),
        );
      } else if (iamSimResult.state === 'loading') {
        simResultNodes.push(loadingState());
      } else {
        simResultNodes.push(
          emptyState(
            tr('iam.simReadyTitle', 'Ready to simulate'),
            tr(
              'iam.simReadyDetail',
              'Select a principal, action, and resource (or click a scenario preset above) to inspect which policy statement decides.',
            ),
          ),
        );
      }

      bodyCards.push(
        card(
          tr('iam.simTitle', 'Interactive Policy Simulator'),
          tr('common.tagEvaluateLivePolicies', 'EVALUATE LIVE POLICIES'),
          presetBar,
          el(
            'div',
            'v4-g12',
            panel('dash-filters', simForm),
            el('div', 'v4-col', ...simResultNodes),
          ),
        ),
      );
    }

    return [
      card(
        tr('iam.title', 'IAM Administration'),
        canWrite
          ? tr('common.tagReadWrite', 'READ / WRITE')
          : tr('common.tagReadOnly', 'READ-ONLY'),
        subtabs,
        notice(iamNotice),
        headerActions,
      ),
      ...bodyCards,
    ];
  }

  function render() {
    if (!session) return;
    if (!isViewAllowed(view)) view = 'overview';
    const meta = views.find((item) => item.id === view) ?? views[0];
    if (!meta) return;
    rail.setAttribute('aria-label', tr('shell.navAria', 'Management sections'));
    titleNode.textContent = tr(meta.labelKey, meta.labelFallback);
    subtitleNode.textContent = tr(meta.subtitleKey, meta.subtitleFallback);
    roleFootNode.textContent =
      session.permissions?.isAdmin || session.permissions?.iamWrite
        ? tr('shell.roleAdmin', 'Administrator')
        : tr('shell.roleMember', 'Member');
    methodNode.textContent =
      session.authMethod === 'sso'
        ? tr('shell.authSso', 'AUTH: SSO')
        : tr('shell.authStandard', 'AUTH: STANDARD');
    signOutNode.textContent = tr('shell.signOut', 'Sign out');
    for (const [id, entry] of navButtons) {
      const itemMeta = views.find((v) => v.id === id);
      if (itemMeta) entry.label.textContent = tr(itemMeta.labelKey, itemMeta.labelFallback);
      const visible = isViewAllowed(id);
      if (visible) entry.button.removeAttribute('hidden');
      else entry.button.setAttribute('hidden', 'hidden');
      if (id === view) entry.button.setAttribute('aria-current', 'page');
      else entry.button.removeAttribute('aria-current');
    }
    for (const group of navGroupHeadings.values()) {
      group.node.textContent = tr(group.key, group.fallback);
      const anyVisible = group.items.some((id) => isViewAllowed(id));
      if (anyVisible) group.node.removeAttribute('hidden');
      else group.node.setAttribute('hidden', 'hidden');
    }
    const nodes =
      view === 'overview'
        ? renderOverview()
        : view === 'models'
          ? renderModels()
          : view === 'routing'
            ? renderRouting()
            : view === 'playground'
              ? renderPlayground()
              : view === 'providers'
                ? renderProviders()
                : view === 'tokens'
                  ? renderTokens()
                  : view === 'history'
                    ? renderHistory()
                    : view === 'iam'
                      ? renderIam()
                      : view === 'settings'
                        ? renderSettings()
                        : renderAccount();
    content.replaceChildren(...nodes);
  }

  function reset() {
    epoch++;
    secretEpoch++;
    session = undefined;
    view = 'overview';
    models = { state: 'idle' };
    overviewUsage = { state: 'idle' };
    overviewSummary = { state: 'idle' };
    tokenList = { state: 'idle' };
    iamTab = 'users';
    iamUsers = { state: 'idle' };
    iamGroups = { state: 'idle' };
    iamRoles = { state: 'idle' };
    iamPolicies = { state: 'idle' };
    iamCatalog = { state: 'idle' };
    iamSelectedUser = undefined;
    iamSelectedGroup = undefined;
    iamSelectedRole = undefined;
    iamSelectedPolicy = undefined;
    iamPolicyFilter = 'all';
    iamPolicySearch = '';
    iamUserPolicySearch = '';
    iamUserPolicyFilter = 'all';
    iamGroupPolicySearch = '';
    iamGroupPolicyFilter = 'all';
    iamRolePolicySearch = '';
    iamRolePolicyFilter = 'all';
    iamEditorMode = 'visual';
    iamEditorDoc = undefined;
    iamEditorText = '';
    iamEditorBaselineText = '';
    iamEditorErrors = [];
    iamActionPickerOpen = null;
    iamActionSearch = '';
    iamImpactPreview = undefined;
    iamSimPrincipal = '';
    iamSimAction = 'route:Invoke';
    iamSimResource = 'arn:iamrouter::route/auto';
    for (const key of Object.keys(iamSimContext)) iamSimContext[key] = '';
    iamSimResult = { state: 'idle' };
    iamNotice = undefined;
    publication = { state: 'idle' };
    publishedConfig = { state: 'idle' };
    modelDetail = undefined;
    modelFilter = { search: '', input: '', output: '', parameter: '', sort: 'alias-asc' };
    historyMode = 'usage';
    historyFilters = { principal: '', model: '', requestId: '', from: '', to: '' };
    historyCursor = null;
    historyCursors = [];
    historyPage = { state: 'idle' };
    revisions = { state: 'idle' };
    inspected = undefined;
    registry = { state: 'idle' };
    draftRoutes = undefined;
    draftSourceLabel = undefined;
    showRawJson = false;
    routingStates = { state: 'idle' };
    routingStateJev = null;
    jevConfigLoad = { state: 'idle' };
    jevForm = {
      enabled: false,
      endpointUrl: '',
      token: '',
      clearToken: false,
      model: '',
      timeoutMs: '3000',
      defaultSharePrompt: false,
    };
    jevFormSynced = false;
    jevSaving = false;
    jevTesting = false;
    jevResetting = false;
    jevNotice = undefined;
    jevTestResult = undefined;
    routingTraces = { state: 'idle' };
    playgroundAlias = '';
    playgroundUseDraft = false;
    playgroundSeed = '1';
    playgroundJevMode = 'ok';
    playgroundJevModeUserSet = false;
    playgroundFailures = {};
    playgroundResult = { state: 'idle' };
    providerAccounts = { state: 'idle' };
    providerFilter = { search: '', tab: 'all' };
    providerNotice = undefined;
    providerModal = 'closed';
    providerModalNotice = undefined;
    settingsAccountId = undefined;
    settingsDraft = undefined;
    deletingAccountId = undefined;
    issuedSecret = undefined;
    tokenNotice = undefined;
    routingNotice = undefined;
    accountSessions = { state: 'idle' };
    accountSessionsNotice = undefined;
    accountPasswordNotice = undefined;
    pendingIssue = undefined;
    pendingRevoke = undefined;
    pendingPublish = undefined;
    createDraft = '';
    busy = false;
    principalNode.textContent = '';
    content.replaceChildren();
  }

  if (env.i18n?.subscribe) {
    env.i18n.subscribe(() => {
      if (session) render();
    });
  }
  if (env.theme?.subscribe) {
    env.theme.subscribe(() => {
      if (session && view === 'settings') render();
    });
  }

  return {
    open(next: DashboardSession) {
      reset();
      session = next;
      playgroundJevMode = next.capabilities.jevChoice === true ? 'live' : 'ok';
      playgroundJevModeUserSet = false;
      view = resolveViewId(env.initialView);
      principalNode.textContent = next.principalId;
      const cleanInitial = next.principalId.replace(/^(?:human|service):/u, '').slice(0, 1);
      avatarNode.textContent = (cleanInitial || 'U').toUpperCase();
      roleFootNode.textContent =
        next.permissions?.isAdmin || next.permissions?.iamWrite
          ? tr('shell.roleAdmin', 'Administrator')
          : tr('shell.roleMember', 'Member');
      methodNode.textContent =
        next.authMethod === 'sso'
          ? tr('shell.authSso', 'AUTH: SSO')
          : tr('shell.authStandard', 'AUTH: STANDARD');
      env.root.replaceChildren(shell);
      render();
      void loadModels();
      void loadOverviewUsage();
      if (next.capabilities.overview) void loadOverviewSummary();
      void loadPublication();
      if (view === 'routing') {
        void loadRevisions();
        if (next.capabilities.approvedRegistry) void loadRegistry();
        if (next.capabilities.routingState) void loadRoutingStates();
        void loadJevConfig(true);
      } else if (view === 'playground') {
        if (next.capabilities.routingTraces) void loadRoutingTraces();
      } else if (view === 'providers') {
        void loadProviderCatalog();
        if (next.capabilities.providerAccounts) void loadProviderAccounts();
        if (next.capabilities.approvedRegistry) void loadRegistry();
      } else if (view === 'history') {
        void loadHistory();
      } else if (view === 'tokens') {
        if (next.capabilities.overview) void loadTokenList();
      } else if (view === 'iam') {
        void loadIamAll();
      } else if (view === 'account' && next.capabilities.accountSessions) {
        void loadAccountSessions();
      }
    },
    close() {
      reset();
      env.root.replaceChildren();
    },
    clearSecrets() {
      secretEpoch++;
      issuedSecret = undefined;
      pendingIssue = undefined;
      jevForm = { ...jevForm, token: '', clearToken: false };
      settingsAccountId = undefined;
      settingsDraft = undefined;
      deletingAccountId = undefined;
      providerModal = 'closed';
      providerModalNotice = undefined;
      createDraft = '';
      render();
    },
  };
}
