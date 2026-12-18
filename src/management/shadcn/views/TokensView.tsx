import { KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import { issueManagementToken } from '../../token-issue-client.ts';
import { revokeManagementToken } from '../../token-revoke-client.ts';
import { Badge } from '../ds/badge.tsx';
import { Button } from '../ds/button.tsx';
import { Alert, AlertDescription } from '../ds/callout.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ds/card.tsx';
import { Label } from '../ds/field.tsx';
import { Input } from '../ds/input.tsx';
import { PageHeader } from '../ds/page-header.tsx';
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
      setIssueStatus('Issuing proxy token…');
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
          setIssueStatus('Proxy token issued. Copy it now — it will not be shown again.');
        } else if (result.state === 'denied') {
          setIssueStatus('Access denied (HTTP 403): insufficient permission to issue token.');
        } else if (result.state === 'invalid_input') {
          setIssueStatus('Invalid input: check principal ID and expiry (Unix milliseconds).');
        } else {
          setIssueStatus(
            'Token issuance unavailable (HTTP 405 in read-only preview or server error).',
          );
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
      setRevokeStatus('Revoking proxy token…');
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
              ? `Revoked credential ${targetId}.`
              : `Credential ${targetId} was already inactive or unknown.`,
          );
          setCredentialId('');
        } else if (result.state === 'denied') {
          setRevokeStatus('Access denied (HTTP 403): insufficient permission to revoke token.');
        } else if (result.state === 'invalid_input') {
          setRevokeStatus('Invalid credential ID.');
        } else {
          setRevokeStatus(
            'Token revocation unavailable (HTTP 405 in read-only preview or server error).',
          );
        }
      } finally {
        if (mountedRef.current) {
          setRevoking(false);
        }
      }
    });
  }

  return (
    <section aria-label="Proxy tokens" className="flex flex-col gap-4 sm:gap-6">
      <PageHeader
        eyebrow="Access"
        title="Proxy tokens"
        description={
          <>
            Issue ephemeral proxy tokens (shown once) or revoke by non-secret credential ID. Active
            token inventory listing is pending backend API support.
          </>
        }
      />

      <Alert variant="brand">
        <ShieldAlert className="size-4" aria-hidden="true" />
        <AlertDescription>
          Server enforces IAM permission, mandatory audit, and maximum lifetime caps (30 days human
          / 90 days service). Clearing displayed secrets does not revoke tokens.
        </AlertDescription>
      </Alert>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="size-4 text-muted-foreground shrink-0" aria-hidden="true" />
              Issue proxy token
            </CardTitle>
            <CardDescription>
              Issue a proxy token. The server enforces permission and lifetime.
            </CardDescription>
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
                <Label htmlFor="token-principal">Principal ID</Label>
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
                <Label htmlFor="token-expiry">Expiry (Unix milliseconds, integer)</Label>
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
                      setIssueStatus(
                        'Enter a principal ID and positive integer Unix millisecond expiry.',
                      );
                      return;
                    }
                    setIssueStatus(null);
                    setReviewIssue(true);
                  }}
                >
                  Review issuance
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 border-0 border-l-[length:var(--ds-rule-callout)] border-l-warning bg-warning-soft p-3 text-xs text-ink">
                <p className="font-semibold">
                  Confirm issuance for <code className="font-mono">{principalId.trim()}</code>{' '}
                  (expiry {expiresAt.trim()})?
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    onClick={() => setReviewIssue(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={issuing}
                    onClick={confirmIssue}
                  >
                    {issuing ? 'Issuing…' : 'Confirm issuance'}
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
              <div className="flex flex-col gap-2 bg-stage p-3 text-ink-inverse font-mono text-xs break-all">
                <div className="flex items-center justify-between gap-2">
                  <span>Credential ID: {issuedSecret.credentialId}</span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    onClick={() => setIssuedSecret(null)}
                  >
                    Clear secret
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
              Revoke proxy token
            </CardTitle>
            <CardDescription>
              Revoke a proxy token using its credential ID, not its bearer secret.
            </CardDescription>
            <Badge
              variant="destructive"
              className="mt-1 font-mono text-xs whitespace-normal break-all"
            >
              POST /management/v1/proxy-tokens/revoke
            </Badge>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="token-cred-id">Credential ID</Label>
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
                      setRevokeStatus('Enter a credential ID to revoke.');
                      return;
                    }
                    setRevokeStatus(null);
                    setReviewRevoke(true);
                  }}
                >
                  Review revocation
                </Button>
              </div>
            ) : (
              <div className="flex flex-col gap-3 border-0 border-l-[length:var(--ds-rule-callout)] border-l-danger bg-danger-soft p-3 text-xs text-ink">
                <p className="font-semibold">
                  Confirm revocation for credential{' '}
                  <code className="font-mono">{credentialId.trim()}</code>?
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={revoking}
                    onClick={() => setReviewRevoke(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    className="min-h-11 md:min-h-9"
                    disabled={revoking}
                    onClick={confirmRevoke}
                  >
                    {revoking ? 'Revoking…' : 'Confirm revocation'}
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
