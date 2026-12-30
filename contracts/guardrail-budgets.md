# Scoped calendar guardrail budgets, alerts and hard stops (#1295 / THE-300 Lane B)

This is the Lane B budget ledger contract for scoped guardrail enforcement. It builds directly on the [Lane A policy contract](guardrail-policy.md) and its [implementation plan](../docs/plans/1295-guardrail-budgets.md). It adds pure validation/helpers, a PostgreSQL/PGlite-compatible transactional ledger adapter, a standalone unregistered SQL contract and integer-only alert evaluation. Runtime admission wiring, alert delivery transport, management surfaces and live database provisioning remain later-lane work.

Owner decisions confirmed on 2026-12-30 (`e26080`):

1. One organization plus `principal`, `key`, `router` and `provider_account` scope intersection; no invented monetary defaults.
2. UTC calendar day/month windows, deduplicated 80% alert notification (or policy `alertThresholdPercent` `1..99`), 100% hard block, and unsettled holds retained across rollover without ever settling from estimates or auto-dropping unknown charges.

## Metrics, windows and scopes

- Metrics are `usd_micros`, `tokens`, `requests_day` and `requests_minute`. Amounts are non-negative safe integers in TypeScript and `bigint` in SQL. USD is always integer micro-USD; no floating-point money or percentages are used.
- Calendar windows reuse Lane A's `utcCalendarDayWindow` (`utc-day:YYYY-MM-DD`) and `utcCalendarMonthWindow` (`utc-month:YYYY-MM`). `requests_minute` uses an explicit deterministic UTC minute bucket key `utc-minute:YYYY-MM-DDTHH:MM` (`floor(nowMs / 60000) * 60000`), never a floating or sliding average.
- `dailyUsdMicros`/`monthlyUsdMicros` map to `usd_micros` day/month; `dailyTokens`/`monthlyTokens` map to `tokens` day/month; `requestsPerDay` maps to `requests_day` day; `requestsPerMinute` maps to `requests_minute` minute.
- Scope kinds are exactly the Lane A five: `org`, `principal`, `key`, `router` and `provider_account`. Duplicate `(scopeKind, scopeId)` entries reject. At most one distinct `org` scope ID is allowed per reservation/ledger operation, and when an explicit organization context (`orgId`) is supplied it must match the `org` scope. Zero `org` scopes remain valid.
- `null` or omitted caps mean explicitly uncapped for that scope/metric and create no ledger requirement. There are no default monetary, token or request caps; `requestsPerMinute`/`requestsPerDay` when non-null must be integers `>= 1`.

## Reservation semantics

- `reserveBudgets(input)` is keyed by a non-empty trimmed `reservationId` and validated against unknown fields and malformed amounts (negative, fractional, NaN, Infinity, unsafe integers).
- Lock ordering: every required ledger key `(scopeKind, scopeId, windowKind, windowKey)` (refined by `metric`) is sorted lexicographically before any transaction-scoped advisory lock, row lock or counter update. The reservation ID is serialized first; window locks are acquired in sorted order, so concurrent multi-scope reservations and settlements cannot deadlock.
- Atomic all-or-nothing holds: inside one transaction every applicable capped scope/metric window is checked with `settled + held + unknown_retained + requested <= cap`. If any key would exceed its cap, no budget window row is created or modified and a structured `denied` outcome returns the blocking scope kind/id, metric, window kind/key, cap, settled, held, unknownRetained, used, requested, projected and remaining (`0`). Zero-amount requirements still check an already-over-cap window.
- Idempotency: replaying the same `reservationId` with identical canonical parameters (request ID, org context, normalized scopes/caps and requested amounts) returns the original recorded reservation outcome with `replayed: true` and no second charge. The canonical payload is digested and stored; replaying the same ID with different parameters fails closed with `reservation_conflict`. Replay does not move the original row to a later window.
- The reservation stores its canonical request, deterministic allocations and payload digest. It records the UTC day/month keys for that reservation; minute allocations are stored explicitly in the allocations so settlement never has to recompute a minute bucket.

## Settlement, unknown retention and rollover

- `settleReservation({ reservationId, actualUsdMicros, actualTokens, settledAtMs })` transitions `held -> settled` only with authoritative non-negative integer usage. Request metrics settle to the held request count. If either metered amount is `null` (unknown), the reservation is marked `unknown_retained` via `markReservationUnknown` instead: every held allocation moves from `held` to `unknown_retained` and no estimated settlement is recorded.
- `releaseReservation({ reservationId, reason, releasedAtMs })` transitions `held -> released` only for proven non-contact/nonbillable aborts, requires a non-empty trimmed reason and never clears an `unknown_retained` reservation (`invalid_state`).
- `reconcileUnknownReservation({ reservationId, authoritativeUsdMicros, authoritativeTokens, reconciledBy, reconciledAtMs, reason? })` is the explicit authoritative resolution of `unknown_retained`. Both authoritative amounts settle to `settled`; both `null` with a non-empty audited reason releases to `released`. One-sided nulls reject. Optional `expectedRevision` enforces monotonic conditional transitions and returns `revision_conflict` on mismatch.
- Rollover invariance: new reservations charge only the current UTC day/month/minute keys derived from `nowMs`. Existing `held` and `unknown_retained` rows from prior windows remain persisted, queryable and counted in outstanding summaries; they are never auto-dropped, zeroed or moved to estimates. Settlement or reconciliation updates the original window's counters.
- Transition replays with identical parameters return `replayed: true` without double posting; conflicting parameters return `reservation_conflict`; invalid state transitions return `invalid_state`. Every window and reservation update advances `revision` by exactly one.

