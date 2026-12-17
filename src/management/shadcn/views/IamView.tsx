import { KeyRound, Shield, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { validatePolicyDocument } from '../../../policy/policy-document.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../components/ui/card.tsx';
import { Input } from '../components/ui/input.tsx';
import { Label } from '../components/ui/label.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../components/ui/table.tsx';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs.tsx';

export interface IamViewProps {
  readonly request: CatalogRequest;
  readonly canWrite?: boolean;
  readonly currentPrincipalId?: string;
  readonly onUnauthenticated: () => void;
}

interface IamUserRow {
  readonly principalId: string;
  readonly kind: 'human' | 'service';
  readonly active: boolean;
  readonly groups: readonly string[];
  readonly directPolicyIds: readonly string[];
  readonly hasLocalPassword?: boolean;
  readonly isAdmin: boolean;
}

interface IamGroupRow {
  readonly groupId: string;
  readonly description: string;
  readonly members: readonly string[];
  readonly policyIds: readonly string[];
}

interface IamRoleRow {
  readonly roleId: string;
  readonly description: string;
  readonly maxSessionSeconds: number;
  readonly policyIds: readonly string[];
  readonly trustPolicy: unknown;
}

interface IamPolicyRow {
  readonly policyId: string;
  readonly kind: 'managed' | 'custom';
  readonly description: string;
  readonly version: string;
  readonly defaultVersion: number;
  readonly document: unknown;
}

interface SimulationOutcome {
  readonly effect: 'Allow' | 'Deny';
  readonly reason: string;
  readonly decidingStatement?: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly sid?: string;
    readonly source: string;
  };
  readonly statements: readonly {
    readonly source: string;
    readonly policyId: string;
    readonly policyVersion: string;
    readonly statementIndex: number;
    readonly sid?: string;
    readonly effect: 'Allow' | 'Deny';
    readonly match: string;
  }[];
}

