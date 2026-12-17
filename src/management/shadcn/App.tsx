import { Cpu, History, KeyRound, LayoutDashboard, Route, Shield, User } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogRequest } from '../catalog-client.ts';
import { IamRouterIcon } from './components/IamRouterIcon.tsx';
import { Badge } from './components/ui/badge.tsx';
import { cn } from './lib/utils.ts';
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

const NAV_ITEMS: readonly {
  readonly id: ShadcnNavView;
  readonly label: string;
  readonly icon: typeof LayoutDashboard;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'models', label: 'Models', icon: Cpu },
  { id: 'history', label: 'History', icon: History },
  { id: 'tokens', label: 'Proxy tokens', icon: KeyRound },
  { id: 'iam', label: 'IAM', icon: Shield },
  { id: 'account', label: 'Account', icon: User },
  { id: 'routing', label: 'Routing configuration', icon: Route },
];

export function ManagementShadcnApp({
  request,
  initialView = 'overview',
  preview,
}: ManagementShadcnAppProps) {
  const [view, setView] = useState<ShadcnNavView>(initialView);
  const [unauthenticated, setUnauthenticated] = useState(false);
  const [scopedPrincipal, setScopedPrincipal] = useState('');
  // Default fail-closed until /management/auth/session confirms admin/IAM read permissions.
  const [isAdmin, setIsAdmin] = useState<boolean>(false);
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
          permissions?: { isAdmin?: boolean; iamRead?: boolean; iamWrite?: boolean };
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
          setIsAdmin(Boolean(data.permissions.isAdmin || data.permissions.iamRead));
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

  const visibleNavItems = isAdmin
    ? NAV_ITEMS
    : NAV_ITEMS.filter((item) => item.id !== 'iam' && item.id !== 'routing');

  const handleUnauthenticated = useCallback(() => {
    setUnauthenticated(true);
  }, []);

  if (unauthenticated) {
    return <BoundaryCard kind="unauthenticated" />;
  }

  return (
    <div className="flex min-h-screen w-full flex-col bg-background text-foreground">
      {preview ? (
        <section
          aria-label="Preview environment notice"
          className="w-full border-b border-amber-300 bg-amber-50 text-amber-950"
        >
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-1.5 px-3.5 py-1.5 text-[11px] leading-snug sm:px-6 sm:py-2 sm:text-xs">
            <p className="m-0">
              <strong className="mr-1.5 font-bold tracking-wide sm:mr-2">{preview.title}</strong>
              <span>{preview.description}</span>
            </p>
          </div>
        </section>
      ) : null}

      <header className="sticky top-0 z-30 w-full border-b border-border bg-card/95 backdrop-blur-xs">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-3.5 pt-2.5 pb-2 md:min-h-14 md:flex-row md:items-center md:justify-between md:gap-3 md:px-6 md:py-0">
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <IamRouterIcon size={26} className="shrink-0" />
              <div className="leading-tight min-w-0">
                <p className="m-0 text-sm font-bold tracking-tight text-foreground truncate">
                  IAMRouter
                </p>
                <p className="m-0 hidden text-xs text-muted-foreground sm:block">
                  Management console · shadcn/ui
                </p>
              </div>
            </div>
            {preview?.principalLabel ? (
              <Badge variant="secondary" className="max-w-40 truncate font-mono text-xs shrink-0">
                {preview.principalLabel}
              </Badge>
            ) : null}
          </div>

          <nav
            aria-label="Management operations"
            className="og-no-scrollbar -mx-3.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-3.5 md:mx-0 md:overflow-visible md:px-0 md:gap-1"
          >
            {visibleNavItems.map((item) => {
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
                    'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium transition-colors min-h-11 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:text-sm md:min-h-9 md:rounded-none md:border-x-0 md:border-t-0 md:border-b-2 md:px-2.5 md:py-3.5',
                    active
                      ? 'border border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground focus-visible:bg-primary/90 focus-visible:text-primary-foreground md:border-b-foreground md:bg-transparent md:text-foreground md:hover:bg-transparent md:hover:text-foreground md:focus-visible:bg-transparent md:focus-visible:text-foreground font-semibold'
                      : 'border border-border bg-muted/70 text-foreground/80 hover:bg-accent hover:text-accent-foreground md:border-b-transparent md:bg-transparent md:text-muted-foreground md:hover:bg-transparent md:hover:text-foreground',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-3.5 py-4 sm:gap-6 sm:px-6 sm:py-6 md:py-7">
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

        <footer className="mt-auto rounded-lg border border-border bg-muted/60 px-4 py-3 text-xs text-muted-foreground">
          Switching screens clears displayed tokens and cancels local requests. A pending mutation
          may still complete; verify its outcome before resubmitting. Clearing does not revoke
          tokens.
        </footer>
      </div>
    </div>
  );
}
