import { ChevronDownIcon } from 'lucide-react';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';
import { fieldControl } from './input.tsx';

/**
 * Design-system select. Deliberately a styled native <select>: Radix Select renders an inline
 * <style> element in its viewport, which the management CSP (style-src 'self') blocks. The
 * native control keeps keyboard, screen-reader and mobile pickers intact.
 */
function Select({
  className,
  size = 'default',
  ...props
}: Omit<React.ComponentProps<'select'>, 'size'> & { size?: 'sm' | 'default' }) {
  return (
    <div
      className="relative w-fit has-[select:disabled]:opacity-60"
      data-slot="native-select-wrapper"
    >
      <select
        data-slot="native-select"
        data-size={size}
        className={cn(
          fieldControl,
          'h-9 appearance-none py-1.5 pr-9 data-[size=sm]:h-8 data-[size=sm]:py-1 data-[size=xs]:h-7 data-[size=xs]:py-0.5 data-[size=xs]:pr-8 data-[size=xs]:text-xs',
          className,
        )}
        {...props}
      />
      <ChevronDownIcon
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-brand select-none"
        aria-hidden="true"
        data-slot="native-select-icon"
      />
    </div>
  );
}

function SelectOption(props: React.ComponentProps<'option'>) {
  return <option data-slot="native-select-option" {...props} />;
}

function SelectOptGroup(props: React.ComponentProps<'optgroup'>) {
  return <optgroup data-slot="native-select-optgroup" {...props} />;
}

export {
  Select as NativeSelect,
  Select,
  SelectOptGroup as NativeSelectOptGroup,
  SelectOptGroup,
  SelectOption as NativeSelectOption,
  SelectOption,
};
