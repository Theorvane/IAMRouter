# Durable Jev selection evidence storage and management API (#1289 / THE-289 PR 1)

## Issue and problem

- Issue: `#1289` (`THE-289`, Orca item 2017, owner decision `e25935`).
- Problem and affected users: Jev selection currently uses process-local outcome signals, target state and optional health/audit reads. Administrators cannot import reviewed model prices or benchmark tiers, and provider rate-limit headers are not persisted for later selection evidence. This PR adds the additive storage, bounded parser and authenticated management API without wiring runtime selection yet.
- Current behavior and evidence: migration history ends at `021_self_service_models.sql`; provider accounts store encrypted custody and quota configuration only; rate limits are parsed opportunistically by the FreeLLM tier code and discarded. `contracts/sql/self-service-model-grants.sql` and `contracts/sql/lxc125-inference-grants.sql` enumerate every allowed relation and column.

## Scope and expected behavior

- In scope:
  - Additive migration `022_jev_selection_evidence.sql` with `self_service_jev_prices`, `self_service_jev_benchmarks`, and `self_service_jev_quota`, checksummed through the existing migration manifest.
  - Least-privilege grant updates and a narrowed LXC 125 restricted-role validator that permits only quota `INSERT` and the five mutable quota `UPDATE` columns when self-service is explicitly enabled.
  - Account delete, origin-change and credential-replacement invalidation under the existing provider-account admission lock.
  - Bounded `x-ratelimit-{remaining,limit,reset}-{requests,tokens}` parsing via `headersDistinct`, an isolated `onQuotaObservation` callback for successful and `429` responses, and a coalescing quota writer.
  - Authenticated management reads for model evidence and fresh quota observations, plus a strict dry-run-capable import/clear endpoint with ETag CAS and durable audit.
  - Focused tests and contract/plan documentation.
- Out of scope (PR 2): wiring the quota callback or evidence reads into inference selection, vision fail-closed filtering, equal-priority tie-break changes, Jev renderer changes, cache-warm interface, trace redaction changes, management UI panels, and any run against production or LXC 125.
- User-visible behavior and API or data contract:
  - `GET /management/v1/registered-models/evidence?modelId=ID` returns the canonical binding/model revision, price or null, benchmark rows, a stable ETag and per-table availability.
  - `GET /management/v1/provider-accounts/quota-observations?accountId=ID` returns `{available, observations}` with fresh rows only, newest first, at most 100.
  - `POST /management/v1/registered-models/evidence/write` validates a strict JSON body (maximum 32768 bytes), compares the expected ETag while holding the admission lock, audits with `jev-evidence:preview|import|clear`, and supports `dryRun` without data mutation.
  - Missing, denied or malformed optional evidence tables degrade reads and return `503` for management writes. Quota evidence never stores raw headers.
- Permission, secret, usage, and audit effects: all new endpoints require a fresh authenticated management session, same-origin cookie, management headers, CSRF token on POST including preview, and `routing:ReadConfiguration` (reads) or `routing:WriteConfiguration` (writes) on `routing-configuration:organization`. No credentials, prompts, URLs or raw headers are stored or logged. Mutation audit is inserted in the same durable transaction and an audit failure rolls back the mutation.

## Design

