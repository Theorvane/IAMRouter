# Live gateway authority adapters

## Issue and problem

- Issue: #1201; THE-215; follows #1200 / #1203.
- Database-owned startup requires three trusted functions but supplies no live
  implementations. Missing evidence must never become permission or settled money.

## Scope and expected behavior

- Provide PostgreSQL approved per-principal snapshots, a PostgreSQL status source
  composed with the existing health collector, and independent settlement evidence.
- Preserve exact runtime entries, source aliases, candidates, provider scope and
  original observation timestamps. Require explicit authority approval and TTLs.
- No deployment, provisioning defaults, credential writes, custody broker, Jev
  configuration changes, provider probes or client API changes.

## Design

- Optional reviewed SQL contract holds administrator snapshots and independently
  supplied health and settlement evidence. Inference cannot approve its own inputs.
- Snapshot loading compares the complete current identity attachment snapshot with
  its approved pin in one repeatable-read transaction and evaluates existing IAM.
- Reuse runtime approval parsing, destination IDs, policy evaluation, health collector
  and durable reservation settlement types; do not duplicate these interfaces.
- Settlement resolution matches the exact durable reservation and candidate and
  atomically audits and pins first resolution. Identical retries are idempotent;
  changed evidence and receipt/attempt reuse fail closed.
- #1202 owns the trusted deployment factory, actual source writers, restricted SQL
  roles, shared management catalog, ingress/service coexistence and rollback.
- Contract: `contracts/live-gateway-authorities.md`; acceptance: `docs/acceptance.md`.
  No new domain terminology or irreversible architecture decision is needed.

## TDD plan

- First add deterministic public-boundary tests; confirm missing adapter exports RED.
- Cover exact source scope, identity/provider/source drift, expiry, Deny, missing
  records, outages, audit failure, unresolved/estimated settlement and replay.
- Exercise collector missing/stale status, exact destination and cancellation/close.
- Implement the narrow readers and optional SQL; run focused tests, typecheck, lint,
  both management builds, planning checker, compatibility check and full check.

## Delivery

- Open an English PR linking this plan, RED/GREEN evidence and remaining #1202 work.
- Rollback removes adapter composition; retain evidence, reservations and audit.
- Source provenance and source writer privileges must be approved before deployment.

## Regression evidence

- Initial focused RED: missing `live-gateway-authorities.ts` module.
- Lifecycle RED: aborted polling returned `missing-or-insufficient` instead of
  permanently `closed`; run-finally cleanup makes that regression green.
- Freshness RED: expiry during mandatory audit returned an approval instead of
  rejecting; freshness checks after transaction completion make it green.
- GREEN: deterministic catalog, settlement/reconciliation and collector tests.
  Final validation commands and totals are recorded in the PR.
- Full `npm run check`: 12,108 tests, 12,072 passed, 36 skipped, zero failures.
  Typecheck, lint, both requested management builds, planning and pinned compatibility
  checks pass. New TypeScript files have no Biome diagnostics; existing warnings
  elsewhere remain. No unrelated flake was observed.
- Focused related suites: 260 tests, 236 passed, 24 skipped, zero failures.
  Final authority-only rerun: six passed with no skips, including persistent receipt
  replay across resolver instances and a distinct durable attempt.

## PR #1204 independent review follow-up

- Reproduce repeatable-read invisible-conflict and serialization-failure retries with
  deterministic transaction fakes before fixing; preserve complete snapshot validation
  on each bounded retry and never audit a transient conflict as a policy denial.
- Add regressions for expiry audit outcome, invalid audit principal references,
  pre-attempt settlement timestamps, sanitized construction errors and resolution JSON
  constraints. Cover remaining identity, partial denial, lifecycle and money cases.
- Recheck freshness immediately before/after audit; roll back an in-transaction expired
  approval and record denial separately. Document the unavoidable commit/return boundary.
- Rerun focused suites, typecheck, lint, planning, compatibility, both builds and full
  check; push an additive signed-off commit and map findings to evidence on the PR.
- RED: seven authority regressions failed (MVCC/serialization, audit expiry, principal
  injection, construction errors, pre-attempt observation and JSONB shape); a further
  regression reproduced missing denial audit for visible receipt replay.
- Fix: bounded whole-snapshot retry (three attempts), distinguish visible replay from
  invisible pins, shared audit-principal validation, attempt-start lower bound,
  sanitized construction wrappers and object-only resolution JSONB. In-transaction
  expiry rolls back and separately audits denial; post-commit expiry appends denial
  without rewriting history. Fifteen focused authority tests pass.
- Additional RED: the real owned pool adapter strips SQLSTATE, so raw-code-only retry
  failed on sanitized `PostgresUnavailable`. Resolution now retries that sanitized
  boundary too; immutable pins make uncertain-commit retries safe. Deterministic tests
  execute through `adaptPostgresPool` with a fake driver and verify three-attempt
  outage exhaustion. An intermediate full run was superseded after this correction;
  final verification starts with the complete updated module and tests.
- Final GREEN: authority suite 15/15; broader focused run 277 total, 253 passed,
  24 skipped, zero failures. Fresh full `npm run check`: 12,117 total, 12,081 passed,
  36 skipped, zero failures (347 seconds). Typecheck, lint, planning, pinned
  compatibility and both final management builds pass; workspace bundle remains
  235,942 bytes with the previously recorded SHA-256. No unrelated flake observed.
