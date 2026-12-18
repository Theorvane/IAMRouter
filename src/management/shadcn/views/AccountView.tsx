import {
  History,
  KeyRound,
  Lock,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  User,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import {
  type CurrentPrincipal,
  createCurrentPrincipalClient,
} from '../../current-principal-client.ts';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import { Separator } from '../components/ui/separator.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { BoundaryCard } from './BoundaryCard.tsx';

export interface AccountViewProps {
  readonly request: CatalogRequest;
  readonly authMethod?: 'standard' | 'sso' | undefined;
  readonly accountSessionsEnabled?: boolean;
  readonly passwordChangeEnabled?: boolean;
  readonly onSessionRotated?: (csrf: string) => void;
  readonly onOpenHistory: (principalId: string) => void;
  readonly onOpenTokens: (principalId: string) => void;
  readonly onUnauthenticated: () => void;
}

interface ActiveSessionRow {
  readonly sessionId: string;
  readonly maskedId: string;
  readonly authMethod: 'standard' | 'sso';
  readonly createdAt: number;
  readonly lastSeenAt: number;
  readonly expiresAt: number;
  readonly isCurrent: boolean;
}

function formatUtc(ms: number, unknownLabel: string): string {
  if (!Number.isFinite(ms)) return unknownLabel;
  return `${new Date(ms).toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function AccountView({
  request,
  authMethod,
  accountSessionsEnabled = false,
  passwordChangeEnabled = false,
  onSessionRotated,
  onOpenHistory,
  onOpenTokens,
  onUnauthenticated,
}: AccountViewProps) {
  const { t, tError } = useI18n();
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'unavailable'>('loading');
  const [principal, setPrincipal] = useState<CurrentPrincipal | null>(null);
  const [tick, setTick] = useState(0);

  // Password change state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [pwNotice, setPwNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  // Active sessions state
  const [sessionsStatus, setSessionsStatus] = useState<
    'idle' | 'loading' | 'ready' | 'unavailable'
  >('idle');
  const [sessions, setSessions] = useState<readonly ActiveSessionRow[]>([]);
  const [sessionsBusy, setSessionsBusy] = useState(false);
  const [sessionsNotice, setSessionsNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const refresh = useCallback(() => setTick((tck) => tck + 1), []);

  const loadSessions = useCallback(async () => {
    if (!accountSessionsEnabled) {
      setSessionsStatus('idle');
      return;
    }
    setSessionsStatus('loading');
    try {
      const res = await request('/management/v1/account/sessions', { cache: 'no-store' });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (!res.ok) {
        setSessionsStatus('unavailable');
        return;
      }
      const body = (await res.json()) as { data?: ActiveSessionRow[] };
      setSessions(Array.isArray(body.data) ? body.data : []);
      setSessionsStatus('ready');
    } catch {
      setSessionsStatus('unavailable');
    }
  }, [accountSessionsEnabled, request, onUnauthenticated]);

  useEffect(() => {
    if (tick < 0) return;
    let active = true;
    const client = createCurrentPrincipalClient(request);
    setStatus('loading');
    void client.read().then((res) => {
      if (!active) return;
      if (res.state === 'unauthenticated') {
        active = false;
        onUnauthenticated();
        return;
      }
      if (res.state === 'ready') {
        setPrincipal(res.data);
        setStatus('ready');
      } else if (res.state === 'denied') {
        setStatus('denied');
      } else if (res.state !== 'cancelled') {
        setStatus('unavailable');
      }
    });
    return () => {
      active = false;
      client.invalidate();
    };
  }, [request, tick, onUnauthenticated]);

  useEffect(() => {
    if (tick < 0) return;
    void loadSessions();
  }, [loadSessions, tick]);

  const handlePasswordSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pwBusy) return;
    setPwNotice(null);
    if (!currentPassword) {
      setPwNotice({ kind: 'error', text: t('account.errEnterCurrentPassword') });
      return;
    }
    const bytes = utf8Bytes(newPassword);
    if (bytes < 12 || bytes > 1024 || newPassword.includes('\0')) {
      setPwNotice({
        kind: 'error',
        text: t('account.errPasswordBytes'),
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwNotice({ kind: 'error', text: t('account.errConfirmMismatch') });
      return;
    }
    if (newPassword === currentPassword) {
      setPwNotice({
        kind: 'error',
        text: t('account.errSamePassword'),
      });
      return;
    }
    const cur = currentPassword;
    const next = newPassword;
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPwBusy(true);
    try {
      const res = await request('/management/v1/account/password', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ currentPassword: cur, newPassword: next }),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      let payload: Record<string, unknown> = {};
      try {
        payload = (await res.json()) as Record<string, unknown>;
      } catch {
        // Non-JSON response
      }
      if (!res.ok) {
        const code = typeof payload.error === 'string' ? payload.error : undefined;
        const fallback =
          typeof payload.message === 'string'
            ? payload.message
            : t('account.passwordChangeFailedHttp', { status: res.status });
        setPwNotice({ kind: 'error', text: tError(code, fallback) });
        return;
      }
      if (typeof payload.csrf === 'string' && payload.csrf) {
        onSessionRotated?.(payload.csrf);
      }
      const revokedOther =
        typeof payload.revokedOtherSessions === 'number' ? payload.revokedOtherSessions : 0;
      setPwNotice({
        kind: 'success',
        text:
          revokedOther > 0
            ? t('account.passwordUpdatedRevoked', { count: revokedOther })
            : t('account.passwordUpdated'),
      });
      await loadSessions();
    } catch {
      setPwNotice({ kind: 'error', text: t('account.passwordChangeRequestFailed') });
    } finally {
      setPwBusy(false);
    }
  };

  const revokeSessions = async (scope: 'single' | 'others', sessionId?: string) => {
    if (sessionsBusy) return;
    setSessionsNotice(null);
    setSessionsBusy(true);
    try {
      const res = await request('/management/v1/account/sessions/revoke', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          scope === 'others' ? { scope: 'others' } : { scope: 'single', sessionId },
        ),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      let payload: Record<string, unknown> = {};
      try {
        payload = (await res.json()) as Record<string, unknown>;
      } catch {
        // Non-JSON response
      }
      if (!res.ok) {
        const code = typeof payload.error === 'string' ? payload.error : undefined;
        const fallback =
          typeof payload.message === 'string'
            ? payload.message
            : t('account.revokeFailedHttp', { status: res.status });
        setSessionsNotice({ kind: 'error', text: tError(code, fallback) });
        return;
      }
      const count = typeof payload.revokedCount === 'number' ? payload.revokedCount : 0;
      setSessionsNotice({
        kind: 'success',
        text:
          scope === 'others'
            ? t('account.revokedOthersNotice', { count })
            : t('account.revokedSingleNotice'),
      });
      await loadSessions();
    } catch {
      setSessionsNotice({ kind: 'error', text: t('account.revokeRequestFailed') });
    } finally {
      setSessionsBusy(false);
    }
  };

  if (status === 'denied') return <BoundaryCard kind="denied" />;
  if (status === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={refresh} />;

  const otherSessionCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <section aria-label={t('nav.account.label')} className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('nav.account.label')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('account.shadcnSubtitle')}</p>
        </div>
        <Button className="min-h-11 md:min-h-9" onClick={refresh}>
          <RefreshCw className="size-4" aria-hidden="true" />
          {t('account.refreshAccount')}
        </Button>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <User className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('account.authenticatedPrincipal')}
            </CardTitle>
            {principal ? (
              <CardAction>
                <Badge variant="secondary">{principal.kind}</Badge>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {status === 'loading' || !principal ? (
              <p className="text-sm text-muted-foreground">{t('account.loadingIdentity')}</p>
            ) : (
              <>
                <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-sm">
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">
                      {t('account.fieldPrincipalId')}
                    </dt>
                    <dd className="m-0 mt-1">
                      <code className="rounded bg-muted px-2 py-1 font-mono text-xs font-semibold text-foreground border border-border">
                        {principal.id}
                      </code>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">
                      {t('account.fieldPrincipalKind')}
                    </dt>
                    <dd className="m-0 mt-1 font-medium text-foreground">{principal.kind}</dd>
                  </div>
                  {authMethod ? (
                    <div>
                      <dt className="text-xs font-semibold text-muted-foreground">
                        {t('account.fieldAuthMethod')}
                      </dt>
                      <dd className="m-0 mt-1">
                        <Badge variant="secondary">
                          {authMethod === 'sso' ? t('common.sso') : t('common.standardLocal')}
                        </Badge>
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <Alert className="border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200">
                  <ShieldCheck className="size-4" aria-hidden="true" />
                  <AlertDescription className="text-blue-950 dark:text-blue-200">
                    {t('account.shadcnScopeNote')}
                  </AlertDescription>
                </Alert>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onOpenHistory(principal.id)}
                  >
                    <History className="size-4" aria-hidden="true" />
                    {t('account.viewHistoryForAccount')}
                  </Button>
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onOpenTokens(principal.id)}
                  >
                    <KeyRound className="size-4" aria-hidden="true" />
                    {t('account.prepareTokenForAccount')}
                  </Button>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
              {t('account.changePasswordTitle')}
            </CardTitle>
            <CardDescription>{t('account.changePasswordDesc')}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {authMethod === 'sso' ? (
              <Alert>
                <AlertTitle>{t('account.ssoManagedTitle')}</AlertTitle>
                <AlertDescription>{t('account.shadcnSsoPasswordDetail')}</AlertDescription>
              </Alert>
            ) : !passwordChangeEnabled ? (
              <Alert>
                <AlertTitle>{t('account.passwordUnavailableTitle')}</AlertTitle>
                <AlertDescription>{t('account.shadcnPasswordUnavailableDetail')}</AlertDescription>
              </Alert>
            ) : (
              <form className="flex flex-col gap-3" onSubmit={(e) => void handlePasswordSubmit(e)}>
                {pwNotice ? (
                  <Alert variant={pwNotice.kind === 'error' ? 'destructive' : 'default'}>
                    <AlertDescription>{pwNotice.text}</AlertDescription>
                  </Alert>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor="account-current-pw">{t('account.currentPassword')}</Label>
                  <Input
                    id="account-current-pw"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="account-new-pw">{t('account.newPassword')}</Label>
                  <Input
                    id="account-new-pw"
                    type="password"
                    autoComplete="new-password"
                    placeholder={t('login.signupPasswordPlaceholder')}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="account-confirm-pw">{t('account.confirmNewPassword')}</Label>
                  <Input
                    id="account-confirm-pw"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
                <div>
                  <Button type="submit" disabled={pwBusy} className="min-h-11 md:min-h-9">
                    {pwBusy ? t('account.updatingPassword') : t('account.updatePassword')}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="border-b">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <MonitorSmartphone className="size-4 text-muted-foreground" aria-hidden="true" />
                {t('account.activeSessionsTitle')}
              </CardTitle>
              <CardDescription>{t('account.activeSessionsDesc')}</CardDescription>
            </div>
            {accountSessionsEnabled ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={sessionsBusy}
                  onClick={() => void loadSessions()}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  {t('account.refreshSessions')}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={sessionsBusy || otherSessionCount === 0}
                  onClick={() => void revokeSessions('others')}
                >
                  <LogOut className="size-3.5" aria-hidden="true" />
                  {t('account.signOutOtherSessions')}
                </Button>
              </div>
            ) : null}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {sessionsNotice ? (
            <Alert variant={sessionsNotice.kind === 'error' ? 'destructive' : 'default'}>
              <AlertDescription>{sessionsNotice.text}</AlertDescription>
            </Alert>
          ) : null}
          {!accountSessionsEnabled ? (
            <p className="text-sm text-muted-foreground">{t('account.shadcnSessionsNotEnabled')}</p>
          ) : sessionsStatus === 'loading' ? (
            <p className="text-sm text-muted-foreground">{t('account.loadingSessions')}</p>
          ) : sessionsStatus === 'unavailable' ? (
            <Alert variant="destructive">
              <AlertDescription>{t('account.couldNotLoadSessions')}</AlertDescription>
            </Alert>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('account.noActiveSessionsFound')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('account.colSession')}</TableHead>
                  <TableHead>{t('account.colMethod')}</TableHead>
                  <TableHead>{t('account.colCreated')}</TableHead>
                  <TableHead>{t('account.colLastSeen')}</TableHead>
                  <TableHead>{t('account.colExpires')}</TableHead>
                  <TableHead>{t('account.colAction')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sessions.map((s) => (
                  <TableRow key={s.sessionId}>
                    <TableCell className="font-mono text-xs">{s.maskedId}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {s.authMethod === 'sso' ? t('common.sso') : t('common.standard')}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {formatUtc(s.createdAt, t('common.unknown'))}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {formatUtc(s.lastSeenAt, t('common.unknown'))}
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {formatUtc(s.expiresAt, t('common.unknown'))}
                    </TableCell>
                    <TableCell>
                      {s.isCurrent ? (
                        <Badge variant="secondary">{t('common.current')}</Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={sessionsBusy}
                          onClick={() => void revokeSessions('single', s.sessionId)}
                        >
                          {t('common.revoke')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