export function IamView({
  request,
  canWrite = false,
  currentPrincipalId,
  onUnauthenticated,
}: IamViewProps) {
  const [users, setUsers] = useState<readonly IamUserRow[]>([]);
  const [groups, setGroups] = useState<readonly IamGroupRow[]>([]);
  const [roles, setRoles] = useState<readonly IamRoleRow[]>([]);
  const [policies, setPolicies] = useState<readonly IamPolicyRow[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'unavailable'>('loading');

  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNotice, setResetNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [selectedPolicyId, setSelectedPolicyId] = useState('');
  const [editorJson, setEditorJson] = useState('');
  const [editorErrors, setEditorErrors] = useState<readonly string[]>([]);

  const [simPrincipal, setSimPrincipal] = useState('');
  const [simAction, setSimAction] = useState('route:Invoke');
  const [simResource, setSimResource] = useState('arn:iamrouter::route/auto');
  const [simSpend, setSimSpend] = useState('');
  const [simResult, setSimResult] = useState<SimulationOutcome | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setStatus('loading');
    try {
      const [uRes, gRes, rRes, pRes] = await Promise.all([
        request('/management/v1/iam/users', { cache: 'no-store' }),
        request('/management/v1/iam/groups', { cache: 'no-store' }),
        request('/management/v1/iam/roles', { cache: 'no-store' }),
        request('/management/v1/iam/policies', { cache: 'no-store' }),
      ]);
      if ([uRes, gRes, rRes, pRes].some((r) => r.status === 401)) {
        onUnauthenticated();
        return;
      }
      if ([uRes, gRes, rRes, pRes].some((r) => r.status === 403)) {
        setStatus('denied');
        return;
      }
      if (!uRes.ok || !gRes.ok || !rRes.ok || !pRes.ok) {
        setStatus('unavailable');
        return;
      }
      const [uBody, gBody, rBody, pBody] = (await Promise.all([
        uRes.json(),
        gRes.json(),
        rRes.json(),
        pRes.json(),
      ])) as [
        { data?: IamUserRow[] },
        { data?: IamGroupRow[] },
        { data?: IamRoleRow[] },
        { data?: IamPolicyRow[] },
      ];
      const uList = uBody.data ?? [];
      const pList = pBody.data ?? [];
      setUsers(uList);
      setGroups(gBody.data ?? []);
      setRoles(rBody.data ?? []);
      setPolicies(pList);
      if (!simPrincipal && uList[0]) setSimPrincipal(uList[0].principalId);
      if (!selectedPolicyId && pList[0]) {
        setSelectedPolicyId(pList[0].policyId);
        setEditorJson(JSON.stringify(pList[0].document, null, 2));
        setEditorErrors([]);
      }
      setStatus('ready');
    } catch {
      setStatus('unavailable');
    }
  }, [request, onUnauthenticated, selectedPolicyId, simPrincipal]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleJsonChange = (text: string) => {
    setEditorJson(text);
    try {
      const parsed: unknown = JSON.parse(text);
      const checked = validatePolicyDocument(parsed);
      setEditorErrors(checked.valid ? [] : checked.errors);
    } catch {
      setEditorErrors(['Invalid JSON syntax']);
    }
  };

  const handleAdminPasswordReset = async (event: FormEvent) => {
    event.preventDefault();
    if (!resetTarget || resetBusy) return;
    setResetNotice(null);
    const bytes = new TextEncoder().encode(resetPassword).length;
    if (bytes < 12 || bytes > 1024 || resetPassword.includes('\0')) {
      setResetNotice({
        kind: 'error',
        text: 'New password must be 12 to 1024 UTF-8 bytes without NUL characters.',
      });
      return;
    }
    if (resetPassword !== resetConfirm) {
      setResetNotice({ kind: 'error', text: 'Password confirmation does not match.' });
      return;
    }
    const target = resetTarget;
    const nextPassword = resetPassword;
    setResetPassword('');
    setResetConfirm('');
    setResetBusy(true);
    try {
      const res = await request('/management/v1/iam/users/write', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'reset-password',
          principalId: target,
          newPassword: nextPassword,
        }),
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
        const detail =
          Array.isArray(payload.details) && typeof payload.details[0] === 'string'
            ? payload.details[0]
            : typeof payload.message === 'string'
              ? payload.message
              : res.status === 403
                ? 'Forbidden: insufficient IAM privileges to reset this user password.'
                : `Password reset failed (HTTP ${res.status}).`;
        setResetNotice({ kind: 'error', text: detail });
        return;
      }
      const revoked = typeof payload.revokedSessions === 'number' ? payload.revokedSessions : 0;
      if (currentPrincipalId && target === currentPrincipalId) {
        onUnauthenticated();
        return;
      }
      setResetNotice({
        kind: 'success',
        text: `Reset local password for ${target} and revoked ${revoked} active session(s).`,
      });
      setResetTarget(null);
    } catch {
      setResetNotice({ kind: 'error', text: 'Password reset request failed.' });
    } finally {
      setResetBusy(false);
    }
  };

  const runSimulation = async () => {
    setSimError(null);
    setSimResult(null);
    try {
      const context: Record<string, number> = {};
      if (simSpend.trim() && Number.isFinite(Number(simSpend))) {
        context['iam:SpendTodayUsd'] = Number(simSpend);
      }
      const res = await request('/management/v1/iam/simulate', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          principalId: simPrincipal,
          action: simAction,
          resource: simResource,
          ...(Object.keys(context).length > 0 ? { context } : {}),
        }),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (!res.ok) {
        setSimError(`Simulation failed (HTTP ${res.status})`);
        return;
      }
      setSimResult((await res.json()) as SimulationOutcome);
    } catch {
      setSimError('Simulation request failed');
    }
  };

  if (status === 'denied') {
    return (
      <Alert variant="destructive">
        <AlertTitle>IAM access denied (HTTP 403)</AlertTitle>
        <AlertDescription>
          Reading or managing IAM principals, groups, roles, and policies requires iam:Read /
          iam:Write.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <section aria-label="IAM administration" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
            IAM Access Management
          </h1>
          <p className="text-xs text-muted-foreground sm:text-sm">
            AWS IAM-style users, groups, assumable roles, composable JSON policies, and interactive
            policy simulator.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          Refresh IAM
        </Button>
      </div>

      {status === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertTitle>IAM backend unavailable</AlertTitle>
          <AlertDescription>Could not load /management/v1/iam/* endpoints.</AlertDescription>
        </Alert>
      ) : (
        <Tabs defaultValue="users" className="flex flex-col gap-4">
          <TabsList>
            <TabsTrigger value="users">
              <Users className="size-3.5" aria-hidden="true" />
              Users ({users.length})
            </TabsTrigger>
            <TabsTrigger value="groups">Groups ({groups.length})</TabsTrigger>
            <TabsTrigger value="roles">Roles ({roles.length})</TabsTrigger>
            <TabsTrigger value="policies">Policies ({policies.length})</TabsTrigger>
            <TabsTrigger value="simulator">
              <Shield className="size-3.5" aria-hidden="true" />
              Policy Simulator
            </TabsTrigger>
          </TabsList>

          <TabsContent value="users" className="flex flex-col gap-4">
            <Card>
              <CardHeader>
                <CardTitle>Users &amp; Service Accounts</CardTitle>
                <CardDescription>
                  Human and service principals with direct, group, and inline policy attachments.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                {resetNotice ? (
                  <Alert variant={resetNotice.kind === 'error' ? 'destructive' : 'default'}>
                    <AlertDescription>{resetNotice.text}</AlertDescription>
                  </Alert>
                ) : null}
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Principal ID</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead>Groups</TableHead>
                      <TableHead>Direct Policies</TableHead>
                      <TableHead>Status</TableHead>
                      {canWrite ? <TableHead>Local Password</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((u) => (
                      <TableRow key={u.principalId}>
                        <TableCell className="font-mono text-xs font-medium">
                          {u.principalId}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{u.kind}</Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {u.groups.join(', ') || '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {u.directPolicyIds.join(', ') || '—'}
                        </TableCell>
                        <TableCell>
                          <Badge variant={u.active ? 'secondary' : 'destructive'}>
                            {u.active ? (u.isAdmin ? 'Active · Admin' : 'Active') : 'Disabled'}
                          </Badge>
                        </TableCell>
                        {canWrite ? (
                          <TableCell>
                            {u.kind === 'human' && u.hasLocalPassword ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setResetTarget(u.principalId);
                                  setResetPassword('');
                                  setResetConfirm('');
                                  setResetNotice(null);
                                }}
                              >
                                <KeyRound className="size-3.5" aria-hidden="true" />
                                Reset password
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {u.kind === 'service' ? 'Service' : 'No local password'}
                              </span>
                            )}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {canWrite && resetTarget ? (
                  <form
                    className="flex flex-col gap-3 rounded-lg border border-border p-4"
                    onSubmit={(e) => void handleAdminPasswordReset(e)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold">
                          Reset local password for{' '}
                          <code className="font-mono text-xs">{resetTarget}</code>
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          Updates the scrypt password hash and immediately revokes all active
                          sessions for this user.
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setResetTarget(null);
                          setResetPassword('');
                          setResetConfirm('');
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor="iam-reset-pw">New password</Label>
                        <Input
                          id="iam-reset-pw"
                          type="password"
                          autoComplete="new-password"
                          placeholder="At least 12 UTF-8 bytes"
                          value={resetPassword}
                          onChange={(e) => setResetPassword(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="iam-reset-pw-confirm">Confirm new password</Label>
                        <Input
                          id="iam-reset-pw-confirm"
                          type="password"
                          autoComplete="new-password"
                          value={resetConfirm}
                          onChange={(e) => setResetConfirm(e.target.value)}
                        />
                      </div>
                    </div>
                    <div>
                      <Button type="submit" disabled={resetBusy} size="sm">
                        {resetBusy ? 'Resetting…' : 'Reset user password'}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="groups">
            <Card>
              <CardHeader>
                <CardTitle>Groups</CardTitle>
                <CardDescription>
                  Permanent user collections sharing attached composable JSON policies.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Group ID</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Members</TableHead>
                      <TableHead>Attached Policies</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groups.map((g) => (
                      <TableRow key={g.groupId}>
                        <TableCell className="font-mono text-xs font-medium">{g.groupId}</TableCell>
                        <TableCell className="text-xs">{g.description || '—'}</TableCell>
                        <TableCell className="font-mono text-xs">
                          {g.members.join(', ') || '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {g.policyIds.join(', ') || '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="roles">
            <Card>
              <CardHeader>
                <CardTitle>Assumable Roles</CardTitle>
                <CardDescription>
                  Temporary permissions governed by explicit trust policies and max session
                  duration.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Role ID</TableHead>
                      <TableHead>Description</TableHead>
                      <TableHead>Attached Policies</TableHead>
                      <TableHead>Max Session</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {roles.map((r) => (
                      <TableRow key={r.roleId}>
                        <TableCell className="font-mono text-xs font-medium">{r.roleId}</TableCell>
                        <TableCell className="text-xs">{r.description || '—'}</TableCell>
                        <TableCell className="font-mono text-xs">
                          {r.policyIds.join(', ') || '—'}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{r.maxSessionSeconds}s</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="policies" className="flex flex-col gap-4">
            <Card>
              <CardHeader>
                <CardTitle>Composable JSON Policies</CardTitle>
                <CardDescription>
                  Fail-closed schema validation rejects unknown policy, statement, or condition
                  keys.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Policy ID</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead>Active Version</TableHead>
                      <TableHead>Description</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {policies.map((p) => (
                      <TableRow
                        key={p.policyId}
                        className="cursor-pointer"
                        onClick={() => {
                          setSelectedPolicyId(p.policyId);
                          setEditorJson(JSON.stringify(p.document, null, 2));
                          setEditorErrors([]);
                        }}
                      >
                        <TableCell className="font-mono text-xs font-medium">
                          {p.policyId}
                        </TableCell>
                        <TableCell>
                          <Badge variant={p.kind === 'managed' ? 'secondary' : 'outline'}>
                            {p.kind}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{p.version}</TableCell>
                        <TableCell className="text-xs">{p.description}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>

                {selectedPolicyId ? (
                  <div className="flex flex-col gap-2 rounded-lg border border-border p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold">{selectedPolicyId}</span>
                      <Badge variant={editorErrors.length === 0 ? 'secondary' : 'destructive'}>
                        {editorErrors.length === 0
                          ? 'Schema valid'
                          : `${editorErrors.length} error(s)`}
                      </Badge>
                    </div>
                    {editorErrors.length > 0 ? (
                      <Alert variant="destructive">
                        <AlertTitle>Fail-closed validation error</AlertTitle>
                        <AlertDescription>{editorErrors.join(' · ')}</AlertDescription>
                      </Alert>
                    ) : null}
                    <textarea
                      aria-label="Policy JSON editor"
                      className="min-h-56 w-full rounded-md border border-input bg-slate-950 p-3 font-mono text-xs text-slate-100"
                      value={editorJson}
                      onChange={(e) => handleJsonChange(e.target.value)}
                    />
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="simulator">
            <Card>
              <CardHeader>
                <CardTitle>Interactive Policy Simulator</CardTitle>
                <CardDescription>
                  Evaluate Allow / Explicit Deny / Implicit Deny across all attached policies with
                  exact statement provenance.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1">
                    <Label htmlFor="sim-principal">Principal (user or role:&lt;id&gt;)</Label>
                    <Input
                      id="sim-principal"
                      value={simPrincipal}
                      onChange={(e) => setSimPrincipal(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sim-action">Action</Label>
                    <Input
                      id="sim-action"
                      value={simAction}
                      onChange={(e) => setSimAction(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sim-resource">Resource</Label>
                    <Input
                      id="sim-resource"
                      value={simResource}
                      onChange={(e) => setSimResource(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="sim-spend">iam:SpendTodayUsd (optional)</Label>
                    <Input
                      id="sim-spend"
                      value={simSpend}
                      placeholder="e.g. 5.2"
                      onChange={(e) => setSimSpend(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <Button onClick={() => void runSimulation()}>Run simulation</Button>
                </div>

                {simError ? (
                  <Alert variant="destructive">
                    <AlertTitle>Simulation error</AlertTitle>
                    <AlertDescription>{simError}</AlertDescription>
                  </Alert>
                ) : null}

                {simResult ? (
                  <div className="flex flex-col gap-3">
                    <Alert variant={simResult.effect === 'Allow' ? 'default' : 'destructive'}>
                      {simResult.effect === 'Allow' ? (
                        <ShieldCheck className="size-4" aria-hidden="true" />
                      ) : (
                        <ShieldAlert className="size-4" aria-hidden="true" />
                      )}
                      <AlertTitle>
                        {simResult.effect === 'Allow'
                          ? 'ALLOW'
                          : simResult.reason === 'explicit-deny'
                            ? 'EXPLICIT DENY'
                            : 'IMPLICIT DENY'}
                      </AlertTitle>
                      <AlertDescription>
                        {simResult.decidingStatement
                          ? `Decided by ${simResult.decidingStatement.policyId} (${simResult.decidingStatement.policyVersion}) / ${simResult.decidingStatement.sid ?? 'statement'} via ${simResult.decidingStatement.source}`
                          : `Reason: ${simResult.reason}`}
                      </AlertDescription>
                    </Alert>

                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Source</TableHead>
                          <TableHead>Policy</TableHead>
                          <TableHead>Sid</TableHead>
                          <TableHead>Effect</TableHead>
                          <TableHead>Match</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {simResult.statements.map((st) => (
                          <TableRow key={`${st.source}-${st.policyId}-${st.statementIndex}`}>
                            <TableCell className="font-mono text-xs">{st.source}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {st.policyId} ({st.policyVersion})
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              {st.sid ?? `#${st.statementIndex}`}
                            </TableCell>
                            <TableCell>
                              <Badge variant={st.effect === 'Allow' ? 'secondary' : 'destructive'}>
                                {st.effect}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs">{st.match}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}
