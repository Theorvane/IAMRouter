# Item 1957: account diversity, in-request deferral, bounded soft cooldown, and Playground deadlines

## Issue and problem

- Issue: item `1957` (owner decision `e24815`; live request `40701495` on `6b081bf5`).
- Problem and affected users: on saved priority `0..3` all bound to `freellmapi-10-nvidia`, attempts stayed on one account (`gemma-3-12b-it` 404 -> `gemma-3-4b-it` 404 -> `minimax-m3.1-flash` timeout -> `kimi-k3.1-pro` timeout = 14,908 ms of 15,595 ms) even though healthy accounts were available. Jev returned `HTTP 200` in 158 ms (2,751 -> 5 rows, rendered cap, top=0.2805, margin=0.0152, deterministic fallback). `model_health_state` and `model_health_probe_events` do not exist on LXC 125, so durable 24h health cooldowns are inactive and the local target breaker opens only on the third strike per target. Playground also remained at a 16s deadline / 17s guard while the NPM proxy read timeout is 60s.
- Current behavior and evidence: self-service priority/Jev planning freezes distinct saved priority values as separate stages, compact Jev shortlists the first few administrator-ordered rows, in-request retries can immediately re-hit the same failing account, and unavailable durable health leaves no short-lived local memory for complete non-usage 404s or attempt timeouts. Playground's 16s internal deadline is shorter than necessary for 7s attempts with fallback.

## Scope and expected behavior

- In scope:
  1. One stable O(n) round-robin account-diversity helper scoped to self-service `priority`/`jev` routes. Eligible rows are grouped by effective `fallbackTier` (verified/healthy tier separation and locally cooled `+8` sink preserved), sorted by saved priority then stable ID within a tier, and emitted in account rounds (`A1 A2 A3 B1 B2 C1 D1 -> A1 B1 C1 D1 A2 B2 A3`). Saved priority is within-account ordering; saved DB rows are never mutated. The helper applies before compact Jev packing (invalid base labels are skipped before occurrence counting) and before the final execution slice in `planRoute`. A valid Jev winner stays first, is removed from its group, and seeds its account occurrence at `1` inside that group. Weighted, latency, non-self-service/strict routes, and PR #1270 tie stability are unchanged.
  2. In-request account deferral in managed invocation using an optional owned-route group lookup by candidate id. Started, retryable, non-veto failures trigger deferral on one real attempt timeout or two consecutive non-usage HTTP 404 failures for the same account. Other accounts do not reset a streak; other sent outcomes on the same account reset it. Remaining rows of the deferred account move stably behind candidates of untried accounts, then other non-deferred peers, within the same flexible tier group; deferred rows stay as the tail when no alternative remains. Jev is never re-selected, attempts stay within `maxAttempts`, no skips are synthesized, and planned traces remain the original plan while actual attempt rows record real order.
  3. Bounded process-local soft cooldown of 1,024 insertion-ordered entries keyed by `digest([accountId, upstreamModelId]) -> {observedAt, until}` with no raw bodies, secrets, timers, or persistence. Only when durable health is not active (`!durableHealth`) and an attempt started, is retryable, and has no veto: complete non-usage HTTP 404 records 300s and a classified retryable attempt timeout records 30s. HTTP 429 remains exclusively the existing immediate target breaker. Deadline, client abort, local/pre-dispatch failure, probe, partial 2xx/429, and billing-ambiguous failures never learn. Entries refresh in insertion order, evict the oldest entry at capacity, expire lazily, and clear on observed valid HTTP 200, newer/equal DB `ok`/`manual_reset` reads (including read-only), and when durable DB health takes over. Soft entries never override DB or target-breaker blocks; on self-service priority/Jev routes only they add `+8` to `fallbackTier`, sinking cooled rows behind fresh peers while retaining cooled fallback.
  4. Playground total deadline `24_000` ms, derived response guard `25_000` ms (`deadline + 1_000`), and unchanged 7,000 ms per-attempt cap preserving lower model/route/ingress limits.
