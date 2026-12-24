# Model table and component composition verification

Issue: [#1222](https://github.com/Theorvane/IAMRouter/issues/1222). Plan: [model table and bulk enablement](../plans/1222-model-table-bulk.md).

## Scope of the composition audit

Reviewed the shared serializable model/router controller and its checkbox, button, field, focus/selection, disclosure and table composition; both built-in and React mounting paths; shared CSS; every React view/component's primitive usage; and the Radix-backed design-system wrappers (dialog, dropdown, popover, tooltip, tabs, switch, checkbox, label, separator and segmented control).

Concrete fixes:

- Models used provider-grouped lists despite the requested flat presentation. Both mounts now use one native table, caption, scoped headers, explicit provider/account columns and a keyboard-focusable horizontal scroll region. Settings occupy a separate spanning cell, retaining valid table structure.
- Provider group select-all had no indeterminate state. The global filtered checkbox exposes native indeterminate plus ARIA mixed state; selection does not persist enablement, hidden selections remain counted, and filters include the stable account ID.
- Bulk activation cleared skipped disabled-account selections. Only confirmed target IDs are now cleared. Existing 128-row atomic batches, serialized readback, settings bounds and server-owned defaults remain unchanged.
- The React Button wrapper implicitly submitted a containing form. Its default is now `type="button"`; explicit submit and Radix Slot/asChild links retain their intended semantics.
- React TableHead now defaults to column scope while preserving an explicit row scope.
- The Radix Checkbox indicator now distinguishes mixed state with a minus rather than a check, using Radix state attributes so controlled and uncontrolled transitions retain the correct indicator.

Retained intentional composition: native selects preserve mobile/keyboard behavior under strict CSP; React Radix triggers use asChild where a shared Button is supplied; Dialog title/description and focus ownership remain with Radix; the built-in dashboard's shared table factory already scopes its headers; native shared controls remain native instead of introducing a second React renderer into serialized controllers. Explicit submit actions in existing forms remain explicit. No blanket replacement of custom layout buttons, backend changes, permissions or dependency updates were needed.

This is a source and focused behavior audit, not a claim of full WCAG or assistive-technology certification. Real screen-reader announcements, Safari/Firefox and Korean IME remain separate verification gaps.

## Red/green evidence

- The new semantic-table and mixed filtered-select-all regressions both failed before production changes (zero tables and missing select-all control), then passed.
- Skipped blocked-row retention failed before its fix. The existing 128-row batching/429 partial-recovery regression already passed and remains a guard against relaxing server request bounds.
- Filtering by a stable account ID failed before its fix, then passed.
- A rendered React composition regression failed on implicit button type, then passed with explicit submit/asChild, scoped headers and mixed Radix state.
- The serialized model/router and rendered React composition suite passed 49/49 during implementation. Final reconciled implementation checks and browser evidence are recorded below.

## Environment and dependency reconciliation

The assigned backend workspace had no tracked/staged edits and only 437 confirmed untracked AppleDouble metadata files. Those files and the old branch are preserved. The issue branch began at verified upstream main `b71ddf80c8ea113a3036445c61052e791f7e48a1`. Original commit `186ab86e1f1eec877fdfae53c2e917823970608b` was exported with format-patch after shared Git pack metadata prevented merge. The coordinator authorized a writable private local clone without shared object alternates; the patch was applied with three-way reconciliation onto verified upstream main `7b8461140aa69d656886e917b496cedd8bbf53dc`, including merged PR #1220. The resulting implementation commit is `88400f626eab529f03a4201cc42767ac64834840`. The former UI workspace was not used.

NAS dependency installation and metadata scanning were slow; verification uses a temporary copy excluding `.git`, `node_modules` and AppleDouble files, with code retained in the assigned workspace. Original metadata is not deleted or modified. Initial checks against an incomplete dependency install and the original metadata-contaminated migration directory were infrastructure failures, not passing checks.

Production credentials, provider upstreams, live deployments and user data are untouched. Browser fixtures use disposable databases, synthetic accounts/keys and loopback upstreams.

## Reconciled implementation verification

- Both TypeScript projects pass; serialized model/router, rendered React composition, Playground, self-service dashboard and request bridge suites pass **90/90**, zero failures/skips.
- Reconciled `npm run check` passed **12,349 tests: 12,312 passed, 37 skipped, zero failures**, plus lint (95 warnings, no errors), planning/link/contract/secret checks and all six pinned compatibility checks. The 37 optional integration skips are not claimed as native PostgreSQL verification for this UI-only change.
- All management assets build: built-in response 200, 927,555 JavaScript bytes parsed successfully; SSO workspace 236,248 bytes; React console 1,045,556 JavaScript and 90,576 stylesheet bytes. Strict CSP remains in use.
- Before reconciliation, full `npm run check` passed **12,343 tests: 12,306 passed, 37 skipped, zero failures**, with lint, planning/link/contract/secret checks and six pinned compatibility checks. This is historical evidence; the reconciled full check is recorded separately on completion.
- On the reconciled implementation, the built-in console's native checkbox was focused and toggled with trusted Space. Focus stayed on that row; the header reported native indeterminate and ARIA mixed, all six column headers had column scope, and the status read `1 selected · 2 matching · 35 total`.
- Filtering to the other model and selecting all retained the hidden selection. Bulk activation saved both models through the actual session/CSRF/IAM/model API; reloading confirmed both enabled. Bulk deactivation confirmed both disabled.
- The React console repeated keyboard mixed selection in Korean/dark mode at 390×844, then bulk-disabled and re-enabled both saved models; reloading confirmed both enabled. Body width remained 390 while the table scrolled inside its 358-pixel region. Focusing the region and pressing ArrowRight scrolled it 40 pixels; Tab returned to the header checkbox. Both consoles show disabled row/select-all/switch controls for the authenticated reader. No browser console errors were observed in these flows.
- Screenshots were visually inspected: [built-in desktop mixed selection](../../test/fixtures/model-table-1222/builtin-desktop.png) and [React Korean mobile mixed selection](../../test/fixtures/model-table-1222/react-ko-mobile.png).
- The shared batch/429 regression confirms 128 accepted models followed by a rejected two-model batch, authoritative partial state and explicit retry of the remaining two. Blocked rows stay selected and cannot activate. These failure paths are controller/API-fixture tests, not production or native-browser fault injection.

## Repository maintenance gap

The shared NAS Git pack directory contains three AppleDouble `.idx` metadata files (magic `0x00051607`) that Git incorrectly opens as indexes: `._pack-8017b0ca0f88e342f352b1aa1247d3521d23a86c.idx`, `._pack-d748c982448b26983ada527fed3277732abbd2d3.idx` and `._pack-e8474809015eeef465cb9a9720b048669b855d38.idx`. They cause non-monotonic-index diagnostics and `fatal: stash failed`. The shared directory, actual pack/index files, metadata and original branch were left intact; maintenance requires separate repository-owner coordination.

## Review follow-up 6489307338

Both P3 findings were reproduced by failing regressions before implementation. Catalog completion now synchronizes selected rows before publishing the table and live count. The horizontal-scroll region participates in the existing keyed-focus restoration and its previous horizontal position is restored after painting. No generic focus, request, backend, authorization or bulk-write logic changed.

Focused serialized controller, rendered React composition, Playground, dashboard, request bridge and console suites pass **110/110**, zero skips/failures. The new scroll regression covers successful and failed discovery; existing outside-focus and settings text-selection guards remain green. All three builds pass: built-in 200 and 927,589 parsed JavaScript bytes, workspace 236,248 bytes, React 1,045,631 JavaScript and 90,576 stylesheet bytes.

On both actual management surfaces, selecting the synthetic catalog-only `upstream-a` then refreshing an empty replacement removed the action bar and immediately reported zero selected rows (`0 selected · 32 matching · 33 total`, and the corresponding Korean count). With a successful catalog HTTP response held, focusing the scroll region at a previously established horizontal position of 40 pixels then releasing discovery retained that region as the active element and retained the same position. These used trusted browser focus/keyboard actions and loopback fixture controls. The React check used Korean/dark 390×844; its browser console reported no errors. Failed discovery focus retention is covered by the controller matrix rather than native-browser fault injection.

The original six hosted CI successes apply to `3d85defc3e4e0f2ff68e932238c5c35629647429`; this additive fix requires fresh hosted CI and exact-head independent re-review. No approval, merge or deployment was performed.

Full follow-up `npm run check` passed **12,351 tests: 12,314 passed, 37 skipped, zero failures**, both TypeScript projects, lint, document/contract/secret checks and six pinned compatibility checks. Fixtures and own browser tabs were stopped/closed after verification.

## Provider filter and explicit bulk scope clarification

The owner reiterated that Models must remain one flat table with provider metadata and a provider filter. The existing single table and provider column/filter are retained, together with search, on/off and non-chat filters. A new regression failed first because visible scope guidance was absent; it now verifies combined provider/search filtering and hidden bulk targets. Bilingual guidance explicitly says select-all affects filter matches while bulk actions affect every selected row, including selections hidden by filters.

The focused suite now passes **111/111**, including both P3 regressions, and all three management asset builds pass. In both authenticated native-browser surfaces, a local model was selected before filtering to one Mistral model with provider plus search. Filtered select-all produced two selected rows and one matching row in a single table; bulk activation saved both the visible and hidden model and reload confirmed persistence. Applying Off hid the now-enabled matching model while retaining provider/search values. The React Korean/dark 390-pixel body stayed within the viewport. No browser console errors were observed. Updated screenshots were inspected: [built-in provider filter](../../test/fixtures/model-table-1222/builtin-provider-filter.png) and [React Korean provider filter](../../test/fixtures/model-table-1222/react-ko-provider-filter.png).

Final scope-clarification `npm run check` passed **12,352 tests: 12,315 passed, 37 skipped, zero failures**, with both TypeScript projects, lint, documentation/contract/secret checks and all six pinned compatibility checks. Both P3 fixes remain included; fixture processes and own tabs are stopped/closed. Fresh hosted CI and independent re-review are required on the final pushed head.
