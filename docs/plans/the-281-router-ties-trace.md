# Deferred PR #1263 UI and Trace Follow-Up (THE-281 Track 2)

## Issue and problem

- Issue: `THE-281` Track 2, deferred UI and trace follow-up from PR `#1263`.
- Base commit: `f18e87d054fb1e5145842139536e3d8e933d871d` on `main`.
- Problem and affected users:
  - Administrators editing a ranked router (`priority` or `jev`) lose intentional ties. The management panel sorts tied priorities by model ID and serializes each displayed position as a distinct priority, so a stored `c:0,a:0` router is saved as `a:0,c:1`. Saving an unrelated edit or reordering one router can therefore reverse the runtime planner's tie order for an untouched router.
  - Playground attempt details do not distinguish the three HTTP 404 outcomes introduced in PR `#1263`: verified direct-OpenAI nonbillable model-missing (`verified-nonbillable`), non-OpenAI unverified fallback-eligible (`non-openai-no-usage-404`, `unverified`), and terminal or unknown 404s. They also have no provider HTTP 422 specific label and do not show sanitized Jev `invalid-request` rejection status.
  - Management strategy and trace copy still names the retired Malkuth `255` / `32,768` limits removed by PR `#1263`; current limits are `2–8` options, `160` chars/ID, `1,200` serialized state chars, and `384` head / `512` rendered token estimates with legacy `255` readback retained in `src/routing/jev-limits.ts`.
- Current behavior and evidence:
  - `src/management/model-router-panel.ts` `parseRouters` tie-breaks ranked entries by `modelId`; `wire` rewrites ranked priorities to array indexes; `move` relies on that flattening; `addEntry` appends at the current maximum priority.
  - `src/management/playground-panel.ts` `attemptReason` maps all 404s to `playground.attempt.missing` and all 4xx provider requests to generic rejection; `stopMessage` treats unverified non-OpenAI 404 failover as terminal; `detailsBody` does not read `jev.httpStatus` and does not allowlist `invalid-request`.
  - Stale `255` / `32,768` text appears in `src/management/model-router-panel.ts`, `src/management/builtin-management-dashboard.ts`, and `src/management/i18n/{en,ko}.ts`.

## Scope and expected behavior

- In scope (strict file-disjoint write set for THE-281 Track 2):
  - `src/management/model-router-panel.ts`: stable numeric priority parsing, unchanged wire priorities, ranked append, deliberate ranked reorder, strategy switching, and current Jev limit help.
  - `src/management/playground-panel.ts`: trace and Jev fields, 404 fallback labels, provider 422 label, sanitized Jev `invalid-request` status display, and budget/deadline banner preservation.
  - `src/management/i18n/en.ts` and `src/management/i18n/ko.ts`: new EN/KO labels, reason-only historical shortlist labels, and accurate current Jev limit help.
  - `src/management/builtin-management-dashboard.ts`: only the stale Jev help fallback text near line 4508.
  - `test/model-router-panel.test.ts`, `test/playground-panel.test.ts`, and if needed `test/management-i18n.test.ts`.
- Out of scope:
  - Any backend, gateway, routing, storage, migration, contract, CSS, workflow, or deployment file. `src/management/playground-css.ts` belongs to a separate parallel PR.
  - Live deployment to `llm.sanhouse.kr`, provider calls, or production router data.
  - Legacy `255` option reading in `src/routing/jev-limits.ts` and persisted audit/trace compatibility.
- User-visible behavior and API or data contract:
  - Parsing sorts candidates stably by numeric priority only, never by model ID. Saving preserves every candidate's stored priority, including `c:0,a:0` and sparse ties, on unrelated edits, removals, and readback.
  - Adding a model to a ranked router appends it at `max + 1` (`0` when empty); only if that would exceed `8191` are existing distinct priority groups compacted to consecutive ranks before appending.
  - Explicitly moving an entry in a ranked router reindexes that router's entries to `0..n-1` and leaves every other router untouched. Moving entries in `weighted` or `latency` retains the existing group-preserving behavior.
  - Switching between `priority` and `jev` preserves tied/sparse priority groups; switching from a ranked mode to `weighted` or `latency` keeps flattening priorities to `0`.
  - Attempt details label an HTTP 404 as fallback-eligible unverified billing only when `errorClass === 'model-not-found'`, `disposition === 'failover'`, `diagnosticReason === 'non-openai-no-usage-404'`, `billingGuarantee === 'unverified'`, and content was not delivered. Verified direct OpenAI 404s and terminal/unknown 404s keep the generic Not Found label. Provider HTTP 422 uses its own invalid-request label. `possiblyBilled` continues to show the existing may-still-be-charged warning.
  - Budget and deadline banners remain available for an exhausted attempt budget or time budget even when the trace contains no following attempt, including for unverified 404 failover attempts.
  - Jev `invalid-request` is allowlisted, rendered with the sanitized EN/KO reason, and appends `(HTTP 400)` or `(HTTP 422)` only when the trace carries that numeric status; a missing status never invents `422` and raw upstream text never enters the DOM.
  - Historical shortlist labels are reason-only (`candidate cap`, `state cap`, `candidate and state caps`) because a shortlist count alone does not prove which historical or current limit was hit. Strategy help states the current `2–8` options, `160` chars/ID, `1,200` chars, `384` head-token, and `512` rendered-token limits.
