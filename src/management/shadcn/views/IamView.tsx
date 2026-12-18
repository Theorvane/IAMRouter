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
import { useI18n } from '../lib/preferences.tsx';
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
      className="h-7 w-40 bg-background font-mono text-xs"
    />
  );
}

function asArray(value: string | readonly string[] | undefined): string[] {
  if (!value) return [];
  return Array.isArray(value) ? [...value] : [value as string];
}

function shortResource(res: string, allResourcesLabel: string): string {
  return res === '*' ? allResourcesLabel : res.replace(/^arn:iamrouter::/u, '');
}

function summarizeStatement(
  stmt: PolicyStatementDocument,
  allResourcesLabel: string,
  formatIf: (keys: string) => string,
): string {
  const acts = asArray(stmt.Action);
  const ress = asArray(stmt.Resource);
  const actText = acts.slice(0, 2).join(', ') + (acts.length > 2 ? ` +${acts.length - 2}` : '');
  const resText =
    ress
      .slice(0, 2)
      .map((r) => shortResource(r, allResourcesLabel))
      .join(', ') + (ress.length > 2 ? ` +${ress.length - 2}` : '');
  const condKeys = stmt.Condition ? Object.keys(stmt.Condition) : [];
  return `${actText || '—'} → ${resText || '*'}${condKeys.length > 0 ? ` · ${formatIf(condKeys.join(', '))}` : ''}`;
}

