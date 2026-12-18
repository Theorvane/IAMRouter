import { Label as LabelPrimitive } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

function Label({ className, ...props }: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        'flex items-center gap-2 text-[13px] leading-none font-bold text-ink select-none peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

interface FieldProps extends React.ComponentProps<'div'> {
  readonly label: React.ReactNode;
  readonly htmlFor: string;
  readonly hint?: React.ReactNode;
  readonly error?: React.ReactNode;
}

/** Label, control, hint and error stacked with consistent rhythm. */
function Field({ label, htmlFor, hint, error, className, children, ...props }: FieldProps) {
  return (
    <div data-slot="field" className={cn('grid gap-1.5', className)} {...props}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p className="m-0 text-xs text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="m-0 text-xs text-ink-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export { Field, Label };
