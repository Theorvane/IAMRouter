# Guardrail egress admission adapter (#1322 / THE-300 Lane C1)

This is the Lane C1 contract for the transaction-scoped gateway admission adapter that composes the [Lane A policy contract](guardrail-policy.md) and the [Lane B budgets contract](guardrail-budgets.md). It adds one library module and offline tests only; it does not wire gateway runtimes, register migrations, apply DDL, deliver alerts through a transport or touch live databases/network. Its [implementation plan](../docs/plans/1322-guardrail-egress.md) records the C1/C2 boundary and verification.

Owner decisions remain locked on `e26080`: single organization plus `principal`, `key`, `router` and `provider_account` scope intersection with deny union; UTC calendar budgets with deduplicated 80% alert handoff and 100% hard stop; strict opt-in administrator-attested ZDR with all six live providers unverified; and opt-in `X-Session-Id` affinity handled only by later lanes.

## Module and API

`src/gateway/guardrail-egress.ts` exports `admitGuardrailEgress(input)` and the result/handle/store types. It is deterministic for explicit inputs (`nowMs` is supplied) and performs no clock, environment, filesystem or provider read; only the caller-provided policy/evidence stores and transaction ledger are awaited.

Input:

- `context`: Lane A `GuardrailContext` (`orgId`, `principalId`, `keyId`, `routerId`, optional `accountId`).
- `policyStore`: `{ loadScopes(context): Promise<readonly GuardrailScope[]> }`. Required; loaded once. A throw or non-array result is unavailable (`503 policy_store_unavailable`). Loaded scopes are validated with Lane A; invalid stored policy/context fails closed (`403 invalid_policy`/`invalid_context`).
- `evidenceStore?`: `{ loadAttestations(target): Promise<readonly RetentionAttestation[] | null | undefined> }`. Required only when a candidate requires strict ZDR; missing or throwing store is unavailable (`503 evidence_store_unavailable`). Returning `null`/empty means missing evidence (`403 zdr_evidence_missing`); malformed rows or non-array values mean unreadable evidence (`403 zdr_evidence_invalid`).
- `candidates`: nonempty ordered list of provider or Jev candidates. Each has `kind`, Lane A `destination` (`providerKind`, `accountId`, `modelId`, `region`) and Lane A `retentionTarget` (exact vendor binding including origin, path, operation, account, credential revision, upstream model, model version, region and tier/plan). Jev candidates also carry `auxiliaryKind` (`jev_choice`, `jev_judge`, `jev_live_preview`) and optional boolean `sharePrompt`. Candidate order is the deterministic fallback order. A candidate is internally consistent only when `destination.providerKind`, `destination.accountId`, `destination.region` and `destination.modelId` match `retentionTarget.providerKind`, `retentionTarget.accountId`, `retentionTarget.region` and `retentionTarget.upstreamModelId`; mismatches are excluded as `candidate_target_mismatch`.
- `requestRequireZdr?`: request-level strict ZDR lock.
- `storedCache?`: optional Lane A `StoredCacheOperationRequest` (`cacheKind` in `google_cache`/`cached_content`, `operation` in `create`/`reference`/`delete`). Any other keys are rejected as invalid input.
- `nowMs`, `reservationId`, `requestId`, optional positive `policyVersion` (default `1`), `requested` Lane B amounts (`usdMicros`, `tokens`, `requests`) and `transaction`.
- `transaction`: `{ ledger, afterCommit?, afterRollback? }`. `ledger` is a Lane B `GuardrailBudgetLedger` already bound to the caller's open transaction (for example `createGuardrailBudgetLedger(tx)` or the ledger handed to `createGuardrailBudgetStore(client).transaction(work)`). `afterCommit(work)` and `afterRollback(work)` are optional caller-owned lifecycle hooks that run work only after the underlying transaction commits or rolls back. The adapter does not commit or roll back the database transaction itself.
- `onAlertHandoff?`: optional sanitized alert sink invoked at most once when the pending handoff commits.

