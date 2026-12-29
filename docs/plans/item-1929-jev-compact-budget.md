# Item 1929: Jev Choice HTTP 422 compact-token budget and headroom

## Issue and problem

- Issue: item `1929` (live Jev Choice evidence from requests `req 7ea0d398` and `req 1df19655`; verified against main `f8d14ea00fadfbbc5e85ce8454fd63f36134e722`).
- Problem and affected users: self-service Jev Choice sent 8 compact options that passed the local token estimate but were rejected by Malkuth-2B with HTTP 422 before inference. The route still fell back deterministically, but Jev could not contribute to selection on realistic dense and mixed evidence rows.
- Current behavior and evidence: on `req 7ea0d398` versus `req 1df19655`, both carrying 8 compact options, VM 203 Malkuth-2B returned HTTP 200 in 154 ms versus HTTP 422 in 38 ms before inference. The old estimator in `src/routing/jev-limits.ts:13-66` measured 8 dense rows as `H 273 / R 353`, while a conservative SentencePiece/BPE stress count (ASCII letter runs `ceil(len / 4)`, every other ASCII character `1`, non-ASCII UTF-8 bytes) measured 8 dense rows as `H 539 / R 633`, 8 mixed rows as `H 463 / R 557`, and 8 cold rows as `H 411 / R 505`: all over the `384` head / `512` rendered server contract, while 4-5 rows measure `H 283-347 / R 334-398`.

## Scope and expected behavior

- In scope:
  1. Add a compact-only conservative token estimator in `src/routing/jev-limits.ts`: ASCII letter runs `[A-Za-z]+` cost `ceil(run.length / 4)`, every other ASCII character (digits, spaces, LF, punctuation, `/`, `-`, `=`, `,`, etc.) costs `1`, and each non-ASCII code point costs its UTF-8 byte length. Keep the existing `40`-token template allowance for `headTokens` and include the `JSON.stringify(options)` cost in `renderedTokens`.
  2. Enforce a compact-only local guard of `head <= 350` and `rendered <= 400`, reserving 34 head tokens and 112 rendered tokens inside the server `384` / `512` limits. Existing `2..8` option, `<=160`-character, whole-row, `>=2` skip, no-retry, and no-truncation behavior stays unchanged.
  3. Apply the compact estimator and local guard on both the compact shortlist trial loop and the final pre-send check in `src/routing/owned-strategy.ts`. Leave the legacy structured-choice path and `judgeReply` behavior untouched.
  4. Report exact `budgetCap` (`state-chars`, `head`, `rendered`, or `options`) and `firstRejectedCount`. An `options` rejection means 8 options were accepted and the 9th candidate was rejected (`firstRejectedCount: 9`), never that all 8 were rejected.
  5. Update `docs/contracts/owned-route-configuration.md` at the compact Jev wire paragraph and the compact-token tests in `test/jev-fallback-judgment.test.ts` with realistic dense, mixed, cold, and long-suffix fixtures plus exact server-side label-to-candidate mapping.
- Out of scope:
  - No changes to legacy structured-choice Jev wire or `judgeReply` estimation, thresholds, or timing.
  - No change to `minProbability=0.70` or `minMargin=0.20`; any threshold policy decision remains with the owner.
  - No live Jev calls, secrets, deploys, Playground deadline/504 changes, `builtin-management-http.ts`, `self-service-runtime.ts`, `owned-route.ts`, `invoke-jev-managed-route.ts`, `event-projection.ts`, `routing-trace.ts`, `i18n/*`, or workflows.
  - No revival of retired transports and no change to server 384/512 contract values.
- User-visible behavior and API or data contract:
  - Compact Jev requests stay a string `state` plus fixed instruction and 2-8 safe labels; shortlisting selects the longest administrator-ordered prefix whose complete rows fit both the conservative `350/400` local guard and server bounds.
  - When the next complete row exceeds `head` or `rendered`, the route skips Jev or truncates only by omitting whole trailing rows, preserving exact label-to-candidate mapping and deterministic fallback over the full eligible pool.
  - Audit/trace telemetry keeps the existing validated `budgetCap` and `firstRejectedCount` enums/fields; no prompts, state, secrets, or raw bodies are added.
- Permission, secret, usage, and audit effects:
  - Existing authentication, authorization, model/provider policy, credential resolution, and usage accounting are unchanged; local shortlisting remains before any Jev network call and uses no additional secrets.
  - No new audit or trace fields are introduced; optional telemetry validation stays strict.

## Design

