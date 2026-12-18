# Management design system

The IAMRouter management design system (#1182) gives both management consoles one visual grammar. That grammar comes from the owner's presentation deck: one purple accent on white slides over a dark stage, ink text, lavender surfaces, hairline rules and square corners.

- React workspace: `src/management/shadcn/ds/`, imported through `ds/index.ts`.
- Built-in console: `src/management/builtin-management-css.ts`, which declares the same `--ds-*` tokens.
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
| Type | `--ds-font-sans` (Apple SD Gothic Neo first, no web fonts), `--ds-font-mono`, `--ds-text-*` sizes, `--ds-tracking-*` |
| Shape | `--ds-radius` 0, `--ds-rule-card` 4px, `--ds-rule-head` 3px, `--ds-rule-callout` 6px, `--ds-rule-nav` 3px |
| Elevation | `--ds-shadow-overlay` for floating layers only; `--ds-shadow-focus` |

Do not write raw hex colour classes such as `text-[#...]` in views; the design-system test rejects them.

## Components

| Component | Base | Notes |
| --- | --- | --- |
| `Button` | native `button` | Variants: primary, secondary, outline, ghost, danger, danger-outline, link; sizes xs to lg and icon |
| `Card`, `StatCard` | `div` | Tones: ruled (default, with a 4px brand rule on top), plain, sunken, inverse |
| `Badge` | `span` | Variants: brand, success, warning, danger, info, neutral, outline, dashed, solid |
| `Callout` (`Alert`) | `div` | Lavender or status surface with a 6px left rule |
| `Table` | native table | Brand headings over a 3px rule |
| `Tabs` | Radix Tabs | `line` (underline, default) and `default` (segmented) |
| `SegmentedControl` | Radix ToggleGroup | Single choice that ignores deselect |
| `Input`, `Textarea` | native | Shared `fieldControl` styling |
| `Select`, `SelectOption` | native `select` | Not Radix Select, because of the CSP (ADR 0014) |
| `Field`, `Label` | Radix Label | Label, control, hint and error |
| `Switch`, `Checkbox` | Radix Switch and Checkbox | |
| `Dialog` | Radix Dialog | Scroll lock through the CSP shim |
| `DropdownMenu` | Radix DropdownMenu | `modal={false}` by default |
| `Popover`, `Tooltip` | Radix Popover and Tooltip | Wrap the app in `TooltipProvider` |
| `Separator` | Radix Separator | |
| `SideNav` | `nav` | Grouped navigation with `aria-current` and a brand left rule |
| `PageHeader`, `Eyebrow` | `header` | Eyebrow, display title, description and actions |

## Rules

- Style with classes only. Do not use `style=""` attributes, injected `<style>` elements or `dangerouslySetInnerHTML`.
- Before adopting another Radix primitive, check whether it injects styles. If it does, alias the injecting module to a `ds/csp/` shim or use a native element instead.
- Use these tokens and components in new views. Add tokens to `ds/tokens.css` and to the built-in stylesheet together.
