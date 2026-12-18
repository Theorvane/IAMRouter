import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

interface SegmentedOption<T extends string> {
  readonly value: T;
  readonly label: React.ReactNode;
}

/**
 * Single-choice segmented switch on Radix ToggleGroup (roving arrow-key focus). A choice is
 * always selected: deselecting the active segment is ignored.
 */
function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  label,
  size = 'default',
  className,
}: {
  readonly value: T;
  readonly onValueChange: (next: T) => void;
  readonly options: readonly SegmentedOption<T>[];
  readonly label: string;
  readonly size?: 'sm' | 'default';
  readonly className?: string;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next as T);
      }}
      aria-label={label}
      data-slot="segmented-control"
      className={cn('inline-flex w-fit items-center gap-0.5 bg-brand-soft p-[3px]', className)}
    >
      {options.map((option) => (
        <ToggleGroupPrimitive.Item
          key={option.value}
          value={option.value}
          data-slot="segmented-control-item"
          className={cn(
            'inline-flex items-center gap-1.5 px-3 font-semibold whitespace-nowrap text-ink-muted transition-colors outline-none hover:text-ink focus-visible:shadow-[var(--ds-shadow-focus)] data-[state=on]:bg-surface data-[state=on]:text-ink data-[state=on]:shadow-[inset_0_-2px_0_var(--ds-brand)]',
            size === 'sm' ? 'h-7 text-xs' : 'h-8 text-[13px]',
          )}
        >
          {option.label}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}

export type { SegmentedOption };
export { SegmentedControl };
