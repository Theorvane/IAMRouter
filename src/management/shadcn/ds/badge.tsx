import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Square status tag in the deck's lavender and semantic tints. */
const badgeVariants = cva(
  'inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden border border-transparent px-2 py-0.5 text-xs font-semibold whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3',
  {
    variants: {
      variant: {
        brand: 'bg-brand-soft text-brand',
        solid: 'bg-brand text-ink-inverse',
        neutral: 'bg-sunken text-ink',
        success: 'bg-success-soft text-success',
        warning: 'bg-warning-soft text-warning',
        danger: 'bg-danger-soft text-danger',
        info: 'bg-info-soft text-info',
        outline: 'border-line bg-surface text-ink',
        dashed: 'border-dashed border-line-strong bg-sunken text-ink-muted',
        // shadcn-compatible aliases
        default: 'bg-brand text-ink-inverse',
        secondary: 'bg-sunken text-ink',
        destructive: 'bg-danger-soft text-danger',
        ghost: 'text-ink',
        link: 'text-brand underline-offset-4 [a&]:hover:underline',
      },
    },
    defaultVariants: { variant: 'brand' },
  },
);

function Badge({
  className,
  variant = 'brand',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span';
  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
