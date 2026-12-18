import type * as React from 'react';
import { cn } from '../lib/utils.ts';

interface StatCardProps extends Omit<React.ComponentProps<'section'>, 'title'> {
  readonly label: React.ReactNode;
  readonly value: React.ReactNode;
  readonly hint?: React.ReactNode;
  readonly icon?: React.ReactNode;
  readonly tone?: 'default' | 'brand' | 'warning' | 'danger';
}

const toneRule: Record<NonNullable<StatCardProps['tone']>, string> = {
  default: 'border-t-brand',
  brand: 'border-t-brand bg-brand-soft',
  warning: 'border-t-warning',
  danger: 'border-t-danger',
};

/** Deck figure tile: brand label, large bold figure, muted footnote under a 4px rule. */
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
        'flex min-w-0 flex-col gap-1.5 border border-line border-t-[length:var(--ds-rule-card)] bg-surface px-3 py-3 sm:gap-2 sm:px-5 sm:py-4',
        toneRule[tone],
        className,
      )}
      {...props}
    >
      <div className="flex items-start justify-between gap-3">
        <p className="m-0 text-xs font-bold text-brand sm:text-[13px]">{label}</p>
        {icon ? (
          <span className="text-ink-subtle [&_svg]:size-4" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      <div className="min-w-0 text-heading leading-tight font-bold tracking-[var(--ds-tracking-display)] break-words text-ink">
        {value}
      </div>
      {hint ? <div className="text-xs leading-relaxed text-ink-muted">{hint}</div> : null}
    </section>
  );
}

export type { StatCardProps };
export { StatCard };
