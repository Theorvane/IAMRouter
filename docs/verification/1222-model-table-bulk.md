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

Retained intentional composition: native selects preserve mobile/keyboard behavior under strict CSP; React Radix triggers use asChild where a shared Button is supplied; Dialog title/description and focus ownership remain with Radix; native shared controls remain native instead of introducing a second React renderer into serialized controllers. No blanket replacement of custom layout buttons, backend changes, permissions or dependency updates were needed.

This is a source and focused behavior audit, not a claim of full WCAG or assistive-technology certification. Real screen-reader announcements, Safari/Firefox and Korean IME remain separate verification gaps.

## Red/green evidence

- The new semantic-table and mixed filtered-select-all regressions both failed before production changes (zero tables and missing select-all control), then passed.
- Skipped blocked-row retention failed before its fix. The existing 128-row batching/429 partial-recovery regression already passed and remains a guard against relaxing server request bounds.
- Filtering by a stable account ID failed before its fix, then passed.
- A rendered React composition regression failed on implicit button type, then passed with explicit submit/asChild, scoped headers and mixed Radix state.
- The serialized model/router and rendered React composition suite passed 49/49 during implementation. Final reconciled-head checks and browser evidence are recorded below when completed.

## Environment and dependency reconciliation

The assigned backend workspace had no tracked/staged edits and only 437 confirmed untracked AppleDouble metadata files. Those files and the old branch are preserved. The issue branch began at verified upstream main `b71ddf80c8ea113a3036445c61052e791f7e48a1`; PR #1220 subsequently merged and must be reconciled before final readiness. The former UI workspace was not used.

NAS dependency installation and metadata scanning were slow; verification uses a temporary copy excluding `.git`, `node_modules` and AppleDouble files, with code retained in the assigned workspace. Original metadata is not deleted or modified. Initial checks against an incomplete dependency install and the original metadata-contaminated migration directory were infrastructure failures, not passing checks.

Production credentials, provider upstreams, live deployments and user data are untouched. Browser fixtures use disposable databases, synthetic accounts/keys and loopback upstreams.