- Proposed flow and affected components:
  - `src/routing/jev-limits.ts`: add `estimateJevCompactTokens` (or an equivalent compact-only estimator) and compact budget constants `350`/`400`; extend `measureJevPromptBudget` with an opt-in selector for the compact estimator and compact head/rendered caps while keeping its default legacy estimator and `384`/`512` caps unchanged for legacy and reply judgment callers.
  - `src/routing/owned-strategy.ts`: pass the compact estimator and `350`/`400` caps in `selectCompactJevShortlist` trial measurements and in the compact final pre-send measurement. Keep option count cap ordering (`picked.length >= maxOptions`) and `firstRejectedCount = picked.length + 1`; keep whole-row addition only and no partial row or label truncation.
  - Tests in `test/jev-fallback-judgment.test.ts`: replace the old 8-option `options` cap expectation with realistic fixture expectations for compact head/rendered rejection, add exact counts for dense digit-heavy rows, cold rows, mixed rows, and long option suffixes, verify boundary acceptance of 4-5 rows, verify 2-row minimum skip and 0 network calls on insufficient budget, and verify selected ID mapping and raw-ID rejection. Add direct budget measurement cases for exact `head`, `rendered`, `state-chars`, and `options` caps (8 accepted, 9th rejected).
- Alternatives considered and reason for the choice:
  - Raising only the option cap or sending all 8 rows was rejected: the server counts the supplied rows and rejects dense 8-row states with 422 before inference.
  - Applying the conservative estimator globally was rejected: legacy structured state and `judgeReply` have existing calibrated contracts and must remain untouched; the compact wire is self-service only and has plenty of alternative candidates for whole-row shortlisting.
  - Truncating labels, rows, or state was rejected: it breaks exact mapping and hides content; whole-row prefix omission preserves explicit fallback.
- Open decisions and dependencies:
  - `minProbability=0.70` / `minMargin=0.20` and any future threshold tuning remain unchanged pending the owner decision; this change only fits compact prompts before send.
  - Compact guard constants `350`/`400` are fixed by the verified design for this PR; live Malkuth-2B behavior is inferred from the request pair and is not re-tested against the live service.
  - Parallel Playground 16s deadline / 504 work is explicitly excluded to keep zero file overlap.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `docs/contracts/owned-route-configuration.md`, `docs/plans/item-1908-jev-fallback.md` (prior compact wire contract).

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add/update compact Jev tests asserting that 8 dense/mixed/cold rows are rejected locally by `head` or `rendered` with the new stress estimator, that 4-5 fitting rows still send with exact IDs, and that the final pre-send check agrees with the shortlist trial. Run them before implementation: the old estimator reports `H 273 / R 353` and accepts 8 rows (or rejects with the old cap/count), so the new expectations must fail for the expected estimator/budget mismatch rather than a harness error.
- Additional success, denial, failure, and edge cases:
  - Dense digit-heavy rows (long latency/quota/age digit strings), cold rows (all unknown fields), mixed rows, and long label suffixes with collision labels.
  - Exact cap precedence/reporting: `state-chars`, `head`, `rendered`, and `options` (8 accepted, 9th rejected -> `firstRejectedCount: 9`); `firstRejectedCount = picked.length + 1` for head/rendered rejections; final pre-send rejection path keeps the same cap.
  - Boundary fixtures: largest whole prefix accepted, next row pushes over `350`/`400/server 384/512`, fewer than 2 fitting rows -> Jev skipped with 0 network calls, no retry, no state/option truncation beyond whole-row omission.
  - Legacy structured-choice and `judgeReply` tests remain green and unchanged.
  - Exact server-side ID mapping for selected choice and sorted score projection; raw returned unsanitized candidate IDs still reject.
- Smallest implementation expected to make the tests pass: compact-only estimator plus opt-in measurement caps in `jev-limits.ts`, wired into the two compact measurement sites in `owned-strategy.ts`; update only the superseded assertions and docs.
- Refactoring and full-check commands: `node --experimental-strip-types --test test/{jev-fallback-judgment,sanhouse-strategy,management-jev-choice,jev-request-state}.test.ts`, Biome on changed TS files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and `npm run check` when feasible.

## Delivery

- Implementation steps:
  1. Write this plan and update compact-token tests first; run them red and record the failing estimator/budget assertions.
  2. Implement the compact-only estimator and opt-in `350`/`400` measurement in `jev-limits.ts`.
  3. Opt the compact shortlist trial and final pre-send checks into the compact estimator/caps in `owned-strategy.ts`, preserving exact cap and rejection telemetry.
  4. Update the contract paragraph in `docs/contracts/owned-route-configuration.md`, refactor if needed, and run targeted plus full verification.
  5. Commit with required trailers (`Signed-off-by: sjungwon03 <sjungwon03@gmail.com>`, `Assisted-by: OpenCode`), push with command-pinned `GH_TOKEN`, open a non-draft PR targeting `main`, and report head SHA and CI state.
- Risks and rollback or recovery:
  - Stricter local shortlisting may admit fewer compact options than before (for example ~4 dense/mixed or ~5-6 cold rows), so Jev may skip or judge a smaller prefix and deterministic priority fallback handles the rest; no truncation or partial rows.
  - The conservative estimator could reject some previously-sent layouts that Malkuth-2B would have accepted; rollback is restoring the previous estimator/caps in the two files, with no data migration or persistent schema effect.
  - Thresholds (`0.70`/`0.20`) remain untouched; if owner later changes thresholds, compact budget logic needs no schema change.
- Verification evidence to include in the pull request: red and green targeted test output, full check results, changed-file list, exact head SHA, PR URL, CI state, and remaining risks (no live Jev validation, thresholds and parallel PR B excluded).
