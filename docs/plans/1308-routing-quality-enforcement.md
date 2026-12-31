# Routing quality enforcement (PR 2 of 3)

## Issue and problem

- Issue: `#1308` (routing quality PR 2 of 3; base `origin/main` at `db19c824da5bf888a7f889117e9f495f469cf812`, after #1314, #1310, and #1312).
- Problem and affected users: live incident `ba5d2f9c-d89d-408c-b62c-bd469640ac3c` routed a Korean React/JSX prompt through fallback after a timeout to `allam-2-7b`, producing broken Korean output. PR 1 supplied pure prompt classification, capability-tier/language gating, and rolling reliability helpers but intentionally left them unwired.
- Current behavior and evidence: runtime still hardcodes `capabilityEligible: true`, ranks with the stale last-five reliability/speed buckets, has no reviewed routing-quality manifest, and collapses every empty eligible pool to public `403 forbidden`. Existing SQL, IAM, reservations, health, quota, Jev thresholds, and billing remain PR 1/PR 2 boundaries.

## Scope and expected behavior

- In scope (default-off enforcement wiring):
  - Add an immutable reviewed routing-quality manifest module `src/routing/reviewed-routing-quality.ts` with an empty reviewed seed catalog and strict pure validation (exact canonical origin, base path, upstream model ID, revision, nonempty unique language codes, validity window, source reference, optional weak flag), rejecting missing, invalid, duplicate/conflicting, future, expired, and normalized-field mismatched records.
  - Add the explicit default-off `routingQualityEnforcementEnabled?: boolean` runtime option. When omitted or false, preserve prior behavior byte-for-byte, including task derivation, ranking, capability eligibility, and SQL statements, even with an empty manifest.
  - When enabled for self-service inference (including Playground): classify the original locally ordered request text once (text parts with separators, history/tools/image/reasoning/truncation flags, never sanitized Jev excerpts or image bytes; >4096 code points fails closed to `unknown`), feed trusted code/reasoning/vision task selection, map `easy` to `chat`, and use the same task for benchmark lookup and compact Jev request state.
  - Join the immutable manifest with the existing account-bound current benchmark row by exact binding and required task, intersecting validity windows. Missing, invalid, duplicate/conflicting, future, expired, or wrong-task/mismatched evidence denies fail-closed. Never infer language coverage or tiers from model names, health, observed 200s, or modality metadata.
  - Compute the capability/language gate and rolling quarantine at one request timestamp per candidate. Replace hardcoded `capabilityEligible` with `gate.allowed && !quarantined` independent of strategy, while retaining every candidate for IAM/registration validation and filtering quality-excluded candidates before reservation, Jev, or sends.
  - Maintain a separate bounded per-runtime rolling map (1024-key insertion-order eviction) keyed by digest of route fingerprint + exact binding revision (account/origin/basePath/upstream/reviewed manifest + benchmark revisions) + model ID, using the PR 1 20-attempt/5-minute helpers: success-only nearest-rank p50/p95 rounded up to 100 ms, null below 3 successes, exact integer quarantine `n >= 5 && ok * 5 < n`. Append once per terminal upstream attempt distinguishing success, attempt timeout, 429, 5xx, and other failure. Exclude health probes, local/pre-send failures, client cancellation, and overall deadline; keep billing independent.
  - Ranking within an existing group uses one total order: effective task benchmark, descending rolling band, local then provider headroom, cost, rolling p95 bucket, room, warmth, ASCII ID. Compact wire buckets and the 0.70/0.20 Jev threshold contract remain unchanged; no durable `selectionOptions` or raw probability vector trace schema is added (deferred to PR 3).
  - When enforcement is enabled and preplan has no eligible candidate, distinguish quality-only exhaustion internally only when an otherwise authorized, healthy, quota/runtime-eligible candidate failed quality (pure counterfactual eligibility check, no I/O or random draws). The audit event keeps `owned-denied` reason `no-candidates`, the trace stays denied, and the public error is HTTP `403` with fixed code `no_eligible_model` in both IAMRouter and OpenRouter client formats, leaking no model IDs or criteria. IAM-only denials remain `403 forbidden`; limits remain `429`; audit failures remain `503 audit_unavailable`.
  - Keep Gemini (Google) standard/payg without a free-only filter and keep price, performance, modality fit, and remaining quota together in ranking.
- Out of scope / explicitly deferred:
  - Durable trace `selectionOptions` / raw probability vector schema (PR 3, subject to approval).
  - New SQL tables, migrations, per-request queries, durable counters, durable reservations, UI changes, or live infrastructure.
  - PR `#1311` files (`self-service-models.ts`, `model-modality.ts`, `model-health-policy.ts`, their tests, and `contracts/self-service-models.md`) and `src/usage/durable-reservations.ts` are untouched.
  - No reviewed model seed rows are invented or certified; the checked-in manifest remains empty pending owner-approved evidence.
- User-visible behavior and API or data contract: default-off means no change. When enabled, a quality-only exhausted pool returns HTTP `403` `{"error":{"code":"no_eligible_model","message":"No eligible model is available for this request."}}` for `/v1/chat/completions` and the corresponding OpenRouter compatibility shape (`error.code` 403, `metadata.iamrouter_code: "no_eligible_model"`, `metadata.error_type: "permission_denied"`) for `/api/v1/chat/completions`, with no model identifiers or criteria in the response.
- Permission, secret, usage, and audit effects: IAM remains first and explicit Deny still wins. No secrets/prompts are logged or traced. Quality-only denial writes the existing `owned-denied` audit reason `no-candidates`; audit failure still fails closed. Reservation, quota, usage, and billing semantics are unchanged.

## Design

- Proposed flow and affected components:
  - `src/routing/reviewed-routing-quality.ts`: immutable empty `REVIEWED_ROUTING_QUALITY_CATALOG`, `compileReviewedRoutingQualityManifest`, `validateReviewedRoutingQualityManifest`, and `resolveReviewedRoutingQualityCandidate` returning fail-closed `RoutingCandidateEvidence` plus closed reasons for missing/invalid/duplicate/conflicting/future/expired/mismatched manifest and benchmark records. Tests inject manifests through a runtime port; no module-global mutable state or new SQL is added.
  - `src/gateway/self-service-runtime.ts`: add default-off `routingQualityEnforcementEnabled` and reviewed manifest recall/injection ports; local prompt extraction and classification only when enabled; gate+rolling summary per candidate; rolling map updates only for terminal upstream attempts when enabled and never for probes/local failures/cancellation/deadline; new comparator rank; preserve existing row building and compact wire state; map `no-eligible-model` denial internally. Playground omits trace details for the new public denial code so IDs/criteria never leak in that response.
  - `src/routing/jev-selection-evidence.ts`: add additive pure comparator `compareJevSelectionRowsWithRolling` using existing rank maps, rolling band, rolling latency buckets, and ASCII ID; keep every existing export and ordering untouched.
  - `src/routing/owned-route.ts`: accept optional `qualityEligible` on candidates, perform pure counterfactual quality-only exhaustion check before returning denial (audit reason unchanged), and return internal result reason `no-eligible-model` only for that case.
  - `src/routing/invoke-jev-managed-route.ts`: extend denied result union with `no-eligible-model`; managed route behavior unchanged.
  - `src/gateway/client-errors.ts` and `src/gateway/chat-handler.ts`: add fixed `no_eligible_model` client code/message and map the new denied result to HTTP 403 while preserving `forbidden`, `limit_exceeded`, and other error mappings.
  - Docs/contracts: record the default-off rollout, fail-closed evidence rules, floor/quarantine behavior, no-trace-schema boundary in PR 2, public error and compatibility note, and remaining PR 3/seed approval gates.
- Alternatives considered and reason for the choice:
  - Hardwiring enforcement unconditionally was rejected by owner rollout decision; default-off preserves production safety until reviewed seeds and coverage are approved.
  - Returning generic `forbidden` for quality exhaustion was rejected by owner decision; the quality-only counterfactual keeps IAM denials indistinguishable.
  - Consulting a mutable global manifest or database table was rejected; immutable empty seed + per-runtime injection keeps tests deterministic and adds zero SQL.
  - Adding trace option/probability fields was rejected as PR 3 scope.
- Open decisions and dependencies:
  - Reviewed language/task seed coverage, task benchmark rubric data, client denial wording/status approval, and staged activation require explicit owner approval before enabling. The checked-in seed list is intentionally empty.
  - PR 3 compact Jev calibration/trace schema remains deferred.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`, `contracts/owned-routing-audit.md`, and `docs/plans/1308-routing-quality.md` (PR 1 plan) stay consistent.

## TDD plan

- First behavior-focused tests and expected red results:
  - `test/jev-selection-evidence.test.ts`: reviewed manifest strict validation/duplicate/conflict/future/expired/mismatch/empty catalog, pure new rolling comparator ordering, and the six tightened music high false-positive regressions alongside mid controls. Initially red because the new module/comparator imports or exports do not exist.
  - `test/jev-selection-runtime.test.ts`: default-off parity with empty manifest; enabled empty manifest HTTP 403 `no_eligible_model` with zero reserve/Jev/provider sends/usage and no leaked IDs; 125 same-group candidates with later-account winner by rolling evidence appearing in bounded options and leading deterministic fallback with winner account credit and attempt cap; Korean React timeout excluding `allam-2-7b` from options/reservation/sends while verified high alternate runs and empty pool denies; low verified-ko greeting vs unverified/missing ko, high requirements for history/code/reasoning/mixed/non-greeting Korean, stale/conflicting/wrong-task seeds, paid Google, price/quota ties; quarantine 0/4 allowed, 0/5 quarantined, 1/5 allowed, 1/6 quarantined, expiry, revision isolation, success-only ranking; preserved 429/cooldown/cancellation/deadline/billing semantics and invalid/timeout Jev unable to restore excluded IDs; SQL statement parity for 1 and 125 candidates. Initially red because runtime ports/enforcement do not exist.
  - `test/owned-routing.test.ts`: quality-only exhaustion returns internal `no-eligible-model` while audit remains `no-candidates`, zero reserve; IAM/quota/health/runtime-blocked and generic capability denials stay `no-candidates`; audit failure remains `audit-unavailable`; invalid/timeout Jev cannot select an excluded/invalid ID. Initially red because `qualityEligible`/new result reason are not implemented.
  - `test/chat-handler.test.ts`: both client response formats map `no-eligible-model` to fixed HTTP 403 `no_eligible_model` without IDs/criteria while keeping forbidden/limit/audit mappings. Initially red because the error code is unmapped and handler returns forbidden.
  - `test/owned-jev-gateway.test.ts`: retain/adjust owned Jev gateway boundary checks (IAM precedence, default production gate, configured Choice/fallback) and ensure the new denied union does not alter existing gateway behavior. Initially green controls plus new checks for response boundary consistency.
- Additional success, denial, failure, and edge cases: probes/local failures excluded from rolling counts; duplicate/conflicting benchmark rows; explicit weak manifests capping to low; vision precedence; missing languages; >4096 code-point truncation; malformed manifest entries; 1024-key eviction; audit outage; hard quota 429 veto; soft cooldown/breaker preserved.
- Smallest implementation expected to make the tests pass: immutable reviewed manifest module, additive comparator, owned-route/type/client-error integration, then default-off runtime wiring and rolling map. No edits to forbidden files or migrations.
- Refactoring and full-check commands: targeted `node --experimental-strip-types --test` files, scoped `npx biome check` on changed files, `npm run typecheck`, `npm run lint`, `find . -name '._*' -not -path './node_modules/*' -delete && python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and full `npm run check`.

## Delivery

- Implementation steps:
  1. Write this plan and add the red tests above with expected failing assertions.
  2. Implement `reviewed-routing-quality.ts`, comparator, owned route/public errors, then runtime default-off wiring and rolling tracking.
  3. Update docs/contracts, rerun targeted tests and full checks, verify forbidden files untouched, commit with required trailers, push non-force to `feat/1308-routing-quality-enforcement`, and open a draft PR to `main` referencing `Closes #1308` (PR 2) with verification evidence and remaining gates.

## Round 1 review fixes

- Enabled classifier now requires high `code`/`reasoning` task benchmarks for explicit coding verbs/algorithm requests (`Implement quicksort`, binary search trees, linked lists, debug/refactor) and reasoning directives (`reason step by step`, `chain of thought`, prove/derive/analyze logically), and extracts unambiguous output-language directives (`respond/reply/answer/write/explain/output in <language>`) into required languages with the Korean high floor.
- Semantic retry checks unattempted alternates in the actual gated plan exposed by `owned-route.ts` (`onFinalPlan`), so excluded backups cannot trigger judgment or discard a 200; default-off retains the prior capable-list check.
- Enforced selection rows, ranking and compact evidence consume the gate's capped effective tier; known exhausted local balance/demand is carried to the pure quality counterfactual (`localQuotaEligible`) without changing locked admission or 429 handling.
- Late Playground success samples past the deadline/cancellation guard stay out of rolling reliability independently of response delivery and billing reconciliation.
- Storage preserves duplicate benchmark query rows so enforced reads fail closed on conflicting high/low rows; `reviewed-routing-quality.ts` drops the test-only `resolveReviewedRoutingQuality` wrapper and runtime exposes only `reviewedRoutingQuality`; `docs/acceptance.md`/PRD/architecture/contract reconcile the agreed floor wording with runtime boundary tests.
- Red-first evidence: classifier tests and all six enabled runtime repro tests plus duplicate-boundary test failed before implementation; all passed afterward. Floor boundary runtime tests pin three-turn English history mid, `2+2`/`Translate cat to French` low with verified coverage, Korean greeting low, and non-greeting Korean high-only.
- Risks and rollback or recovery: default-off flag means rollback is disabling the flag or reverting the owned files; process-local rolling history is intentionally lost on restart/eviction; empty reviewed catalog means enabling without approved seeds denies everything; public error wording/status requires owner approval before activation. No live infrastructure, DB, or deployment changes.
- Verification evidence to include in the pull request: red-first failing assertion summaries, green targeted/full test pass/fail/skip/cancel counts, lint/typecheck/check/compatibility outputs, SQL parity evidence, forbidden-file diff verification, changed file list, head SHA, and remaining PR 3 / seed approval gate.

## Round 2 regression plan

- First reproduce both orders of a spent RPD slot and a usage-free 200. Require one send, no judgment and no failed sample. Check the remaining plan suffix against known demand without changing locked admission or adding queries.
- Deny explicit coding and reasoning variants before reservation without matching high evidence. Cover punctuation, quoted and coordinated language targets, unresolved names, Korean output, and ordinary English prose and format controls.
- Exercise elapsed Playground attempts just below, at and above 7 seconds. Exclude expired successes from rolling evidence while preserving delivery and accounting. Keep the existing seed, trace and compatibility contracts unchanged.

The first focused run failed 9 of 12 tests. Mid chat admitted explicit tasks, output targets were lost, both quota orders discarded the response, and 7,000 and 7,001 ms successes changed the next selection. The 6,999 ms, overall deadline and excluded-backup controls passed. The owned route now reports whether any locally plausible slot remains at admission, superseding the Round 1 static plan callback. Tests also cover quota spent during selection and a format followed by a language.

## Integration with #1318

Exercise a 402 followed by a usage-free 200 with only a sibling of the rejected account left. Preserve the 200 without judgment or another send. On a later request a cooled sibling missing quality evidence must produce ordinary health exclusion, even without durable health tables. Check known account cooldowns alongside remaining quota without extra reads.

Both an upstream 402 without health tables and a durable 402 first read at admission triggered one unexpected judgment before the fix. Both tests passed after excluding rejected and actively cooled accounts from retry eligibility.
