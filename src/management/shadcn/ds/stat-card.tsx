import type * as React from 'react';
import { cn } from '../lib/utils.ts';

interface StatCardProps extends Omit<React.ComponentProps<'section'>, 'title'> {
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly hint?: React.ReactNode;
  readonly icon?: React.ReactNode;
  readonly tone?: 'default' | 'brand' | 'warning' | 'danger';
}

const toneSurface: Record<NonNullable<StatCardProps['tone']>, string> = {
  default: '',
  brand: 'bg-brand-soft',
  warning: 'bg-warning-soft',
  danger: 'bg-danger-soft',
};

/** Key figure tile with standard card geometry. */
function StatCard({
  label,
  value,
  hint,
  icon,
  tone = 'default',
  className,
  ...props
}: StatCardProps) {
  return (
    <section
      data-slot="stat-card"
      data-tone={tone}
      className={cn(
        'flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card px-3 py-3 text-card-foreground shadow-sm sm:gap-2 sm:px-5 sm:py-4',
        toneSurface[tone],
        className,
      )}
      {...props}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="m-0 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          {label}
        </p>
        {icon ? (
          <span className="text-primary [&_svg]:size-4" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      <div className="min-w-0 text-xl leading-tight font-bold tracking-tight tabular-nums break-words text-foreground sm:text-[1.75rem]">
        {value}
      </div>
      {hint ? <div className="text-xs leading-relaxed text-muted-foreground">{hint}</div> : null}
    </section>
  );
}

export type { StatCardProps };
export { StatCard };
