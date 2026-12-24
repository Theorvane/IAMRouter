# Thousands-scale catalogue verification

Issue [#1230](https://github.com/Theorvane/IAMRouter/issues/1230), [plan](../plans/1230-large-model-catalogue.md). All provider transport is synthetic and local. No deployment, paid provider call, real credential or schema migration is involved.

## Regression evidence

- `test/large-model-catalogue.test.ts`: initial 5,000-entry discovery failed because the parser returned undefined at its 4,096-entry ceiling. After raising the explicit bound to 8,192, all three cases pass, including overflow rejection without truncation.
- `test/self-service-models.test.ts`: initial 2,000-/5,000-entry socket router cases returned 409 `model_limit_reached`; initial page retrieval failed. After implementation, all three cases pass, including search across 5,000 disabled definitions with 256-character multibyte names and responses below 1 MiB.
- Initial add-only persistence regression failed with missing `synchronizeModels`. It now adds 5,000 disabled records, preserves an enabled disappeared record and leaves the original router membership unchanged.
- Focused browser-controller suites: 114 tests pass. Initial existing self-service suite: 53 pass, one existing opt-in PostgreSQL skip. These intermediate receipts precede final full validation.

## Public API completeness and timing

The real public HTTP handler authenticates an issued synthetic proxy credential, includes each expected ID, and rejects an unauthenticated listing. IDs are 256 characters wide. Explicit account-provider Deny then hides every entry. No page limit or silent omission is used.

| Saved test entries | Complete response bytes | Local response/read time |
| --- | --- | --- |
| 2,000 | 636,454 | 64.9 ms |
| 5,000 | 1,590,454 | 106.0 ms |

These times measure local synthetic execution, not deployed network performance. Both lists fit the 4 MiB management callable-list envelope. The public OpenAI-compatible API remains unpaged.

## Non-destructive downgrade probe

Bundled the actual `self-service-models.ts` from local Git revisions `7ca51541` and `755c53a6` with their existing imports, then supplied read-only representative stored definitions through their public service methods. Both read all 5,000 definitions; a 5,000-candidate router closes as unreadable/disabled; a 32-candidate router remains readable. The maximum-width multibyte-name legacy list is 6,273,916 bytes. The probe records **zero mutations** for either revision.

The deployed baseline is `755c53a64c12bb4484df0192d7c617aaba10361b`, supplied by PM from Infra verification in Orca item 1740 event e20691. It supports 1,024 router candidates; `7ca51541` supports only 32. Both old builds retain the data but can make new larger configurations inaccessible. An older UI repair or Save of a closed router can replace its original membership, so export and explicit preflight/reduction are required before downgrade. No automated truncation, deletion or schema reversal is proposed.

The actual older reservation binding validators were also bundled and exercised without database writes: each rejects a 5,000-candidate stored binding and accepts 1,024. A downgrade can therefore block settlement/reconciliation of larger bindings; drain in-flight reservations and retain all binding/attempt/liability/usage records before any downgrade. Restore compatible code to reconcile larger bindings rather than truncating financial data. New unassigned OpenRouter inventory must remain disabled and must not be edited/enabled on an old build. The new runtime checks the final-provider binding independently of persisted enablement; a regression that forcibly enables an unassigned row confirms it remains hidden and noncallable.

## Browser and final validation

Orca tabs were created and listed, but repeated snapshot/navigation calls returned `browser_tab_not_found`, including a headless attempt. Local installed Chrome through Playwright is the real-browser fallback, with a fresh disposable fixture for action scenarios. All network destinations are loopback synthetic transport.

The complete Models page matrix passes at 2,000 and 5,000 entries in the built-in and React workspace consoles, at 1440×1000 desktop and 390×844 mobile sizes. Search matches every expected entry while only 50 table rows render. No page script errors were observed.

| Models | Fake discovery and persistence | Built-in desktop / mobile page | Workspace desktop / mobile page |
| --- | --- | --- | --- |
| 2,000 | 37.7 ms | 870 / 858 ms | 822 / 807 ms |
| 5,000 | 51.7 ms | 1,949 / 1,996 ms | 1,927 / 1,947 ms |

The long-name saved-list socket probe retrieves 5,000 rows through 50 pages in 368 ms total, maximum 17.4 ms per page, and also confirms the unchanged full-list shape remains readable under its expanded envelope.

The 5,000-model action probe initially timed out while adding router membership. Each rendered row rescanned its entire prefix and repeatedly searched the model array. A single running predecessor count and a binding index remove the cubic work. The required owned-selection audit initially refused more than 1,024 IDs; only that event's candidate-ID bound is now 8,192, retaining strict shape/privacy validation and unrelated audit bounds. The full 2,000-/5,000-model service lifecycle then passes bulk activation, deactivation, ranked-removal denial, router Save, actual fake-provider Playground completion and bulk removal in 2.19 / 6.09 seconds locally.

Maximum-width router regression: 5,000 256-character candidate IDs initially returned 403 at the request envelope, then exposed a 503 response-envelope mismatch after the write committed. Both router Save request and response envelopes are now 4 MiB, with expanded-edit validation and the unchanged shared 16 MiB pre-authentication request reservation. The socket regression now passes Save/read/edit/Save with all 5,000 IDs. Eighty compact 1,024-candidate routers whose expanded representation exceeds 4 MiB are rejected without changing configuration.

Configured reservation principals are included in the large lifecycle regression. Their complete candidate binding also had a 1,024-entry validator and initially returned 429 before provider contact. The bound is now 8,192; full candidate liability, policy, request count, audit and per-attempt accounting remain authoritative. No reservation is narrowed to only the eventual attempts.

Full browser action scenarios pass for 2,000 models in built-in desktop and workspace mobile, and 5,000 in built-in mobile and workspace desktop. Each performs automatic population after an account write, UI bulk enable/disable/enable, UI router add-all and Save, a real fake-provider Playground chat, and UI bulk removal. No script errors occurred. End-to-end scenario times were 9.22 / 10.27 seconds at 2,000 and 67.57 / 71.61 seconds at 5,000 while the full test suite also loaded the host; these include thousands of audited writes and are not page-load latency or a production SLO. [Browser receipts](../../test/fixtures/large-model-catalogue-1230/actions.json) and [page timings](../../test/fixtures/large-model-catalogue-1230/evidence.json) are committed with screenshots.

Automatic inventory rolls back if its audit insert fails. An OpenRouter discovered row stays disabled and a direct enable fails until explicit final-provider selection. Automatic account discovery uses the same per-principal admission as explicit discovery, so account writes cannot bypass discovery quotas.

One intermediate full run passed 12,376 tests with 37 existing opt-in/platform skips and zero failures/cancellations; planning and six pinned compatibility checks passed. The final full run passed 12,377 tests (12,414 total) with 37 existing skips, zero failures/cancellations, and all planning/pinned compatibility gates in 294.4 seconds; the final-provider guard also has its own fresh focused pass and final typecheck. Earlier failures, environment-only dependency/AppleDouble failures and the successful unchanged timeout retry are retained separately; they are not erased by the passing receipt.

## Independent review follow-up

Review 6494847955 identified three P2 gaps: maximum-width discovery transport, complete selection-event history/export, and quadratic weighted planning. Regression tests failed before fixes. Native PostgreSQL 17 and the actual authenticated management socket now pass maximum-width 5,000-model discovery, three complete 8,192-ID selection events with byte-limited continuation, and the 2,000/5,000-model lifecycle (four tests, zero skips). Focused planner/history/client/download checks pass 55 tests; browser bundle and export checks pass 17 tests. Weighted planning reads each supported integer weight once; measured medians at 2,000/5,000/8,192 candidates were 0.484/1.98/4.91 ms over 15 local samples, without changing full candidate scope. These local observations are not production latency guarantees. Full validation of the revised head is recorded separately when complete.

Real Chrome follow-up passed both consoles at 1440×1000 and 390×844: each displayed a complete 8,192-candidate selection event, fetched 2,125,639-byte JSON and 2,141,726-byte CSV responses, and produced zero script errors. The fixture request adapter uses its required JSON Accept header even for the CSV format query. These receipts validate browser rendering and transport; actual download limits are independently covered by the download-port tests. [Receipts](../../test/fixtures/large-model-catalogue-1230/review-audit/evidence.json).

Response envelopes are finite per request and remain separate from the shared 16 MiB preauthentication request reservation. Concurrent response buffering and PostgreSQL working memory require deployment capacity testing; this local browser/API work does not certify production concurrency or a global response-memory budget.

Final review-fix full gate: `npm run check` passed 12,383 tests (12,420 total), 37 existing skips, zero failures/cancellations in 312.5 seconds; type checking, lint, planning/contract/secret scans and six pinned compatibility checks passed. The earlier review-fix full run intentionally remains archived with its stale bundle-allowlist and CSV-threshold failures; the final receipt supersedes it without hiding failures.

## Second exact-head review follow-up

Review 6495382605 independently confirmed discovery, complete audit transport/client, weighted planner and Save-lock fixes, but found missing React workspace continuation/evidence controls and quadratic full-scope monetary model lookup. The real Chrome regression first timed out waiting for the missing Next control. After reusing the existing audit review controller, desktop/mobile workspace users traverse events 3 → 2 → 1, return to event 2, inspect every one of 8,192 candidate IDs per event, and complete three actual browser CSV downloads per viewport with exact final-ID/size checks and zero script errors. The development fixture now forwards the real CSV continuation headers instead of stripping them. [Receipts](../../test/fixtures/large-model-catalogue-1230/workspace-audit/evidence.json).

The monetary regression first observed 33,976,309 model-ID reads. The indexed lookup passes with 425,981 reads for 8,192 models, all 8,192 reservation bindings and slots, and exactly one started attempt. Full liability remains authoritative; first-match model semantics are preserved. The optional extreme-safe-integer/NaN planner regression also failed first and now passes with the preceding integer draw rather than a rounded half unit. Fifty-six focused planner/history/controller/download cases pass.

The audit SQL byte window still sizes up to the existing 101-row maximum before filtering. The 3 MiB prefix bounds returned event pages and Node transfer, not early-stop database sizing work; the independent reviewer measured roughly 12/312/620 ms at limits 1/50/100 on 101 maximum-width events. This is a disclosed bounded-work performance follow-up, not a production SLO.

Native PostgreSQL 17 confirms the monetary regression with zero skips. Desktop/mobile browser follow-ups also confirm current-page refresh, export-503 retention and export-403 evidence removal; the latter injects browser transport failures to exercise the UI/controller, while backend IAM denial remains covered by existing public-boundary tests.

Final second-review gate: `npm run check` passes 12,384 tests (12,421 total), 37 existing skips, zero failures/cancellations in 314.6 seconds, plus both TypeScript projects, lint, planning/contract/fixture checks and all six pinned schemas. The preceding run also passed all tests but its document scan failed on regenerated NAS metadata; that receipt is retained separately. Generated metadata was moved reversibly outside the worktree, without changing checker rules or shared Git metadata.
