import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type * as React from 'react';
import { cn } from '../lib/utils.ts';

/** Deck button: square, solid brand primary, hairline secondary, ink-on-lavender ghost. */
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 border font-semibold whitespace-nowrap transition-colors outline-none focus-visible:shadow-[var(--ds-shadow-focus)] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-danger [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary:
          'border-brand bg-brand text-ink-inverse hover:border-brand-strong hover:bg-brand-strong',
        secondary: 'border-line bg-surface text-ink hover:border-brand hover:text-brand',
        ghost: 'border-transparent bg-transparent text-ink hover:bg-brand-soft',
        danger: 'border-danger bg-danger text-ink-inverse hover:opacity-90',
        'danger-outline': 'border-danger/40 bg-surface text-danger hover:bg-danger-soft',
        link: 'h-auto border-transparent px-0 text-brand underline-offset-4 hover:underline',
        // shadcn-compatible aliases
        default:
          'border-brand bg-brand text-ink-inverse hover:border-brand-strong hover:bg-brand-strong',
        outline: 'border-line bg-surface text-ink hover:border-brand hover:text-brand',
        destructive: 'border-danger bg-danger text-ink-inverse hover:opacity-90',
      },
      size: {
        default: 'h-9 px-4 text-sm has-[>svg]:px-3',
        md: 'h-9 px-4 text-sm has-[>svg]:px-3',
        xs: "h-6 gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 px-3 text-[13px] has-[>svg]:px-2.5',
        lg: 'h-11 px-6 text-[15px] has-[>svg]:px-4',
        icon: 'size-9',
        'icon-xs': "size-6 [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
      },
    },
    defaultVariants: { variant: 'primary', size: 'default' },
  },
);

type ButtonProps = React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

function Button({
  className,
  variant = 'primary',
  size = 'default',
  asChild = false,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Button, buttonVariants };
