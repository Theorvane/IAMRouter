# Issue 1295 / THE-300 Lane B: Shared calendar budgets, deduplicated alerts and hard stops

## Issue and problem

- Issue: `#1295` / `THE-300` (owner decisions `e26080`, 2026-12-30). Base: `origin/main` at `3a7dfdee097c05237cd5b9c1820db091cfd72d61` (includes Lane A PR `#1294`).
- Problem and affected users: Lane A defined scoped guardrail policy validation, explicit nullable caps, UTC calendar windows and metadata-only SQL contracts, but there is no shared budget ledger. Gateway admission needs atomic multi-scope holds, idempotent settlements, rollover-safe retention of unknown liabilities, exact 80% deduplicated threshold alerts and a 100% hard stop before any provider call can be charged.
- Current behavior and evidence: Lane A exposes `utcCalendarDayWindow`, `utcCalendarMonthWindow`, scope/cap types and `retainUnsettledHoldsAcrossRollover`. Existing durable reservations cover a separate per-principal routing budget with fixed currency windows, not shared calendar guardrail budgets. `contracts/sql/guardrail-policy.sql` carries a deferred nonblocking P3 from PR `#1294` review `6555179850`: the SQL DNS hostname checks lacked the 253-character total cap and the final-label letter requirement already enforced by `src/policy/retention-evidence.ts`.

## Scope and expected behavior

- In scope:
  - Exactly eight files: new `src/usage/guardrail-budgets.ts`, new `src/usage/guardrail-alerts.ts`, new `contracts/sql/guardrail-budgets.sql`, new `contracts/guardrail-budgets.md`, this plan, new `test/guardrail-budgets.test.ts`, plus the tiny P3 hostname parity edit in `contracts/sql/guardrail-policy.sql` and its paired TS/PGlite tests in `test/guardrail-policy.test.ts`.
  - Confirmed owner decision 1: single organization plus `principal`, `key`, `router` and `provider_account` scope intersection with no invented monetary defaults. `null` or omitted caps stay explicitly uncapped.
  - Confirmed owner decision 2: UTC calendar day/month windows (reusing Lane A helpers) plus an explicit UTC minute bucket for requests-per-minute; deterministic sorted lock ordering; all-or-nothing atomic reservations; idempotent reserve/settle/release/reconcile; unknown liabilities retained across rollover; exact integer threshold math; deduplicated alert keys including `policyVersion`; 100% hard stop.
  - Standalone unregistered PostgreSQL/PGlite DDL with non-deferrable keys, strict CHECK constraints, partial outstanding index, single-org protection, alert dedup uniqueness and monotonic `revision` triggers.
  - P3 parity: both `origin` and `evidence_url` SQL checks reject hostnames longer than 253 characters and final labels without an ASCII letter (including `vendor.1-2`), matching the TypeScript validator.
- Out of scope:
  - No edits to `src/usage/durable-reservations.ts`, `migrations/`, gateway/runtime/admission code, management UI, PR `#1290`/`#1291`/`#1293` or Option A files. No live database or LXC action. No alert delivery transport and no approval, merge or deployment.
  - Lane C still owns transaction wiring inside admission; Lane D owns routing guardrail consumption; Lane E owns cache-warm/affinity integration.
- User-visible behavior and API or data contract:
  - Lane B ships library and SQL contract code only; no HTTP behavior changes. `GuardrailBudgetStore` / `GuardrailBudgetLedger` expose reserve, settle, mark-unknown, release, reconcile, window/reservation inspection, outstanding summary and `recordBudgetAlertIfNew`. `evaluateAndBuildAlerts` is the handoff hook for Lane C.
  - The [budgets contract](../contracts/guardrail-budgets.md) records lock ordering, idempotency, rollover and integer-money rules.
- Permission, secret, usage, and audit effects:
  - Alert events and ledger rows store only validated identifiers, window keys, integer counters and timestamps; no prompt text, response body, provider key or token value. Transitions never settle from estimates and never clear unknown liability without explicit authoritative reconciliation.

## Design

