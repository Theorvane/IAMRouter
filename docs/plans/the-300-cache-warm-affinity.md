# THE-300 Lane E (Part 1): Guarded-session cache-warm affinity and final-order tie-break planner

## Issue and problem

- Issue: `THE-300` Lane E part 1 (owner directives `aaffb6c8`, `3823c76d`, 2027-01-01). Base: `origin/main` at `63b0800d050621c71b7286e4dcd59e7c9f303e8b`.
- Problem and affected users: the merged tenant-scoped `cacheWarm` store already supports explicit body session and Google cache handles, but guarded session affinity needs its own validated handle kind with freshness-bound routing identity and a final-order tie-break hint that cannot override router priority, stronger evidence, strategy winners, or account-diversity behavior. Part 1 delivers only the pure core planner/store contract; live gateway wiring is deferred until PR `#1330` merges.
- Current behavior and evidence: `src/routing/cache-affinity.ts` validates `session` and `google-cache` handle kinds; guarded handles and path/route revisions are not expressible. `src/routing/plan-route.ts` accepts no `preferredCandidateId`, so an eligible lexicographically later equal-best peer cannot lead priority or account-diversity planning at `maxAttempts: 1`.

## Scope and expected behavior

- In scope:
  - Exactly five touched files: `src/routing/cache-affinity.ts`, `src/routing/plan-route.ts`, `test/cache-affinity.test.ts`, `test/cache-warm-planner.test.ts` and this plan.
  - Extend the existing single `createCacheWarmStore` with validated handle kind `guarded-session`; reuse its single 4,096-entry, `300,000` ms idle-TTL LRU, HMAC keys/fingerprints, `invalidate`, `clear`, `size` and `inspect` API. No second store or wrapper module.
  - Guarded callers pass a collision-safe JSON tuple `[orgId, routerId]` as `tenantId`, auth-derived `principalId`, and an opaque digest handle. Guarded scopes bind candidate ID, origin, account, upstream model, provider kind, typed `credentialRevision`/`accountRevision`, and optional typed `pathRevision`/`routeRevision`; missing/non-fresh binding revisions are rejected with the fixed non-leaking validation error.
  - Guarded lookups are non-refreshing peeks (`lookup` never extends idle TTL or LRU recency, including `{ refresh: false }`); sliding refresh occurs only on explicit confirmed-success `record`. Exact idle boundary: `299,999` ms = warm hit, `300,000` ms = cold miss. Failure/rotation/replacement invalidation, capacity eviction and clear remove entries as before.
  - `PlanRouteInput.preferredCandidateId` is an optional final-order tie-break for priority and Jev priority fallback when no valid Jev winner is active. Ordinary stage ordering stably moves the preferred eligible peer to the head of its own contiguous equal-evidence tied group (including exact `selectionRank` presence) before `maxAttempts` trimming; account-diversity ordering seeds the existing `roundRobinByAccount` round-robin with the preferred candidate and its consumed account count (e.g. same-account siblings `A2, A1, B1` with preferred `A2` -> `A2, B1, A1`) only when the preferred row belongs to that tier's exact contiguous equal leading group, rather than splicing after round-robin.
  - `preferredCandidateId` never overrides weighted/latency ordering, explicit strategy/Jev winners, lower stage/priority, worse `fallbackTier`, `selectionRank`, `cacheWarm`, blocked/disabled/denied/capability/quota/unhealthy candidates, and is never attached to candidate rows or echoed in plan results. Omitting it or passing a non-matching eligible peer is byte-equivalent to previous ordering.
- Out of scope:
  - No changes to `owned-route.ts`, `self-service-runtime.ts`, `postgres-owned-chat-handler.ts`, `src/gateway/*`, `src/management/*`, `contracts/*`, `migrations/*`, `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`, or `test/jev-selection-calibration.test.ts`.
  - Zero DDL/migrations, zero live DB/network provider calls, zero secrets reads, zero LXC 125 access, zero deploy/migration/flag changes, and zero management bundle delta.
- User-visible behavior and API or data contract:
  - Pure library only: no live runtime behavior changes because `preferredCandidateId` is omitted by existing callers. Existing `session` and `google-cache` handle behavior and HMAC fingerprints remain unchanged.
  - Store inspection exposes only opaque HMAC hex keys/fingerprints, timestamps and fixed validation errors; raw handles, org/router tuples, principals, origins, accounts, models, providers and revisions never enter entries, errors or plan results.
- Permission, secret, usage, and audit effects: no new authority, endpoint, quota, reservation, billing or audit semantics. Guarded affinity is a pure tie-break hint for already-eligible candidates and never stores or derives identity from provider secrets or prompt text.

