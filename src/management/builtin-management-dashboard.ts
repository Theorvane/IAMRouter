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
    | 'providers'
    | 'tokens'
    | 'history'
    | 'iam'
    | 'account';
  type DraftCandidate = {
    id: string;
    transportProviderId: string;
    providerId: string;
    upstreamModelId: string;
    providerSlug: string | null;
    priority: number;
  };
  type DraftRoute = {
    id: string;
    alias: string;
    sharePrompt: boolean;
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
        'Edit ordered fallback chains, save immutable revisions and publish configurations.',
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
  let iamSelectedUser: string | undefined;
  let iamSelectedGroup: string | undefined;
  let iamSelectedRole: string | undefined;
  let iamSelectedPolicy: string | undefined;
  let iamPolicyFilter: 'all' | 'custom' | 'managed' = 'all';
  let iamEditorMode: 'visual' | 'json' = 'visual';
  let iamEditorDoc: Json | undefined;
  let iamEditorText = '';
  let iamEditorErrors: string[] = [];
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
  function badge(label: string, tone: 'pass' | 'error' | 'muted' | 'secure' | 'dashed') {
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
      const candidates = sortedCandidates(route).map((cand, index) => ({
        id: str(cand.id) ?? `candidate-${index + 1}`,
        transportProviderId: str(cand.transportProviderId) ?? '',
        providerId: str(cand.providerId) ?? '',
        upstreamModelId: str(cand.upstreamModelId) ?? '',
        providerSlug: str(cand.providerSlug) ?? null,
        priority: num(cand.priority) ?? index * 10,
      }));
      return { id, alias, sharePrompt: false, candidates };
    });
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
    const [uRes, gRes, rRes, pRes] = await Promise.all([
      read('/management/v1/iam/users'),
      read('/management/v1/iam/groups'),
      read('/management/v1/iam/roles'),
      read('/management/v1/iam/policies'),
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
    const allowedTop = ['Version', 'Id', 'Statement'];
    for (const k of Object.keys(docObj)) {
      if (!allowedTop.includes(k)) errors.push(`Unknown policy field "${k}"`);
    }
    if (docObj.Version !== '2026-12-17' && docObj.Version !== '2012-10-17') {
      errors.push('Version must be "2026-12-17" or "2012-10-17"');
    }
    const stmts = Array.isArray(docObj.Statement) ? docObj.Statement : null;
    if (!stmts || stmts.length === 0) {
      errors.push('Statement must be a non-empty array');
      return errors;
    }
    const allowedStmt = ['Sid', 'Effect', 'Action', 'Resource', 'Condition'];
    const allowedOps = [
      'NumericEquals',
      'NumericNotEquals',
      'NumericLessThan',
      'NumericLessThanEquals',
      'NumericGreaterThan',
      'NumericGreaterThanEquals',
      'StringEquals',
      'StringNotEquals',
      'StringLike',
      'StringNotLike',
      'Bool',
      'IpAddress',
      'NotIpAddress',
    ];
    stmts.forEach((rawStmt, idx) => {
      const s = obj(rawStmt);
      if (!s) {
        errors.push(`Statement[${idx}] must be an object`);
        return;
      }
      for (const k of Object.keys(s)) {
        if (!allowedStmt.includes(k)) errors.push(`Statement[${idx}]: unknown field "${k}"`);
      }
      if (s.Effect !== 'Allow' && s.Effect !== 'Deny') {
        errors.push(`Statement[${idx}].Effect must be Allow or Deny`);
      }
      const actions = Array.isArray(s.Action)
        ? s.Action
        : typeof s.Action === 'string'
          ? [s.Action]
          : [];
      const resources = Array.isArray(s.Resource)
        ? s.Resource
        : typeof s.Resource === 'string'
          ? [s.Resource]
          : [];
      if (actions.length === 0 || actions.some((a) => typeof a !== 'string' || !a)) {
        errors.push(`Statement[${idx}].Action must be a non-empty string or string array`);
      }
      if (resources.length === 0 || resources.some((r) => typeof r !== 'string' || !r)) {
        errors.push(`Statement[${idx}].Resource must be a non-empty string or string array`);
      }
      if (s.Condition !== undefined) {
        const cond = obj(s.Condition);
        if (!cond || Object.keys(cond).length === 0) {
          errors.push(`Statement[${idx}].Condition must be a non-empty object`);
        } else {
          for (const [op, kmap] of Object.entries(cond)) {
            if (!allowedOps.includes(op)) {
              errors.push(`Statement[${idx}].Condition: unknown operator "${op}"`);
            } else if (!obj(kmap) || Object.keys(obj(kmap) ?? {}).length === 0) {
              errors.push(`Statement[${idx}].Condition.${op} must map at least one key`);
            }
          }
        }
      }
    });
    return errors;
  }

  // ---------- shell ----------
  const rail = el('nav', 'console-nav');
  rail.setAttribute('aria-label', 'Management sections');
  const titleNode = text('h1', 'console-title', 'Overview');
  const routeNode = text('span', 'route-pill', '/management/overview');
  const subtitleNode = text('p', 'console-subtitle', '');
  const principalNode = text('span', 'console-principal mono', '');
  principalNode.setAttribute('id', 'principal-name');
  const methodNode = text('span', 'badge badge-secure', 'AUTH: STANDARD');
  methodNode.setAttribute('id', 'principal-method');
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
  const shell = el(
    'div',
    'console-shell',
    el(
      'aside',
      'console-rail',
      brand,
      rail,
      text('p', 'console-rail-foot mono', 'BUILT-IN SESSION'),
    ),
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
        el('div', 'console-identity', principalNode, methodNode, signOutNode),
      ),
      content,
    ),
  );
  const navButtons = new Map<ViewId, DashboardNode>();
  for (const item of views) {
    const node = button(item.label, 'console-nav-btn', () => navigate(item.id));
    node.setAttribute('data-view', item.id);
    navButtons.set(item.id, node);
    rail.append(node);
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
    return [banner, writes, el('div', 'dash-grid-2', history, jev), inspection, registryCard];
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
        routes: draftRoutes.map((route) => ({
          id: route.id,
          alias: route.alias,
          strategy: 'administrator-priority',
          candidates: sortDraftCandidates(route.candidates),
          research: {
            enabled: false,
            environment: 'research',
            sharePrompt: route.sharePrompt,
          },
        })),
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
                    sharePrompt: false,
                    candidates: mappings.map((m, idx) => ({
                      id: `candidate-${idx + 1}`,
                      transportProviderId: str(m.transportProviderId) ?? '',
                      providerId: str(m.providerId) ?? '',
                      upstreamModelId: str(m.upstreamModelId) ?? '',
                      providerSlug: str(m.providerSlug) ?? null,
                      priority: idx * 10,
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

        return panel(
          'dash-route',
          el(
            'div',
            'dash-provider-head',
            mono(route.alias),
            badge(`Route ID: ${route.id}`, 'secure'),
            badge('Strategy: administrator-priority', 'secure'),
            badge('Jev: research-only disabled', 'dashed'),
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
          table(
            [
              'Order',
              'Candidate',
              'Transport',
              'Final provider',
              'Upstream model',
              'Priority',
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

    const subtabs = el('div', 'iam-subtabs');
    subtabs.setAttribute('role', 'tablist');
    for (const [key, label] of [
      ['users', 'Users'],
      ['groups', 'Groups'],
      ['roles', 'Roles'],
      ['policies', 'Policies'],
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

    async function iamMutate(path: string, body: unknown, successMsg: string) {
      if (busy) return;
      const res = await mutate(path, body);
      if (res.state === 'idle') return;
      if (res.state === 'ready') {
        iamNotice = { tone: 'pass', text: successMsg };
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

    const usersList = iamUsers.state === 'ready' ? iamUsers.data : [];
    const groupsList = iamGroups.state === 'ready' ? iamGroups.data : [];
    const rolesList = iamRoles.state === 'ready' ? iamRoles.data : [];
    const policiesList = iamPolicies.state === 'ready' ? iamPolicies.data : [];
    const policyIds = policiesList.map((p) => str(p.policyId) ?? '').filter(Boolean);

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
          return [
            button(pid, 'inline-switch-btn', () => {
              iamSelectedUser = pid;
              render();
            }),
            badge(kind, kind === 'service' ? 'secure' : 'muted'),
            text('span', 'mono', grps.join(', ') || '—'),
            text('span', 'mono', `${pols.length} direct · ${inl.length} inline`),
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
            void iamMutate(
              '/management/v1/iam/users/write',
              { action: 'create', principalId: pidInput.value.trim(), kind: kindSel.value },
              `Created user ${pidInput.value.trim()}.`,
            );
          });
          createChildren.push(panel('dash-filters', form));
        }
        bodyCards.push(
          card(
            'Users',
            `${integer(usersList.length)} TOTAL`,
            ...createChildren,
            usersList.length === 0
              ? emptyState('No users', 'No IAM principals found.')
              : table(['Principal ID', 'Kind', 'Groups', 'Policies', 'Status'], rows),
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
          const detailItems: Child[] = [
            el(
              'div',
              'dash-actions',
              canWrite
                ? button(active ? 'Disable user' : 'Enable user', 'inline-switch-btn', () => {
                    void iamMutate(
                      '/management/v1/iam/users/write',
                      { action: 'set-active', principalId: pid, active: !active },
                      `${active ? 'Disabled' : 'Enabled'} ${pid}.`,
                    );
                  })
                : null,
              button('Simulate permissions', 'inline-switch-btn', () => {
                iamSimPrincipal = pid;
                iamTab = 'simulator';
                render();
              }),
            ),
          ];
          // Attached policies + attach/detach
          const attachSel = selectEl(
            policyIds.filter((p) => !directPols.includes(p)).map((p) => [p, p]),
            policyIds.find((p) => !directPols.includes(p)) ?? '',
          );
          detailItems.push(
            card(
              'Direct policies',
              `${directPols.length}`,
              directPols.length === 0
                ? text('p', 'dash-muted', 'No direct policies attached.')
                : el(
                    'div',
                    'iam-chips',
                    ...directPols.map((p) =>
                      el(
                        'span',
                        'iam-chip',
                        text('span', undefined, p),
                        canWrite
                          ? button('×', 'inline-switch-btn', () => {
                              void iamMutate(
                                '/management/v1/iam/users/write',
                                { action: 'detach-policy', principalId: pid, policyId: p },
                                `Detached ${p} from ${pid}.`,
                              );
                            })
                          : null,
                      ),
                    ),
                  ),
              canWrite && policyIds.some((p) => !directPols.includes(p))
                ? el(
                    'div',
                    'dash-actions',
                    attachSel,
                    button('Attach policy', 'btn-primary btn-compact', () => {
                      if (!attachSel.value) return;
                      void iamMutate(
                        '/management/v1/iam/users/write',
                        { action: 'attach-policy', principalId: pid, policyId: attachSel.value },
                        `Attached ${attachSel.value} to ${pid}.`,
                      );
                    }),
                  )
                : null,
            ),
          );
          // Groups membership
          detailItems.push(
            card(
              'Group memberships',
              `${grps.length}`,
              el(
                'div',
                'iam-chips',
                ...groupsList.map((g) => {
                  const gid = str(g.groupId) ?? '';
                  const member = grps.includes(gid);
                  return button(
                    `${member ? '✓ ' : '+ '}${gid}`,
                    member ? 'btn-primary btn-compact' : 'inline-switch-btn',
                    () => {
                      if (!canWrite) return;
                      const nextGroups = member ? grps.filter((x) => x !== gid) : [...grps, gid];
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
          );
          // Inline policies
          detailItems.push(
            card(
              'Inline policies',
              `${inlPols.length}`,
              inlPols.length === 0
                ? text('p', 'dash-muted', 'No inline policies on this user.')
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
                          ? button('×', 'inline-switch-btn', () => {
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
              detailItems.push(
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
              detailItems.push(card('Reset local password', 'CSRF · REVOKES SESSIONS', resetForm));
            }
          }
          bodyCards.push(
            card(`User detail: ${pid}`, active ? 'ACTIVE' : 'DISABLED', ...detailItems),
          );
        }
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
            void iamMutate(
              '/management/v1/iam/groups/write',
              {
                action: 'create',
                groupId: gidInput.value.trim(),
                description: descInput.value.trim(),
              },
              `Created group ${gidInput.value.trim()}.`,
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
                      button(gid, 'inline-switch-btn', () => {
                        iamSelectedGroup = gid;
                        render();
                      }),
                      text('span', undefined, str(g.description) ?? ''),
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
          const attachSel = selectEl(
            policyIds.filter((p) => !pols.includes(p)).map((p) => [p, p]),
            policyIds.find((p) => !pols.includes(p)) ?? '',
          );
          bodyCards.push(
            card(
              `Group detail: ${gid}`,
              `${pols.length} POLICIES`,
              el(
                'div',
                'iam-chips',
                ...pols.map((p) =>
                  el(
                    'span',
                    'iam-chip',
                    text('span', undefined, p),
                    canWrite
                      ? button('×', 'inline-switch-btn', () => {
                          void iamMutate(
                            '/management/v1/iam/groups/write',
                            { action: 'detach-policy', groupId: gid, policyId: p },
                            `Detached ${p} from group ${gid}.`,
                          );
                        })
                      : null,
                  ),
                ),
              ),
              canWrite && policyIds.some((p) => !pols.includes(p))
                ? el(
                    'div',
                    'dash-actions',
                    attachSel,
                    button('Attach policy', 'btn-primary btn-compact', () => {
                      if (!attachSel.value) return;
                      void iamMutate(
                        '/management/v1/iam/groups/write',
                        { action: 'attach-policy', groupId: gid, policyId: attachSel.value },
                        `Attached ${attachSel.value} to group ${gid}.`,
                      );
                    }),
                  )
                : null,
              canWrite
                ? el(
                    'div',
                    'dash-actions',
                    button('Delete group', 'inline-switch-btn', () => {
                      void iamMutate(
                        '/management/v1/iam/groups/write',
                        { action: 'delete', groupId: gid },
                        `Deleted group ${gid}.`,
                      );
                      iamSelectedGroup = undefined;
                    }),
                  )
                : null,
            ),
          );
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
              void iamMutate(
                '/management/v1/iam/roles/write',
                {
                  action: 'create',
                  roleId: ridInput.value.trim(),
                  description: descInput.value.trim(),
                  maxSessionSeconds: Number(maxSecInput.value) || 3600,
                  trustPolicy,
                },
                `Created role ${ridInput.value.trim()}.`,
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
            'Assumable roles',
            `${integer(rolesList.length)} TOTAL`,
            ...createRoleUi,
            rolesList.length === 0
              ? emptyState(
                  'No roles',
                  'Create a temporary assumable role with a trust policy and max session duration.',
                )
              : table(
                  ['Role ID', 'Description', 'Attached policies', 'Max session', 'Active sessions'],
                  rolesList.map((r) => {
                    const rid = str(r.roleId) ?? '';
                    return [
                      button(rid, 'inline-switch-btn', () => {
                        iamSelectedRole = rid;
                        render();
                      }),
                      text('span', undefined, str(r.description) ?? ''),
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
          const attachSel = selectEl(
            policyIds.filter((p) => !pols.includes(p)).map((p) => [p, p]),
            policyIds.find((p) => !pols.includes(p)) ?? '',
          );
          bodyCards.push(
            card(
              `Role detail: ${rid}`,
              `${integer(num(selRole.maxSessionSeconds) ?? 3600)}s MAX`,
              el(
                'div',
                'dash-actions',
                button('Simulate as this role', 'inline-switch-btn', () => {
                  iamSimPrincipal = `role:${rid}`;
                  iamTab = 'simulator';
                  render();
                }),
              ),
              el(
                'div',
                'iam-chips',
                ...pols.map((p) =>
                  el(
                    'span',
                    'iam-chip',
                    text('span', undefined, p),
                    canWrite
                      ? button('×', 'inline-switch-btn', () => {
                          void iamMutate(
                            '/management/v1/iam/roles/write',
                            { action: 'detach-policy', roleId: rid, policyId: p },
                            `Detached ${p} from role ${rid}.`,
                          );
                        })
                      : null,
                  ),
                ),
              ),
              canWrite && policyIds.some((p) => !pols.includes(p))
                ? el(
                    'div',
                    'dash-actions',
                    attachSel,
                    button('Attach policy', 'btn-primary btn-compact', () => {
                      if (!attachSel.value) return;
                      void iamMutate(
                        '/management/v1/iam/roles/write',
                        { action: 'attach-policy', roleId: rid, policyId: attachSel.value },
                        `Attached ${attachSel.value} to role ${rid}.`,
                      );
                    }),
                  )
                : null,
              text('pre', 'dash-pre mono', JSON.stringify(selRole.trustPolicy ?? null, null, 2)),
            ),
          );
        }
      }
    } else if (iamTab === 'policies') {
      if (iamPolicies.state === 'error') {
        bodyCards.push(card('Policies', 'ERROR', errorState(iamPolicies.status, 'IAM policies')));
      } else if (iamPolicies.state === 'loading' || iamPolicies.state === 'idle') {
        bodyCards.push(card('Policies', 'LOADING', loadingState()));
      } else {
        const filterRow = el(
          'div',
          'dash-actions',
          ...(['all', 'custom', 'managed'] as const).map((f) =>
            button(
              f === 'all' ? 'All policies' : f === 'custom' ? 'Custom' : 'Managed',
              iamPolicyFilter === f ? 'btn-primary btn-compact' : 'inline-switch-btn',
              () => {
                iamPolicyFilter = f;
                render();
              },
            ),
          ),
        );
        const filtered = policiesList.filter(
          (p) => iamPolicyFilter === 'all' || str(p.kind) === iamPolicyFilter,
        );
        const createPolicyUi: Child[] = [];
        if (canWrite) {
          const nameInput = input('', 'DevLimits');
          const descInput = input('', 'Composable JSON policy description');
          const form = el(
            'form',
            'dash-form',
            el(
              'div',
              'dash-filter-row',
              field('New custom policy ID', nameInput),
              field('Description', descInput),
            ),
            text('button', 'btn-primary btn-compact', 'Create custom policy'),
          );
          form.addEventListener('submit', (e) => {
            e.preventDefault();
            if (!nameInput.value.trim()) return;
            const starterDoc = {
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
            void iamMutate(
              '/management/v1/iam/policies/write',
              {
                action: 'create',
                policyId: nameInput.value.trim(),
                description: descInput.value.trim(),
                document: starterDoc,
              },
              `Created policy ${nameInput.value.trim()}.`,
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
              ['Policy ID', 'Kind', 'Active version', 'Attached to'],
              filtered.map((p) => {
                const pid = str(p.policyId) ?? '';
                const kind = str(p.kind) ?? 'custom';
                const att = obj(p.attachedTo);
                const attCount =
                  strings(att?.users).length +
                  strings(att?.groups).length +
                  strings(att?.roles).length;
                return [
                  button(pid, 'inline-switch-btn', () => {
                    iamSelectedPolicy = pid;
                    iamEditorDoc = JSON.parse(JSON.stringify(obj(p.document) ?? {})) as Json;
                    iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                    iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                    iamImpactPreview = undefined;
                    render();
                  }),
                  badge(
                    kind === 'managed' ? 'Managed' : 'Custom',
                    kind === 'managed' ? 'secure' : 'muted',
                  ),
                  mono(str(p.version) ?? 'v1'),
                  mono(`${attCount} attachments`),
                ];
              }),
            ),
          ),
        );

        const selPol = policiesList.find((p) => str(p.policyId) === iamSelectedPolicy);
        if (selPol) {
          const pid = str(selPol.policyId) ?? '';
          const readonlyPol = str(selPol.kind) === 'managed' || !canWrite;
          const versions = list(selPol.versions);
          if (!iamEditorDoc) {
            iamEditorDoc = JSON.parse(JSON.stringify(obj(selPol.document) ?? {})) as Json;
            iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
            iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
          }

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

          const modeBar = el(
            'div',
            'dash-actions',
            button(
              'Visual Rule Builder',
              iamEditorMode === 'visual' ? 'btn-primary btn-compact' : 'inline-switch-btn',
              () => {
                if (iamEditorMode === 'json' && iamEditorErrors.length === 0) {
                  try {
                    iamEditorDoc = JSON.parse(iamEditorText) as Json;
                  } catch {}
                }
                iamEditorMode = 'visual';
                render();
              },
            ),
            button(
              'JSON Editor',
              iamEditorMode === 'json' ? 'btn-primary btn-compact' : 'inline-switch-btn',
              () => {
                if (iamEditorMode === 'visual' && iamEditorDoc) {
                  iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                  iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                }
                iamEditorMode = 'json';
                render();
              },
            ),
            statusBadgeEl,
          );

          const editorBody: Child[] = [modeBar, errorSlotEl];

          if (iamEditorMode === 'json') {
            const ta = el('textarea', 'iam-json-editor');
            ta.setAttribute('aria-label', 'Policy JSON editor');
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
              // Update validation status in place so the textarea preserves focus and cursor position.
              statusBadgeEl.textContent =
                iamEditorErrors.length === 0
                  ? 'Schema valid'
                  : `${iamEditorErrors.length} validation error(s)`;
              statusBadgeEl.setAttribute(
                'class',
                `dash-badge ${iamEditorErrors.length === 0 ? 'pass' : 'error'}`,
              );
              syncErrorSlot();
            });
            editorBody.push(ta);
          } else {
            const stmts = Array.isArray(iamEditorDoc?.Statement)
              ? (iamEditorDoc.Statement as Json[])
              : [];
            stmts.forEach((st, idx) => {
              const eff = str(st.Effect) === 'Deny' ? 'Deny' : 'Allow';
              const sidInput = input(str(st.Sid) ?? '', 'Statement Sid');
              const actionsArr = Array.isArray(st.Action)
                ? (st.Action as string[])
                : typeof st.Action === 'string'
                  ? [st.Action]
                  : [];
              const resArr = Array.isArray(st.Resource)
                ? (st.Resource as string[])
                : typeof st.Resource === 'string'
                  ? [st.Resource]
                  : [];
              const actInput = input(actionsArr.join(', '), 'route:Invoke, model:Use');
              const resInput = input(resArr.join(', '), 'arn:iamrouter::route/auto');
              if (readonlyPol) {
                sidInput.disabled = true;
                actInput.disabled = true;
                resInput.disabled = true;
              }
              const syncVisual = () => {
                const nextStmt: Json = {
                  ...(sidInput.value.trim() ? { Sid: sidInput.value.trim() } : {}),
                  Effect: eff,
                  Action: actInput.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  Resource: resInput.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean),
                  ...(st.Condition !== undefined ? { Condition: st.Condition } : {}),
                };
                stmts[idx] = nextStmt;
                iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
              };
              sidInput.addEventListener('change', () => {
                syncVisual();
                render();
              });
              actInput.addEventListener('change', () => {
                syncVisual();
                render();
              });
              resInput.addEventListener('change', () => {
                syncVisual();
                render();
              });
              editorBody.push(
                el(
                  'div',
                  `iam-stmt-card ${eff === 'Deny' ? 'is-deny' : 'is-allow'}`,
                  el(
                    'div',
                    'dash-actions',
                    badge(eff, eff === 'Deny' ? 'error' : 'pass'),
                    !readonlyPol
                      ? button(
                          eff === 'Allow' ? 'Switch to Deny' : 'Switch to Allow',
                          'inline-switch-btn',
                          () => {
                            st.Effect = eff === 'Allow' ? 'Deny' : 'Allow';
                            iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                            iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                            render();
                          },
                        )
                      : null,
                    !readonlyPol && stmts.length > 1
                      ? button('Remove statement', 'inline-switch-btn', () => {
                          stmts.splice(idx, 1);
                          iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                          iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                          render();
                        })
                      : null,
                  ),
                  el(
                    'div',
                    'dash-filter-row',
                    field('Sid', sidInput),
                    field('Actions (comma-separated)', actInput),
                    field('Resources (comma-separated)', resInput),
                  ),
                  st.Condition !== undefined
                    ? text('pre', 'dash-pre mono', `Condition: ${JSON.stringify(st.Condition)}`)
                    : text(
                        'p',
                        'dash-muted',
                        'No Condition (always applies). Use JSON editor or rule blocks to add conditions.',
                      ),
                ),
              );
            });
            if (!readonlyPol) {
              const addBlock = (label: string, stmt: Json) =>
                button(`+ ${label}`, 'inline-switch-btn', () => {
                  const arr = Array.isArray(iamEditorDoc?.Statement)
                    ? (iamEditorDoc.Statement as Json[])
                    : [];
                  arr.push(stmt);
                  if (iamEditorDoc) iamEditorDoc.Statement = arr;
                  iamEditorText = JSON.stringify(iamEditorDoc, null, 2);
                  iamEditorErrors = validateClientPolicyDoc(iamEditorDoc);
                  render();
                });
              editorBody.push(
                el(
                  'div',
                  'dash-actions',
                  addBlock('Allow Route', {
                    Sid: 'AllowRoute',
                    Effect: 'Allow',
                    Action: ['route:Invoke'],
                    Resource: ['arn:iamrouter::route/auto'],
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
                  addBlock('Block Model (Deny)', {
                    Sid: 'BlockModel',
                    Effect: 'Deny',
                    Action: 'model:Use',
                    Resource: 'arn:iamrouter::model/z-ai/*',
                  }),
                ),
              );
            }
          }

          if (!readonlyPol) {
            editorBody.push(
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
                button('Save new version & apply', 'btn-primary btn-compact', () => {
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
                  );
                }),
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

          // Immutable version history + set-default rollback
          if (versions.length > 0) {
            editorBody.push(
              card(
                'Policy versions',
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
                            );
                          })
                        : text('span', 'dash-muted', isDef ? 'Active' : 'Read-only'),
                    ];
                  }),
                ),
              ),
            );
          }

          bodyCards.push(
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
      const pSel =
        principalOptions.length > 0
          ? selectEl(principalOptions, iamSimPrincipal)
          : input(iamSimPrincipal, 'human:alice or role:auditor');
      const aInput = input(iamSimAction, 'route:Invoke');
      const rInput = input(iamSimResource, 'arn:iamrouter::route/auto');

      const ctxInputs: Record<string, DashboardNode> = {};
      const ctxFields: DashboardNode[] = [];
      for (const [k, label] of [
        ['iam:SpendTodayUsd', 'iam:SpendTodayUsd'],
        ['iam:RequestsLastMinute', 'iam:RequestsLastMinute'],
        ['iam:InputTokens', 'iam:InputTokens'],
        ['jev:PromptShared', 'jev:PromptShared (true/false)'],
        ['sso:Group', 'sso:Group'],
        ['iam:SourceIp', 'iam:SourceIp'],
      ] as const) {
        const inp = input(iamSimContext[k] ?? '', 'optional');
        ctxInputs[k] = inp;
        ctxFields.push(field(label, inp));
      }

      const simForm = el(
        'form',
        'dash-form',
        el(
          'div',
          'dash-filter-row',
          field('Principal (User or Role)', pSel),
          field('Action', aInput),
          field('Resource', rInput),
        ),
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
        if (stmts.length > 0) {
          simResultNodes.push(
            table(
              ['Source', 'Policy / Version', 'Sid', 'Effect', 'Match'],
              stmts.map((s) => [
                mono(str(s.source) ?? ''),
                mono(`${str(s.policyId) ?? ''} (${str(s.policyVersion) ?? ''})`),
                mono(str(s.sid) ?? `#${num(s.statementIndex) ?? 0}`),
                badge(str(s.effect) ?? 'Deny', s.effect === 'Allow' ? 'pass' : 'error'),
                badge(
                  str(s.match) ?? 'not-applicable',
                  s.match === 'matched' ? (s.effect === 'Allow' ? 'pass' : 'error') : 'muted',
                ),
              ]),
            ),
          );
        }
      } else if (iamSimResult.state === 'error') {
        simResultNodes.push(errorState(iamSimResult.status, 'policy simulation'));
      } else if (iamSimResult.state === 'loading') {
        simResultNodes.push(loadingState());
      }

      bodyCards.push(
        card(
          'Interactive Policy Simulator',
          'EVALUATE LIVE POLICIES',
          panel('dash-filters', simForm),
          ...simResultNodes,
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
    const nodes =
      view === 'overview'
        ? renderOverview()
        : view === 'models'
          ? renderModels()
          : view === 'routing'
            ? renderRouting()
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
    iamSelectedUser = undefined;
    iamSelectedGroup = undefined;
    iamSelectedRole = undefined;
    iamSelectedPolicy = undefined;
    iamPolicyFilter = 'all';
    iamEditorMode = 'visual';
    iamEditorDoc = undefined;
    iamEditorText = '';
    iamEditorErrors = [];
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