## Alert evaluation and deduplication

- `evaluateBudgetAlert` / `evaluateAndBuildAlerts` use integer binary arithmetic only: `projected * 100n >= cap * BigInt(thresholdPercent)` and hard stop at `projected * 100n >= cap * 100n`. `projected = settled + held + unknownRetained + requestedAmount`. A cap of `0` emits no event at zero projected usage and hard-stops any positive projected usage.
- `alertThresholdPercent` is `1..99`; when a cap is configured and the threshold is omitted it defaults to Lane A's `80`. `100` is always the non-configurable hard stop.
- Events are sanitized structured records with `kind: 'threshold_alert' | 'hard_stop'`, `dedupKey`, scope kind/id, metric, window kind/key, `policyVersion`, `thresholdPercent` (`80`/configured or `100`), `cap`, `settled`, `held`, `unknownRetained`, `projected` and `occurredAt`. They contain no prompt text, response bodies, API keys or secrets.
- Dedup key encoding is a versioned length-delimited tuple of `(scopeKind, scopeId, metric, windowKind, windowKey, thresholdPercent, policyVersion)`; length prefixes make delimiter collisions impossible (for example `scopeId = "a:b"` never collides with another split). `recordBudgetAlertIfNew` validates the event, recomputes the dedup key and inserts with `ON CONFLICT (dedup_key) DO NOTHING RETURNING dedup_key`, so concurrent duplicate triggers report `inserted: true` strictly once. A new `policyVersion`, a new UTC window key or a changed threshold produces a fresh dedup key and can insert once.

## SQL contract (`contracts/sql/guardrail-budgets.sql`)

The standalone PostgreSQL-compatible DDL is deliberately not registered in `migrations/`, changes no migration digest and is not applied to any live database by this change.

- `guardrail_budget_window` has non-deferrable primary key `(scope_kind, scope_id, metric, window_kind, window_key)`, non-negative `bigint` `settled`, `held` and `unknown_retained` defaulting to `0`, `revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1)`, `updated_at timestamptz NOT NULL`, metric/window consistency CHECKs, a partial unique index allowing at most one `org` scope ID per `(metric, window_kind, window_key)`, and a `BEFORE UPDATE` trigger rejecting `NEW.revision <= OLD.revision` (SQLSTATE `23514`).
- `guardrail_budget_reservation` has non-deferrable `reservation_id` primary key, `request_id`, status in `held|settled|released|unknown_retained`, `scopes_json`, nullable non-negative requested/settled micro-USD/token columns, UTC day/month keys, `payload_digest`, monotonic `revision`, reconciliation fields and timestamps. CHECK constraints enforce state invariants (held/unknown retain no settled amounts; settled has both settled amounts; released requires a non-empty reconciliation reason and no settled amounts). A partial index covers `(status, window_day_key) WHERE status IN ('held','unknown_retained')`. A trigger rejects multiple distinct `org` scope IDs in `scopes_json`, and a `BEFORE UPDATE` trigger rejects `NEW.revision <= OLD.revision`.
- `guardrail_budget_alert` has non-deferrable `dedup_key` primary key, strictly validated closed-set scope/metric/window/threshold/policy/kind columns, non-negative `cap`/`settled`/`held`/`unknown_retained`/`projected`, `occurred_at`, a kind/threshold CHECK (`hard_stop` iff `100`, `threshold_alert` in `1..99`) and `UNIQUE (scope_kind, scope_id, metric, window_kind, window_key, threshold_percent, policy_version) NOT DEFERRABLE`.
- All three tables revoke `PUBLIC` privileges. No seed rows, prompts, response bodies or provider keys are stored.

## Downstream Lane C integration boundary

Lane C admission can call `createGuardrailBudgetStore(client).transaction(async (ledger) => ...)` or construct `createGuardrailBudgetLedger(tx)` inside its own transaction. The ledger's `reserveBudgets`, settlement/release/reconciliation and `recordBudgetAlertIfNew` methods run on that single transaction with zero schema rework and deterministic lock order. Lane C must resolve the applicable scope caps from Lane A's effective policy, reserve before calling the selected upstream, settle only from authoritative reported usage, mark unknown on missing metered usage, and surface `denied`/`reservation_conflict` as a hard stop without calling the upstream. Alert delivery transport and management reads/writes remain Lane C's responsibility.

## Lane dependency sequence

1. **Lane A (`guardrail-policy`):** merged in PR `#1294`; pure policy/ZDR contract and helpers.
2. **Lane B (`guardrail-budgets`):** this contract; shared budget ledger, alerts, hard stop and SQL DDL.
3. **Lane C (`guardrail-egress`):** after A, B, PR `#1290`, PR `#1291`, Option A PRs 1-2; wires admission/egress, alert delivery and management reads.
4. **Lane D (`routing-guardrails`):** after C + Option A PR 2.
5. **Lane E (`cache-warm-affinity` / THE-289 PR 3):** after C + THE-290 PR 2 cache-token ledger.