## Design

- Proposed flow and affected components:
  - `src/routing/cache-affinity.ts`: add `'guarded-session'` to `CacheWarmHandleKind`, require non-empty tenant/principal/handle and fresh non-empty candidate/provider/origin/account/model plus non-null typed credential/account revisions for guarded scopes, validate optional path/route revisions only for guarded fingerprints, and make guarded `lookup` always a non-refreshing peek while `record` slides expiry. Preserve existing kind validation, lookup refresh default, and fingerprint shape for `session`/`google-cache`.
  - `src/routing/plan-route.ts`: split comparator rank from ASCII ID, keep the no-hint comparator intact, add `sameCandidateEvidence` requiring stage, fallbackTier, exact `selectionRank` presence/value and cacheWarm equality, add `promotePreferredPeer` for contiguous equal-evidence stage groups, add optional tier-local `seed` to `diversifyExecutionOrder` calling `roundRobinByAccount` with `startCounts` provider count `1` only after deciding one seed from the exact contiguous equal leading group, and gate all use of `preferredCandidateId` on priority/Jev-priority-fallback with no active valid Jev winner.
  - Tests: `test/cache-affinity.test.ts` adds guarded validation, namespace/revision isolation, non-refreshing peeks, exact TTL boundaries, rotation/invalidation/eviction/clear and privacy checks; `test/cache-warm-planner.test.ts` adds ordinary, account-diversity, stronger-evidence/boundary/eligibility/exclusion and no-leakage planner checks.
- Alternatives considered and reason for the choice:
  - A second LRU or `cache-warm-affinity.ts` wrapper was rejected to avoid divergent bounds/privacy behavior; guarded-session extends the one store.
  - Splicing preferred after account round-robin was rejected because it breaks the consumed account count; seeding `roundRobinByAccount` preserves the existing diversity semantics.
  - Promoting preferred across rank/tier/stage boundaries or into weighted/latency/Jev-winner paths was rejected because it would override stronger router evidence.
- Deferred Part 2 integration (after PR `#1330` merges):
  - `src/routing/owned-route.ts`: propagate a validated preferred candidate hint only into priority/Jev-priority-fallback planning without adding digests to candidate rows.
  - `src/gateway/self-service-runtime.ts`: capture explicit body `session_id` / explicit Google reference handles first as today, use the existing store with `guarded-session` for guarded session hints, record only after confirmed success and reservation reconciliation, invalidate on failure/skip/delete/expiry, and never feed header-derived warmth into Jev evidence.
  - `postgres-owned-chat-handler.ts`: PG rows with `credentialRevision: null` must resolve a trusted revision (or suppress guarded hits) until freshness can be established; never fall back to guessing identity from secrets or prompt text.
  - Preserve explicit body session and Google cache reference precedence and existing Jev candidate/evidence boundaries; header warmth must remain stripped from managed/owned requests and never become Jev evidence.
- Links: [cache-warm affinity contract](../../contracts/cache-warm-affinity.md), [THE-290 cacheWarm plan](1302-cache-warm-lru.md). Shared product docs are intentionally untouched in Part 1.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Added the guarded-session cases and `test/cache-warm-planner.test.ts` before production edits. Focused RED run: 23 tests total, 14 pass, 9 fail — all five new guarded-session store tests failed on the unsupported handle kind, and ordinary priority promotion, account-diversity seeding, Jev priority fallback and digest-leakage planner tests failed because `preferredCandidateId` was ignored/unrepresentable.
- Additional success, denial, failure, and edge cases:
  - Guarded validation rejects missing tenant/principal/handle, empty candidate/provider/origin/account/model, null/missing/empty credential/account revisions and malformed path/route revisions; validates optional omission.
  - Org/router tuple, principal, handle, origin, account, model, provider, typed revisions, path/route revisions and handle-kind isolation; non-refreshing peek/default lookup and `{ refresh: false }`; `299,999` ms hit vs `300,000` ms cold; confirmed-success sliding `record`; rotation replacement, fingerprint mismatch invalidation, handle invalidation, 4,096-entry cap and clear; no raw canary leakage in store inspection or errors.
  - Planner ordinary equal-rank promotion and tied-group scoping; account-diversity seeding with preserved consumed count; non-matching/omitted byte-equivalence; preservation of selectionRank/cacheWarm, fallbackTier, stage, weighted, latency and Jev winners; Jev priority fallback; disabled/capability/quota/healthy/unauthorized/cooldown exclusions; no digest attachment or plan-result leakage.
