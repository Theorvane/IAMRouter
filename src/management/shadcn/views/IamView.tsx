import {
  Check,
  Code2,
  Copy,
  FileText,
  FlaskConical,
  KeyRound,
  Layers,
  Plus,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConditionOperator } from '../../../policy/conditions.ts';
import {
  IAM_ACTION_CATALOG,
  IAM_ACTION_CATEGORIES,
  IAM_CONDITION_KEYS,
  IAM_CONDITION_OPERATORS,
  IAM_POLICY_TEMPLATES,
  IAM_RESOURCE_PRESETS,
} from '../../../policy/policy-catalog.ts';
import {
  POLICY_DOCUMENT_VERSION,
  type PolicyDocument,
  type PolicyStatementDocument,
  validatePolicyDocument,
} from '../../../policy/policy-document.ts';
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
import {
  buildConditionBlockChecked,
  flattenConditions,
  isPartialConditionDraft,
  type MutableConditionRow,
  pickNextUnusedConditionRow,
  pickUnusedOperatorForKey,
} from '../lib/iam-builder.ts';
import { cn } from '../lib/utils.ts';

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
  readonly inlinePolicies?: readonly { readonly name: string; readonly document: PolicyDocument }[];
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

interface IamPolicyVersionRow {
  readonly versionNumber: number;
  readonly versionLabel: string;
  readonly createdBy: string;
  readonly createdAtMs: number;
  readonly document?: PolicyDocument;
}

interface IamPolicyRow {
  readonly policyId: string;
  readonly kind: 'managed' | 'custom';
  readonly description: string;
  readonly version: string;
  readonly defaultVersion: number;
  readonly document: PolicyDocument;
  readonly versions?: readonly IamPolicyVersionRow[];
  readonly attachedTo?: {
    readonly users: readonly string[];
    readonly groups: readonly string[];
    readonly roles: readonly string[];
  };
}

interface SimulationOutcome {
  readonly effect: 'Allow' | 'Deny';
  readonly reason: string;
  readonly decidingStatement?: {
    readonly policyId: string;
    readonly policyVersion: string;
    readonly sid?: string;
    readonly source: string;
    readonly statementIndex?: number;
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

function ConditionValueInput({
  value,
  valueType,
  disabled,
  onCommit,
}: {
  readonly value: string;
  readonly valueType: 'number' | 'string' | 'boolean' | 'cidr';
  readonly disabled: boolean;
  readonly onCommit: (nextValue: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(value);
    }
  }, [value]);

  return (
    <Input
      disabled={disabled}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onBlur={() => {
        focusedRef.current = false;
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommit(draft);
        }
      }}
      onChange={(e) => {
        const next = e.target.value;
        setDraft(next);
        if (!isPartialConditionDraft(valueType, next)) {
          onCommit(next);
        }
      }}
      className="h-7 w-40 bg-white font-mono text-xs"
    />
  );
}

function asArray(value: string | readonly string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? [...value] : [value as string];
}

function shortResource(res: string): string {
  return res === '*' ? 'All resources' : res.replace(/^arn:iamrouter::/u, '');
}

function summarizeStatement(stmt: PolicyStatementDocument): string {
  const acts = asArray(stmt.Action);
  const ress = asArray(stmt.Resource);
  const actText = acts.slice(0, 2).join(', ') + (acts.length > 2 ? ` +${acts.length - 2}` : '');
  const resText =
    ress.slice(0, 2).map(shortResource).join(', ') +
    (ress.length > 2 ? ` +${ress.length - 2}` : '');
  const condKeys = stmt.Condition ? Object.keys(stmt.Condition) : [];
  return `${actText || '—'} → ${resText || '*'}${condKeys.length > 0 ? ` · if ${condKeys.join(', ')}` : ''}`;
}

