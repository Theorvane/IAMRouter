# Implementation Plan: Deck Design Restyle of Login and Console

## Issue and problem

- Issue: `#1182`
- Problem and affected users: The owner asked for the whole IAMRouter management site, from the login screen through every console view, to follow the design language of their presentation deck. Operators see two visually unrelated surfaces: the built-in management login and console use a neutral grey card style, and the shadcn workspace uses the stock New York Zinc theme.
- Current behavior and evidence: `src/management/builtin-management-css.ts` defines a grey canvas (`--bg-canvas: #f0f0f3`), rounded pill controls and a blue accent; `src/management/shadcn/styles/globals.css` defines Zinc oklch tokens. Neither matches the deck. Separately, the native-browser regression `scripts/check-builtin-management-browser.ts` fails on `main` because the page CSP (`default-src 'none'` with no `img-src`) blocks the same-origin Option A favicon added in #1173, and because it still expects seven console sections after #1174 added Account.

## Scope and expected behavior

- In scope:
  - Extract design tokens from the deck: purple `#773ed5`, deep purple `#5f2fb0`, ink `#282331`, muted `#6e667b`, lavender `#f2ecfc`, hairline `#ddd5ea`, stage `#17141d`, bar track `#f1edf6`, screen surface `#f6f3fa`; square corners; 4px purple top rules on columns and cards; purple table headings over a 3px purple rule; lavender callouts with a 6px purple left rule; bold, tightly tracked headings.
  - Apply the tokens to the built-in login and console stylesheet through a token rewrite, a cool-grey to deck-lavender palette remap and a "deck design layer" placed before the responsive media queries.
  - Apply the same tokens to the shadcn workspace through its theme variables, the same palette remap in the views, and a `data-slot` component layer.
  - Phase 2, at the owner's direction ("do not just swap colors"): build a real design-system layer in `src/management/shadcn/ds/` on Radix primitives with shared `--ds-*` semantic tokens. Wrap Radix primitives in accessible design-system components (Button, Card, StatCard, Badge, Callout, Table, Tabs, SegmentedControl, Input, Textarea, Select, Field, Switch, Checkbox, Dialog, DropdownMenu, Popover, Tooltip, Separator, SideNav, PageHeader). Replace `components/ui`, and rebuild App and every view on them: the side navigation, the session menu, tooltips, page headers, Overview stat cards, IAM segmented controls, and the reset-password dialog. The built-in stylesheet declares the same `--ds-*` token names and values. See `docs/design-system.md` and ADR 0014.
  - Phase 3, at the owner's later direction ("do not modify Radix borders; use the components as they are and apply only the colour values"): only colours are themed. The design-system components return to stock shadcn/ui and Radix geometry: radius, border widths, shadows, spacing and type scale. The `--ds-*` token set is reduced to colours. The built-in console's deck layer is replaced by a colour-only layer, and its radius and shadow tokens return to their `main` values. The Radix component structure from phase 2 is kept.
  - Phase 4, at the owner's feedback that type and design hierarchy were weak, with geometry still untouched:
    - Type hierarchy: a bold, tightly tracked page H1 with an uppercase brand eyebrow; semibold section titles; bold tabular KPI figures under uppercase captions; small uppercase muted table headers; relaxed muted descriptions; monospace IDs; `word-break: keep-all` for Korean and English rhythm.
    - Surfaces: a lavender canvas behind white cards, with larger gaps between sections.
    - Actions: refresh and repeated row actions are outline, leaving one primary call to action per section.
    - The built-in console gets a matching type-and-surface layer.
  - Sync with `main` after #1180 (routing core and Playground) and #1181 (en/ko i18n, Settings, Light/Dark/System theme):
    - Main's views and App were taken as the base and rebuilt on the design system with translated `PageHeader`, `StatCard`, `SideNav`, session `DropdownMenu`, `Tooltip`, the IAM `SegmentedControl`s, `Select`, `Textarea` and the reset-password `Dialog`. New `shell.*Tooltip` and `iam.*Aria` keys are in both dictionaries.
    - Dark-theme `--ds-*` values let the one shadcn mapping serve Light, Dark and System. The built-in console's dark theme moves from cool slate and blue to deck violet; semantic green, red and amber stay.
    - Main's blue accent classes become brand tokens, and the native check now expects ten console sections.
  - Add `img-src 'self'` to both management document CSPs so the fixed same-origin `/favicon.svg` loads without a CSP violation, and update the native-browser regression to expect eight console sections.
