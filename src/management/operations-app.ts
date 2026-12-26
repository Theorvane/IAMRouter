import { mountManagementBoundaryView } from './boundary-view.ts';
import { type CatalogRequest, createSsoManagementCatalogClient } from './catalog-client.ts';
import { type CatalogElement, renderCatalogView } from './catalog-view.ts';
import { createCurrentPrincipalClient } from './current-principal-client.ts';
import { mountCurrentPrincipalPanel } from './current-principal-panel.ts';
import { type HistoryDownload, mountHistoryWorkspace } from './history-app.ts';
import { readOwnedConfiguration } from './owned-configuration-client.ts';
import { mountOwnedConfigurationPanel } from './owned-configuration-panel.ts';
import { mountTokenManagementPanel } from './token-management-panel.ts';
import { createSsoUsageClient } from './usage-client.ts';

export type ManagementOperationsView =
  | 'overview'
  | 'models'
  | 'history'
  | 'tokens'
  | 'account'
  | 'routing';

export interface ManagementOperationsPreviewBanner {
  readonly title: string;
  readonly description: string;
  readonly principalLabel?: string;
}

export interface ManagementOperationsOptions {
  readonly initialView?: ManagementOperationsView;
  readonly preview?: ManagementOperationsPreviewBanner;
}

function mountOverviewPanel(
  root: CatalogElement,
  request: CatalogRequest,
  onNavigate: (target: ManagementOperationsView) => void,
  onUnauthenticated: () => void,
) {
  let stopped = false;
  const principalClient = createCurrentPrincipalClient(request);
  const catalogClient = createSsoManagementCatalogClient(request);
  const usageClient = createSsoUsageClient(request);
  const routingController = new AbortController();

  type CardKey = 'principal' | 'models' | 'routing' | 'usage';
  type CardState = { value: string; foot: string };
  const initialCards: readonly (readonly [CardKey, string, CardState])[] = [
    ['principal', 'Current principal', { value: 'Loading…', foot: 'GET /management/v1/principal' }],
    [
      'models',
      'Published model aliases',
      { value: 'Loading…', foot: 'GET /management/v1/models · metadata only' },
    ],
    [
      'routing',
      'Routing publication',
      { value: 'Loading…', foot: 'POST /management/v1/routing-configurations/read' },
    ],
    [
      'usage',
      'Recent usage page sample',
      { value: 'Loading…', foot: 'GET /management/v1/usage?limit=5 · current page only' },
    ],
  ];

  const el = (tag: string, text?: string, className?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };

  const section = el('section', undefined, 'og-page-section');
  section.setAttribute('aria-label', 'Overview');

  const header = el('div', undefined, 'og-page-header');
  const copy = el('div', undefined, 'og-page-header-copy');
  copy.append(
    el('h1', 'Overview', 'og-page-title'),
    el(
      'p',
      'Honest summary of implemented management APIs. Source support is distinct from deployed activation.',
      'og-page-desc',
    ),
  );
  const actions = el('div', undefined, 'og-page-actions');
  actions.append(
    el('span', 'Runtime readiness: unknown', 'og-badge og-badge-neutral'),
    el('span', 'Not activated', 'og-badge og-badge-warn'),
  );
  header.append(copy, actions);

  const kpiGrid = el('div', undefined, 'og-kpi-grid');
  kpiGrid.setAttribute('aria-label', 'Implemented API summary');
  const cardNodes = {} as Record<CardKey, { value: CatalogElement; foot: CatalogElement }>;
  for (const [key, label, state] of initialCards) {
    const card = el('article', undefined, 'og-kpi-card');
    const valueNode = el('p', state.value, 'og-kpi-value og-tabular');
    const footNode = el('p', state.foot, 'og-kpi-line');
    cardNodes[key] = { value: valueNode, foot: footNode };
    card.append(el('p', label, 'og-kpi-label'), valueNode, footNode);
    kpiGrid.append(card);
  }

  const columns = el('div', undefined, 'og-two-col');

  const workflows = el('section', undefined, 'og-card');
  const wHead = el('div', undefined, 'og-card-header');
  wHead.append(el('h2', 'Management surfaces', 'og-card-title'));
  const wList = el('ul', undefined, 'og-record-list');
  for (const [title, desc, target, cta] of [
    [
      'Models',
      'Filter authorized model publications and inspect context, modalities, and base prices.',
      'models',
      'Open models',
    ],
    [
      'Routing configuration',
      'Inspect saved revisions, build approved replacements, and review CAS publish or rollback.',
      'routing',
      'Open routing',
    ],
    [
      'Proxy tokens',
      'Issue ephemeral bearer tokens (30d human / 90d service cap) or revoke by credential ID.',
      'tokens',
      'Manage tokens',
    ],
    [
      'Usage and audit history',
      'Filter paginated records, compare estimated vs. reported cost, and export current-page CSV.',
      'history',
      'Open history',
    ],
  ] as const) {
    const item = el('li', undefined, 'og-record-item');
    const top = el('div', undefined, 'og-record-top');
    const button = el('button', cta);
    button.setAttribute('type', 'button');
    button.addEventListener('click', () => {
      if (!stopped) onNavigate(target);
    });
    top.append(el('strong', title), button);
    item.append(top, el('p', desc, 'og-muted'));
    wList.append(item);
  }
  workflows.append(wHead, wList);

  const boundaries = el('section', undefined, 'og-card');
  const bHead = el('div', undefined, 'og-card-header');
  bHead.append(
    el('h2', 'Distinct states and unimplemented APIs', 'og-card-title'),
    el('span', 'Zero fake metrics', 'og-badge og-badge-neutral'),
  );
  const bList = el('ul', undefined, 'og-record-list');
  for (const [label, status, badgeClass, detail] of [
    [
      'Gateway activation and live health',
      'Runtime readiness: unknown',
      'og-badge og-badge-warn',
      'Publication does not activate routing or verify upstream provider health.',
    ],
    [
      'Active proxy token inventory',
      'Pending API',
      'og-badge og-badge-neutral',
      'Only POST issue and POST revoke by credential ID exist; no GET token-list endpoint.',
    ],
    [
      'Budgets and reservation limits',
      'Pending API',
      'og-badge og-badge-neutral',
      'Aggregated spend rollups and budget controls require separate backend contracts.',
    ],
    [
      'Browser SSO login and cookie BFF',
      'Unimplemented',
      'og-badge og-badge-neutral',
      'No /auth/* endpoints exist; the trusted host supplies an authorized request port.',
    ],
  ] as const) {
    const item = el('li', undefined, 'og-record-item');
    const top = el('div', undefined, 'og-record-top');
    top.append(el('strong', label), el('span', status, badgeClass));
    item.append(top, el('p', detail, 'og-muted'));
    bList.append(item);
  }
  boundaries.append(bHead, bList);

  columns.append(workflows, boundaries);
  section.append(header, kpiGrid, columns);
  root.replaceChildren(section);

  function updateCard(key: CardKey, next: CardState) {
    if (stopped) return;
    cardNodes[key].value.textContent = next.value;
    cardNodes[key].foot.textContent = next.foot;
  }

  void principalClient.read().then((result) => {
    if (stopped) return;
    if (result.state === 'unauthenticated') {
      stopped = true;
      onUnauthenticated();
      return;
    }
    updateCard(
      'principal',
      result.state === 'ready'
        ? {
            value: result.data.id,
            foot: `GET /management/v1/principal · kind: ${result.data.kind}`,
          }
        : result.state === 'denied'
          ? { value: 'Access denied (HTTP 403)', foot: 'Principal read requires permission' }
          : { value: 'Unavailable', foot: 'GET /management/v1/principal could not confirm state' },
    );
  });

  void catalogClient.list().then((result) => {
    if (stopped) return;
    if (result.state === 'unauthenticated') {
      stopped = true;
      onUnauthenticated();
      return;
    }
    updateCard(
      'models',
      result.state === 'ready'
        ? {
            value: `${result.data.length} published ${result.data.length === 1 ? 'alias' : 'aliases'}`,
            foot: 'GET /management/v1/models · metadata only',
          }
        : result.state === 'denied'
          ? { value: 'Access denied (HTTP 403)', foot: 'Model catalog read denied' }
          : { value: 'Unavailable', foot: 'GET /management/v1/models unavailable' },
    );
  });

  void readOwnedConfiguration(request, null, routingController.signal).then((result) => {
    if (stopped) return;
    if (result.state === 'unauthenticated') {
      stopped = true;
      onUnauthenticated();
      return;
    }
    updateCard(
      'routing',
      result.state === 'ready'
        ? {
            value:
              result.data.publication.revision === null
                ? `Unpublished · Gen ${result.data.publication.generation}`
                : `Rev ${result.data.publication.revision} · Gen ${result.data.publication.generation}`,
            foot: 'POST /management/v1/routing-configurations/read',
          }
        : result.state === 'denied'
          ? { value: 'Access denied (HTTP 403)', foot: 'Routing configuration read denied' }
          : {
              value: 'Not mounted / unavailable',
              foot: 'Separate configuration API mount required',
            },
    );
  });

  void usageClient.read({ limit: 5 }).then((result) => {
    if (stopped) return;
    if (result.state === 'unauthenticated') {
      stopped = true;
      onUnauthenticated();
      return;
    }
    updateCard(
      'usage',
      result.state === 'ready'
        ? {
            value: `${result.data.length} ${result.data.length === 1 ? 'record' : 'records'}`,
            foot: 'Current page sample only — not an all-pages total',
          }
        : result.state === 'denied'
          ? { value: 'Access denied (HTTP 403)', foot: 'Usage history requires usage:Read*' }
          : { value: 'Unavailable', foot: 'GET /management/v1/usage unavailable' },
    );
  });

  return Object.freeze({
    dispose() {
      stopped = true;
      principalClient.invalidate();
      catalogClient.invalidate();
      usageClient.invalidate();
      routingController.abort();
      root.replaceChildren();
    },
  });
}

