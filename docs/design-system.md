# Management design system

The IAMRouter management design system uses Theorvane Signal Magenta/Pink v2.0.0 (#1246 / THE-257) across both consoles and sign-in: magenta/pink accents, neutral obsidian surfaces and distinct semantic health colours.

The owner-approved v2 revision themes colours and strengthens focus/interactive boundaries without changing layout dimensions. Base component layout stays the standard shadcn/ui and Radix default: radius, border widths, spacing and type scale; focus-state indicators are strengthened separately. The built-in console keeps its own standard geometry too.

- React workspace: `src/management/shadcn/ds/`, imported through `ds/index.ts`.
- Built-in console: `src/management/builtin-management-css.ts`, which declares the same `--ds-*` colour tokens.
- CSP decisions: [ADR 0014](adr/0014-radix-design-system-under-strict-csp.md).

## Tokens

Canonical inputs (`tokens.json`, `tokens.css`, `tailwind.css`) are retained in `ds/theorvane/`. Only their colour semantics are adopted; typography and geometry remain unchanged. The `--tv-*` colour declarations bridge to the existing `--ds-*` contract in both consoles. The tokens are defined in `ds/tokens.css` and mapped to Tailwind utilities with `@theme inline`. For example, `--ds-brand` becomes `bg-brand` and `--ds-ink-muted` becomes `text-ink-muted`.

| Group | Tokens |
| --- | --- |
| Brand | `--ds-brand` #c8135b, `--ds-brand-strong` #b00f50, `--ds-brand-soft` #fff0f6, `--ds-brand-line`, `--ds-brand-bright` |
| Ink | `--ds-ink` #141416, `--ds-ink-muted` #5a5c66, `--ds-ink-subtle`, `--ds-ink-inverse` |
| Surfaces | `--ds-surface-stage` #141416, `--ds-surface-overlay`, `--ds-surface`, `--ds-surface-rail`, `--ds-surface-sunken` #fafafa, `--ds-surface-track` |
| Lines | `--ds-line` #e4e5e9, `--ds-line-soft`, `--ds-line-strong` |
| Status | `--ds-success`, `--ds-warning`, `--ds-danger`, `--ds-info`, each with a `-soft` surface |

`styles/globals.css` maps the shadcn/ui variables onto these colours. For example, `--primary` is `--ds-brand`, `--accent` is the neutral `--ds-surface-track`; selected navigation and brand badges use scoped soft-accent colours, and `--border` is `--ds-line`. It keeps the stock `--radius: 0.625rem`.

Do not write raw hex colour classes such as `text-[#...]` in views; the design-system test rejects them. Do not add layout geometry tokens or override radius and border widths; preserve normal component shadows, with the documented focus-state indicator as the contrast exception.

Light primary actions use #C8135B with white text and #B00F50 on hover. Dark actions use #FF4D94 with #141416 ink and #FF6EA8 on hover. Selected badges use dedicated soft foreground/background pairs. Focus uses the canonical ring token; green, amber and red retain status meaning.

The canonical source is [Theorvane/design-system PR 1](https://github.com/Theorvane/design-system/pull/1), pinned at `4b1ed24a2f53465ecaacc4967ded8371e5b76ff6`. JSON uses DTCG 2025.10 colour values. Only colour semantics are mapped; shared typography and radius exports remain unused so component layout stays unchanged. Light status pairs are #157038/#EEFBF3, #9A4A06/#FEF6E7, #B91C1C/#FEF2F2 and #1D4ED8/#EFF6FF.

Interactive input borders use canonical muted ink, and selected controls use the strong accent boundary rather than the decorative soft-border token. Focus keeps the approved #EA1C6F light / #FF4D94 dark ring, with a strong accent outer indicator: the light ring itself has non-text contrast above 3:1, while the stronger outer boundary exceeds 4.5:1. This distinguishes the two measures rather than claiming that #EA1C6F alone reaches 4.5:1 on every neutral.

## Brand mark

The IAMRouter mark is "Handoff" (`r11cld-2`): two upright rails on a diagonal grid pass a request through one magenta dot, the policy decision. It belongs to the Theorvane product family and shares the Graphstead diagonal grid, obsidian tile and magenta accent. The approved files are in [`assets/brand/`](../assets/brand/); preserve their exact geometry and mono variants; only the owner-approved v2 accent layers are recoloured.

| Use | File |
| --- | --- |
| Mark on a light or dark surface, 24 px and above | `iamrouter-mark-light.svg`, `iamrouter-mark-dark.svg` |
| SVG favicon and tile below 48 px | `iamrouter-favicon.svg` |
| App icon tile, 48 px and above | `iamrouter-icon.svg` (obsidian), `iamrouter-icon-light.svg` (white) |
| Lockup with the product name, at least 120 px wide | `iamrouter-lockup-light.svg`, `iamrouter-lockup-dark.svg` |
| Stacked lockup on a light surface, at least 88 px wide | `iamrouter-lockup-stacked.svg` |
| Single ink | `iamrouter-mark-mono-dark.svg`, `iamrouter-mark-mono-light.svg` |
| Raster icons | `favicon-16.png`, `favicon-32.png`, `apple-touch-icon-180.png`, `icon-192.png`, `icon-512.png` |

- The `-light` and `-dark` suffixes name the surface, except in the mono files, where they name the ink.
- Keep clear space of at least one rail thickness (11.6% of the mark width) around the mark.
- Inline marks take their colours from `--ds-mark-ink` (#141416 light, #ffffff dark) and `--ds-mark-dot` (#ea1c6f light, #ff4d94 dark). Use these tokens only for the mark.
- In the consoles, place the mark next to the product name as text and hide the mark from assistive technology.
- Inline marks have no DOM IDs. The tile files have document-wide gradient IDs, so show them with `<img>`.
- `src/management/brand-icons.ts` embeds the icons that the management listeners serve. Update it together with `assets/brand/`; `test/brand-icons.test.ts` fails if they differ.

## Hierarchy

| Level | Treatment |
| --- | --- |
| Page title (`PageHeader`) | Uppercase brand eyebrow; H1 `text-2xl`/`28px` bold, tight tracking; muted lead paragraph |
| Section title (`CardTitle`) | `text-base` semibold, tight tracking; muted `CardDescription` |
| Key figure (`StatCard`) | Uppercase muted caption; bold tabular figure up to `28px` |
| Table | Uppercase `text-xs` muted headings on a muted header row; tabular figures |
| Body and captions | `text-sm` body, muted `text-xs` captions, monospace for IDs; `word-break: keep-all` |
| Surfaces | Neutral canvas (`bg-sunken`), white cards, muted insets; wider gaps between sections than inside them |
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