- Permission, secret, usage, and audit effects:
  - No permission, secret, usage, or audit code changes. The trace fields already sanitized by `src/routing/routing-trace.ts` are only read and displayed; no raw provider messages are added. Possible billing remains visible for unverified 404s.

## Design

- Proposed flow and affected components:
  - Router parsing keeps server order within equal numeric priorities via the standard stable array sort. Serialization emits `entry.priority` unchanged for every strategy. Ranked add computes `max + 1`, compacting distinct priority groups only on `8191` overflow. Ranked move reindexes only the moved router; unranked move keeps assigning the target group. Existing strategy switch already preserves priority between ranked modes and flattens only ranked-to-unranked.
  - Playground attempt rendering reads the existing `diagnosticReason` and `billingGuarantee` fields from `PlaygroundTrace` attempts. The unverified 404 predicate is duplicated inline in `attemptReason` and `stopMessage` (two sites, below the four-use helper threshold). Provider 422 maps to a dedicated attempt reason. Jev details read `jev.httpStatus` and append it only for `invalid-request` with numeric `400` or `422`.
  - i18n adds the new suffix labels in both locales with matching placeholders; existing historical reason keys lose stale numbers and become reason-only; current strategy help carries the accurate Malkuth-2B bounds.
- Alternatives considered and reason for the choice:
  - Alphabetical ID tie-breaking in the panel was rejected because runtime planning uses `chatFallbackTier` before model ID and the panel cannot infer tier without duplicating planner logic; preserving stored order and priorities avoids changing runtime decisions on save.
  - Rewriting ranked priorities to array indexes on every save was rejected because it destroys intentional ties and mutates untouched routers.
  - Showing numeric limits in historical shortlist trace labels was rejected because persisted rows can come from either the legacy `255`/`32,768` limits or the current Malkuth-2B limits and a small fitting count does not prove which cap triggered.
  - A shared helper for the unverified 404 predicate was rejected under the owner rule of four: it has only two real call sites, so the predicate stays inline.
- Open decisions and dependencies:
  - None for this track. Contract, architecture, and backend behavior from PR `#1263` are already landed on the pinned base and are read-only here.
  - Links: PR `#1263`, `docs/plans/1249-jev-shortlist-nonbillable-404.md`, `contracts/self-service-models.md`, and `src/routing/routing-trace.ts` describe the upstream behavior and compare/reconcile tie handling.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Update `test/model-router-panel.test.ts` to assert stable priority order and preservation of `c:0,a:0` for both `priority` and `jev`, sparse ties across rename/removal/reload, ranked append/overflow, explicit drag reorder, and leaving another router intact. On the current code the ASCII tiebreak/flattening tests fail (`a,c` vs stored `c,a`; `a:0,c:1` on save).
  - Update `test/playground-panel.test.ts` for EN/KO non-OpenAI unverified 404 vs verified OpenAI vs terminal/unknown 404, provider 422 label, Jev `invalid-request` with `422`, `400`, and missing status (no invented `422`), budget/deadline banner with no following attempt, and new limit/label copy. Current code fails because the new labels/keys and trace fields do not exist.
- Additional success, denial, failure, and edge cases:
  - Both ranked strategies (`priority`, `jev`), weighted/latency group preservation, empty ranked append `0`, compact distinct groups on priority `8191` overflow, strategy switch `priority`/`jev` tie preservation and ranked-to-unranked flattening.
  - Verified OpenAI 404 (`billingGuarantee: 'verified-nonbillable'`, `possiblyBilled: false`) shows generic Not Found and no may-still-be-charged warning; terminal/unknown 404 stops without claiming fallback eligibility; missing `diagnosticReason`/`billingGuarantee` never claims eligibility.
  - Jev 400/422 status present vs absent, provider 422 distinct from Jev 422, unknown Jev reason still never leaks raw text.
- Smallest implementation expected to make the tests pass:
  - Stable priority-only sort, unchanged wire priority, ranked add/move handling, attempt/stop-message predicates, Jev allowlist/status rendering, i18n strings, and stale copy updates in the allowed files.
- Refactoring and full-check commands:
  - Red then green: `node --experimental-strip-types --test test/model-router-panel.test.ts test/playground-panel.test.ts test/management-i18n.test.ts`.
  - `npm run typecheck`, `npm run lint`, Biome on changed TS files, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and `npm run check`.

## Delivery

- Implementation steps:
  1. Record this plan.
  2. Add/update failing tests in the allowed test files and run them red.
  3. Implement the minimal router-panel, playground-panel, dashboard copy, and EN/KO i18n changes.
  4. Re-run targeted tests green, then full checks and verify the changed-file list stays inside the allowed write set.
  5. Commit with the required trailers, push with command-pinned `GH_TOKEN` for `sjungwon03`, open a non-draft PR to `main`, and report evidence without approving, merging, or deploying.
- Risks and rollback or recovery:
  - Panel changes affect only client-side parsing/serialization; existing saved routers with ties remain readable and untouched unless explicitly reordered. Rollback is a revert of the UI/trace commit; no migration or backend change exists.
  - Historical trace labels are reason-only so legacy `255`/`32,768` rows remain truthful. Existing `MAX_LEGACY_JEV_OPTIONS` readback is untouched.
- Verification evidence to include in the pull request:
  - Red and green targeted test outputs, typecheck/lint/Biome/plan/compatibility/diff checks, changed-file allowlist confirmation, exact head SHA, PR URL, and CI status.
