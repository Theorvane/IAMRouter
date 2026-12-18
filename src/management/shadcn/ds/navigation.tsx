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
 * Console navigation: grouped items with the current item highlighted. Vertical on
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
          <p className="hidden px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase md:block">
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
                data-nav-view={item.id}
                onClick={(event) => onSelect(item.id, event.currentTarget)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 md:w-full',
                  active
                    ? 'bg-accent font-semibold text-accent-foreground'
                    : 'text-foreground/80 hover:bg-accent/60 hover:text-foreground',
                )}
              >
                {Icon ? (
                  <Icon
                    className={cn(
                      'size-4 shrink-0',
                      active ? 'text-primary' : 'text-muted-foreground',
                    )}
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