- Proposed flow and affected components:
  - `src/usage/guardrail-budgets.ts`: strict input validation, canonical payload digest, requirement expansion from Lane A scope/cap shapes, sorted deterministic keys, transaction-oriented ledger interface and PostgreSQL/PGlite adapter using transaction-scoped advisory locks plus row locks, `FOR UPDATE` reads, upsert deltas, all-or-nothing hold creation, state-machine transitions, outstanding summary and alert evaluation hook.
  - `src/usage/guardrail-alerts.ts`: integer-only evaluator (`used * 100n >= cap * threshold`) returning `threshold_alert` and `hard_stop` events, collision-free length-delimited dedup key, sanitized event validation and `ON CONFLICT (dedup_key) DO NOTHING` durable recorder.
  - `contracts/sql/guardrail-budgets.sql`: standalone `guardrail_budget_window`, `guardrail_budget_reservation` and `guardrail_budget_alert` tables with constraints, indexes, single-org protection and monotonic revision triggers.
  - `contracts/sql/guardrail-policy.sql`: align `origin` and `evidence_url` hostname checks with the TypeScript 253-character/final-letter-label rules.
  - Tests: offline PGlite execution covering lock order, atomic denial, idempotency, integer boundaries, alert dedup/concurrency, delimiter safety, rollover and unknown reconciliation, SQL invariants and hostname parity.
- Alternatives considered and reason for the choice:
  - Per-gas/per-currency reservation table reuse was rejected; shared guardrail budgets must intersect all five scope kinds with exact UTC day/month keys and retain unknown liability across rollover.
  - Floating-point percentages or letter-based fallback caps were rejected; the owner requires exact integer micro-USD/token math and no invented monetary defaults.
  - Closing unknown reservations through `releaseReservation` was rejected; unknown liability stays retained until explicit authoritative reconciliation.
  - Registering DDL in `migrations/` was rejected; Lane B is a standalone contract and no live database is touched.
- Open decisions and dependencies:
  - Lane C still must wire admission inside its transaction, decide alert delivery transport/recipient routing, expose management reads/writes and update PRD/architecture/acceptance when runtime behavior changes.
  - Lane D still must consume effective policies and budgets in routing; Lane E still must integrate cache-warm/session affinity without overriding caps or ZDR gates.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: [guardrail budgets contract](../contracts/guardrail-budgets.md), [Lane A contract](../contracts/guardrail-policy.md), [Lane A plan](1292-guardrail-policy.md), [SQL budgets DDL](../contracts/sql/guardrail-budgets.sql). Product-wide docs are intentionally untouched under the eight-file boundary.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - `test/guardrail-budgets.test.ts` is written before `src/usage/guardrail-budgets.ts` and `src/usage/guardrail-alerts.ts` exist, so the focused run fails with `ERR_MODULE_NOT_FOUND` (red). The P3 hostname parity test in `test/guardrail-policy.test.ts` fails against the current SQL regex for the 254-character hostname and `vendor.1-2` before the SQL edit.
- Additional success, denial, failure, and edge cases:
  - Deterministic lock ordering and atomic multi-scope denial with zero window mutation; idempotent reservation replay/conflict; uncapped `null`/omitted caps with zero invented defaults; two-scope independent caps; malformed input rejection; exact 80% boundary and hard stop at cap and cap + 1; custom threshold and default 80; concurrent duplicate alerts insert once; new policy version or UTC window emits fresh once; dedup delimiter collision safety; UTC day/month/year and leap-year rollover with held/unknown retention; release rejection for unknown; explicit reconciliation revisions; SQL PK/CHECK/index/trigger/uniqueness invariants; paired TS+PGlite hostname checks for 253/254 characters and `vendor.1-2` on both `origin` and `evidence_url`.
- Smallest implementation expected to make the tests pass:
  - Strict validation and pure helpers, SQL DDL, PGlite-compatible transactional store, alert evaluator/recorder, then the two-line SQL hostname checks.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/guardrail-budgets.test.ts test/guardrail-policy.test.ts`, focused `npx biome check` on the eight files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`.

## Delivery

- Implementation steps:
  1. Record this plan and the budgets contract; keep the eight-file boundary.
  2. Add failing tests first and record the red result.
  3. Implement alerts, budgets and SQL contracts; apply the Lane A SQL hostname P3 parity edit.
  4. Run focused and repository checks; commit with DCO and `Assisted-by: DeepSeek V4.1 Flash`; push `feat/1295-guardrail-budgets` and open a draft PR referencing `Closes #1295` / `THE-300`.
