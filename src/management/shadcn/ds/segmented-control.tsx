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
      className={cn(
        'inline-flex w-fit items-center rounded-lg bg-muted p-[3px] text-muted-foreground',
        className,
      )}
    >
      {options.map((option) => (
        <ToggleGroupPrimitive.Item
          key={option.value}
          value={option.value}
          data-slot="segmented-control-item"
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md border border-transparent px-2.5 font-medium whitespace-nowrap text-foreground/60 transition-all outline-none hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm',
            size === 'sm' ? 'h-7 text-xs' : 'h-8 text-sm',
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
