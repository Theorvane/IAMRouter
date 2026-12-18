import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Deck slide heading: brand eyebrow, display title with tight tracking, muted lead, actions. */
function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  readonly eyebrow?: React.ReactNode;
  readonly title: React.ReactNode;
  readonly description?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly className?: string;
}) {
  return (
    <header
      data-slot="page-header"
      className={cn(
        'flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5',
        className,
      )}
    >
      <div className="min-w-0 max-w-3xl">
        {eyebrow ? <Eyebrow className="mb-2">{eyebrow}</Eyebrow> : null}
        <h1 className="m-0 text-display leading-tight font-bold tracking-[var(--ds-tracking-display)] text-ink">
          {title}
        </h1>
        {description ? (
          <p className="m-0 mt-2 text-sm leading-relaxed text-ink-muted sm:text-[15px]">
            {description}
          </p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

function Eyebrow({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="eyebrow"
      className={cn('m-0 text-[13px] font-semibold text-brand', className)}
      {...props}
    />
  );
}

export { Eyebrow, PageHeader };