function mountIntegratedModelsPanel(root: CatalogElement, request: CatalogRequest) {
  let stopped = false;
  let navigate = false;
  const client = createSsoManagementCatalogClient(request);

  const actions = {
    list() {
      if (stopped) return;
      navigate = true;
      void loadList();
    },
    detail(id: string) {
      if (stopped) return;
      navigate = true;
      void loadDetail(id);
    },
  };

  async function loadList() {
    renderCatalogView(root, { state: 'loading', view: 'list' }, actions, navigate);
    const result = await client.list();
    if (stopped) return;
    if (result.state === 'ready') {
      renderCatalogView(
        root,
        result.data.length === 0 ? { state: 'empty' } : { state: 'list', models: result.data },
        actions,
        navigate,
      );
    } else if (result.state !== 'cancelled') {
      renderCatalogView(
        root,
        { state: result.state },
        { ...actions, retry: actions.list },
        navigate,
      );
    }
    navigate = false;
  }

  async function loadDetail(id: string) {
    renderCatalogView(root, { state: 'loading', view: 'detail' }, actions, navigate);
    const result = await client.detail(id);
    if (stopped) return;
    if (result.state === 'ready') {
      renderCatalogView(root, { state: 'detail', model: result.data }, actions, navigate);
    } else if (result.state !== 'cancelled') {
      renderCatalogView(
        root,
        { state: result.state },
        { ...actions, retry: () => actions.detail(id) },
        navigate,
      );
    }
    navigate = false;
  }

  void loadList();

  return Object.freeze({
    dispose() {
      stopped = true;
      client.invalidate();
      renderCatalogView(root, { state: 'disposed' }, actions);
    },
  });
}

