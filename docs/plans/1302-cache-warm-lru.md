# Tenant-scoped bounded `cacheWarm` LRU and same-tier tie-breaking (THE-290 PR 3)

## Issue and problem

- Issue: [#1302](https://github.com/Theorvane/IAMRouter/issues/1302), Linear `THE-290` PR 3, Orca item 2018 (`e25931`, `e26700`).
- Problem and affected users: repeated chat turns from the same explicit client session can
  drift to a different equal-priority destination on every request, losing provider prompt
  cache warmth. Owners require a process-local bounded affinity hint that never crosses
  tenant/principal/account/origin/model boundaries, never stores raw session IDs or message
  contents, and never overrides router priority, tier, explicit pins, IAM, health, quota or
  capability gates.
- Current behavior and evidence: `planRoute`/`owned-strategy` order equal-priority candidates
  deterministically by `fallbackTier` then ASCII ID; no `cacheWarm` signal exists in the
  candidate evaluation path or Jev option evidence. `self-service-runtime.ts` validates an
  explicit `session_id` before secrets but native direct transports reject it, and explicit
  Google cache handles live only in a separate ownership map. There is no bounded warm LRU.

## Scope and expected behavior

- In scope:
  - New pure process-local `src/routing/cache-affinity.ts` store: maximum `4,096` entries,
    5-minute (`300,000` ms) idle TTL with injectable `now`, true LRU eviction, sliding refresh
    on hit, expired entries treated as cold and removed, and HMAC-SHA256 keys/fingerprints
    using a per-instance `crypto.randomBytes(32)` secret (optional injected test secret).
  - Key/fingerprint binding covers tenant + principal + explicit opaque handle + candidate
    identity, with origin/account/model/provider/credential-revision fingerprinting. Only
    opaque hex digests, timestamps and minimal fingerprints are stored.
  - Explicit opaque-handle eligibility only: explicit validated body `session_id` (existing
    `snapshotSessionId` bounds) or an explicit validated `google_cache` reference handle.
    Absent handles perform zero LRU reads/writes and leave `cacheWarm` undefined. Header-only
    `X-Session-Id` remains stripped for managed/owned requests as in #470; no prefix/body
    hashing or implicit heuristics are added.
  - Optional `cacheWarm?: boolean` on `PlannedCandidate`, `OwnedCandidate`,
    `StrategyCandidate` and `JevOptionEvidence`; self-service runtime populates the warm
    candidate before Jev metadata/evidence construction.
  - Same-tier / equal-priority tie-break only in `planRoute`, `administratorOrder` and compact
    Jev ordering: `priority`/`stage` then `fallbackTier` then `cacheWarm` then ASCII ID; a
    valid Jev winner or custom strategy pin still leads.
  - Suppression for disabled, capability-mismatched, quota-ineligible, unhealthy/cooldown or
    compatibility-skipped candidates. Invalidation on upstream failure, cooldown/quota skip,
    binding fingerprint mismatch (model/account/origin/provider/credential change), explicit
    Google cache delete/expiry and TTL expiry.
  - Concise contract/plan/PRD/architecture/acceptance/compatibility updates and offline
    unit/security/runtime tests.
- Out of scope:
  - DB migrations (`migrations/001..022` untouched), durable/tables storage, cross-replica
    sharing, reservation/quota/billing/pricing changes, retired `openrouter` execution,
    management UI, router opt-in persistence, and implicit prefix/body hash affinity.
  - Client-held session memory (PR 4) and full THE-289 wiring/renderer ownership (Issue #1298).
- User-visible behavior and API or data contract:
  - Existing requests without an explicit handle are unchanged. An explicit validated body
    `session_id` on a self-service owned route is consumed locally as an opaque cache-warm
    handle and stripped before compatibility checks/upstream serialization; it is never
    forwarded upstream, stored raw, logged, audited, traced or returned in errors.
  - When an eligible candidate succeeds under the handle, a warm entry is recorded; equal
    priority/tier subsequent requests prefer that candidate until failure, change, delete or
    five-minute idle expiry. Capacity eviction uses least-recently-accessed order.
- Permission, secret, usage, and audit effects: no new authority, endpoint or accounting
  semantics. Existing IAM/Deny, health, quota, reservation, capability precheck and audit gates
  run before dispatch and are never widened; cacheWarm only reorders already-eligible equal
  priority/tier candidates. The process-local HMAC secret is never persisted or exposed, and
  no raw handle/prompt/credential enters the store, errors or traces.

## Design

- Proposed flow and affected components:
  - `src/routing/cache-affinity.ts`: `createCacheWarmStore({ now?, secret? })` with
    `lookup(scope)` (HMAC key + fingerprint match, sliding expiry refresh, LRU touch),
    `record(scope)` (replace same-handle entry, prune expired, enforce 4096 cap),
    `invalidate(scope)` (remove all entries for a tenant/principal/handle), `clear()`, `size`,
    `inspect()`, plus `cacheWarmPreferred(candidate)` eligibility guard and constants.
  - `src/routing/plan-route.ts` and `src/routing/owned-strategy.ts`: optional `cacheWarm` on
    candidate types/metadata and tie-break after priority and fallbackTier before ID.
    `src/routing/owned-route.ts` propagates `cacheWarm` from `OwnedCandidate` into planned
    metadata/Jev strategy candidates. `src/routing/jev-request-state.ts` adds optional
    `cacheWarm?: boolean` to `JevOptionEvidence` for Issue #1298 to render.
  - `src/gateway/self-service-runtime.ts`: one store per runtime instance; captures explicit
    handle (`request.session_id` or explicit Google cache reference handle), strips local
    session identifier before upstream compatibility/dispatch, computes per-candidate warm
    flags only for currently eligible candidates using account origin/credential revision and
    model identity, passes flags into owned candidates and Jev evidence, records on invoked
    success and invalidates on non-success, skip/failure, cache delete/expiry and changed
    fingerprints.
  - `src/gateway/self-service-models.ts`: exposes existing `credential_updated_at_ms` as
    `credentialUpdatedAtMs` from account read so rotation changes the warm fingerprint without
    resolving/retaining provider secrets.
  - `contracts/cache-warm-affinity.md` and docs plan/PRD/architecture/acceptance/compatibility
    notes record bounds, isolation, eligibility, tie-break and privacy boundaries.
- Alternatives considered and reason for the choice: global/module-level store would leak across
  runtime instances/tests and tenants; raw session keys would retain identifiers; unbounded
  Map/naive FIFO would not meet memory or true-LRU requirements; storing prompt hashes would
  leak cross-user traffic and is forbidden by the explicit-handle requirement; overriding
  priority/tier/Jev winner would violate existing guardrail and #1298 semantics; durable SQL
  storage would require a migration and is out of scope.
- Open decisions and dependencies: Issue #1298 (`THE-289` PR 2) will render `cacheWarm` in the
  compact Jev state and may add the same optional evidence field; this PR keeps the
  `self-service-runtime.ts` and `invoke-jev-managed-route.ts` overlap minimal (no change to
  `invoke-jev-managed-route.ts`). Router-scoped `sessionAffinityEnabled` persistence remains
  Lane D/E follow-up; this PR requires an explicit request handle as the opt-in.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where
  relevant: [contract](../contracts/cache-warm-affinity.md),
  `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`,
  `docs/openrouter-compatibility.md`, `contracts/continuity-prefix-cache.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/cache-affinity.test.ts` and `test/cache-warm-affinity.test.ts` before production
    code; initial focused run fails because `src/routing/cache-affinity.ts` does not exist and
    candidate paths do not honor `cacheWarm`.
- Additional success, denial, failure, and edge cases:
  - Cross-tenant/principal/handle isolation (identical handle string never shares a hit);
    origin/account/model/provider/credential-revision fingerprint mismatch invalidates;
    independent store secrets differ by default while injected test secret is deterministic.
  - Exact 5-minute idle expiry, sliding refresh on hit, true LRU eviction at 4,096 entries,
    expired cleanup, explicit invalidate/clear, bounded `size`, privacy inspection showing
    opaque keys/fingerprints only and no raw handle/session/prompt.
  - Equal-priority/same-tier warm preference vs preservation of higher priority, better
    fallbackTier, Jev selected winner, custom strategy pin, disabled/capability/quota/health
    exclusions; Jev metadata/evidence exposes `cacheWarm` only for warm eligible candidates.
  - Runtime: absent handle performs zero warm writes/ranking change; explicit body `session_id`
    warms same-tier winner without upstream forwarding or audit/trace/session leakage; cross
    principal same handle isolated; tenant/store unit isolation; sliding expiry; priority and
    tier preservation; cooldown, quota shortage, disabled model and tools capability mismatch
    suppression/fallback; upstream 4xx/5xx/network/timeout invalidation; credential rotation
    invalidation; explicit Google cache reference delete/expiry invalidation; no raw session
    or prompt in store/errors/logs/traces.
- Smallest implementation expected to make the tests pass: bounded HMAC LRU module, optional
  `cacheWarm` fields and comparator tie-break, minimal self-service runtime wiring and
  `credentialUpdatedAtMs` account read projection, docs/contracts.
- Refactoring and full-check commands: focused
  `node --experimental-strip-types --test test/cache-affinity.test.ts test/cache-warm-affinity.test.ts`
  plus affected routing/self-service/continuity/session suites, then `npm run typecheck`,
  `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`
  and full `npm run check` when feasible.

## Delivery

- Implementation steps: write plan and red tests, implement store and tie-break propagation,
  wire minimal runtime eligibility/recording/invalidation, update docs/contracts, run focused
  and full checks, push `feat/1302-cache-warm-lru`, open PR against `main` with `Fixes #1302`
  and `THE-290` coordination notes.
- Risks and rollback or recovery: process-local affinity is intentionally lost on restart and
  bounded by TTL/LRU; reverting removes only in-memory behavior and optional ranking tie-break,
  with no data migration or stored rows to recover. Runtime duplicate fallback remains
  governed by existing IAM/health/quota/reservation controls; no billing or provider cache
  lifecycle changes are introduced.
- Verification evidence to include in the pull request: red/green focused test output,
  changed files, local test counts, typecheck/lint/planning/compatibility/diff-hygiene
  results, coordination note vs Issue #1298, exact head SHA, PR URL and live CI run URLs.

## Verification record

- Initial red: `node --experimental-strip-types --test test/cache-affinity.test.ts test/cache-warm-affinity.test.ts` failed because `src/routing/cache-affinity.ts` was absent (`ERR_MODULE_NOT_FOUND`) and explicit body `session_id` owned requests returned `400 invalid_request` instead of warming/selecting the same-tier warm candidate (16 tests: 1 file fail, 5 runtime fails, 1 cold-behavior pass).
- Focused green: the new 16-test suite passed (`test/cache-affinity.test.ts` 10/10, `test/cache-warm-affinity.test.ts` 6/6), covering cross-tenant/principal isolation, HMAC secret/key/fingerprint privacy, five-minute sliding TTL, 4,096-entry true LRU eviction, invalidation/delete/clear, equal-priority/tier tie-break vs priority/tier/Jev/pin preservation, suppression on cooldown/quota/disabled/capability mismatch, upstream failure/credential-rotation invalidation, and no raw session/prompt leakage in store/errors/traces/audit/upstream bodies.
- Existing routing/continuity/session regression group: 142/142 passed (`cache-affinity`, `cache-warm-affinity`, `continuity-prefix-cache`, `self-service-continuity-cache`, `owned-routing`, `jev-managed-routing`, `jev-request-state`, `phase1-routing-planner`, `session-identifiers`).
- Broader self-service/routing group: 462/466 passed (2 optional skips) with one load-sensitive `self-service-discovery.test.ts` timeout mismatch that passed 21/21 in isolation; second broad owned/session/catalog group passed 329/353 (24 optional skips, 0 failures).
- Static/offline checks: `npm run typecheck` passed; `npm run lint` exited 0 with existing baseline warnings/infos; `python3 scripts/check.py` passed planning/link/contract/secret scan; `npm run compatibility:check` passed all six pinned OpenRouter schema checks; `git diff --check` passed.
- No migrations or billing/quota/reservation/pricing/retired-`openrouter` files were changed. Full hosted CI is reported by the PR; local full `npm run check` was not claimed green due known load-sensitive PostgreSQL/timing suite behavior.

## Round 1 review 6558449817 hardening

- Merged `origin/main` at `39c944394da9e58a18ec4d12952825696459bedf` (PR #1300 Option A strict chat gate and modality cleanup) with merge commit, preserving all main changes and PR #1303 changes. The only conflict was `src/gateway/self-service-models.ts` `requireAccount` SELECT: kept main's multiline `credential_updated_at_ms::text` projection plus main's account-scope/classification updates, and retained the PR #1303 additive `updated_at_ms::text` projection used for warm binding revision.
- P2 quota-exhausted warm slot: added a read-only pre-ranking quota check per warm-hinted account (same unsafe/unknown/unmeasurable fail-closed suppression as admission), kept atomic `beforeAttempt` quota admission authoritative, and used non-refreshing `lookup(..., { refresh: false })` peeks so suppressed hits do not extend TTL/LRU. Red: quota-exhausted warm B with `maxAttempts: 1` returned `502` because B consumed the sole slot; green: A is reached without contacting B.
- P2 failed-request affinity retention: removed lookup-time sliding refresh; warm recording now happens only after the invocation succeeds and reservation reconciliation completes in `finally`. Concurrency denial and all pre-invocation/handle-known failure paths invalidate the handle scope, and thrown errors/unsuccessful exits invalidate from `finally` without extending affinity. Red: pre-invocation deadline next tie selected warm B and concurrency-denial next tie selected warm B; green: both start cold on model A.
- P3 Google handle-kind/pruning: added `handleKind` (`session` vs `google-cache`) to the HMAC handle-key binding, added non-refreshing lookup option, and invalidated the `google-cache` handle-kind using stored principal/name on expired scope pruning, capacity eviction, overwrite and explicit deletion (404/410 and success paths). Updated the fake-clock regression to cover identical strings across reference creation/reference, body-session warming, explicit deletion, and expiry pruning triggered by another creation. Red: shared key leaked Google reference warm B into same-string body session; green: bindings stay distinct through deletion and pruning.
- Round 1 tests now 21/21 focused green (10 unit/store + 11 runtime) with typecheck, lint, planning check, compatibility checks and diff hygiene verified before push.

## Round 2 review 6561445732

- Warm B, fail the compatibility account read, and assert that the original error escapes and the next tie selects A. Invalidate the known handle at the failed read before any active slot or reservation is acquired.
- Warm a session and Google reference with the same name. Reject the combined request after Google expiry, then recreate the name within five minutes and check cold ordering. Invalidate the stored owner's Google binding before deleting its scope and retain separate failed-session cleanup.
- Red and green evidence from `test/cache-warm-affinity.test.ts`: the account error propagated but the next tie chose `model-b`, and the recreated reference selected `gem-z`. After cleanup the ties chose `model-a` and `gem-c` respectively. The expired request made no upstream call.
