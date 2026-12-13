# Validation-only owned gateway startup

## Issue and problem

- Issue: #1153
- Owned routing startup currently applies migrations on the runtime connection, preventing restricted runtime startup.

## Scope and expected behavior

- Add an explicit validation-only startup seam with a pinned complete bundle and exact system identifier/database OID check on the runtime connection.
- Require an unforgeable, single-use prevalidated connection handoff; close on validation/startup failure and idempotent shutdown.
- Preserve installed migrated startup. No supervisor integration, factory, credentials, deployment, provider authority, HTTPS origin changes or inference cutover.
- No new IAM, audit, usage, secret or external API permissions. Runtime must have approved catalog/history reads; this does not establish operational grants.

## Design

- Load the complete manifest, verify its digest, open once, validate target and complete existing migration history in a read-only transaction, then mint a private connection-bound handoff.
- Startup consumes the handoff instead of accepting a migration bypass boolean. It cannot reopen another database.
- Keep connection ownership explicit, including an abandonment close operation before startup.
- Reuse installed server lifecycle and owned handler composition.
- Contract: contracts/owned-validation-startup.md. Acceptance: docs/acceptance.md. No unresolved product decisions are settled here.

## TDD plan

- First public-boundary test expects validation-only startup with no DDL and authenticated-boundary denial to work; missing API is RED.
- Cover forged/reused/closed handoff, digest mismatch, missing/wrong/extra history, wrong/missing target, read failure, bind/handler failure, and cleanup.
- Retain installed migration regression tests. Run focused tests then npm run check.
- Native disposable PostgreSQL test uses synthetic least-privilege runtime if local tooling permits; no real target access.

## Delivery

- PR #1155 review follow-up: capture the prepared handle once and consume that exact registry key before reading other caller properties; snapshot supported ports inside an ownership-aware sanitized error boundary. Regressions must deny accessor-induced replay and close exactly once when a supported enumerable getter throws. Preserve the same-adapter, not lifetime physical-session, guarantee.

- Add tests, record RED, implement minimum seam, record GREEN, update contracts and acceptance, run checks and publish a reviewable PR.
- Risks: preflight is startup validation, not a deployment fence; trusted connection adapter and bundle pin custody remain external prerequisites.
- Rollback: use existing installed entrypoint; this seam alone enables no inference cutover.
