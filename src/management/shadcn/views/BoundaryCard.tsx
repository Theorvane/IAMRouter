import { AlertTriangle, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import type { TranslationKey } from '../../i18n/index.ts';
import { Button } from '../components/ui/button.tsx';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
} from '../components/ui/card.tsx';
import { useI18n } from '../lib/preferences.tsx';

export type BoundaryKind = 'unauthenticated' | 'denied' | 'expired' | 'unavailable' | 'loading';

const COPY_KEYS: Record<
  BoundaryKind,
  {
    readonly titleKey: TranslationKey;
    readonly descKey: TranslationKey;
    readonly tone: 'danger' | 'info';
  }
> = {
  unauthenticated: {
    titleKey: 'boundary.unauthenticated.title',
    descKey: 'boundary.unauthenticated.description',
    tone: 'info',
  },
  denied: {
    titleKey: 'boundary.denied.title',
    descKey: 'boundary.denied.description',
    tone: 'danger',
  },
  expired: {
    titleKey: 'boundary.expired.title',
    descKey: 'boundary.expired.description',
    tone: 'danger',
  },
  unavailable: {
    titleKey: 'boundary.unavailable.title',
    descKey: 'boundary.unavailable.description',
    tone: 'danger',
  },
  loading: {
    titleKey: 'boundary.loading.title',
    descKey: 'boundary.loading.description',
    tone: 'info',
  },
};

export interface BoundaryCardProps {
  readonly kind: BoundaryKind;
  readonly onRetry?: () => void;
}

export function BoundaryCard({ kind, onRetry }: BoundaryCardProps) {
  const { t } = useI18n();
  const entry = COPY_KEYS[kind];
  const title = t(entry.titleKey);
  const description = t(entry.descKey);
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
    <section aria-label={title} className="mx-auto my-12 w-full max-w-md px-4">
      <Card className={`border-t-4 ${accentClass}`}>
        <CardHeader className="flex-col items-start gap-2">
          <div className="flex items-center gap-2 text-foreground">
            <Icon className="size-5 shrink-0" aria-hidden="true" />
            <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          </div>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground">
          {t('boundary.footerNote')}
        </CardContent>
        {onRetry ? (
          <CardFooter>
            <Button variant="outline" onClick={onRetry}>
              {t('common.retry')}
            </Button>
          </CardFooter>
        ) : null}
      </Card>
    </section>
  );
}
