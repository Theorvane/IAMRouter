import { AlertTriangle, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { Button } from '../components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from '../components/ui/card.tsx';

export type BoundaryKind = 'unauthenticated' | 'denied' | 'expired' | 'unavailable' | 'loading';

const COPY: Record<
  BoundaryKind,
  { readonly title: string; readonly description: string; readonly tone: 'danger' | 'info' }
> = {
  unauthenticated: {
    title: 'Sign-in required',
    description:
      'Sign in through the trusted host boundary to view authorized IAMRouter management data.',
    tone: 'info',
  },
  denied: {
    title: 'Access denied',
    description: 'You do not have permission to access this management surface.',
    tone: 'danger',
  },
  expired: {
    title: 'Session expired',
    description: 'Your management session has expired. Re-authenticate to continue.',
    tone: 'danger',
  },
  unavailable: {
    title: 'Management service unavailable',
    description: 'The management API could not be reached. Verify availability and try again.',
    tone: 'danger',
  },
  loading: {
    title: 'Checking authorization',
    description: 'Verifying identity and permissions before rendering private management data.',
    tone: 'info',
  },
};

export interface BoundaryCardProps {
  readonly kind: BoundaryKind;
  readonly onRetry?: () => void;
}

export function BoundaryCard({ kind, onRetry }: BoundaryCardProps) {
  const entry = COPY[kind];
  const Icon =
    kind === 'denied'
      ? ShieldAlert
      : kind === 'unauthenticated' || kind === 'expired'
        ? Lock
        : kind === 'unavailable'
          ? AlertTriangle
          : RefreshCw;
  const accentClass = entry.tone === 'danger' ? 'border-t-red-700' : 'border-t-blue-700';

  return (
    <section aria-label={entry.title} className="mx-auto my-12 w-full max-w-md px-4">
      <Card className={`border-t-4 ${accentClass}`}>
        <CardHeader className="flex-col items-start gap-2">
          <div className="flex items-center gap-2 text-foreground">
            <Icon className="size-5 shrink-0" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight">{entry.title}</h1>
          </div>
          <CardDescription>{entry.description}</CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          No private tenant data or credentials are retained while this boundary is active.
        </CardContent>
        {onRetry ? (
          <CardFooter>
            <Button variant="outline" onClick={onRetry}>
              Retry
            </Button>
          </CardFooter>
        ) : null}
      </Card>
    </section>
  );
}
