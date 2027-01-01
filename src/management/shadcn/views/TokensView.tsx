import { KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { TokenIssueExpiry } from '../../token-issue-client.ts';
import { issueManagementToken, validIssuance } from '../../token-issue-client.ts';
import { revokeManagementToken } from '../../token-revoke-client.ts';
import { parseUtcMilliseconds } from '../../utc-milliseconds-input.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription } from '../ds/callout.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ds/card.tsx';
import { Label } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { PageHeader } from '../ds/page-header.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { createSingleFlightGuard } from '../lib/single-flight.ts';

type LifetimePreset = '1d' | '7d' | '30d' | '90d' | 'custom' | 'never';
const presetDays: Record<'1d' | '7d' | '30d' | '90d', number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

export interface TokensViewProps {
  readonly request: CatalogRequest;
  readonly initialPrincipalId?: string;
  readonly onUnauthenticated: () => void;
}

export function TokensView({
  request,
  initialPrincipalId = '',
  onUnauthenticated,
}: TokensViewProps) {
  const { t } = useI18n();
  const [principalId, setPrincipalId] = useState(initialPrincipalId);
  const [lifetime, setLifetime] = useState<LifetimePreset>('7d');
  const [customExpiry, setCustomExpiry] = useState('');
  const [reviewed, setReviewed] = useState<{
    readonly principalId: string;
    readonly expiresAt: TokenIssueExpiry;
  } | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [issueStatus, setIssueStatus] = useState<string | null>(null);
  const [issuedSecret, setIssuedSecret] = useState<{
    readonly credentialId: string;
    readonly token: string;
    readonly expiresAt: TokenIssueExpiry;
  } | null>(null);

  const [credentialId, setCredentialId] = useState('');
  const [reviewRevoke, setReviewRevoke] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revokeStatus, setRevokeStatus] = useState<string | null>(null);

  const issueGuardRef = useRef(createSingleFlightGuard());
  const revokeGuardRef = useRef(createSingleFlightGuard());
  const mountedRef = useRef(true);

  useEffect(() => {
    setPrincipalId(initialPrincipalId);
    setReviewed(null);
  }, [initialPrincipalId]);

  // Clear one-time revealed bearer tokens on unmount / view switch.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setIssuedSecret(null);
    };
  }, []);

  function reviewIssuance() {
    const id = principalId.trim();
    let expiresAt: TokenIssueExpiry;
    if (lifetime === 'never') {
      expiresAt = 'never';
    } else if (lifetime === 'custom') {
      const parsed = parseUtcMilliseconds(customExpiry.trim());
      if (parsed === undefined) {
        setIssueStatus(t('tokens.errPrincipalAndExpiry'));
        return;
      }
      expiresAt = parsed;
    } else {
      expiresAt = Date.now() + presetDays[lifetime] * 86_400_000;
    }
    if (!validIssuance(id, expiresAt)) {
      setIssueStatus(t('tokens.errPrincipalAndExpiry'));
      return;
    }
    setIssueStatus(null);
    setReviewed({ principalId: id, expiresAt });
  }

  function confirmIssue() {
    const snapshot = reviewed;
    if (!snapshot) return;
    void issueGuardRef.current.run(async () => {
      setIssuing(true);
      setIssueStatus(t('tokens.issuingStatus'));
      setIssuedSecret(null);
      try {
        const result = await issueManagementToken(
          request,
          snapshot.principalId,
          snapshot.expiresAt,
        );
        if (!mountedRef.current) return;
        setReviewed(null);
        if (result.state === 'unauthenticated') {
          onUnauthenticated();
          return;
        }
        if (result.state === 'ready') {
          setIssuedSecret({
            credentialId: result.credentialId,
            token: result.token,
            expiresAt: snapshot.expiresAt,
          });
          setIssueStatus(t('tokens.issuedCopyNow'));
        } else if (result.state === 'denied') {
          setIssueStatus(t('tokens.issueDenied403'));
        } else if (result.state === 'invalid_input') {
          setIssueStatus(t('tokens.issueInvalidInput'));
        } else {
          setIssueStatus(t('tokens.issueUnavailable'));
        }
      } finally {
        if (mountedRef.current) {
          setIssuing(false);
        }
      }
    });
  }

  function confirmRevoke() {
    void revokeGuardRef.current.run(async () => {
      setRevoking(true);
      setRevokeStatus(t('tokens.revokingStatus'));
      try {
        const targetId = credentialId.trim();
        const result = await revokeManagementToken(request, targetId);
        if (!mountedRef.current) return;
        setReviewRevoke(false);
        if (result.state === 'unauthenticated') {
          onUnauthenticated();
          return;
        }
        if (result.state === 'ready') {
          setRevokeStatus(
            result.revoked
              ? t('tokens.revokedCredNotice', { credentialId: targetId })
              : t('tokens.alreadyInactiveNotice', { credentialId: targetId }),
          );
          setCredentialId('');
        } else if (result.state === 'denied') {
          setRevokeStatus(t('tokens.revokeDenied403'));
        } else if (result.state === 'invalid_input') {
          setRevokeStatus(t('tokens.revokeInvalidInput'));
        } else {
          setRevokeStatus(t('tokens.revokeUnavailable'));
        }
      } finally {
        if (mountedRef.current) {
          setRevoking(false);
        }
      }
    });
  }

  const reviewExpiryLabel =
    reviewed?.expiresAt === 'never'
      ? t('tokens.neverShort')
      : reviewed
        ? String(reviewed.expiresAt)
        : '';
  const issuedExpiryLabel =
    issuedSecret?.expiresAt === 'never'
      ? t('tokens.neverShort')
      : issuedSecret
        ? String(issuedSecret.expiresAt)
        : '';

  return (
    <section aria-label={t('tokens.title')} className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow={t('nav.group.access')}
        title={t('tokens.title')}
        description={t('tokens.shadcnSubtitle')}
      />

      <Alert variant="brand">
        <ShieldAlert className="size-4" aria-hidden="true" />
        <AlertDescription>{t('tokens.shadcnPolicyNote')}</AlertDescription>
      </Alert>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
              {t('tokens.issueCardTitle')}
            </CardTitle>
            <CardDescription>{t('tokens.issueCardDesc')}</CardDescription>
            <Badge
              variant="secondary"
              className="mt-1 font-mono text-xs whitespace-normal break-all"
            >
              POST /management/v1/proxy-tokens
            </Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="token-principal">{t('tokens.principalIdLabel')}</Label>
                <Input
                  id="token-principal"
                  className="min-h-11 md:min-h-9"
                  disabled={issuing}
                  value={principalId}
                  onChange={(e) => {
                    setPrincipalId(e.target.value);
                    setReviewed(null);
                  }}
                  placeholder="human-admin-01"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="token-lifetime">{t('tokens.lifetimeLabel')}</Label>
                <select
                  id="token-lifetime"
                  className="min-h-11 md:min-h-9 rounded-md border border-input bg-background px-3 text-sm"
                  disabled={issuing}
                  value={lifetime}
                  onChange={(e) => {
                    setLifetime(e.target.value as LifetimePreset);
                    setReviewed(null);
                  }}
                >
                  <option value="1d">{t('tokens.ttl1d')}</option>
                  <option value="7d">{t('tokens.ttl7d')}</option>
                  <option value="30d">{t('tokens.ttl30d')}</option>
                  <option value="90d">{t('tokens.ttl90d')}</option>
                  <option value="custom">{t('tokens.ttlCustom')}</option>
                  <option value="never">{t('tokens.ttlNever')}</option>
                </select>
              </div>
              {lifetime === 'custom' ? (
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="token-expiry">{t('tokens.expiryMsLabel')}</Label>
                  <Input
                    id="token-expiry"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    value={customExpiry}
                    onChange={(e) => {
                      setCustomExpiry(e.target.value);
                      setReviewed(null);
                    }}
                    placeholder="2027-01-01T00:00:00Z"
                  />
                </div>
              ) : null}
            </div>
            {!reviewed ? (
              <div>
                <Button
                  className="w-full min-h-11 sm:w-auto md:min-h-9"
                  disabled={issuing}
                  onClick={reviewIssuance}
                >
                  {t('tokens.reviewIssuance')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                <p className="font-semibold">
                  {t('tokens.shadcnIssueConfirm', {
                    principalId: reviewed.principalId,
                    expiresAt: reviewExpiryLabel,
                  })}
                </p>
                {reviewed.expiresAt === 'never' ? (
                  <p role="alert" className="font-semibold text-destructive">
                    {t('tokens.neverWarning')}
                  </p>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    onClick={() => setReviewed(null)}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    onClick={confirmIssue}
                  >
                    {issuing ? t('tokens.issuing') : t('tokens.confirmIssuance')}
                  </Button>
                </div>
              </div>
            )}
            {issueStatus ? (
              <p role="status" className="text-xs text-muted-foreground">
                {issueStatus}
              </p>
            ) : null}
            {issuedSecret ? (
              <div className="rounded-lg flex flex-col gap-2 bg-stage p-3 text-white font-mono text-xs break-all">
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {t('tokens.colCredentialId')}: {issuedSecret.credentialId}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    onClick={() => setIssuedSecret(null)}
                  >
                    {t('tokens.clearSecret')}
                  </Button>
                </div>
                <span>
                  {t('tokens.lifetimeLabel')}: {issuedExpiryLabel}
                </span>
                {issuedSecret.expiresAt === 'never' ? (
                  <span>{t('tokens.neverWarning')}</span>
                ) : null}
                <code>{issuedSecret.token}</code>
              </div>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <Trash2 className="size-4 text-destructive shrink-0" aria-hidden="true" />
              {t('tokens.revokeCardTitle')}
            </CardTitle>
            <CardDescription>{t('tokens.revokeCardDesc')}</CardDescription>
            <Badge
              variant="destructive"
              className="mt-1 font-mono text-xs whitespace-normal break-all"
            >
              POST /management/v1/proxy-tokens/revoke
            </Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="token-cred-id">{t('tokens.colCredentialId')}</Label>
              <Input
                id="token-cred-id"
                className="min-h-11 md:min-h-9"
                disabled={revoking}
                value={credentialId}
                onChange={(e) => setCredentialId(e.target.value)}
                placeholder="cred-sample-001"
              />
            </div>
            {!reviewRevoke ? (
              <div>
                <Button
                  variant="destructive"
                  className="w-full min-h-11 sm:w-auto md:min-h-9"
                  disabled={revoking}
                  onClick={() => {
                    if (!credentialId.trim()) {
                      setRevokeStatus(t('tokens.errEnterCredentialIdRevoke'));
                      return;
                    }
                    setRevokeStatus(null);
                    setReviewRevoke(true);
                  }}
                >
                  {t('tokens.reviewRevocation')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-950 dark:border-red-800 dark:bg-red-950/50 dark:text-red-200">
                <p className="font-semibold">
                  {t('tokens.shadcnRevokeConfirm', { credentialId: credentialId.trim() })}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={revoking}
                    onClick={() => setReviewRevoke(false)}
                  >
                    {t('common.cancel')}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={revoking}
                    onClick={confirmRevoke}
                  >
                    {revoking ? t('tokens.revoking') : t('tokens.confirmRevocation')}
                  </Button>
                </div>
              </div>
            )}
            {revokeStatus ? (
              <p role="status" className="text-xs text-muted-foreground">
                {revokeStatus}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </section>
  );
}
