import { Switch as SwitchPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Square track with a sliding square thumb; brand when on. */
function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-5 w-9 shrink-0 items-center border border-line-strong bg-track p-0.5 transition-colors outline-none focus-visible:shadow-[var(--ds-shadow-focus)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-brand data-[state=checked]:bg-brand',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3.5 bg-surface shadow-[0_0_0_1px_var(--ds-line-strong)] transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:shadow-none"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
