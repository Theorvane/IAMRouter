import { RotateCcw, Save, Sparkles, Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription } from '../ds/callout.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ds/card.tsx';
import { Label } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { Switch } from '../ds/switch.tsx';
import { useI18n } from '../lib/preferences.tsx';
export interface JevConfigPayload {
  readonly enabled: boolean;
  readonly endpointUrl: string | null;
  readonly origin: string | null;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly defaultSharePrompt: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenUpdatedAt: number | null;
  readonly updatedAt: number | null;
  readonly source: 'database' | 'environment' | 'unconfigured';
  readonly writable?: boolean;
  readonly envFallbackAvailable?: boolean;
}

export interface JevTestResultPayload {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly status: number | null;
  readonly modelUsed: string | null;
  readonly error: string | null;
}

export function JevSettingsPanel({
  request,
  canWrite = false,
  canWriteJev,
  jevConfigWritable = false,
  jevChoiceEnabled = false,
  onJevStatusChanged,
  onUnauthenticated,
}: {
  readonly request: CatalogRequest;
  readonly canWrite?: boolean;
  readonly canWriteJev?: boolean | undefined;
  readonly jevConfigWritable?: boolean;
  readonly jevChoiceEnabled?: boolean;
  readonly onJevStatusChanged?:
    | ((next: { readonly active: boolean; readonly origin: string | null }) => void)
    | undefined;
  readonly onUnauthenticated: () => void;
}) {
  const { t } = useI18n();
  const [stateJev, setStateJev] = useState<{ configured: boolean; origin?: string } | null>(null);
  const [jevConfig, setJevConfig] = useState<JevConfigPayload | null>(null);
  const [jevEnabled, setJevEnabled] = useState(false);
  const [jevEndpointUrl, setJevEndpointUrl] = useState('');
  const [jevToken, setJevToken] = useState('');
  const [jevClearToken, setJevClearToken] = useState(false);
  const [jevModel, setJevModel] = useState('');
  const [jevTimeoutMs, setJevTimeoutMs] = useState('3000');
  const [jevDefaultSharePrompt, setJevDefaultSharePrompt] = useState(false);
  const [jevSaving, setJevSaving] = useState(false);
  const [jevTesting, setJevTesting] = useState(false);
  const [jevResetting, setJevResetting] = useState(false);
  const [jevNotice, setJevNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [jevTestResult, setJevTestResult] = useState<JevTestResultPayload | null>(null);

  // Clear write-only token input on pagehide (matching built-in dashboard secret hygiene).
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const clearSecrets = () => {
      setJevToken('');
      setJevClearToken(false);
    };
    window.addEventListener('pagehide', clearSecrets);
    return () => {
      window.removeEventListener('pagehide', clearSecrets);
    };
  }, []);

  const applyJevPayload = useCallback(
    (payload: JevConfigPayload) => {
      setJevConfig(payload);
      setJevEnabled(payload.enabled);
      setJevEndpointUrl(payload.endpointUrl ?? payload.origin ?? '');
      setJevToken('');
      setJevClearToken(false);
      setJevModel(payload.model ?? '');
      setJevTimeoutMs(String(payload.timeoutMs ?? 3000));
      setJevDefaultSharePrompt(payload.defaultSharePrompt);
      const active = payload.enabled && payload.tokenConfigured;
      setStateJev({
        configured: active,
        ...(payload.origin ? { origin: payload.origin } : {}),
      });
      onJevStatusChanged?.({ active, origin: payload.origin });
    },
    [onJevStatusChanged],
  );

  const loadJevConfig = useCallback(async () => {
    try {
      const res = await request('/management/v1/routing/jev', { cache: 'no-store' });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const body = (await res.json()) as JevConfigPayload;
        applyJevPayload(body);
      }
    } catch {
      // Optional on preview runtimes.
    }
  }, [request, onUnauthenticated, applyJevPayload]);

  const saveJevConfig = useCallback(async () => {
    const endpoint = jevEndpointUrl.trim();
    if (!endpoint) {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.endpointRequired') });
      return;
    }
    const timeoutVal = Number.parseInt(jevTimeoutMs, 10);
    if (!Number.isSafeInteger(timeoutVal) || timeoutVal < 500 || timeoutVal > 30000) {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.timeoutRangeError') });
      return;
    }
    setJevSaving(true);
    setJevNotice(null);
    try {
      const body: Record<string, unknown> = {
        enabled: jevEnabled,
        endpointUrl: endpoint,
        model: jevModel.trim() || null,
        timeoutMs: timeoutVal,
        defaultSharePrompt: jevDefaultSharePrompt,
        ...(jevToken.trim() ? { token: jevToken.trim() } : {}),
        ...(jevClearToken ? { clearToken: true } : {}),
      };
      const res = await request('/management/v1/routing/jev', {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const saved = (await res.json()) as JevConfigPayload;
        applyJevPayload(saved);
        setJevNotice({ tone: 'ok', text: t('routing.jevConfig.savedNotice') });
      } else {
        const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
        setJevNotice({
          tone: 'err',
          text: errBody?.message ?? t('routing.jevConfig.saveFailed'),
        });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.saveFailed') });
    } finally {
      setJevSaving(false);
    }
  }, [
    jevEnabled,
    jevEndpointUrl,
    jevModel,
    jevTimeoutMs,
    jevDefaultSharePrompt,
    jevToken,
    jevClearToken,
    request,
    onUnauthenticated,
    applyJevPayload,
    t,
  ]);

  const testJevConnection = useCallback(async () => {
    setJevTesting(true);
    setJevTestResult(null);
    setJevNotice(null);
    try {
      const timeoutVal = Number.parseInt(jevTimeoutMs, 10);
      const body: Record<string, unknown> = {
        ...(jevEndpointUrl.trim() ? { endpointUrl: jevEndpointUrl.trim() } : {}),
        ...(jevToken.trim() ? { token: jevToken.trim() } : {}),
        ...(jevClearToken ? { clearToken: true } : {}),
        model: jevModel.trim() || null,
        ...(Number.isSafeInteger(timeoutVal) && timeoutVal >= 500 && timeoutVal <= 30000
          ? { timeoutMs: timeoutVal }
          : {}),
      };
      const res = await request('/management/v1/routing/jev/test', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const result = (await res.json()) as JevTestResultPayload;
        setJevTestResult(result);
      } else {
        const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
        setJevNotice({
          tone: 'err',
          text: errBody?.message ?? t('routing.jevConfig.testFailed'),
        });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.testFailed') });
    } finally {
      setJevTesting(false);
    }
  }, [
    jevEndpointUrl,
    jevToken,
    jevClearToken,
    jevModel,
    jevTimeoutMs,
    request,
    onUnauthenticated,
    t,
  ]);

  const resetJevConfig = useCallback(async () => {
    setJevResetting(true);
    setJevNotice(null);
    setJevTestResult(null);
    try {
      const res = await request('/management/v1/routing/jev', {
        method: 'DELETE',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (res.status === 401) {
        onUnauthenticated();
        return;
      }
      if (res.ok) {
        const resetBody = (await res.json()) as JevConfigPayload;
        applyJevPayload(resetBody);
        setJevNotice({ tone: 'ok', text: t('routing.jevConfig.resetNotice') });
      } else {
        setJevNotice({ tone: 'err', text: t('routing.jevConfig.resetFailed') });
      }
    } catch {
      setJevNotice({ tone: 'err', text: t('routing.jevConfig.resetFailed') });
    } finally {
      setJevResetting(false);
    }
  }, [request, onUnauthenticated, applyJevPayload, t]);

  useEffect(() => {
    void loadJevConfig();
  }, [loadJevConfig]);
  const jevActive = stateJev?.configured ?? jevChoiceEnabled;
  const hasJevWritePerm = canWriteJev ?? canWrite;
  const jevStorageWritable = jevConfig ? jevConfig.writable === true : jevConfigWritable;
  const jevEditable = hasJevWritePerm && jevStorageWritable;
  return (
    <Card id="jev-config-panel" data-panel="jev-config">
      <CardHeader className="border-b">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="size-4 text-brand" aria-hidden="true" />
              {t('routing.jevConfig.title')}
            </CardTitle>
            <CardDescription>{t('routing.jevConfig.subtitle')}</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge
              variant="outline"
              className={
                jevActive
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                  : 'border-border bg-muted text-muted-foreground'
              }
            >
              {jevActive ? t('routing.jevBadgeActive') : t('routing.jevBadgeDisabled')}
            </Badge>
            <Badge variant="secondary">
              {jevConfig?.source === 'database'
                ? t('routing.jevConfig.sourceDatabase')
                : jevConfig?.source === 'environment'
                  ? t('routing.jevConfig.sourceEnvironment')
                  : t('routing.jevConfig.sourceUnconfigured')}
            </Badge>
            <Badge variant="outline">
              {jevConfig?.tokenConfigured
                ? t('routing.jevConfig.tokenConfigured')
                : t('routing.jevConfig.tokenNotConfigured')}
            </Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-4">
        {jevNotice ? (
          <Alert variant={jevNotice.tone === 'err' ? 'destructive' : 'default'}>
            <AlertDescription>{jevNotice.text}</AlertDescription>
          </Alert>
        ) : null}

        {jevTestResult ? (
          <Alert variant={jevTestResult.ok ? 'default' : 'destructive'}>
            <AlertDescription>
              {jevTestResult.ok
                ? jevTestResult.modelUsed
                  ? t('routing.jevConfig.testOkModel', {
                      ms: jevTestResult.latencyMs,
                      status: jevTestResult.status ?? 200,
                      model: jevTestResult.modelUsed,
                    })
                  : t('routing.jevConfig.testOk', {
                      ms: jevTestResult.latencyMs,
                      status: jevTestResult.status ?? 200,
                    })
                : t('routing.jevConfig.testError', {
                    error: jevTestResult.error ?? 'error',
                    ms: jevTestResult.latencyMs,
                  })}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <div className="min-w-0">
              <Label htmlFor="jev-enabled-switch" className="text-sm font-medium">
                {t('routing.jevConfig.enableLabel')}
              </Label>
              <p className="m-0 text-xs text-muted-foreground">
                {t('routing.jevConfig.enableHint')}
              </p>
            </div>
            <Switch
              id="jev-enabled-switch"
              checked={jevEnabled}
              disabled={!jevEditable}
              onCheckedChange={setJevEnabled}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
            <div className="min-w-0">
              <Label htmlFor="jev-share-prompt-switch" className="text-sm font-medium">
                {t('routing.jevConfig.sharePromptLabel')}
              </Label>
              <p className="m-0 text-xs text-muted-foreground">
                {t('routing.jevConfig.sharePromptHint')}
              </p>
            </div>
            <Switch
              id="jev-share-prompt-switch"
              checked={jevDefaultSharePrompt}
              disabled={!jevEditable}
              onCheckedChange={setJevDefaultSharePrompt}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="jev-endpoint-url">{t('routing.jevConfig.endpointLabel')}</Label>
            <Input
              id="jev-endpoint-url"
              type="text"
              value={jevEndpointUrl}
              disabled={!jevEditable}
              placeholder={t('routing.jevConfig.endpointPlaceholder')}
              onChange={(e) => setJevEndpointUrl(e.target.value)}
            />
            <p className="m-0 text-xs text-muted-foreground">
              {t('routing.jevConfig.endpointHint')}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="jev-model-input">{t('routing.jevConfig.modelLabel')}</Label>
            <Input
              id="jev-model-input"
              type="text"
              value={jevModel}
              disabled={!jevEditable}
              placeholder={t('routing.jevConfig.modelPlaceholder')}
              onChange={(e) => setJevModel(e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="jev-token-input">{t('routing.jevConfig.tokenLabel')}</Label>
            <Input
              id="jev-token-input"
              type="password"
              autoComplete="off"
              value={jevToken}
              disabled={!jevEditable}
              placeholder={
                jevConfig?.tokenConfigured
                  ? t('routing.jevConfig.tokenKeepPlaceholder')
                  : t('routing.jevConfig.tokenPlaceholder')
              }
              onChange={(e) => {
                setJevToken(e.target.value);
                if (e.target.value.trim()) setJevClearToken(false);
              }}
            />
            <p className="m-0 text-xs text-muted-foreground">
              {t('routing.jevConfig.tokenEncryptedNote')}
            </p>
            {jevConfig?.tokenConfigured && jevEditable ? (
              <label className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={jevClearToken}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setJevClearToken(next);
                    if (next) setJevToken('');
                  }}
                />
                <span>{t('routing.jevConfig.clearTokenLabel')}</span>
              </label>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="jev-timeout-input">{t('routing.jevConfig.timeoutLabel')}</Label>
            <Input
              id="jev-timeout-input"
              type="number"
              min={500}
              max={30000}
              value={jevTimeoutMs}
              disabled={!jevEditable}
              onChange={(e) => setJevTimeoutMs(e.target.value)}
            />
            <p className="m-0 text-xs text-muted-foreground">
              {t('routing.jevConfig.timeoutHint')}
            </p>
          </div>
        </div>

        {!jevEditable ? (
          <p className="m-0 text-xs text-muted-foreground">
            {!hasJevWritePerm
              ? t('routing.jevConfig.readOnlyPermissionNote')
              : t('routing.jevConfig.readOnlyStorageNote')}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="button"
            size="sm"
            disabled={!jevEditable || jevSaving}
            onClick={() => void saveJevConfig()}
          >
            <Save className="size-4" aria-hidden="true" />
            {jevSaving ? t('routing.jevConfig.savingBtn') : t('routing.jevConfig.saveBtn')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!hasJevWritePerm || jevTesting}
            onClick={() => void testJevConnection()}
          >
            <Zap className="size-4" aria-hidden="true" />
            {jevTesting ? t('routing.jevConfig.testingBtn') : t('routing.jevConfig.testBtn')}
          </Button>
          {jevConfig?.source === 'database' && jevEditable ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={jevResetting}
              onClick={() => void resetJevConfig()}
            >
              <RotateCcw className="size-4" aria-hidden="true" />
              {jevResetting ? t('routing.jevConfig.resettingBtn') : t('routing.jevConfig.resetBtn')}
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
