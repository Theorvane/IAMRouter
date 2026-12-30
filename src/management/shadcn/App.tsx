import {
  ChevronsUpDown,
  Cpu,
  FlaskConical,
  History,
  KeyRound,
  LayoutDashboard,
  Plug,
  Route,
  Settings,
  Shield,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CatalogRequest } from '../catalog-client.ts';
import type { I18nController, Locale, TranslationKey } from '../i18n/index.ts';
import type { AccountIssue } from '../model-router-panel.ts';
import { createPlaygroundSession } from '../playground-panel.ts';
import type { ThemeController, ThemePreference } from '../theme/index.ts';
import { IamRouterIcon } from './components/IamRouterIcon.tsx';
import {
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  SideNav,
  TooltipProvider,
} from './ds/index.ts';
import { canViewShadcnNavItem } from './lib/iam-builder.ts';
import { PreferencesProvider, useI18n } from './lib/preferences.tsx';
import { AccountView } from './views/AccountView.tsx';
import { BoundaryCard } from './views/BoundaryCard.tsx';
import { HistoryView } from './views/HistoryView.tsx';
import { IamView } from './views/IamView.tsx';
import { ModelsView } from './views/ModelsView.tsx';
import { OverviewView, type ShadcnNavView } from './views/OverviewView.tsx';
import { PlaygroundView } from './views/PlaygroundView.tsx';
import { ProvidersView } from './views/ProvidersView.tsx';
import { RoutingView } from './views/RoutingView.tsx';
import { SelfServicePanel } from './views/SelfServicePanel.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { TokensView } from './views/TokensView.tsx';

export interface ShadcnPreviewBanner {
  readonly title: string;
  readonly description: string;
  readonly principalLabel?: string;
}

export interface ManagementShadcnAppProps {
  readonly request: CatalogRequest;
  readonly initialView?: ShadcnNavView | undefined;
  readonly preview?: ShadcnPreviewBanner | undefined;
  readonly initialLocale?: Locale | undefined;
  readonly initialTheme?: ThemePreference | undefined;
  readonly i18n?: I18nController | undefined;
  readonly theme?: ThemeController | undefined;
}

const NAV_GROUPS: readonly {
  readonly headingKey: TranslationKey;
  readonly items: readonly {
    readonly id: ShadcnNavView;
    readonly labelKey: TranslationKey;
    readonly route: string;
    readonly icon: typeof LayoutDashboard;
  }[];
}[] = [
  {
    headingKey: 'nav.group.overview',
    items: [
      { id: 'overview', labelKey: 'nav.overview.label', route: '/overview', icon: LayoutDashboard },
    ],
  },
  {
    headingKey: 'nav.group.routingModels',
    items: [
      { id: 'models', labelKey: 'nav.models.label', route: '/models', icon: Cpu },
      { id: 'routing', labelKey: 'nav.routing.shortLabel', route: '/routing', icon: Route },
      {
        id: 'playground',
        labelKey: 'nav.playground.label',
        route: '/playground',
        icon: FlaskConical,
      },
      {
        id: 'providers',
        labelKey: 'nav.providers.label',
        route: '/providers',
        icon: Plug,
      },
    ],
  },
  {
    headingKey: 'nav.group.observability',
    items: [{ id: 'history', labelKey: 'nav.history.label', route: '/analytics', icon: History }],
  },
  {
    headingKey: 'nav.group.access',
    items: [
      { id: 'iam', labelKey: 'nav.iam.label', route: '/iam', icon: Shield },
      { id: 'tokens', labelKey: 'nav.tokens.label', route: '/proxy-tokens', icon: KeyRound },
      { id: 'account', labelKey: 'nav.account.label', route: '/account', icon: User },
      { id: 'settings', labelKey: 'nav.settings.label', route: '/settings', icon: Settings },
    ],
  },
];