export function IamView({
  request,
  canWrite = false,
  currentPrincipalId,
  onUnauthenticated,
}: IamViewProps) {
  const [activeTab, setActiveTab] = useState('users');
  const [users, setUsers] = useState<readonly IamUserRow[]>([]);
  const [groups, setGroups] = useState<readonly IamGroupRow[]>([]);
  const [roles, setRoles] = useState<readonly IamRoleRow[]>([]);
  const [policies, setPolicies] = useState<readonly IamPolicyRow[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'denied' | 'unavailable'>('loading');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState('');
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerKind, setPickerKind] = useState<'all' | 'managed' | 'custom'>('all');

  const [policyFilter, setPolicyFilter] = useState<'all' | 'custom' | 'managed'>('all');
  const [policySearch, setPolicySearch] = useState('');
  const [newPolicyName, setNewPolicyName] = useState('');
  const [newPolicyDesc, setNewPolicyDesc] = useState('');
  const [newPolicyTemplateId, setNewPolicyTemplateId] = useState('__blank__');

  const [resetTarget, setResetTarget] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetNotice, setResetNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  const [selectedPolicyId, setSelectedPolicyId] = useState('');
  const selectedPolicyIdRef = useRef('');
  selectedPolicyIdRef.current = selectedPolicyId;
  const [editorMode, setEditorMode] = useState<'visual' | 'json'>('visual');
  const [editorDoc, setEditorDoc] = useState<PolicyDocument | null>(null);
  const [editorJson, setEditorJson] = useState('');
  const [editorBaseline, setEditorBaseline] = useState('');
  const [editorErrors, setEditorErrors] = useState<readonly string[]>([]);
  const stmtKeySeqRef = useRef(0);
  const nextStmtKey = useCallback(() => {
    stmtKeySeqRef.current += 1;
    return `stmt-${stmtKeySeqRef.current}`;
  }, []);
  const [statementKeys, setStatementKeys] = useState<readonly string[]>([]);
  const [openActionPickerIdx, setOpenActionPickerIdx] = useState<number | null>(null);
  const [actionSearch, setActionSearch] = useState('');
  const [customActionByStmt, setCustomActionByStmt] = useState<Record<string, string>>({});
  const [customResourceByStmt, setCustomResourceByStmt] = useState<Record<string, string>>({});
  const [impactPreview, setImpactPreview] = useState<readonly string[] | null>(null);

  const [simPrincipal, setSimPrincipal] = useState('');
  const [simAction, setSimAction] = useState('route:Invoke');
  const [simResource, setSimResource] = useState('arn:iamrouter::route/auto');
  const [simContext, setSimContext] = useState<Record<string, string>>({
    'iam:SpendTodayUsd': '',
    'iam:RequestsLastMinute': '',
    'iam:InputTokens': '',
    'jev:PromptShared': '',
    'sso:Group': '',
    'iam:SourceIp': '',
  });
  const [simResult, setSimResult] = useState<SimulationOutcome | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  const syncEditorToDocument = useCallback(
    (doc: PolicyDocument) => {
      const cloned = JSON.parse(JSON.stringify(doc)) as PolicyDocument;
      const formatted = JSON.stringify(cloned, null, 2);
      setEditorDoc(cloned);
      setEditorJson(formatted);
      setEditorBaseline(formatted);
      setStatementKeys(cloned.Statement.map(() => nextStmtKey()));
      const checked = validatePolicyDocument(cloned);
      setEditorErrors(checked.valid ? [] : checked.errors);
      setImpactPreview(null);
      setOpenActionPickerIdx(null);
      setCustomActionByStmt({});
      setCustomResourceByStmt({});
    },
    [nextStmtKey],
  );

  const openPolicy = useCallback(
    (pol: IamPolicyRow) => {
      setSelectedPolicyId(pol.policyId);
      syncEditorToDocument(pol.document);
      setActiveTab('policies');
    },
    [syncEditorToDocument],
  );

  const loadAll = useCallback(async (): Promise<readonly IamPolicyRow[] | null> => {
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
        return null;
      }
      if ([uRes, gRes, rRes, pRes].some((r) => r.status === 403)) {
        setStatus('denied');
        return null;
      }
      if (!uRes.ok || !gRes.ok || !rRes.ok || !pRes.ok) {
        setStatus('unavailable');
        return null;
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
      const gList = gBody.data ?? [];
      const rList = rBody.data ?? [];
      const pList = pBody.data ?? [];
      setUsers(uList);
      setGroups(gList);
      setRoles(rList);
      setPolicies(pList);
      setSimPrincipal((prev) => prev || uList[0]?.principalId || '');
      setSelectedUserId((prev) => prev || uList[0]?.principalId || '');
      setSelectedGroupId((prev) => prev || gList[0]?.groupId || '');
      setSelectedRoleId((prev) => prev || rList[0]?.roleId || '');
      if (!selectedPolicyIdRef.current && pList[0]) {
        const first = pList[0];
        setSelectedPolicyId(first.policyId);
        syncEditorToDocument(first.document);
      }
      setStatus('ready');
      return pList;
    } catch {
      setStatus('unavailable');
      return null;
    }
  }, [request, onUnauthenticated, syncEditorToDocument]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const mutateIam = useCallback(
    async (path: string, body: unknown, successText: string) => {
      if (busy) return null;
      setBusy(true);
      try {
        const res = await request(path, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (res.status === 401) {
          onUnauthenticated();
          return null;
        }
        if (!res.ok) {
          setNotice({
            tone: 'err',
            text:
              res.status === 409
                ? 'Conflict: action blocked (e.g., last-admin lockout guard, duplicate ID, or read-only managed policy).'
                : `IAM request failed (HTTP ${res.status}).`,
          });
          return null;
        }
        const data = (await res.json()) as Record<string, unknown>;
        setNotice({ tone: 'ok', text: successText });
        await loadAll();
        return data;
      } catch {
        setNotice({ tone: 'err', text: 'IAM mutation request failed.' });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, loadAll, onUnauthenticated, request],
  );

  const uniquePolicyId = useCallback(
    (base: string) => {
      const existing = new Set(policies.map((p) => p.policyId));
      const clean = base.replace(/[^A-Za-z0-9._-]/gu, '') || 'CustomPolicy';
      if (!existing.has(clean)) return clean;
      let idx = 2;
      while (existing.has(`${clean}-${idx}`)) idx++;
      return `${clean}-${idx}`;
    },
    [policies],
  );

  const updateDoc = useCallback((nextDoc: PolicyDocument) => {
    setEditorDoc(nextDoc);
    setEditorJson(JSON.stringify(nextDoc, null, 2));
    const checked = validatePolicyDocument(nextDoc);
    setEditorErrors(checked.valid ? [] : checked.errors);
  }, []);

  const handleJsonChange = (text: string) => {
    setEditorJson(text);
    try {
      const parsed: unknown = JSON.parse(text);
      const checked = validatePolicyDocument(parsed);
      setEditorErrors(checked.valid ? [] : checked.errors);
      if (checked.valid) {
        setEditorDoc(checked.document);
        setStatementKeys((prev) => {
          const needed = checked.document.Statement.length;
          if (prev.length === needed) return prev;
          if (prev.length > needed) return prev.slice(0, needed);
          return [...prev, ...Array.from({ length: needed - prev.length }, () => nextStmtKey())];
        });
      }
    } catch {
      setEditorErrors(['Invalid JSON syntax']);
    }
  };

  const handleClonePolicy = async (sourceId: string, desc: string, doc: PolicyDocument) => {
    const nextId = uniquePolicyId(`${sourceId}-Custom`);
    const created = await mutateIam(
      '/management/v1/iam/policies/write',
      {
        action: 'create',
        policyId: nextId,
        description: desc ? `Cloned from ${sourceId}: ${desc}` : `Cloned from ${sourceId}`,
        document: doc,
      },
      `Cloned ${sourceId} to custom policy ${nextId}.`,
    );
    if (created) {
      setSelectedPolicyId(nextId);
      syncEditorToDocument(doc);
      setActiveTab('policies');
    }
  };

  const handleUseTemplate = async (templateId: string) => {
    const tpl = IAM_POLICY_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl) return;
    const nextId = uniquePolicyId(tpl.id);
    const created = await mutateIam(
      '/management/v1/iam/policies/write',
      {
        action: 'create',
        policyId: nextId,
        description: tpl.description,
        document: tpl.document,
      },
      `Created custom policy ${nextId} from template ${tpl.name}.`,
    );
    if (created) {
      setSelectedPolicyId(nextId);
      syncEditorToDocument(tpl.document);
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
      const context: Record<string, string | number | boolean> = {};
      for (const [k, rawVal] of Object.entries(simContext)) {
        const val = rawVal.trim();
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

  const selectedUser = users.find((u) => u.principalId === selectedUserId);
  const selectedGroup = groups.find((g) => g.groupId === selectedGroupId);
  const selectedRole = roles.find((r) => r.roleId === selectedRoleId);
  const selectedPolicy = policies.find((p) => p.policyId === selectedPolicyId);
  const readonlyPolicy = selectedPolicy?.kind === 'managed';

  const filteredPolicies = useMemo(() => {
    const q = policySearch.trim().toLowerCase();
    return policies.filter((p) => {
      if (policyFilter !== 'all' && p.kind !== policyFilter) return false;
      if (!q) return true;
      return `${p.policyId} ${p.description}`.toLowerCase().includes(q);
    });
  }, [policies, policyFilter, policySearch]);

  const renderPolicyPicker = (
    attachedIds: readonly string[],
    onAttach: (policyId: string) => void,
    onDetach: (policyId: string) => void,
  ) => {
    const q = pickerSearch.trim().toLowerCase();
    const matched = policies
      .filter((p) => {
        if (pickerKind !== 'all' && p.kind !== pickerKind) return false;
        if (!q) return true;
        return `${p.policyId} ${p.description} ${JSON.stringify(p.document)}`
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const aOn = attachedIds.includes(a.policyId) ? 0 : 1;
        const bOn = attachedIds.includes(b.policyId) ? 0 : 1;
        return aOn - bOn || a.policyId.localeCompare(b.policyId);
      });

    return (
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-44">
            <Search
              className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-[#6e667b]"
              aria-hidden="true"
            />
            <Input
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              placeholder="Search policies by name, action, or description…"
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="inline-flex rounded-lg bg-[#ddd5ea] p-0.5 text-xs font-semibold">
            {(['all', 'managed', 'custom'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setPickerKind(k)}
                className={cn(
                  'rounded-md px-2.5 py-1 capitalize',
                  pickerKind === k ? 'bg-white text-[#282331] shadow-xs' : 'text-[#4a4356]',
                )}
              >
                {k}
              </button>
            ))}
          </div>
        </div>
        <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
          {matched.map((p) => {
            const attached = attachedIds.includes(p.policyId);
            const allowCount = p.document.Statement.filter((s) => s.Effect === 'Allow').length;
            const denyCount = p.document.Statement.filter((s) => s.Effect === 'Deny').length;
            return (
              <div
                key={p.policyId}
                className={cn(
                  'flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs',
                  attached ? 'border-[#c7aef0] bg-[#faf7fe]' : 'border-[#ddd5ea] bg-white',
                )}
              >
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="font-mono font-semibold text-[#773ed5] hover:underline"
                      onClick={() => openPolicy(p)}
                    >
                      {p.policyId}
                    </button>
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[11px] font-semibold',
                        p.kind === 'managed'
                          ? 'bg-[#f2ecfc] text-[#773ed5]'
                          : 'bg-[#efe9f7] text-[#4a4356]',
                      )}
                    >
                      {p.kind === 'managed' ? 'Managed' : 'Custom'}
                    </span>
                    <span className="rounded bg-[#efe9f7] px-1.5 py-0.5 font-mono text-[11px] text-[#4a4356]">
                      {p.version}
                    </span>
                    {allowCount > 0 ? (
                      <span className="rounded bg-[#e6f4e8] px-1.5 py-0.5 text-[11px] font-semibold text-[#0f6234]">
                        {allowCount} Allow
                      </span>
                    ) : null}
                    {denyCount > 0 ? (
                      <span className="rounded bg-[#fbe9e7] px-1.5 py-0.5 text-[11px] font-semibold text-[#b02a22]">
                        {denyCount} Deny
                      </span>
                    ) : null}
                  </div>
                  <p className="m-0 text-[#6e667b]">
                    {p.description ||
                      (p.document.Statement[0]
                        ? summarizeStatement(p.document.Statement[0])
                        : 'No statements')}
                  </p>
                </div>
                {attached ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 border-[#f0c2be] text-xs text-[#b02a22] hover:bg-[#fbe9e7]"
                    onClick={() => onDetach(p.policyId)}
                  >
                    Detach
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy}
                    className="h-7 bg-[#773ed5] text-xs text-white hover:bg-[#5f2fb0]"
                    onClick={() => onAttach(p.policyId)}
                  >
                    + Attach
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderComposedBreakdown = (
    policyIds: readonly string[],
    extraGroups: readonly { groupId: string; policyIds: readonly string[] }[] = [],
  ) => {
    const items: { source: string; policyId: string; stmt: PolicyStatementDocument }[] = [];
    const add = (source: string, pid: string) => {
      const pol = policies.find((p) => p.policyId === pid);
      if (!pol) return;
      for (const stmt of pol.document.Statement) items.push({ source, policyId: pid, stmt });
    };
    for (const pid of policyIds) add('Direct', pid);
    for (const grp of extraGroups) {
      for (const pid of grp.policyIds) add(`Group ${grp.groupId}`, pid);
    }
    const denies = items.filter((x) => x.stmt.Effect === 'Deny');
    const allows = items.filter((x) => x.stmt.Effect === 'Allow');
    return (
      <Card className="border-[#ddd5ea] shadow-none">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">Composed Effective Rules</CardTitle>
          <CardDescription className="text-xs">
            Explicit Deny always overrides Allow; unmatched requests are implicitly denied.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-[#f5d2cf] bg-[#fdf2f1] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="rounded bg-[#fbe9e7] px-2 py-0.5 text-xs font-semibold text-[#b02a22]">
                Explicit Deny ({denies.length})
              </span>
              <span className="text-[11px] text-[#6e667b]">Evaluated first</span>
            </div>
            {denies.length === 0 ? (
              <p className="m-0 text-xs text-[#6e667b]">None</p>
            ) : (
              <div className="flex flex-col gap-2">
                {denies.map((d) => (
                  <div
                    key={`${d.source}-${d.policyId}-${d.stmt.Sid ?? summarizeStatement(d.stmt)}`}
                    className="border-t border-black/5 pt-1.5 text-xs"
                  >
                    <p className="m-0 font-medium text-[#282331]">{summarizeStatement(d.stmt)}</p>
                    <p className="m-0 font-mono text-[11px] text-[#6e667b]">
                      {d.policyId}
                      {d.stmt.Sid ? ` / ${d.stmt.Sid}` : ''} · {d.source}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-[#ccead5] bg-[#eff8f2] p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="rounded bg-[#e6f4e8] px-2 py-0.5 text-xs font-semibold text-[#0f6234]">
                Allow ({allows.length})
              </span>
              <span className="text-[11px] text-[#6e667b]">Evaluated if no Deny</span>
            </div>
            {allows.length === 0 ? (
              <p className="m-0 text-xs text-[#6e667b]">None</p>
            ) : (
              <div className="flex flex-col gap-2">
                {allows.map((a) => (
                  <div
                    key={`${a.source}-${a.policyId}-${a.stmt.Sid ?? summarizeStatement(a.stmt)}`}
                    className="border-t border-black/5 pt-1.5 text-xs"
                  >
                    <p className="m-0 font-medium text-[#282331]">{summarizeStatement(a.stmt)}</p>
                    <p className="m-0 font-mono text-[11px] text-[#6e667b]">
                      {a.policyId}
                      {a.stmt.Sid ? ` / ${a.stmt.Sid}` : ''} · {a.source}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    );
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
          <h1 className="text-xl font-semibold tracking-tight text-[#282331] sm:text-2xl">
            IAM Access Management
          </h1>
          <p className="m-0 text-xs text-[#6e667b] sm:text-sm">
            Pre-built AWS-style managed presets, bidirectional Visual &amp; JSON policy builder,
            searchable multi-policy attachment, and interactive Policy Simulator.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          Refresh IAM
        </Button>
      </div>

      {notice ? (
        <Alert variant={notice.tone === 'err' ? 'destructive' : 'default'}>
          <AlertTitle>{notice.tone === 'err' ? 'Action failed' : 'Updated'}</AlertTitle>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {status === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertTitle>IAM backend unavailable</AlertTitle>
          <AlertDescription>Could not load /management/v1/iam/* endpoints.</AlertDescription>
        </Alert>
      ) : (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col gap-4">
          <TabsList className="w-fit border-b border-[#ddd5ea] bg-transparent p-0 rounded-none gap-1">
            <TabsTrigger
              value="users"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-[#773ed5] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <Users className="size-3.5" aria-hidden="true" />
              Users ({users.length})
            </TabsTrigger>
            <TabsTrigger
              value="groups"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-[#773ed5] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              Groups ({groups.length})
            </TabsTrigger>
            <TabsTrigger
              value="roles"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-[#773ed5] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              Roles ({roles.length})
            </TabsTrigger>
            <TabsTrigger
              value="policies"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-[#773ed5] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <FileText className="size-3.5" aria-hidden="true" />
              Policies ({policies.length})
            </TabsTrigger>
            <TabsTrigger
              value="simulator"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-[#773ed5] data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <FlaskConical className="size-3.5" aria-hidden="true" />
              Policy Simulator
            </TabsTrigger>
          </TabsList>

          {/* USERS TAB */}
          <TabsContent value="users" className="flex flex-col gap-4">
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  Users &amp; Service Accounts
                </CardTitle>
                <CardDescription className="text-xs">
                  Select a principal to attach pre-built or custom policies, inspect composed rules,
                  or reset local management passwords.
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
                      <TableRow
                        key={u.principalId}
                        className={cn(
                          'cursor-pointer',
                          selectedUserId === u.principalId && 'bg-[#f2ecfc]/60',
                        )}
                        onClick={() => setSelectedUserId(u.principalId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#773ed5]">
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
                          <span
                            className={cn(
                              'rounded px-2 py-0.5 text-xs font-semibold',
                              u.active
                                ? 'bg-[#e6f4e8] text-[#0f6234]'
                                : 'bg-[#fbe9e7] text-[#b02a22]',
                            )}
                          >
                            {u.active ? (u.isAdmin ? 'Active · Admin' : 'Active') : 'Disabled'}
                          </span>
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

            {selectedUser ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]">
                <div className="flex flex-col gap-4">
                  <Card className="border-[#ddd5ea] shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        Attach Policies ·{' '}
                        <span className="font-mono">{selectedUser.principalId}</span>
                      </CardTitle>
                      <CardDescription className="text-xs">
                        Compose multiple managed or custom policies onto this principal.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      {renderPolicyPicker(
                        selectedUser.directPolicyIds,
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/users/write',
                            {
                              action: 'attach-policy',
                              principalId: selectedUser.principalId,
                              policyId,
                            },
                            `Attached ${policyId} to ${selectedUser.principalId}.`,
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/users/write',
                            {
                              action: 'detach-policy',
                              principalId: selectedUser.principalId,
                              policyId,
                            },
                            `Detached ${policyId} from ${selectedUser.principalId}.`,
                          ),
                      )}
                    </CardContent>
                  </Card>
                  {renderComposedBreakdown(
                    selectedUser.directPolicyIds,
                    selectedUser.groups.map((gid) => ({
                      groupId: gid,
                      policyIds: groups.find((g) => g.groupId === gid)?.policyIds ?? [],
                    })),
                  )}
                </div>

                <div className="flex flex-col gap-4">
                  <Card className="border-[#ddd5ea] shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">Principal Controls</CardTitle>
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        className="bg-[#773ed5] text-white hover:bg-[#5f2fb0]"
                        onClick={() => {
                          setSimPrincipal(selectedUser.principalId);
                          setActiveTab('simulator');
                        }}
                      >
                        Test in Simulator
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() =>
                          void mutateIam(
                            '/management/v1/iam/users/write',
                            {
                              action: 'set-active',
                              principalId: selectedUser.principalId,
                              active: !selectedUser.active,
                            },
                            `${selectedUser.active ? 'Disabled' : 'Enabled'} ${selectedUser.principalId}.`,
                          )
                        }
                      >
                        {selectedUser.active ? 'Disable user' : 'Enable user'}
                      </Button>
                    </CardContent>
                  </Card>

                  <Card className="border-[#ddd5ea] shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">Group Memberships</CardTitle>
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-1.5">
                      {groups.map((g) => {
                        const member = selectedUser.groups.includes(g.groupId);
                        return (
                          <button
                            key={g.groupId}
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const nextGroups = member
                                ? selectedUser.groups.filter((x) => x !== g.groupId)
                                : [...selectedUser.groups, g.groupId];
                              void mutateIam(
                                '/management/v1/iam/users/write',
                                {
                                  action: 'set-groups',
                                  principalId: selectedUser.principalId,
                                  groupIds: nextGroups,
                                },
                                `Updated groups for ${selectedUser.principalId}.`,
                              );
                            }}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs',
                              member
                                ? 'border-[#773ed5] bg-[#f2ecfc] font-semibold text-[#4d2390]'
                                : 'border-[#cfc4e0] bg-white text-[#4a4356]',
                            )}
                          >
                            {member ? <Check className="size-3" /> : <Plus className="size-3" />}
                            {g.groupId}
                          </button>
                        );
                      })}
                    </CardContent>
                  </Card>
                </div>
              </div>
            ) : null}
          </TabsContent>

          {/* GROUPS TAB */}
          <TabsContent value="groups" className="flex flex-col gap-4">
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Groups</CardTitle>
                <CardDescription className="text-xs">
                  Attach composable JSON policies to groups so all members inherit them.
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
                      <TableRow
                        key={g.groupId}
                        className={cn(
                          'cursor-pointer',
                          selectedGroupId === g.groupId && 'bg-[#f2ecfc]/60',
                        )}
                        onClick={() => setSelectedGroupId(g.groupId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#773ed5]">
                          {g.groupId}
                        </TableCell>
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

            {selectedGroup ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]">
                <div className="flex flex-col gap-4">
                  <Card className="border-[#ddd5ea] shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        Attach Policies · <span className="font-mono">{selectedGroup.groupId}</span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {renderPolicyPicker(
                        selectedGroup.policyIds,
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/groups/write',
                            { action: 'attach-policy', groupId: selectedGroup.groupId, policyId },
                            `Attached ${policyId} to group ${selectedGroup.groupId}.`,
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/groups/write',
                            { action: 'detach-policy', groupId: selectedGroup.groupId, policyId },
                            `Detached ${policyId} from group ${selectedGroup.groupId}.`,
                          ),
                      )}
                    </CardContent>
                  </Card>
                  {renderComposedBreakdown(selectedGroup.policyIds)}
                </div>
                <Card className="border-[#ddd5ea] shadow-none">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-semibold">Group Members</CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-wrap gap-1.5">
                    {users.map((u) => {
                      const member = selectedGroup.members.includes(u.principalId);
                      return (
                        <button
                          key={u.principalId}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const nextGroups = member
                              ? u.groups.filter((x) => x !== selectedGroup.groupId)
                              : [...u.groups, selectedGroup.groupId];
                            void mutateIam(
                              '/management/v1/iam/users/write',
                              {
                                action: 'set-groups',
                                principalId: u.principalId,
                                groupIds: nextGroups,
                              },
                              `Updated ${selectedGroup.groupId} membership for ${u.principalId}.`,
                            );
                          }}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs',
                            member
                              ? 'border-[#773ed5] bg-[#f2ecfc] font-semibold text-[#4d2390]'
                              : 'border-[#cfc4e0] bg-white text-[#4a4356]',
                          )}
                        >
                          {member ? <Check className="size-3" /> : <Plus className="size-3" />}
                          {u.principalId}
                        </button>
                      );
                    })}
                  </CardContent>
                </Card>
              </div>
            ) : null}
          </TabsContent>

          {/* ROLES TAB */}
          <TabsContent value="roles" className="flex flex-col gap-4">
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Assumable Roles</CardTitle>
                <CardDescription className="text-xs">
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
                      <TableRow
                        key={r.roleId}
                        className={cn(
                          'cursor-pointer',
                          selectedRoleId === r.roleId && 'bg-[#f2ecfc]/60',
                        )}
                        onClick={() => setSelectedRoleId(r.roleId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#773ed5]">
                          {r.roleId}
                        </TableCell>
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

            {selectedRole ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]">
                <div className="flex flex-col gap-4">
                  <Card className="border-[#ddd5ea] shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        Attach Policies · <span className="font-mono">{selectedRole.roleId}</span>
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {renderPolicyPicker(
                        selectedRole.policyIds,
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/roles/write',
                            { action: 'attach-policy', roleId: selectedRole.roleId, policyId },
                            `Attached ${policyId} to role ${selectedRole.roleId}.`,
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/roles/write',
                            { action: 'detach-policy', roleId: selectedRole.roleId, policyId },
                            `Detached ${policyId} from role ${selectedRole.roleId}.`,
                          ),
                      )}
                    </CardContent>
                  </Card>
                  {renderComposedBreakdown(selectedRole.policyIds)}
                </div>
                <Card className="border-[#ddd5ea] shadow-none">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-semibold">Trust Policy</CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <Button
                      size="sm"
                      className="w-fit bg-[#773ed5] text-white hover:bg-[#5f2fb0]"
                      onClick={() => {
                        setSimPrincipal(`role:${selectedRole.roleId}`);
                        setActiveTab('simulator');
                      }}
                    >
                      Simulate as this role
                    </Button>
                    <pre className="overflow-x-auto rounded-lg border border-[#ddd5ea] bg-[#faf8fd] p-3 font-mono text-xs">
                      {JSON.stringify(selectedRole.trustPolicy ?? null, null, 2)}
                    </pre>
                  </CardContent>
                </Card>
              </div>
            ) : null}
          </TabsContent>

          {/* POLICIES TAB */}
          <TabsContent value="policies" className="flex flex-col gap-4">
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">Composable JSON Policies</CardTitle>
                <CardDescription className="text-xs">
                  Attach pre-built managed policies directly, start from a guardrail template, or
                  edit custom policies visually and in live-validated JSON.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg bg-[#ddd5ea] p-0.5 text-xs font-semibold">
                    {(['all', 'custom', 'managed'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setPolicyFilter(f)}
                        className={cn(
                          'rounded-md px-3 py-1 capitalize',
                          policyFilter === f
                            ? 'bg-white text-[#282331] shadow-xs'
                            : 'text-[#4a4356]',
                        )}
                      >
                        {f === 'all' ? 'All policies' : f}
                      </button>
                    ))}
                  </div>
                  <Input
                    value={policySearch}
                    onChange={(e) => setPolicySearch(e.target.value)}
                    placeholder="Filter policies…"
                    className="h-8 max-w-xs text-xs"
                  />
                </div>

                {/* Quick Create Custom Policy with Template Picker */}
                <form
                  className="grid grid-cols-1 gap-2.5 rounded-lg border border-[#ddd5ea] bg-[#f6f3fa] p-3 sm:grid-cols-4 sm:items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newPolicyName.trim()) return;
                    const tpl = IAM_POLICY_TEMPLATES.find((t) => t.id === newPolicyTemplateId);
                    const starter: PolicyDocument = tpl
                      ? tpl.document
                      : {
                          Version: POLICY_DOCUMENT_VERSION,
                          Statement: [
                            {
                              Sid: 'AllowAutoRoute',
                              Effect: 'Allow',
                              Action: ['route:Invoke'],
                              Resource: ['arn:iamrouter::route/auto'],
                            },
                          ],
                        };
                    const pid = newPolicyName.trim();
                    void mutateIam(
                      '/management/v1/iam/policies/write',
                      {
                        action: 'create',
                        policyId: pid,
                        description: newPolicyDesc.trim() || tpl?.description || '',
                        document: starter,
                      },
                      `Created policy ${pid}.`,
                    ).then((ok) => {
                      if (ok) {
                        setNewPolicyName('');
                        setNewPolicyDesc('');
                        setSelectedPolicyId(pid);
                        syncEditorToDocument(starter);
                      }
                    });
                  }}
                >
                  <div className="space-y-1">
                    <Label htmlFor="new-pol-id" className="text-xs">
                      New Policy ID
                    </Label>
                    <Input
                      id="new-pol-id"
                      value={newPolicyName}
                      onChange={(e) => setNewPolicyName(e.target.value)}
                      placeholder="DevGuardrails"
                      className="h-8 bg-white text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="new-pol-tpl" className="text-xs">
                      Starter Template
                    </Label>
                    <select
                      id="new-pol-tpl"
                      value={newPolicyTemplateId}
                      onChange={(e) => setNewPolicyTemplateId(e.target.value)}
                      className="h-8 w-full rounded-md border border-[#cfc4e0] bg-white px-2 text-xs"
                    >
                      <option value="__blank__">Blank Allow Route</option>
                      {IAM_POLICY_TEMPLATES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} ({t.category})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="new-pol-desc" className="text-xs">
                      Description
                    </Label>
                    <Input
                      id="new-pol-desc"
                      value={newPolicyDesc}
                      onChange={(e) => setNewPolicyDesc(e.target.value)}
                      placeholder="Optional description"
                      className="h-8 bg-white text-xs"
                    />
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !newPolicyName.trim()}
                    className="h-8 bg-[#773ed5] text-xs text-white hover:bg-[#5f2fb0]"
                  >
                    <Plus className="size-3.5" />
                    Create Policy
                  </Button>
                </form>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Policy ID</TableHead>
                      <TableHead>Kind</TableHead>
                      <TableHead>Statements</TableHead>
                      <TableHead>Version</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredPolicies.map((p) => (
                      <TableRow
                        key={p.policyId}
                        className={cn(
                          'cursor-pointer',
                          selectedPolicyId === p.policyId && 'bg-[#f2ecfc]/60',
                        )}
                        onClick={() => openPolicy(p)}
                      >
                        <TableCell>
                          <div className="font-mono text-xs font-semibold text-[#773ed5]">
                            {p.policyId}
                          </div>
                          {p.description ? (
                            <div className="text-[11px] text-[#6e667b]">{p.description}</div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <span
                            className={cn(
                              'rounded px-2 py-0.5 text-[11px] font-semibold',
                              p.kind === 'managed'
                                ? 'bg-[#f2ecfc] text-[#773ed5]'
                                : 'bg-[#efe9f7] text-[#4a4356]',
                            )}
                          >
                            {p.kind === 'managed' ? 'Managed' : 'Custom'}
                          </span>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {p.document.Statement.slice(0, 2).map((s) => (
                              <span
                                key={`${p.policyId}-${s.Effect}-${s.Sid ?? summarizeStatement(s)}`}
                                className="inline-flex items-center gap-1 rounded border border-[#ddd5ea] bg-white px-1.5 py-0.5 text-[11px]"
                              >
                                <span
                                  className={cn(
                                    'rounded px-1 font-semibold',
                                    s.Effect === 'Deny'
                                      ? 'bg-[#fbe9e7] text-[#b02a22]'
                                      : 'bg-[#e6f4e8] text-[#0f6234]',
                                  )}
                                >
                                  {s.Effect}
                                </span>
                                <span className="max-w-44 truncate text-[#4a4356]">
                                  {summarizeStatement(s)}
                                </span>
                              </span>
                            ))}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{p.version}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            disabled={busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleClonePolicy(p.policyId, p.description, p.document);
                            }}
                          >
                            Clone
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            {/* Starter Templates & Presets Grid */}
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  Policy Templates &amp; Guardrail Presets
                </CardTitle>
                <CardDescription className="text-xs">
                  Create reusable custom policies in one click from AWS-style templates.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {IAM_POLICY_TEMPLATES.map((tpl) => {
                  const isDeny = tpl.document.Statement[0]?.Effect === 'Deny';
                  return (
                    <div
                      key={tpl.id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-[#ddd5ea] bg-white p-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-mono text-xs font-semibold text-[#282331]">
                            {tpl.id}
                          </span>
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                              isDeny
                                ? 'bg-[#fbe9e7] text-[#b02a22]'
                                : 'bg-[#e6f4e8] text-[#0f6234]',
                            )}
                          >
                            {isDeny ? 'Deny' : 'Allow'}
                          </span>
                        </div>
                        <p className="m-0 text-[11px] leading-relaxed text-[#6e667b]">
                          {tpl.description}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        className="h-7 w-fit text-xs"
                        onClick={() => void handleUseTemplate(tpl.id)}
                      >
                        Use template
                      </Button>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            {/* Bidirectional Visual Builder <-> JSON Editor */}
            {selectedPolicy && editorDoc ? (
              <Card className="border-[#ddd5ea] shadow-none">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="font-mono text-base font-semibold">
                        {selectedPolicy.policyId}
                      </CardTitle>
                      <CardDescription className="text-xs">
                        {selectedPolicy.description || 'Composable JSON policy document'}
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        onClick={() => {
                          const first = editorDoc.Statement[0];
                          const act = asArray(first?.Action)[0];
                          const res = asArray(first?.Resource)[0];
                          if (act && act !== '*') setSimAction(act);
                          if (res && res !== '*') setSimResource(res);
                          if (selectedPolicy.attachedTo?.users[0]) {
                            setSimPrincipal(selectedPolicy.attachedTo.users[0]);
                          }
                          setActiveTab('simulator');
                        }}
                      >
                        <FlaskConical className="size-3.5" />
                        Test in Simulator
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={busy || editorErrors.length > 0}
                        onClick={() => {
                          if (editorErrors.length > 0) return;
                          void handleClonePolicy(
                            selectedPolicy.policyId,
                            selectedPolicy.description,
                            editorDoc,
                          );
                        }}
                      >
                        <Copy className="size-3.5" />
                        Clone as Custom
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {/* Segmented Visual <-> JSON Switch + Validation Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex rounded-lg bg-[#ddd5ea] p-0.5 text-xs font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            if (editorMode === 'json' && editorErrors.length > 0) {
                              setNotice({
                                tone: 'err',
                                text: `Fix JSON validation error first: ${editorErrors[0] ?? ''}`,
                              });
                              return;
                            }
                            setEditorMode('visual');
                          }}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-md px-3 py-1',
                            editorMode === 'visual'
                              ? 'bg-white text-[#282331] shadow-xs'
                              : 'text-[#4a4356]',
                          )}
                        >
                          <Layers className="size-3.5" />
                          Visual Builder
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (editorMode === 'visual') {
                              setEditorJson(JSON.stringify(editorDoc, null, 2));
                            }
                            setEditorMode('json');
                          }}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-md px-3 py-1',
                            editorMode === 'json'
                              ? 'bg-white text-[#282331] shadow-xs'
                              : 'text-[#4a4356]',
                          )}
                        >
                          <Code2 className="size-3.5" />
                          JSON Editor
                        </button>
                      </div>
                      <span
                        className={cn(
                          'rounded px-2 py-0.5 text-xs font-semibold',
                          editorErrors.length === 0
                            ? 'bg-[#e6f4e8] text-[#0f6234]'
                            : 'bg-[#fbe9e7] text-[#b02a22]',
                        )}
                      >
                        {editorErrors.length === 0
                          ? 'Schema valid'
                          : `${editorErrors.length} error(s)`}
                      </span>
                      {readonlyPolicy ? (
                        <span className="rounded bg-[#f2ecfc] px-2 py-0.5 text-xs font-semibold text-[#773ed5]">
                          Managed · Read-only
                        </span>
                      ) : null}
                    </div>

                    {editorMode === 'json' ? (
                      <div className="flex items-center gap-1.5">
                        {!readonlyPolicy ? (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => {
                              try {
                                const parsed = JSON.parse(editorJson);
                                const formatted = JSON.stringify(parsed, null, 2);
                                setEditorJson(formatted);
                                const checked = validatePolicyDocument(parsed);
                                setEditorErrors(checked.valid ? [] : checked.errors);
                                if (checked.valid) {
                                  setEditorDoc(checked.document);
                                  setStatementKeys((prev) => {
                                    const needed = checked.document.Statement.length;
                                    if (prev.length === needed) return prev;
                                    if (prev.length > needed) return prev.slice(0, needed);
                                    return [
                                      ...prev,
                                      ...Array.from({ length: needed - prev.length }, () =>
                                        nextStmtKey(),
                                      ),
                                    ];
                                  });
                                }
                              } catch {
                                setEditorErrors(['Invalid JSON syntax']);
                              }
                            }}
                          >
                            Format JSON
                          </Button>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void navigator.clipboard?.writeText(editorJson)}
                        >
                          Copy JSON
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {editorErrors.length > 0 ? (
                    <Alert variant="destructive">
                      <AlertTitle>Fail-closed validation error</AlertTitle>
                      <AlertDescription>{editorErrors.join(' · ')}</AlertDescription>
                    </Alert>
                  ) : null}

                  {editorMode === 'json' ? (
                    <textarea
                      aria-label="Policy JSON editor"
                      readOnly={readonlyPolicy}
                      spellCheck={false}
                      className="min-h-72 w-full rounded-lg border border-[#ddd5ea] bg-[#282331] p-3.5 font-mono text-xs leading-relaxed text-[#ddd5ea]"
                      value={editorJson}
                      onChange={(e) => handleJsonChange(e.target.value)}
                    />
                  ) : (
                    <div className="flex flex-col gap-3">
                      {editorDoc.Statement.map((stmt, idx) => {
                        const stmtKey = statementKeys[idx] ?? `stmt-fallback-${idx}`;
                        const actions = asArray(stmt.Action);
                        const resources = asArray(stmt.Resource);
                        const condRows = flattenConditions(stmt.Condition);

                        const patchStmt = (nextStmt: PolicyStatementDocument) => {
                          const nextStmts = editorDoc.Statement.map((s, i) =>
                            i === idx ? nextStmt : s,
                          );
                          updateDoc({ ...editorDoc, Statement: nextStmts });
                        };

                        return (
                          <div
                            key={stmtKey}
                            className={cn(
                              'flex flex-col gap-3 rounded-lg border border-[#ddd5ea] border-l-[3px] bg-white p-3.5',
                              stmt.Effect === 'Deny' ? 'border-l-[#c5352c]' : 'border-l-[#1c8a4b]',
                            )}
                          >
                            {/* Statement Header */}
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="inline-flex rounded-lg bg-[#ddd5ea] p-0.5 text-xs font-semibold">
                                {(['Allow', 'Deny'] as const).map((eff) => (
                                  <button
                                    key={eff}
                                    type="button"
                                    disabled={readonlyPolicy}
                                    onClick={() => patchStmt({ ...stmt, Effect: eff })}
                                    className={cn(
                                      'rounded-md px-2.5 py-1',
                                      stmt.Effect === eff
                                        ? eff === 'Allow'
                                          ? 'bg-[#dff3e6] text-[#0f6234] shadow-xs'
                                          : 'bg-[#fbdcd9] text-[#a5221b] shadow-xs'
                                        : 'text-[#4a4356]',
                                    )}
                                  >
                                    {eff}
                                  </button>
                                ))}
                              </div>
                              <Input
                                value={stmt.Sid ?? ''}
                                disabled={readonlyPolicy}
                                placeholder="Statement Sid"
                                className="h-8 flex-1 min-w-40 text-xs font-semibold"
                                onChange={(e) => {
                                  const sid = e.target.value.trim();
                                  const next = { ...stmt };
                                  if (sid) patchStmt({ ...next, Sid: sid });
                                  else {
                                    const { Sid: _drop, ...rest } = next;
                                    patchStmt(rest);
                                  }
                                }}
                              />
                              {!readonlyPolicy ? (
                                <div className="flex items-center gap-1.5">
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-xs"
                                    onClick={() => {
                                      const copy: PolicyStatementDocument = {
                                        ...JSON.parse(JSON.stringify(stmt)),
                                        ...(stmt.Sid ? { Sid: `${stmt.Sid}Copy` } : {}),
                                      };
                                      const next = [...editorDoc.Statement];
                                      next.splice(idx + 1, 0, copy);
                                      const nextKeys = [...statementKeys];
                                      nextKeys.splice(idx + 1, 0, nextStmtKey());
                                      setStatementKeys(nextKeys);
                                      updateDoc({ ...editorDoc, Statement: next });
                                    }}
                                  >
                                    Duplicate
                                  </Button>
                                  {editorDoc.Statement.length > 1 ? (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="h-7 border-[#f0c2be] text-xs text-[#b02a22]"
                                      onClick={() => {
                                        const next = editorDoc.Statement.filter(
                                          (_, i) => i !== idx,
                                        );
                                        setStatementKeys(statementKeys.filter((_, i) => i !== idx));
                                        updateDoc({ ...editorDoc, Statement: next });
                                      }}
                                    >
                                      <Trash2 className="size-3.5" />
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>

                            {/* Actions Row */}
                            <div className="grid grid-cols-1 gap-2 border-t border-[#ebe5f3] pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-[#6e667b]">
                                Actions
                              </span>
                              <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {actions.map((act, aIdx) => (
                                    <span
                                      key={act}
                                      className="inline-flex items-center gap-1 rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 font-mono text-xs"
                                    >
                                      {act}
                                      {!readonlyPolicy ? (
                                        <button
                                          type="button"
                                          className="text-[#8f879c] hover:text-[#282331]"
                                          onClick={() =>
                                            patchStmt({
                                              ...stmt,
                                              Action: actions.filter((_, i) => i !== aIdx),
                                            })
                                          }
                                        >
                                          <X className="size-3" />
                                        </button>
                                      ) : null}
                                    </span>
                                  ))}
                                  {!readonlyPolicy ? (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="h-7 text-xs"
                                      onClick={() =>
                                        setOpenActionPickerIdx(
                                          openActionPickerIdx === idx ? null : idx,
                                        )
                                      }
                                    >
                                      {openActionPickerIdx === idx
                                        ? 'Hide action catalog'
                                        : '+ Choose actions'}
                                    </Button>
                                  ) : null}
                                </div>

                                {!readonlyPolicy && openActionPickerIdx === idx ? (
                                  <div className="flex flex-col gap-2.5 rounded-lg border border-[#ddd5ea] bg-[#f6f3fa] p-3">
                                    <Input
                                      value={actionSearch}
                                      onChange={(e) => setActionSearch(e.target.value)}
                                      placeholder="Search actions (route, model, token, iam…)"
                                      className="h-8 bg-white text-xs"
                                    />
                                    <div className="flex flex-wrap gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          patchStmt({
                                            ...stmt,
                                            Action: actions.includes('*')
                                              ? actions.filter((x) => x !== '*')
                                              : ['*'],
                                          })
                                        }
                                        className={cn(
                                          'rounded-md border px-2 py-1 font-mono text-xs',
                                          actions.includes('*')
                                            ? 'border-[#773ed5] bg-[#f2ecfc] font-semibold text-[#4d2390]'
                                            : 'border-[#cfc4e0] bg-white text-[#4a4356]',
                                        )}
                                      >
                                        * (All actions)
                                      </button>
                                    </div>
                                    {IAM_ACTION_CATEGORIES.map((cat) => {
                                      const q = actionSearch.trim().toLowerCase();
                                      const items = IAM_ACTION_CATALOG.filter(
                                        (a) =>
                                          a.category === cat &&
                                          (!q ||
                                            a.id.toLowerCase().includes(q) ||
                                            a.label.toLowerCase().includes(q)),
                                      );
                                      if (items.length === 0) return null;
                                      const catIds = items.map((i) => i.id);
                                      const allOn = catIds.every((id) => actions.includes(id));
                                      return (
                                        <div key={cat} className="space-y-1">
                                          <div className="flex items-center justify-between text-[11px] font-semibold text-[#6e667b]">
                                            <span>{cat}</span>
                                            <button
                                              type="button"
                                              className="text-[#773ed5] hover:underline"
                                              onClick={() =>
                                                patchStmt({
                                                  ...stmt,
                                                  Action: allOn
                                                    ? actions.filter((x) => !catIds.includes(x))
                                                    : [
                                                        ...new Set([
                                                          ...actions.filter((x) => x !== '*'),
                                                          ...catIds,
                                                        ]),
                                                      ],
                                                })
                                              }
                                            >
                                              {allOn ? 'Clear category' : 'Select all'}
                                            </button>
                                          </div>
                                          <div className="flex flex-wrap gap-1.5">
                                            {items.map((a) => {
                                              const on = actions.includes(a.id);
                                              return (
                                                <button
                                                  key={a.id}
                                                  type="button"
                                                  onClick={() =>
                                                    patchStmt({
                                                      ...stmt,
                                                      Action: on
                                                        ? actions.filter((x) => x !== a.id)
                                                        : [
                                                            ...actions.filter((x) => x !== '*'),
                                                            a.id,
                                                          ],
                                                    })
                                                  }
                                                  className={cn(
                                                    'rounded-md border px-2 py-0.5 font-mono text-xs',
                                                    on
                                                      ? 'border-[#773ed5] bg-[#f2ecfc] font-semibold text-[#4d2390]'
                                                      : 'border-[#cfc4e0] bg-white text-[#4a4356]',
                                                  )}
                                                >
                                                  {a.id}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      );
                                    })}
                                    <div className="flex items-center gap-1.5">
                                      <Input
                                        value={customActionByStmt[stmtKey] ?? ''}
                                        onChange={(e) =>
                                          setCustomActionByStmt((prev) => ({
                                            ...prev,
                                            [stmtKey]: e.target.value,
                                          }))
                                        }
                                        placeholder="Custom wildcard action (e.g., route:*)"
                                        className="h-7 bg-white text-xs"
                                      />
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => {
                                          const v = (customActionByStmt[stmtKey] ?? '').trim();
                                          if (!v || actions.includes(v)) return;
                                          patchStmt({ ...stmt, Action: [...actions, v] });
                                          setCustomActionByStmt((prev) => ({
                                            ...prev,
                                            [stmtKey]: '',
                                          }));
                                        }}
                                      >
                                        + Add
                                      </Button>
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            {/* Resources Row */}
                            <div className="grid grid-cols-1 gap-2 border-t border-[#ebe5f3] pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-[#6e667b]">
                                Resources
                              </span>
                              <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap gap-1.5">
                                  {resources.map((resVal, rIdx) => (
                                    <span
                                      key={resVal}
                                      className="inline-flex items-center gap-1 rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 font-mono text-xs"
                                    >
                                      {resVal}
                                      {!readonlyPolicy ? (
                                        <button
                                          type="button"
                                          className="text-[#8f879c] hover:text-[#282331]"
                                          onClick={() =>
                                            patchStmt({
                                              ...stmt,
                                              Resource: resources.filter((_, i) => i !== rIdx),
                                            })
                                          }
                                        >
                                          <X className="size-3" />
                                        </button>
                                      ) : null}
                                    </span>
                                  ))}
                                </div>
                                {!readonlyPolicy ? (
                                  <>
                                    <div className="flex flex-wrap gap-1.5">
                                      {IAM_RESOURCE_PRESETS.filter(
                                        (p) => !resources.includes(p.value),
                                      )
                                        .slice(0, 8)
                                        .map((preset) => (
                                          <button
                                            key={preset.value}
                                            type="button"
                                            className="rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 text-xs text-[#4a4356] hover:border-[#8f879c]"
                                            onClick={() =>
                                              patchStmt({
                                                ...stmt,
                                                Resource: [...resources, preset.value],
                                              })
                                            }
                                          >
                                            + {preset.label}
                                          </button>
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-1.5">
                                      <Input
                                        value={customResourceByStmt[stmtKey] ?? ''}
                                        onChange={(e) =>
                                          setCustomResourceByStmt((prev) => ({
                                            ...prev,
                                            [stmtKey]: e.target.value,
                                          }))
                                        }
                                        placeholder="Custom resource ARN (e.g., arn:iamrouter::model/openai/*)"
                                        className="h-7 text-xs"
                                      />
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => {
                                          const v = (customResourceByStmt[stmtKey] ?? '').trim();
                                          if (!v || resources.includes(v)) return;
                                          patchStmt({ ...stmt, Resource: [...resources, v] });
                                          setCustomResourceByStmt((prev) => ({
                                            ...prev,
                                            [stmtKey]: '',
                                          }));
                                        }}
                                      >
                                        + Add
                                      </Button>
                                    </div>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            {/* Conditions Row */}
                            <div className="grid grid-cols-1 gap-2 border-t border-[#ebe5f3] pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-[#6e667b]">
                                Conditions
                              </span>
                              <div className="flex flex-col gap-2">
                                {condRows.length === 0 ? (
                                  <span className="text-xs text-[#6e667b]">
                                    Always applies (no conditions).
                                  </span>
                                ) : (
                                  condRows.map((row, cIdx) => {
                                    const opMeta = IAM_CONDITION_OPERATORS.find(
                                      (o) => o.id === row.op,
                                    );
                                    const updateRow = (next: MutableConditionRow) => {
                                      const nextRows = condRows.map((r, i) =>
                                        i === cIdx ? { ...next, edited: true } : r,
                                      );
                                      const built = buildConditionBlockChecked(nextRows);
                                      if (!built.ok) {
                                        setNotice({ tone: 'err', text: built.error });
                                        return;
                                      }
                                      const base = { ...stmt };
                                      if (built.condition) {
                                        patchStmt({ ...base, Condition: built.condition });
                                      } else {
                                        const { Condition: _drop, ...rest } = base;
                                        patchStmt(rest);
                                      }
                                    };
                                    return (
                                      <div
                                        key={`${row.op}-${row.key}`}
                                        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[#ddd5ea] bg-[#f6f3fa] p-1.5"
                                      >
                                        <select
                                          disabled={readonlyPolicy}
                                          value={row.op}
                                          onChange={(e) =>
                                            updateRow({
                                              ...row,
                                              op: e.target.value as ConditionOperator,
                                            })
                                          }
                                          className="h-7 rounded border border-[#cfc4e0] bg-white px-2 text-xs"
                                        >
                                          {IAM_CONDITION_OPERATORS.map((op) => (
                                            <option key={op.id} value={op.id}>
                                              {op.label}
                                            </option>
                                          ))}
                                        </select>
                                        <select
                                          disabled={readonlyPolicy}
                                          value={row.key}
                                          onChange={(e) => {
                                            const nextKeyId = e.target.value;
                                            const km = IAM_CONDITION_KEYS.find(
                                              (k) => k.id === nextKeyId,
                                            );
                                            const targetType = km?.valueType ?? 'string';
                                            const unusedOp = pickUnusedOperatorForKey(
                                              condRows,
                                              nextKeyId,
                                              targetType,
                                              cIdx,
                                            );
                                            if (!unusedOp) {
                                              setNotice({
                                                tone: 'err',
                                                text: `Condition for "${nextKeyId}" already exists with all matching operators on this statement.`,
                                              });
                                              return;
                                            }
                                            updateRow({
                                              key: nextKeyId,
                                              op: unusedOp,
                                              val: km?.placeholder ?? row.val,
                                            });
                                          }}
                                          className="h-7 rounded border border-[#cfc4e0] bg-white px-2 font-mono text-xs"
                                        >
                                          {IAM_CONDITION_KEYS.map((ck) => (
                                            <option key={ck.id} value={ck.id}>
                                              {ck.id}
                                            </option>
                                          ))}
                                          {!IAM_CONDITION_KEYS.some((k) => k.id === row.key) ? (
                                            <option value={row.key}>{row.key}</option>
                                          ) : null}
                                        </select>
                                        {opMeta?.valueType === 'boolean' ? (
                                          <select
                                            disabled={readonlyPolicy}
                                            value={row.val === 'false' ? 'false' : 'true'}
                                            onChange={(e) =>
                                              updateRow({ ...row, val: e.target.value })
                                            }
                                            className="h-7 rounded border border-[#cfc4e0] bg-white px-2 text-xs"
                                          >
                                            <option value="true">true</option>
                                            <option value="false">false</option>
                                          </select>
                                        ) : (
                                          <ConditionValueInput
                                            disabled={readonlyPolicy}
                                            value={row.val}
                                            valueType={opMeta?.valueType ?? 'string'}
                                            onCommit={(nextVal) =>
                                              updateRow({ ...row, val: nextVal })
                                            }
                                          />
                                        )}
                                        {!readonlyPolicy ? (
                                          <button
                                            type="button"
                                            className="rounded p-1 text-[#8f879c] hover:bg-[#ddd5ea] hover:text-[#282331]"
                                            onClick={() => {
                                              const nextRows = condRows.filter(
                                                (_, i) => i !== cIdx,
                                              );
                                              const built = buildConditionBlockChecked(nextRows);
                                              if (!built.ok) {
                                                setNotice({ tone: 'err', text: built.error });
                                                return;
                                              }
                                              const base = { ...stmt };
                                              if (built.condition) {
                                                patchStmt({ ...base, Condition: built.condition });
                                              } else {
                                                const { Condition: _drop, ...rest } = base;
                                                patchStmt(rest);
                                              }
                                            }}
                                          >
                                            <X className="size-3.5" />
                                          </button>
                                        ) : null}
                                      </div>
                                    );
                                  })
                                )}
                                {!readonlyPolicy ? (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 w-fit text-xs"
                                    onClick={() => {
                                      const nextRow = pickNextUnusedConditionRow(condRows);
                                      if (!nextRow) {
                                        setNotice({
                                          tone: 'err',
                                          text: 'All catalog condition (operator, key) combinations already exist on this statement.',
                                        });
                                        return;
                                      }
                                      const built = buildConditionBlockChecked([
                                        ...condRows,
                                        nextRow,
                                      ]);
                                      if (!built.ok) {
                                        setNotice({ tone: 'err', text: built.error });
                                        return;
                                      }
                                      if (built.condition) {
                                        patchStmt({ ...stmt, Condition: built.condition });
                                      }
                                    }}
                                  >
                                    + Add condition
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {/* Quick Rule Blocks Bar */}
                      {!readonlyPolicy ? (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-[#cfc4e0] bg-[#faf8fd] p-3">
                          <span className="mr-1 text-xs font-semibold text-[#282331]">
                            Quick rule blocks
                          </span>
                          {(
                            [
                              [
                                'Allow Route',
                                {
                                  Sid: 'AllowRoute',
                                  Effect: 'Allow',
                                  Action: ['route:Invoke'],
                                  Resource: ['arn:iamrouter::route/auto'],
                                },
                              ],
                              [
                                'Daily Budget Cap (Deny)',
                                {
                                  Sid: 'StopAtBudget',
                                  Effect: 'Deny',
                                  Action: 'route:Invoke',
                                  Resource: 'arn:iamrouter::route/*',
                                  Condition: {
                                    NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 },
                                  },
                                },
                              ],
                              [
                                'Deny High-Cost Models',
                                {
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
                                },
                              ],
                              [
                                'Rate Limit (Deny)',
                                {
                                  Sid: 'SlowDown',
                                  Effect: 'Deny',
                                  Action: 'route:Invoke',
                                  Resource: 'arn:iamrouter::route/*',
                                  Condition: {
                                    NumericGreaterThan: { 'iam:RequestsLastMinute': 30 },
                                  },
                                },
                              ],
                            ] as readonly [string, PolicyStatementDocument][]
                          ).map(([label, block]) => (
                            <button
                              key={label}
                              type="button"
                              className="rounded-full border border-[#cfc4e0] bg-white px-2.5 py-0.5 text-xs font-medium text-[#282331] hover:border-[#8f879c]"
                              onClick={() => {
                                setStatementKeys((prev) => [...prev, nextStmtKey()]);
                                updateDoc({
                                  ...editorDoc,
                                  Statement: [...editorDoc.Statement, block],
                                });
                              }}
                            >
                              + {label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}

                  {/* v4 Sticky Save / Impact Preview Bar */}
                  {!readonlyPolicy ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#773ed5] px-4 py-3 text-white">
                      <div>
                        <p className="m-0 text-xs font-semibold">
                          {editorJson !== editorBaseline
                            ? 'Unsaved policy changes'
                            : `Editing ${selectedPolicy.policyId} (${selectedPolicy.version})`}
                        </p>
                        <p className="m-0 text-[11px] text-[#b9a8d6]">
                          Creates an immutable version and activates it atomically.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || editorErrors.length > 0}
                          className="h-7 border-[#6e667b] bg-transparent text-xs text-white hover:bg-[#282331] hover:text-white"
                          onClick={async () => {
                            const res = await mutateIam(
                              '/management/v1/iam/policies/write',
                              {
                                action: 'create-version',
                                policyId: selectedPolicy.policyId,
                                document: editorDoc,
                                dryRun: true,
                              },
                              'Computed dry-run impact preview.',
                            );
                            if (res && Array.isArray(res.impacts)) {
                              setImpactPreview(res.impacts.map(String));
                            }
                          }}
                        >
                          Preview impact
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy || editorErrors.length > 0}
                          className="h-7 bg-white text-xs font-semibold text-[#282331] hover:bg-[#f2ecfc]"
                          onClick={() =>
                            void mutateIam(
                              '/management/v1/iam/policies/write',
                              {
                                action: 'create-version',
                                policyId: selectedPolicy.policyId,
                                document: editorDoc,
                                setAsDefault: true,
                              },
                              `Saved and activated new version of ${selectedPolicy.policyId}.`,
                            ).then((ok) => {
                              if (ok) setEditorBaseline(JSON.stringify(editorDoc, null, 2));
                            })
                          }
                        >
                          Save new version &amp; apply
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {impactPreview !== null ? (
                    <Alert>
                      <AlertTitle>Impact preview</AlertTitle>
                      <AlertDescription>
                        {impactPreview.length === 0
                          ? 'No effective permission changes detected on probed resources.'
                          : impactPreview.join(' · ')}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {/* Attached Entities */}
                  <div className="rounded-lg border border-[#ddd5ea] bg-[#faf8fd] p-3">
                    <p className="m-0 mb-2 text-xs font-semibold text-[#282331]">
                      Attached Entities
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(selectedPolicy.attachedTo?.users ?? []).map((uid) => (
                        <button
                          key={`u-${uid}`}
                          type="button"
                          className="rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 font-mono text-xs text-[#773ed5] hover:underline"
                          onClick={() => {
                            setSelectedUserId(uid);
                            setActiveTab('users');
                          }}
                        >
                          User · {uid}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.groups ?? []).map((gid) => (
                        <button
                          key={`g-${gid}`}
                          type="button"
                          className="rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 font-mono text-xs text-[#773ed5] hover:underline"
                          onClick={() => {
                            setSelectedGroupId(gid);
                            setActiveTab('groups');
                          }}
                        >
                          Group · {gid}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.roles ?? []).map((rid) => (
                        <button
                          key={`r-${rid}`}
                          type="button"
                          className="rounded-md border border-[#cfc4e0] bg-white px-2 py-0.5 font-mono text-xs text-[#773ed5] hover:underline"
                          onClick={() => {
                            setSelectedRoleId(rid);
                            setActiveTab('roles');
                          }}
                        >
                          Role · {rid}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.users.length ?? 0) +
                        (selectedPolicy.attachedTo?.groups.length ?? 0) +
                        (selectedPolicy.attachedTo?.roles.length ?? 0) ===
                      0 ? (
                        <span className="text-xs text-[#6e667b]">
                          Not attached to any user, group, or role yet.
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Immutable Policy Versions & Rollback */}
                  {(selectedPolicy.versions?.length ?? 0) > 0 ? (
                    <div className="rounded-lg border border-[#ddd5ea] bg-white p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <p className="m-0 text-xs font-semibold text-[#282331]">Policy Versions</p>
                        <span className="font-mono text-[11px] text-[#6e667b]">
                          {selectedPolicy.versions?.length ?? 0} VERSIONS
                        </span>
                      </div>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">Version</TableHead>
                            <TableHead className="text-xs">Author</TableHead>
                            <TableHead className="text-xs">Status</TableHead>
                            <TableHead className="text-right text-xs">Action</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {(selectedPolicy.versions ?? []).map((v) => {
                            const isDef = v.versionNumber === selectedPolicy.defaultVersion;
                            return (
                              <TableRow key={`${selectedPolicy.policyId}-v-${v.versionNumber}`}>
                                <TableCell className="font-mono text-xs font-semibold">
                                  {v.versionLabel}
                                </TableCell>
                                <TableCell className="font-mono text-xs text-[#6e667b]">
                                  {v.createdBy}
                                </TableCell>
                                <TableCell>
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 text-[11px] font-semibold',
                                      isDef
                                        ? 'bg-[#e6f4e8] text-[#0f6234]'
                                        : 'bg-[#f2ecfc] text-[#6e667b]',
                                    )}
                                  >
                                    {isDef ? 'Default (Active)' : 'Archived'}
                                  </span>
                                </TableCell>
                                <TableCell className="text-right">
                                  {!isDef && !readonlyPolicy ? (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={busy}
                                      className="h-7 text-xs"
                                      onClick={() =>
                                        void mutateIam(
                                          '/management/v1/iam/policies/write',
                                          {
                                            action: 'set-default',
                                            policyId: selectedPolicy.policyId,
                                            versionNumber: v.versionNumber,
                                          },
                                          `Switched ${selectedPolicy.policyId} default to ${v.versionLabel}.`,
                                        ).then((res) => {
                                          if (res && v.document) {
                                            syncEditorToDocument(v.document);
                                          }
                                        })
                                      }
                                    >
                                      Set as default
                                    </Button>
                                  ) : (
                                    <span className="text-xs text-[#6e667b]">
                                      {isDef ? 'Active' : 'Read-only'}
                                    </span>
                                  )}
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}
          </TabsContent>

          {/* POLICY SIMULATOR TAB */}
          <TabsContent value="simulator">
            <Card className="border-[#ddd5ea] shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  Interactive Policy Simulator
                </CardTitle>
                <CardDescription className="text-xs">
                  Evaluate Allow / Explicit Deny / Implicit Deny across all attached policies with
                  exact statement provenance.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(0,1.7fr)]">
                  <div className="flex flex-col gap-3 rounded-lg border border-[#ddd5ea] bg-[#f6f3fa] p-3.5">
                    <div className="space-y-1">
                      <Label htmlFor="sim-principal" className="text-xs">
                        Principal (User or Role)
                      </Label>
                      <select
                        id="sim-principal"
                        value={simPrincipal}
                        onChange={(e) => setSimPrincipal(e.target.value)}
                        className="h-8 w-full rounded-md border border-[#cfc4e0] bg-white px-2 font-mono text-xs"
                      >
                        {users.map((u) => (
                          <option key={u.principalId} value={u.principalId}>
                            User: {u.principalId}
                          </option>
                        ))}
                        {roles.map((r) => (
                          <option key={`role:${r.roleId}`} value={`role:${r.roleId}`}>
                            Role: {r.roleId}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="sim-action" className="text-xs">
                        Action
                      </Label>
                      <Input
                        id="sim-action"
                        value={simAction}
                        onChange={(e) => setSimAction(e.target.value)}
                        className="h-8 bg-white font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="sim-resource" className="text-xs">
                        Resource
                      </Label>
                      <Input
                        id="sim-resource"
                        value={simResource}
                        onChange={(e) => setSimResource(e.target.value)}
                        className="h-8 bg-white font-mono text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          'iam:SpendTodayUsd',
                          'iam:RequestsLastMinute',
                          'iam:InputTokens',
                          'iam:SourceIp',
                        ] as const
                      ).map((k) => (
                        <div key={k} className="space-y-1">
                          <Label htmlFor={`sim-${k}`} className="font-mono text-[11px]">
                            {k}
                          </Label>
                          <Input
                            id={`sim-${k}`}
                            value={simContext[k] ?? ''}
                            placeholder="optional"
                            className="h-8 bg-white font-mono text-xs"
                            onChange={(e) =>
                              setSimContext((prev) => ({ ...prev, [k]: e.target.value }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                    <Button
                      className="bg-[#773ed5] text-white hover:bg-[#5f2fb0]"
                      onClick={() => void runSimulation()}
                    >
                      <Shield className="size-4" />
                      Run simulation
                    </Button>
                  </div>

                  <div className="flex flex-col gap-3">
                    {simError ? (
                      <Alert variant="destructive">
                        <AlertTitle>Simulation error</AlertTitle>
                        <AlertDescription>{simError}</AlertDescription>
                      </Alert>
                    ) : null}

                    {simResult ? (
                      <>
                        <div
                          className={cn(
                            'flex items-start gap-3 rounded-lg border p-3.5',
                            simResult.effect === 'Allow'
                              ? 'border-[#a9dec0] bg-[#e4f4ea] text-[#0d5229]'
                              : simResult.reason === 'explicit-deny'
                                ? 'border-[#f3bab5] bg-[#fce4e2] text-[#861c16]'
                                : 'border-[#cfc4e0] bg-[#e6dff0] text-[#3a3247]',
                          )}
                        >
                          {simResult.effect === 'Allow' ? (
                            <ShieldCheck className="mt-0.5 size-5 shrink-0" />
                          ) : (
                            <ShieldAlert className="mt-0.5 size-5 shrink-0" />
                          )}
                          <div>
                            <p className="m-0 text-sm font-bold">
                              {simResult.effect === 'Allow'
                                ? 'ALLOW'
                                : simResult.reason === 'explicit-deny'
                                  ? 'EXPLICIT DENY'
                                  : 'IMPLICIT DENY'}
                            </p>
                            <p className="m-0 mt-0.5 font-mono text-xs">
                              {simResult.decidingStatement
                                ? `Decided by ${simResult.decidingStatement.policyId} (${simResult.decidingStatement.policyVersion}) / ${simResult.decidingStatement.sid ?? 'statement'} via ${simResult.decidingStatement.source}`
                                : `Reason: ${simResult.reason}`}
                            </p>
                          </div>
                        </div>

                        {/* v4 4-Step Evaluation Pipeline */}
                        <ol className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
                          {[
                            {
                              label: '1. Status',
                              detail: simResult.reason === 'inactive' ? 'Disabled' : 'Active',
                              cls:
                                simResult.reason === 'inactive'
                                  ? 'border-[#c5352c] text-[#861c16]'
                                  : 'border-[#8f879c] text-[#282331]',
                            },
                            {
                              label: '2. Explicit Deny',
                              detail: `${simResult.statements.filter((s) => s.effect === 'Deny' && s.match === 'matched').length} matched`,
                              cls:
                                simResult.reason === 'explicit-deny'
                                  ? 'border-[#c5352c] text-[#861c16]'
                                  : 'border-[#8f879c] text-[#282331]',
                            },
                            {
                              label: '3. Allow',
                              detail: `${simResult.statements.filter((s) => s.effect === 'Allow' && s.match === 'matched').length} matched`,
                              cls:
                                simResult.effect === 'Allow'
                                  ? 'border-[#1c8a4b] text-[#0d5229]'
                                  : 'border-[#ddd5ea] text-[#6e667b]',
                            },
                            {
                              label: '4. Implicit Deny',
                              detail:
                                simResult.reason === 'implicit-deny'
                                  ? 'Default deny'
                                  : 'Not reached',
                              cls:
                                simResult.reason === 'implicit-deny'
                                  ? 'border-[#6e667b] text-[#282331]'
                                  : 'border-[#ddd5ea] text-[#6e667b]',
                            },
                          ].map((st) => (
                            <li key={st.label} className={cn('border-t-[3px] pt-1.5', st.cls)}>
                              <strong className="block text-xs">{st.label}</strong>
                              <span className="text-[11px]">{st.detail}</span>
                            </li>
                          ))}
                        </ol>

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
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 text-[11px] font-semibold',
                                      st.effect === 'Allow'
                                        ? 'bg-[#e6f4e8] text-[#0f6234]'
                                        : 'bg-[#fbe9e7] text-[#b02a22]',
                                    )}
                                  >
                                    {st.effect}
                                  </span>
                                </TableCell>
                                <TableCell className="font-mono text-xs">{st.match}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </>
                    ) : (
                      <div className="grid place-items-center rounded-lg border border-dashed border-[#cfc4e0] bg-[#faf8fd] p-10 text-center text-xs text-[#6e667b]">
                        Choose a principal, action, and resource to evaluate effective IAM policy
                        decisions.
                      </div>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </section>
  );
}
