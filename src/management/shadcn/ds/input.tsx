import type * as React from 'react';
import { cn } from '../lib/utils.ts';

const fieldControl =
  'w-full min-w-0 border border-line-strong bg-surface px-3 text-sm text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-subtle hover:border-brand-line focus-visible:border-brand focus-visible:shadow-[inset_0_-2px_0_var(--ds-brand)] disabled:cursor-not-allowed disabled:bg-sunken disabled:opacity-60 aria-invalid:border-danger aria-invalid:shadow-[inset_0_-2px_0_var(--ds-danger)]';

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(fieldControl, 'h-9 py-1', className)}
      {...props}
    />
  );
}

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(fieldControl, 'min-h-24 py-2 leading-relaxed', className)}
      {...props}
    />
  );
}

export { fieldControl, Input, Textarea };