function ManagementShadcnShell({
  request,
  initialView = 'overview',
  preview,
}: Pick<ManagementShadcnAppProps, 'request' | 'initialView' | 'preview'>) {
  const { t, locale } = useI18n();
  const [view, setView] = useState<ShadcnNavView>(initialView);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [eraseFailed, setEraseFailed] = useState(false);
  const [scopedPrincipal, setScopedPrincipal] = useState('');
  const [accountIssues, setAccountIssues] = useState<readonly AccountIssue[] | undefined>(
    undefined,
  );
  // Default fail-closed until /management/auth/session confirms permissions.
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [iamRead, setIamRead] = useState<boolean>(false);
  const [routingRead, setRoutingRead] = useState<boolean>(false);
  const [sessionResolved, setSessionResolved] = useState(false);
  const [routingWrite, setRoutingWrite] = useState<boolean>(false);
  const [canWriteRouting, setCanWriteRouting] = useState<boolean>(false);
  const [canWriteIam, setCanWriteIam] = useState<boolean>(false);
  const [routingAlias, setRoutingAlias] = useState<string>();
  const [currentPrincipalId, setCurrentPrincipalId] = useState<string>('');
  const playgroundSession = useMemo(
    () =>
      createPlaygroundSession(
        currentPrincipalId,
        {
          get: (key) => localStorage.getItem(key),
          set: (key, value) => {
            try {
              localStorage.setItem(key, value);
            } catch {}
          },
          remove: (key) => {
            try {
              localStorage.removeItem(key);
            } catch {}
          },
        },
        typeof window !== 'undefined' ? window.location.origin : '',
      ),
    [currentPrincipalId],
  );
  const [authMethod, setAuthMethod] = useState<'standard' | 'sso' | undefined>(undefined);
  const [accountSessionsEnabled, setAccountSessionsEnabled] = useState<boolean>(false);
  const [passwordChangeEnabled, setPasswordChangeEnabled] = useState<boolean>(false);
  const [providerAccountsEnabled, setProviderAccountsEnabled] = useState<boolean>(false);
  const [selfServiceEnabled, setSelfServiceEnabled] = useState(false);
  const [livePlaygroundEnabled, setLivePlaygroundEnabled] = useState(false);
  const [jevChoiceEnabled, setJevChoiceEnabled] = useState<boolean>(false);
  const [jevConfigWritesEnabled, setJevConfigWritesEnabled] = useState<boolean>(false);
  const [jevChoiceOrigin, setJevChoiceOrigin] = useState<string | undefined>(undefined);
  const csrfRef = useRef<string>('');
  const handleAccountIssues = useCallback((issues: readonly AccountIssue[]) => {
    setAccountIssues(issues);
  }, []);
  const clearAccountIssues = useCallback(() => {
    setAccountIssues(undefined);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: locale, principal, and permission changes discard the scoped snapshot.
  useEffect(() => {
    setAccountIssues(undefined);
  }, [locale, routingRead, routingWrite, selfServiceEnabled, currentPrincipalId]);

  const handleSessionRotated = useCallback((nextCsrf: string) => {
    if (nextCsrf) csrfRef.current = nextCsrf;
  }, []);

  const sessionRequest = useCallback<CatalogRequest>(
    (path, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if ((method !== 'POST' && method !== 'PUT' && method !== 'DELETE') || !csrfRef.current) {
        return request(path, init);
      }
      const headers = new Headers(init?.headers);
      if (!headers.has('x-csrf-token')) headers.set('x-csrf-token', csrfRef.current);
      if (!headers.has('x-iamrouter-management')) headers.set('x-iamrouter-management', '1');
      if (!headers.has('accept')) headers.set('accept', 'application/json');
      return request(path, { ...init, headers });
    },
    [request],
  );

  useEffect(() => {
    let active = true;
    setSessionResolved(false);
    void request('/management/auth/session', { cache: 'no-store' })
      .then(async (res) => {
        if (!active || !res.ok) return;
        const data = (await res.json()) as {
          principalId?: string;
          csrf?: string;
          authMethod?: 'standard' | 'sso';
          capabilities?: {
            accountSessions?: boolean;
            passwordChange?: boolean;
            iamWrites?: boolean;
            routingWrites?: boolean;
            providerAccounts?: boolean;
            selfServiceModels?: boolean;
            livePlayground?: boolean;
            jevChoice?: boolean;
            jevConfigWrites?: boolean;
          };
          jevChoice?: {
            configured?: boolean;
            origin?: string;
          };
          permissions?: {
            isAdmin?: boolean;
            iamRead?: boolean;
            iamWrite?: boolean;
            routingRead?: boolean;
            routingWrite?: boolean;
          };
        };
        if (!active) return;
        if (typeof data.principalId === 'string') setCurrentPrincipalId(data.principalId);
        if (typeof data.csrf === 'string') csrfRef.current = data.csrf;
        if (data.authMethod === 'sso' || data.authMethod === 'standard') {
          setAuthMethod(data.authMethod);
        }
        if (data.capabilities) {
          setAccountSessionsEnabled(Boolean(data.capabilities.accountSessions));
          setPasswordChangeEnabled(Boolean(data.capabilities.passwordChange));
          setProviderAccountsEnabled(Boolean(data.capabilities.providerAccounts));
          setSelfServiceEnabled(data.capabilities.selfServiceModels === true);
          setLivePlaygroundEnabled(data.capabilities.livePlayground === true);
          setJevChoiceEnabled(Boolean(data.capabilities.jevChoice));
          setJevConfigWritesEnabled(Boolean(data.capabilities.jevConfigWrites));
        }
        setJevChoiceOrigin(
          typeof data.jevChoice?.origin === 'string' ? data.jevChoice.origin : undefined,
        );
        if (data.permissions) {
          setIsAdmin(Boolean(data.permissions.isAdmin));
          setIamRead(Boolean(data.permissions.iamRead));
          setRoutingRead(Boolean(data.permissions.routingRead));
          setRoutingWrite(Boolean(data.permissions.routingWrite));
          setCanWriteRouting(
            Boolean(
              data.capabilities?.routingWrites &&
                (data.permissions.isAdmin || data.permissions.routingWrite),
            ),
          );
          setCanWriteIam(
            Boolean(
              data.capabilities?.iamWrites &&
                (data.permissions.isAdmin || data.permissions.iamWrite),
            ),
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setSessionResolved(true);
      });
    return () => {
      active = false;
    };
  }, [request]);

  const isVisible = (id: ShadcnNavView) =>
    canViewShadcnNavItem(id, { isAdmin, iamRead, routingRead });
  const visibleGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((item) => isVisible(item.id)),
  })).filter((g) => g.items.length > 0);
  const flatNav = visibleGroups.flatMap((g) => g.items);

  const handleUnauthenticated = useCallback(() => {
    playgroundSession.clear();
    setEraseFailed(playgroundSession.eraseFailed);
    setUnauthenticated(true);
    csrfRef.current = '';
    setRoutingAlias(undefined);
    setCanWriteRouting(false);
    setCanWriteIam(false);
    setIsAdmin(false);
    setIamRead(false);
    setRoutingRead(false);
    setRoutingWrite(false);
    setCurrentPrincipalId('');
    setAuthMethod(undefined);
    setAccountSessionsEnabled(false);
    setPasswordChangeEnabled(false);
    setProviderAccountsEnabled(false);
    setJevChoiceEnabled(false);
    setJevConfigWritesEnabled(false);
    setJevChoiceOrigin(undefined);
    setScopedPrincipal('');
    setAccountIssues(undefined);
  }, [playgroundSession]);

  if (unauthenticated) {
    return (
      <>
        {eraseFailed && (
          <p role="alert" className="mx-auto mt-6 max-w-md px-4 text-sm text-danger">
            {t('playground.memoryErase')}
          </p>
        )}
        <BoundaryCard kind="unauthenticated" />
      </>
    );
  }

  return (
    <TooltipProvider>
      <div className="flex min-h-screen w-full flex-col bg-background text-foreground">
        {preview ? (
          <section
            aria-label={t('shell.previewAria')}
            className="w-full border-b border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-100"
          >
            <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-1.5 px-4 py-1.5 text-[11px] leading-snug sm:px-6 sm:py-2 sm:text-xs">
              <p className="m-0">
                <strong className="mr-1.5 font-bold tracking-wide sm:mr-2">{preview.title}</strong>
                <span>{preview.description}</span>
              </p>
            </div>
          </section>
        ) : null}

        <div className="flex min-h-screen flex-1 flex-col md:flex-row">
          {/* v4 Sticky Left Sidebar (Desktop) & Horizontal Bar (Mobile) */}
          <aside className="w-full border-b border-border bg-card px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col md:border-r md:border-b-0 md:px-2.5 md:py-3.5">
            <div className="flex items-center justify-between gap-2 pb-2.5 md:border-b md:border-border md:px-2 md:pb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <IamRouterIcon size={26} className="shrink-0" />
                <div className="leading-tight min-w-0">
                  <p className="m-0 text-[15px] font-bold tracking-tight text-foreground truncate">
                    IAMRouter
                  </p>
                  <p className="m-0 hidden text-[11px] text-muted-foreground md:block">
                    {t('shell.consoleSubtitle')}
                  </p>
                </div>
              </div>
              {preview?.principalLabel ? (
                <Badge
                  variant="secondary"
                  className="max-w-36 truncate font-mono text-[11px] md:hidden"
                >
                  {preview.principalLabel}
                </Badge>
              ) : null}
            </div>

            <SideNav
              label={t('shell.navOperationsAria')}
              groups={visibleGroups.map((group) => ({
                heading: t(group.headingKey),
                items: group.items.map((item) => ({
                  id: item.id,
                  label: t(item.labelKey),
                  icon: item.icon,
                })),
              }))}
              current={view}
              onSelect={(id, element) => {
                setView(id);
                element.scrollIntoView({ behavior: 'instant', inline: 'center', block: 'nearest' });
              }}
            />

            <div className="hidden border-t border-border px-1 pt-3 md:block">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    aria-label={t('shell.activeSession')}
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                      {(preview?.principalLabel ?? (isAdmin ? 'A' : 'U')).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate font-mono text-xs font-semibold text-foreground">
                        {preview?.principalLabel ?? t('shell.activeSession')}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        {isAdmin ? t('shell.roleAdmin') : t('shell.roleMember')}
                      </span>
                    </span>
                    <ChevronsUpDown
                      className="size-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="w-52">
                  <DropdownMenuLabel>
                    {isAdmin ? t('shell.roleAdmin') : t('shell.roleMember')}
                  </DropdownMenuLabel>
                  {flatNav
                    .filter(
                      (item) =>
                        item.id === 'account' ||
                        item.id === 'settings' ||
                        item.id === 'tokens' ||
                        item.id === 'history',
                    )
                    .map((item) => (
                      <DropdownMenuItem key={item.id} onSelect={() => setView(item.id)}>
                        <item.icon aria-hidden="true" />
                        {t(item.labelKey)}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </aside>

          {/* Main Workspace */}
          <div className="flex min-w-0 flex-1 flex-col bg-sunken">
            <div
              className={
                view === 'playground'
                  ? 'flex w-full flex-1 flex-col'
                  : 'mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-8'
              }
            >
              {sessionResolved &&
              selfServiceEnabled &&
              routingRead &&
              isVisible(view) &&
              (view === 'models' || view === 'routing') ? (
                <SelfServicePanel
                  mode={view}
                  request={sessionRequest}
                  canWrite={routingWrite}
                  onNavigate={isVisible('routing') ? setView : undefined}
                  onAccountIssues={handleAccountIssues}
                  onUnauthenticated={handleUnauthenticated}
                />
              ) : null}
              {!sessionResolved && !isVisible(view) ? (
                <BoundaryCard kind="loading" />
              ) : !isVisible(view) ? (
                <BoundaryCard kind="denied" />
              ) : view === 'overview' ? (
                <OverviewView
                  request={request}
                  onNavigate={setView}
                  onUnauthenticated={handleUnauthenticated}
                  isAdmin={isAdmin}
                  providerAccountsEnabled={providerAccountsEnabled}
                  jevChoiceEnabled={jevChoiceEnabled}
                  jevChoiceOrigin={jevChoiceOrigin}
                  routingVisible={isVisible('routing')}
                />
              ) : view === 'models' ? (
                <details open={!selfServiceEnabled}>
                  <summary className="cursor-pointer text-sm font-semibold mb-4">
                    {t('models.approvedCatalog')}
                  </summary>
                  <ModelsView
                    request={sessionRequest}
                    canEditRouting={canWriteRouting && routingRead}
                    onEditRoute={(alias) => {
                      setRoutingAlias(alias);
                      setView('routing');
                    }}
                    onUnauthenticated={handleUnauthenticated}
                  />
                </details>
              ) : view === 'routing' ? (
                <details open={!selfServiceEnabled}>
                  <summary className="cursor-pointer text-sm font-semibold mb-4">
                    {t('routing.settings.other')}
                  </summary>
                  <RoutingView
                    onOpenProviders={() => setView('providers')}
                    selectedAlias={routingAlias}
                    request={sessionRequest}
                    canWrite={canWriteRouting}
                    canWriteJev={routingWrite}
                    jevConfigWritable={jevConfigWritesEnabled}
                    jevChoiceEnabled={jevChoiceEnabled}
                    {...(jevChoiceOrigin ? { jevChoiceOrigin } : {})}
                    onJevStatusChanged={(next) => {
                      setJevChoiceEnabled(next.active);
                      setJevChoiceOrigin(next.origin ?? undefined);
                    }}
                    onUnauthenticated={handleUnauthenticated}
                  />
                </details>
              ) : view === 'playground' ? (
                sessionResolved ? (
                  <PlaygroundView
                    request={sessionRequest}
                    session={playgroundSession}
                    canSend={routingWrite}
                    enabled={selfServiceEnabled && livePlaygroundEnabled}
                    canOpen={isVisible}
                    onNavigate={setView}
                    onUnauthenticated={handleUnauthenticated}
                  />
                ) : (
                  <BoundaryCard kind="loading" />
                )
              ) : view === 'providers' ? (
                <ProvidersView
                  request={sessionRequest}
                  providerAccountsEnabled={providerAccountsEnabled}
                  onUnauthenticated={handleUnauthenticated}
                  accountIssues={accountIssues}
                  canOpenModels={
                    sessionResolved && selfServiceEnabled && routingRead && isVisible('models')
                  }
                  onAccountMutation={clearAccountIssues}
                />
              ) : view === 'tokens' ? (
                <TokensView
                  request={request}
                  initialPrincipalId={scopedPrincipal}
                  onUnauthenticated={handleUnauthenticated}
                />
              ) : view === 'history' ? (
                <HistoryView
                  request={request}
                  initialPrincipalId={scopedPrincipal}
                  onUnauthenticated={handleUnauthenticated}
                />
              ) : view === 'iam' ? (
                <IamView
                  request={sessionRequest}
                  canWrite={canWriteIam}
                  currentPrincipalId={currentPrincipalId}
                  onUnauthenticated={handleUnauthenticated}
                />
              ) : view === 'settings' ? (
                <SettingsView />
              ) : (
                <AccountView
                  request={sessionRequest}
                  authMethod={authMethod}
                  accountSessionsEnabled={accountSessionsEnabled}
                  passwordChangeEnabled={passwordChangeEnabled}
                  onSessionRotated={handleSessionRotated}
                  onOpenHistory={(id) => {
                    setScopedPrincipal(id);
                    setView('history');
                  }}
                  onOpenTokens={(id) => {
                    setScopedPrincipal(id);
                    setView('tokens');
                  }}
                  onUnauthenticated={handleUnauthenticated}
                />
              )}

              {view === 'playground' ? null : (
                <footer className="mt-auto rounded-lg border border-border bg-card px-4 py-2.5 text-xs text-muted-foreground">
                  {t('shell.footerNotice')}
                </footer>
              )}
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

export function ManagementShadcnApp({
  request,
  initialView = 'overview',
  preview,
  initialLocale,
  initialTheme,
  i18n,
  theme,
}: ManagementShadcnAppProps) {
  return (
    <PreferencesProvider
      i18n={i18n}
      theme={theme}
      initialLocale={initialLocale}
      initialTheme={initialTheme}
    >
      <ManagementShadcnShell request={request} initialView={initialView} preview={preview} />
    </PreferencesProvider>
  );
}
