import {
  Cpu,
  FlaskConical,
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
import { Badge } from './components/ui/badge.tsx';
import { canViewShadcnNavItem } from './lib/iam-builder.ts';
import { cn } from './lib/utils.ts';
import { AccountView } from './views/AccountView.tsx';
import { BoundaryCard } from './views/BoundaryCard.tsx';
import { HistoryView } from './views/HistoryView.tsx';
import { IamView } from './views/IamView.tsx';
import { ModelsView } from './views/ModelsView.tsx';
import { OverviewView, type ShadcnNavView } from './views/OverviewView.tsx';
import { type PlaygroundDraftRoute, PlaygroundView } from './views/PlaygroundView.tsx';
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
      { id: 'playground', label: 'Playground', route: '/playground', icon: FlaskConical },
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
  const [canWriteRouting, setCanWriteRouting] = useState<boolean>(false);
  const [canWriteIam, setCanWriteIam] = useState<boolean>(false);
  const [playgroundDraft, setPlaygroundDraft] = useState<PlaygroundDraftRoute | null>(null);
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
            routingWrites?: boolean;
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
        }
        if (data.permissions) {
          setIsAdmin(Boolean(data.permissions.isAdmin));
          setIamRead(Boolean(data.permissions.iamRead));
          setRoutingRead(Boolean(data.permissions.routingRead));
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
    csrfRef.current = '';
    setPlaygroundDraft(null);
    setCanWriteRouting(false);
    setCanWriteIam(false);
    setIsAdmin(false);
    setIamRead(false);
    setRoutingRead(false);
    setCurrentPrincipalId('');
    setAuthMethod(undefined);
    setAccountSessionsEnabled(false);
    setPasswordChangeEnabled(false);
    setScopedPrincipal('');
  }, []);

  if (unauthenticated) {
    return <BoundaryCard kind="unauthenticated" />;
  }

  return (
    <div className="flex min-h-screen w-full flex-col bg-white text-[#16181d]">
      {preview ? (
        <section
          aria-label="Preview environment notice"
          className="w-full border-b border-amber-300 bg-amber-50 text-amber-950"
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
        <aside className="w-full border-b border-[#e5e7ed] bg-[#fafbfc] px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:shrink-0 md:flex-col md:border-r md:border-b-0 md:px-2.5 md:py-3.5">
          <div className="flex items-center justify-between gap-2 pb-2.5 md:border-b md:border-[#edeff3] md:px-2 md:pb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <IamRouterIcon size={26} className="shrink-0" />
              <div className="leading-tight min-w-0">
                <p className="m-0 text-[15px] font-bold tracking-tight text-[#16181d] truncate">
                  IAMRouter
                </p>
                <p className="m-0 hidden text-[11px] text-[#5f6776] md:block">Management console</p>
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

          <nav
            aria-label="Management operations"
            className="og-no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto pt-1 md:flex-1 md:flex-col md:items-stretch md:gap-0.5 md:overflow-y-auto md:pt-2"
          >
            {visibleGroups.map((group) => (
              <div key={group.heading} className="contents md:block md:mb-2">
                <p className="hidden px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider uppercase text-[#5f6776] md:block">
                  {group.heading}
                </p>
                {group.items.map((item) => {
                  const active = view === item.id;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={(e) => {
                        setView(item.id);
                        e.currentTarget.scrollIntoView({
                          behavior: 'instant',
                          inline: 'center',
                          block: 'nearest',
                        });
                      }}
                      className={cn(
                        'inline-flex shrink-0 items-center gap-2 rounded-[7px] px-2.5 py-1.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#2457c5] md:w-full',
                        active
                          ? 'bg-[#e9edf6] font-semibold text-[#16181d]'
                          : 'text-[#363b46] hover:bg-[#eff1f5] hover:text-[#16181d]',
                      )}
                    >
                      <Icon
                        className={cn(
                          'size-4 shrink-0',
                          active ? 'text-[#2457c5]' : 'text-[#757d8c]',
                        )}
                        aria-hidden="true"
                      />
                      <span className="whitespace-nowrap">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="hidden border-t border-[#e5e7ed] pt-3 px-2 md:flex md:items-center md:justify-between md:gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[#27304a] text-xs font-semibold text-white">
                {(preview?.principalLabel ?? (isAdmin ? 'A' : 'U')).slice(0, 1).toUpperCase()}
              </span>
              <div className="min-w-0 leading-tight">
                <p className="m-0 truncate font-mono text-xs font-semibold text-[#16181d]">
                  {preview?.principalLabel ?? 'Active session'}
                </p>
                <p className="m-0 text-[11px] text-[#5f6776]">
                  {isAdmin ? 'Administrator' : 'Member'}
                </p>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Workspace */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-[#e5e7ed] bg-white/95 px-4 py-2.5 backdrop-blur-xs sm:px-6">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="text-[15px] font-semibold tracking-tight text-[#16181d]">
                {currentMeta?.label ?? 'Overview'}
              </span>
              {currentMeta ? (
                <span className="rounded-md border border-[#e5e7ed] bg-[#f7f8fa] px-2 py-0.5 font-mono text-[11px] text-[#5f6776]">
                  /management{currentMeta.route}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-[#e5e7ed] bg-white px-2.5 py-1 text-xs font-semibold text-[#16181d]">
                <span className="size-2 rounded-full bg-[#1c8a4b]" aria-hidden="true" />
                {isAdmin ? 'Admin console' : 'Member console'}
              </span>
            </div>
          </header>

          <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-5 sm:px-6 sm:py-6">
            {view === 'overview' ? (
              <OverviewView
                request={request}
                onNavigate={setView}
                onUnauthenticated={handleUnauthenticated}
              />
            ) : view === 'models' ? (
              <ModelsView request={request} onUnauthenticated={handleUnauthenticated} />
            ) : view === 'routing' ? (
              <RoutingView
                request={sessionRequest}
                canWrite={canWriteRouting}
                onOpenPlayground={(draft) => {
                  setPlaygroundDraft(draft);
                  setView('playground');
                }}
                onUnauthenticated={handleUnauthenticated}
              />
            ) : view === 'playground' ? (
              <PlaygroundView
                request={sessionRequest}
                initialDraftRoute={playgroundDraft}
                onUnauthenticated={handleUnauthenticated}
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

            <footer className="mt-auto rounded-lg border border-[#e5e7ed] bg-[#fafbfc] px-4 py-2.5 text-xs text-[#5f6776]">
              Switching screens clears displayed tokens and cancels local requests. A pending
              mutation may still complete; verify its outcome before resubmitting. Clearing does not
              revoke tokens.
            </footer>
          </div>
        </div>
      </div>
    </div>
  );
}