- Proposed flow and affected components:
  - Migration and manifest: fixed identifiers and CHECK constraints exactly as specified; no `CREATE ROLE`, no seed data, no unconditional foreign key to optional provider accounts, and no duplicate indexes.
  - Grants: runtime gains quota `INSERT` and column-scoped `UPDATE` plus `SELECT(updated_at_ms)` on `management_provider_accounts`; management gains price/benchmark maintenance and quota delete; LXC receives `SELECT` only, with self-service quota writes permitted only through the explicitly enabled self-service grant application and validator branch.
  - Invalidation: `postgres-builtin-provider-accounts.ts` deletes present evidence rows for the account under `pg_advisory_xact_lock(1284,1)` on delete and origin change, and deletes quota rows on credential rotation. Missing tables are skipped only through `to_regclass`; permission or query failures propagate and roll back the account mutation and audit.
  - Parser/network: `quota-observation.ts` validates single distinct ASCII scalar values, whole safe integers, per-unit reset formats and `remaining <= limit`, defaults to model scope, and allows account-scoped `''` only through an initially empty reviewed provider constant. `sendPinnedJson` invokes the optional callback after status validation and before body reads for `2xx`/`429`; callback throws are swallowed.
  - Evidence store: decimal price strings are validated against the fixed regex before SQL and compared as scale-12 `BigInt`; SQL selects rates as text. A process map coalesces latest quota rows by primary key (capacity 1024, oldest dropped), flushes at most 128 rows per statement from a single unref'd one-second tick with one batch in flight, filters expired rows before write, and discards stale writes on lock contention, account/model mismatch or expiry. Quota writes take `pg_try_advisory_xact_lock_shared(1284,1)` in their own `READ COMMITTED` transaction. Reads and writes use independent `optionalModelMetadata` scopes with bounded waits, table/type/privilege checks and batched `unnest` keys.
  - Management: `jev-evidence-management.ts` validates the strict payloads, resolves the canonical trusted binding, computes the ETag over the canonical binding, model revision and ordered persisted rows (including expired rows, excluding dynamic status), and performs locked CAS with audit inside the mutation transaction.
- Reader-first rollout caveat: migration `022` is appended to the trusted migration manifest and becomes part of exact history and deployment bundle digests. Unmodified `021` binaries cannot start against `022` history because exact migration history and bundle digest checks remain intact. Roll out compatible reader/writer binaries first or keep a `022`-aware rollback binary; do not weaken or bypass pinned `019` guards, exact history checks or bundle digest verification. Reverting to an unmodified `021` binary requires restoring a pre-`022` database snapshot or a separately approved downgrade procedure; dropping the additive tables alone is insufficient while `schema_migrations` contains `022`.
- Alternatives considered and reason for the choice: writing quota rows directly per response would add unbounded database work and log raw header risk; the coalescing map plus bounded flush isolates runtime from optional storage failures. Storing price rates as JavaScript numbers would lose precision; fixed-scale integer comparison and decimal text preserve exactness.
- Open decisions and dependencies: PR 2 depends on this PR and #1288 before runtime wiring and UI. Actual production grants, migration installation and LXC deployment are operator actions outside this PR. Management UI consumption of the API is PR 2 scope.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/self-service-models.md`, `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, `contracts/lxc125-gateway-deployment.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result: adding `test/quota-observation.test.ts` first expects bounded parsing and coalescing behavior and fails because `src/providers/quota-observation.ts` does not exist; migration/store/API tests fail before the additive migration and handlers are implemented.
- Additional success, denial, failure, and edge cases: fresh and `021`-upgrade migration apply; role/grant SQL checks and LXC excess-grant rejection; account delete/origin change/credential rotation invalidation; audit rollback; concurrent stale/duplicate writes; quarantine of invalid/expired rows; partial-body `429` quota observations; malformed/duplicate/joined headers; reset format boundaries; coalescing capacity and flush isolation; management session/origin/CSRF, read-only denial, ETag races, preview invariance, duplicate query keys and missing-table `503`.
- Smallest implementation expected to make the tests pass: additive migration/grants/hooks, parser and callback, coalescing store plus management module and wiring/route limits.
- Refactoring and full-check commands: `npm run typecheck`, `npm run lint`, focused test files, `python3 scripts/check.py`, `npm run compatibility:check`, then `npm run check`.

## Delivery

- Implementation steps: plan and tests first, then migration/grants/hooks, parser/callback, store, management API/wiring, and documentation updates.
- Risks and rollback or recovery: unmodified `021` binaries cannot verify `022` history; incomplete grant installation degrades evidence writes to `503` and quota writes to dropped observations while preserving normal inference; additive tables preserve existing model/router JSONB and historical migration bytes.
- Verification evidence to include in the pull request: red/green focused test results, migration/grant checks, typecheck/lint/planning checks, full local check summary, exact head SHA, CI results, and explicit statement that publication/deployment/LXC 125 are not performed.
