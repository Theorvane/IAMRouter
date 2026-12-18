import {
  ChevronsUpDown,
  Cpu,
  History,
  KeyRound,
  LayoutDashboard,
  Route,
  Shield,
  User,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogRequest } from '../catalog-client.ts';
import { IamRouterIcon } from './components/IamRouterIcon.tsx';
import { Badge } from './ds/badge.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from './ds/dropdown-menu.tsx';
import { SideNav } from './ds/navigation.tsx';
import { Tooltip, TooltipProvider } from './ds/tooltip.tsx';
import { canViewShadcnNavItem } from './lib/iam-builder.ts';
import { AccountView } from './views/AccountView.tsx';
import { BoundaryCard } from './views/BoundaryCard.tsx';
import { HistoryView } from './views/HistoryView.tsx';
import { IamView } from './views/IamView.tsx';
import { ModelsView } from './views/ModelsView.tsx';
import { OverviewView, type ShadcnNavView } from './views/OverviewView.tsx';
import { RoutingView } from './views/RoutingView.tsx';
import { TokensView } from './views/TokensView.tsx';

export interface ShadcnPreviewBanner {
  readonly title: string;
  readonly description: string;
  readonly principalLabel?: string;
}

export interface ManagementShadcnAppProps {
  readonly request: CatalogRequest;
  readonly initialView?: ShadcnNavView;
  readonly preview?: ShadcnPreviewBanner;
}

const NAV_GROUPS: readonly {
  readonly heading: string;
  readonly items: readonly {
    readonly id: ShadcnNavView;
    readonly label: string;
    readonly route: string;
    readonly icon: typeof LayoutDashboard;
  }[];
}[] = [
  {
    heading: 'Overview',
    items: [{ id: 'overview', label: 'Overview', route: '/overview', icon: LayoutDashboard }],
  },
  {
    heading: 'Routing & Models',
    items: [
      { id: 'models', label: 'Models', route: '/models', icon: Cpu },
      { id: 'routing', label: 'Routing', route: '/routing', icon: Route },
    ],
  },
  {
    heading: 'Observability',
    items: [{ id: 'history', label: 'Analytics & Logs', route: '/analytics', icon: History }],
  },
  {
    heading: 'Access',
    items: [
      { id: 'iam', label: 'IAM', route: '/iam', icon: Shield },
      { id: 'tokens', label: 'Proxy Tokens', route: '/proxy-tokens', icon: KeyRound },
      { id: 'account', label: 'Account', route: '/account', icon: User },
    ],
  },
];