- Out of scope: API, routing, IAM, usage or audit behavior; web fonts (the CSP forbids external fonts and `url()`, so the deck's embedded font is not reused; the stack prefers Apple SD Gothic Neo and system fonts); FreeLLMAPI import UI; chart series palettes beyond the first series.
- User-visible behavior and API or data contract: Visual only, plus `img-src 'self'` in the CSP. DOM structure, ids, classes and data attributes relied on by tests are unchanged. `contracts/builtin-management-auth.md` records the CSP change.
- Permission, secret, usage, and audit effects: None. `img-src 'self'` admits only same-origin images; scripts, styles, connections, frames, forms and base URIs are unchanged. No inline style attributes, `innerHTML`, `eval` or external origins are introduced.

## Design

- Proposed flow and affected components: `builtin-management-css.ts` (root tokens, remap, deck layer), `builtin-management-browser.ts` (CSP, badge icon stroke colour), `browser-http.ts` (shadcn CSP), `shadcn/styles/globals.css`, `shadcn/App.tsx` and `shadcn/views/IamView.tsx` (palette remap and brand/title hooks).
- Alternatives considered and reason for the choice: Rewriting every component rule was rejected as high-risk churn in a 2,700-line stylesheet; tokens plus a scoped override layer change the look while keeping selectors and layout breakpoints intact. Embedding the deck font as a data URI was rejected because the CSP forbids `url()` and the test asserts that.
- Radix under strict CSP (ADR 0014): esbuild aliases `react-style-singleton` and `react-remove-scroll-bar` to `ds/csp/` shims that lock scrolling with a `ds-scroll-locked` body class instead of injecting `<style>`. The design-system Select is a styled native `<select>` because Radix Select injects inline style markup. DropdownMenu is non-modal by default.
- Open decisions and dependencies: None. Whether the shadcn preview server should synthesize `/management/auth/session` and `/management/v1/overview` remains a preview-fixture question outside this issue.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/builtin-management-auth.md` (CSP), `docs/design-system.md`, and `docs/adr/0014-radix-design-system-under-strict-csp.md`. No PRD, architecture or acceptance change; API behavior is unchanged.

## TDD plan

- First behavior-focused test or contract case and expected red result: `test/builtin-management-launcher.test.ts` asserts the served stylesheet exposes `--bg-canvas: #17141d`, `--deck-p: #773ed5` (renamed to `--ds-brand` in phase 2) and `--radius-card: 0`; it failed against the old stylesheet with "did not match /--bg-canvas:\s*#17141d;/".
- Phase 2 red: `test/management-design-system.test.ts` was written first and failed in all four cases before `ds/` existed. The cases cover shared tokens in both stylesheets, Radix-backed design-system exports, App and views built on the design system with no `components/ui` imports or raw hex classes, and a built bundle with no `styleSheet` or `data-scroll-locked` injection signatures.
- Phase 3 red: a new design-system test asserts colour-only theming: stock `--radius: 0.625rem`, no `--ds-rule/radius/shadow/text/tracking` tokens, no `border-radius: 0 !important`, built-in `--radius-card: 12px`, and stock rounded geometry in the core components. The launcher test asserts `--radius-card: 12px`. Run against the phase-2 commit, both failed ("shadcn radius must stay the stock 0.625rem", and the launcher `--radius-card` assertion). Both pass after the change.
- Phase 4 red: a hierarchy test asserts the H1, section title, KPI, table-header, keep-all and canvas rules. It failed against the phase-3 commit and passes after the change.
- Review 6404480614 red: a regression test for the review findings failed first. It covers the collapsed provider swatch class, the IAM select chevron clearance and full-width wrappers, the one-time token secret and destructive button/badge text tokens in dark mode, Save hover contrast, clearing the reset notice when the dialog is dismissed, `PageHeader` in Playground and Settings, no `#2457c5` fill, and the built-in `.v4-pubbar-sub` caption contrast. It passes after the fixes.
- Owner follow-up red/green: tests first failed and then passed for each of these:
  - neutral zinc dark surfaces with purple kept as an accent;
  - a neutral dark sidebar accent, muted group headings, stock rounded login controls and no square corner ticks;
  - core-only chrome: no status footer, route chips, or session and auth chips (the `#principal-method` hook stays hidden);
  - a light login canvas in light mode, and a `prefers-color-scheme: dark` fallback so the login paints dark before `/management.js` sets `data-theme`.
- Additional success, denial, failure, and edge cases: The exact CSP assertions in the launcher, SSO, redesign, shadcn, preview CLI and browser-http tests were updated to include `img-src 'self'` first and failed (9 failures) before the source change. The native Chrome regression covers zero CSP violations, console errors and page exceptions across default, bootstrap and SSO modes.
- Smallest implementation expected to make the tests pass: Root token rewrite and the CSP directive.
- Refactoring and full-check commands: `npm run check`, `npm run management:build`, `npm run management:workspace:build`, and `CHROMIUM_PATH=... node --experimental-strip-types scripts/check-builtin-management-browser.ts`.

## Delivery

- Implementation steps: Tokens and failing test; palette remap; deck layer; shadcn theme and component layer; CSP fix; headless Chrome verification at 1440x900 and 390x844.
- Risks and rollback or recovery: Colour-only theming keeps stock geometry, so the remaining risk is colour contrast. Brand-on-lavender and ink-on-white pairs were checked in the screenshots. Rollback is a single revert.
- Verification evidence to include in the pull request: Red/green test output, check and build results, native Chrome regression PASS, and the screenshot list (kept out of Git).