- Risks and rollback or recovery:
  - No runtime enforcement is active until Lane C wires the store; the SQL contract is standalone and unregistered. Rollback removes the new files and reverts the tiny SQL hostname tightening. Advisory locking requires a transaction; the store wrapper opens one and exposes the ledger for Lane C to use inside its own transaction.
- Verification evidence to include in the pull request: red/green focused runs, scoped Biome, typecheck, lint, planning-document check, compatibility check, `git diff --check`, changed-file list against `origin/main` confirming exactly eight files, exact head SHA and draft PR URL.

## Verification record

- Red before implementation: `node --experimental-strip-types --test test/guardrail-budgets.test.ts` failed (0 pass, 1 fail) with `ERR_MODULE_NOT_FOUND` before the Lane B modules existed; the P3 hostname test was added before the SQL edit and failed for the 254-character hostname and `vendor.1-2` checks.
- Green focused run (initial Lane B): `node --experimental-strip-types --test test/guardrail-budgets.test.ts test/guardrail-policy.test.ts` passed 37 tests (9 budgets + 28 policy) with PGlite executing both SQL contracts.
- Round 1 review `6555557830` red: added seven Round 1 regression tests before fixes. The shared single-client `Promise.all` test failed with both 60-unit reservations reserved (2 instead of 1, 120 held across the caps); denied-reservation replay after release, partial-settle transition replay/conflict, mixed `includeSettled: false` filtering and principal isolation, SQL cross-metric/window org isolation and `scopes_json.orgId` mismatch rejection, and `MAX_SAFE_INTEGER` cap + 1 projected alert evaluation all failed as expected.
- Round 1 review `6555557830` green: fixed per-client transaction mutex serialization with explicit multi-connection transaction leasing contract, persisted denied reservation rows with `denial_outcome`/digest replay, persisted transition kind/payload/digest for settle/markUnknown/release/reconcile, corrected outstanding summary filtering and reservation allocation selection, extended single-org SQL/TS invariants across all window buckets and reservation JSON/installed context, and kept exact `bigint` projected math with safe decimal-string serialization beyond `Number.MAX_SAFE_INTEGER`. Focused run passes 44 tests (16 budgets + 28 policy) including PGlite SQL execution.
- Repository checks (Round 1): scoped `npx biome check` on the four TypeScript files passed, full `npm run typecheck` and `npm run lint` exited 0 (existing repository warnings/infos only), `python3 scripts/check.py` passed, `npm run compatibility:check` passed, and `git diff --check` passed.
- Changed files against `origin/main`: exactly the eight files listed in scope, with zero edits to `src/usage/durable-reservations.ts`, migrations, gateway/runtime/UI code or other lanes. The Lane A `#1294` P3 SQL hostname parity changes and its paired tests remain intact.

## Round 2 review 6555942832

Reproduce overlapping five-scope reservations inside one callback and use after callback exit. Queue complete operations per ledger and close it before transaction completion. Exercise empty and non-org scopes, replay a non-org denial, and race first org writers on disposable PostgreSQL. Accept absent or JSON null org identity only without org entries and claim a persistent singleton from both write paths. Test exact outstanding totals across UTC days and validate alert inputs at and above the PostgreSQL bigint limit. Keep the existing SQL bigint columns and the Lane A parity files unchanged.

- Red on 8f26d110: seven new PGlite cases failed (both reservations admitted, three JSON null errors, a conflicting window accepted after a reservation-only claim, rounded totals and overflow reaching SQL). The separate manual BEGIN/COMMIT adapter test also reproduced an escaped ledger read. PostgreSQL 17 admitted the competing monthly token reservation without waiting for the uncommitted daily USD writer.
- Green: 52 focused tests passed (24 budgets and 28 policy). The reversed-order callback reserved one request, denied one and held 60 in all 25 windows. Zero-org replay left the singleton empty. Summary totals returned `"9007199254740993"` and alert validation rejected overflow before SQL.
- Disposable PostgreSQL 17.12: verified blocking with `pg_blocking_pids` across window/window, reservation/reservation and mixed first writers. All three rejected a different org after commit with SQLSTATE 23514, admitted the same org after commit and admitted a different org after rollback. Zero-org replay, shared-ledger reservations and contract reapplication passed. Removed the disposable cluster.
