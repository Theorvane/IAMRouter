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
export interface DashboardEnv {
  readonly document: DashboardDocument;
  readonly root: DashboardNode;
  /** Same-origin private request; the host adds markers and the session CSRF header. */
  readonly request: (
    path: string,
    init?: { readonly method: 'POST'; readonly body: unknown },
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
}
export interface DashboardController {
  open(session: DashboardSession): void;
  close(): void;
  clearSecrets(): void;
}

export function mountManagementDashboard(env: DashboardEnv): DashboardController {
  const doc = env.document;
  const svgNs = 'http://www.w3.org/2000/svg';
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
    | 'account';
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

  const views: readonly { id: ViewId; label: string; route: string; subtitle: string }[] = [
    {
      id: 'overview',
      label: 'Overview',
      route: '/overview',
      subtitle: 'Observed usage, recorded outcomes, authorized models and capability boundaries.',
    },
    {
      id: 'models',
      label: 'Models',
      route: '/models',
      subtitle: 'Authorized model catalog with published metadata and ordered fallback chains.',
    },
    {
      id: 'routing',
      label: 'Routing & Fallbacks',
      route: '/routing',
      subtitle:
        'Configure multi-stage fallback chains, stage strategies, cooldown/circuit status, and immutable revisions.',
    },
    {
      id: 'playground',
      label: 'Playground',
      route: '/playground',
      subtitle:
        'Test dry-run multi-stage routing plans, Jev Choice fallbacks, and failure waterfalls without calling upstream providers.',
    },
    {
      id: 'providers',
      label: 'Providers & Keys',
      route: '/providers',
      subtitle: 'Approved provider destinations and owner-scoped write-only encrypted credentials.',
    },
    {
      id: 'history',
      label: 'Analytics & Logs',
      route: '/analytics',
      subtitle: 'Durable request analytics, latency, cost attribution and gateway audit logs.',
    },
    {
      id: 'tokens',
      label: 'Proxy Tokens',
      route: '/proxy-tokens',
      subtitle: 'Issue and revoke proxy credentials under iam:Manage or token:ManageSelf.',
    },
    {
      id: 'iam',
      label: 'IAM',
      route: '/iam',
      subtitle: 'Users, groups, assumable roles, composable JSON policies, and policy simulator.',
    },
    {
      id: 'account',
      label: 'Account',
      route: '/account',
      subtitle: 'Signed-in principal, native session policy and operational boundaries.',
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
  let routingTraces: Load<Json[]> = { state: 'idle' };
  let playgroundAlias = '';
  let playgroundUseDraft = false;
  let playgroundSeed = '1';
  let playgroundJevMode = 'ok';
  let playgroundFailures: Record<string, string> = {};
  let playgroundResult: Load<Json> = { state: 'idle' };
  let providerAccounts: Load<Json[]> = { state: 'idle' };
  let providerFilter = { search: '', kind: '' };
  let providerNotice: { tone: 'pass' | 'error' | 'info'; text: string } | undefined;
  let rotatingAccountId: string | undefined;
  let editingAccountId: string | undefined;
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
    if (value === undefined) return 'Unknown';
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
    if (counted === 0) return 'None reported';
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
      return { label: 'Denied', detail: `Your IAM policy does not allow ${subject}.` };
    if (status === 404)
      return { label: 'Not available', detail: `${subject} is not configured on this runtime.` };
    if (status === 400)
      return { label: 'Invalid', detail: 'The request was rejected. Check the filters.' };
    if (status === 409)
      return {
        label: 'Conflict',
        detail: 'Publication changed since it was read. Refresh and review again.',
      };
    return {
      label: 'Unavailable',
      detail: `${subject} is unavailable: backend, database grant or durable audit not ready.`,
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
    return el('div', 'dash-state', badge('Loading', 'muted'), text('span', 'dash-state-text', '…'));
  }
  function notice(value: { tone: 'pass' | 'error' | 'info'; text: string } | undefined) {
    if (!value) return null;
    const node = el(
      'div',
      `dash-notice is-${value.tone}`,
      badge(
        value.tone === 'pass' ? 'Done' : value.tone === 'error' ? 'Error' : 'Info',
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
  async function read(path: string, body?: unknown): Promise<Settled> {
    const started = epoch;
    try {
      const response = await env.request(
        path,
        body === undefined ? undefined : { method: 'POST', body },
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
  async function loadRoutingStates() {
    if (session?.capabilities.routingState === false) return;
    const started = epoch;
    routingStates = { state: 'loading' };
    render();
    const result = await read('/management/v1/routing/state');
    if (!current(started) || result.state === 'idle') return;
    routingStates =
      result.state === 'ready' ? { state: 'ready', data: list(obj(result.data)?.targets) } : result;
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
          ? `Reset cooldown/circuit state for ${targetKey}.`
          : 'Reset all target cooldown/circuit states.',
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
      body.simulatedJev = { mode: playgroundJevMode };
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
    if (!docObj) return ['Policy document must be a JSON object'];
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
      if (!allowedTop.includes(k)) errors.push(`Unknown policy field "${k}"`);
    }
    if (docObj.Version !== '2026-12-17' && docObj.Version !== '2012-10-17') {
      errors.push('Version must be "2026-12-17" or "2012-10-17"');
    }
    if (docObj.Id !== undefined && !isValidSid(docObj.Id)) {
      errors.push('Id must be a non-empty string (max 128 chars)');
    }
    const stmts = Array.isArray(docObj.Statement) ? docObj.Statement : null;
    if (!stmts || stmts.length === 0 || stmts.length > 256) {
      errors.push('Statement must be a non-empty array of up to 256 statements');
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
        errors.push(`Statement[${idx}] must be an object`);
        return;
      }
      for (const k of Object.keys(s)) {
        if (!allowedStmt.includes(k)) errors.push(`Statement[${idx}]: unknown field "${k}"`);
      }
      if (s.Sid !== undefined && !isValidSid(s.Sid)) {
        errors.push(`Statement[${idx}].Sid must be a non-empty string (max 128 chars)`);
      }
      if (s.Effect !== 'Allow' && s.Effect !== 'Deny') {
        errors.push(`Statement[${idx}].Effect must be Allow or Deny`);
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
        errors.push(`Statement[${idx}].Action must be a non-empty string or string array`);
      }
      if (
        resources.length === 0 ||
        resources.length > 1024 ||
        resources.some((r) => !isValidPattern(r))
      ) {
        errors.push(`Statement[${idx}].Resource must be a non-empty string or string array`);
      }
      if (s.Condition !== undefined) {
        const cond = obj(s.Condition);
        const condEntriesList = cond ? Object.entries(cond) : [];
        if (!cond || condEntriesList.length === 0 || condEntriesList.length > 32) {
          errors.push(`Statement[${idx}].Condition must contain 1 to 32 operators`);
        } else {
          for (const [op, rawKmap] of condEntriesList) {
            if (!allowedOps.includes(op)) {
              errors.push(`Statement[${idx}].Condition: unknown operator "${op}"`);
              continue;
            }
            const kmap = obj(rawKmap);
            const kEntries = kmap ? Object.entries(kmap) : [];
            if (!kmap || kEntries.length === 0 || kEntries.length > 64) {
              errors.push(`Statement[${idx}].Condition.${op} must map 1 to 64 keys`);
              continue;
            }
            for (const [ck, rawVal] of kEntries) {
              if (!condKeyRe.test(ck)) {
                errors.push(`Statement[${idx}].Condition.${op}: invalid condition key "${ck}"`);
                continue;
              }
              const vals = Array.isArray(rawVal) ? rawVal : [rawVal];
              if (vals.length === 0 || vals.length > 64) {
                errors.push(
                  `Statement[${idx}].Condition.${op}.${ck}: operand must be non-empty (max 64 values)`,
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
                      `Statement[${idx}].Condition.${op}.${ck}: value must be a finite number`,
                    );
                    break;
                  }
                } else if (op === 'Bool') {
                  const okBool = typeof item === 'boolean' || item === 'true' || item === 'false';
                  if (!okBool) {
                    errors.push(`Statement[${idx}].Condition.${op}.${ck}: value must be a boolean`);
                    break;
                  }
                } else if (ipOps.includes(op)) {
                  if (!isValidCidr(item)) {
                    errors.push(
                      `Statement[${idx}].Condition.${op}.${ck}: value must be a valid IPv4/IPv6 or CIDR`,
                    );
                    break;
                  }
                } else if (stringOps.includes(op)) {
                  if (typeof item !== 'string' || item.length > 512 || hasCtrl(item)) {
                    errors.push(
                      `Statement[${idx}].Condition.${op}.${ck}: value must be a valid string`,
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
  rail.setAttribute('aria-label', 'Management sections');
  const titleNode = text('h1', 'console-title', 'Overview');
  const routeNode = text('span', 'route-pill', '/management/overview');
  const subtitleNode = text('p', 'console-subtitle', '');
  const avatarNode = text('span', 'console-avatar', 'U');
  avatarNode.setAttribute('aria-hidden', 'true');
  const principalNode = text('span', 'console-principal mono', '');
  principalNode.setAttribute('id', 'principal-name');
  const roleFootNode = text('span', 'console-rail-foot', 'Member');
  const methodNode = text('span', 'badge badge-secure', 'AUTH: STANDARD');
  methodNode.setAttribute('id', 'principal-method');
  const envPillNode = el(
    'span',
    'v4-env',
    el('span', 'v4-dot ok'),
    text('span', undefined, 'Session active'),
  );
  const signOutNode = button('Sign out', 'btn-secondary btn-compact', () => env.signOut());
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
      el('div', 'console-user-meta', principalNode, roleFootNode),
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
        el(
          'div',
          'console-heading',
          el('div', 'console-title-row', titleNode, routeNode),
          subtitleNode,
        ),
        el('div', 'console-identity', envPillNode, methodNode),
      ),
      content,
    ),
  );
  const navGroups: readonly { readonly heading: string; readonly items: readonly ViewId[] }[] = [
    { heading: 'Overview', items: ['overview'] },
    { heading: 'Routing & Models', items: ['models', 'routing', 'playground', 'providers'] },
    { heading: 'Observability', items: ['history'] },
    { heading: 'Access', items: ['iam', 'tokens', 'account'] },
  ];
  const navButtons = new Map<ViewId, DashboardNode>();
  const navGroupHeadings = new Map<string, { node: DashboardNode; items: readonly ViewId[] }>();
  for (const group of navGroups) {
    const headingNode = text('div', 'console-nav-group', group.heading);
    navGroupHeadings.set(group.heading, { node: headingNode, items: group.items });
    rail.append(headingNode);
    for (const viewId of group.items) {
      const item = views.find((v) => v.id === viewId);
      if (!item) continue;
      const node = el(
        'button',
        'console-nav-btn',
        strokeIcon(item.id, 16),
        text('span', undefined, item.label),
      );
      node.setAttribute('type', 'button');
      node.setAttribute('data-view', item.id);
      node.addEventListener('click', (event) => {
        event.preventDefault();
        navigate(item.id);
      });
      navButtons.set(item.id, node);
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
      rotatingAccountId = undefined;
      editingAccountId = undefined;
      // Keep a notice produced while away until the tokens view has shown it.
      if (view === 'tokens') tokenNotice = undefined;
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
    }
    if (next === 'playground') {
      if (publication.state === 'idle') void loadPublication();
      if (session?.capabilities.routingTraces && routingTraces.state === 'idle')
        void loadRoutingTraces();
    }
    if (next === 'providers') {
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
    navButtons.get(next)?.focus();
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
        `${integer(total)} observed tokens · ${segments.length} providers · ${rows.length - excluded} reported records`,
      ),
      text('span', undefined, 'Total quota: not available'),
    );
    const chart = svg('svg', {
      viewBox: '0 0 1000 12',
      preserveAspectRatio: 'none',
      class: 'dash-bar',
      role: 'img',
      'aria-label': `Observed tokens by inference provider, ${integer(total)} total`,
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
        tip.textContent = `${segment.provider}: ${integer(segment.tokens)} tokens, ${segment.requests} requests`;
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
            `${integer(segment.tokens)} tok · ${segment.requests} req · ${total ? ((segment.tokens / total) * 100).toFixed(1) : '0.0'}%`,
          ),
        ),
      );
    }
    figure.append(header, chart);
    if (total === 0)
      figure.append(text('p', 'dash-muted', 'No reported token usage on the current page yet.'));
    else figure.append(legend);
    if (excluded > 0)
      figure.append(
        text(
          'p',
          'dash-muted',
          `${excluded} records without reported usage are excluded; missing usage is never counted as zero.`,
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
    const usageKpi =
      overviewUsage.state === 'ready'
        ? kpi(
            'Observed usage',
            'LIVE READ',
            `${integer(tokens)} tokens`,
            text(
              'p',
              'dash-kpi-line',
              `${integer(overviewOutcomes.requests)} req · ${overviewOutcomes.succeeded} ok · ${overviewOutcomes.failed} fail`,
            ),
            text('p', 'dash-kpi-line', `Est. ${moneyTotals(usageRows, 'estimatedCost')}`),
            text('p', 'dash-kpi-line', `Billed ${moneyTotals(usageRows, 'upstreamBilledCost')}`),
            text('p', 'dash-kpi-foot', 'Current page only — not an invoice or all-pages total'),
          )
        : kpi(
            'Observed usage',
            'LIVE READ',
            overviewUsage.state === 'error'
              ? statusMessage(overviewUsage.status, 'usage history').label
              : 'Loading',
            overviewUsage.state === 'error'
              ? text(
                  'p',
                  'dash-kpi-line',
                  statusMessage(overviewUsage.status, 'usage history').detail,
                )
              : null,
          );
    const quota = kpi(
      'Organization quota',
      'NOT AVAILABLE',
      'Not available',
      el('div', 'dash-track-empty'),
      text('p', 'dash-kpi-line', 'No quota, plan or spend-limit API exists. Remaining: unknown.'),
    );
    const modelCount =
      models.state === 'ready'
        ? kpi(
            'Authorized models',
            'LIVE READ',
            integer(models.data.length),
            text('p', 'dash-kpi-line', 'IAM-filtered for this principal.'),
          )
        : kpi(
            'Authorized models',
            'LIVE READ',
            models.state === 'error'
              ? statusMessage(models.status, 'the catalog').label
              : 'Loading',
          );
    const sessionKpi = kpi(
      'Signed-in session',
      'LIVE READ',
      session?.authMethod === 'sso' ? 'AUTH: SSO' : 'AUTH: STANDARD',
      text('p', 'dash-kpi-line mono', session?.principalId ?? ''),
      text(
        'p',
        'dash-kpi-line',
        session?.authMethod === 'sso'
          ? 'Fixed lifetime ≤ 300 s, no sliding refresh.'
          : '15 min idle · 8 h absolute.',
      ),
    );
    const barCard = card(
      'Observed tokens by inference provider',
      'LIVE READ',
      overviewUsage.state === 'ready'
        ? providerBar(usageRows)
        : overviewUsage.state === 'error'
          ? errorState(overviewUsage.status, 'usage history')
          : loadingState(),
      text(
        'p',
        'dash-kpi-foot',
        'Latest 100 records for this principal. Current page only — not an invoice or all-pages total.',
      ),
    );
    const recent =
      overviewUsage.state === 'ready'
        ? usageRows.length === 0
          ? emptyState('Empty', 'No usage records for this principal yet.')
          : table(
              ['Occurred (UTC)', 'Model / provider', 'Tokens', 'Est. / billed', 'Outcome'],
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
          ? errorState(overviewUsage.status, 'usage history')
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
                revision === undefined ? 'Unpublished' : `Published rev ${revision}`,
                revision === undefined ? 'muted' : 'secure',
              ),
              badge(`Generation ${generation ?? '?'}`, 'secure'),
              badge('Runtime activation: not wired', 'dashed'),
            );
          })()
        : publication.state === 'error'
          ? errorState(publication.status, 'owned routing configuration')
          : loadingState();
    const modelPreview =
      models.state === 'ready'
        ? models.data.length === 0
          ? emptyState('Empty', 'No models are currently permitted for this principal.')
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
                      `${num(model.context_length) ? `${integer(num(model.context_length) ?? 0)} ctx` : 'ctx not published'} · ${strings(obj(model.architecture)?.input_modalities).join('+') || 'modalities not published'}`,
                    ),
                  ),
                ),
            )
        : models.state === 'error'
          ? errorState(models.status, 'the catalog')
          : loadingState();
    const boundaries = el(
      'div',
      'dash-strip',
      ...[
        caps?.overview ? 'Quota & usage overview: enabled' : 'Quota / plan API: not available',
        caps?.overview ? 'Proxy-token inventory: enabled' : 'Proxy-token inventory: not available',
        caps?.iam ? 'IAM management: enabled' : 'IAM management: not configured',
        'Live provider health: unknown',
        'Owned routing activation: not wired',
        caps?.tokenWrites ? 'Token writes: enabled' : 'Token writes: not configured',
        caps?.routingWrites ? 'Routing writes: enabled' : 'Routing writes: not configured',
        caps?.providerAccounts
          ? 'Provider key custody: enabled'
          : 'Provider key custody: not configured',
      ].map((label) => badge(label, label.endsWith('enabled') ? 'secure' : 'dashed')),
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
                    isSelfScope ? 'Personal request quota' : 'Total request limit & usage',
                  ),
                  badge(
                    mode === 'configured' && reqLimit !== undefined
                      ? `${reqPct ?? 0}% used`
                      : 'Unlimited / Not configured',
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
                    ? `${integer(reqUsed)} / ${integer(reqLimit)} req`
                    : `${integer(reqUsed)} req (no limit set)`,
                ),
                progressMeter(reqPct, 'Request quota utilization'),
                text(
                  'p',
                  'dash-kpi-line',
                  reqRemaining !== undefined
                    ? `Remaining: ${integer(reqRemaining)} requests${!isSelfScope ? ` across ${integer(configuredPrincipals)} configured principals` : ''}`
                    : 'Measured usage only; no request limit is configured.',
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
                    isSelfScope ? 'Personal token usage' : 'Total token usage',
                  ),
                  badge('Measured · Unlimited', 'muted'),
                ),
                text('p', 'dash-kpi-value mono', `${integer(tokUsed)} tokens`),
                el('div', 'dash-track-empty'),
                text(
                  'p',
                  'dash-kpi-line',
                  `Prompt ${integer(num(ovKpis?.promptTokens) ?? 0)} · Completion ${integer(num(ovKpis?.completionTokens) ?? 0)} (no token cap configured)`,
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
                      `${isSelfScope ? 'Personal' : 'Total'} budget (${curr})`,
                    ),
                    badge(`${pct}% used`, pct >= 90 ? 'error' : 'secure'),
                  ),
                  text('p', 'dash-kpi-value mono', `${used} / ${lim} ${curr}`),
                  progressMeter(pct, `Budget utilization (${curr})`),
                  text('p', 'dash-kpi-line', `Remaining: ${rem} ${curr}`),
                ),
              );
            }
            return card(
              isSelfScope
                ? 'Total Available Limit & Usage (Personal)'
                : 'Total Available Limit & Usage (Global Aggregate)',
              mode === 'configured' ? 'CONFIGURED QUOTA' : 'UNLIMITED',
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
            const scopeTag = isSelfScope ? 'PERSONAL' : 'GLOBAL';
            return el(
              'div',
              'dash-kpis',
              kpi(
                isSelfScope ? 'My total requests' : 'Total requests',
                scopeTag,
                integer(totalReq),
                text(
                  'p',
                  'dash-kpi-line',
                  `${integer(okReq)} succeeded · ${integer(failReq)} failed`,
                ),
              ),
              kpi(
                isSelfScope ? 'My success / error rate' : 'Success / error rate',
                scopeTag,
                succPct === undefined ? 'No requests' : `${succPct}% ok`,
                text(
                  'p',
                  'dash-kpi-line',
                  errPct === undefined ? 'Waiting for recorded attempts' : `Error rate: ${errPct}%`,
                ),
              ),
              kpi(
                isSelfScope ? 'My latency (avg / P95)' : 'Latency (avg / P95)',
                scopeTag,
                avgLat === undefined ? 'No data' : `${integer(avgLat)} ms avg`,
                text(
                  'p',
                  'dash-kpi-line',
                  p95Lat === undefined ? 'P95: —' : `P95: ${integer(p95Lat)} ms`,
                ),
              ),
              kpi(
                isSelfScope ? 'My total tokens' : 'Total tokens',
                scopeTag,
                `${integer(totTok)} tok`,
                text('p', 'dash-kpi-line', `Input ${integer(inTok)} · Output ${integer(outTok)}`),
              ),
            );
          })()
        : null;

    const topModelsCard =
      ovData !== undefined
        ? (() => {
            const top = list(ovData.topModels);
            const act = list(ovData.recentActivity);
            return el(
              'div',
              'dash-grid-2',
              card(
                isSelfScope ? 'My top models & routes' : 'Top models & routes',
                isSelfScope ? 'PERSONAL' : 'GLOBAL',
                top.length === 0
                  ? emptyState(
                      'No model usage yet',
                      'Requests will populate top model breakdown here.',
                    )
                  : table(
                      ['Model / Route', 'Requests', 'Ok / Fail', 'Tokens', 'Avg latency'],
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
                isSelfScope ? 'My recent request activity' : 'Recent request activity',
                isSelfScope ? 'PERSONAL' : 'GLOBAL',
                act.length === 0
                  ? emptyState('No activity yet', 'No requests recorded yet.')
                  : table(
                      isSelfScope
                        ? ['Time (UTC)', 'Model', 'Latency', 'Tokens', 'Outcome']
                        : ['Time (UTC)', 'Principal', 'Model', 'Latency', 'Outcome'],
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
        badge('Runtime readiness: unknown', 'muted'),
        badge('Publication ≠ activation', 'dashed'),
        ...(ovScope
          ? [
              badge(
                isSelfScope ? 'View: Regular User (Personal)' : 'View: Administrator (Global)',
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
    overviewCards.push(
      barCard,
      el(
        'div',
        'dash-grid-2',
        card(
          'Recent usage',
          'LIVE READ',
          recent,
          el(
            'div',
            'dash-actions',
            button('Open Analytics & Logs', 'inline-switch-btn', () => navigate('history')),
          ),
        ),
        card(
          isSelfScope ? 'Authorized models' : 'Models & routing snapshot',
          'LIVE READ',
          modelPreview,
          ...(isSelfScope ? [] : [routingStrip]),
          el(
            'div',
            'dash-actions',
            button('Models', 'inline-switch-btn', () => navigate('models')),
            ...(isViewAllowed('routing')
              ? [button('Routing & Fallbacks', 'inline-switch-btn', () => navigate('routing'))]
              : []),
            ...(isViewAllowed('providers')
              ? [button('Providers & Keys', 'inline-switch-btn', () => navigate('providers'))]
              : []),
            ...(isViewAllowed('iam')
              ? [button('IAM', 'inline-switch-btn', () => navigate('iam'))]
              : []),
            button('Proxy Tokens', 'inline-switch-btn', () => navigate('tokens')),
          ),
        ),
      ),
      card('Capability boundaries', 'HONEST BOUNDARY', boundaries),
    );
    return overviewCards;
  }

  function renderModelDetail(detail: { alias: string; load: Load<Json> }): DashboardNode[] {
    const back = button('Back to models', 'inline-switch-btn', () => {
      modelDetail = undefined;
      render();
    });
    if (detail.load.state !== 'ready')
      return [
        card(
          detail.alias,
          'DETAIL',
          back,
          detail.load.state === 'error'
            ? errorState(detail.load.status, 'this model')
            : loadingState(),
        ),
      ];
    const model = detail.load.data;
    const pricing = obj(model.pricing);
    const top = obj(model.top_provider);
    const architecture = obj(model.architecture);
    const value = (input: unknown, unit = '') =>
      input === undefined
        ? text('span', 'dash-muted', 'Not published')
        : input === null
          ? text('span', 'dash-muted', 'Unknown (null)')
          : mono(`${typeof input === 'number' ? integer(input) : String(input)}${unit}`);
    const route = publishedRouteFor(str(model.id) ?? detail.alias);
    const candidates = route ? sortedCandidates(route) : [];
    const fallbackCard = card(
      'Ordered fallback chain',
      route ? 'PUBLISHED REVISION' : 'UNROUTED',
      route
        ? table(
            ['Order', 'Candidate', 'Transport', 'Final provider', 'Upstream model', 'Priority'],
            candidates.map((cand, index) => [
              badge(
                index === 0 ? '#1 Primary' : `#${index + 1} Fallback`,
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
            'Not in published revision',
            session?.capabilities.routingConfiguration
              ? 'No published owned route currently targets this model alias.'
              : 'Owned routing configuration is not enabled on this runtime.',
          ),
      session?.capabilities.routingWrites
        ? el(
            'div',
            'dash-actions',
            button('Edit routing & fallbacks', 'btn-primary btn-compact', () => {
              if (publishedConfig.state === 'ready' && publishedConfig.data) {
                draftRoutes = extractDraftRoutes(publishedConfig.data);
                draftSourceLabel = `Published revision ${num(publication.state === 'ready' ? publication.data.revision : undefined) ?? '?'}`;
              } else {
                draftRoutes = [];
                draftSourceLabel = 'New blank draft';
              }
              modelDetail = undefined;
              navigate('routing');
            }),
          )
        : null,
    );
    return [
      card(
        str(model.name) ?? detail.alias,
        'DETAIL',
        back,
        el(
          'div',
          'dash-notice is-info',
          badge('Published metadata', 'muted'),
          text(
            'span',
            'dash-state-text',
            'Administrator-published information only; not live capability, health or effective routing limits.',
          ),
        ),
        definitions([
          ['Alias', mono(str(model.id) ?? detail.alias)],
          ['Name', value(model.name)],
          [
            'Description',
            model.description === undefined
              ? text('span', 'dash-muted', 'Not published')
              : str(model.description) === ''
                ? text('span', 'dash-muted', 'Empty description')
                : text('span', 'dash-pre', str(model.description) ?? ''),
          ],
          [
            'Created',
            value(
              num(model.created) === undefined ? undefined : utc((num(model.created) ?? 0) * 1000),
            ),
          ],
          ['Context length', value(model.context_length, ' tokens')],
          [
            'Input modalities',
            value(
              architecture
                ? strings(architecture.input_modalities).join(', ') || 'none'
                : undefined,
            ),
          ],
          [
            'Output modalities',
            value(
              architecture
                ? strings(architecture.output_modalities).join(', ') || 'none'
                : undefined,
            ),
          ],
          [
            'Supported parameters',
            value(
              Array.isArray(model.supported_parameters)
                ? strings(model.supported_parameters).join(', ') || 'none'
                : undefined,
            ),
          ],
          ['Provider context bound', value(top ? top.context_length : undefined)],
          ['Provider max completion', value(top ? top.max_completion_tokens : undefined)],
          ['Base prompt price (USD/token)', value(pricing?.prompt)],
          ['Base completion price (USD/token)', value(pricing?.completion)],
          ['Live health', badge('Unknown — not monitored', 'dashed')],
        ]),
      ),
      fallbackCard,
    ];
  }

  function renderModels(): DashboardNode[] {
    if (modelDetail) return renderModelDetail(modelDetail);
    if (models.state !== 'ready')
      return [
        card(
          'Authorized models',
          'LIVE READ',
          models.state === 'error' ? errorState(models.status, 'the catalog') : loadingState(),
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
    const search = input(modelFilter.search, 'Search alias or name', 'search');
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
    const inputSelect = select(modelFilter.input, inputs, 'Any input modality');
    inputSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, input: inputSelect.value };
      renderModelRows();
    });
    const outputSelect = select(modelFilter.output, outputs, 'Any output modality');
    outputSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, output: outputSelect.value };
      renderModelRows();
    });
    const parameterSelect = select(modelFilter.parameter, parameters, 'Any supported parameter');
    parameterSelect.addEventListener('change', () => {
      modelFilter = { ...modelFilter, parameter: parameterSelect.value };
      renderModelRows();
    });
    const sortSelect = el('select', 'input');
    for (const [val, lbl] of [
      ['alias-asc', 'Alias (A → Z)'],
      ['alias-desc', 'Alias (Z → A)'],
      ['context-desc', 'Context (High → Low)'],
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
      counter.textContent = `${filtered.length} of ${all.length} models`;
      rowsHost.replaceChildren(
        filtered.length === 0
          ? emptyState(
              'Empty',
              all.length === 0
                ? 'No models are currently permitted for this principal.'
                : 'No models match the filters.',
            )
          : table(
              [
                'Alias',
                'Name',
                'Fallback chain',
                'Context',
                'Modalities',
                'Base price in / out',
                'Health',
              ],
              filtered.map((model) => {
                const alias = str(model.id) ?? '';
                const pricing = obj(model.pricing);
                const route = publishedRouteFor(alias);
                const chain = route ? sortedCandidates(route) : [];
                const chainSummary =
                  chain.length > 0
                    ? `${chain.length} ${chain.length === 1 ? 'candidate' : 'candidates'} · ${chain.map((c) => str(c.providerSlug) ?? str(c.providerId) ?? '?').join(' → ')}`
                    : publishedConfig.state === 'ready'
                      ? 'Not in published rev'
                      : '—';
                return [
                  button(alias, 'link-btn mono', () => void openModel(alias)),
                  text('span', undefined, str(model.name) ?? 'Not published'),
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
                      : 'Not published',
                  ),
                  mono(pricing ? `${str(pricing.prompt)} / ${str(pricing.completion)}` : '—'),
                  badge('Unknown', 'dashed'),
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
        field('Search', search),
        field('Input modality', inputSelect),
        field('Output modality', outputSelect),
        field('Supported parameter', parameterSelect),
        field('Sort', sortSelect),
      ),
      el(
        'div',
        'dash-actions',
        counter,
        button('Clear filters', 'inline-switch-btn', () => {
          modelFilter = { search: '', input: '', output: '', parameter: '', sort: 'alias-asc' };
          render();
        }),
        button('Refresh models', 'inline-switch-btn', () => void loadModels()),
      ),
    );
    return [
      card(
        'Authorized models',
        'LIVE READ',
        filters,
        rowsHost,
        text(
          'p',
          'dash-kpi-foot',
          'Health is not monitored by any backend; prices are published base prices, not billed cost.',
        ),
      ),
    ];
  }

  function renderConfiguration(data: Json): DashboardNode[] {
    const configuration = obj(data.configuration);
    if (!configuration) return [emptyState('Empty', 'This revision has no configuration body.')];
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
                : `Direct · ${str(provider.kind) ?? '?'}`,
              'secure',
            ),
          ),
          text('p', 'dash-muted mono', str(provider.origin) ?? ''),
          text(
            'p',
            'dash-muted',
            'Credential reference withheld; secrets stay in the secret manager.',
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
          badge(`Strategy: ${str(route.strategy) ?? '?'}`, 'secure'),
          badge(
            research?.sharePrompt === true ? 'Prompt sharing: enabled' : 'Prompt sharing: disabled',
            'muted',
          ),
        ),
        table(
          ['Order', 'Priority', 'Candidate', 'Transport', 'Final provider', 'Upstream model'],
          candidates.map((candidate, index) => [
            badge(
              index === 0 ? '#1 Primary' : `#${index + 1} Fallback`,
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
      text('h3', 'dash-subhead', 'Registered destinations'),
      providers.length ? providerGrid : emptyState('Empty', 'No providers in this revision.'),
      text('h3', 'dash-subhead', 'Ordered route candidates'),
      ...routeCards,
    ];
  }

  function renderRouting(): DashboardNode[] {
    const caps = session?.capabilities;
    if (!caps?.routingConfiguration)
      return [
        card(
          'Owned routing configuration',
          'NOT AVAILABLE',
          errorState(404, 'Owned routing configuration'),
        ),
      ];
    const pub = publication.state === 'ready' ? publication.data : undefined;
    const published = num(pub?.revision);
    const generation = num(pub?.generation);
    const banner = card(
      'Publication',
      'LIVE READ',
      publication.state === 'error'
        ? errorState(publication.status, 'owned routing configuration')
        : el(
            'div',
            'dash-strip',
            badge(
              published === undefined ? 'Unpublished' : `Published revision ${published}`,
              published === undefined ? 'muted' : 'pass',
            ),
            badge(`Generation ${generation ?? '?'}`, 'secure'),
            badge('Runtime readiness: unknown', 'dashed'),
          ),
      text(
        'p',
        'dash-muted',
        'Publishing records a revision pointer only. It does not activate owned routing in the inference gateway.',
      ),
      el(
        'div',
        'dash-actions',
        button('Refresh publication', 'inline-switch-btn', () => {
          void loadPublication();
          void loadRevisions();
        }),
        caps.routingWrites &&
          published !== undefined &&
          publishedConfig.state === 'ready' &&
          publishedConfig.data
          ? button('Edit published revision', 'btn-primary btn-compact', () => {
              if (publishedConfig.state === 'ready' && publishedConfig.data) {
                draftRoutes = extractDraftRoutes(publishedConfig.data);
                draftSourceLabel = `Copied from published revision ${published}`;
                if (caps.approvedRegistry && registry.state === 'idle') void loadRegistry();
                routingNotice = undefined;
                render();
              }
            })
          : null,
      ),
    );
    const lookup = input('', 'Revision number', 'number');
    lookup.setAttribute('min', '1');
    const lookupForm = el(
      'form',
      'dash-inline-form',
      field('Saved revision lookup', lookup),
      text('button', 'inline-switch-btn', 'Inspect'),
    );
    lookupForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = Number(lookup.value);
      if (Number.isSafeInteger(value) && value >= 1) void inspect(value);
    });
    const history = card(
      'Revision history',
      'LIVE READ',
      revisions.state === 'ready'
        ? revisions.data.length === 0
          ? emptyState('Empty', 'No saved revisions yet.')
          : el(
              'div',
              'dash-strip',
              ...revisions.data.map((row) => {
                const revision = num(row.revision) ?? 0;
                return button(
                  `rev ${revision}${revision === published ? ' · published' : ''}`,
                  inspected?.revision === revision ? 'pill-btn is-active' : 'pill-btn',
                  () => void inspect(revision),
                );
              }),
            )
        : revisions.state === 'error'
          ? errorState(revisions.status, 'revision history')
          : loadingState(),
      lookupForm,
    );
    const inspectedConfig =
      inspected && inspected.load.state === 'ready'
        ? obj(inspected.load.data.configuration)
        : undefined;
    const inspection = inspected
      ? card(
          `Revision ${inspected.revision}`,
          'LIVE READ',
          caps.routingWrites
            ? el(
                'div',
                'dash-actions',
                inspectedConfig
                  ? button('Copy to draft editor', 'inline-switch-btn', () => {
                      if (!inspectedConfig || !inspected) return;
                      draftRoutes = extractDraftRoutes(inspectedConfig);
                      draftSourceLabel = `Copied from revision ${inspected.revision}`;
                      if (caps.approvedRegistry && registry.state === 'idle') void loadRegistry();
                      routingNotice = undefined;
                      render();
                    })
                  : null,
                inspected.revision !== published
                  ? button(`Publish rev ${inspected.revision}`, 'btn-primary btn-compact', () => {
                      if (!inspected) return;
                      pendingPublish = {
                        revision: inspected.revision,
                        expectedRevision: published ?? null,
                        expectedGeneration: generation ?? 0,
                      };
                      render();
                    })
                  : badge('Currently published', 'pass'),
              )
            : null,
          ...(inspected.load.state === 'ready'
            ? renderConfiguration(inspected.load.data)
            : inspected.load.state === 'error'
              ? [errorState(inspected.load.status, `revision ${inspected.revision}`)]
              : [loadingState()]),
        )
      : card(
          'Inspect a revision',
          undefined,
          emptyState('Select', 'Choose a revision to view its destinations and ordered fallbacks.'),
        );
    const jev = card(
      'Decision routing / Jev',
      'READ-ONLY SLOT',
      panel(
        'dash-slot',
        definitions([
          ['Strategy', mono('administrator-priority')],
          ['Jev decision routing', badge('Research-only · disabled', 'dashed')],
          [
            'Status DTO',
            text(
              'span',
              'dash-muted',
              'No read-only Jev status API is wired; values reflect route.strategy and route.research only.',
            ),
          ],
        ]),
      ),
    );
    const registryCard = caps.approvedRegistry
      ? card(
          'Approved registry',
          'LIVE READ',
          registry.state === 'ready'
            ? el(
                'div',
                undefined,
                definitions([
                  ['Version', mono(str(registry.data.version) ?? '?')],
                  ['Providers', mono(String(list(registry.data.providers).length))],
                  ['Verified mappings', mono(String(list(registry.data.mappings).length))],
                ]),
              )
            : registry.state === 'error'
              ? errorState(registry.status, 'the approved registry')
              : registry.state === 'loading'
                ? loadingState()
                : button('Load approved registry', 'inline-switch-btn', () => void loadRegistry()),
        )
      : card('Approved registry', 'NOT AVAILABLE', errorState(404, 'The approved registry'));
    const writes = caps.routingWrites
      ? renderRoutingWrites(published ?? null, generation ?? 0)
      : card(
          'Create & publish',
          'READ-ONLY RUNTIME',
          emptyState(
            'Not configured',
            'Routing writes need a separate writer role and a trusted registry loader. No write controls are shown.',
          ),
        );
    const stateRows = routingStates.state === 'ready' ? routingStates.data : [];
    const stateCard = caps.routingState
      ? card(
          'Cooldown & circuit breaker status',
          'LIVE STATE',
          stateRows.length === 0
            ? text(
                'p',
                'dash-muted',
                'All routing targets are healthy (closed). Targets appear here once cooldowns, circuits, or latency samples are recorded.',
              )
            : table(
                ['Target', 'Circuit', 'Reason', 'Latency EMA', 'Actions'],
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
                        ? 'Healthy'
                        : circuit === 'half-open'
                          ? 'Probing'
                          : reason === 'rate-limit'
                            ? 'Cooldown'
                            : 'Circuit open',
                      circuit === 'closed' ? 'pass' : 'dashed',
                    ),
                    text('span', 'dash-muted', reason),
                    mono(ema !== undefined ? `${ema}ms (${samples})` : '—'),
                    caps.routingWrites && circuit !== 'closed'
                      ? button('Reset', 'inline-switch-btn', () => void resetRoutingState(key))
                      : text('span', 'dash-muted', '—'),
                  ];
                }),
              ),
          el(
            'div',
            'dash-actions',
            button('Refresh status', 'inline-switch-btn', () => void loadRoutingStates()),
            caps.routingWrites && stateRows.length > 0
              ? button('Reset all states', 'inline-switch-btn', () => void resetRoutingState())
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
        routingNotice = { tone: 'error', text: 'Add at least one approved route before saving.' };
        render();
        return;
      }
      for (const route of draftRoutes) {
        if (route.candidates.length === 0) {
          routingNotice = {
            tone: 'error',
            text: `Route ${route.alias} requires at least one candidate.`,
          };
          render();
          return;
        }
        if (route.candidates.some((c) => !Number.isSafeInteger(c.priority))) {
          routingNotice = {
            tone: 'error',
            text: 'Every candidate priority must be a safe integer.',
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
          text: 'One or more providers are missing from the approved registry. Reload the registry and review.',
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
          text: `Saved revision ${createdRev ?? '?'}. Review and publish to activate pointer.`,
        };
        void loadRevisions();
        if (createdRev !== undefined) void inspect(createdRev);
      } else {
        routingNotice = {
          tone: 'error',
          text: statusMessage(result.status, 'routing writes').detail,
        };
      }
      render();
    }

    const toolbar = el(
      'div',
      'dash-actions',
      published !== null && publishedConfig.state === 'ready' && publishedConfig.data
        ? button('Load published into draft', 'inline-switch-btn', () => {
            if (publishedConfig.state === 'ready' && publishedConfig.data) {
              draftRoutes = extractDraftRoutes(publishedConfig.data);
              draftSourceLabel = `Copied from published revision ${published}`;
              if (session?.capabilities.approvedRegistry && registry.state === 'idle')
                void loadRegistry();
              routingNotice = undefined;
              render();
            }
          })
        : null,
      button('Start blank draft', 'inline-switch-btn', () => {
        draftRoutes = [];
        draftSourceLabel = 'New blank draft';
        if (session?.capabilities.approvedRegistry && registry.state === 'idle')
          void loadRegistry();
        routingNotice = undefined;
        render();
      }),
      draftRoutes !== undefined
        ? button('Discard draft', 'inline-switch-btn', () => {
            draftRoutes = undefined;
            draftSourceLabel = undefined;
            render();
          })
        : null,
      button(showRawJson ? 'Hide raw JSON' : 'Raw JSON editor', 'inline-switch-btn', () => {
        showRawJson = !showRawJson;
        render();
      }),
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
              field('Add approved model alias', aliasSelect),
              button('Add route', 'inline-switch-btn', () => {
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
                  text: `Added route ${alias} with ${mappings.length} approved candidates.`,
                };
                render();
              }),
            )
          : text(
              'p',
              'dash-muted',
              registry.state === 'ready'
                ? 'All approved aliases in the registry are already in this draft.'
                : 'Load the approved registry to add additional aliases.',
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
            ['administrator-priority', 'Priority'],
            ['weighted', 'Weighted'],
            ['latency', 'Latency'],
            ['jev-research', 'Jev Choice'],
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
                text('span', undefined, `Stage ${sIdx + 1} (prio ${stageNum})`),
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
            badge(`Route ID: ${route.id}`, 'secure'),
            el('div', 'dash-seg', ...strategyButtons),
            button('Dry-run draft', 'inline-switch-btn', () => {
              playgroundAlias = route.alias;
              playgroundUseDraft = true;
              playgroundFailures = {};
              navigate('playground');
              void runPlaygroundDryRun(route, true);
            }),
            button(
              route.sharePrompt ? 'Withdraw prompt consent' : 'Record prompt consent',
              'inline-switch-btn',
              () => {
                if (!draftRoutes) return;
                draftRoutes = draftRoutes.map((r) =>
                  r.id === route.id ? { ...r, sharePrompt: !r.sharePrompt } : r,
                );
                render();
              },
            ),
            button('Remove route', 'inline-switch-btn', () => {
              if (!draftRoutes) return;
              draftRoutes = draftRoutes.filter((r) => r.id !== route.id);
              render();
            }),
          ),
          el(
            'div',
            'dash-inline-form',
            field('Max attempts', maxAttemptsInput),
            field('Total deadline (ms)', budgetInput),
          ),
          stagePipeline,
          table(
            [
              'Order',
              'Candidate',
              'Transport',
              'Final provider',
              'Upstream model',
              'Stage / Priority',
              'Weight',
              'Reorder',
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
              const upBtn = button('Move up', 'inline-switch-btn', () =>
                moveDraftCandidate(route.id, cand.id, -1),
              );
              upBtn.setAttribute('data-action', `move-up:${route.id}:${cand.id}`);
              if (idx === 0) upBtn.disabled = true;
              const downBtn = button('Move down', 'inline-switch-btn', () =>
                moveDraftCandidate(route.id, cand.id, 1),
              );
              downBtn.setAttribute('data-action', `move-down:${route.id}:${cand.id}`);
              if (idx === ordered.length - 1) downBtn.disabled = true;
              const rmBtn = button('Remove', 'inline-switch-btn', () => {
                if (!draftRoutes) return;
                if (ordered.length < 2) {
                  routingNotice = {
                    tone: 'error',
                    text: 'A route requires at least one candidate. Remove the route instead.',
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
                  idx === 0 ? '#1 Primary' : `#${idx + 1} Fallback`,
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
                field('Add approved fallback candidate', addCandSelect),
                button('Add candidate', 'inline-switch-btn', () => {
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
            text('h3', 'dash-subhead', 'Route & fallback editor'),
            draftSourceLabel ? badge(draftSourceLabel, 'muted') : null,
            badge('Server binds credentialRef', 'secure'),
          ),
          text(
            'p',
            'dash-muted',
            'Lower priority wins (#1 Primary first). Saving creates a complete immutable revision; credential references are bound server-side from the approved registry.',
          ),
          addRouteBar,
          ...(routeEditors.length > 0
            ? routeEditors
            : [emptyState('Empty draft', 'Add at least one approved model alias above.')]),
          el(
            'div',
            'dash-actions',
            button('Save new revision', 'btn-primary btn-compact', () => void saveVisualDraft()),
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
        'Configuration JSON (schemaVersion 1)',
        area,
        'Validated against the approved registry on the server. Cleared after a successful save.',
      ),
      text('button', 'btn-primary btn-compact', 'Save JSON revision'),
    );
    createForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      let configuration: unknown;
      try {
        configuration = JSON.parse(createDraft);
      } catch {
        routingNotice = { tone: 'error', text: 'Configuration is not valid JSON.' };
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
          text: `Saved revision ${rev ?? '?'}. Not published.`,
        };
        void loadRevisions();
        if (rev !== undefined) void inspect(rev);
      } else
        routingNotice = {
          tone: 'error',
          text: statusMessage(result.status, 'routing writes').detail,
        };
      render();
    });

    const target = input('', 'Revision to publish', 'number');
    target.setAttribute('min', '1');
    const publishForm = el(
      'form',
      'dash-inline-form',
      field(
        'Publish revision',
        target,
        `Current: ${published === null ? 'unpublished' : `rev ${published}`} · generation ${generation}`,
      ),
      text('button', 'inline-switch-btn', 'Review publication'),
    );
    publishForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const revision = Number(target.value);
      if (!Number.isSafeInteger(revision) || revision < 1) {
        routingNotice = { tone: 'error', text: 'Enter a positive revision number.' };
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
              ? `Rollback warning: publication moves from revision ${pendingPublish.expectedRevision} back to older revision ${pendingPublish.revision}.`
              : `Publish revision ${pendingPublish.revision} (expected current ${pendingPublish.expectedRevision ?? 'unpublished'}, generation ${pendingPublish.expectedGeneration}).`,
          ),
          el(
            'div',
            'dash-actions',
            button('Confirm publication', 'btn-primary btn-compact', async () => {
              const body = pendingPublish;
              if (!body || busy) return;
              const result = await mutate('/management/v1/routing-configurations/publish', body);
              pendingPublish = undefined;
              if (result.state === 'idle') return;
              routingNotice =
                result.state === 'ready'
                  ? {
                      tone: 'pass',
                      text: `Published revision ${num(obj(result.data)?.revision) ?? '?'} at generation ${num(obj(result.data)?.generation) ?? '?'}. Not activated.`,
                    }
                  : {
                      tone: 'error',
                      text: statusMessage(result.status, 'routing publication').detail,
                    };
              void loadPublication();
              render();
            }),
            button('Cancel', 'inline-switch-btn', () => {
              pendingPublish = undefined;
              render();
            }),
          ),
        )
      : null;
    return card(
      'Route & fallback editor',
      'OPT-IN WRITE',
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
    if (!caps?.providerAccounts) {
      cards.push(
        card(
          'Provider accounts & encrypted credentials',
          'NOT CONFIGURED',
          emptyState(
            'Unavailable',
            'Encrypted credential custody is not wired on this runtime. Provider account writes and write-only key storage remain disabled until a reviewed encrypted-storage custody port is configured.',
          ),
        ),
      );
    } else {
      const accountsBody: Child[] = [notice(providerNotice)];
      if (providerAccounts.state === 'loading' || providerAccounts.state === 'idle') {
        accountsBody.push(loadingState());
      } else if (providerAccounts.state === 'error') {
        accountsBody.push(errorState(providerAccounts.status, 'provider accounts'));
      } else if (providerAccounts.state === 'ready') {
        const allAccounts = providerAccounts.data;
        const searchInput = input(providerFilter.search, 'Search account ID or label', 'search');
        searchInput.addEventListener('input', () => {
          providerFilter = { ...providerFilter, search: searchInput.value };
          render();
        });
        const kindFilter = el('select', 'input');
        for (const [val, lbl] of [
          ['', 'All providers'],
          ['openai', 'OpenAI'],
          ['anthropic', 'Anthropic'],
          ['google', 'Google Gemini'],
          ['openrouter', 'OpenRouter'],
        ] as const) {
          const opt = text('option', undefined, lbl);
          opt.setAttribute('value', val);
          kindFilter.append(opt);
        }
        kindFilter.value = providerFilter.kind;
        kindFilter.addEventListener('change', () => {
          providerFilter = { ...providerFilter, kind: kindFilter.value };
          render();
        });
        const q = providerFilter.search.trim().toLowerCase();
        const filtered = allAccounts.filter(
          (acct) =>
            (!providerFilter.kind || str(acct.providerKind) === providerFilter.kind) &&
            (!q ||
              (str(acct.accountId) ?? '').toLowerCase().includes(q) ||
              (str(acct.label) ?? '').toLowerCase().includes(q)),
        );
        accountsBody.push(
          panel(
            'dash-filters',
            el(
              'div',
              'dash-filter-row',
              field('Search accounts', searchInput),
              field('Provider', kindFilter),
            ),
            el(
              'div',
              'dash-actions',
              text(
                'span',
                'dash-muted mono',
                `${filtered.length} of ${allAccounts.length} accounts`,
              ),
              button('Refresh accounts', 'inline-switch-btn', () => void loadProviderAccounts()),
            ),
          ),
        );
        accountsBody.push(
          filtered.length === 0
            ? emptyState(
                'Empty',
                allAccounts.length === 0
                  ? 'No provider accounts have been registered yet.'
                  : 'No provider accounts match the current filters.',
              )
            : table(
                [
                  'Account ID',
                  'Provider',
                  'Label',
                  'Origin',
                  'Status',
                  'Credential',
                  'Updated',
                  'Actions',
                ],
                filtered.map((acct) => {
                  const accountId = str(acct.accountId) ?? '';
                  const enabled = acct.enabled === true;
                  const configured = acct.credentialConfigured === true;
                  const keyVer = str(acct.credentialKeyVersion);
                  const toggleBtn = button(
                    enabled ? 'Disable' : 'Enable',
                    'inline-switch-btn',
                    async () => {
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
                              text: `${accountId} ${!enabled ? 'enabled' : 'disabled'}.`,
                            }
                          : {
                              tone: 'error',
                              text: statusMessage(res.status, 'provider account update').detail,
                            };
                      void loadProviderAccounts();
                    },
                  );
                  toggleBtn.setAttribute('data-action', `pa-toggle:${accountId}`);
                  const rotateBtn = button('Rotate key', 'inline-switch-btn', () => {
                    rotatingAccountId = accountId;
                    editingAccountId = undefined;
                    providerNotice = undefined;
                    render();
                  });
                  rotateBtn.setAttribute('data-action', `pa-rotate:${accountId}`);
                  const editBtn = button('Edit label', 'inline-switch-btn', () => {
                    editingAccountId = accountId;
                    rotatingAccountId = undefined;
                    providerNotice = undefined;
                    render();
                  });
                  editBtn.setAttribute('data-action', `pa-edit:${accountId}`);
                  return [
                    mono(accountId),
                    badge(str(acct.providerKind) ?? '?', 'secure'),
                    text('span', undefined, str(acct.label) ?? ''),
                    mono(str(acct.origin) ?? ''),
                    badge(enabled ? 'Enabled' : 'Disabled', enabled ? 'pass' : 'muted'),
                    badge(
                      configured ? `Encrypted (${keyVer ?? 'configured'})` : 'Unconfigured',
                      configured ? 'pass' : 'dashed',
                    ),
                    mono(utc(acct.updatedAtMs)),
                    el('div', 'dash-actions', toggleBtn, rotateBtn, editBtn),
                  ];
                }),
              ),
        );

        if (rotatingAccountId) {
          const targetId = rotatingAccountId;
          const secretInput = input('', 'Paste replacement provider API key', 'password');
          secretInput.setAttribute('data-field', 'pa-rotate-secret');
          const rotateForm = el(
            'form',
            'dash-form',
            text(
              'p',
              'dash-confirm-text',
              `Rotate write-only encrypted credential for ${targetId}. The submitted key is encrypted server-side and never displayed again.`,
            ),
            field('New provider API key (write-only)', secretInput),
            el(
              'div',
              'dash-actions',
              text('button', 'btn-primary btn-compact', 'Confirm key rotation'),
              button('Cancel', 'inline-switch-btn', () => {
                secretInput.value = '';
                rotatingAccountId = undefined;
                render();
              }),
            ),
          );
          rotateForm.setAttribute('data-form', 'pa-rotate');
          rotateForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const credential = secretInput.value;
            secretInput.value = '';
            if (!credential) {
              providerNotice = { tone: 'error', text: 'Enter a non-empty provider key.' };
              render();
              return;
            }
            const res = await mutate('/management/v1/provider-accounts/write', {
              action: 'rotate-credential',
              accountId: targetId,
              credential,
            });
            rotatingAccountId = undefined;
            if (res.state === 'idle') return;
            const updatedVer = str(
              obj(obj(res.state === 'ready' ? res.data : undefined)?.account)?.credentialKeyVersion,
            );
            providerNotice =
              res.state === 'ready'
                ? {
                    tone: 'pass',
                    text: `Rotated encrypted credential for ${targetId} (${updatedVer ?? 'updated'}). Key value withheld.`,
                  }
                : {
                    tone: 'error',
                    text: statusMessage(res.status, 'credential rotation').detail,
                  };
            void loadProviderAccounts();
          });
          accountsBody.push(panel('dash-confirm', rotateForm));
        }

        if (editingAccountId) {
          const targetId = editingAccountId;
          const currentRow = allAccounts.find((a) => str(a.accountId) === targetId);
          const labelInput = input(str(currentRow?.label) ?? '', 'Display label');
          labelInput.setAttribute('data-field', 'pa-edit-label');
          const editForm = el(
            'form',
            'dash-form',
            field(`Update label for ${targetId}`, labelInput),
            el(
              'div',
              'dash-actions',
              text('button', 'btn-primary btn-compact', 'Save label'),
              button('Cancel', 'inline-switch-btn', () => {
                editingAccountId = undefined;
                render();
              }),
            ),
          );
          editForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const label = labelInput.value.trim();
            if (!label) {
              providerNotice = { tone: 'error', text: 'Enter a non-empty label.' };
              render();
              return;
            }
            const res = await mutate('/management/v1/provider-accounts/write', {
              action: 'update',
              accountId: targetId,
              label,
              enabled: currentRow?.enabled === true,
            });
            editingAccountId = undefined;
            if (res.state === 'idle') return;
            providerNotice =
              res.state === 'ready'
                ? { tone: 'pass', text: `Updated metadata for ${targetId}.` }
                : { tone: 'error', text: statusMessage(res.status, 'account update').detail };
            void loadProviderAccounts();
          });
          accountsBody.push(panel('dash-confirm', editForm));
        }
      }

      const acctIdInput = input('', 'e.g. openai-prod');
      acctIdInput.setAttribute('data-field', 'pa-account-id');
      const kindSelect = el('select', 'input');
      kindSelect.setAttribute('data-field', 'pa-kind');
      for (const [val, lbl] of [
        ['openai', 'OpenAI'],
        ['anthropic', 'Anthropic'],
        ['google', 'Google Gemini'],
        ['openrouter', 'OpenRouter'],
      ] as const) {
        const opt = text('option', undefined, lbl);
        opt.setAttribute('value', val);
        kindSelect.append(opt);
      }
      kindSelect.value = 'openai';
      const labelInput = input('', 'e.g. OpenAI Production');
      labelInput.setAttribute('data-field', 'pa-label');
      const originInput = input('', 'Exact HTTPS origin (no path)');
      originInput.setAttribute('data-field', 'pa-origin');
      const keyInput = input('', 'Write-only provider API key', 'password');
      keyInput.setAttribute('data-field', 'pa-credential');
      const createForm = el(
        'form',
        'dash-form',
        el(
          'div',
          'dash-filter-row',
          field('Account ID', acctIdInput, '1–64 letters, digits, dot, underscore or hyphen.'),
          field('Provider', kindSelect),
          field('Label', labelInput),
          field(
            'HTTPS origin',
            originInput,
            'Strict HTTPS origin only; no trailing slash or path.',
          ),
        ),
        field(
          'Provider API key (write-only)',
          keyInput,
          'Encrypted at rest via the configured custody port. Cleared immediately on submit and never returned by read APIs.',
        ),
        text('button', 'btn-primary btn-compact', 'Register provider account'),
      );
      createForm.setAttribute('data-form', 'pa-create');
      createForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        const accountId = acctIdInput.value.trim();
        const providerKind = kindSelect.value;
        const label = labelInput.value.trim();
        const originVal = originInput.value.trim();
        const credential = keyInput.value;
        keyInput.value = '';
        if (!accountId || !label || !originVal || !credential) {
          providerNotice = {
            tone: 'error',
            text: 'Account ID, provider, label, HTTPS origin, and API key are all required.',
          };
          render();
          return;
        }
        const res = await mutate('/management/v1/provider-accounts/write', {
          action: 'create',
          accountId,
          providerKind,
          label,
          origin: originVal,
          enabled: true,
          credential,
        });
        if (res.state === 'idle') return;
        if (res.state === 'ready') {
          acctIdInput.value = '';
          labelInput.value = '';
          originInput.value = '';
          providerNotice = {
            tone: 'pass',
            text: `Registered provider account ${accountId}. Credential stored encrypted and redacted.`,
          };
          void loadProviderAccounts();
        } else {
          providerNotice = {
            tone: 'error',
            text: statusMessage(res.status, 'provider account registration').detail,
          };
          render();
        }
      });

      cards.push(
        card('Provider accounts & encrypted credentials', 'WRITE-ONLY CUSTODY', ...accountsBody),
      );
      cards.push(card('Add provider account', 'CSRF · WRITE-ONLY', createForm));
    }

    const regProviders =
      registry.state === 'ready'
        ? list(registry.data.providers)
        : publishedConfig.state === 'ready' && publishedConfig.data
          ? list(publishedConfig.data.providers)
          : [];
    cards.push(
      card(
        'Approved routing destinations',
        caps?.routingConfiguration ? 'LIVE READ' : 'NOT AVAILABLE',
        regProviders.length > 0
          ? el(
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
                        : `Direct · ${str(provider.kind) ?? '?'}`,
                      'secure',
                    ),
                  ),
                  text('p', 'dash-muted mono', str(provider.origin) ?? ''),
                  text(
                    'p',
                    'dash-muted',
                    'Secret references stay server-side and are never disclosed to the browser.',
                  ),
                ),
              ),
            )
          : emptyState(
              'No destinations loaded',
              caps?.routingConfiguration
                ? 'No approved destinations are currently loaded in the published configuration or registry.'
                : 'Owned routing configuration is not enabled on this runtime.',
            ),
      ),
    );
    return cards;
  }

  function renderTokens(): DashboardNode[] {
    const caps = session?.capabilities;
    const policy = el(
      'div',
      'dash-notice is-info',
      badge('Policy', 'secure'),
      text(
        'span',
        'dash-state-text',
        'Server enforces iam:Manage on the target principal, mandatory decision audit, and lifetime caps of 30 days (human) or 90 days (service).',
      ),
    );
    const selfOnlyTokens =
      session?.permissions !== undefined &&
      !session.permissions.tokenManage &&
      session.permissions.tokenManageSelf;
    const inventory =
      tokenList.state === 'ready'
        ? card(
            selfOnlyTokens ? 'My API keys' : 'Active token inventory',
            'LIVE READ',
            tokenList.data.length === 0
              ? emptyState('No API keys', 'No proxy tokens have been issued yet.')
              : table(
                  ['Credential ID', 'Principal', 'Expires (UTC)', 'Status'],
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
            'Active token inventory',
            'NOT AVAILABLE',
            emptyState(
              'Not available',
              'No proxy-token listing API is wired. Track credential IDs at issuance; no rows are shown.',
            ),
          );
    if (!caps?.tokenWrites)
      return [
        card(
          'Proxy tokens',
          'READ-ONLY RUNTIME',
          policy,
          emptyState(
            'Not configured',
            'Token issue and revoke need IAMROUTER_MANAGEMENT_TOKEN_WRITES=1 and a separate writer role. No write controls are shown.',
          ),
        ),
        inventory,
      ];
    const principal = input(
      selfOnlyTokens ? (session?.principalId ?? '') : '',
      'principal ID, e.g. service:ci',
    );
    if (selfOnlyTokens) principal.disabled = true;
    const days = input('7', 'days', 'number');
    days.setAttribute('min', '1');
    days.setAttribute('max', selfOnlyTokens ? '30' : '90');
    const issueForm = el(
      'form',
      'dash-form',
      field('Target principal ID', principal),
      field(
        'Lifetime (days)',
        days,
        'Expiry is computed from now in UTC; the server rejects lifetimes above the cap.',
      ),
      text('button', 'inline-switch-btn', 'Review issuance'),
    );
    issueForm.addEventListener('submit', (event) => {
      event.preventDefault();
      const count = Number(days.value);
      if (!principal.value.trim() || !Number.isInteger(count) || count < 1 || count > 90) {
        tokenNotice = {
          tone: 'error',
          text: 'Enter a principal ID and a lifetime of 1 to 90 days.',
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
            `Issue a proxy token for ${pendingIssue.principalId}, expiring ${utc(pendingIssue.expiresAt)}.`,
          ),
          el(
            'div',
            'dash-actions',
            button('Confirm issuance', 'btn-primary btn-compact', async () => {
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
                    text: `Credential ${credentialId} was issued after its one-time token was cleared, so the token was discarded. Revoke this credential and issue a new one.`,
                  };
                } else if (credentialId && token) {
                  issuedSecret = { credentialId, token };
                  tokenNotice = undefined;
                } else tokenNotice = { tone: 'error', text: 'Unexpected issuance response.' };
              } else
                tokenNotice = {
                  tone: 'error',
                  text: statusMessage(result.status, 'token issuance').detail,
                };
              render();
            }),
            button('Cancel', 'inline-switch-btn', () => {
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
            'One-time token — copy it now. It is held only in this page and cleared when you leave this view.',
          ),
          definitions([
            ['Credential ID', mono(issuedSecret.credentialId)],
            ['Token', text('code', 'dash-secret-value', issuedSecret.token)],
          ]),
          el(
            'div',
            'dash-actions',
            button('Copy token', 'inline-switch-btn', () => {
              const secret = issuedSecret;
              if (secret) void env.copy(secret.token).catch(() => {});
            }),
            button('Clear secret', 'inline-switch-btn', () => {
              issuedSecret = undefined;
              render();
            }),
          ),
        )
      : null;
    const credential = input('', 'credential ID');
    const revokeForm = el(
      'form',
      'dash-form',
      field('Credential ID', credential, 'Non-secret identifier returned at issuance.'),
      text('button', 'inline-switch-btn', 'Review revocation'),
    );
    revokeForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!credential.value.trim()) {
        tokenNotice = { tone: 'error', text: 'Enter a credential ID.' };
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
              `Revoke credential ${pendingRevoke}. Requests using it will be rejected.`,
            ),
            el(
              'div',
              'dash-actions',
              button('Confirm revocation', 'btn-primary btn-compact', async () => {
                const credentialId = pendingRevoke;
                if (credentialId === undefined || busy) return;
                const result = await mutate('/management/v1/proxy-tokens/revoke', { credentialId });
                pendingRevoke = undefined;
                if (result.state === 'idle') return;
                tokenNotice =
                  result.state === 'ready'
                    ? obj(result.data)?.revoked === true
                      ? { tone: 'pass', text: `Revoked ${credentialId}.` }
                      : {
                          tone: 'info',
                          text: `${credentialId} was already revoked or does not exist.`,
                        }
                    : {
                        tone: 'error',
                        text: statusMessage(result.status, 'token revocation').detail,
                      };
                render();
              }),
              button('Cancel', 'inline-switch-btn', () => {
                pendingRevoke = undefined;
                render();
              }),
            ),
          )
        : null;
    return [
      card('Proxy tokens', 'OPT-IN WRITE', policy, notice(tokenNotice)),
      el(
        'div',
        'dash-grid-2',
        card('Issue proxy token', 'CSRF · 2-STEP', issueForm, issueConfirm, reveal),
        card('Revoke proxy token', 'CSRF · 2-STEP', revokeForm, revokeConfirm),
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
      const tab = button(mode === 'usage' ? 'Usage' : 'Audit', 'tab-btn', () => {
        if (historyMode === mode) return;
        historyMode = mode;
        historyCursor = null;
        historyCursors = [];
        void loadHistory();
      });
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(historyMode === mode));
      tabs.append(tab);
    }
    const principal = input(historyFilters.principal, 'empty = yourself');
    const model = input(historyFilters.model, 'model alias');
    const requestId = input(historyFilters.requestId, 'request ID');
    const from = input(historyFilters.from, 'UTC ms', 'number');
    const to = input(historyFilters.to, 'UTC ms', 'number');
    const form = el(
      'form',
      'dash-filters-form',
      el(
        'div',
        'dash-filter-row',
        field('Principal', principal),
        field('Model', model),
        field('Request ID', requestId),
        field('From (UTC ms)', from),
        field('To (UTC ms)', to),
      ),
      el(
        'div',
        'dash-actions',
        text('button', 'btn-primary btn-compact', 'Apply filters'),
        button('Clear', 'inline-switch-btn', () => {
          historyFilters = { principal: '', model: '', requestId: '', from: '', to: '' };
          historyCursor = null;
          historyCursors = [];
          void loadHistory();
        }),
        button('Refresh', 'inline-switch-btn', () => void loadHistory()),
        button('Export current page CSV', 'inline-switch-btn', () => void exportHistory()),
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
            ? 'Unknown'
            : tokens.measured < attempts
              ? `${integer(tokens.total)} (${tokens.measured} of ${attempts})`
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
          text('p', 'dash-kpi-foot', 'Current page only — not an invoice or all-pages total'),
          el(
            'div',
            'dash-kpis',
            tile(
              'Recorded outcomes',
              `Distinct requests: ${outcomes.requests}`,
              `Succeeded: ${outcomes.succeeded} · Failed: ${outcomes.failed} · Unknown: ${outcomes.unknown}`,
            ),
            tile(
              'Measured latency',
              latency
                ? `Min ${integer(latency.minMs)} ms · Avg ${integer(latency.avgMs)} ms · Max ${integer(latency.maxMs)} ms`
                : 'None reported',
              latency
                ? `${latency.count} of ${rows.length} attempts measured`
                : 'No latency values on page',
            ),
            tile(
              'Estimated cost',
              moneyTotals(rows, 'estimatedCost'),
              `${rows.filter((r) => r.estimatedCost).length} of ${rows.length} records estimated`,
            ),
            tile(
              'Provider-billed cost',
              moneyTotals(rows, 'upstreamBilledCost'),
              `${rows.filter((r) => r.upstreamBilledCost).length} of ${rows.length} records reported`,
            ),
            tile(
              'Usage availability',
              ...(['reported', 'partial', 'missing', 'invalid'] as const).map(
                (state) => `${state}: ${rows.filter((r) => obj(r.usage)?.status === state).length}`,
              ),
            ),
            tile(
              'Accounting flags',
              `Possibly billed: ${rows.filter((r) => r.possiblyBilled === true).length}`,
              `Possible duplicates: ${rows.filter((r) => r.possibleDuplicate === true).length} (included, not deduplicated)`,
            ),
          ),
        );
        if (rows.length === 0) {
          body.push(emptyState('Empty', 'No usage records match.'));
        } else {
          body.push(
            text('h3', 'dash-subhead', 'By inference provider'),
            providerBar(rows),
            table(
              ['Provider', 'Attempts', 'Succeeded / Failed', 'Tokens', 'Est. / billed'],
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
            text('h3', 'dash-subhead', 'By model'),
            table(
              [
                'Model',
                'Distinct reqs',
                'Attempts',
                'Outcomes (ok/fail/unk)',
                'Tokens',
                'Avg latency',
                'Est. / billed',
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
            text('h3', 'dash-subhead', 'Recorded attempts'),
            table(
              [
                'Occurred',
                'Model',
                'Provider',
                'Tokens',
                'Latency',
                'Est. / billed',
                'Outcome',
                'Flags',
                'Request',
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
                    row.possiblyBilled === true ? badge('Possibly billed', 'muted') : null,
                    row.possibleDuplicate === true ? badge('Possible duplicate', 'error') : null,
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
            ? emptyState('Empty', 'No audit events match.')
            : table(
                ['Event', 'Occurred', 'Kind', 'Request', 'Principal', 'Details'],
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
            ? button('Previous page', 'inline-switch-btn', () => {
                historyCursor = historyCursors.pop() ?? null;
                void loadHistory();
              })
            : null,
          page.nextCursor
            ? button('Next page', 'inline-switch-btn', () => {
                historyCursors.push(historyCursor);
                historyCursor = page.nextCursor;
                void loadHistory();
              })
            : text('span', 'dash-muted', 'End of results'),
        ),
      );
    } else if (historyPage.state === 'error') {
      body.push(
        errorState(historyPage.status, historyMode === 'usage' ? 'usage history' : 'audit history'),
      );
    } else body.push(loadingState());
    return [card('Analytics & Logs', 'LIVE READ', tabs, panel('dash-filters', form), ...body)];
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

    const jevSelect = el('select', 'input');
    jevSelect.setAttribute('data-field', 'playground-jev-mode');
    for (const [val, lbl] of [
      ['ok', 'Auto / Selected'],
      ['low-confidence', 'Low confidence (fallback)'],
      ['timeout', 'Timeout (fallback)'],
      ['error', 'Jev error (fallback)'],
      ['disabled', 'Disabled (fallback)'],
    ] as const) {
      const opt = text('option', undefined, lbl);
      opt.setAttribute('value', val);
      jevSelect.append(opt);
    }
    jevSelect.value = playgroundJevMode;
    jevSelect.addEventListener('change', () => {
      playgroundJevMode = jevSelect.value;
    });

    const failureControls = activeCands.map((cand) => {
      const cid = str(cand.id) ?? '?';
      const sel = el('select', 'input');
      sel.setAttribute('data-failure-candidate', cid);
      for (const [val, lbl] of [
        ['ok', 'OK (200)'],
        ['429', '429 Rate Limit'],
        ['503', '503 Service Unavailable'],
        ['500', '500 Internal Error'],
        ['timeout', 'Timeout (504)'],
        ['400', '400 Bad Request'],
        ['401', '401 Unauthorized'],
        ['content-cut', 'Mid-stream Cut'],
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
        badge(`Stage ${num(cand.priority) ?? 0}`, 'muted'),
        mono(str(cand.upstreamModelId) ?? '?'),
        sel,
      ];
    });

    const controlsCard = card(
      'Dry-run scenario',
      'ZERO UPSTREAM CALLS',
      hasDraft
        ? el(
            'div',
            'dash-actions',
            button(
              'Published routes',
              playgroundUseDraft ? 'inline-switch-btn' : 'btn-primary btn-compact',
              () => {
                playgroundUseDraft = false;
                playgroundAlias = '';
                render();
              },
            ),
            button(
              'Current draft',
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
        field('Route alias', routeSelect),
        field('RNG seed', seedInput),
        field('Jev Choice mode', jevSelect),
      ),
      activeCands.length > 0
        ? table(['Candidate', 'Stage', 'Upstream model', 'Simulated outcome'], failureControls)
        : emptyState('No route loaded', 'Publish a routing configuration or load a draft first.'),
      el(
        'div',
        'dash-actions',
        button('Run dry-run plan', 'btn-primary btn-compact', () => {
          void runPlaygroundDryRun(activeRoute, playgroundUseDraft);
        }),
        button('Refresh traces', 'inline-switch-btn', () => void loadRoutingTraces()),
      ),
    );

    const resultNodes: Child[] = [];
    if (playgroundResult.state === 'loading') {
      resultNodes.push(loadingState());
    } else if (playgroundResult.state === 'error') {
      resultNodes.push(errorState(playgroundResult.status, 'routing dry-run'));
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
          badge(`Alias: ${str(res.alias) ?? '?'}`, 'secure'),
          badge(`Strategy: ${str(res.strategy) ?? '?'}`, 'secure'),
          badge(
            `Outcome: ${outcome}`,
            outcome === 'succeeded' || outcome === 'planned' ? 'pass' : 'dashed',
          ),
          badge(`${planned.length} planned · ${excluded.length} excluded`, 'muted'),
        ),
      );
      if (excluded.length > 0) {
        resultNodes.push(
          table(
            ['Excluded candidate', 'Stage', 'Provider', 'Reason'],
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
        resultNodes.push(
          panel(
            'dash-slot',
            el(
              'div',
              'dash-strip',
              badge(`Jev Choice: ${str(jev.outcome) ?? '?'}`, 'secure'),
              badge(`Fallback: ${str(jev.fallbackStrategy) ?? 'priority'}`, 'muted'),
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
                  ? `skipped (${str(a.fallbackReason) ?? 'unavailable'})`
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
          'Ready',
          'Configure a route and simulated failures above, then click Run dry-run plan.',
        ),
      );
    }

    const planCard = card(
      'Step-by-step routing plan & trace waterfall',
      'UNIFIED PLANNER',
      ...resultNodes,
    );

    const traceRows = routingTraces.state === 'ready' ? routingTraces.data : [];
    const tracesCard = card(
      'Recent per-attempt routing traces',
      'NON-SECRET TELEMETRY',
      traceRows.length === 0
        ? text('p', 'dash-muted', 'No live routing traces recorded on this runtime yet.')
        : table(
            ['Request ID', 'Alias', 'Strategy', 'Outcome', 'Attempts', 'Duration', 'Final target'],
            traceRows.map((tr) => [
              mono(str(tr.requestId) ?? '?'),
              mono(str(tr.modelAlias) ?? '?'),
              badge(str(tr.strategy) ?? 'priority', 'secure'),
              badge(str(tr.outcome) ?? '?', str(tr.outcome) === 'succeeded' ? 'pass' : 'dashed'),
              mono(String(list(tr.attempts).length)),
              mono(`${num(tr.totalDurationMs) ?? 0}ms`),
              mono(str(tr.finalCandidateId) ?? '—'),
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
        'Change password',
        'SSO ACCOUNT',
        emptyState(
          'Managed by SSO',
          'You signed in with SSO. Local password changes are only available for built-in standard accounts.',
        ),
      );
    } else if (!canChangePassword) {
      passwordCard = card(
        'Change password',
        'NOT AVAILABLE',
        emptyState(
          'Not available',
          'Self-service password change requires IAM write support (IAMROUTER_MANAGEMENT_IAM_WRITES=1) on this runtime.',
        ),
      );
    } else {
      const currentPwInput = input('', 'Current password', 'password');
      currentPwInput.setAttribute('data-field', 'account-current-password');
      currentPwInput.setAttribute('autocomplete', 'current-password');
      const newPwInput = input('', 'New password (12+ UTF-8 bytes)', 'password');
      newPwInput.setAttribute('data-field', 'account-new-password');
      newPwInput.setAttribute('autocomplete', 'new-password');
      const confirmPwInput = input('', 'Confirm new password', 'password');
      confirmPwInput.setAttribute('data-field', 'account-confirm-password');
      confirmPwInput.setAttribute('autocomplete', 'new-password');
      const pwSubmitBtn = text('button', 'btn-primary btn-compact', 'Update password');
      pwSubmitBtn.setAttribute('type', 'submit');
      pwSubmitBtn.disabled = busy;
      const pwForm = el(
        'form',
        'dash-form',
        field('Current password', currentPwInput),
        field(
          'New password',
          newPwInput,
          'Must be 12 to 1024 UTF-8 bytes, without NUL characters, and different from your current password.',
        ),
        field('Confirm new password', confirmPwInput),
        el('div', 'dash-actions', pwSubmitBtn),
      );
      pwForm.addEventListener('submit', (event) => {
        event.preventDefault();
        if (busy) return;
        const cur = currentPwInput.value;
        const nextPw = newPwInput.value;
        const confirmPw = confirmPwInput.value;
        if (!cur) {
          accountPasswordNotice = { tone: 'error', text: 'Enter your current password.' };
          render();
          return;
        }
        const nextBytes = utf8ByteLength(nextPw);
        if (nextBytes < 12 || nextBytes > 1024 || nextPw.includes('\0')) {
          accountPasswordNotice = {
            tone: 'error',
            text: 'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
          };
          render();
          return;
        }
        if (nextPw !== confirmPw) {
          accountPasswordNotice = {
            tone: 'error',
            text: 'New password confirmation does not match.',
          };
          render();
          return;
        }
        if (nextPw === cur) {
          accountPasswordNotice = {
            tone: 'error',
            text: 'New password must be different from your current password.',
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
                  ? `Password updated. Current session rotated and ${integer(revokedOther)} other session(s) signed out.`
                  : 'Password updated and current session rotated.',
            };
            if (hasSessionsApi) await loadAccountSessions();
            else render();
          } else {
            accountPasswordNotice = {
              tone: 'error',
              text: res.message ?? statusMessage(res.status, 'password change').detail,
            };
            render();
          }
        })();
      });
      passwordCard = card(
        'Change password',
        'CSRF · ROTATES SESSION',
        notice(accountPasswordNotice),
        pwForm,
      );
    }

    let sessionsCard: DashboardNode;
    const loadedSessions = accountSessions;
    if (!hasSessionsApi) {
      sessionsCard = card(
        'Sessions',
        'NOT AVAILABLE',
        emptyState(
          'Not available',
          'No session inventory or remote sign-out API exists. Sessions are process-local and end on sign-out, expiry or restart.',
        ),
      );
    } else if (loadedSessions.state === 'loading' || loadedSessions.state === 'idle') {
      sessionsCard = card('Active sessions', 'LOADING', loadingState());
    } else if (loadedSessions.state === 'error') {
      sessionsCard = card(
        'Active sessions',
        'ERROR',
        notice(accountSessionsNotice),
        errorState(loadedSessions.status, 'active sessions'),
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
                  ? `Signed out ${integer(count)} other active session(s).`
                  : 'Revoked selected session.',
            };
            await loadAccountSessions();
          } else {
            accountSessionsNotice = {
              tone: 'error',
              text: res.message ?? statusMessage(res.status, 'session revocation').detail,
            };
            render();
          }
        })();
      };
      const sessionRows = items.map((item) => {
        const sid = str(item.sessionId) ?? '';
        const masked = str(item.maskedId) ?? sid;
        const method = str(item.authMethod) === 'sso' ? 'SSO' : 'Standard';
        const isCurrent = item.isCurrent === true;
        const revokeBtn = button('Revoke', 'inline-switch-btn', () => revokeOther('single', sid));
        revokeBtn.setAttribute('data-action', `revoke-session:${sid}`);
        revokeBtn.disabled = busy;
        return [
          mono(masked),
          badge(method, method === 'SSO' ? 'secure' : 'muted'),
          text('span', 'mono', utc(item.createdAt)),
          text('span', 'mono', utc(item.lastSeenAt)),
          text('span', 'mono', utc(item.expiresAt)),
          isCurrent ? badge('Current', 'pass') : revokeBtn,
        ];
      });
      const signOutOthersBtn = button(
        'Sign out all other sessions',
        'btn-secondary btn-compact',
        () => revokeOther('others'),
      );
      signOutOthersBtn.setAttribute('data-action', 'revoke-other-sessions');
      signOutOthersBtn.disabled = busy || otherCount === 0;
      sessionsCard = card(
        'Active sessions',
        `${integer(items.length)} LIVE`,
        notice(accountSessionsNotice),
        el(
          'div',
          'dash-actions',
          button('Refresh sessions', 'inline-switch-btn', () => void loadAccountSessions()),
          signOutOthersBtn,
        ),
        items.length === 0
          ? emptyState('No active sessions', 'No live management sessions were returned.')
          : table(['Session', 'Method', 'Created', 'Last seen', 'Expires', 'Action'], sessionRows),
      );
    } else {
      sessionsCard = card('Active sessions', 'LOADING', loadingState());
    }

    return [
      el(
        'div',
        'dash-grid-2',
        card(
          'Authenticated principal',
          'LIVE READ',
          definitions([
            ['Principal ID', mono(session?.principalId ?? '')],
            ['Kind', mono('human')],
            ['Auth method', badge(isSso ? 'AUTH: SSO' : 'AUTH: STANDARD', 'secure')],
            [
              'Session policy',
              text(
                'span',
                undefined,
                isSso
                  ? 'Absolute lifetime ≤ 300 s from the identity token; no sliding refresh.'
                  : '15 minutes idle, 8 hours absolute; restart invalidates every session.',
              ),
            ],
            [
              'IAM scope',
              text(
                'span',
                undefined,
                'Signing in grants no rights. usage:ReadAll, audit:Read, routing:* and iam:Manage are evaluated per request.',
              ),
            ],
          ]),
          el(
            'div',
            'dash-actions',
            button('Sign out', 'btn-secondary btn-compact', () => env.signOut()),
          ),
        ),
        passwordCard,
      ),
      sessionsCard,
      card(
        'Offline provider account import (#1125)',
        'HONEST BOUNDARY',
        panel(
          'dash-slot',
          text(
            'p',
            'dash-muted',
            'Provider account import runs only through the offline operator CLI (npm run protected-import). It stages strictly inactive rows and never accepts secrets in the browser.',
          ),
          definitions([
            ['Snapshot status', badge('HTTP summary not wired', 'dashed')],
            ['Credential health', badge('Unknown', 'dashed')],
          ]),
        ),
      ),
      session?.capabilities.iam
        ? card(
            'IAM administration',
            'AVAILABLE',
            text(
              'p',
              'dash-muted',
              'Manage Users, Groups, assumable Roles, versioned JSON Policies, and the Policy Simulator from the IAM section.',
            ),
          )
        : card(
            'Operator accounts & IAM policy',
            'NOT AVAILABLE',
            emptyState(
              'Not available',
              'Accounts are enrolled with the operator CLI; IAM policy editing is not configured on this server.',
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
      r === '*' ? 'All resources' : r.replace(/^arn:iamrouter::/u, '');
    const summarizeStmt = (s: Json): string => {
      const acts = asStrArr(s.Action);
      const ress = asStrArr(s.Resource);
      const actText =
        acts.length === 0
          ? 'No action'
          : acts.slice(0, 2).join(', ') + (acts.length > 2 ? ` +${acts.length - 2}` : '');
      const resText =
        ress.length === 0
          ? '*'
          : ress.slice(0, 2).map(shortRes).join(', ') +
            (ress.length > 2 ? ` +${ress.length - 2}` : '');
      const condObj = obj(s.Condition);
      const condSuffix =
        condObj && Object.keys(condObj).length > 0
          ? ` · if ${Object.keys(condObj).join(', ')}`
          : '';
      return `${actText} → ${resText}${condSuffix}`;
    };

    const subtabs = el('div', 'iam-subtabs');
    subtabs.setAttribute('role', 'tablist');
    for (const [key, label] of [
      ['users', `Users (${usersList.length})`],
      ['groups', `Groups (${groupsList.length})`],
      ['roles', `Roles (${rolesList.length})`],
      ['policies', `Policies (${policiesList.length})`],
      ['simulator', 'Policy Simulator'],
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
      button('Refresh IAM', 'inline-switch-btn', () => void loadIamAll()),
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
              ? 'Conflict: action blocked (e.g., last-admin lockout protection, duplicate ID, or attached/managed policy).'
              : statusMessage(res.status, 'IAM mutation').detail,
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
        `Cloned ${sourceId} into custom policy ${nextId}.`,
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

      const searchInput = input(getSearch(), 'Search policies by name, action, or description…');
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
            const hay =
              `${str(p.policyId) ?? ''} ${str(p.description) ?? ''} ${JSON.stringify(p.document ?? {})}`.toLowerCase();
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
              'No matching policies',
              'Adjust your search or filter to see available policies.',
            ),
          );
          return;
        }

        const nodes = matched.map((p) => {
          const pid = str(p.policyId) ?? '';
          const kind = str(p.kind) ?? 'custom';
          const ver = str(p.version) ?? 'v1';
          const desc = str(p.description) ?? '';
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
              kind === 'managed' ? 'Managed' : 'Custom',
              kind === 'managed' ? 'secure' : 'muted',
            ),
            badge(ver, 'muted'),
            allowCount > 0 ? badge(`${allowCount} Allow`, 'pass') : null,
            denyCount > 0 ? badge(`${denyCount} Deny`, 'error') : null,
          );
          const summaryRow = el(
            'div',
            'v4-pkl-summary',
            text('span', undefined, desc || (stmts[0] ? summarizeStmt(stmts[0]) : 'No statements')),
          );
          const actionBtn = canWrite
            ? isAttached
              ? (() => {
                  const b = button('Detach', 'inline-switch-btn is-danger', () => onDetach(pid));
                  b.setAttribute('data-detach-policy', pid);
                  return b;
                })()
              : (() => {
                  const b = button('+ Attach', 'btn-primary btn-compact', () => onAttach(pid));
                  b.setAttribute('data-attach-policy', pid);
                  return b;
                })()
            : isAttached
              ? badge('Attached', 'pass')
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
        ['all', 'All'],
        ['managed', 'Managed'],
        ['custom', 'Custom'],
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
      for (const pid of attachedPolicyIds) pushPolicy('Direct', pid);
      for (const grp of groupPolicyPairs) {
        for (const pid of grp.policyIds) pushPolicy(`Group ${grp.groupId}`, pid);
      }
      for (const inl of extraInlinePolicies) {
        const nm = str(inl.name) ?? 'inline';
        for (const s of list(obj(inl.document)?.Statement)) {
          items.push({ source: 'Inline', policyId: nm, stmt: s });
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
            ? [text('p', 'dash-muted', 'None')]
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
        'Composed Effective Rules',
        `${denies.length} DENY · ${allows.length} ALLOW`,
        el(
          'div',
          'v4-cmpw',
          buildCol('Deny', 'Explicit Deny', 'Evaluated first — always wins', denies),
          buildCol('Allow', 'Allow', 'Evaluated if no Deny matches', allows),
        ),
        text('p', 'dash-muted', 'Requests matching neither Deny nor Allow are implicitly denied.'),
      );
    }

    const bodyCards: DashboardNode[] = [];

    if (iamTab === 'users') {
      if (iamUsers.state === 'error') {
        bodyCards.push(card('Users', 'ERROR', errorState(iamUsers.status, 'IAM users')));
      } else if (iamUsers.state === 'loading' || iamUsers.state === 'idle') {
        bodyCards.push(card('Users', 'LOADING', loadingState()));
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
            badge(kind === 'service' ? 'Service' : 'Human', kind === 'service' ? 'vio' : 'muted'),
            text('span', 'mono', grps.join(', ') || '—'),
            text(
              'span',
              'mono',
              `${pols.length} direct · ${grpPolCount} group · ${inl.length} inline`,
            ),
            badge(
              active ? (isAdm ? 'Active · Admin' : 'Active') : 'Disabled',
              active ? 'pass' : 'error',
            ),
          ];
        });
        const createChildren: Child[] = [];
        if (canWrite) {
          const pidInput = input('', 'human:dev01 or service:ci-bot');
          const kindSel = selectEl(
            [
              ['human', 'Human user'],
              ['service', 'Service account'],
            ],
            'human',
          );
          const form = el(
            'form',
            'dash-form',
            el('div', 'dash-filter-row', field('Principal ID', pidInput), field('Kind', kindSel)),
            text('button', 'btn-primary btn-compact', 'Create user'),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!pidInput.value.trim()) return;
            const createdId = pidInput.value.trim();
            void iamMutate(
              '/management/v1/iam/users/write',
              { action: 'create', principalId: createdId, kind: kindSel.value },
              `Created user ${createdId}.`,
              () => {
                iamSelectedUser = createdId;
              },
            );
          });
          createChildren.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            'Users & Service Accounts',
            `${integer(usersList.length)} TOTAL`,
            ...createChildren,
            usersList.length === 0
              ? emptyState('No users', 'No IAM principals found.')
              : table(['Principal ID', 'Kind', 'Groups', 'Attached policies', 'Status'], rows),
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
                  'No direct policies attached yet. Pick from the catalog below.',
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
                            `Detached ${p} from ${pid}.`,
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
              `Attached Policies · ${pid}`,
              `${directPols.length} DIRECT`,
              attachedChips,
              renderPolicyPicker(
                'user',
                directPols,
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/users/write',
                    { action: 'attach-policy', principalId: pid, policyId },
                    `Attached ${policyId} to ${pid}.`,
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/users/write',
                    { action: 'detach-policy', principalId: pid, policyId },
                    `Detached ${policyId} from ${pid}.`,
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
              `User Controls · ${pid}`,
              active ? 'ACTIVE' : 'DISABLED',
              el(
                'div',
                'dash-actions',
                button('Simulate permissions', 'btn-primary btn-compact', () => {
                  iamSimPrincipal = pid;
                  iamTab = 'simulator';
                  render();
                }),
                canWrite
                  ? button(
                      active ? 'Disable user' : 'Enable user',
                      active ? 'inline-switch-btn is-danger' : 'inline-switch-btn',
                      () => {
                        void iamMutate(
                          '/management/v1/iam/users/write',
                          { action: 'set-active', principalId: pid, active: !active },
                          `${active ? 'Disabled' : 'Enabled'} ${pid}.`,
                        );
                      },
                    )
                  : null,
              ),
            ),
            card(
              'Group Memberships',
              `${grps.length} GROUPS`,
              groupsList.length === 0
                ? text('p', 'dash-muted', 'No groups configured yet.')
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
                            `Updated groups for ${pid}.`,
                          );
                        },
                      );
                    }),
                  ),
            ),
            card(
              'Inline Policies',
              `${inlPols.length}`,
              inlPols.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    'Single-principal rules only. Prefer reusable managed or custom policies when sharing rules.',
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
                                `Deleted inline policy ${nm}.`,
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
                  'Reset local password',
                  'NO LOCAL PASSWORD',
                  text(
                    'p',
                    'dash-muted',
                    'This user has no enabled local management credential (SSO-only or not enrolled).',
                  ),
                ),
              );
            } else {
              const resetPwInput = input('', 'New password (12+ UTF-8 bytes)', 'password');
              resetPwInput.setAttribute('data-field', 'iam-reset-password');
              resetPwInput.setAttribute('autocomplete', 'new-password');
              const resetConfirmInput = input('', 'Confirm new password', 'password');
              resetConfirmInput.setAttribute('data-field', 'iam-reset-password-confirm');
              resetConfirmInput.setAttribute('autocomplete', 'new-password');
              const resetSubmitBtn = text('button', 'btn-primary btn-compact', 'Reset password');
              resetSubmitBtn.setAttribute('type', 'submit');
              resetSubmitBtn.disabled = busy;
              const resetForm = el(
                'form',
                'dash-form',
                el(
                  'div',
                  'dash-filter-row',
                  field('New password', resetPwInput),
                  field('Confirm new password', resetConfirmInput),
                ),
                text(
                  'p',
                  'field-hint',
                  'Resets the local password and immediately revokes all active management sessions for this user.',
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
                    text: 'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
                  };
                  render();
                  return;
                }
                if (nextPw !== confirmPw) {
                  iamNotice = {
                    tone: 'error',
                    text: 'Password confirmation does not match.',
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
                      text: `Reset local password for ${pid} and revoked ${integer(revoked)} active session(s).`,
                    };
                    if (pid === session?.principalId) {
                      env.unauthorized();
                      return;
                    }
                    await loadIamAll();
                  } else {
                    iamNotice = {
                      tone: 'error',
                      text: res.message ?? statusMessage(res.status, 'password reset').detail,
                    };
                    render();
                  }
                })();
              });
              rightCol.append(card('Reset local password', 'CSRF · REVOKES SESSIONS', resetForm));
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
                text('strong', 'v4-how-title', 'Compose reusable JSON policies'),
                text(
                  'span',
                  'v4-how-desc',
                  'Use pre-built managed presets or build small Allow and Deny guardrails visually or in JSON.',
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
                text('strong', 'v4-how-title', 'Attach to Users, Groups & Roles'),
                text(
                  'span',
                  'v4-how-desc',
                  'Stack multiple policies on any principal or group with instant searchable attachment.',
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
                text('strong', 'v4-how-title', 'Fail-closed evaluation order'),
                text(
                  'span',
                  'v4-how-desc',
                  'Explicit Deny always overrides Allow; unmatched requests are implicitly denied.',
                ),
              ),
            ),
          ),
        );
      }
    } else if (iamTab === 'groups') {
      if (iamGroups.state === 'error') {
        bodyCards.push(card('Groups', 'ERROR', errorState(iamGroups.status, 'IAM groups')));
      } else if (iamGroups.state === 'loading' || iamGroups.state === 'idle') {
        bodyCards.push(card('Groups', 'LOADING', loadingState()));
      } else {
        const createGroupUi: Child[] = [];
        if (canWrite) {
          const gidInput = input('', 'developers');
          const descInput = input('', 'Group description');
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field('Group ID', gidInput),
              field('Description', descInput),
            ),
            text('button', 'btn-primary btn-compact', 'Create group'),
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
              `Created group ${createdGid}.`,
              () => {
                iamSelectedGroup = createdGid;
              },
            );
          });
          createGroupUi.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            'Groups',
            `${integer(groupsList.length)} TOTAL`,
            ...createGroupUi,
            groupsList.length === 0
              ? emptyState(
                  'No groups',
                  'Create a group to attach composable policies to collections of users.',
                )
              : table(
                  ['Group ID', 'Description', 'Members', 'Attached policies'],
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
              `Attached Policies · ${gid}`,
              `${pols.length} POLICIES`,
              pols.length === 0
                ? text('p', 'dash-muted', 'No policies attached to this group yet.')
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
                                `Detached ${p} from group ${gid}.`,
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
                    `Attached ${policyId} to group ${gid}.`,
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/groups/write',
                    { action: 'detach-policy', groupId: gid, policyId },
                    `Detached ${policyId} from group ${gid}.`,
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
              'Group Members',
              `${members.length} MEMBERS`,
              usersList.length === 0
                ? text('p', 'dash-muted', 'No users available.')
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
                            `${isMem ? 'Removed' : 'Added'} ${uid} ${isMem ? 'from' : 'to'} ${gid}.`,
                          );
                        },
                      );
                    }),
                  ),
              canWrite
                ? el(
                    'div',
                    'dash-actions',
                    button('Delete group', 'inline-switch-btn is-danger', () => {
                      void iamMutate(
                        '/management/v1/iam/groups/write',
                        { action: 'delete', groupId: gid },
                        `Deleted group ${gid}.`,
                        () => {
                          iamSelectedGroup = undefined;
                        },
                      );
                    }),
                  )
                : null,
            ),
          );

          bodyCards.push(el('div', 'v4-g21', leftCol, rightCol));
        }
      }
    } else if (iamTab === 'roles') {
      if (iamRoles.state === 'error') {
        bodyCards.push(card('Assumable roles', 'ERROR', errorState(iamRoles.status, 'IAM roles')));
      } else if (iamRoles.state === 'loading' || iamRoles.state === 'idle') {
        bodyCards.push(card('Assumable roles', 'LOADING', loadingState()));
      } else {
        const createRoleUi: Child[] = [];
        if (canWrite) {
          const ridInput = input('', 'coding-agent');
          const descInput = input('', 'Temporary role description');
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
              field('Role ID', ridInput),
              field('Description', descInput),
              field('Max session (seconds)', maxSecInput),
            ),
            field('Trust policy JSON', trustInput),
            text('button', 'btn-primary btn-compact', 'Create role'),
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
                `Created role ${createdRid}.`,
                () => {
                  iamSelectedRole = createdRid;
                },
              );
            } catch {
              iamNotice = { tone: 'error', text: 'Trust policy must be valid JSON.' };
              render();
            }
          });
          createRoleUi.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            'Assumable Roles',
            `${integer(rolesList.length)} TOTAL`,
            ...createRoleUi,
            rolesList.length === 0
              ? emptyState(
                  'No roles',
                  'Create a temporary assumable role with an explicit trust policy and max session duration.',
                )
              : table(
                  ['Role ID', 'Description', 'Attached policies', 'Max session', 'Active sessions'],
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
              `Attached Policies · ${rid}`,
              `${pols.length} POLICIES`,
              pols.length === 0
                ? text('p', 'dash-muted', 'No policies attached to this role yet.')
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
                                `Detached ${p} from role ${rid}.`,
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
                    `Attached ${policyId} to role ${rid}.`,
                  );
                },
                (policyId) => {
                  void iamMutate(
                    '/management/v1/iam/roles/write',
                    { action: 'detach-policy', roleId: rid, policyId },
                    `Detached ${policyId} from role ${rid}.`,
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
              `Role Controls · ${rid}`,
              `${integer(num(selRole.maxSessionSeconds) ?? 3600)}s MAX`,
              el(
                'div',
                'dash-actions',
                button('Simulate as this role', 'btn-primary btn-compact', () => {
                  iamSimPrincipal = `role:${rid}`;
                  iamTab = 'simulator';
                  render();
                }),
              ),
              text(
                'p',
                'dash-muted',
                'Only principals explicitly allowed by the trust policy can assume this role.',
              ),
              text('pre', 'dash-pre mono', JSON.stringify(selRole.trustPolicy ?? null, null, 2)),
            ),
          );
          bodyCards.push(el('div', 'v4-g21', leftCol, rightCol));
        }
      }
    } else if (iamTab === 'policies') {
      if (iamPolicies.state === 'error') {
        bodyCards.push(card('Policies', 'ERROR', errorState(iamPolicies.status, 'IAM policies')));
      } else if (iamPolicies.state === 'loading' || iamPolicies.state === 'idle') {
        bodyCards.push(card('Policies', 'LOADING', loadingState()));
      } else {
        const filterSeg = el('div', 'v4-seg');
        filterSeg.setAttribute('role', 'group');
        for (const [f, lbl] of [
          ['all', 'All policies'],
          ['custom', 'Custom'],
          ['managed', 'Managed'],
        ] as const) {
          const fb = button(lbl, 'v4-seg-btn', () => {
            iamPolicyFilter = f;
            render();
          });
          fb.setAttribute('aria-pressed', String(iamPolicyFilter === f));
          filterSeg.append(fb);
        }
        const polSearch = input(iamPolicySearch, 'Filter policies by ID or description…');
        polSearch.setAttribute('class', 'input v4-picker-search');
        polSearch.addEventListener('change', () => {
          iamPolicySearch = polSearch.value;
          render();
        });
        const filterRow = el('div', 'v4-picker-bar', filterSeg, polSearch);

        const qPol = iamPolicySearch.trim().toLowerCase();
        const filtered = policiesList.filter((p) => {
          if (iamPolicyFilter !== 'all' && str(p.kind) !== iamPolicyFilter) return false;
          if (!qPol) return true;
          return `${str(p.policyId) ?? ''} ${str(p.description) ?? ''}`
            .toLowerCase()
            .includes(qPol);
        });

        const createPolicyUi: Child[] = [];
        if (canWrite) {
          const nameInput = input('', 'DevLimits');
          const descInput = input('', 'Composable JSON policy description');
          const tplSelect = selectEl(
            [
              ['__blank__', 'Blank Allow Route starter'],
              ...catalogTemplates.map(
                (t) => [t.id, `${t.name} (${t.category})`] as [string, string],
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
              field('New custom policy ID', nameInput),
              field('Start from template', tplSelect),
              field('Description', descInput),
            ),
            text('button', 'btn-primary btn-compact', 'Create custom policy'),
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
              `Created policy ${createdPid}.`,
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
            'Composable JSON Policies',
            `${integer(filtered.length)} SHOWN`,
            filterRow,
            ...createPolicyUi,
            table(
              ['Policy ID', 'Kind', 'Statements', 'Attached to', 'Version', 'Actions'],
              filtered.map((p) => {
                const pid = str(p.policyId) ?? '';
                const kind = str(p.kind) ?? 'custom';
                const desc = str(p.description) ?? '';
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
                  stmts.length > 2 ? text('span', 'dash-muted', `+${stmts.length - 2} more`) : null,
                );
                const cloneBtn = canWrite
                  ? (() => {
                      const b = button('Clone', 'inline-switch-btn', () =>
                        clonePolicyAsCustom(pid, desc, obj(p.document) ?? {}),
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
                    kind === 'managed' ? 'Managed' : 'Custom',
                    kind === 'managed' ? 'secure' : 'muted',
                  ),
                  stmtPreview,
                  mono(`${attCount} attached`),
                  mono(str(p.version) ?? 'v1'),
                  el(
                    'div',
                    'dash-actions',
                    button('Inspect', 'inline-switch-btn', () => openPolicyInEditor(p)),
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
            'Policy Templates & Guardrail Presets',
            `${catalogTemplates.length} TEMPLATES`,
            text(
              'p',
              'dash-muted',
              'Start a custom reusable policy in one click from AWS-style guardrail and access templates.',
            ),
            el(
              'div',
              'v4-tpl-grid',
              ...catalogTemplates.map((tpl) => {
                const stmts = list(tpl.document.Statement);
                const firstEff = str(stmts[0]?.Effect) === 'Deny' ? 'Deny' : 'Allow';
                const useBtn = canWrite
                  ? (() => {
                      const b = button('Use template', 'inline-switch-btn', () => {
                        const nextId = uniqueCustomPolicyId(tpl.id);
                        void iamMutate(
                          '/management/v1/iam/policies/write',
                          {
                            action: 'create',
                            policyId: nextId,
                            description: tpl.description,
                            document: tpl.document,
                          },
                          `Created custom policy ${nextId} from template ${tpl.id}.`,
                          () => {
                            iamSelectedPolicy = nextId;
                            iamEditorDoc = JSON.parse(JSON.stringify(tpl.document)) as Json;
                            iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                            iamEditorBaselineText = iamEditorText;
                            iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                          },
                        );
                      });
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
                  text('span', 'dash-muted', tpl.description),
                  el('div', 'dash-actions', badge(tpl.category, 'muted'), useBtn),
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
              ? 'Schema valid'
              : `${iamEditorErrors.length} validation error(s)`,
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

          const saveBtnEl = button('Save new version & apply', 'btn-primary btn-compact', () => {
            if (iamEditorErrors.length > 0 || !iamEditorDoc) return;
            void iamMutate(
              '/management/v1/iam/policies/write',
              {
                action: 'create-version',
                policyId: pid,
                document: iamEditorDoc,
                setAsDefault: true,
              },
              `Saved and activated new version of ${pid}.`,
              () => {
                iamEditorBaselineText = JSON.stringify(iamEditorDoc, null, 2);
              },
            );
          });
          saveBtnEl.disabled = iamEditorErrors.length > 0;

          const modeSeg = el('div', 'v4-seg');
          modeSeg.setAttribute('role', 'group');
          const visBtn = button('Visual Rule Builder', 'v4-seg-btn', () => {
            if (iamEditorMode === 'json') {
              if (iamEditorErrors.length > 0) {
                iamNotice = {
                  tone: 'error',
                  text: `Fix JSON validation error before switching to Visual Builder: ${iamEditorErrors[0] ?? ''}`,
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
          });
          visBtn.setAttribute('aria-pressed', String(iamEditorMode === 'visual'));
          const jsonBtn = button('JSON Editor', 'v4-seg-btn', () => {
            if (iamEditorMode === 'visual' && iamEditorDoc) {
              syncDocToText();
            }
            iamEditorMode = 'json';
            render();
          });
          jsonBtn.setAttribute('aria-pressed', String(iamEditorMode === 'json'));
          modeSeg.append(visBtn, jsonBtn);

          const testSimBtn = button('Test in Simulator', 'inline-switch-btn', () => {
            const firstStmt = list(iamEditorDoc?.Statement)[0];
            const firstAct = asStrArr(firstStmt?.Action)[0];
            const firstRes = asStrArr(firstStmt?.Resource)[0];
            if (firstAct && firstAct !== '*') iamSimAction = firstAct;
            if (firstRes && firstRes !== '*') iamSimResource = firstRes;
            if (attUsers[0]) iamSimPrincipal = attUsers[0];
            else if (attRoles[0]) iamSimPrincipal = `role:${attRoles[0]}`;
            iamTab = 'simulator';
            render();
          });

          const cloneDetailBtn = canWrite
            ? (() => {
                const b = button('Clone as Custom Policy', 'inline-switch-btn', () => {
                  if (iamEditorErrors.length > 0) return;
                  clonePolicyAsCustom(pid, polDesc, iamEditorDoc ?? obj(selPol.document) ?? {});
                });
                b.setAttribute('data-clone-policy', pid);
                b.disabled = iamEditorErrors.length > 0;
                return b;
              })()
            : null;

          const formatJsonBtn =
            iamEditorMode === 'json' && !readonlyPol
              ? button('Format JSON', 'inline-switch-btn', () => {
                  try {
                    const parsed = JSON.parse(iamEditorText);
                    iamEditorErrors = validateClientPolicyDoc(parsed);
                    iamEditorText = JSON.stringify(parsed, null, 2);
                    if (iamEditorErrors.length === 0) iamEditorDoc = parsed as Json;
                    render();
                  } catch {
                    iamEditorErrors = ['Invalid JSON syntax'];
                    render();
                  }
                })
              : null;

          const copyJsonBtn =
            iamEditorMode === 'json'
              ? button('Copy JSON', 'inline-switch-btn', () => {
                  void env.copy(iamEditorText).then(
                    () => {
                      iamNotice = { tone: 'pass', text: 'Copied policy JSON to clipboard.' };
                      render();
                    },
                    () => {
                      iamNotice = { tone: 'info', text: 'Select the JSON text to copy manually.' };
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
            isManaged ? badge('Managed · Read-only', 'secure') : null,
            formatJsonBtn,
            copyJsonBtn,
            testSimBtn,
            cloneDetailBtn,
          );

          const editorBody: Child[] = [modeBar, errorSlotEl];

          if (iamEditorMode === 'json') {
            const ta = el('textarea', 'iam-json-editor');
            ta.setAttribute('aria-label', 'Policy JSON editor');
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
                iamEditorErrors = ['Invalid JSON syntax'];
              }
              // Update validation status & Save button in place so textarea preserves focus & cursor.
              statusBadgeEl.textContent =
                iamEditorErrors.length === 0
                  ? 'Schema valid'
                  : `${iamEditorErrors.length} validation error(s)`;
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
                      text: `Condition "${row.op}" for "${row.key}" already exists on this statement. Edit the existing clause or choose a different operator.`,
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

              const sidInput = input(str(st.Sid) ?? '', 'Statement Sid (e.g., AllowCodingRoutes)');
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
                    const b = button('Duplicate', 'inline-switch-btn', () => {
                      const cloned = JSON.parse(JSON.stringify(st)) as Json;
                      if (typeof cloned.Sid === 'string' && cloned.Sid) {
                        cloned.Sid = `${cloned.Sid}Copy`;
                      }
                      stmts.splice(idx + 1, 0, cloned);
                      syncDocToText();
                      render();
                    });
                    b.setAttribute('data-stmt-duplicate', String(idx));
                    return b;
                  })()
                : null;

              const removeStmtBtn =
                !readonlyPol && stmts.length > 1
                  ? button('Remove', 'inline-switch-btn is-danger', () => {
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
                      iamActionPickerOpen === idx ? 'Hide action catalog' : '+ Choose actions',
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
                  'Search actions (e.g., route, model, token, iam)…',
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
                        el('div', 'v4-cat-head', text('span', undefined, 'Global Wildcard')),
                        el(
                          'div',
                          'v4-chip-grid',
                          button(
                            allSelected ? '✓ * (All actions)' : '+ * (All actions)',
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
                    const items = catalogActions.filter(
                      (a) =>
                        a.category === cat &&
                        (!q ||
                          a.id.toLowerCase().includes(q) ||
                          a.label.toLowerCase().includes(q) ||
                          cat.toLowerCase().includes(q)),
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
                          text('span', undefined, cat),
                          button(
                            allCatSelected ? 'Clear category' : 'Select all',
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
                const customActInput = input('', 'Custom wildcard action (e.g., route:*)');
                const addCustomActRow = el(
                  'div',
                  'dash-actions',
                  customActInput,
                  button('+ Add custom', 'inline-switch-btn', () => {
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
                'Custom ARN or resource (e.g., arn:iamrouter::model/openai/*)',
              );
              const customResRow = !readonlyPol
                ? el(
                    'div',
                    'dash-actions',
                    customResInput,
                    button('+ Add resource', 'inline-switch-btn', () => {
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
                    (k) => [k.id, `${k.id} (${k.label})`] as [string, string],
                  ),
                  ...(catalogConditionKeys.some((k) => k.id === ce.key)
                    ? []
                    : [[ce.key, ce.key] as [string, string]]),
                ];
                const keySel = selectEl(keyOptions, ce.key);
                const opSel = selectEl(
                  catalogOperators.map((o) => [o.id, o.label]),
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
                        opMeta?.valueType === 'cidr' ? '10.0.0.0/8' : 'Value(s), comma-separated',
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
                      text: `Condition for "${nextKeyId}" already exists with all matching operators on this statement.`,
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
                condNodes.push(text('span', 'dash-muted', 'Always applies (no conditions).'));
              }
              if (!readonlyPol) {
                condNodes.push(
                  el(
                    'div',
                    'dash-actions',
                    button('+ Add condition', 'inline-switch-btn', () => {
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
                          text: 'All catalog condition (operator, key) combinations already exist on this statement.',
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
                    text('span', 'v4-sr-label', 'Actions'),
                    el('div', 'v4-sr-body', ...actionBodyChildren),
                  ),
                  el(
                    'div',
                    'v4-sr',
                    text('span', 'v4-sr-label', 'Resources'),
                    el('div', 'v4-sr-body', resChips, resQuickRow, customResRow),
                  ),
                  el(
                    'div',
                    'v4-sr',
                    text('span', 'v4-sr-label', 'Conditions'),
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
                  text('span', 'v4-blk-title', 'Quick rule blocks'),
                  addBlock('Allow Route', {
                    Sid: 'AllowRoute',
                    Effect: 'Allow',
                    Action: ['route:Invoke', 'jev:Ask'],
                    Resource: ['arn:iamrouter::route/auto'],
                  }),
                  addBlock('Allow Models & Providers', {
                    Sid: 'AllowModelsAndProviders',
                    Effect: 'Allow',
                    Action: ['model:Use', 'provider:Use'],
                    Resource: ['arn:iamrouter::model/*', 'arn:iamrouter::provider/*'],
                  }),
                  addBlock('Daily Budget Cap (Deny)', {
                    Sid: 'StopAtBudget',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
                  }),
                  addBlock('Rate Limit (Deny)', {
                    Sid: 'SlowDown',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NumericGreaterThan: { 'iam:RequestsLastMinute': 30 } },
                  }),
                  addBlock('Deny High-Cost Models', {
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
                  addBlock('Corporate IP Only (Deny)', {
                    Sid: 'RequireCorporateNetwork',
                    Effect: 'Deny',
                    Action: 'route:Invoke',
                    Resource: 'arn:iamrouter::route/*',
                    Condition: { NotIpAddress: { 'iam:SourceIp': ['10.0.0.0/8'] } },
                  }),
                  addBlock('Blank Statement', {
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
                      ? 'Unsaved policy changes'
                      : `Editing ${pid} (${str(selPol.version) ?? 'v1'})`,
                  ),
                  text(
                    'span',
                    'v4-pubbar-sub',
                    iamEditorErrors.length > 0
                      ? 'Resolve schema validation errors before saving.'
                      : 'Saving creates a new immutable version and activates it atomically.',
                  ),
                ),
                el(
                  'div',
                  'dash-actions',
                  button('Preview impact (dry run)', 'inline-switch-btn', async () => {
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
                  }),
                  hasChanges
                    ? button('Revert', 'inline-switch-btn', () => openPolicyInEditor(selPol))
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
                    ? 'Impact preview: no effective permission changes detected on probed resources.'
                    : `Impact preview: ${iamImpactPreview.join('; ')}`,
              }),
            );
          }

          // Attached Entities Card
          const attachedChips: DashboardNode[] = [
            ...attUsers.map((uid) =>
              button(`User · ${uid}`, 'v4-action-chip', () => {
                iamSelectedUser = uid;
                iamTab = 'users';
                render();
              }),
            ),
            ...attGroups.map((gid) =>
              button(`Group · ${gid}`, 'v4-action-chip', () => {
                iamSelectedGroup = gid;
                iamTab = 'groups';
                render();
              }),
            ),
            ...attRoles.map((rid) =>
              button(`Role · ${rid}`, 'v4-action-chip', () => {
                iamSelectedRole = rid;
                iamTab = 'roles';
                render();
              }),
            ),
          ];
          editorBody.push(
            card(
              'Attached Entities',
              `${attachedChips.length} ATTACHMENTS`,
              attachedChips.length === 0
                ? text(
                    'p',
                    'dash-muted',
                    'Not attached to any user, group, or role yet. Attach this policy from the Users, Groups, or Roles tab.',
                  )
                : el('div', 'iam-chips', ...attachedChips),
            ),
          );

          // Immutable version history + set-default rollback
          if (versions.length > 0) {
            editorBody.push(
              card(
                'Policy Versions',
                `${versions.length} VERSIONS`,
                table(
                  ['Version', 'Author', 'Status', 'Action'],
                  versions.map((v) => {
                    const vn = num(v.versionNumber) ?? 1;
                    const isDef = vn === num(selPol.defaultVersion);
                    return [
                      mono(str(v.versionLabel) ?? `v${vn}`),
                      mono(str(v.createdBy) ?? ''),
                      badge(isDef ? 'Default (Active)' : 'Archived', isDef ? 'pass' : 'muted'),
                      !isDef && !readonlyPol
                        ? button('Set as default', 'inline-switch-btn', () => {
                            void iamMutate(
                              '/management/v1/iam/policies/write',
                              { action: 'set-default', policyId: pid, versionNumber: vn },
                              `Switched ${pid} default to v${vn}.`,
                              () => {
                                iamEditorDoc = undefined;
                                iamEditorText = '';
                                iamEditorBaselineText = '';
                                iamEditorErrors = [];
                                iamImpactPreview = undefined;
                              },
                            );
                          })
                        : text('span', 'dash-muted', isDef ? 'Active' : 'Read-only'),
                    ];
                  }),
                ),
              ),
            );
          }

          bodyCards.unshift(
            card(
              `Policy editor: ${pid}`,
              readonlyPol ? 'MANAGED · READ-ONLY' : `ACTIVE ${str(selPol.version) ?? 'v1'}`,
              ...editorBody,
            ),
          );
        }
      }
    } else if (iamTab === 'simulator') {
      const principalOptions: [string, string][] = [
        ...usersList.map(
          (u) =>
            [str(u.principalId) ?? '', `User: ${str(u.principalId) ?? ''}`] as [string, string],
        ),
        ...rolesList.map(
          (r) =>
            [`role:${str(r.roleId) ?? ''}`, `Role: ${str(r.roleId) ?? ''}`] as [string, string],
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
          label: 'Route invoke (normal)',
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto',
          ctx: { 'iam:SpendTodayUsd': '1.2', 'iam:RequestsLastMinute': '4' },
        },
        {
          label: 'Over $5 budget cap',
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto',
          ctx: { 'iam:SpendTodayUsd': '5.5' },
        },
        {
          label: 'High-cost model check',
          action: 'model:Use',
          resource: 'arn:iamrouter::model/anthropic/claude-opus-4',
          ctx: {},
        },
        {
          label: 'Self-service own keys',
          action: 'token:ManageSelf',
          resource: `arn:iamrouter::user/${iamSimPrincipal || 'human:alice'}`,
          ctx: {},
        },
        {
          label: 'Jev with prompt shared',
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
          ['', 'Quick pick action…'],
          ...catalogActions.map((a) => [a.id, `${a.id} · ${a.label}`] as [string, string]),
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
        const inp = input(iamSimContext[ck.id] ?? '', ck.placeholder || 'optional');
        ctxInputs[ck.id] = inp;
        ctxFields.push(field(`${ck.label} (${ck.id})`, inp));
      }

      const simForm = el(
        'form',
        'dash-form',
        el(
          'div',
          'dash-filter-row',
          field('Principal (User or Role)', pSel),
          field('Quick action', aQuick),
        ),
        el('div', 'dash-filter-row', field('Action', aInput), field('Resource', rInput)),
        el('div', 'dash-filter-row', ...ctxFields),
        text('button', 'btn-primary btn-compact', 'Run policy simulation'),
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
            ? 'ALLOW'
            : reason === 'explicit-deny'
              ? 'EXPLICIT DENY'
              : reason === 'trust-denied'
                ? 'TRUST POLICY DENIED'
                : reason === 'inactive'
                  ? 'PRINCIPAL INACTIVE (DENY)'
                  : 'IMPLICIT DENY';
        simResultNodes.push(
          el(
            'div',
            verdictClass,
            text('strong', undefined, verdictTitle),
            text(
              'span',
              'mono',
              deciding
                ? `Decided by ${str(deciding.policyId) ?? ''} (${str(deciding.policyVersion) ?? ''}) / ${str(deciding.sid) ?? `#${num(deciding.statementIndex) ?? 0}`} via ${str(deciding.source) ?? ''}`
                : 'No matching Allow statement found across attached policies.',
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
              '1. Principal Status',
              reason === 'inactive' ? 'Disabled (stop)' : 'Active',
            ),
            step(
              reason === 'inactive' ? '' : reason === 'explicit-deny' ? 'is-stop-bad' : 'is-done',
              '2. Explicit Deny',
              reason === 'inactive' ? 'Skipped' : `${hitDenies}/${denyStmts.length} matched`,
            ),
            step(
              eff === 'Allow' ? 'is-stop-ok' : reason === 'implicit-deny' ? 'is-done' : '',
              '3. Allow',
              reason === 'explicit-deny' || reason === 'inactive'
                ? 'Skipped'
                : `${hitAllows}/${allowStmts.length} matched`,
            ),
            step(
              reason === 'implicit-deny' ? 'is-stop-mut' : '',
              '4. Implicit Deny',
              reason === 'implicit-deny' ? 'Default deny' : 'Not reached',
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
                    ? badge('Deciding policy', eff === 'Allow' ? 'pass' : 'error')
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
                        str(s.sid) ?? `Statement #${num(s.statementIndex) ?? 0}`,
                      ),
                    ),
                    badge(sMatch, matchTone),
                  );
                }),
              ),
            );
          }
        }
      } else if (iamSimResult.state === 'error') {
        simResultNodes.push(errorState(iamSimResult.status, 'policy simulation'));
      } else if (iamSimResult.state === 'loading') {
        simResultNodes.push(loadingState());
      } else {
        simResultNodes.push(
          emptyState(
            'Ready to simulate',
            'Select a principal, action, and resource (or click a scenario preset above) to inspect which policy statement decides.',
          ),
        );
      }

      bodyCards.push(
        card(
          'Interactive Policy Simulator',
          'EVALUATE LIVE POLICIES',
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
        'IAM Administration',
        canWrite ? 'READ / WRITE' : 'READ-ONLY',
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
    titleNode.textContent = meta.label;
    routeNode.textContent = `/management${meta.route}`;
    subtitleNode.textContent = meta.subtitle;
    for (const [id, node] of navButtons) {
      const visible = isViewAllowed(id);
      if (visible) node.removeAttribute('hidden');
      else node.setAttribute('hidden', 'hidden');
      if (id === view) node.setAttribute('aria-current', 'page');
      else node.removeAttribute('aria-current');
    }
    for (const group of navGroupHeadings.values()) {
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
    routingTraces = { state: 'idle' };
    playgroundAlias = '';
    playgroundUseDraft = false;
    playgroundSeed = '1';
    playgroundJevMode = 'ok';
    playgroundFailures = {};
    playgroundResult = { state: 'idle' };
    providerAccounts = { state: 'idle' };
    providerFilter = { search: '', kind: '' };
    providerNotice = undefined;
    rotatingAccountId = undefined;
    editingAccountId = undefined;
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

  return {
    open(next: DashboardSession) {
      reset();
      session = next;
      view = resolveViewId(env.initialView);
      principalNode.textContent = next.principalId;
      const cleanInitial = next.principalId.replace(/^(?:human|service):/u, '').slice(0, 1);
      avatarNode.textContent = (cleanInitial || 'U').toUpperCase();
      roleFootNode.textContent =
        next.permissions?.isAdmin || next.permissions?.iamWrite ? 'Administrator' : 'Member';
      methodNode.textContent = next.authMethod === 'sso' ? 'AUTH: SSO' : 'AUTH: STANDARD';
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
      } else if (view === 'playground') {
        if (next.capabilities.routingTraces) void loadRoutingTraces();
      } else if (view === 'providers') {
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
      rotatingAccountId = undefined;
      createDraft = '';
      render();
    },
  };
}