- Out of scope:
  - Changing Jev thresholds (`0.70` / `0.20`), `allowSemanticNonAnswerRetry=false`, the internal 125s socket timer, hard vetoes, public-only Jev labels, or leaking account/candidate IDs on the Jev wire.
  - Mutating saved router priorities in DB or inferring disposable ranks from consecutive integers; regrouping saved sequential priorities remains a separate owner-approved operation if wanted. No optional `model_health` SQL migration, scheduler, or UI/128-row trace display changes.
- User-visible behavior and API or data contract:
  - On flexible self-service priority/Jev routes, the first attempts spread across distinct healthy accounts immediately instead of exhausting one account's saved block. The regression case (saved `0..3` on `freellmapi-10-nvidia`, `4` routeway, `5` cohere) yields Jev five-row options and attempts 1..3 across nvidia, routeway, cohere.
  - Cooldown is process-local and non-persistent; missing durable health uses the bounded soft memory while durable DB health remains authoritative when present.
  - Playground expiry returns the existing structured 504 `playground_timeout`; 20s successful completions remain valid.
- Permission, secret, usage, and audit effects:
  - No IAM, limits, secret custody, usage, or audit relaxation. Account grouping uses local `providerId` only and never parses candidate IDs. Soft cooldown keys are digests only; no raw identifiers, bodies, prompts, or secrets are retained or logged. Existing hard vetoes and accounting remain intact.

## Design

- Proposed flow and affected components:
  - New shared `roundRobinByAccount` helper (O(n), stable) used by compact Jev shortlist packing in `src/routing/owned-strategy.ts` and by flexible self-service execution ordering in `src/routing/plan-route.ts`. `PlanRouteInput`/`OwnedRouteInput` carry an explicit `accountDiversity` flag set only by `self-service-runtime.ts` for `priority`/`jev` routes.
  - `owned-route.ts` passes the flag to both planning calls, exposes the full eligible pool to compact Jev for self-service diversity, and passes an optional candidate-group lookup (effective tier) into `invoke-jev-managed-route.ts`.
  - `invoke-jev-managed-route.ts` tracks per-request sent accounts, deferred accounts, and per-account consecutive non-usage 404 streaks, reorders only the pending flexible group tail on triggers, and preserves all veto/accounting paths.
  - `self-service-runtime.ts` adds the digest-keyed bounded soft cooldown store, learns only on started retryable non-veto 404/timeout failures when durable health is not active, reconciles/clears against 200 and DB `ok`/`manual_reset`, adds `+8` tier on flexible routes only, and propagates `requestStarted` to `DirectProviderFailure`. Playground constants become `24_000` and `25_000 = deadline + 1_000`.
  - `contracts/self-service-models.md` and `docs/acceptance.md` describe the new ordering/cooldown/deadline contract.
- Alternatives considered and reason for the choice:
  - Keeping saved sequential priorities as strict stages was rejected by owner decision `e24815`: it kept the live NVIDIA cluster intact until all four failed. Rewriting saved DB priorities was rejected because it mutates user configuration.
  - Using durable SQL as a prerequisite was rejected: LXC 125 lacks health tables and the owner chose process-local memory first; durable health stays authoritative when present.
  - Replacing target-breaker 429 handling was rejected: 429 remains exclusively the immediate existing breaker.
- Open decisions and dependencies:
  - Optional `model_health` SQL migration/scheduler remain off and separate.
  - If strict per-saved-priority stage pins are ever required again on self-service priority/Jev routes, an explicit opt-in would be needed; current saved sequential priority rows are not rewritten and are interpreted as within-account order per `e24815`.

## TDD plan

- First behavior-focused tests and expected red results:
  - Self-service/owned routing tests fail while saved `0..3` all on one account and 4/5 on other accounts still plan and shortlist the NVIDIA block first.
  - Managed/owned invocation tests fail because remaining rows of a timed-out or twice-404 account stay ahead of untried peers and planned trace follows the same frozen order.
  - Model-health runtime tests fail because absent durable health does not sink a locally cooled account/model by `+8`, does not clear on later 200/DB reset, and has no bounded 300s/30s memory.
  - Playground tests fail while the runtime deadline is 16s and the response guard is 17s; 24s failed requests and 25s guard expectations do not match.
