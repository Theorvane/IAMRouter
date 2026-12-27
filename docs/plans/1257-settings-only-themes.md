# THE-275: authenticated Settings owns appearance changes

## Issue and problem

- Issue: [#1257](https://github.com/Theorvane/IAMRouter/issues/1257), THE-275, item 1844, owner decision 961d765c.
- Current main `816ff2490b40d8c9a7fec3a5b6ad91601c6867c2` includes the seven-theme adoption and interactive appearance controls on sign-in. The owner wants those changes made only in authenticated personal Settings.

## Scope and expected behavior

- Remove palette/mode markup, event listeners and unused sign-in-only CSS. Preserve locale and authentication controls.
- Signed-out pages read and honor existing validated local preferences through the existing self-only prepaint and browser theme initialization; they must not record new theme preferences.
- Both existing authenticated Settings surfaces retain seven palettes, independent system/light/dark mode, keyboard focus, locale, responsive behavior and browser-local persistence. Do not add authority or expose administrative Settings to new roles.
- Preserve default Theorvane Magenta/Pink, all 16 Handoff manifest entries and authentication/routing/THE-267 behavior.
- No THE-274 screenshot or README/guide change in this UI PR; historical THE-270 screenshot evidence remains historical. No live service access, deployment, approval or merge.

## Design

- Existing Settings controls already implement the requested choices for authenticated members. Keep their authority, state and rendering unchanged.
- Sign-in remains a read-only appearance consumer. Its blocking same-origin initializer remains before CSS under the current CSP; no cookie/server preference is added.
- Update the explicit native theme browser regression to select preferences on Settings and to test signed-out pages through saved state/reload, asserting no controls and no theme-key writes. Send capture output outside tracked documentation assets for this UI-only work.

## TDD plan

- Red: served sign-in must contain no interactive palette/mode controls while preserving login, locale and prepaint. Current main fails because the select markup exists.
- Native browser: all 14 palette/mode choices in both authenticated Settings at desktop/mobile; reload persistence, keyboard focus and scoped AA pairs; signed-out saved appearance with no controls/writes; invalid/denied storage. Existing canonical standard/bootstrap/SSO checks preserve auth boundaries.
- Run focused unit/UI/brand tests, `npm run check`, native browser checks, and exact-head hosted Checks/Container. Keep pending gates explicit.

## Delivery

- Narrow draft PR to main, personal command-pinned `sjungwon03`, English THE-275 reference, exact implementation SHA for independent COMMENT review.
- THE-274 docs remains in its separate isolated clone and resumes only against the verified UI revision after integration.

## Verification evidence

- New signed-out contract test failed against main because the palette/mode select markup existed; focused UI/controller/brand tests pass 25/25 after removal.
- Native Chromium passes 84 renders: 56 authenticated Settings palette/mode/width combinations and 28 signed-out saved-appearance combinations. Signed-out loads contain no appearance controls and produce zero theme-key writes. Reload, malformed/denied storage, keyboard focus, scoped contrast and overflow checks pass.
- Canonical native standard, bootstrap and synthetic SSO sign-in pass with zero CSP/console/page errors. Validation captures are outside the repository; no documentation PNG is changed in this UI PR.
- Full local `npm run check` and exact-head hosted Checks/Container remain separate gates; report their final results in the PR rather than treating pending work as green.
