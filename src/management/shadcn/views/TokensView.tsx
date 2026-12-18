import { KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import { issueManagementToken } from '../../token-issue-client.ts';
import { revokeManagementToken } from '../../token-revoke-client.ts';
import { Alert, AlertDescription } from '../components/ui/alert.tsx';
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
import { Separator } from '../components/ui/separator.tsx';
import { useI18n } from '../lib/preferences.tsx';
import { createSingleFlightGuard } from '../lib/single-flight.ts';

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
  const [expiresAt, setExpiresAt] = useState('');
  const [reviewIssue, setReviewIssue] = useState(false);
  const [issuing, setIssuing] = useState(false);
  const [issueStatus, setIssueStatus] = useState<string | null>(null);
  const [issuedSecret, setIssuedSecret] = useState<{
    readonly credentialId: string;
    readonly token: string;
    readonly expiresAt: number;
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
  }, [initialPrincipalId]);

  // Clear one-time revealed bearer tokens on unmount / view switch.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setIssuedSecret(null);
    };
  }, []);

  function confirmIssue() {
    void issueGuardRef.current.run(async () => {
      setIssuing(true);
      setIssueStatus(t('tokens.issuingStatus'));
      setIssuedSecret(null);
      try {
        const parsedExpiry = Number(expiresAt.trim());
        const result = await issueManagementToken(request, principalId.trim(), parsedExpiry);
        if (!mountedRef.current) return;
        setReviewIssue(false);
        if (result.state === 'unauthenticated') {
          onUnauthenticated();
          return;
        }
        if (result.state === 'ready') {
          setIssuedSecret({
            credentialId: result.credentialId,
            token: result.token,
            expiresAt: parsedExpiry,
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

  return (
    <section aria-label={t('tokens.title')} className="flex flex-col gap-4 sm:gap-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
          {t('tokens.title')}
        </h1>
        <p className="text-xs text-muted-foreground sm:text-sm">{t('tokens.shadcnSubtitle')}</p>
      </div>

      <Separator />

      <Alert className="border-blue-200 bg-blue-50 text-blue-950 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200">
        <ShieldAlert className="size-4" aria-hidden="true" />
        <AlertDescription className="text-blue-950 dark:text-blue-200">
          {t('tokens.shadcnPolicyNote')}
        </AlertDescription>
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
                  onChange={(e) => setPrincipalId(e.target.value)}
                  placeholder="human-admin-01"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="token-expiry">{t('tokens.expiryMsLabel')}</Label>
                <Input
                  id="token-expiry"
                  className="min-h-11 md:min-h-9"
                  disabled={issuing}
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  placeholder="1798761600000"
                />
              </div>
            </div>
            {!reviewIssue ? (
              <div>
                <Button
                  className="w-full min-h-11 sm:w-auto md:min-h-9"
                  disabled={issuing}
                  onClick={() => {
                    if (!principalId.trim() || !/^[1-9]\d*$/u.test(expiresAt.trim())) {
                      setIssueStatus(t('tokens.errPrincipalAndExpiry'));
                      return;
                    }
                    setIssueStatus(null);
                    setReviewIssue(true);
                  }}
                >
                  {t('tokens.reviewIssuance')}
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                <p className="font-semibold">
                  {t('tokens.shadcnIssueConfirm', {
                    principalId: principalId.trim(),
                    expiresAt: expiresAt.trim(),
                  })}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    onClick={() => setReviewIssue(false)}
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
              <div className="flex flex-col gap-2 rounded-lg bg-zinc-900 p-3 text-zinc-50 font-mono text-xs break-all">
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
