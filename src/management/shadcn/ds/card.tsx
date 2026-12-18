import { cva, type VariantProps } from 'class-variance-authority';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Deck column: a white slide panel with a 4px brand rule on top. */
const cardVariants = cva('flex min-w-0 flex-col gap-5 border bg-surface py-5 text-ink', {
  variants: {
    tone: {
      ruled:
        'relative mt-[var(--ds-rule-card)] border-line before:pointer-events-none before:absolute before:inset-x-[-1px] before:-top-[var(--ds-rule-card)] before:h-[var(--ds-rule-card)] before:bg-brand',
      plain: 'border-line',
      sunken: 'border-line bg-sunken',
      inverse: 'border-brand bg-brand text-ink-inverse',
    },
  },
  defaultVariants: { tone: 'ruled' },
});

function Card({
  className,
  tone,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof cardVariants>) {
  return (
    <div
      data-slot="card"
      data-tone={tone ?? 'ruled'}
      className={cn(cardVariants({ tone }), className)}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        '@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-5 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-5 sm:px-6',
        className,
      )}
      {...props}
    />
  );
}

/** Small brand-coloured label above a card title, like the deck's eyebrow line. */
function CardEyebrow({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="card-eyebrow"
      className={cn(
        'm-0 text-eyebrow font-bold tracking-[var(--ds-tracking-eyebrow)] text-brand uppercase',
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        'text-title leading-snug font-bold tracking-[var(--ds-tracking-tight)] text-ink',
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-description"
      className={cn('text-sm leading-relaxed text-ink-muted', className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-action"
      className={cn('col-start-2 row-span-2 row-start-1 self-start justify-self-end', className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="card-content" className={cn('px-5 sm:px-6', className)} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn('flex items-center px-5 sm:px-6 [.border-t]:pt-5', className)}
      {...props}
    />
  );
}

export {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardEyebrow,
  CardFooter,
  CardHeader,
  CardTitle,
  cardVariants,
};
