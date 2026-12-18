# Build the management design system on Radix primitives under strict CSP

The owner asked for the management console to be rebuilt on Radix primitives with a design system, not only recoloured (#1182). This refines ADR 0012, which avoided runtime style-injecting primitives. The design system lives in `src/management/shadcn/ds/`. It wraps the `radix-ui` package with stock shadcn/ui geometry and shared `--ds-*` colour tokens taken from the presentation deck; only colours are themed. The built-in `/management` stylesheet declares the same colour token names and values.

Three Radix behaviours meet the `style-src 'self'` CSP in different ways:

- **Popper positioning (Tooltip, Popover, DropdownMenu).** React applies these positions through CSSOM properties, which CSP allows, so they are used as-is.
- **Scroll locking (Dialog, and modal Popover or Menu).** `react-remove-scroll` injects a `<style>` element through `react-style-singleton` and `react-remove-scroll-bar`. At build time, esbuild aliases both packages to shims in `ds/csp/`. The shims lock scrolling by toggling the `ds-scroll-locked` body class, which is defined in the served stylesheet.
- **Select and ScrollArea.** Radix renders an inline `<style dangerouslySetInnerHTML>` for these. The design-system `Select` is therefore a styled native `<select>`, and `ScrollArea` is not used.

`DropdownMenu` defaults to `modal={false}`.

The trade-off is that the aliases depend on Radix's internal module layout. A Radix upgrade that changes those modules could bring back a style injection. `test/management-design-system.test.ts` guards this: it fails if the built bundle contains the `styleSheet` or `data-scroll-locked` signatures.
