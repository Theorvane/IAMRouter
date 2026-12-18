import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

const TooltipProvider = TooltipPrimitive.Provider;

/** Compact ink tooltip; opens on hover and keyboard focus. */
function Tooltip({
  content,
  children,
  side = 'top',
  delayDuration = 250,
}: {
  readonly content: React.ReactNode;
  readonly children: React.ReactElement;
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
  readonly delayDuration?: number;
}) {
  return (
    <TooltipPrimitive.Root delayDuration={delayDuration}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          data-slot="tooltip-content"
          side={side}
          sideOffset={6}
          className={cn(
            'z-50 w-fit max-w-64 rounded-md bg-primary px-3 py-1.5 text-xs text-balance text-primary-foreground',
          )}
        >
          {content}
          <TooltipPrimitive.Arrow className="z-50 fill-primary" width={10} height={5} />
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export { Tooltip, TooltipProvider };
