# Issue 1322 / THE-300 Lane C1: Transaction-scoped guardrail egress admission adapter

## Issue and problem

- Issue: `#1322` / `THE-300` Lane C1 (owner decisions `e26080`, 2026-12-30). Base: `origin/main` at `0562d932af907f8b1e92cef0135bbc3b72f66194`.
- Problem and affected users: Lane A defines scoped guardrail policy and fail-closed ZDR retention evidence, and Lane B defines the shared UTC calendar budget ledger, hard stops and deduplicated alert events. There is no shared gateway admission adapter that composes those pure modules inside one caller-owned transaction before any provider or Jev egress. Without a disjoint adapter, later gateway wiring would have to reimplement policy intersection, ZDR fail-closed checks, Jev/cache gates, budget reservation and post-commit alert handoff in several runtimes.
- Current behavior and evidence: `src/policy/guardrail-policy.ts` evaluates scoped allow/deny policy and explicit nullable caps; `src/policy/retention-evidence.ts` evaluates dated administrator-reviewed ZDR evidence, Jev and stored-cache restrictions; `src/usage/guardrail-budgets.ts` and `src/usage/guardrail-alerts.ts` reserve, settle and alert on shared calendar budgets. No adapter exists yet, and no runtime or migration is wired to guardrail enforcement. Issue `#1322` explicitly splits C1 (disjoint adapter and contract) from C2 (runtime integration after PR 3A and PR 3B).

## Scope and expected behavior

- In scope:
  - Exactly four new files and zero edits to existing repository files: `src/gateway/guardrail-egress.ts`, `test/guardrail-egress.test.ts`, `contracts/guardrail-egress.md` and this plan.
  - Reuse Lane A's `GuardrailScope`, `GuardrailContext`, `GuardrailDestination`, `GuardrailPolicyResult`, `RetentionTarget`, `RetentionAttestation`, `RetentionEligibility`, `StoredCacheDecision`, `isJevAllowedUnderZdr`, `isStoredCacheOperationAllowedUnderZdr` and Lane B's `GuardrailBudgetLedger`, `ReserveBudgetsResult`, `ReservationTransitionResult`, alert event types and `validateBudgetAlertEvent`. No parallel policy, evidence or ledger model.
  - Evaluate scoped guardrail policy intersection across `org`, `principal`, `key`, `router` and `provider_account` with deny union, per exact candidate destination/account.
  - Enforce strict opt-in ZDR fail-closed semantics: `requireZdr` ORs across applicable `org`, `principal`, `key`, `router`, `provider_account` (for that account only) and request locks. Missing, mismatched, expired, not-yet-valid, revoked, conflicting, unreadable or non-strict evidence excludes the candidate and never relaxes under strict ZDR. An empty eligible set returns denial with HTTP `403`; a required policy or evidence store that is unavailable (throw or missing required store) returns HTTP `503`.
  - Explicitly gate Jev Choice, judge and live preview under strict ZDR: unverified Jev is skipped (even with `sharePrompt: false`) in deterministic candidate order to the next compliant fallback. Explicitly reject `google_cache` and `cached_content` stored-cache directives under strict ZDR using Lane A's stored-cache decision, surfacing `zdr_stored_cache_forbidden` for create/reference, `invalid_cache_operation` for malformed directives and `cleanup_delete_only` only as a denied cleanup flag that is never admitted as inference egress.
  - Execute Lane B budget reservation inside the caller-supplied transaction boundary using the caller's transaction-scoped ledger. Resolve applicable scope caps from Lane A's matched policy scopes and effective threshold; Lane B retains deterministic sorted lock ordering and all-or-nothing atomic denial.
  - Return structured admitted hold handles with commit alert handoff, authoritative settlement or mark-unknown settlement, and rollback/release semantics. A `100%` hard stop or reservation conflict returns denial with no hold. Alert handoff events are validated, deduplicated by `dedupKey`, restricted to newly inserted events (`insertedAlertKeys`) and never replayed, and emitted to an optional sink only after explicit commit or the caller's `afterCommit` hook; rollback suppresses pending emissions. Denial or rollback never leaves partial holds or triggers alert emission before commit.
  - Audit and alert outputs contain only validated identifiers, reason codes, window keys and integer counters; no prompt text, response bodies, provider keys, tokens, evidence URLs, reviewers or raw validation values are included.