- Additional success, denial, failure, and edge cases: multi-account 2,751-style fixture with duplicate leaves and no private IDs on the Jev wire; Jev winner seeding at count 1; invalid-base skip before counting; timeout vs two consecutive non-usage 404 vs resets vs hard vetoes; deferral tail when all peers deferred; planned vs actual trace; 300s/30s durations, `+8` sink, clock expiry, 1,024 capacity eviction, same upstream on distinct accounts isolated, failed DB write fallback, valid 200/DB ok/manual_reset clears including read-only, all-cooled fallback, and no learning from deadline/abort/partial 2xx/429/probe.
- Smallest implementation expected to make tests pass: shared helper, explicit diversity/deferral wiring, bounded soft memory, constant/deadline updates, and targeted docs.
- Refactoring and full-check commands: targeted Node test files, Biome on changed TS files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`.

## Delivery

- Implementation steps:
  1. Write this plan and add failing tests for diversity, deferral, soft cooldown, and Playground deadlines; record red failures.
  2. Implement shared round-robin helper and wire compact shortlist plus final planning with Jev winner seeding.
  3. Implement managed-route deferral and runtime started/veto propagation.
  4. Implement bounded soft cooldown store and runtime wiring, then Playground 24s/25s constants.
  5. Update contracts/acceptance, run full verification, commit with required trailers, push non-force with command-pinned `GH_TOKEN`, open a non-draft English PR to `main` referencing item 1957 and live req 40701495.
- Risks and rollback or recovery:
  - Interleaving can surface an account's secondary models earlier than the old cluster order; this is intentional per `e24815` and reversible without data migration.
  - In-request deferral only reorders pending admitted candidates and cannot exceed `maxAttempts`; rollback restores previous order. Soft cooldown is memory-only and disappears on restart; durable DB health stays authoritative.
  - Playground 24s allows more useful 7s attempts under the 60s proxy timeout; rollback restores 16s/17s constants.
- Verification evidence to include in the pull request: red/green test output, changed files, exact head SHA, checks and remaining risks (no live provider/Jev validation, no SQL migration/scheduler changes).


## Round 1 review fixes (review 6542655974)

- Deferred the runtime soft-cooldown observation until after failed-attempt usage capture and attempt audit both succeed, rechecking deadline and abort before committing; failed handoff never learns.
- Counted both proven no-usage 404 paths (non-usage fallback and verified-nonbillable model-missing) for in-request deferral and 300s soft cooldown while preserving billing guarantees and ambiguous-404 stops.
- Simplified compact Jev ordering to derive each label once, sort once, keep labels beside rows, iterate tier groups in insertion order, and kept the soft-cooldown lookup private.

## Round 2 review fix (review 6543059290)

- Added monotonic soft-cooldown observation/clear sequences with a bounded 1,024-entry clear-guard map and global eviction floor, so a delayed failed-attempt handoff cannot reinstate a cooldown after a newer valid 200 or DB `ok`/`manual_reset` clear, including after clear-map eviction.
- Added regressions holding usage insert and attempt audit open across a concurrent valid 200, confirming the following request routes to A immediately, plus direct epoch tests for 200/DB ok/manual_reset clears and clear-map eviction.

## Round 3 review fixes (review 6543295129)

- Reproduce delayed failed health writes across a valid 200, both orders of 404 and timeout across usage and audit waits (including clock ties), and stale DB snapshots following a newer clear.
- Capture failure time and sequence before health persistence. Commit only after successful handoffs, retaining the latest accepted failure or clear sequence in the bounded ordering map even after TTL expiry. Preserve the maximum DB clear timestamp so older reads cannot weaken it.

## Round 4 review fix (review 6543506153)

- Hold a successful runtime health write across a newer 404 or timeout whose write fails. Check routing immediately after release, just before expiry and at the exact 300s or 30s boundary, including tied clocks.
- Use the original observation order for durable acknowledgments. Treat a read of the same local runtime success as a repeat, preserving later cooldowns and clears while retaining independent DB resets and the bounded eviction floor.
