import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Deck callout: tinted block with a 6px rule on the leading edge. */
const calloutVariants = cva(
  'relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 border-0 border-l-[length:var(--ds-rule-callout)] px-4 py-3 text-sm has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current',
  {
    variants: {
      variant: {
        brand: 'border-l-brand bg-brand-soft text-ink',
        success: 'border-l-success bg-success-soft text-success',
        warning: 'border-l-warning bg-warning-soft text-warning',
        danger: 'border-l-danger bg-danger-soft text-danger',
        neutral: 'border-l-line-strong bg-sunken text-ink',
        // shadcn-compatible aliases
        default: 'border-l-brand bg-brand-soft text-ink',
        destructive: 'border-l-danger bg-danger-soft text-danger',
      },
    },
    defaultVariants: { variant: 'brand' },
  },
);

type CalloutProps = React.ComponentProps<'div'> & VariantProps<typeof calloutVariants>;

function Callout({ className, variant, role, ...props }: CalloutProps) {
  const urgent = variant === 'danger' || variant === 'destructive';
  return (
    <div
      data-slot="alert"
      data-variant={variant ?? 'brand'}
      role={role ?? (urgent ? 'alert' : 'status')}
      className={cn(calloutVariants({ variant }), className)}
      {...props}
    />
  );
}

function CalloutTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn('col-start-2 min-h-4 font-bold tracking-tight', className)}
      {...props}
    />
  );
}

function CalloutDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'col-start-2 grid justify-items-start gap-1 text-sm opacity-90 [&_p]:leading-relaxed',
        className,
      )}
      {...props}
    />
  );
}

export {
  Callout as Alert,
  Callout,
  CalloutDescription as AlertDescription,
  CalloutDescription,
  CalloutTitle as AlertTitle,
  CalloutTitle,
  calloutVariants,
};
