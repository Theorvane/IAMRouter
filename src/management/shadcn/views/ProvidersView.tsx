import {
  ArrowLeft,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import {
  PROVIDER_CATALOG,
  type ProviderAccountKind,
  type ProviderCatalogEntry,
  QUOTA_RESET_POLICIES,
  QUOTA_UNITS,
  type QuotaResetPolicy,
  type QuotaUnit,
} from '../../../providers/provider-catalog.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { AccountIssue } from '../../model-router-panel.ts';
import {
  classifyProviderRowType,
  isValidCloudflareAccountId,
  isValidCloudflareCombinedToken,
  isValidPublicHttpsOriginClient,
  parseQuotaLimitInput,
  slugifyCustomAccountId,
} from '../../provider-account-helpers.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription, AlertTitle } from '../ds/callout.tsx';
import { Card, CardContent } from '../ds/card.tsx';
import { Checkbox } from '../ds/checkbox.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ds/dialog.tsx';
import { Field } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { PageHeader } from '../ds/page-header.tsx';
import { Select } from '../ds/select.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ds/table.tsx';
import { useI18n } from '../lib/preferences.tsx';
import type { RedactedProviderAccountView } from '../lib/quota-types.ts';

export interface ProvidersViewProps {
  readonly request: CatalogRequest;
  readonly providerAccountsEnabled: boolean;
  readonly onUnauthenticated: () => void;
  readonly initialAccounts?: readonly RedactedProviderAccountView[];
  readonly initialModal?: 'closed' | 'catalog' | 'custom';
  readonly accountIssues?: readonly AccountIssue[] | undefined;
  readonly canOpenModels?: boolean;
  readonly onAccountMutation?: () => void;
}

type ListTab = 'all' | 'enabled' | 'disabled' | 'custom';
type CatalogFilter = 'all' | 'free_tier' | 'account_plan' | 'standard';
type ModalMode = 'closed' | 'catalog' | 'catalog-connect' | 'custom';

export function resolveProviderAccountList(
  accounts: readonly RedactedProviderAccountView[],
  filters: {
    readonly query: string;
    readonly tab: ListTab;
    readonly issue: string;
    readonly catalogByKind: ReadonlyMap<string, ProviderCatalogEntry>;
    readonly issues: readonly AccountIssue[] | undefined;
  },
): {
  readonly accounts: readonly RedactedProviderAccountView[];
  readonly issuesByAccount: ReadonlyMap<string, AccountIssue>;
  readonly reasons: readonly {
    readonly code: string;
    readonly title: string;
    readonly count: number;
  }[];
  readonly activeIssue: string;
} {
  const authorized = new Set(accounts.map((account) => account.accountId));
  const issuesByAccount = new Map<string, AccountIssue>();
  for (const issue of filters.issues ?? [])
    if (authorized.has(issue.accountId)) issuesByAccount.set(issue.accountId, issue);
  const reasonMap = new Map<
    string,
    { readonly code: string; readonly title: string; count: number }
  >();
  for (const account of accounts) {
    const issue = issuesByAccount.get(account.accountId);
    if (!issue) continue;
    const existing = reasonMap.get(issue.code);
    if (existing) existing.count += 1;
    else reasonMap.set(issue.code, { code: issue.code, title: issue.title, count: 1 });
  }
  const reasons = [...reasonMap.values()];
  const activeIssue = reasons.some((reason) => reason.code === filters.issue)
    ? filters.issue
    : 'all';
  const query = filters.query.trim().toLowerCase();
  const filtered = accounts.filter((acct) => {
    if (filters.tab === 'enabled' && !acct.enabled) return false;
    if (filters.tab === 'disabled' && acct.enabled) return false;
    if (filters.tab === 'custom' && acct.providerKind !== 'custom') return false;
    if (activeIssue !== 'all' && issuesByAccount.get(acct.accountId)?.code !== activeIssue)
      return false;
    if (!query) return true;
    const catName = filters.catalogByKind.get(acct.providerKind)?.name ?? '';
    return (
      acct.accountId.toLowerCase().includes(query) ||
      acct.label.toLowerCase().includes(query) ||
      acct.providerKind.toLowerCase().includes(query) ||
      catName.toLowerCase().includes(query) ||
      acct.origin.toLowerCase().includes(query)
    );
  });
  return { accounts: filtered, issuesByAccount, reasons, activeIssue };
}

interface InlineSettingsDraft {
  readonly accountId: string;
  readonly label: string;
  readonly enabled: boolean;
  readonly origin: string;
  readonly quotaLimit: string;
  readonly quotaUnit: QuotaUnit;
  readonly quotaReset: QuotaResetPolicy;
  readonly rotateAccountIdentifier: string;
  readonly rotateSecret: string;
  readonly rotateKeyless: boolean;
}

export function ProvidersView({
  request,
  providerAccountsEnabled,
  onUnauthenticated,
  initialAccounts,
  initialModal = 'closed',
  accountIssues,
  canOpenModels = false,
  onAccountMutation,
}: ProvidersViewProps) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<readonly ProviderCatalogEntry[]>(PROVIDER_CATALOG);
  const [accounts, setAccounts] = useState<readonly RedactedProviderAccountView[]>(
    initialAccounts ?? [],
  );
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: 'ok' | 'error';
    readonly text: string;
  } | null>(null);
  const [modalNotice, setModalNotice] = useState<{
    readonly tone: 'ok' | 'error';
    readonly text: string;
  } | null>(null);

  // List-first search & compact filter pills
  const [listSearch, setListSearch] = useState('');
  const [listTab, setListTab] = useState<ListTab>('all');
  const [issueFilter, setIssueFilter] = useState('all');

  // Modals (+ Add Provider catalog picker, catalog connect step, + Custom Provider)
  const [modalMode, setModalMode] = useState<ModalMode>(initialModal);
  const [catFilter, setCatFilter] = useState<CatalogFilter>('all');
  const [catSearch, setCatSearch] = useState('');

  // Create form state (shared cleanly between catalog-connect and custom modal)
  const [kind, setKind] = useState<ProviderAccountKind>(
    initialModal === 'custom' ? 'custom' : 'groq',
  );
  const [accountId, setAccountId] = useState('');
  const [accountIdManual, setAccountIdManual] = useState(false);
  const [label, setLabel] = useState('');
  const [origin, setOrigin] = useState(initialModal === 'custom' ? '' : 'https://api.groq.com');
  const [accountIdentifier, setAccountIdentifier] = useState('');
  const [credential, setCredential] = useState('');
  const [keyless, setKeyless] = useState(false);
  const [quotaLimit, setQuotaLimit] = useState('');
  const [quotaUnit, setQuotaUnit] = useState<QuotaUnit>('RPD');
  const [quotaResetPolicy, setQuotaResetPolicy] = useState<QuotaResetPolicy>('midnight_utc');
  const [submitting, setSubmitting] = useState(false);

  // Inline Settings & Delete confirmation state
  const [settingsId, setSettingsId] = useState<string | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<'general' | 'rotate'>('general');
  const [draft, setDraft] = useState<InlineSettingsDraft | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const catRes = await request('/management/v1/providers/catalog', { cache: 'no-store' });
      if (catRes.status === 401) {
        onUnauthenticated();
        return;
      }
      if (catRes.ok) {
        const body = (await catRes.json()) as { data?: ProviderCatalogEntry[] };
        if (Array.isArray(body.data) && body.data.length > 0) {
          setCatalog(body.data);
        }
      } else {
        setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${catRes.status})` });
      }
      if (providerAccountsEnabled) {
        const acctRes = await request('/management/v1/provider-accounts', { cache: 'no-store' });
        if (acctRes.status === 401) {
          onUnauthenticated();
          return;
        }
        if (acctRes.ok) {
          const body = (await acctRes.json()) as { data?: RedactedProviderAccountView[] };
          if (Array.isArray(body.data)) {
            setAccounts(body.data);
          }
        } else {
          setNotice({
            tone: 'error',
            text: `${t('common.unavailable')} (HTTP ${acctRes.status})`,
          });
        }
      }
    } catch {
      setNotice({ tone: 'error', text: t('common.unavailable') });
    } finally {
      setLoading(false);
    }
  }, [request, providerAccountsEnabled, onUnauthenticated, t]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const authLabel = (mode: string) => {
    switch (mode) {
      case 'oauth_token':
        return t('providers.auth.oauth_token');
      case 'oauth_device':
        return t('providers.auth.oauth_device');
      case 'account_session':
        return t('providers.auth.account_session');
      case 'account_id_token':
        return t('providers.auth.account_id_token');
      case 'keyless_or_api_key':
        return t('providers.auth.keyless_or_api_key');
      default:
        return t('providers.auth.api_key');
    }
  };

  const authGuide = (mode: string) => {
    switch (mode) {
      case 'oauth_token':
        return t('providers.guide.oauth_token');
      case 'oauth_device':
        return t('providers.guide.oauth_device');
      case 'account_session':
        return t('providers.guide.account_session');
      case 'account_id_token':
        return t('providers.guide.account_id_token');
      case 'keyless_or_api_key':
        return t('providers.guide.keyless_or_api_key');
      default:
        return t('providers.guide.api_key');
    }
  };

  const resetLabel = (policy: QuotaResetPolicy) => {
    switch (policy) {
      case 'midnight_pt':
        return t('providers.reset.midnight_pt');
      case 'rolling_24h':
        return t('providers.reset.rolling_24h');
      case 'rolling_5h':
        return t('providers.reset.rolling_5h');
      case 'rolling_1h':
        return t('providers.reset.rolling_1h');
      case 'rolling_1m':
        return t('providers.reset.rolling_1m');
      case 'weekly_utc':
        return t('providers.reset.weekly_utc');
      case 'monthly_utc':
        return t('providers.reset.monthly_utc');
      default:
        return t('providers.reset.midnight_utc');
    }
  };

  const openCustomModal = () => {
    setKind('custom');
    setOrigin('');
    setAccountId('');
    setAccountIdManual(false);
    setLabel('');
    setAccountIdentifier('');
    setCredential('');
    setKeyless(false);
    setQuotaLimit('');
    setQuotaUnit('RPD');
    setQuotaResetPolicy('midnight_utc');
    setModalNotice(null);
    setModalMode('custom');
  };

  const selectEntry = (entry: ProviderCatalogEntry) => {
    if (entry.kind === 'custom') {
      openCustomModal();
      return;
    }
    setKind(entry.kind);
    setOrigin(entry.defaultOrigin);
    setAccountId(`acct-${entry.kind}-01`);
    setAccountIdManual(true);
    setLabel(entry.name);
    setAccountIdentifier('');
    setCredential('');
    setKeyless(entry.keylessAllowed);
    setQuotaLimit(entry.defaultQuota ? String(entry.defaultQuota.limit) : '');
    setQuotaUnit(entry.defaultQuota?.unit ?? 'RPD');
    setQuotaResetPolicy(entry.defaultQuota?.resetPolicy ?? 'midnight_utc');
    setModalNotice(null);
    setModalMode('catalog-connect');
  };

  const openInlineSettings = (acct: RedactedProviderAccountView, focus: 'general' | 'rotate') => {
    if (settingsId === acct.accountId && settingsFocus === focus && focus === 'general') {
      setSettingsId(null);
      setDraft(null);
      setDeletingId(null);
      return;
    }
    setSettingsId(acct.accountId);
    setSettingsFocus(focus);
    setDeletingId(null);
    if (draft?.accountId !== acct.accountId) {
      setDraft({
        accountId: acct.accountId,
        label: acct.label,
        enabled: acct.enabled,
        origin: acct.origin,
        quotaLimit: acct.quotaLimit ? String(acct.quotaLimit) : '',
        quotaUnit: acct.quotaUnit ?? 'RPD',
        quotaReset: acct.quotaResetPolicy ?? 'midnight_utc',
        rotateAccountIdentifier: '',
        rotateSecret: '',
        rotateKeyless: !acct.credentialConfigured && acct.authMechanism === 'keyless_or_api_key',
      });
    }
    setNotice(null);
  };

  const catalogByKind = new Map<string, ProviderCatalogEntry>(
    catalog.map((entry) => [entry.kind, entry]),
  );
  const selectedEntry = catalogByKind.get(kind) ?? catalog[0];
  const connectedByKind = new Map<string, number>();
  for (const a of accounts) {
    connectedByKind.set(a.providerKind, (connectedByKind.get(a.providerKind) ?? 0) + 1);
  }

  const listCounts = {
    all: accounts.length,
    enabled: accounts.filter((a) => a.enabled).length,
    disabled: accounts.filter((a) => !a.enabled).length,
    custom: accounts.filter((a) => a.providerKind === 'custom').length,
  };

  const resolvedIssues = resolveProviderAccountList(accounts, {
    query: listSearch,
    tab: listTab,
    issue: issueFilter,
    catalogByKind,
    issues: accountIssues,
  });
  const filteredAccounts = resolvedIssues.accounts;
  const issuesByAccount = resolvedIssues.issuesByAccount;
  const reasonGroups = resolvedIssues.reasons;
  const activeIssue = resolvedIssues.activeIssue;

  useEffect(() => {
    if (activeIssue !== issueFilter) setIssueFilter('all');
  }, [activeIssue, issueFilter]);

  const catCounts = {
    all: catalog.length,
    free_tier: catalog.filter((e) => e.category === 'free_tier').length,
    account_plan: catalog.filter(
      (e) =>
        e.category === 'account_plan' ||
        e.authMechanism === 'oauth_token' ||
        e.authMechanism === 'oauth_device' ||
        e.authMechanism === 'account_session',
    ).length,
    standard: catalog.filter((e) => e.category === 'standard' || e.category === 'custom').length,
  };

  const catQuery = catSearch.trim().toLowerCase();
  const visibleCatalog = catalog.filter((e) => {
    if (catFilter === 'free_tier' && e.category !== 'free_tier') return false;
    if (
      catFilter === 'account_plan' &&
      e.category !== 'account_plan' &&
      e.authMechanism !== 'oauth_token' &&
      e.authMechanism !== 'oauth_device' &&
      e.authMechanism !== 'account_session'
    ) {
      return false;
    }
    if (catFilter === 'standard' && e.category !== 'standard' && e.category !== 'custom') {
      return false;
    }
    if (
      catQuery &&
      !e.name.toLowerCase().includes(catQuery) &&
      !e.kind.toLowerCase().includes(catQuery) &&
      !e.authMechanism.toLowerCase().includes(catQuery) &&
      !e.defaultOrigin.toLowerCase().includes(catQuery)
    ) {
      return false;
    }
    return true;
  });

  const postWrite = async (payload: Record<string, unknown>) => {
    const res = await request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      onUnauthenticated();
      return null;
    }
    if (res.ok) {
      setIssueFilter('all');
      onAccountMutation?.();
    }
    return res;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const isCustomModal = modalMode === 'custom' || kind === 'custom';
    const effectiveKind: ProviderAccountKind = isCustomModal ? 'custom' : kind;
    const entryOnSubmit = catalogByKind.get(effectiveKind);
    const trimmedId = accountId.trim();
    const trimmedLabel = label.trim();
    const trimmedOrigin = origin.trim();
    const trimmedAcctId = accountIdentifier.trim();
    const rawSecret = credential;
    const isKeylessSubmit =
      (effectiveKind === 'custom' || entryOnSubmit?.keylessAllowed === true) &&
      keyless &&
      !rawSecret;
    setCredential('');
    if (!trimmedId || !trimmedLabel || !trimmedOrigin || (!isKeylessSubmit && !rawSecret)) {
      setModalNotice({ tone: 'error', text: t('providers.errAllFieldsRequired') });
      return;
    }
    if (effectiveKind === 'custom' && !isValidPublicHttpsOriginClient(trimmedOrigin)) {
      setModalNotice({ tone: 'error', text: t('providers.errInvalidPublicOrigin') });
      return;
    }
    if (
      entryOnSubmit?.requiresAccountId &&
      !(
        (trimmedAcctId !== '' && isValidCloudflareAccountId(trimmedAcctId)) ||
        (trimmedAcctId === '' && isValidCloudflareCombinedToken(rawSecret))
      )
    ) {
      setModalNotice({ tone: 'error', text: t('providers.errAccountIdentifierRequired') });
      return;
    }
    const parsedQuota = parseQuotaLimitInput(quotaLimit);
    if (!parsedQuota.ok) {
      setModalNotice({ tone: 'error', text: t('providers.errInvalidQuotaLimit') });
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        action: 'create',
        accountId: trimmedId,
        providerKind: effectiveKind,
        label: trimmedLabel,
        origin: trimmedOrigin,
        enabled: true,
        ...(isKeylessSubmit ? { keyless: true } : { credential: rawSecret }),
        ...(trimmedAcctId ? { accountIdentifier: trimmedAcctId } : {}),
      };
      if (parsedQuota.value === null) {
        payload.quotaLimit = null;
        payload.quotaUnit = null;
        payload.quotaResetPolicy = null;
      } else {
        payload.quotaLimit = parsedQuota.value;
        payload.quotaUnit = quotaUnit;
        payload.quotaResetPolicy = quotaResetPolicy;
      }
      const res = await postWrite(payload);
      if (!res) return;
      if (res.ok) {
        setAccountId('');
        setAccountIdManual(false);
        setLabel('');
        setOrigin('');
        setAccountIdentifier('');
        setQuotaLimit('');
        setModalNotice(null);
        setModalMode('closed');
        setNotice({ tone: 'ok', text: t('providers.registeredNotice', { accountId: trimmedId }) });
        await loadData();
      } else {
        setModalNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (acct: RedactedProviderAccountView, nextEnabled: boolean) => {
    const res = await postWrite({
      action: 'set-enabled',
      accountId: acct.accountId,
      enabled: nextEnabled,
    });
    if (!res) return;
    if (res.ok) {
      setNotice({
        tone: 'ok',
        text: t('providers.toggledNotice', {
          accountId: acct.accountId,
          state: nextEnabled ? t('common.enabled') : t('common.disabled'),
        }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const handleClearCooldown = async (acct: RedactedProviderAccountView) => {
    const res = await postWrite({
      action: 'set-cooldown',
      accountId: acct.accountId,
      cooldownUntilMs: null,
    });
    if (!res) return;
    if (res.ok) {
      setNotice({
        tone: 'ok',
        text: t('providers.cooldownClearedNotice', { accountId: acct.accountId }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent, acct: RedactedProviderAccountView) => {
    e.preventDefault();
    if (!draft || draft.accountId !== acct.accountId) return;
    const trimmedLabel = draft.label.trim();
    if (!trimmedLabel) {
      setNotice({ tone: 'error', text: t('providers.errEmptyLabel') });
      return;
    }
    const payload: Record<string, unknown> = {
      action: 'update',
      accountId: acct.accountId,
      label: trimmedLabel,
      enabled: draft.enabled,
    };
    if (acct.providerKind === 'custom') {
      const nextOrigin = draft.origin.trim();
      if (!isValidPublicHttpsOriginClient(nextOrigin)) {
        setNotice({ tone: 'error', text: t('providers.errInvalidPublicOrigin') });
        return;
      }
      payload.origin = nextOrigin;
    }
    const parsedQuota = parseQuotaLimitInput(draft.quotaLimit);
    if (!parsedQuota.ok) {
      setNotice({ tone: 'error', text: t('providers.errInvalidQuotaLimit') });
      return;
    }
    if (parsedQuota.value === null) {
      payload.quotaLimit = null;
      payload.quotaUnit = null;
      payload.quotaResetPolicy = null;
    } else {
      payload.quotaLimit = parsedQuota.value;
      payload.quotaUnit = draft.quotaUnit;
      payload.quotaResetPolicy = draft.quotaReset;
    }
    const res = await postWrite(payload);
    if (!res) return;
    if (res.ok) {
      setSettingsId(null);
      setDraft(null);
      setNotice({
        tone: 'ok',
        text: t('providers.updatedMetadataNotice', { accountId: acct.accountId }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const handleRotate = async (e: React.FormEvent, acct: RedactedProviderAccountView) => {
    e.preventDefault();
    if (!draft || draft.accountId !== acct.accountId) return;
    const catEntry = catalogByKind.get(acct.providerKind);
    const secret = draft.rotateSecret;
    const trimmedAcctIdent = draft.rotateAccountIdentifier.trim();
    const isKeylessRotate = catEntry?.keylessAllowed === true && draft.rotateKeyless && !secret;
    setDraft((prev) => (prev ? { ...prev, rotateSecret: '' } : null));
    if (!isKeylessRotate && !secret) {
      setNotice({ tone: 'error', text: t('providers.errEmptyKey') });
      return;
    }
    if (
      catEntry?.requiresAccountId &&
      !(
        (trimmedAcctIdent !== '' && isValidCloudflareAccountId(trimmedAcctIdent)) ||
        (trimmedAcctIdent === '' && isValidCloudflareCombinedToken(secret))
      )
    ) {
      setNotice({ tone: 'error', text: t('providers.errAccountIdentifierRequired') });
      return;
    }
    const res = await postWrite({
      action: 'rotate-credential',
      accountId: acct.accountId,
      ...(isKeylessRotate ? { keyless: true } : { credential: secret }),
      ...(trimmedAcctIdent ? { accountIdentifier: trimmedAcctIdent } : {}),
    });
    if (!res) return;
    if (res.ok) {
      setSettingsId(null);
      setDraft(null);
      setNotice({
        tone: 'ok',
        text: t('providers.rotatedNotice', {
          accountId: acct.accountId,
          version: t('providers.updatedLower'),
        }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const handleConfirmDelete = async (targetAccountId: string) => {
    const res = await postWrite({
      action: 'delete',
      accountId: targetAccountId,
    });
    setDeletingId(null);
    if (!res) return;
    if (res.ok) {
      if (settingsId === targetAccountId) {
        setSettingsId(null);
        setDraft(null);
      }
      setNotice({
        tone: 'ok',
        text: t('providers.deletedNotice', { accountId: targetAccountId }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const nowMs = Date.now();
  const isCustomModal = modalMode === 'custom' || kind === 'custom';

  return (
    <section aria-label={t('nav.providers.label')} className="flex flex-col gap-5">
      <PageHeader
        eyebrow={t('nav.group.routingModels')}
        title={t('nav.providers.label')}
        description={t('providers.shadcnSubtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {t('providers.refreshAccounts')}
            </Button>
            {providerAccountsEnabled ? (
              <>
                <Button variant="outline" size="sm" type="button" onClick={openCustomModal}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t('providers.addCustomCta')}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  onClick={() => {
                    setModalNotice(null);
                    setModalMode('catalog');
                  }}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t('providers.addProviderCta')}
                </Button>
              </>
            ) : null}
          </div>
        }
      />

      {notice ? (
        <Alert variant={notice.tone === 'error' ? 'destructive' : 'default'}>
          <AlertTitle>
            {notice.tone === 'error' ? t('common.unavailable') : t('common.enabled')}
          </AlertTitle>
          <AlertDescription>{notice.text}</AlertDescription>
        </Alert>
      ) : null}

      {/* Clean List-First Registered Provider Accounts */}
      <Card className="gap-4 py-4 sm:py-6">
        <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
          {!providerAccountsEnabled ? (
            <Alert>
              <AlertTitle>{t('common.unavailable')}</AlertTitle>
              <AlertDescription>{t('providers.notConfiguredDetail')}</AlertDescription>
            </Alert>
          ) : (
            <>
              {/* Top Toolbar: Search + Compact Filter Pills + Account Count */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-1 flex-wrap items-center gap-2.5">
                  <Input
                    type="search"
                    value={listSearch}
                    onChange={(e) => setListSearch(e.target.value)}
                    placeholder={t('providers.searchPlaceholder')}
                    className="w-full sm:max-w-xs"
                  />
                  <fieldset
                    aria-label={t('providers.colStatus')}
                    className="m-0 inline-flex w-fit flex-wrap items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
                  >
                    {(
                      [
                        {
                          value: 'all',
                          label: t('providers.filterAll', { count: listCounts.all }),
                        },
                        {
                          value: 'enabled',
                          label: t('providers.filterEnabled', { count: listCounts.enabled }),
                        },
                        {
                          value: 'disabled',
                          label: t('providers.filterDisabled', { count: listCounts.disabled }),
                        },
                        {
                          value: 'custom',
                          label: t('providers.filterCustom', { count: listCounts.custom }),
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={listTab === opt.value}
                        onClick={() => setListTab(opt.value)}
                        className={
                          listTab === opt.value
                            ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                            : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </fieldset>
                </div>
                <span className="font-mono text-xs text-muted-foreground">
                  {t('providers.showingCount', {
                    filtered: filteredAccounts.length,
                    total: accounts.length,
                  })}
                </span>
              </div>

              {accountIssues === undefined ? (
                canOpenModels ? (
                  <p className="m-0 text-xs text-muted-foreground">
                    {t('providers.issueOpenModelsHint')}
                  </p>
                ) : null
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t('providers.issueLastChecked')}
                  </span>
                  <fieldset
                    aria-label={t('providers.issueAffectedAccounts')}
                    className="m-0 inline-flex w-fit max-w-full flex-wrap items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
                  >
                    {[
                      { value: 'all', label: t('providers.issueAllIssues') },
                      ...reasonGroups.map((reason) => ({
                        value: reason.code,
                        label: `${reason.title} ${reason.count}`,
                      })),
                    ].map((opt) => {
                      const active = activeIssue === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setIssueFilter(opt.value === 'all' ? 'all' : active ? 'all' : opt.value)
                          }
                          className={
                            active
                              ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                              : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                          }
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </fieldset>
                </div>
              )}

              {filteredAccounts.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  {accounts.length === 0
                    ? t('providers.emptyNoneRegistered')
                    : t('providers.emptyNoMatch')}
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('providers.colProvider')}</TableHead>
                      <TableHead>{t('providers.colType')}</TableHead>
                      <TableHead>{t('providers.colKeyStatus')}</TableHead>
                      <TableHead>{t('providers.colQuotaCap')}</TableHead>
                      <TableHead>{t('providers.colEnabled')}</TableHead>
                      <TableHead>{t('providers.colActions')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAccounts.map((acct) => {
                      const catEntry = catalogByKind.get(acct.providerKind);
                      const catalogName = catEntry?.name ?? acct.providerKind;
                      const isCustom = acct.providerKind === 'custom';
                      const isKeyless =
                        !acct.credentialConfigured && acct.authMechanism === 'keyless_or_api_key';
                      const rowType = classifyProviderRowType({
                        providerKind: acct.providerKind,
                        billingTier: acct.billingTier,
                        authMechanism: acct.authMechanism,
                        credentialConfigured: acct.credentialConfigured,
                      });
                      const inCooldown =
                        typeof acct.cooldownUntilMs === 'number' && acct.cooldownUntilMs > nowMs;
                      const isExpanded = settingsId === acct.accountId;
                      const isDeleting = deletingId === acct.accountId;
                      const accountIssue = issuesByAccount.get(acct.accountId);

                      return (
                        <Fragment key={acct.accountId}>
                          <TableRow>
                            <TableCell>
                              <div className="flex flex-col gap-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-semibold text-foreground">
                                    {acct.label}
                                  </span>
                                  {accountIssue ? (
                                    <Badge variant="warning">{accountIssue.title}</Badge>
                                  ) : null}
                                  {catalogName.toLowerCase() !== acct.label.toLowerCase() ? (
                                    <span className="text-[11px] text-muted-foreground">
                                      {catalogName}
                                    </span>
                                  ) : null}
                                </div>
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  {isCustom && acct.origin
                                    ? `${acct.accountId} · ${acct.origin}`
                                    : acct.accountId}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={
                                  rowType === 'custom'
                                    ? 'default'
                                    : rowType === 'free'
                                      ? 'secondary'
                                      : 'outline'
                                }
                              >
                                {rowType === 'custom'
                                  ? t('providers.typeBadgeCustom')
                                  : rowType === 'keyless'
                                    ? t('providers.typeBadgeKeyless')
                                    : rowType === 'free'
                                      ? t('providers.typeBadgeFree')
                                      : t('providers.typeBadgePayg')}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant={acct.credentialConfigured ? 'secondary' : 'outline'}>
                                {acct.credentialConfigured
                                  ? t('providers.encryptedBadge', {
                                      version:
                                        acct.credentialKeyVersion ?? t('providers.configuredLower'),
                                    })
                                  : isKeyless
                                    ? t('providers.keylessBadge')
                                    : t('providers.unconfigured')}
                              </Badge>
                            </TableCell>
                            <TableCell className="font-mono text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>
                                  {acct.quotaLimit
                                    ? `${acct.quotaLimit.toLocaleString('en-US')} ${acct.quotaUnit ?? 'RPD'}`
                                    : t('providers.unlimitedLabel')}
                                </span>
                                {inCooldown ? (
                                  <>
                                    <Badge variant="destructive">
                                      {t('providers.cooldownActive')}
                                    </Badge>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      onClick={() => void handleClearCooldown(acct)}
                                    >
                                      {t('providers.clearCooldown')}
                                    </Button>
                                  </>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="inline-flex items-center gap-2">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={acct.enabled}
                                  aria-label={t('providers.toggleEnabledAria', {
                                    accountId: acct.accountId,
                                  })}
                                  onClick={() => void handleToggle(acct, !acct.enabled)}
                                  className={`inline-flex h-[1.15rem] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                                    acct.enabled ? 'bg-primary' : 'bg-input'
                                  }`}
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`pointer-events-none block size-4 rounded-full bg-background ring-0 transition-transform ${
                                      acct.enabled
                                        ? 'translate-x-[calc(100%-2px)]'
                                        : 'translate-x-0'
                                    }`}
                                  />
                                </button>
                                <span className="text-[11px] text-muted-foreground">
                                  {acct.enabled ? t('common.enabled') : t('common.disabled')}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1.5">
                                <Button
                                  variant={isExpanded ? 'secondary' : 'outline'}
                                  size="sm"
                                  type="button"
                                  aria-expanded={isExpanded}
                                  onClick={() => openInlineSettings(acct, 'general')}
                                >
                                  <Settings2 className="size-3.5" aria-hidden="true" />
                                  {t('providers.settingsAction')}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  type="button"
                                  onClick={() => openInlineSettings(acct, 'rotate')}
                                >
                                  <KeyRound className="size-3.5" aria-hidden="true" />
                                  {t('providers.rotateKey')}
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  type="button"
                                  onClick={() =>
                                    setDeletingId((prev) =>
                                      prev === acct.accountId ? null : acct.accountId,
                                    )
                                  }
                                >
                                  <Trash2 className="size-3.5" aria-hidden="true" />
                                  {t('providers.deleteAction')}
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>

                          {/* Inline Delete Confirmation Row */}
                          {isDeleting && !isExpanded ? (
                            <TableRow className="bg-sunken">
                              <TableCell colSpan={6} className="p-3">
                                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs">
                                  <span className="font-medium text-foreground">
                                    {t('providers.deleteConfirmCopy', {
                                      accountId: acct.accountId,
                                    })}
                                  </span>
                                  <div className="flex items-center gap-2">
                                    <Button
                                      variant="destructive"
                                      size="sm"
                                      type="button"
                                      onClick={() => void handleConfirmDelete(acct.accountId)}
                                    >
                                      {t('providers.confirmDelete')}
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      onClick={() => setDeletingId(null)}
                                    >
                                      {t('common.cancel')}
                                    </Button>
                                  </div>
                                </div>
                              </TableCell>
                            </TableRow>
                          ) : null}

                          {/* Inline Expandable Settings Panel */}
                          {isExpanded && draft && draft.accountId === acct.accountId ? (
                            <TableRow className="bg-sunken">
                              <TableCell colSpan={6} className="p-4">
                                <div className="flex flex-col gap-4">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h3 className="m-0 text-sm font-semibold text-foreground">
                                      {t('providers.settingsTitle', { accountId: acct.accountId })}
                                    </h3>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      type="button"
                                      onClick={() => {
                                        setSettingsId(null);
                                        setDraft(null);
                                        setDeletingId(null);
                                      }}
                                    >
                                      {t('providers.closeSettings')}
                                    </Button>
                                  </div>

                                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                    {/* General, Origin & Quota Form */}
                                    <form
                                      onSubmit={(e) => void handleSaveSettings(e, acct)}
                                      className={`flex flex-col gap-3 rounded-lg border bg-card p-4 ${
                                        settingsFocus === 'general'
                                          ? 'border-brand'
                                          : 'border-border'
                                      }`}
                                    >
                                      <h4 className="m-0 text-xs font-semibold text-foreground">
                                        {t('providers.settingsGeneralSection')}
                                      </h4>
                                      <Field
                                        label={t('providers.colLabel')}
                                        htmlFor={`shadcn-pa-edit-label-${acct.accountId}`}
                                      >
                                        <Input
                                          id={`shadcn-pa-edit-label-${acct.accountId}`}
                                          value={draft.label}
                                          onChange={(e) =>
                                            setDraft((prev) =>
                                              prev ? { ...prev, label: e.target.value } : null,
                                            )
                                          }
                                        />
                                      </Field>
                                      <div className="inline-flex items-center gap-2 text-xs text-foreground">
                                        <button
                                          id={`shadcn-pa-edit-enabled-${acct.accountId}`}
                                          type="button"
                                          role="switch"
                                          aria-checked={draft.enabled}
                                          onClick={() =>
                                            setDraft((prev) =>
                                              prev ? { ...prev, enabled: !prev.enabled } : null,
                                            )
                                          }
                                          className={`inline-flex h-[1.15rem] w-8 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ${
                                            draft.enabled ? 'bg-primary' : 'bg-input'
                                          }`}
                                        >
                                          <span
                                            aria-hidden="true"
                                            className={`pointer-events-none block size-4 rounded-full bg-background ring-0 transition-transform ${
                                              draft.enabled
                                                ? 'translate-x-[calc(100%-2px)]'
                                                : 'translate-x-0'
                                            }`}
                                          />
                                        </button>
                                        <label htmlFor={`shadcn-pa-edit-enabled-${acct.accountId}`}>
                                          {t('providers.enabledToggleLabel')}
                                        </label>
                                      </div>

                                      {isCustom ? (
                                        <Field
                                          label={t('providers.customOriginLabel')}
                                          htmlFor={`shadcn-pa-edit-origin-${acct.accountId}`}
                                          hint={t('providers.customOriginHint')}
                                        >
                                          <Input
                                            id={`shadcn-pa-edit-origin-${acct.accountId}`}
                                            value={draft.origin}
                                            onChange={(e) =>
                                              setDraft((prev) =>
                                                prev ? { ...prev, origin: e.target.value } : null,
                                              )
                                            }
                                            placeholder={t('providers.customOriginPlaceholder')}
                                          />
                                        </Field>
                                      ) : (
                                        <div className="flex flex-col gap-1">
                                          <span className="text-xs font-medium text-foreground">
                                            {t('providers.pinnedOriginReadonly')}
                                          </span>
                                          <div className="rounded-md border border-border bg-muted px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
                                            {acct.origin}
                                          </div>
                                        </div>
                                      )}

                                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                                        <Field
                                          label={t('providers.quotaLimitLabel')}
                                          htmlFor={`shadcn-pa-edit-limit-${acct.accountId}`}
                                        >
                                          <Input
                                            id={`shadcn-pa-edit-limit-${acct.accountId}`}
                                            value={draft.quotaLimit}
                                            onChange={(e) =>
                                              setDraft((prev) =>
                                                prev
                                                  ? { ...prev, quotaLimit: e.target.value }
                                                  : null,
                                              )
                                            }
                                            placeholder={t('providers.quotaLimitPlaceholder')}
                                          />
                                        </Field>
                                        <Field
                                          label={t('providers.quotaUnitLabel')}
                                          htmlFor={`shadcn-pa-edit-unit-${acct.accountId}`}
                                        >
                                          <Select
                                            id={`shadcn-pa-edit-unit-${acct.accountId}`}
                                            value={draft.quotaUnit}
                                            onChange={(e) =>
                                              setDraft((prev) =>
                                                prev
                                                  ? {
                                                      ...prev,
                                                      quotaUnit: e.target.value as QuotaUnit,
                                                    }
                                                  : null,
                                              )
                                            }
                                          >
                                            {QUOTA_UNITS.map((u) => (
                                              <option key={u} value={u}>
                                                {u}
                                              </option>
                                            ))}
                                          </Select>
                                        </Field>
                                        <Field
                                          label={t('providers.quotaResetLabel')}
                                          htmlFor={`shadcn-pa-edit-reset-${acct.accountId}`}
                                        >
                                          <Select
                                            id={`shadcn-pa-edit-reset-${acct.accountId}`}
                                            value={draft.quotaReset}
                                            onChange={(e) =>
                                              setDraft((prev) =>
                                                prev
                                                  ? {
                                                      ...prev,
                                                      quotaReset: e.target
                                                        .value as QuotaResetPolicy,
                                                    }
                                                  : null,
                                              )
                                            }
                                          >
                                            {QUOTA_RESET_POLICIES.map((rp) => (
                                              <option key={rp} value={rp}>
                                                {resetLabel(rp)}
                                              </option>
                                            ))}
                                          </Select>
                                        </Field>
                                      </div>

                                      <div className="flex flex-wrap gap-2 pt-1">
                                        <Button type="submit" size="sm">
                                          {t('providers.saveSettings')}
                                        </Button>
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          onClick={() =>
                                            setDraft((prev) =>
                                              prev ? { ...prev, quotaLimit: '' } : null,
                                            )
                                          }
                                        >
                                          {t('providers.clearToUnlimited')}
                                        </Button>
                                      </div>
                                    </form>

                                    {/* Write-only Credential Rotation Form */}
                                    <form
                                      onSubmit={(e) => void handleRotate(e, acct)}
                                      className={`flex flex-col gap-3 rounded-lg border bg-card p-4 ${
                                        settingsFocus === 'rotate'
                                          ? 'border-brand'
                                          : 'border-border'
                                      }`}
                                    >
                                      <h4 className="m-0 text-xs font-semibold text-foreground">
                                        {t('providers.settingsCredentialSection')}
                                      </h4>
                                      <p className="m-0 text-xs text-muted-foreground">
                                        {t('providers.rotateConfirmCopy', {
                                          accountId: acct.accountId,
                                        })}
                                      </p>
                                      {catEntry?.requiresAccountId ? (
                                        <Field
                                          label={t('providers.rotateAccountIdentifierLabel')}
                                          htmlFor={`shadcn-pa-rotate-ident-${acct.accountId}`}
                                        >
                                          <Input
                                            id={`shadcn-pa-rotate-ident-${acct.accountId}`}
                                            value={draft.rotateAccountIdentifier}
                                            onChange={(e) =>
                                              setDraft((prev) =>
                                                prev
                                                  ? {
                                                      ...prev,
                                                      rotateAccountIdentifier: e.target.value,
                                                    }
                                                  : null,
                                              )
                                            }
                                            placeholder={t(
                                              'providers.accountIdentifierPlaceholder',
                                            )}
                                          />
                                        </Field>
                                      ) : null}
                                      {catEntry?.keylessAllowed ? (
                                        <div className="inline-flex items-center gap-2 text-xs text-foreground">
                                          <Checkbox
                                            id={`shadcn-pa-rotate-keyless-${acct.accountId}`}
                                            checked={draft.rotateKeyless}
                                            onCheckedChange={(checked) =>
                                              setDraft((prev) =>
                                                prev
                                                  ? { ...prev, rotateKeyless: checked === true }
                                                  : null,
                                              )
                                            }
                                          />
                                          <label
                                            htmlFor={`shadcn-pa-rotate-keyless-${acct.accountId}`}
                                          >
                                            {t('providers.switchToKeylessLabel')}
                                          </label>
                                        </div>
                                      ) : null}
                                      <Field
                                        label={t('providers.rotateFieldLabel')}
                                        htmlFor={`shadcn-pa-rotate-secret-${acct.accountId}`}
                                      >
                                        <Input
                                          id={`shadcn-pa-rotate-secret-${acct.accountId}`}
                                          type="password"
                                          value={draft.rotateSecret}
                                          onChange={(e) =>
                                            setDraft((prev) =>
                                              prev
                                                ? { ...prev, rotateSecret: e.target.value }
                                                : null,
                                            )
                                          }
                                          placeholder={t('providers.rotatePlaceholder')}
                                        />
                                      </Field>
                                      <div className="flex flex-wrap gap-2 pt-1">
                                        <Button type="submit" size="sm">
                                          {t('providers.confirmKeyRotation')}
                                        </Button>
                                      </div>
                                    </form>
                                  </div>

                                  {/* Inline Delete Bar */}
                                  <div
                                    className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs ${
                                      isDeleting
                                        ? 'border-destructive/40 bg-destructive/10'
                                        : 'border-border bg-card'
                                    }`}
                                  >
                                    <span className="font-mono text-muted-foreground">
                                      {isDeleting
                                        ? t('providers.deleteConfirmCopy', {
                                            accountId: acct.accountId,
                                          })
                                        : `${acct.accountId} · ${acct.providerKind}`}
                                    </span>
                                    <div className="flex items-center gap-2">
                                      {isDeleting ? (
                                        <>
                                          <Button
                                            variant="destructive"
                                            size="sm"
                                            type="button"
                                            onClick={() => void handleConfirmDelete(acct.accountId)}
                                          >
                                            {t('providers.confirmDelete')}
                                          </Button>
                                          <Button
                                            variant="outline"
                                            size="sm"
                                            type="button"
                                            onClick={() => setDeletingId(null)}
                                          >
                                            {t('common.cancel')}
                                          </Button>
                                        </>
                                      ) : (
                                        <Button
                                          variant="outline"
                                          size="sm"
                                          type="button"
                                          onClick={() => setDeletingId(acct.accountId)}
                                        >
                                          <Trash2 className="size-3.5" aria-hidden="true" />
                                          {t('providers.deleteAction')}
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </TableCell>
                            </TableRow>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* Modal: + Add Provider (Searchable Catalog Picker) & + Custom Provider */}
      <Dialog
        open={modalMode !== 'closed'}
        onOpenChange={(open) => {
          if (!open) {
            setModalMode('closed');
            setModalNotice(null);
          }
        }}
      >
        <DialogContent
          className={modalMode === 'catalog' ? 'max-w-3xl' : 'max-w-xl'}
          closeLabel={t('providers.closeSettings')}
        >
          {modalMode === 'catalog' ? (
            <>
              <DialogHeader>
                <DialogTitle>{t('providers.catalogModalTitle')}</DialogTitle>
                <DialogDescription>{t('providers.catalogModalSubtitle')}</DialogDescription>
              </DialogHeader>

              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <fieldset
                    aria-label={t('providers.providerLabel')}
                    className="m-0 inline-flex w-fit flex-wrap items-center rounded-lg border border-border bg-muted p-[3px] text-muted-foreground"
                  >
                    {(
                      [
                        {
                          value: 'all',
                          label: t('providers.catalogFilterAll', { count: catCounts.all }),
                        },
                        {
                          value: 'free_tier',
                          label: t('providers.catalogFilterFree', { count: catCounts.free_tier }),
                        },
                        {
                          value: 'account_plan',
                          label: t('providers.catalogFilterAccount', {
                            count: catCounts.account_plan,
                          }),
                        },
                        {
                          value: 'standard',
                          label: t('providers.catalogFilterStandard', {
                            count: catCounts.standard,
                          }),
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={catFilter === opt.value}
                        onClick={() => setCatFilter(opt.value)}
                        className={
                          catFilter === opt.value
                            ? 'inline-flex h-7 items-center rounded-md bg-background px-2.5 text-xs font-semibold whitespace-nowrap text-foreground shadow-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
                            : 'inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
                        }
                      >
                        {opt.label}
                      </button>
                    ))}
                  </fieldset>
                  <Button variant="outline" size="sm" type="button" onClick={openCustomModal}>
                    <Plus className="size-3.5" aria-hidden="true" />
                    {t('providers.addCustomCta')}
                  </Button>
                </div>

                <Input
                  type="search"
                  value={catSearch}
                  onChange={(e) => setCatSearch(e.target.value)}
                  placeholder={t('providers.catalogSearchPlaceholder')}
                />

                <div className="grid max-h-96 grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                  {visibleCatalog.map((entry) => {
                    const connected = connectedByKind.get(entry.kind) ?? 0;
                    const isFree = entry.billingTier === 'free' || entry.billingTier === 'account';
                    const isCustomEntry = entry.kind === 'custom';
                    return (
                      <div
                        key={entry.kind}
                        className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-foreground">
                            {entry.name}
                          </span>
                          <Badge
                            variant={isCustomEntry ? 'default' : isFree ? 'secondary' : 'outline'}
                          >
                            {isCustomEntry
                              ? t('providers.typeBadgeCustom')
                              : isFree
                                ? t('overview.usageBar.badgeFree')
                                : t('overview.usageBar.badgePayg')}
                          </Badge>
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          {authLabel(entry.authMechanism)}
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {entry.defaultQuota
                            ? `${entry.defaultQuota.limit.toLocaleString('en-US')} ${entry.defaultQuota.unit}`
                            : t('providers.unlimitedLabel')}
                        </span>
                        <div className="mt-auto flex items-center justify-between gap-2 pt-1.5">
                          {connected > 0 ? (
                            <Badge variant="secondary">
                              {t('providers.connectedCount', { count: connected })}
                            </Badge>
                          ) : (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              {entry.kind}
                            </span>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            onClick={() => selectEntry(entry)}
                          >
                            {t('providers.connectAction')}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <>
              <DialogHeader>
                <div className="flex items-center gap-2">
                  {!isCustomModal ? (
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      onClick={() => {
                        setModalNotice(null);
                        setModalMode('catalog');
                      }}
                    >
                      <ArrowLeft className="size-3.5" aria-hidden="true" />
                      {t('providers.backToCatalog')}
                    </Button>
                  ) : null}
                  <DialogTitle>
                    {isCustomModal
                      ? t('providers.customModalTitle')
                      : `${t('providers.catalogModalTitle')} · ${selectedEntry?.name ?? kind}`}
                  </DialogTitle>
                </div>
                <DialogDescription>
                  {isCustomModal ? t('providers.customModalSubtitle') : t('providers.apiKeyHint')}
                </DialogDescription>
              </DialogHeader>

              {modalNotice ? (
                <Alert variant={modalNotice.tone === 'error' ? 'destructive' : 'default'}>
                  <AlertTitle>{t('common.unavailable')}</AlertTitle>
                  <AlertDescription>{modalNotice.text}</AlertDescription>
                </Alert>
              ) : null}

              <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-3.5">
                {!isCustomModal && selectedEntry ? (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-track/60 p-3 text-xs">
                    <span className="font-semibold text-foreground">
                      {authLabel(selectedEntry.authMechanism)}
                    </span>
                    <span className="text-muted-foreground">
                      {authGuide(selectedEntry.authMechanism)}
                    </span>
                    {selectedEntry.signupUrl?.startsWith('https://') ? (
                      <a
                        href={selectedEntry.signupUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex w-fit items-center gap-1 font-semibold text-brand hover:underline"
                      >
                        {t('providers.getCredentialLink')}
                        <ExternalLink className="size-3" aria-hidden="true" />
                      </a>
                    ) : null}
                  </div>
                ) : null}

                {isCustomModal ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label={t('providers.customDisplayNameLabel')} htmlFor="shadcn-pa-label">
                      <Input
                        id="shadcn-pa-label"
                        value={label}
                        onChange={(e) => {
                          const next = e.target.value;
                          setLabel(next);
                          if (!accountIdManual) {
                            setAccountId(next.trim() ? slugifyCustomAccountId(next) : '');
                          }
                        }}
                        placeholder={t('providers.customDisplayNamePlaceholder')}
                      />
                    </Field>
                    <Field
                      label={t('providers.colAccountId')}
                      htmlFor="shadcn-pa-id"
                      hint={t('providers.customAccountIdHint')}
                    >
                      <Input
                        id="shadcn-pa-id"
                        value={accountId}
                        onChange={(e) => {
                          setAccountId(e.target.value);
                          setAccountIdManual(true);
                        }}
                        placeholder="custom-my-vllm"
                      />
                    </Field>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <Field label={t('providers.providerLabel')} htmlFor="shadcn-pa-kind">
                      <Select
                        id="shadcn-pa-kind"
                        value={kind}
                        onChange={(e) => {
                          const next = catalogByKind.get(e.target.value);
                          if (next) selectEntry(next);
                          else setKind(e.target.value as ProviderAccountKind);
                        }}
                      >
                        {catalog.map((c) => (
                          <option key={c.kind} value={c.kind}>
                            {c.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label={t('providers.colAccountId')} htmlFor="shadcn-pa-id">
                      <Input
                        id="shadcn-pa-id"
                        value={accountId}
                        onChange={(e) => {
                          setAccountId(e.target.value);
                          setAccountIdManual(true);
                        }}
                        placeholder={t('providers.accountIdPlaceholder')}
                      />
                    </Field>
                    <Field label={t('providers.colLabel')} htmlFor="shadcn-pa-label">
                      <Input
                        id="shadcn-pa-label"
                        value={label}
                        onChange={(e) => setLabel(e.target.value)}
                        placeholder={t('providers.labelPlaceholder')}
                      />
                    </Field>
                  </div>
                )}

                <Field
                  label={
                    isCustomModal
                      ? t('providers.customOriginLabel')
                      : t('providers.httpsOriginLabel')
                  }
                  htmlFor="shadcn-pa-origin"
                  hint={
                    isCustomModal ? t('providers.customOriginHint') : t('providers.httpsOriginHint')
                  }
                >
                  <Input
                    id="shadcn-pa-origin"
                    value={origin}
                    onChange={(e) => setOrigin(e.target.value)}
                    placeholder={
                      isCustomModal
                        ? t('providers.customOriginPlaceholder')
                        : t('providers.originPlaceholder')
                    }
                  />
                </Field>

                {!isCustomModal && selectedEntry?.requiresAccountId ? (
                  <Field
                    label={t('providers.accountIdentifierLabel')}
                    htmlFor="shadcn-pa-acct-ident"
                  >
                    <Input
                      id="shadcn-pa-acct-ident"
                      value={accountIdentifier}
                      onChange={(e) => setAccountIdentifier(e.target.value)}
                      placeholder={t('providers.accountIdentifierPlaceholder')}
                    />
                  </Field>
                ) : null}

                {isCustomModal || selectedEntry?.keylessAllowed ? (
                  <div className="inline-flex items-center gap-2 text-xs text-foreground">
                    <Checkbox
                      id="shadcn-pa-keyless"
                      checked={keyless}
                      onCheckedChange={(checked) => setKeyless(checked === true)}
                    />
                    <label htmlFor="shadcn-pa-keyless">{t('providers.keylessToggleLabel')}</label>
                  </div>
                ) : null}

                <Field label={t('providers.apiKeyLabel')} htmlFor="shadcn-pa-secret">
                  <Input
                    id="shadcn-pa-secret"
                    type="password"
                    value={credential}
                    onChange={(e) => setCredential(e.target.value)}
                    placeholder={t('providers.keyPlaceholder')}
                  />
                </Field>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <Field label={t('providers.quotaLimitLabel')} htmlFor="shadcn-pa-quota-limit">
                    <Input
                      id="shadcn-pa-quota-limit"
                      value={quotaLimit}
                      onChange={(e) => setQuotaLimit(e.target.value)}
                      placeholder={t('providers.quotaLimitPlaceholder')}
                    />
                  </Field>
                  <Field label={t('providers.quotaUnitLabel')} htmlFor="shadcn-pa-quota-unit">
                    <Select
                      id="shadcn-pa-quota-unit"
                      value={quotaUnit}
                      onChange={(e) => setQuotaUnit(e.target.value as QuotaUnit)}
                    >
                      {QUOTA_UNITS.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t('providers.quotaResetLabel')} htmlFor="shadcn-pa-quota-reset">
                    <Select
                      id="shadcn-pa-quota-reset"
                      value={quotaResetPolicy}
                      onChange={(e) => setQuotaResetPolicy(e.target.value as QuotaResetPolicy)}
                    >
                      {QUOTA_RESET_POLICIES.map((rp) => (
                        <option key={rp} value={rp}>
                          {resetLabel(rp)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setModalMode('closed');
                      setModalNotice(null);
                    }}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button type="submit" size="sm" disabled={submitting}>
                    {isCustomModal
                      ? t('providers.customAddSubmit')
                      : t('providers.registerAccount')}
                  </Button>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