```
admitGuardrailEgress(input)
  -> { outcome: 'admitted', httpStatus: 200, selected, policy, retention,
       exclusions, hold, alertHandoff }
   | { outcome: 'denied', httpStatus: 400|403|409|429, reasonCode,
       exclusions, validationErrors?, blocking?, storedCache?, alertHandoff? }
   | { outcome: 'unavailable', httpStatus: 503, reasonCode }
```

Unknown input, candidate, destination, retention-target or stored-cache fields reject before any store or ledger is called; validation messages name only fixed fields/rules and never echo values. No input field exists for prompts, messages, response bodies, credentials or content, and unknown fields carrying them are rejected and never logged or returned.

## Policy, ZDR, Jev and stored-cache gates

Evaluation runs in this deny-by-default order before any budget mutation:

1. Validate the input envelope and strict store/transaction shapes.
2. Load and validate policy scopes once, then evaluate the base context/request policy with Lane A. Fail closed on policy/context validation errors.
3. If a valid stored-cache directive is present, reject `invalid_cache_operation` (`403`). Under any base strict ZDR lock (`org`/`principal`/`key`/`router`/request, and context account when supplied), reject the directive before candidate selection: `zdr_stored_cache_forbidden` for `google_cache`/`cached_content` `create`/`reference`, and `cleanup_delete_only` for `delete` as a denied flag that never admits inference egress.
4. For each candidate in caller order, evaluate Lane A `evaluateGuardrailPolicy` with the candidate destination so `org`, `principal`, `key`, `router` and matching `provider_account` scopes intersect allowlists, union denylists and apply provider-account binding. Deny and exclusions use Lane A's exact reason codes (`denied_provider`, `provider_not_allowed`, `denied_model`, `model_not_allowed`, `denied_region`, `region_not_allowed`, account/context/destination reasons). Deny always beats allow.
5. Check exact destination/retention-target binding. Under policy `effectiveZdrRequired` (OR of applicable scope locks, matching provider-account lock and request lock), reject a stored-cache directive again for provider-account-only strict locks and then require strict ZDR retention evidence:
   - Provider candidates call `evaluateRetentionEligibility(target, attestations, { nowMs, requireZdr: true })`; only `allowed && reasonCode === 'zdr_verified' && zdrVerified` is eligible. Missing, mismatched, invalid/unreadable, conflicting, revoked, expired, not-yet-valid, non-strict posture/training/collection/cache evidence excludes that candidate with Lane A's exact `RetentionReasonCode`; the next candidate may be tried, and an empty eligible set denies with `403`.
   - Jev candidates call `isJevAllowedUnderZdr(target, attestations, { nowMs, sharePrompt, auxiliaryKind })`. Unverified Jev is skipped with its Lane A retention reason and `sharePrompt: false` never waives the check; deterministic fallback proceeds to the next candidate in order. Verified Jev proceeds only with exact matching auxiliary operation evidence.
   - Without strict ZDR, candidate targets are still validated with Lane A `requireZdr: false`; the evidence store is not required and no candidate claims `zdr_verified`.
6. Empty candidate list or empty eligible set denies with HTTP `403`; when all exclusions share one reason that reason is returned, otherwise `empty_eligible_set`. Required policy/evidence store unavailable returns HTTP `503` immediately and never falls through to an unverified candidate.

Stored-cache directives (both `google_cache` and `cached_content` aliases) are rejected under strict ZDR regardless of evidence. Cleanup delete remains separately authorized and is surfaced only as a denied `cleanup_delete_only` decision; no gateway action is performed here.

## Transaction-scoped budgets, holds and alerts

After a single eligible candidate is selected, the adapter derives Lane B budget scopes from the matching Lane A scopes (only scopes with at least one configured non-null cap) and applies the resolved effective `alertThresholdPercent` (default `80` only when a cap is configured per Lane A). It calls `transaction.ledger.reserveBudgets({ reservationId, requestId, orgId: context.orgId, nowMs, policyVersion, scopes, requested })` using the caller's transaction. Lane B remains authoritative for canonical lock ordering `(scopeKind, scopeId, windowKind, windowKey, metric)`, transaction-scoped advisory/row locks, all-or-nothing atomic holds, idempotent replay/conflict and integer 80%/100% alert evaluation.

Outcomes:

- `reserved` (new or idempotent held replay): returns `hold` and `alertHandoff`. Replayed holds emit no new alerts. Replaying a reservation in a non-`held` state fails closed (`409 reservation_conflict`) without a hold.
- `denied` `budget_exceeded`: HTTP `429`, no hold, zero window mutation (Lane B atomic hard stop), blocking scope summary and pending `alertHandoff` for any newly inserted 80%/100% events.
- `denied` `reservation_conflict`: HTTP `409`, no hold and no alert handoff events.
- Ledger call throwing or malformed: HTTP `503 budget_ledger_unavailable`, no hold and no alert emission; callers must roll back the caller-owned transaction.

Hold handle (`GuardrailEgressHoldHandle`) is bound to the reserved reservation and exposes:

- `reservationId`, `requestId`, current `status`, current `revision`, `allocations`, `windowDayKey`, `windowMonthKey` and `alertHandoff`.
- `commit()`: flushes the pending sanitized alert handoff once (idempotent; no database commit). Call after the caller's database transaction commits, or let the supplied `afterCommit` hook run it. Before commit, no sink is called.
- `settle({ actualUsdMicros, actualTokens, settledAtMs }, ledger?)`: settles only with authoritative non-negative integer usage; if either metered amount is `null`, calls Lane B `markReservationUnknown` instead so missing usage never settles from estimates. Updates the handle status/revision. Without an explicit ledger it uses the admission transaction ledger; after commit callers pass a new Lane B store/ledger (for example `createGuardrailBudgetStore(client)`) bound to a settlement transaction. Lane B validation failures map to structured `invalid_input`; valid transitions return Lane B's exact `ReservationTransitionResult` including replay/conflict reason codes.
- `markUnknown(markedAtMs, ledger?)`: explicit unknown retention transition.
- `rollback({ reason?, releasedAtMs? }, ledger?)`: suppresses pending alert handoff and calls Lane B `releaseReservation` with the current revision (default reason `guardrail_egress_rollback`), clearing held counters and returning Lane B's transition result. If the caller rolls back the database transaction directly, SQL rollback removes all hold rows; the `afterRollback` hook still suppresses pending alert handoff.

Alert handoff handle (`GuardrailEgressAlertHandoffHandle`):

- `events` and `dedupKeys` contain only Lane B-validated `GuardrailBudgetAlertEvent` records (identifiers, window keys and integer counters) filtered to `insertedAlertKeys` and deduplicated by `dedupKey`; replayed outcomes contain no events. No prompt text, response bodies, credentials, secrets, evidence URLs, reviewers or raw errors are ever added.
- State is `pending` -> `committed` or `pending` -> `rolled-back`. `commit()` invokes `onAlertHandoff` at most once and returns the frozen handoff; `rollback()` suppresses pending events and makes `commit()` return `null`. Commit after rollback returns `null`; rollback after commit is a no-op because an emitted handoff cannot be recalled.
- If `transaction.afterCommit`/`afterRollback` hooks are supplied and events are nonempty, the adapter registers the corresponding handoff commit/rollback; otherwise callers must call `hold.commit()` or `denied.alertHandoff.commit()` only after the database transaction commits. Denial and rollback never emit alerts before commit.

## Boundaries and C2 handoff

- Lane C1 files are exactly `src/gateway/guardrail-egress.ts`, `test/guardrail-egress.test.ts`, `contracts/guardrail-egress.md` and `docs/plans/1322-guardrail-egress.md`. No existing runtime, migration, UI or shared-doc file is edited; the SQL contracts from Lanes A/B remain unregistered and unapplied.
- Lane C2 (after PR 3A and PR 3B) wires the adapter into `self-service-runtime.ts`, `chat-handler.ts`, `postgres-owned-chat-handler.ts`, `embedding-runtime.ts`, `builtin-management-operations.ts`, `builtin-management-jev-custody.ts`, `owned-route.ts` and shared product documents; it owns mapping results into existing client errors, alert delivery transport/recipient routing, management reads/writes, and live settlement transaction boundaries. Lanes D (`routing-guardrails`) and E (`cache-warm-affinity`) follow C2. No session-affinity behavior, provider-specific API or custom destination is added here.