- Out of scope:
  - No edits to `self-service-runtime.ts`, `chat-handler.ts`, `postgres-owned-chat-handler.ts`, `embedding-runtime.ts`, `builtin-management-operations.ts`, `builtin-management-jev-custody.ts`, `owned-route.ts`, `src/management/`, `src/storage/postgres-migration-sources.ts`, `migrations/`, or shared product documents (`docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`).
  - No migration registration, DDL execution, database provisioning, live network/provider call, deployment, approval, or merge. No alert delivery transport implementation; the adapter only exposes the sanitized handoff hook. No session-affinity implementation or routing changes.
- User-visible behavior and API or data contract:
  - Lane C1 is a library adapter only; no HTTP route or runtime behavior changes. `admitGuardrailEgress(input)` accepts one guardrail context, a policy store, an optional retention-evidence store, an ordered candidate list, request-level strict ZDR and stored-cache directives, a caller transaction scope and one budget reservation request. It returns a discriminated `admitted` (`200`), `denied` (`400`/`403`/`409`/`429`) or `unavailable` (`503`) result.
  - The [guardrail egress contract](../contracts/guardrail-egress.md) records status mapping, candidate/ZDR order, hold handle semantics, alert-handoff commit gating, lock ordering and C1/C2 boundaries.
- Permission, secret, usage, and audit effects:
  - Admission is deny-by-default and precedes any provider or Jev egress. Policy deny, strict ZDR exclusion, missing/unavailable evidence or policy store, stored-cache rejection and budget hard stop all prevent admission. Budget holds are only created through Lane B inside the caller transaction and only return holds/alerts on reserved outcomes; settlement uses authoritative usage or retained unknown liability. Outputs never contain prompt/content/secrets/evidence metadata.

## Design

- Proposed flow and affected components:
  - `src/gateway/guardrail-egress.ts`: strict input-envelope validation with sanitized errors; policy store load and Lane A policy validation; per-candidate Lane A `evaluateGuardrailPolicy` intersection/deny union; exact destination/retention-target binding checks; strict ZDR evidence loading/eligibility with Jev skip and stored-cache rejection; Lane B budget scope derivation from matched policy scopes; transaction-scoped `reserveBudgets` call; structured hold handle (`commit`, `settle`, `markUnknown`, `rollback`) and validated deduplicated alert handoff handle; optional `afterCommit`/`afterRollback` hook registration; fail-closed status mapping (`403` empty eligible/ZDR denial, `503` required store unavailable, `429` budget hard stop, `409` reservation conflict, `400` invalid input).
  - `test/guardrail-egress.test.ts`: offline Node tests using pure stores/fakes and PGlite with the existing unregistered Lane B SQL contract for transactional reservation, rollback, lock ordering, settlement/unknown retention and alert handoff gating.
  - `contracts/guardrail-egress.md` and this plan: API contract, status codes, fail-closed ordering, transaction/handle lifecycle, C1/C2 boundary and C2 open decisions.
- Alternatives considered and reason for the choice:
  - Implementing a second policy evaluator, evidence store or budget ledger inside Lane C1 was rejected; Lane A and Lane B types and reason codes are reused directly.
  - Admitting a candidate when a policy/evidence store throws, when evidence is unreadable/conflicting/revoked/expired or when a Jev/cache directive cannot be verified was rejected; strict ZDR is opt-in but fail-closed and never relaxes.
  - Emitting alerts at reservation time or before caller commit was rejected; alerts are buffered in a validated handle and only delivered on commit, never on rollback or denial.
  - Editing gateway runtime files for integration was rejected; keeping C1 disjoint from PR 3A activation avoids conflicting merges, and C2 owns runtime wiring and shared-doc updates.
- Open decisions and dependencies:
  - Lane C2 (after PR 3A and PR 3B) wires this adapter into gateway runtimes, management/Jev custody and owned routes, decides alert delivery transport/recipient routing, maps results into existing client error projections, and updates PRD/architecture/acceptance. Lanes D (`routing-guardrails`) and E (`cache-warm-affinity`) follow C2.
  - Live vendor retention evidence sourcing/review remains an operational administrator decision; all six live providers stay unverified by default. No live database or deployment mutation occurs in C1.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: [guardrail egress contract](../contracts/guardrail-egress.md), [Lane A policy contract](../contracts/guardrail-policy.md), [Lane B budgets contract](../contracts/guardrail-budgets.md), [Lane A plan](1292-guardrail-policy.md), [Lane B plan](1295-guardrail-budgets.md). Product-wide docs are intentionally untouched under the four-file C1 boundary; C2 must update them when runtime behavior changes.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Write `test/guardrail-egress.test.ts` before `src/gateway/guardrail-egress.ts` exists. Focused `node --experimental-strip-types --test test/guardrail-egress.test.ts` must fail with `ERR_MODULE_NOT_FOUND` (0 pass, 1 fail), captured as the red result.
