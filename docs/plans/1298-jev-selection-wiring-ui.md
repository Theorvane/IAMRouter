# Wire Jev selection evidence, fail-closed vision filter, tied ranking, trace, and EN/KO UI (#1298 / THE-289 PR 2)

## Issue and problem

- Issue: `#1298` (`THE-289` PR 2 of 2, Orca item 2017; base `f22b4a8276d883e1f9ec772472ec9e75c63bcf17`).
- Problem and affected users: PR 1 added durable reviewed price/benchmark/quota evidence tables, quota parsing, and management endpoints, but runtime inference does not yet consume them. Self-service Jev Choice renders only process-local attempt signals, image requests can reach models without positive provider-declared vision capability, equal-priority candidates are not ranked by reviewed evidence, management trace storage is split between the management runtime and operations, and administrators have no UI for observed quota, reviewed evidence, or the signals sent to Jev.
- Current behavior and evidence: `self-service-runtime.ts` never opts into `onQuotaObservation`; `owned-route.ts` passes all flexible candidates to Jev regardless of administrator priority; `owned-strategy.ts` renders the old 4-signal compact rows; `builtin-management-runtime.ts` and `builtin-management-operations.ts` each create separate default trace rings; the dashboard/panel and EN/KO dictionaries have no evidence/quota/signals panels.

## Scope and expected behavior

- In scope:
  1. Runtime evidence wiring: opt in `onQuotaObservation` on live inference only (never discovery, probes, or Playground), capture account `updated_at_ms` before outbound in one batched lookup (skip when unavailable), read prices/benchmarks/quota in batched optional-table queries with independent per-table `unk` degradation, and add one grouped local-liability query using identical admission window/demand semantics. Local projected demand feeds selection `localLeft` and ranking while existing locked admission remains authoritative for quota skips/denial status; provider quota is advisory only.
  2. Fail-closed vision filter: when the validated request history contains an inline image, require positive provider-declared chat input `image` (`classificationSource === 'provider'`, `modality === 'chat'`, `inputModalities` includes `image`) plus a compatible adapter for every attempt and fallback. Read fresh optional metadata rows instead of stale in-process fallbacks, revalidate before each attempt/send, and return the existing unsupported response when zero candidates remain.
  3. Equal-priority Jev selection and execution: restrict compact self-service Choice to the lowest eligible numeric priority and, within it, the best `fallbackTier`; singleton skips Choice with no later-stage promotion. Keep the existing fallback-tier-first account-diverse execution ordering, winner-first placement, account occurrence counting and fallback-tier deferral grouping so verified HTTP 200 ranking and bounded soft-cooldown sinking remain authoritative; apply evidence `selectionRank` only as an equal-priority tie-break, reject cross-priority Jev winners back to configured fallback, slice `maxAttempts` last, keep unrelated strategies unchanged and retain the complete authorized set for reservation and fallback.
  4. Pure evidence buckets and selection-only compact wire in `src/routing/jev-selection-evidence.ts`: task (`vision`, explicit `reasoning`, else `chat`; `code` only from an explicit trusted signal), room/speed/reliability/localLeft/provLeft/cost/input/tools/cacheWarm buckets, deterministic rank `bench -> reliability -> localLeft -> provLeft -> cost -> speed -> room -> cacheWarm -> ASCII id` (unknown never rewarded), and the selection-only state `task=<...> tools=<...> ctx=<n> out=<n> stream=no`, `option order: bench cost input tools room speed reliability localLeft provLeft cacheWarm`, one row per option, with `measureJevPromptBudget` enforced at each insertion and `<2` fitting rows falling back. Reply judgment stays on the existing compact format and gates.
  5. Optional readonly `cacheWarm?: boolean` on `JevOptionEvidence` (`true` warm, `false` cold, absent `unk`), with no cache/LRU behavior built here.
  6. Shared management `traceStore` and bounded v2 trace fields: one store shared by management runtime and operations; trace carries actual sent ordered `<=8` closed bucket rows, candidate IDs, counts/caps, and choice/margin/fallback without prompts, raw headers, secrets, or balances. Self-redacted traces and Playground responses without `routing:ReadConfiguration` strip rows; coverage is labeled process-local.
  7. EN/KO UI with strict panel separation: Providers gains `Observed quota` (with Korean localized text) separate from configured limits; Models gains `Reviewed rates and benchmarks` with capability/source/expiry and explicit preview then import/clear; Routing gains collapsible `Signals sent to Jev`, explicit same-priority control, and singleton explanation while preserving saved priorities and never auto-renumbering.
- Out of scope:
  - Any new SQL migration or edit to `migrations/001..022`, strict JSONB schemas, or grants.
  - `#1297` / `THE-290` PR 2 usage cache counters, production/LXC 125 deployment, approval, merge, or live provider/Jev calls.
  - Cache-warm LRU tracking, calibrated Jev thresholds, or reply-judgment wire changes.
- User-visible behavior and API or data contract:
  - Runtime selection evidence degrades independently to `unk` for missing, denied, expired, or malformed evidence tables; no fabricated benchmark scores or balances.
  - Image requests never reach heuristic/unknown/opt-in-only vision candidates; mid-request metadata changes can remove a candidate before its attempt or send.
  - Jev wire stays within the existing compact `2..8` options / `<=160` chars / `<=1200` state chars / `350` head / `400` rendered contract; row omission is whole-row and deterministic.
  - Trace v2 fields are closed-set, bounded, process-local, and stripped for callers without configuration-read permission.
  - UI uses existing session/CSRF management requests only and preserves saved ranks/priorities.
