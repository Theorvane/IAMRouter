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

function formatUtc(ms: number): string {
  if (!Number.isFinite(ms)) return 'Unknown';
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

  const refresh = useCallback(() => setTick((t) => t + 1), []);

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
      setPwNotice({ kind: 'error', text: 'Enter your current password.' });
      return;
    }
    const bytes = utf8Bytes(newPassword);
    if (bytes < 12 || bytes > 1024 || newPassword.includes('\0')) {
      setPwNotice({
        kind: 'error',
        text: 'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
      });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwNotice({ kind: 'error', text: 'New password confirmation does not match.' });
      return;
    }
    if (newPassword === currentPassword) {
      setPwNotice({
        kind: 'error',
        text: 'New password must be different from your current password.',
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
        const msg =
          typeof payload.message === 'string'
            ? payload.message
            : `Password change failed (HTTP ${res.status}).`;
        setPwNotice({ kind: 'error', text: msg });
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
            ? `Password updated. Current session rotated and ${revokedOther} other session(s) signed out.`
            : 'Password updated and current session rotated.',
      });
      await loadSessions();
    } catch {
      setPwNotice({ kind: 'error', text: 'Password change request failed.' });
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
        const msg =
          typeof payload.message === 'string'
            ? payload.message
            : `Session revocation failed (HTTP ${res.status}).`;
        setSessionsNotice({ kind: 'error', text: msg });
        return;
      }
      const count = typeof payload.revokedCount === 'number' ? payload.revokedCount : 0;
      setSessionsNotice({
        kind: 'success',
        text:
          scope === 'others'
            ? `Signed out ${count} other active session(s).`
            : 'Revoked selected session.',
      });
      await loadSessions();
    } catch {
      setSessionsNotice({ kind: 'error', text: 'Session revocation request failed.' });
    } finally {
      setSessionsBusy(false);
    }
  };

  if (status === 'denied') return <BoundaryCard kind="denied" />;
  if (status === 'unavailable') return <BoundaryCard kind="unavailable" onRetry={refresh} />;

  const otherSessionCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <section aria-label="Account" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Account</h1>
          <p className="text-sm text-muted-foreground">
            Manage your authenticated principal, local password, and active management sessions.
          </p>
        </div>
        <Button className="min-h-11 md:min-h-9" onClick={refresh}>
          <RefreshCw className="size-4" aria-hidden="true" />
          Refresh account
        </Button>
      </div>

      <Separator />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <User className="size-4 text-muted-foreground" aria-hidden="true" />
              Authenticated principal
            </CardTitle>
            {principal ? (
              <CardAction>
                <Badge variant="secondary">{principal.kind}</Badge>
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {status === 'loading' || !principal ? (
              <p className="text-sm text-muted-foreground">Loading account identity…</p>
            ) : (
              <>
                <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 text-sm">
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Principal ID</dt>
                    <dd className="m-0 mt-1">
                      <code className="rounded bg-muted px-2 py-1 font-mono text-xs font-semibold text-foreground border border-border">
                        {principal.id}
                      </code>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-muted-foreground">Principal kind</dt>
                    <dd className="m-0 mt-1 font-medium text-foreground">{principal.kind}</dd>
                  </div>
                  {authMethod ? (
                    <div>
                      <dt className="text-xs font-semibold text-muted-foreground">Auth method</dt>
                      <dd className="m-0 mt-1">
                        <Badge variant="secondary">
                          {authMethod === 'sso' ? 'SSO' : 'Standard local'}
                        </Badge>
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <Alert className="border-blue-200 bg-blue-50 text-blue-950">
                  <ShieldCheck className="size-4" aria-hidden="true" />
                  <AlertDescription className="text-blue-950">
                    History uses explicit principal filters. Usage requires usage:ReadAll and audit
                    requires audit:Read; Account identity does not grant either permission.
                  </AlertDescription>
                </Alert>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onOpenHistory(principal.id)}
                  >
                    <History className="size-4" aria-hidden="true" />
                    View history for this account
                  </Button>
                  <Button
                    variant="outline"
                    className="min-h-11 md:min-h-9"
                    onClick={() => onOpenTokens(principal.id)}
                  >
                    <KeyRound className="size-4" aria-hidden="true" />
                    Prepare token for this account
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
              Change password
            </CardTitle>
            <CardDescription>
              Rotate your local management password and sign out other active sessions.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {authMethod === 'sso' ? (
              <Alert>
                <AlertTitle>SSO-managed account</AlertTitle>
                <AlertDescription>
                  Password change is unavailable for SSO sessions or SSO-only accounts without a
                  local password.
                </AlertDescription>
              </Alert>
            ) : !passwordChangeEnabled ? (
              <Alert>
                <AlertTitle>Password change unavailable</AlertTitle>
                <AlertDescription>
                  Self-service password change is not enabled on this runtime.
                </AlertDescription>
              </Alert>
            ) : (
              <form className="flex flex-col gap-3" onSubmit={(e) => void handlePasswordSubmit(e)}>
                {pwNotice ? (
                  <Alert variant={pwNotice.kind === 'error' ? 'destructive' : 'default'}>
                    <AlertDescription>{pwNotice.text}</AlertDescription>
                  </Alert>
                ) : null}
                <div className="space-y-1">
                  <Label htmlFor="account-current-pw">Current password</Label>
                  <Input
                    id="account-current-pw"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="account-new-pw">New password</Label>
                  <Input
                    id="account-new-pw"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 12 UTF-8 bytes"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="account-confirm-pw">Confirm new password</Label>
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
                    {pwBusy ? 'Updating password…' : 'Update password'}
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
                Active sessions
              </CardTitle>
              <CardDescription>
                Process-local sessions currently authenticated for your principal.
              </CardDescription>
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
                  Refresh sessions
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={sessionsBusy || otherSessionCount === 0}
                  onClick={() => void revokeSessions('others')}
                >
                  <LogOut className="size-3.5" aria-hidden="true" />
                  Sign out all other sessions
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
            <p className="text-sm text-muted-foreground">
              Active session inventory is not enabled on this runtime.
            </p>
          ) : sessionsStatus === 'loading' ? (
            <p className="text-sm text-muted-foreground">Loading active sessions…</p>
          ) : sessionsStatus === 'unavailable' ? (
            <Alert variant="destructive">
              <AlertDescription>Could not load active sessions.</AlertDescription>
            </Alert>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">No active sessions found.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Session</TableHead>
                  <TableHead>Method</TableHead>
                  <TableHead>Created</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sessions.map((s) => (
                  <TableRow key={s.sessionId}>
                    <TableCell className="font-mono text-xs">{s.maskedId}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {s.authMethod === 'sso' ? 'SSO' : 'Standard'}
                      </Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{formatUtc(s.createdAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{formatUtc(s.lastSeenAt)}</TableCell>
                    <TableCell className="font-mono text-xs">{formatUtc(s.expiresAt)}</TableCell>
                    <TableCell>
                      {s.isCurrent ? (
                        <Badge variant="secondary">Current</Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={sessionsBusy}
                          onClick={() => void revokeSessions('single', s.sessionId)}
                        >
                          Revoke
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