- Additional success, denial, failure, and edge cases:
  - Five-scope policy intersection and deny union (including deny overriding allow and destination/account binding); candidate order and fallback.
  - Strict ZDR OR across `org`, `principal`, `key`, `router`, request and account-scoped locks; missing, expired, revoked, conflicting, not-yet-valid, malformed/unreadable and non-strict evidence denial with `403`; missing/throwing evidence store and throwing policy store with `503`; all six default-unverified provider kinds denied without evidence.
  - Jev Skip under strict ZDR with `sharePrompt: false` falling back deterministically to a verified provider, valid verified Jev admitted, and `google_cache`/`cached_content` create/reference/invalid/delete cleanup behavior under strict ZDR; non-strict stored cache remains allowed.
  - Budget reservation through PGlite: 100% hard stop returns denial with no hold and zero window mutation; deterministic sorted advisory lock order across multiple scope caps; 80% threshold alert handoff emitted only on commit (absent before commit, suppressed on rollback); replay dedup emits no duplicate; handle settlement with authoritative usage; handle mark/unknown retention across rollover; rollback releases hold and suppresses alerts; no hold/reservation call on policy/ZDR denial.
  - Input validation with sanitized errors, unknown prompt-bearing fields rejected, no raw prompt/secret/content/evidence metadata in results or alert handoff.
- Smallest implementation expected to make the tests pass:
  - Strict envelope validation and result types; policy/ZDR/Jev/cache pre-egress eligibility; budget scope derivation and transaction reservation; hold and alert handoff handles; PGlite-backed offline contract tests.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/guardrail-egress.test.ts`; focused `npx biome check src/gateway/guardrail-egress.ts test/guardrail-egress.test.ts`; `npm run typecheck`; `npm run lint`; `python3 scripts/check.py`; `npm run compatibility:check`; `git diff --check`; full `npm run check`.

## Delivery

- Implementation steps:
  1. Record this plan and `contracts/guardrail-egress.md`; keep exactly four new files.
  2. Add the failing focused test and record the red `ERR_MODULE_NOT_FOUND` run.
  3. Implement `src/gateway/guardrail-egress.ts` reusing Lane A/B modules, then iterate until focused tests are green.
  4. Record red/green evidence and verification in this plan; commit with DCO identity `sjungwon03 <sjungwon03@gmail.com>` and `Assisted-by: opencode2`; push `feat/1322-guardrail-egress-adapter` and open a draft PR targeting `main` with `Part of #1322`.
- Risks and rollback or recovery:
  - C1 activates no runtime enforcement until C2 wires it; rollback is removing the four new files and branch without database or deployment change. The adapter requires the caller to supply a transaction-bound Lane B ledger; after database rollback SQL removes held rows, while explicit handle rollback releases active holds and suppresses pending alerts. Alert sink failure after commit is surfaced without re-emitting deduplicated events. Strict validation may reject edge-case policy/evidence/candidate shapes; fail-closed behavior is intentional.
- Verification evidence to include in the pull request: red/green focused test output and counts, scoped Biome, typecheck/lint/planning-check/compatibility/`git diff --check`, full `npm run check` summary, changed-file list against `origin/main` confirming exactly four new files, exact head SHA and draft PR URL.

## Verification record

- Initial red: `node --experimental-strip-types --test test/guardrail-egress.test.ts` failed with `ERR_MODULE_NOT_FOUND` before `src/gateway/guardrail-egress.ts` existed (0 pass, 1 fail; initial worktree had no `node_modules`, then linked the already-installed matching-lock dependencies and re-captured the missing-module red).
- Focused green: `node --experimental-strip-types --test test/guardrail-egress.test.ts` passed 14 tests with 0 failures, covering five-scope intersection/deny union, strict ZDR locks and 403/503 evidence/store modes, six default-unverified providers, Jev skip/fallback, stored-cache rejection, PGlite budget hard stop, commit-gated alert handoff, rollback suppression, unsettled retention, deterministic lock order and sanitized outputs.
- Scoped verification: `npx biome check src/gateway/guardrail-egress.ts test/guardrail-egress.test.ts`, `npm run typecheck`, `npm run lint` (exit 0; existing repository warnings/infos only), `python3 scripts/check.py`, `npm run compatibility:check` and `git diff --check` all passed. Full local `npm run check` was started and then stopped on coordinator instruction to avoid overloading the shared host; its component checks above are green and GitHub CI runs the full suite.
- Changed files against `origin/main`: exactly the four new files listed in scope, with zero edits to existing runtime/migration/UI/shared-doc files. Draft PR `feat/1322-guardrail-egress-adapter` targets `main` and references `Part of #1322`.
