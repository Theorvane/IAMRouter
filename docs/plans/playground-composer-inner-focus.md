# Playground composer inner textbox focus ring

Item 1882 on live `llm.sanhouse.kr` (`f18e87d0`).

The Playground chat composer renders a native `textarea.pg-input` inside `.pg-box`.
`playground-css.ts` already removes the inner border and outline, but the global
`:root body :focus-visible` rules in the built-in and shadcn stylesheets have higher
specificity and draw a second ring around the textarea on click, Tab, or programmatic
focus. Move keyboard focus indication to the outer `.pg-box` and suppress the inner
textarea outline in the shared Playground stylesheet used by both consoles.

## Scope

- In scope: `src/management/playground-css.ts`, regression coverage in
  `test/focus-ring.test.ts`, sanitized before/after screenshots under
  `test/fixtures/focus-ring/`, and this plan note.
- Out of scope: Playground behavior, markup, i18n, global stylesheets, backend,
  workflows, deployment, and live host changes.
- Permissions, secrets, usage, and audit: unchanged.

## Behavior

- Blurred, clicked, programmatically focused, and Tab-focused `textarea.pg-input`
  has no inner outline or border.
- Keyboard focus on the textarea remains visible as a `2px solid var(--tv-ring)`
  outline with `1px` offset on the outer `.pg-box`, in light and dark themes on both
  built-in and workspace surfaces.
- Focused action buttons keep their existing `.pg-btn:focus-visible` ring without an
  extra outer box ring.
- Forced-colors emulation keeps the outer ring visible and the inner outline suppressed.

## TDD plan

- Add a failing regression test for the two shared CSS rules in compiled built-in and
  workspace stylesheets, plus a headless Chrome computed-style check when Chrome is
  available covering blur, click, programmatic focus, Tab, and action-button focus
  across light/dark and both surfaces.
- Implement the two-rule fix in `playground-css.ts` and rerun the regression test.
- Run typecheck, lint, planning check, compatibility check, both management builds,
  and `git diff --check`.

## Delivery

- Risks: `:has()` requires a modern Chromium/Firefox/Safari engine already assumed by
  the console. Rollback is the two-line CSS revert.
- Evidence: test receipts, before/after light/dark screenshots, and exact head SHA
  in the pull request.
