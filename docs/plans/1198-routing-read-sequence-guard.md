# Routing read sequence guard

## Issue and problem

- Issue: #1198; refs #1194 and #1196.
- Overlapping publication and revision reads can replace newer routing state after Save, displaying revision 5 with revision 4 routes or an obsolete error.

## Scope and expected behavior

- Ignore superseded routing reads, including settings reads and Save follow-up reads, while retaining session epoch isolation.
- Sequential refreshes and current read failures retain existing behavior; stage-two failure shows unavailable.
- No API, permission, secret, usage, or audit changes. Provider compatibility and inference behavior are unchanged.

## Design

- Use one monotonically increasing client sequence for reads that own publication/configuration state. A publication read passes its sequence to its revision read; settings reads and successful Save supersede prior reads.
- Keep epoch checks, since opening or closing a session must invalidate prior responses independently of sequence.
- A shared sequence is smaller than separate counters with cross-invalidation or transport cancellation.
- No unresolved product decisions or ADR-worthy domain changes. Existing PRD and architecture scope applies; acceptance evidence is recorded in docs/acceptance.md.

## TDD plan

- Hold revision 4 until Save and its revision 5 read finish; stale success and error must leave revision 5 routes intact (expected RED: stale routes or unavailable).
- Hold publication reads across newer refreshes and Save; cover settings reads, overlapping Save follow-up refreshes, session resets, and normal refresh/error recovery.
- Add sequence checks before applying read results, then run focused routing/Overview tests and npm run check.

## Delivery

- Write tests, record RED, implement the guard, record GREEN, build both management artifacts, and open a PR.
- Risk: accidentally rejecting the second stage of the current read. Shared sequence propagation and sequential refresh tests address it; rollback restores the previous client behavior.
- Include exact test/build results and hosted CI status in the PR; CI and independent approval remain required.

## Verification evidence

- RED: `node --experimental-strip-types --test test/routing-settings-dashboard.test.ts` produced 10 expected failures and 4 passes. Stale revision success paired revision 4 routes with Published rev 5; stale error cleared the routes to unavailable. Both epoch-reset controls already passed.
- GREEN: the same command passes all 14 tests after the guard. The focused Overview, built-in dashboard, i18n, routing-settings and owned-configuration suites pass all 137 tests. Existing stage-two failure and sequential Save/Refresh recovery cases remain green.
- Typecheck, lint (0 errors; 80 existing warnings and 220 infos), both requested management builds, planning checker, and pinned OpenRouter compatibility checker pass. Full repository test results are reported in the PR.
- Work was prepared in an authorized standalone clone at main `0398edaf078d374c29b63070bf13e98b55baeb22`; shared repository storage and AppleDouble files were left untouched.
