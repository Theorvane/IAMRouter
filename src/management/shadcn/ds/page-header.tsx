import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** View heading: optional eyebrow, title, muted description and actions. */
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
        'flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4',
        className,
      )}
    >
      <div className="min-w-0 max-w-3xl space-y-1.5">
        {eyebrow ? <Eyebrow>{eyebrow}</Eyebrow> : null}
        <h1 className="m-0 text-2xl leading-tight font-bold tracking-tight text-balance text-foreground sm:text-[1.75rem]">
          {title}
        </h1>
        {description ? (
          <p className="m-0 max-w-prose pt-1 text-sm leading-relaxed text-pretty text-muted-foreground">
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
      className={cn('m-0 text-xs font-semibold tracking-wider text-primary uppercase', className)}
      {...props}
    />
  );
}

export { Eyebrow, PageHeader };
