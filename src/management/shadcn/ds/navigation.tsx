import type * as React from 'react';
import { cn } from '../lib/utils.ts';

interface SideNavItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
}

interface SideNavGroup<T extends string> {
  readonly heading: string;
  readonly items: readonly SideNavItem<T>[];
}

/**
 * Console navigation: brand group headings, a 3px brand rule on the current item. Vertical on
 * desktop, a horizontally scrolling strip on narrow screens.
 */
function SideNav<T extends string>({
  groups,
  current,
  onSelect,
  label,
  className,
}: {
  readonly groups: readonly SideNavGroup<T>[];
  readonly current: T;
  readonly onSelect: (id: T, element: HTMLButtonElement) => void;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <nav
      aria-label={label}
      data-slot="side-nav"
      className={cn(
        'og-no-scrollbar flex flex-nowrap items-center gap-1 overflow-x-auto pt-1 md:flex-1 md:flex-col md:items-stretch md:gap-0.5 md:overflow-y-auto md:pt-2',
        className,
      )}
    >
      {groups.map((group) => (
        <div key={group.heading} className="contents md:mb-2 md:block">
          <p className="hidden px-2.5 pt-2 pb-1 text-eyebrow font-bold tracking-[var(--ds-tracking-eyebrow)] text-brand uppercase md:block">
            {group.heading}
          </p>
          {group.items.map((item) => {
            const active = current === item.id;
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                aria-current={active ? 'page' : undefined}
                data-slot="side-nav-item"
                onClick={(event) => onSelect(item.id, event.currentTarget)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-2 border-transparent px-2.5 py-1.5 text-[13px] font-medium transition-colors outline-none focus-visible:shadow-[var(--ds-shadow-focus)] md:w-full',
                  'border-b-[length:var(--ds-rule-nav)] md:border-b-0 md:border-l-[length:var(--ds-rule-nav)]',
                  active
                    ? 'border-brand bg-brand-soft font-bold text-ink'
                    : 'text-ink-muted hover:bg-brand-soft hover:text-ink',
                )}
              >
                {Icon ? (
                  <Icon
                    className={cn('size-4 shrink-0', active ? 'text-brand' : 'text-ink-subtle')}
                    aria-hidden="true"
                  />
                ) : null}
                <span className="whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export type { SideNavGroup, SideNavItem };
export { SideNav };