/** Explicit approved-caller integration, not an authentication boundary.
 * Caller MUST dispose on logout, known expiry or identity change. Navigation
 * aborts pending work; it cannot establish mutation outcomes or revoke tokens.
 */
export function mountManagementOperations(
  root: CatalogElement,
  request: CatalogRequest,
  createDownload: () => HistoryDownload,
  options: ManagementOperationsOptions = {},
) {
  let stopped = false;
  let epoch = 0;
  let child: { dispose(): void } | undefined;
  let history: ReturnType<typeof mountHistoryWorkspace> | undefined;
  const element = (tag: string, label?: string, className?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (label !== undefined) node.textContent = label;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  function clear() {
    const previous = child;
    child = undefined;
    history = undefined;
    previous?.dispose();
    root.replaceChildren();
  }
  function terminate(state: 'unauthenticated' | 'denied') {
    if (stopped) return;
    const context = history?.isAuditSelected() ? 'Audit' : undefined;
    stopped = true;
    ++epoch;
    clear();
    mountManagementBoundaryView(root, state, context);
  }
  function navigate(kind: ManagementOperationsView, principalId?: string) {
    if (stopped) return;
    const current = ++epoch;
    clear();
    if (stopped || epoch !== current) return;
    const active = () => !stopped && epoch === current;
    const guarded: CatalogRequest = async (path, init) => {
      if (!active() || init.signal?.aborted) throw new Error('Management operations stopped');
      const response = await request(path, init);
      if (
        active() &&
        !init.signal?.aborted &&
        (response.status === 401 || response.status === 403)
      ) {
        terminate(response.status === 401 ? 'unauthenticated' : 'denied');
      }
      return response;
    };
    // Overview handles 403 per-card without locking unrelated authorized tabs,
    // while 401 still fails closed immediately across the complete shell.
    const overviewRequest: CatalogRequest = async (path, init) => {
      if (!active() || init.signal?.aborted) throw new Error('Management operations stopped');
      const response = await request(path, init);
      if (active() && !init.signal?.aborted && response.status === 401) {
        terminate('unauthenticated');
      }
      return response;
    };

    const shell = element('section', undefined, 'og-ops-shell');
    shell.setAttribute('aria-label', 'Management operations');

    if (options.preview) {
      const bar = element('div', undefined, 'og-preview-bar');
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'Synthetic preview notice');
      const inner = element('div', undefined, 'og-preview-bar-inner');
      const textNode = element('p', undefined, 'og-preview-bar-text');
      textNode.append(
        element('span', options.preview.title, 'og-preview-bar-title'),
        element('span', options.preview.description),
      );
      inner.append(textNode);
      bar.append(inner);
      shell.append(bar);
    }

    const topbar = element('header', undefined, 'og-topbar');
    const topbarInner = element('div', undefined, 'og-topbar-inner');
    const topbarRow = element('div', undefined, 'og-topbar-row');
    const brand = element('div', undefined, 'og-brand');
    const mark = element('img', undefined, 'og-brand-mark');
    mark.setAttribute('src', '/favicon.svg');
    mark.setAttribute('alt', '');
    const titleGroup = element('div');
    titleGroup.append(
      element('p', 'IAMRouter', 'og-ops-title'),
      element('p', 'Management operations', 'og-ops-subtitle'),
    );
    brand.append(mark, titleGroup);
    topbarRow.append(brand);
    if (options.preview?.principalLabel) {
      topbarRow.append(
        element('span', options.preview.principalLabel, 'og-badge og-badge-neutral'),
      );
    }

    const navigation = element('nav', undefined, 'og-ops-nav');
    navigation.setAttribute('aria-label', 'Management operations');
    for (const [target, label] of [
      ['overview', 'Overview'],
      ['models', 'Models'],
      ['history', 'History'],
      ['tokens', 'Proxy tokens'],
      ['account', 'Account'],
      ['routing', 'Routing configuration'],
    ] as const) {
      const button = element('button', label, 'og-ops-nav-button');
      button.setAttribute('type', 'button');
      button.setAttribute('aria-pressed', String(kind === target));
      if (kind === target) button.setAttribute('aria-current', 'page');
      button.addEventListener('click', () => {
        if (active()) navigate(target);
      });
      navigation.append(button);
    }
    topbarInner.append(topbarRow, navigation);
    topbar.append(topbarInner);

    const pageWrap = element('div', undefined, 'og-page-wrap');
    const content = element('div', undefined, 'og-ops-content');
    const notice = element(
      'p',
      'Switching screens clears displayed tokens and cancels local requests. A pending mutation may still complete; verify its outcome before resubmitting. Clearing does not revoke tokens.',
      'og-ops-notice',
    );
    pageWrap.append(content, notice);
    shell.append(topbar, pageWrap);
    root.replaceChildren(shell);

    let mounted: { dispose(): void };
    if (kind === 'overview') {
      mounted = mountOverviewPanel(
        content,
        overviewRequest,
        (target) => {
          if (active()) navigate(target);
        },
        () => {
          if (active()) terminate('unauthenticated');
        },
      );
    } else if (kind === 'models') {
      mounted = mountIntegratedModelsPanel(content, guarded);
    } else if (kind === 'history') {
      let download: HistoryDownload;
      try {
        download = createDownload();
      } catch {
        if (active()) {
          const card = element('section', undefined, 'og-card');
          const status = element(
            'p',
            'History unavailable. Try again.',
            'og-banner og-banner-danger',
          );
          status.setAttribute('role', 'alert');
          const retry = element('button', 'Retry history', 'og-btn-primary');
          retry.setAttribute('type', 'button');
          retry.addEventListener('click', () => {
            if (active()) navigate('history');
          });
          const actions = element('div', undefined, 'og-action-row');
          actions.append(retry);
          card.append(status, actions);
          content.replaceChildren(card);
        }
        return;
      }
      if (!active()) {
        try {
          download.dispose();
        } catch {
          /* Teardown must not expose adapter diagnostics. */
        }
        return;
      }
      const workspace = mountHistoryWorkspace(content, guarded, download, principalId);
      if (active()) history = workspace;
      mounted = workspace;
    } else if (kind === 'routing') {
      const routingHeader = element('div', undefined, 'og-page-header');
      const copy = element('div', undefined, 'og-page-header-copy');
      copy.append(
        element('h1', 'Routing configuration', 'og-page-title'),
        element(
          'p',
          'Inspect saved immutable revisions, create approved replacement revisions, and confirm CAS publication or rollback.',
          'og-page-desc',
        ),
      );
      routingHeader.append(copy);
      const panelHost = element('div');
      content.replaceChildren(routingHeader, panelHost);
      mounted = mountOwnedConfigurationPanel(panelHost, guarded);
    } else if (kind === 'account') {
      mounted = mountCurrentPrincipalPanel(
        content,
        guarded,
        (id) => {
          if (active()) navigate('tokens', id);
        },
        (id) => {
          if (active()) navigate('history', id);
        },
      );
    } else {
      mounted = mountTokenManagementPanel(content, guarded, principalId);
    }
    if (active()) child = mounted;
    else mounted.dispose();
  }
  navigate(options.initialView ?? 'history');
  return Object.freeze({
    isAuditSelected: () => history?.isAuditSelected() ?? false,
    dispose() {
      stopped = true;
      ++epoch;
      clear();
    },
  });
}