export function IamView({
  request,
  canWrite = false,
  currentPrincipalId,
  onUnauthenticated,
}: IamViewProps) {
  const { t, tDynamic } = useI18n();
  const summarizeStmt = useCallback(
    (stmt: PolicyStatementDocument) =>
      summarizeStatement(stmt, t('iam.allResources'), (keys) => t('iam.summaryIf', { keys })),
    [t],
  );
  const policyDesc = useCallback(
    (p: Pick<IamPolicyRow, 'policyId' | 'kind' | 'description'>) =>
      p.kind === 'managed'
        ? tDynamic(`managedPolicy.${p.policyId}.desc`, p.description)
        : p.description,
    [tDynamic],
  );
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
                ? t('iam.conflictDetail')
                : t('iam.requestFailedHttp', { status: res.status }),
          });
          return null;
        }
        const data = (await res.json()) as Record<string, unknown>;
        setNotice({ tone: 'ok', text: successText });
        await loadAll();
        return data;
      } catch {
        setNotice({ tone: 'err', text: t('iam.mutationRequestFailed') });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, loadAll, onUnauthenticated, request, t],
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
      setEditorErrors([t('iam.invalidJsonSyntax')]);
    }
  };

  const handleClonePolicy = async (sourceId: string, desc: string, doc: PolicyDocument) => {
    const nextId = uniquePolicyId(`${sourceId}-Custom`);
    const created = await mutateIam(
      '/management/v1/iam/policies/write',
      {
        action: 'create',
        policyId: nextId,
        description: desc
          ? t('iam.cloneDescWithSource', { sourceId, desc })
          : t('iam.cloneDescOnly', { sourceId }),
        document: doc,
      },
      t('iam.clonedNotice', { sourceId, nextId }),
    );
    if (created) {
      setSelectedPolicyId(nextId);
      syncEditorToDocument(doc);
      setActiveTab('policies');
    }
  };

  const handleUseTemplate = async (templateId: string) => {
    const tpl = IAM_POLICY_TEMPLATES.find((tmpl) => tmpl.id === templateId);
    if (!tpl) return;
    const nextId = uniquePolicyId(tpl.id);
    const tplName = tDynamic(`template.${tpl.id}.name`, tpl.name);
    const tplDesc = tDynamic(`template.${tpl.id}.desc`, tpl.description);
    const created = await mutateIam(
      '/management/v1/iam/policies/write',
      {
        action: 'create',
        policyId: nextId,
        description: tplDesc,
        document: tpl.document,
      },
      t('iam.createdFromTemplateNotice', { policyId: nextId, templateId: tplName }),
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
        text: t('account.errPasswordBytes'),
      });
      return;
    }
    if (resetPassword !== resetConfirm) {
      setResetNotice({ kind: 'error', text: t('iam.errPasswordConfirmMismatch') });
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
                ? t('iam.resetPasswordForbidden')
                : t('iam.resetPasswordFailedHttp', { status: res.status });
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
        text: t('iam.resetPasswordSuccess', { principalId: target, count: revoked }),
      });
      setResetTarget(null);
    } catch {
      setResetNotice({ kind: 'error', text: t('iam.resetPasswordRequestFailed') });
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
        setSimError(t('iam.simFailedHttp', { status: res.status }));
        return;
      }
      setSimResult((await res.json()) as SimulationOutcome);
    } catch {
      setSimError(t('iam.simRequestFailed'));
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
              className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={pickerSearch}
              onChange={(e) => setPickerSearch(e.target.value)}
              placeholder={t('iam.pickerSearchPlaceholder')}
              className="h-8 pl-8 text-xs"
            />
          </div>
          <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs font-semibold">
            {(['all', 'managed', 'custom'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setPickerKind(k)}
                className={cn(
                  'rounded-md px-2.5 py-1',
                  pickerKind === k
                    ? 'bg-card text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {k === 'all'
                  ? t('common.all')
                  : k === 'managed'
                    ? t('common.managed')
                    : t('common.custom')}
              </button>
            ))}
          </div>
        </div>
        <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto pr-1">
          {matched.map((p) => {
            const attached = attachedIds.includes(p.policyId);
            const allowCount = p.document.Statement.filter((s) => s.Effect === 'Allow').length;
            const denyCount = p.document.Statement.filter((s) => s.Effect === 'Deny').length;
            const descText = policyDesc(p);
            return (
              <div
                key={p.policyId}
                className={cn(
                  'flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-xs',
                  attached
                    ? 'border-blue-300 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/35'
                    : 'border-border bg-card',
                )}
              >
                <div className="flex flex-col gap-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      className="font-mono font-semibold text-[#2457c5] dark:text-blue-400 hover:underline"
                      onClick={() => openPolicy(p)}
                    >
                      {p.policyId}
                    </button>
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[11px] font-semibold',
                        p.kind === 'managed'
                          ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200'
                          : 'bg-muted text-muted-foreground',
                      )}
                    >
                      {p.kind === 'managed' ? t('common.managed') : t('common.custom')}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {p.version}
                    </span>
                    {allowCount > 0 ? (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                        {t('iam.allowCountBadge', { count: allowCount })}
                      </span>
                    ) : null}
                    {denyCount > 0 ? (
                      <span className="rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-800 dark:bg-red-950/60 dark:text-red-200">
                        {t('iam.denyCountBadge', { count: denyCount })}
                      </span>
                    ) : null}
                  </div>
                  <p className="m-0 text-muted-foreground">
                    {descText ||
                      (p.document.Statement[0]
                        ? summarizeStmt(p.document.Statement[0])
                        : t('iam.noStatements'))}
                  </p>
                </div>
                {attached ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    className="h-7 border-red-300 text-xs text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950/50"
                    onClick={() => onDetach(p.policyId)}
                  >
                    {t('common.detach')}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy}
                    className="h-7 text-xs"
                    onClick={() => onAttach(p.policyId)}
                  >
                    {t('common.attach')}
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
    for (const pid of policyIds) add(t('common.direct'), pid);
    for (const grp of extraGroups) {
      for (const pid of grp.policyIds) add(t('iam.groupSource', { groupId: grp.groupId }), pid);
    }
    const denies = items.filter((x) => x.stmt.Effect === 'Deny');
    const allows = items.filter((x) => x.stmt.Effect === 'Allow');
    return (
      <Card className="border-border shadow-none">
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold">{t('iam.composedTitle')}</CardTitle>
          <CardDescription className="text-xs">{t('iam.composedDesc')}</CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-lg border border-red-200 bg-red-50/70 p-3 dark:border-red-900 dark:bg-red-950/35">
            <div className="mb-2 flex items-center justify-between">
              <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800 dark:bg-red-950/80 dark:text-red-200">
                {t('iam.composedExplicitDenyCount', { count: denies.length })}
              </span>
              <span className="text-[11px] text-muted-foreground">{t('iam.evaluatedFirst')}</span>
            </div>
            {denies.length === 0 ? (
              <p className="m-0 text-xs text-muted-foreground">{t('common.none')}</p>
            ) : (
              <div className="flex flex-col gap-2">
                {denies.map((d) => (
                  <div
                    key={`${d.source}-${d.policyId}-${d.stmt.Sid ?? summarizeStmt(d.stmt)}`}
                    className="border-t border-border/60 pt-1.5 text-xs"
                  >
                    <p className="m-0 font-medium text-foreground">{summarizeStmt(d.stmt)}</p>
                    <p className="m-0 font-mono text-[11px] text-muted-foreground">
                      {d.policyId}
                      {d.stmt.Sid ? ` / ${d.stmt.Sid}` : ''} · {d.source}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 dark:border-emerald-900 dark:bg-emerald-950/35">
            <div className="mb-2 flex items-center justify-between">
              <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-200">
                {t('iam.composedAllowCount', { count: allows.length })}
              </span>
              <span className="text-[11px] text-muted-foreground">
                {t('iam.evaluatedIfNoDeny')}
              </span>
            </div>
            {allows.length === 0 ? (
              <p className="m-0 text-xs text-muted-foreground">{t('common.none')}</p>
            ) : (
              <div className="flex flex-col gap-2">
                {allows.map((a) => (
                  <div
                    key={`${a.source}-${a.policyId}-${a.stmt.Sid ?? summarizeStmt(a.stmt)}`}
                    className="border-t border-border/60 pt-1.5 text-xs"
                  >
                    <p className="m-0 font-medium text-foreground">{summarizeStmt(a.stmt)}</p>
                    <p className="m-0 font-mono text-[11px] text-muted-foreground">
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
        <AlertTitle>{t('iam.deniedTitle')}</AlertTitle>
        <AlertDescription>{t('iam.deniedDesc')}</AlertDescription>
      </Alert>
    );
  }

  return (
    <section aria-label={t('iam.title')} className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
            {t('iam.shadcnTitle')}
          </h1>
          <p className="m-0 text-xs text-muted-foreground sm:text-sm">
            {t('iam.shadcnHeaderSubtitle')}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void loadAll()}>
          {t('iam.refreshIam')}
        </Button>
      </div>

      {notice ? (
        <Alert variant={notice.tone === 'err' ? 'destructive' : 'default'}>
          <AlertTitle>
            {notice.tone === 'err' ? t('iam.noticeActionFailed') : t('iam.noticeUpdated')}
          </AlertTitle>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {status === 'unavailable' ? (
        <Alert variant="destructive">
          <AlertTitle>{t('iam.unavailableTitle')}</AlertTitle>
          <AlertDescription>{t('iam.unavailableDesc')}</AlertDescription>
        </Alert>
      ) : (
        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex flex-col gap-4">
          <TabsList className="w-fit border-b border-border bg-transparent p-0 rounded-none gap-1">
            <TabsTrigger
              value="users"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <Users className="size-3.5" aria-hidden="true" />
              {t('iam.tabUsers', { count: users.length })}
            </TabsTrigger>
            <TabsTrigger
              value="groups"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              {t('iam.tabGroups', { count: groups.length })}
            </TabsTrigger>
            <TabsTrigger
              value="roles"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              {t('iam.tabRoles', { count: roles.length })}
            </TabsTrigger>
            <TabsTrigger
              value="policies"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <FileText className="size-3.5" aria-hidden="true" />
              {t('iam.tabPolicies', { count: policies.length })}
            </TabsTrigger>
            <TabsTrigger
              value="simulator"
              className="rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-semibold data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none"
            >
              <FlaskConical className="size-3.5" aria-hidden="true" />
              {t('iam.tabSimulator')}
            </TabsTrigger>
          </TabsList>

          {/* USERS TAB */}
          <TabsContent value="users" className="flex flex-col gap-4">
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  {t('iam.usersAndServicesTitle')}
                </CardTitle>
                <CardDescription className="text-xs">{t('iam.usersDesc')}</CardDescription>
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
                      <TableHead>{t('iam.colPrincipalId')}</TableHead>
                      <TableHead>{t('account.fieldKind')}</TableHead>
                      <TableHead>{t('iam.colGroups')}</TableHead>
                      <TableHead>{t('iam.colDirectPolicies')}</TableHead>
                      <TableHead>{t('overview.shadcn.colStatus')}</TableHead>
                      {canWrite ? <TableHead>{t('iam.colLocalPassword')}</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((u) => (
                      <TableRow
                        key={u.principalId}
                        className={cn(
                          'cursor-pointer',
                          selectedUserId === u.principalId && 'bg-blue-50/70 dark:bg-blue-950/35',
                        )}
                        onClick={() => setSelectedUserId(u.principalId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#2457c5] dark:text-blue-400">
                          {u.principalId}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">
                            {u.kind === 'service' ? t('common.service') : t('common.human')}
                          </Badge>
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
                                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                                : 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200',
                            )}
                          >
                            {u.active
                              ? u.isAdmin
                                ? t('iam.activeAdmin')
                                : t('common.active')
                              : t('common.disabled')}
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
                                {t('iam.resetPasswordBtn')}
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                {u.kind === 'service'
                                  ? t('common.service')
                                  : t('iam.noLocalPasswordShort')}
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
                          {t('iam.resetPasswordForTitle', { target: resetTarget })}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {t('iam.resetPasswordScryptDesc')}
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
                        {t('common.cancel')}
                      </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor="iam-reset-pw">{t('account.newPassword')}</Label>
                        <Input
                          id="iam-reset-pw"
                          type="password"
                          autoComplete="new-password"
                          placeholder={t('login.signupPasswordPlaceholder')}
                          value={resetPassword}
                          onChange={(e) => setResetPassword(e.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="iam-reset-pw-confirm">
                          {t('account.confirmNewPassword')}
                        </Label>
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
                        {resetBusy ? t('iam.resettingPassword') : t('iam.resetUserPasswordBtn')}
                      </Button>
                    </div>
                  </form>
                ) : null}
              </CardContent>
            </Card>

            {selectedUser ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,1fr)]">
                <div className="flex flex-col gap-4">
                  <Card className="border-border shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        {t('iam.attachPoliciesFor', { target: selectedUser.principalId })}
                      </CardTitle>
                      <CardDescription className="text-xs">
                        {t('iam.attachPoliciesDesc')}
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
                            t('iam.attachedTo', { policyId, target: selectedUser.principalId }),
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/users/write',
                            {
                              action: 'detach-policy',
                              principalId: selectedUser.principalId,
                              policyId,
                            },
                            t('iam.detachedFrom', { policyId, target: selectedUser.principalId }),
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
                  <Card className="border-border shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        {t('iam.principalControls')}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          setSimPrincipal(selectedUser.principalId);
                          setActiveTab('simulator');
                        }}
                      >
                        {t('iam.testInSimulator')}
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
                            t(
                              selectedUser.active
                                ? 'iam.disabledTargetNotice'
                                : 'iam.enabledTargetNotice',
                              { principalId: selectedUser.principalId },
                            ),
                          )
                        }
                      >
                        {selectedUser.active ? t('iam.disableUser') : t('iam.enableUser')}
                      </Button>
                    </CardContent>
                  </Card>

                  <Card className="border-border shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        {t('iam.groupMemberships')}
                      </CardTitle>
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
                                t('iam.updatedGroupsNotice', {
                                  principalId: selectedUser.principalId,
                                }),
                              );
                            }}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs',
                              member
                                ? 'border-blue-500 bg-blue-50 font-semibold text-blue-900 dark:border-blue-400 dark:bg-blue-950/60 dark:text-blue-200'
                                : 'border-border bg-card text-foreground hover:bg-muted',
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
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">{t('iam.groupsTitle')}</CardTitle>
                <CardDescription className="text-xs">{t('iam.groupsDesc')}</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('iam.groupIdLabel')}</TableHead>
                      <TableHead>{t('iam.colDescription')}</TableHead>
                      <TableHead>{t('iam.colMembers')}</TableHead>
                      <TableHead>{t('iam.colAttachedPolicies')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {groups.map((g) => (
                      <TableRow
                        key={g.groupId}
                        className={cn(
                          'cursor-pointer',
                          selectedGroupId === g.groupId && 'bg-blue-50/70 dark:bg-blue-950/35',
                        )}
                        onClick={() => setSelectedGroupId(g.groupId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#2457c5] dark:text-blue-400">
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
                  <Card className="border-border shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        {t('iam.attachPoliciesFor', { target: selectedGroup.groupId })}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {renderPolicyPicker(
                        selectedGroup.policyIds,
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/groups/write',
                            { action: 'attach-policy', groupId: selectedGroup.groupId, policyId },
                            t('iam.attachedToGroup', { policyId, groupId: selectedGroup.groupId }),
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/groups/write',
                            { action: 'detach-policy', groupId: selectedGroup.groupId, policyId },
                            t('iam.detachedFromGroup', {
                              policyId,
                              groupId: selectedGroup.groupId,
                            }),
                          ),
                      )}
                    </CardContent>
                  </Card>
                  {renderComposedBreakdown(selectedGroup.policyIds)}
                </div>
                <Card className="border-border shadow-none">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-semibold">{t('iam.groupMembers')}</CardTitle>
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
                              t('iam.updatedGroupMembership', {
                                groupId: selectedGroup.groupId,
                                principalId: u.principalId,
                              }),
                            );
                          }}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-xs',
                            member
                              ? 'border-blue-500 bg-blue-50 font-semibold text-blue-900 dark:border-blue-400 dark:bg-blue-950/60 dark:text-blue-200'
                              : 'border-border bg-card text-foreground hover:bg-muted',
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
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">{t('iam.rolesTitle')}</CardTitle>
                <CardDescription className="text-xs">{t('iam.rolesDesc')}</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('iam.roleIdLabel')}</TableHead>
                      <TableHead>{t('iam.colDescription')}</TableHead>
                      <TableHead>{t('iam.colAttachedPolicies')}</TableHead>
                      <TableHead>{t('iam.colMaxSession')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {roles.map((r) => (
                      <TableRow
                        key={r.roleId}
                        className={cn(
                          'cursor-pointer',
                          selectedRoleId === r.roleId && 'bg-blue-50/70 dark:bg-blue-950/35',
                        )}
                        onClick={() => setSelectedRoleId(r.roleId)}
                      >
                        <TableCell className="font-mono text-xs font-semibold text-[#2457c5] dark:text-blue-400">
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
                  <Card className="border-border shadow-none">
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-semibold">
                        {t('iam.attachPoliciesFor', { target: selectedRole.roleId })}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {renderPolicyPicker(
                        selectedRole.policyIds,
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/roles/write',
                            { action: 'attach-policy', roleId: selectedRole.roleId, policyId },
                            t('iam.attachedToRole', { policyId, roleId: selectedRole.roleId }),
                          ),
                        (policyId) =>
                          void mutateIam(
                            '/management/v1/iam/roles/write',
                            { action: 'detach-policy', roleId: selectedRole.roleId, policyId },
                            t('iam.detachedFromRole', { policyId, roleId: selectedRole.roleId }),
                          ),
                      )}
                    </CardContent>
                  </Card>
                  {renderComposedBreakdown(selectedRole.policyIds)}
                </div>
                <Card className="border-border shadow-none">
                  <CardHeader className="pb-3">
                    <CardTitle className="text-sm font-semibold">{t('iam.trustPolicy')}</CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <Button
                      size="sm"
                      className="w-fit"
                      onClick={() => {
                        setSimPrincipal(`role:${selectedRole.roleId}`);
                        setActiveTab('simulator');
                      }}
                    >
                      {t('iam.simulateAsRole')}
                    </Button>
                    <pre className="overflow-x-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs text-foreground">
                      {JSON.stringify(selectedRole.trustPolicy ?? null, null, 2)}
                    </pre>
                  </CardContent>
                </Card>
              </div>
            ) : null}
          </TabsContent>

          {/* POLICIES TAB */}
          <TabsContent value="policies" className="flex flex-col gap-4">
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">
                  {t('iam.composablePoliciesTitle')}
                </CardTitle>
                <CardDescription className="text-xs">{t('iam.policiesDesc')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs font-semibold">
                    {(['all', 'custom', 'managed'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setPolicyFilter(f)}
                        className={cn(
                          'rounded-md px-3 py-1',
                          policyFilter === f
                            ? 'bg-card text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {f === 'all'
                          ? t('iam.allPolicies')
                          : f === 'custom'
                            ? t('common.custom')
                            : t('common.managed')}
                      </button>
                    ))}
                  </div>
                  <Input
                    value={policySearch}
                    onChange={(e) => setPolicySearch(e.target.value)}
                    placeholder={t('iam.filterPoliciesPlaceholder')}
                    className="h-8 max-w-xs text-xs"
                  />
                </div>

                {/* Quick Create Custom Policy with Template Picker */}
                <form
                  className="grid grid-cols-1 gap-2.5 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-4 sm:items-end"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newPolicyName.trim()) return;
                    const tpl = IAM_POLICY_TEMPLATES.find(
                      (tmpl) => tmpl.id === newPolicyTemplateId,
                    );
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
                        description:
                          newPolicyDesc.trim() ||
                          (tpl ? tDynamic(`template.${tpl.id}.desc`, tpl.description) : ''),
                        document: starter,
                      },
                      t('iam.createdPolicyNotice', { policyId: pid }),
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
                      {t('iam.newPolicyIdLabel')}
                    </Label>
                    <Input
                      id="new-pol-id"
                      value={newPolicyName}
                      onChange={(e) => setNewPolicyName(e.target.value)}
                      placeholder="DevGuardrails"
                      className="h-8 bg-background text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="new-pol-tpl" className="text-xs">
                      {t('iam.starterTemplateLabel')}
                    </Label>
                    <select
                      id="new-pol-tpl"
                      value={newPolicyTemplateId}
                      onChange={(e) => setNewPolicyTemplateId(e.target.value)}
                      className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      <option value="__blank__">{t('iam.blankAllowRoute')}</option>
                      {IAM_POLICY_TEMPLATES.map((tmpl) => (
                        <option key={tmpl.id} value={tmpl.id}>
                          {tDynamic(`template.${tmpl.id}.name`, tmpl.name)} (
                          {tDynamic(`templateCategory.${tmpl.category}`, tmpl.category)})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="new-pol-desc" className="text-xs">
                      {t('iam.colDescription')}
                    </Label>
                    <Input
                      id="new-pol-desc"
                      value={newPolicyDesc}
                      onChange={(e) => setNewPolicyDesc(e.target.value)}
                      placeholder={t('iam.optionalDescPlaceholder')}
                      className="h-8 bg-background text-xs"
                    />
                  </div>
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !newPolicyName.trim()}
                    className="h-8 text-xs"
                  >
                    <Plus className="size-3.5" />
                    {t('iam.createPolicy')}
                  </Button>
                </form>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('iam.colPolicyId')}</TableHead>
                      <TableHead>{t('account.fieldKind')}</TableHead>
                      <TableHead>{t('iam.colStatements')}</TableHead>
                      <TableHead>{t('iam.colVersion')}</TableHead>
                      <TableHead className="text-right">{t('providers.colActions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredPolicies.map((p) => {
                      const descText = policyDesc(p);
                      return (
                        <TableRow
                          key={p.policyId}
                          className={cn(
                            'cursor-pointer',
                            selectedPolicyId === p.policyId && 'bg-blue-50/70 dark:bg-blue-950/35',
                          )}
                          onClick={() => openPolicy(p)}
                        >
                          <TableCell>
                            <div className="font-mono text-xs font-semibold text-[#2457c5] dark:text-blue-400">
                              {p.policyId}
                            </div>
                            {descText ? (
                              <div className="text-[11px] text-muted-foreground">{descText}</div>
                            ) : null}
                          </TableCell>
                          <TableCell>
                            <span
                              className={cn(
                                'rounded px-2 py-0.5 text-[11px] font-semibold',
                                p.kind === 'managed'
                                  ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200'
                                  : 'bg-muted text-muted-foreground',
                              )}
                            >
                              {p.kind === 'managed' ? t('common.managed') : t('common.custom')}
                            </span>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {p.document.Statement.slice(0, 2).map((s) => (
                                <span
                                  key={`${p.policyId}-${s.Effect}-${s.Sid ?? summarizeStmt(s)}`}
                                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[11px]"
                                >
                                  <span
                                    className={cn(
                                      'rounded px-1 font-semibold',
                                      s.Effect === 'Deny'
                                        ? 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200'
                                        : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200',
                                    )}
                                  >
                                    {s.Effect}
                                  </span>
                                  <span className="max-w-44 truncate text-muted-foreground">
                                    {summarizeStmt(s)}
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
                              {t('common.clone')}
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            {/* Starter Templates & Presets Grid */}
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">{t('iam.templatesTitle')}</CardTitle>
                <CardDescription className="text-xs">{t('iam.templatesDesc')}</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {IAM_POLICY_TEMPLATES.map((tpl) => {
                  const isDeny = tpl.document.Statement[0]?.Effect === 'Deny';
                  return (
                    <div
                      key={tpl.id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-border bg-card p-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="font-mono text-xs font-semibold text-foreground">
                            {tpl.id}
                          </span>
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] font-semibold',
                              isDeny
                                ? 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200'
                                : 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200',
                            )}
                          >
                            {isDeny ? t('common.deny') : t('common.allow')}
                          </span>
                        </div>
                        <p className="m-0 text-[11px] leading-relaxed text-muted-foreground">
                          {tDynamic(`template.${tpl.id}.desc`, tpl.description)}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        className="h-7 w-fit text-xs"
                        onClick={() => void handleUseTemplate(tpl.id)}
                      >
                        {t('iam.useTemplate')}
                      </Button>
                    </div>
                  );
                })}
              </CardContent>
            </Card>

            {/* Bidirectional Visual Builder <-> JSON Editor */}
            {selectedPolicy && editorDoc ? (
              <Card className="border-border shadow-none">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="font-mono text-base font-semibold">
                        {selectedPolicy.policyId}
                      </CardTitle>
                      <CardDescription className="text-xs">
                        {policyDesc(selectedPolicy) || t('iam.composableDocFallback')}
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
                        {t('iam.testInSimulator')}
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
                        {/* Clone as Custom */}
                        {t('iam.cloneAsCustomShort')}
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {/* Segmented Visual <-> JSON Switch + Validation Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs font-semibold">
                        <button
                          type="button"
                          onClick={() => {
                            if (editorMode === 'json' && editorErrors.length > 0) {
                              setNotice({
                                tone: 'err',
                                text: t('iam.fixJsonBeforeVisual', {
                                  error: editorErrors[0] ?? '',
                                }),
                              });
                              return;
                            }
                            setEditorMode('visual');
                          }}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-md px-3 py-1',
                            editorMode === 'visual'
                              ? 'bg-card text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Layers className="size-3.5" />
                          {t('iam.visualBuilderShort')}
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
                              ? 'bg-card text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          <Code2 className="size-3.5" />
                          {t('iam.jsonEditor')}
                        </button>
                      </div>
                      <span
                        className={cn(
                          'rounded px-2 py-0.5 text-xs font-semibold',
                          editorErrors.length === 0
                            ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                            : 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200',
                        )}
                      >
                        {editorErrors.length === 0
                          ? t('iam.schemaValid')
                          : t('iam.errorsShortCount', { count: editorErrors.length })}
                      </span>
                      {readonlyPolicy ? (
                        <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-800 dark:bg-blue-950/60 dark:text-blue-200">
                          {t('iam.managedReadOnlyBadge')}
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
                                setEditorErrors([t('iam.invalidJsonSyntax')]);
                              }
                            }}
                          >
                            {t('iam.formatJson')}
                          </Button>
                        ) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => void navigator.clipboard?.writeText(editorJson)}
                        >
                          {t('iam.copyJson')}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {editorErrors.length > 0 ? (
                    <Alert variant="destructive">
                      <AlertTitle>{t('iam.validationFailClosedTitle')}</AlertTitle>
                      <AlertDescription>{editorErrors.join(' · ')}</AlertDescription>
                    </Alert>
                  ) : null}

                  {editorMode === 'json' ? (
                    <textarea
                      aria-label={t('iam.policyJsonEditorAria')}
                      readOnly={readonlyPolicy}
                      spellCheck={false}
                      className="min-h-72 w-full rounded-lg border border-border bg-[#171b22] p-3.5 font-mono text-xs leading-relaxed text-[#dfe5ee]"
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
                              'flex flex-col gap-3 rounded-lg border border-border border-l-[3px] bg-card p-3.5',
                              stmt.Effect === 'Deny'
                                ? 'border-l-red-600 dark:border-l-red-500'
                                : 'border-l-emerald-600 dark:border-l-emerald-500',
                            )}
                          >
                            {/* Statement Header */}
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="inline-flex rounded-lg bg-muted p-0.5 text-xs font-semibold">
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
                                          ? 'bg-emerald-100 text-emerald-900 shadow-xs dark:bg-emerald-950/80 dark:text-emerald-200'
                                          : 'bg-red-100 text-red-900 shadow-xs dark:bg-red-950/80 dark:text-red-200'
                                        : 'text-muted-foreground hover:text-foreground',
                                    )}
                                  >
                                    {eff === 'Allow' ? t('common.allow') : t('common.deny')}
                                  </button>
                                ))}
                              </div>
                              <Input
                                value={stmt.Sid ?? ''}
                                disabled={readonlyPolicy}
                                placeholder={t('iam.sidPlaceholder')}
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
                                    {t('common.duplicate')}
                                  </Button>
                                  {editorDoc.Statement.length > 1 ? (
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      aria-label={t('common.remove')}
                                      className="h-7 border-red-300 text-xs text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950/50"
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
                            <div className="grid grid-cols-1 gap-2 border-t border-border pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-muted-foreground">
                                {t('iam.labelActions')}
                              </span>
                              <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {actions.map((act, aIdx) => (
                                    <span
                                      key={act}
                                      className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs text-foreground"
                                    >
                                      {act}
                                      {!readonlyPolicy ? (
                                        <button
                                          type="button"
                                          className="text-muted-foreground hover:text-foreground"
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
                                        ? t('iam.hideActionCatalog')
                                        : t('iam.chooseActions')}
                                    </Button>
                                  ) : null}
                                </div>

                                {!readonlyPolicy && openActionPickerIdx === idx ? (
                                  <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/40 p-3">
                                    <Input
                                      value={actionSearch}
                                      onChange={(e) => setActionSearch(e.target.value)}
                                      placeholder={t('iam.searchActionsPlaceholder')}
                                      className="h-8 bg-background text-xs"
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
                                            ? 'border-blue-500 bg-blue-50 font-semibold text-blue-900 dark:border-blue-400 dark:bg-blue-950/60 dark:text-blue-200'
                                            : 'border-border bg-card text-foreground hover:bg-muted',
                                        )}
                                      >
                                        {t('iam.allActionsOption')}
                                      </button>
                                    </div>
                                    {IAM_ACTION_CATEGORIES.map((cat) => {
                                      const q = actionSearch.trim().toLowerCase();
                                      const items = IAM_ACTION_CATALOG.filter(
                                        (a) =>
                                          a.category === cat &&
                                          (!q ||
                                            a.id.toLowerCase().includes(q) ||
                                            a.label.toLowerCase().includes(q) ||
                                            tDynamic(`action.${a.id}`, a.label)
                                              .toLowerCase()
                                              .includes(q)),
                                      );
                                      if (items.length === 0) return null;
                                      const catIds = items.map((i) => i.id);
                                      const allOn = catIds.every((id) => actions.includes(id));
                                      return (
                                        <div key={cat} className="space-y-1">
                                          <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                                            <span>{tDynamic(`actionCategory.${cat}`, cat)}</span>
                                            <button
                                              type="button"
                                              className="text-[#2457c5] dark:text-blue-400 hover:underline"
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
                                              {allOn ? t('iam.clearCategory') : t('iam.selectAll')}
                                            </button>
                                          </div>
                                          <div className="flex flex-wrap gap-1.5">
                                            {items.map((a) => {
                                              const on = actions.includes(a.id);
                                              return (
                                                <button
                                                  key={a.id}
                                                  type="button"
                                                  title={tDynamic(`action.${a.id}`, a.label)}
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
                                                      ? 'border-blue-500 bg-blue-50 font-semibold text-blue-900 dark:border-blue-400 dark:bg-blue-950/60 dark:text-blue-200'
                                                      : 'border-border bg-card text-foreground hover:bg-muted',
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
                                        placeholder={t('iam.customActionPlaceholder')}
                                        className="h-7 bg-background text-xs"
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
                                        {t('iam.addBtn')}
                                      </Button>
                                    </div>
                                  </div>
                                ) : null}
                              </div>
                            </div>

                            {/* Resources Row */}
                            <div className="grid grid-cols-1 gap-2 border-t border-border pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-muted-foreground">
                                {t('iam.labelResources')}
                              </span>
                              <div className="flex flex-col gap-2">
                                <div className="flex flex-wrap gap-1.5">
                                  {resources.map((resVal, rIdx) => (
                                    <span
                                      key={resVal}
                                      className="inline-flex items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs text-foreground"
                                    >
                                      {resVal}
                                      {!readonlyPolicy ? (
                                        <button
                                          type="button"
                                          className="text-muted-foreground hover:text-foreground"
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
                                            className="rounded-md border border-border bg-card px-2 py-0.5 text-xs text-foreground hover:bg-muted"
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
                                        placeholder={t('iam.customResourcePlaceholder')}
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
                                        {t('iam.addBtn')}
                                      </Button>
                                    </div>
                                  </>
                                ) : null}
                              </div>
                            </div>

                            {/* Conditions Row */}
                            <div className="grid grid-cols-1 gap-2 border-t border-border pt-2.5 sm:grid-cols-[84px_minmax(0,1fr)]">
                              <span className="pt-1 text-xs font-semibold text-muted-foreground">
                                {t('iam.labelConditions')}
                              </span>
                              <div className="flex flex-col gap-2">
                                {condRows.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">
                                    {t('iam.noConditions')}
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
                                        setNotice({
                                          tone: 'err',
                                          text: t('iam.duplicateConditionNotice', {
                                            op: built.collision.op,
                                            key: built.collision.key,
                                          }),
                                        });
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
                                        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/40 p-1.5"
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
                                          className="h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
                                        >
                                          {IAM_CONDITION_OPERATORS.map((op) => (
                                            <option key={op.id} value={op.id}>
                                              {tDynamic(`conditionOp.${op.id}`, op.label)}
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
                                                text: t('iam.allOpsUsedNotice', {
                                                  key: nextKeyId,
                                                }),
                                              });
                                              return;
                                            }
                                            updateRow({
                                              key: nextKeyId,
                                              op: unusedOp,
                                              val: km?.placeholder ?? row.val,
                                            });
                                          }}
                                          className="h-7 rounded border border-input bg-background px-2 font-mono text-xs text-foreground"
                                        >
                                          {IAM_CONDITION_KEYS.map((ck) => (
                                            <option key={ck.id} value={ck.id}>
                                              {ck.id} —{' '}
                                              {tDynamic(`conditionKey.${ck.id}`, ck.label)}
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
                                            className="h-7 rounded border border-input bg-background px-2 text-xs text-foreground"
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
                                            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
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
                                          text: t('iam.allCondPairsUsedNotice'),
                                        });
                                        return;
                                      }
                                      const built = buildConditionBlockChecked([
                                        ...condRows,
                                        nextRow,
                                      ]);
                                      if (!built.ok) {
                                        setNotice({
                                          tone: 'err',
                                          text: t('iam.duplicateConditionNotice', {
                                            op: built.collision.op,
                                            key: built.collision.key,
                                          }),
                                        });
                                        return;
                                      }
                                      if (built.condition) {
                                        patchStmt({ ...stmt, Condition: built.condition });
                                      }
                                    }}
                                  >
                                    {t('iam.addCondition')}
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      {/* Quick Rule Blocks Bar */}
                      {!readonlyPolicy ? (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border bg-muted/40 p-3">
                          <span className="mr-1 text-xs font-semibold text-foreground">
                            {t('iam.quickRuleBlocks')}
                          </span>
                          {(
                            [
                              [
                                t('iam.blockAllowRoute'),
                                {
                                  Sid: 'AllowRoute',
                                  Effect: 'Allow',
                                  Action: ['route:Invoke'],
                                  Resource: ['arn:iamrouter::route/auto'],
                                },
                              ],
                              [
                                t('iam.blockDailyBudgetCap'),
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
                                t('iam.blockDenyHighCost'),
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
                                t('iam.blockRateLimit'),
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
                              className="rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-foreground hover:bg-muted"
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
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#1c2130] px-4 py-3 text-white dark:border dark:border-border dark:bg-zinc-900">
                      <div>
                        <p className="m-0 text-xs font-semibold">
                          {editorJson !== editorBaseline
                            ? t('iam.unsavedChanges')
                            : t('iam.editingVersion', {
                                policyId: selectedPolicy.policyId,
                                version: selectedPolicy.version,
                              })}
                        </p>
                        <p className="m-0 text-[11px] text-[#c3cae0]">
                          {t('iam.saveImmutableShort')}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy || editorErrors.length > 0}
                          className="h-7 border-[#55607e] bg-transparent text-xs text-white hover:bg-[#2b3348] hover:text-white"
                          onClick={async () => {
                            const res = await mutateIam(
                              '/management/v1/iam/policies/write',
                              {
                                action: 'create-version',
                                policyId: selectedPolicy.policyId,
                                document: editorDoc,
                                dryRun: true,
                              },
                              t('iam.dryRunComputedNotice'),
                            );
                            if (res && Array.isArray(res.impacts)) {
                              setImpactPreview(res.impacts.map(String));
                            }
                          }}
                        >
                          {t('iam.previewImpactShort')}
                        </Button>
                        <Button
                          size="sm"
                          disabled={busy || editorErrors.length > 0}
                          className="h-7 bg-white text-xs font-semibold text-[#16181d] hover:bg-[#edf2fd]"
                          onClick={() =>
                            void mutateIam(
                              '/management/v1/iam/policies/write',
                              {
                                action: 'create-version',
                                policyId: selectedPolicy.policyId,
                                document: editorDoc,
                                setAsDefault: true,
                              },
                              t('iam.savedNewVersionNotice', { policyId: selectedPolicy.policyId }),
                            ).then((ok) => {
                              if (ok) setEditorBaseline(JSON.stringify(editorDoc, null, 2));
                            })
                          }
                        >
                          {t('iam.saveNewVersion')}
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {impactPreview !== null ? (
                    <Alert>
                      <AlertTitle>{t('iam.impactPreviewTitle')}</AlertTitle>
                      <AlertDescription>
                        {impactPreview.length === 0
                          ? t('iam.impactNoChanges')
                          : impactPreview.join(' · ')}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {/* Attached Entities */}
                  <div className="rounded-lg border border-border bg-muted/40 p-3">
                    <p className="m-0 mb-2 text-xs font-semibold text-foreground">
                      {t('iam.attachedEntities')}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {(selectedPolicy.attachedTo?.users ?? []).map((uid) => (
                        <button
                          key={`u-${uid}`}
                          type="button"
                          className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-xs text-[#2457c5] dark:text-blue-400 hover:underline"
                          onClick={() => {
                            setSelectedUserId(uid);
                            setActiveTab('users');
                          }}
                        >
                          {t('iam.userChipPrefix', { id: uid })}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.groups ?? []).map((gid) => (
                        <button
                          key={`g-${gid}`}
                          type="button"
                          className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-xs text-[#2457c5] dark:text-blue-400 hover:underline"
                          onClick={() => {
                            setSelectedGroupId(gid);
                            setActiveTab('groups');
                          }}
                        >
                          {t('iam.groupChipPrefix', { id: gid })}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.roles ?? []).map((rid) => (
                        <button
                          key={`r-${rid}`}
                          type="button"
                          className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-xs text-[#2457c5] dark:text-blue-400 hover:underline"
                          onClick={() => {
                            setSelectedRoleId(rid);
                            setActiveTab('roles');
                          }}
                        >
                          {t('iam.roleChipPrefix', { id: rid })}
                        </button>
                      ))}
                      {(selectedPolicy.attachedTo?.users.length ?? 0) +
                        (selectedPolicy.attachedTo?.groups.length ?? 0) +
                        (selectedPolicy.attachedTo?.roles.length ?? 0) ===
                      0 ? (
                        <span className="text-xs text-muted-foreground">
                          {t('iam.noAttachedShort')}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Policy Versions & Rollback */}
                  {(selectedPolicy.versions?.length ?? 0) > 0 ? (
                    <div className="rounded-lg border border-border bg-card p-3">
                      <div className="mb-2 flex items-center justify-between">
                        <p className="m-0 text-xs font-semibold text-foreground">
                          {t('iam.policyVersions')}
                        </p>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {t('iam.versionsTag', { count: selectedPolicy.versions?.length ?? 0 })}
                        </span>
                      </div>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="text-xs">{t('iam.colVersion')}</TableHead>
                            <TableHead className="text-xs">{t('iam.colAuthor')}</TableHead>
                            <TableHead className="text-xs">
                              {t('overview.shadcn.colStatus')}
                            </TableHead>
                            <TableHead className="text-right text-xs">
                              {t('account.colAction')}
                            </TableHead>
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
                                <TableCell className="font-mono text-xs text-muted-foreground">
                                  {v.createdBy}
                                </TableCell>
                                <TableCell>
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 text-[11px] font-semibold',
                                      isDef
                                        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                                        : 'bg-muted text-muted-foreground',
                                    )}
                                  >
                                    {isDef ? t('iam.defaultActive') : t('iam.archived')}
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
                                          t('iam.switchedDefaultNotice', {
                                            policyId: selectedPolicy.policyId,
                                            version: v.versionNumber,
                                          }),
                                        ).then((res) => {
                                          if (res && v.document) {
                                            syncEditorToDocument(v.document);
                                          }
                                        })
                                      }
                                    >
                                      {/* Set as default */}
                                      {t('iam.setAsDefault')}
                                    </Button>
                                  ) : (
                                    <span className="text-xs text-muted-foreground">
                                      {isDef ? t('common.active') : t('common.readOnly')}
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
            <Card className="border-border shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold">{t('iam.simTitle')}</CardTitle>
                <CardDescription className="text-xs">{t('iam.simDesc')}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(0,1.7fr)]">
                  <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-3.5">
                    <div className="space-y-1">
                      <Label htmlFor="sim-principal" className="text-xs">
                        {t('iam.simPrincipalLabel')}
                      </Label>
                      <select
                        id="sim-principal"
                        value={simPrincipal}
                        onChange={(e) => setSimPrincipal(e.target.value)}
                        className="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground"
                      >
                        {users.map((u) => (
                          <option key={u.principalId} value={u.principalId}>
                            {t('iam.simUserOption', { id: u.principalId })}
                          </option>
                        ))}
                        {roles.map((r) => (
                          <option key={`role:${r.roleId}`} value={`role:${r.roleId}`}>
                            {t('iam.simRoleOption', { id: r.roleId })}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="sim-action" className="text-xs">
                        {t('iam.simActionLabel')}
                      </Label>
                      <Input
                        id="sim-action"
                        value={simAction}
                        onChange={(e) => setSimAction(e.target.value)}
                        className="h-8 bg-background font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="sim-resource" className="text-xs">
                        {t('iam.simResourceLabel')}
                      </Label>
                      <Input
                        id="sim-resource"
                        value={simResource}
                        onChange={(e) => setSimResource(e.target.value)}
                        className="h-8 bg-background font-mono text-xs"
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
                            placeholder={t('common.optional')}
                            className="h-8 bg-background font-mono text-xs"
                            onChange={(e) =>
                              setSimContext((prev) => ({ ...prev, [k]: e.target.value }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                    <Button onClick={() => void runSimulation()}>
                      <Shield className="size-4" />
                      {t('iam.simRunShort')}
                    </Button>
                  </div>

                  <div className="flex flex-col gap-3">
                    {simError ? (
                      <Alert variant="destructive">
                        <AlertTitle>{t('iam.simErrorTitle')}</AlertTitle>
                        <AlertDescription>{simError}</AlertDescription>
                      </Alert>
                    ) : null}

                    {simResult ? (
                      <>
                        <div
                          className={cn(
                            'flex items-start gap-3 rounded-lg border p-3.5',
                            simResult.effect === 'Allow'
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-950 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                              : simResult.reason === 'explicit-deny'
                                ? 'border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950/50 dark:text-red-200'
                                : 'border-border bg-muted text-foreground',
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
                                ? t('iam.simVerdictAllow')
                                : simResult.reason === 'explicit-deny'
                                  ? t('iam.simVerdictExplicitDeny')
                                  : t('iam.simVerdictImplicitDeny')}
                            </p>
                            <p className="m-0 mt-0.5 font-mono text-xs">
                              {simResult.decidingStatement
                                ? t('iam.simDecidedBy', {
                                    policyId: simResult.decidingStatement.policyId,
                                    policyVersion: simResult.decidingStatement.policyVersion,
                                    sid: simResult.decidingStatement.sid ?? 'statement',
                                    source: simResult.decidingStatement.source,
                                  })
                                : t('iam.simReasonLine', { reason: simResult.reason })}
                            </p>
                          </div>
                        </div>

                        {/* v4 4-Step Evaluation Pipeline */}
                        <ol className="m-0 grid list-none grid-cols-2 gap-2 p-0 sm:grid-cols-4">
                          {[
                            {
                              label: t('iam.simStep1Short'),
                              detail:
                                simResult.reason === 'inactive'
                                  ? t('common.disabled')
                                  : t('common.active'),
                              cls:
                                simResult.reason === 'inactive'
                                  ? 'border-red-600 text-red-700 dark:border-red-500 dark:text-red-300'
                                  : 'border-muted-foreground text-foreground',
                            },
                            {
                              label: t('iam.simStep2'),
                              detail: t('iam.simStepMatchedCount', {
                                count: simResult.statements.filter(
                                  (s) => s.effect === 'Deny' && s.match === 'matched',
                                ).length,
                              }),
                              cls:
                                simResult.reason === 'explicit-deny'
                                  ? 'border-red-600 text-red-700 dark:border-red-500 dark:text-red-300'
                                  : 'border-muted-foreground text-foreground',
                            },
                            {
                              label: t('iam.simStep3'),
                              detail: t('iam.simStepMatchedCount', {
                                count: simResult.statements.filter(
                                  (s) => s.effect === 'Allow' && s.match === 'matched',
                                ).length,
                              }),
                              cls:
                                simResult.effect === 'Allow'
                                  ? 'border-emerald-600 text-emerald-800 dark:border-emerald-500 dark:text-emerald-300'
                                  : 'border-border text-muted-foreground',
                            },
                            {
                              label: t('iam.simStep4'),
                              detail:
                                simResult.reason === 'implicit-deny'
                                  ? t('iam.simStepDefaultDeny')
                                  : t('iam.simStepNotReached'),
                              cls:
                                simResult.reason === 'implicit-deny'
                                  ? 'border-muted-foreground text-foreground'
                                  : 'border-border text-muted-foreground',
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
                              <TableHead>{t('iam.simColSource')}</TableHead>
                              <TableHead>{t('iam.simColPolicy')}</TableHead>
                              <TableHead>{t('iam.simColSid')}</TableHead>
                              <TableHead>{t('iam.simColEffect')}</TableHead>
                              <TableHead>{t('iam.simColMatch')}</TableHead>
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
                                        ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                                        : 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200',
                                    )}
                                  >
                                    {st.effect}
                                  </span>
                                </TableCell>
                                <TableCell className="font-mono text-xs">
                                  {tDynamic(`iam.simMatch.${st.match}`, st.match)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </>
                    ) : (
                      <div className="grid place-items-center rounded-lg border border-dashed border-border bg-muted/40 p-10 text-center text-xs text-muted-foreground">
                        {t('iam.simEmptyPrompt')}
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