- Permission, secret, usage, and audit effects:
  - Existing authentication, IAM, admission, reserved liability, audit, usage, and no-replay behavior stay intact. Quota observations store only parsed bounded fields, never raw headers; traces and Jev payloads never include prompts, raw headers, secrets, or balances.

## Design

- Proposed flow and affected components:
  - `src/routing/jev-selection-evidence.ts`: pure bucket/rank/render helpers and closed bucket unions; `owned-strategy.ts` uses the selection renderer only for compact Choice and preserves the existing reply-judgment renderer; `owned-route.ts` restricts Jev metadata to the lowest eligible priority/best tier and rejects cross-priority winners, while `plan-route.ts` keeps fallback-tier-first account-diverse grouping and applies `selectionRank` only within equal-priority ties.
  - `src/storage/jev-selection-evidence.ts`: additive batched `readRuntimeEvidence` method reusing existing optional-table probes and decoders; no schema or grant changes.
  - `src/gateway/self-service-runtime.ts`: instantiate the evidence store, capture account versions, batch-read evidence, query grouped local liabilities, compute rows/ranks, expose selection in option evidence, wire `onQuotaObservation` only on live inference, enforce fresh metadata vision filtering, and redact Playground traces without configuration read.
  - `src/gateway/self-service-models.ts`: read-only helper for fresh optional provider classifications without stale cache fallback.
  - `src/routing/routing-trace.ts` + management runtime/operations: sanitize/validate v2 selection fields, strip rows in `redactRoutingTraceForSelf`, share one default trace store in management runtime, and label process-local coverage.
  - Management UI: dashboard Providers quota panel with request-token/selected-account guards against stale responses; model-router-panel Models evidence preview/import/clear with ETag/input/target/action-bound confirmation; model-router-panel Routing signals disclosure, explicit same-priority control, and singleton explanation; EN/KO dictionary parity.
- Alternatives considered and reason for the choice:
  - Reconstructing Jev signal rows from latest database rows was rejected because it would misstate what was sent; only runtime-captured rows are recorded.
  - Heuristic/opt-in vision fallback was rejected because it can silently send private images to non-vision models; the filter is fail-closed on positive provider metadata.
  - Renumbering priorities on save or shortlist was rejected because it destroys intentional ties; only explicit moves/reorders or the same-priority control change stored priorities.
  - Provider quota was kept advisory for admission because stale header snapshots are not a locked admission source; local liabilities remain locked in the admission transaction.
- Open decisions and dependencies:
  - None new; owner thresholds remain `0.7`/`0.2` and uncalibrated. Live Jev/provider behavior and LXC installation remain unverified offline.
  - Links to updated `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, and `contracts/self-service-models.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/jev-selection-evidence.test.ts` for bucket boundaries, unknown never rewarded, `cacheWarm` absent/false/true, task derivation, and compact render/budget; it fails before the new module exists.
  - Extend runtime/UI tests for fail-closed vision, quota evidence, tie-break/deferral, trace redaction, and EN/KO panels; they fail before wiring/UI lands.
  - Round 2 regressions: compare preview and confirmation across clock advances, display the proposed evidence and block expired imports. Clear loaded and pending quota when the last account disappears. Assert the exact tied Jev pool and invalid-response trace separately from singleton bypass.
  - Merge #1302 by passing the eligible LRU hint into the selection row before ranking and retaining the same-priority and same-tier boundary. Reproduce the shard 1 timeout during the post-DNS credential recheck and verify its logged reason without exposing credentials.
- Additional success, denial, failure, and edge cases:
  - `0/1/8/16/40/126` candidates, exact `291/372` fixture, `350/400` inclusive edges, shuffled IDs, collision labels.
  - Unknown vision rejected at first attempt and fallback; stale metadata removed before send; cross-priority winner/deferral rejection; equal-priority ordering; concurrent last local quota slot; advisory-only provider quota.
  - Missing/denied/malformed evidence tables degrade independently to `unk`; trace v2 redaction strips rows without `canReadConfig`; `.toString()` safety and EN/KO rendering.
- Smallest implementation expected to make the tests pass: pure helpers first, then minimal runtime/route/strategy/trace wiring, then UI panels and dictionary keys.
- Refactoring and full-check commands: focused `node --experimental-strip-types --test`, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `npm run check`.

## Delivery

- Implementation steps:
  1. Write plan and failing tests; record red output.
  2. Implement pure evidence module and routing/plan/strategy changes; verify focused tests.
  3. Implement runtime evidence/quota/vision wiring and shared trace/redaction; verify focused tests.
  4. Implement dashboard/model-router-panel/i18n panels; verify UI/i18n tests.
  5. Update concise PRD/architecture/acceptance/contract docs, run full checks, push, open PR with `Fixes #1298` and `THE-289`.
- Risks and rollback or recovery:
  - Compact wire format changes are self-service Jev only; deterministic priority fallback remains intact. Rollback restores the previous renderer/runtime evidence reads without schema or data migration.
  - Vision filtering can reject image requests previously sent blindly; this is fail-closed by design and requires provider metadata/grants to be present.
  - Trace v2 fields are optional; older readers ignore them and redaction removes rows for less-privileged callers.
- Verification evidence to include in the pull request: red/green focused outputs, typecheck/lint/planning/compatibility/full-check results, changed files, head SHA, CI links, and remaining risks.
