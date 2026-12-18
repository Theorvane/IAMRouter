import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Standard shadcn/ui alert geometry; colours come from the deck tokens. */
const calloutVariants = cva(
  'relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 rounded-lg border px-4 py-3 text-sm has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current',
  {
    variants: {
      variant: {
        brand: 'border-brand-line bg-brand-soft text-ink',
        success: 'border-success/30 bg-success-soft text-success',
        warning: 'border-warning/30 bg-warning-soft text-warning',
        danger: 'border-danger/30 bg-danger-soft text-danger',
        neutral: 'bg-card text-card-foreground',
        // shadcn-compatible aliases
        default: 'bg-card text-card-foreground',
        destructive: 'bg-card text-destructive',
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
      className={cn('col-start-2 min-h-4 font-semibold tracking-tight', className)}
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
