import { ExternalLink, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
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
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription, AlertTitle } from '../ds/callout.tsx';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../ds/card.tsx';
import { Checkbox } from '../ds/checkbox.tsx';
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
}

type CatalogFilter = 'all' | 'free_tier' | 'account_plan' | 'standard';

export function ProvidersView({
  request,
  providerAccountsEnabled,
  onUnauthenticated,
}: ProvidersViewProps) {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<readonly ProviderCatalogEntry[]>(PROVIDER_CATALOG);
  const [accounts, setAccounts] = useState<readonly RedactedProviderAccountView[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: 'ok' | 'error';
    readonly text: string;
  } | null>(null);

  // Catalog filter/search
  const [catFilter, setCatFilter] = useState<CatalogFilter>('all');
  const [catSearch, setCatSearch] = useState('');

  // Account creation form state
  const [kind, setKind] = useState<ProviderAccountKind>('groq');
  const [accountId, setAccountId] = useState('');
  const [label, setLabel] = useState('');
  const [origin, setOrigin] = useState('https://api.groq.com');
  const [accountIdentifier, setAccountIdentifier] = useState('');
  const [credential, setCredential] = useState('');
  const [keyless, setKeyless] = useState(false);
  const [quotaLimit, setQuotaLimit] = useState('1000');
  const [quotaUnit, setQuotaUnit] = useState<QuotaUnit>('RPD');
  const [quotaResetPolicy, setQuotaResetPolicy] = useState<QuotaResetPolicy>('rolling_24h');
  const [submitting, setSubmitting] = useState(false);

  // Inline rotate / edit states
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotateSecret, setRotateSecret] = useState('');
  const [rotateAccountIdentifier, setRotateAccountIdentifier] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editQuotaLimit, setEditQuotaLimit] = useState('');
  const [editQuotaUnit, setEditQuotaUnit] = useState<QuotaUnit>('RPD');
  const [editQuotaReset, setEditQuotaReset] = useState<QuotaResetPolicy>('midnight_utc');

  const parseQuotaInput = (
    raw: string,
  ): { readonly ok: true; readonly value: number | null } | { readonly ok: false } => {
    const trimmed = raw.trim();
    if (trimmed === '') return { ok: true, value: null };
    if (!/^[1-9][0-9]*$/u.test(trimmed)) return { ok: false };
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) return { ok: false };
    return { ok: true, value: parsed };
  };

  const isValidAccountIdent = (value: string): boolean => /^[A-Za-z0-9_-]{8,64}$/u.test(value);
  const isValidCombinedSecret = (value: string): boolean => {
    const idx = value.indexOf(':');
    if (idx <= 0 || idx === value.length - 1) return false;
    const id = value.slice(0, idx);
    const token = value.slice(idx + 1);
    return isValidAccountIdent(id) && token.length > 0 && !/[\s\r\n]/u.test(token);
  };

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

  const selectEntry = (entry: ProviderCatalogEntry) => {
    setKind(entry.kind);
    setOrigin(entry.defaultOrigin);
    setAccountId(`acct-${entry.kind}-01`);
    setLabel(entry.name);
    setAccountIdentifier('');
    setCredential('');
    setKeyless(entry.keylessAllowed);
    setQuotaLimit(entry.defaultQuota ? String(entry.defaultQuota.limit) : '');
    setQuotaUnit(entry.defaultQuota?.unit ?? 'RPD');
    setQuotaResetPolicy(entry.defaultQuota?.resetPolicy ?? 'midnight_utc');
    setNotice(null);
  };

  const selectedEntry = catalog.find((item) => item.kind === kind) ?? catalog[0];
  const connectedByKind = new Map<string, number>();
  for (const a of accounts) {
    connectedByKind.set(a.providerKind, (connectedByKind.get(a.providerKind) ?? 0) + 1);
  }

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

  const query = catSearch.trim().toLowerCase();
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
      query &&
      !e.name.toLowerCase().includes(query) &&
      !e.kind.toLowerCase().includes(query) &&
      !e.authMechanism.toLowerCase().includes(query)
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
    return res;
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedId = accountId.trim();
    const trimmedLabel = label.trim();
    const trimmedOrigin = origin.trim();
    const trimmedAcctId = accountIdentifier.trim();
    const rawSecret = credential;
    const isKeylessSubmit = selectedEntry?.keylessAllowed === true && keyless && !rawSecret;
    setCredential('');
    if (!trimmedId || !trimmedLabel || !trimmedOrigin || (!isKeylessSubmit && !rawSecret)) {
      setNotice({ tone: 'error', text: t('providers.errAllFieldsRequired') });
      return;
    }
    if (
      selectedEntry?.requiresAccountId &&
      !(
        (trimmedAcctId !== '' && isValidAccountIdent(trimmedAcctId)) ||
        (trimmedAcctId === '' && isValidCombinedSecret(rawSecret))
      )
    ) {
      setNotice({ tone: 'error', text: t('providers.errAccountIdentifierRequired') });
      return;
    }
    const parsedQuota = parseQuotaInput(quotaLimit);
    if (!parsedQuota.ok) {
      setNotice({ tone: 'error', text: t('providers.errInvalidQuotaLimit') });
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        action: 'create',
        accountId: trimmedId,
        providerKind: kind,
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
        setLabel('');
        setAccountIdentifier('');
        setNotice({ tone: 'ok', text: t('providers.registeredNotice', { accountId: trimmedId }) });
        await loadData();
      } else {
        setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (acct: RedactedProviderAccountView) => {
    const res = await postWrite({
      action: 'set-enabled',
      accountId: acct.accountId,
      enabled: !acct.enabled,
    });
    if (!res) return;
    if (res.ok) {
      setNotice({
        tone: 'ok',
        text: t('providers.toggledNotice', {
          accountId: acct.accountId,
          state: !acct.enabled ? t('common.enabled') : t('common.disabled'),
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

  const rotatingAccount = rotatingId ? accounts.find((a) => a.accountId === rotatingId) : undefined;
  const rotatingCatalogEntry = rotatingAccount
    ? catalog.find((c) => c.kind === rotatingAccount.providerKind)
    : undefined;

  const handleRotate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rotatingId) return;
    const secret = rotateSecret;
    const trimmedAcctIdent = rotateAccountIdentifier.trim();
    setRotateSecret('');
    if (!secret) {
      setNotice({ tone: 'error', text: t('providers.errEmptyKey') });
      return;
    }
    if (
      rotatingCatalogEntry?.requiresAccountId &&
      !(
        (trimmedAcctIdent !== '' && isValidAccountIdent(trimmedAcctIdent)) ||
        (trimmedAcctIdent === '' && isValidCombinedSecret(secret))
      )
    ) {
      setNotice({ tone: 'error', text: t('providers.errAccountIdentifierRequired') });
      return;
    }
    const res = await postWrite({
      action: 'rotate-credential',
      accountId: rotatingId,
      credential: secret,
      ...(trimmedAcctIdent ? { accountIdentifier: trimmedAcctIdent } : {}),
    });
    const targetId = rotatingId;
    setRotatingId(null);
    setRotateAccountIdentifier('');
    if (!res) return;
    if (res.ok) {
      setNotice({
        tone: 'ok',
        text: t('providers.rotatedNotice', {
          accountId: targetId,
          version: t('providers.updatedLower'),
        }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingId) return;
    const existing = accounts.find((a) => a.accountId === editingId);
    const trimmed = editLabel.trim();
    if (!trimmed) {
      setNotice({ tone: 'error', text: t('providers.errEmptyLabel') });
      return;
    }
    const parsedQuota = parseQuotaInput(editQuotaLimit);
    if (!parsedQuota.ok) {
      setNotice({ tone: 'error', text: t('providers.errInvalidQuotaLimit') });
      return;
    }
    const payload: Record<string, unknown> = {
      action: 'update',
      accountId: editingId,
      label: trimmed,
      enabled: existing?.enabled ?? true,
    };
    if (parsedQuota.value === null) {
      payload.quotaLimit = null;
      payload.quotaUnit = null;
      payload.quotaResetPolicy = null;
    } else {
      payload.quotaLimit = parsedQuota.value;
      payload.quotaUnit = editQuotaUnit;
      payload.quotaResetPolicy = editQuotaReset;
    }
    const targetId = editingId;
    const res = await postWrite(payload);
    setEditingId(null);
    if (!res) return;
    if (res.ok) {
      setNotice({
        tone: 'ok',
        text: t('providers.updatedMetadataNotice', { accountId: targetId }),
      });
      await loadData();
    } else {
      setNotice({ tone: 'error', text: `${t('common.unavailable')} (HTTP ${res.status})` });
    }
  };

  const nowMs = Date.now();

  return (
    <section aria-label={t('nav.providers.label')} className="flex flex-col gap-5">
      <PageHeader
        eyebrow={t('nav.group.routingModels')}
        title={t('nav.providers.label')}
        description={t('providers.shadcnSubtitle')}
        actions={
          <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {t('providers.refreshAccounts')}
          </Button>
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

      {/* Native Provider Catalog & Quick Connect */}
      <Card className="gap-4 py-4 sm:py-6">
        <CardHeader className="flex flex-col gap-3 border-b px-4 pb-4 sm:flex-row sm:items-start sm:justify-between sm:px-6">
          <div className="space-y-1">
            <CardTitle>{t('providers.catalogTitle')}</CardTitle>
            <CardDescription>{t('providers.catalogSubtitle')}</CardDescription>
          </div>
          <CardAction>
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
                    label: t('providers.catalogFilterAccount', { count: catCounts.account_plan }),
                  },
                  {
                    value: 'standard',
                    label: t('providers.catalogFilterStandard', { count: catCounts.standard }),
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
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
          <Input
            type="search"
            value={catSearch}
            onChange={(e) => setCatSearch(e.target.value)}
            placeholder={t('providers.catalogSearchPlaceholder')}
          />
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {visibleCatalog.map((entry) => {
              const connected = connectedByKind.get(entry.kind) ?? 0;
              const isFree = entry.billingTier === 'free' || entry.billingTier === 'account';
              const isSelected = entry.kind === kind;
              return (
                <div
                  key={entry.kind}
                  className={`flex flex-col gap-1.5 rounded-lg border p-3 transition-colors ${
                    isSelected ? 'border-brand bg-brand-soft/30' : 'border-border bg-card'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold text-foreground">
                      {entry.name}
                    </span>
                    <Badge variant={isFree ? 'secondary' : 'outline'}>
                      {isFree ? t('overview.usageBar.badgeFree') : t('overview.usageBar.badgePayg')}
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
        </CardContent>
      </Card>

      {/* Connected Provider Accounts */}
      <Card className="gap-4 py-4 sm:py-6">
        <CardHeader className="border-b px-4 pb-4 sm:px-6">
          <CardTitle>{t('providers.title')}</CardTitle>
          <CardDescription>{t('nav.providers.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 px-4 sm:px-6">
          {!providerAccountsEnabled ? (
            <Alert>
              <AlertTitle>{t('common.unavailable')}</AlertTitle>
              <AlertDescription>{t('providers.notConfiguredDetail')}</AlertDescription>
            </Alert>
          ) : accounts.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('providers.emptyNoneRegistered')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('providers.colAccountId')}</TableHead>
                  <TableHead>{t('providers.colProvider')}</TableHead>
                  <TableHead>{t('providers.colLabel')}</TableHead>
                  <TableHead>{t('providers.colAuth')}</TableHead>
                  <TableHead>{t('providers.colQuota')}</TableHead>
                  <TableHead>{t('providers.colStatus')}</TableHead>
                  <TableHead>{t('providers.colActions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((acct) => {
                  const inCooldown =
                    typeof acct.cooldownUntilMs === 'number' && acct.cooldownUntilMs > nowMs;
                  return (
                    <TableRow key={acct.accountId}>
                      <TableCell className="font-mono text-xs">{acct.accountId}</TableCell>
                      <TableCell>
                        <Badge variant="secondary">{acct.providerKind}</Badge>
                      </TableCell>
                      <TableCell className="text-xs">{acct.label}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {authLabel(acct.authMechanism ?? 'api_key')}
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>
                            {acct.quotaLimit
                              ? `${acct.quotaLimit.toLocaleString('en-US')} ${acct.quotaUnit ?? 'RPD'}`
                              : t('providers.unlimitedLabel')}
                          </span>
                          {inCooldown ? (
                            <Badge variant="destructive">{t('providers.cooldownActive')}</Badge>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={acct.enabled ? 'secondary' : 'outline'}>
                          {acct.enabled ? t('common.enabled') : t('common.disabled')}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            onClick={() => void handleToggle(acct)}
                          >
                            {acct.enabled ? t('common.disable') : t('common.enable')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            onClick={() => {
                              setRotatingId(acct.accountId);
                              setRotateAccountIdentifier('');
                              setRotateSecret('');
                              setEditingId(null);
                            }}
                          >
                            {t('providers.rotateKey')}
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            onClick={() => {
                              setEditingId(acct.accountId);
                              setRotatingId(null);
                              setEditLabel(acct.label);
                              setEditQuotaLimit(acct.quotaLimit ? String(acct.quotaLimit) : '');
                              setEditQuotaUnit(acct.quotaUnit ?? 'RPD');
                              setEditQuotaReset(acct.quotaResetPolicy ?? 'midnight_utc');
                            }}
                          >
                            {t('providers.editQuota')}
                          </Button>
                          {inCooldown ? (
                            <Button
                              variant="outline"
                              size="sm"
                              type="button"
                              onClick={() => void handleClearCooldown(acct)}
                            >
                              {t('providers.clearCooldown')}
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}

          {rotatingId ? (
            <form
              onSubmit={(e) => void handleRotate(e)}
              className="flex flex-col gap-3 rounded-lg border border-border bg-track/50 p-4"
            >
              <p className="text-xs text-muted-foreground">
                {t('providers.rotateConfirmCopy', { accountId: rotatingId })}
              </p>
              {rotatingCatalogEntry?.requiresAccountId ? (
                <Field
                  label={t('providers.rotateAccountIdentifierLabel')}
                  htmlFor="shadcn-pa-rotate-acct-ident"
                >
                  <Input
                    id="shadcn-pa-rotate-acct-ident"
                    value={rotateAccountIdentifier}
                    onChange={(e) => setRotateAccountIdentifier(e.target.value)}
                    placeholder={t('providers.accountIdentifierPlaceholder')}
                  />
                </Field>
              ) : null}
              <Field label={t('providers.rotateFieldLabel')} htmlFor="shadcn-pa-rotate-secret">
                <Input
                  id="shadcn-pa-rotate-secret"
                  type="password"
                  value={rotateSecret}
                  onChange={(e) => setRotateSecret(e.target.value)}
                  placeholder={t('providers.rotatePlaceholder')}
                />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" size="sm">
                  {t('providers.confirmKeyRotation')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setRotateSecret('');
                    setRotateAccountIdentifier('');
                    setRotatingId(null);
                  }}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          ) : null}

          {editingId ? (
            <form
              onSubmit={(e) => void handleSaveEdit(e)}
              className="flex flex-col gap-3 rounded-lg border border-border bg-track/50 p-4"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <Field
                  label={t('providers.updateLabelFor', { accountId: editingId })}
                  htmlFor="shadcn-pa-edit-label"
                >
                  <Input
                    id="shadcn-pa-edit-label"
                    value={editLabel}
                    onChange={(e) => setEditLabel(e.target.value)}
                  />
                </Field>
                <Field label={t('providers.quotaLimitLabel')} htmlFor="shadcn-pa-edit-limit">
                  <Input
                    id="shadcn-pa-edit-limit"
                    value={editQuotaLimit}
                    onChange={(e) => setEditQuotaLimit(e.target.value)}
                    placeholder={t('providers.quotaLimitPlaceholder')}
                  />
                </Field>
                <Field label={t('providers.quotaUnitLabel')} htmlFor="shadcn-pa-edit-unit">
                  <Select
                    id="shadcn-pa-edit-unit"
                    value={editQuotaUnit}
                    onChange={(e) => setEditQuotaUnit(e.target.value as QuotaUnit)}
                  >
                    {QUOTA_UNITS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('providers.quotaResetLabel')} htmlFor="shadcn-pa-edit-reset">
                  <Select
                    id="shadcn-pa-edit-reset"
                    value={editQuotaReset}
                    onChange={(e) => setEditQuotaReset(e.target.value as QuotaResetPolicy)}
                  >
                    {QUOTA_RESET_POLICIES.map((rp) => (
                      <option key={rp} value={rp}>
                        {resetLabel(rp)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="flex gap-2">
                <Button type="submit" size="sm">
                  {t('providers.saveLabel')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setEditingId(null)}
                >
                  {t('common.cancel')}
                </Button>
              </div>
            </form>
          ) : null}
        </CardContent>
      </Card>

      {/* Connect Provider Account Form */}
      {providerAccountsEnabled ? (
        <Card className="gap-4 py-4 sm:py-6">
          <CardHeader className="border-b px-4 pb-4 sm:px-6">
            <CardTitle>{t('providers.registerCardTitle')}</CardTitle>
            <CardDescription>{t('providers.apiKeyHint')}</CardDescription>
          </CardHeader>
          <CardContent className="px-4 sm:px-6">
            <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-4">
              {selectedEntry ? (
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

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label={t('providers.colAccountId')} htmlFor="shadcn-pa-id">
                  <Input
                    id="shadcn-pa-id"
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder={t('providers.accountIdPlaceholder')}
                  />
                </Field>
                <Field label={t('providers.providerLabel')} htmlFor="shadcn-pa-kind">
                  <Select
                    id="shadcn-pa-kind"
                    value={kind}
                    onChange={(e) => {
                      const next = catalog.find((c) => c.kind === e.target.value);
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
                <Field label={t('providers.colLabel')} htmlFor="shadcn-pa-label">
                  <Input
                    id="shadcn-pa-label"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder={t('providers.labelPlaceholder')}
                  />
                </Field>
                <Field label={t('providers.httpsOriginLabel')} htmlFor="shadcn-pa-origin">
                  <Input
                    id="shadcn-pa-origin"
                    value={origin}
                    onChange={(e) => setOrigin(e.target.value)}
                    placeholder={t('providers.originPlaceholder')}
                  />
                </Field>
              </div>

              {selectedEntry?.requiresAccountId ? (
                <Field label={t('providers.accountIdentifierLabel')} htmlFor="shadcn-pa-acct-ident">
                  <Input
                    id="shadcn-pa-acct-ident"
                    value={accountIdentifier}
                    onChange={(e) => setAccountIdentifier(e.target.value)}
                    placeholder={t('providers.accountIdentifierPlaceholder')}
                  />
                </Field>
              ) : null}

              {selectedEntry?.keylessAllowed ? (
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

              <div>
                <Button type="submit" disabled={submitting}>
                  {t('providers.registerAccount')}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}
    </section>
  );
}