- Smallest implementation expected to make the tests pass: guarded handle validation/fingerprint/peek behavior in the existing store plus rank-aware preferred tie-break helpers in `planRoute`.
- Commands: focused `node --experimental-strip-types --test --test-concurrency=1 test/cache-affinity.test.ts test/cache-warm-planner.test.ts test/phase1-routing-planner.test.ts`, scoped `npx biome check`, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`; full `npm run check` is left to GitHub's four-shard CI.

## Delivery

- Implementation steps:
  1. Create the isolated checkout and branch `feat/the-300-cache-warm-planner` from `63b0800d050621c71b7286e4dcd59e7c9f303e8b`.
  2. Add RED tests and record the 9-failure run.
  3. Extend `cache-affinity.ts` and `plan-route.ts` within the five-file boundary, then confirm GREEN focused tests.
  4. Run serial static/planning/compatibility checks, commit with DCO and `Assisted-by: opencode (commandcode/deepseek/deepseek-v4.1-flash)`, push non-force, and open a draft PR against `main` referencing `THE-300` Lane E part 1.
- Risks and rollback or recovery: process-local guarded entries fail closed on restart and are bounded by idle TTL/LRU; rollback is reverting the pure-core diff with no migration, persisted data, deploy or runtime rollback required. Part 2 integration remains blocked on PR `#1330` to avoid overlap.
- Verification evidence to include in the pull request: red/green focused test counts, exact changed files, scoped Biome/typecheck/lint/planning/compatibility/diff-check results, zero DDL/gateway/deploy delta, exact `head.sha` and draft PR URL.

## Verification record

- Initial RED (after isolated `npm ci`, before production edits): focused `node --experimental-strip-types --test --test-concurrency=1 test/cache-affinity.test.ts test/cache-warm-planner.test.ts` -> 23 tests, 14 pass, 9 fail (5 guarded-session store tests + ordinary promotion, account-diversity seeding, Jev priority fallback and leakage planner tests).
- Focused GREEN: `node --experimental-strip-types --test --test-concurrency=1 test/cache-affinity.test.ts test/cache-warm-planner.test.ts` -> 23/23 pass. Including existing planner suite: `test/cache-affinity.test.ts test/cache-warm-planner.test.ts test/phase1-routing-planner.test.ts` -> 39/39 pass.
- Static/planning checks: scoped `npx biome check src/routing/cache-affinity.ts src/routing/plan-route.ts test/cache-affinity.test.ts test/cache-warm-planner.test.ts` passed; `npm run typecheck` passed; `npm run lint` exited 0 with existing repository warnings only and none in touched files; `python3 scripts/check.py` passed planning docs/links/contracts/fixture secret scan; `npm run compatibility:check` passed all six pinned OpenRouter schema checks; `git diff --check` passed. Full `npm run check` was left to GitHub's four-shard CI per coordinator instruction.

## Round 1 review fix (6583606090)

- P2: restricted preferred promotion to contiguous equal-evidence peers with exact `selectionRank` presence/value equality and decided the account-diversity seed once before a single round-robin pass only when the preferred row belongs to the tier's contiguous equal leading group; the no-hint comparator is unchanged.
- RED: targeted new three-row regression `preferredCandidateId cannot jump over unranked peers when selectionRank is partially present` failed 0 pass / 1 fail on prior head `b02a170d` (preferred `z` jumped over unranked `a` and rank-0 `b`, dropping `b` at `maxAttempts: 2`).
- GREEN: targeted regression 1/1 pass; focused `test/cache-affinity.test.ts test/cache-warm-planner.test.ts` 24/24 pass (16 cache-affinity, 8 cache-warm-planner); combined `test/cache-affinity.test.ts test/cache-warm-planner.test.ts test/phase1-routing-planner.test.ts` 40/40 pass (16 phase1).
- Round 1 static/planning checks: scoped `npx biome check src/routing/plan-route.ts test/cache-warm-planner.test.ts` passed; `npm run typecheck` passed; `npm run lint` exited 0 with baseline warnings only; `python3 scripts/check.py` passed; `npm run compatibility:check` passed six of six; `git diff --check` passed. Full `npm run check` remains with GitHub four-shard CI.

## Lane E Part 2: guarded-session gateway cache-warm affinity integration

