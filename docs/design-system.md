# Management design system

The IAMRouter management design system (#1182) gives both management consoles one colour palette, taken from the owner's presentation deck: one purple accent, ink text, lavender tints, hairline lines and a dark stage colour.

Only colours are themed, at the owner's direction. Component geometry stays the standard shadcn/ui and Radix default: radius, border widths, shadows, spacing and the type scale. The built-in console keeps its own standard geometry too.

- React workspace: `src/management/shadcn/ds/`, imported through `ds/index.ts`.
- Built-in console: `src/management/builtin-management-css.ts`, which declares the same `--ds-*` colour tokens.
- CSP decisions: [ADR 0014](adr/0014-radix-design-system-under-strict-csp.md).

## Tokens

The tokens are defined in `ds/tokens.css` and mapped to Tailwind utilities with `@theme inline`. For example, `--ds-brand` becomes `bg-brand` and `--ds-ink-muted` becomes `text-ink-muted`.

| Group | Tokens |
| --- | --- |
| Brand | `--ds-brand` #773ed5, `--ds-brand-strong` #5f2fb0, `--ds-brand-soft` #f2ecfc, `--ds-brand-line`, `--ds-brand-bright` |
| Ink | `--ds-ink` #282331, `--ds-ink-muted` #6e667b, `--ds-ink-subtle`, `--ds-ink-inverse` |
| Surfaces | `--ds-surface-stage` #17141d, `--ds-surface-overlay`, `--ds-surface`, `--ds-surface-rail`, `--ds-surface-sunken` #f6f3fa, `--ds-surface-track` |
| Lines | `--ds-line` #ddd5ea, `--ds-line-soft`, `--ds-line-strong` |
| Status | `--ds-success`, `--ds-warning`, `--ds-danger`, `--ds-info`, each with a `-soft` surface |

`styles/globals.css` maps the shadcn/ui variables onto these colours. For example, `--primary` is `--ds-brand`, `--accent` is `--ds-brand-soft`, and `--border` is `--ds-line`. It keeps the stock `--radius: 0.625rem`.

Do not write raw hex colour classes such as `text-[#...]` in views; the design-system test rejects them. Do not add geometry tokens or override radius, border widths or shadows; the test also rejects that.

## Brand mark

The IAMRouter mark is "Louver Slats" (`gemr5-2`): cobalt slats for access control and gold slats for routing, split by a central policy gate. The approved files are in [`assets/brand/`](../assets/brand/); do not redraw or recolour them. The mark keeps its own colours and does not use the `--ds-*` palette.

| Use | File |
| --- | --- |
| Mark on a light or dark surface, 24 px and above | `iamrouter-mark.svg` |
| Mark below 24 px, and the SVG favicon | `iamrouter-favicon.svg` |
| Lockup with the product name, at least 120 px wide | `iamrouter-lockup-light.svg`, `iamrouter-lockup-dark.svg`, `iamrouter-lockup-stacked.svg` (light surfaces) |
| App tile, flat colour or single ink | `iamrouter-mark-*-tile.svg`, `iamrouter-mark-flat.svg`, `iamrouter-mark-mono-*.svg` |
| Raster icons | `favicon-16.png`, `favicon-32.png`, `apple-touch-icon-180.png`, `icon-192.png`, `icon-512.png` |

- Keep clear space of at least one slat thickness (16% of the mark width) around the mark.
- In the consoles, place the mark next to the product name as text and hide the mark from assistive technology.
- Gradient IDs are document-wide. Give each inline mark its own IDs (`useId()` in React), or use `<img>`.
- `src/management/brand-icons.ts` embeds the icons that the management listeners serve. Update it together with `assets/brand/`; `test/brand-icons.test.ts` fails if they differ.

## Hierarchy

| Level | Treatment |
| --- | --- |
| Page title (`PageHeader`) | Uppercase brand eyebrow; H1 `text-2xl`/`28px` bold, tight tracking; muted lead paragraph |
| Section title (`CardTitle`) | `text-base` semibold, tight tracking; muted `CardDescription` |
| Key figure (`StatCard`) | Uppercase muted caption; bold tabular figure up to `28px` |
| Table | Uppercase `text-xs` muted headings on a muted header row; tabular figures |
| Body and captions | `text-sm` body, muted `text-xs` captions, monospace for IDs; `word-break: keep-all` |
| Surfaces | Lavender canvas (`bg-sunken`), white cards, muted insets; wider gaps between sections than inside them |
| Actions | One primary button per section; refresh, navigation and repeated row actions are outline or ghost; destructive actions are separate and confirmed |

## Components

| Component | Base | Notes |
| --- | --- | --- |
| `Button` | native `button` | Stock shadcn variants (default, secondary, outline, ghost, destructive, link), plus the aliases primary, danger and danger-outline |
| `Card`, `StatCard` | `div` | Stock shadcn card; tones: default, plain, sunken, inverse |
| `Badge` | `span` | Variants: brand, success, warning, danger, info, neutral, outline, dashed, solid |
| `Callout` (`Alert`) | `div` | Stock shadcn alert; brand and status tints |
| `Table` | native table | Stock shadcn table |
| `Tabs` | Radix Tabs | Stock shadcn `default` (segmented) and `line` variants |
| `SegmentedControl` | Radix ToggleGroup | Single choice that ignores deselect |
| `Input`, `Textarea` | native | Shared `fieldControl` styling |
| `Select`, `SelectOption` | native `select` | Not Radix Select, because of the CSP (ADR 0014) |
| `Field`, `Label` | Radix Label | Label, control, hint and error |
| `Switch`, `Checkbox` | Radix Switch and Checkbox | |
| `Dialog` | Radix Dialog | Scroll lock through the CSP shim |
| `DropdownMenu` | Radix DropdownMenu | `modal={false}` by default |
| `Popover`, `Tooltip` | Radix Popover and Tooltip | Wrap the app in `TooltipProvider` |
| `Separator` | Radix Separator | |
| `SideNav` | `nav` | Grouped navigation with `aria-current` |
| `PageHeader`, `Eyebrow` | `header` | Eyebrow, display title, description and actions |

## Rules

- Style with classes only. Do not use `style=""` attributes, injected `<style>` elements or `dangerouslySetInnerHTML`.
- Before adopting another Radix primitive, check whether it injects styles. If it does, alias the injecting module to a `ds/csp/` shim or use a native element instead.
- Use these tokens and components in new views. Add tokens to `ds/tokens.css` and to the built-in stylesheet together.