export function ManagementShadcnApp({
  request,
  initialView = 'overview',
  preview,
}: ManagementShadcnAppProps) {
  const [view, setView] = useState<ShadcnNavView>(initialView);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [scopedPrincipal, setScopedPrincipal] = useState('');
  // Default fail-closed until /management/auth/session confirms permissions.
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
  const [iamRead, setIamRead] = useState<boolean>(false);
  const [routingRead, setRoutingRead] = useState<boolean>(false);
  const [canWriteIam, setCanWriteIam] = useState<boolean>(false);
  const [currentPrincipalId, setCurrentPrincipalId] = useState<string>('');
  const [authMethod, setAuthMethod] = useState<'standard' | 'sso' | undefined>(undefined);
  const [accountSessionsEnabled, setAccountSessionsEnabled] = useState<boolean>(false);
  const [passwordChangeEnabled, setPasswordChangeEnabled] = useState<boolean>(false);
  const csrfRef = useRef<string>('');

  const handleSessionRotated = useCallback((nextCsrf: string) => {
    if (nextCsrf) csrfRef.current = nextCsrf;
  }, []);

  const sessionRequest = useCallback<CatalogRequest>(
    (path, init) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method !== 'POST' || !csrfRef.current) {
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
          };
          permissions?: {
            isAdmin?: boolean;
            iamRead?: boolean;
            iamWrite?: boolean;
            routingRead?: boolean;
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
        }
        if (data.permissions) {
          setIsAdmin(Boolean(data.permissions.isAdmin));
          setIamRead(Boolean(data.permissions.iamRead));
          setRoutingRead(Boolean(data.permissions.routingRead));
          setCanWriteIam(
            Boolean(
              data.capabilities?.iamWrites &&
                (data.permissions.isAdmin || data.permissions.iamWrite),
            ),
          );
        }
      })
      .catch(() => {});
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
  const currentMeta = flatNav.find((item) => item.id === view) ?? flatNav[0];

  const handleUnauthenticated = useCallback(() => {
    setUnauthenticated(true);
  }, []);

  if (unauthenticated) {
    return <BoundaryCard kind="unauthenticated" />;
  }

  return (
    <TooltipProvider>
      <div className="flex min-h-screen w-full flex-col bg-surface text-ink">
        {preview ? (
          <section
            aria-label="Preview environment notice"
            className="w-full border-b border-warning/30 bg-warning-soft text-warning"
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
          <aside className="w-full border-b border-line bg-rail px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col md:border-r md:border-b-0 md:px-2.5 md:py-3.5">
            <div className="flex items-center justify-between gap-2 pb-2.5 md:border-b md:px-2 md:pb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <IamRouterIcon size={26} className="shrink-0" />
                <div className="leading-tight min-w-0">
                  <p className="m-0 text-[15px] font-bold tracking-tight text-ink truncate">
                    IAMRouter
                  </p>
                  <p className="m-0 hidden text-[11px] text-brand md:block">Management console</p>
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
              label="Management operations"
              groups={visibleGroups}
              current={view}
              onSelect={(id, element) => {
                setView(id);
                element.scrollIntoView({ behavior: 'instant', inline: 'center', block: 'nearest' });
              }}
            />

            <div className="hidden border-t border-line px-1 pt-3 md:block">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex w-full min-w-0 items-center gap-2 px-1 py-1 text-left outline-none hover:bg-brand-soft focus-visible:shadow-[var(--ds-shadow-focus)]"
                    aria-label="Session menu"
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand text-xs font-semibold text-ink-inverse">
                      {(preview?.principalLabel ?? (isAdmin ? 'A' : 'U')).slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate font-mono text-xs font-semibold text-ink">
                        {preview?.principalLabel ?? 'Active session'}
                      </span>
                      <span className="block text-[11px] text-ink-muted">
                        {isAdmin ? 'Administrator' : 'Member'}
                      </span>
                    </span>
                    <ChevronsUpDown
                      className="size-4 shrink-0 text-ink-subtle"
                      aria-hidden="true"
                    />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" className="w-52">
                  <DropdownMenuLabel>
                    {isAdmin ? 'Administrator' : 'Member'} session
                  </DropdownMenuLabel>
                  {(
                    [
                      { id: 'account', label: 'Account & sessions', icon: User },
                      { id: 'tokens', label: 'Proxy tokens', icon: KeyRound },
                      { id: 'history', label: 'Analytics & logs', icon: History },
                    ] as const
                  )
                    .filter((item) => isVisible(item.id))
                    .map((item) => (
                      <DropdownMenuItem key={item.id} onSelect={() => setView(item.id)}>
                        <item.icon aria-hidden="true" />
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </aside>

          {/* Main Workspace */}
          <div className="flex min-w-0 flex-1 flex-col bg-sunken">
            <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur-xs sm:px-6">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="text-sm font-medium text-muted-foreground">
                  {currentMeta?.label ?? 'Overview'}
                </span>
                {currentMeta ? (
                  <Tooltip content="Stable deep-link path for this screen">
                    <Badge
                      variant="brand"
                      className="font-mono text-[11px] font-medium"
                      tabIndex={0}
                    >
                      /management{currentMeta.route}
                    </Badge>
                  </Tooltip>
                ) : null}
              </div>
              <Tooltip
                side="bottom"
                content={
                  isAdmin
                    ? 'IAM policy grants administrative read access on this session.'
                    : 'Member view: screens follow your IAM permissions.'
                }
              >
                <Badge variant="outline" className="gap-1.5 px-2.5 py-1" tabIndex={0}>
                  <span className="rounded-full size-2 bg-success" aria-hidden="true" />
                  {isAdmin ? 'Admin console' : 'Member console'}
                </Badge>
              </Tooltip>
            </header>

            <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-6 sm:gap-8 sm:px-6 sm:py-8">
              {view === 'overview' ? (
                <OverviewView
                  request={request}
                  onNavigate={setView}
                  onUnauthenticated={handleUnauthenticated}
                />
              ) : view === 'models' ? (
                <ModelsView request={request} onUnauthenticated={handleUnauthenticated} />
              ) : view === 'routing' ? (
                <RoutingView request={request} onUnauthenticated={handleUnauthenticated} />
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

              <footer className="rounded-lg mt-auto border border-line bg-rail px-4 py-2.5 text-xs text-ink-muted">
                Switching screens clears displayed tokens and cancels local requests. A pending
                mutation may still complete; verify its outcome before resubmitting. Clearing does
                not revoke tokens.
              </footer>
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}