- Base: exact fresh `origin/main` at `2026c9c4a192cbd166442fbb8a90d7788d238b3b`, containing PR `#1330` (`84bf09be`) and PR `#1333` (`2026c9c4`). Branch: `feat/the-300-cache-warm-gateway`; isolated checkout `/Users/jungwon/iamrouter-lane-e-part2`.
- Scope: five code/test files plus this plan: `src/routing/owned-route.ts`, `src/gateway/self-service-runtime.ts`, `src/gateway/postgres-owned-chat-handler.ts`, `test/cache-warm-affinity.test.ts`, `test/owned-routing.test.ts`. Zero DDL/migrations, zero live DB/network calls, zero deploy/live flag/default-on activation, and zero `/management.js` delta.
- Runtime wiring:
  - Reuses the existing single `createCacheWarmStore` per runtime (`4,096` entries, `300,000` ms idle TTL, `guarded-session` handle kind) with tenant partition `JSON.stringify([orgId, routerId])`, auth `principalId`, and only the screened `guard.sessionDigest` after successful screening. Raw headers are never parsed again.
  - Explicit body `session_id` and Google cache reference handles keep precedence; guarded affinity is considered only when neither explicit handle exists. Guarded bindings include candidate ID, origin, account, upstream model, provider, typed credential/account revisions, path revision (`basePath` or provider path), and route revision (resolved route fingerprint or owned snapshot version). Keyless accounts use the trusted account timestamp only where the guardrail binding does; missing/non-fresh revisions suppress the guarded scope instead of fabricating one.
  - `postgres-owned-chat-handler.ts` resolves a trusted `credentialRevision` from the guardrail port's `bindingDetails` callback and suppresses guarded affinity when it is absent/null instead of keeping `credentialRevision: null`. Account revision binds the owned snapshot revision; path/route revisions bind the provider path and owned snapshot version.
  - Guarded lookup is a read-only `lookup(scope, { refresh: false })` only after eligibility and quota-known checks. It is intentionally kept out of `cacheWarm` selection evidence, Jev option/compact v3 state, strategy metadata, user candidate rows, audit, traces, metrics, wire bodies and errors. Only the matching `preferredCandidateId` hint reaches the final `planRoute(...)` (and the non-plan fallback before slicing) after admitted filtering.
  - `owned-route.ts` only forwards the matching `preferredCandidateId` for priority or Jev priority fallback when no explicit strategy result or valid Jev winner applies; weighted, latency and explicit strategy pins skip it. Preplan, `administratorOrder`, Jev options, `#1282` deferral, unique attempts, probe/circuit state and locked quota checks remain intact.
  - Equal-evidence self-service rows can receive different ordinal `selectionRank` values solely from the ASCII ID tie; to keep that ordinal evidence metadata for strategies while preventing it from making guarded affinity inert, `owned-route.ts` accepts an internal planning-only `planningSelectionRank` equal-evidence group rank from the runtime. Exposed strategy selection ranks keep their existing ordinal values and ASCII ordering.
  - Recording occurs only after usage, audit, guard settlement and reservation reconciliation succeed, including final owned stream success. Peek never refreshes; denial, abort, timeout, partial stream, failed accounting/reconciliation, uncertain send and failure clear the handle binding; rotation/binding change invalidates on fingerprint mismatch; completed fallback replaces the former winner.
- TDD and verification:
  - Baseline RED before production edits (`node --experimental-strip-types --test --test-concurrency=1 test/cache-warm-affinity.test.ts test/owned-routing.test.ts`): 41 tests, 30 pass, 11 fail (guarded self-service hit/miss, isolation, rank/selection evidence, failure/timeout/reconciliation no-refresh/no-record, fallback replacement/account-diversity seeding, zero-leak assertion, Postgres-owned trusted/null revision and stream/partial-stream cases, plus owned-route final-order/admission-filter/non-plan/weighted/latency/Jev-winner assertions).
  - Focused GREEN: 41/41 pass (`test/cache-warm-affinity.test.ts test/owned-routing.test.ts`).
  - Adjacent suites: `test/cache-affinity.test.ts test/cache-warm-planner.test.ts test/guardrail-egress.test.ts` -> 81/81 pass; `test/jev-selection-runtime.test.ts` -> 69/69 pass.
  - Static/planning checks: scoped Biome check, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`; full `npm run check` is left to GitHub four-shard CI.
- Evidence and remaining follow-up:
  - No live deploy, migration rollout, live flag or default-on activation was performed. `sessionAffinityEnabled` router opt-in remains default `false`; Jev thresholds remain `0.70/0.20`; no `/management.js` bytes changed; no provider secret or prompt text is read or used for identity.
  - Remaining: open draft PR against `main` referencing `Refs #1322` for review/CI; mark-ready/approval/merge are explicitly out of scope.
