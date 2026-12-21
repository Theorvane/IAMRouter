# Live gateway database bindings

## Issue and problem

- Issue: #1200; THE-215; related custody scope #1163.
- Main at `7e1ee16e` has an owned runtime but no deployed source implementations.
- Database provider secrets, reservation binding and latest Jev settings must compose
  without a separate broker or an environment token overwriting saved configuration.

## Scope and expected behavior

- First cohesive slice: database credential and Jev bindings, shared catalog, and
  migrated owned listener startup using those bindings.
- No provisioning, environment credential fallback, ingress change, deployment,
  principal grants, fabricated healthy evidence or settlement evidence.
- Existing IAM, health TTL, reservation and mandatory audit remain authoritative.

## Design

- Explicit binding credential reference and version ID; decrypt a canonical 32-byte
  hex value with the existing encrypted store and protected wrapping-key file.
- Restrict inference resolution to explicitly approved provider credential references;
  never expose the reservation binding credential through that resolver.
- Load the database Jev record on each request. Recheck its exact configuration before
  token resolution so an old client cannot send a newly rotated token to an old endpoint.
- Share the catalog's approval and health ports with inference. No new HTTP authority.
- Remaining dependencies: approved principal snapshots, live health source/TTL and
  settlement provenance, operator bootstrap and FreeLLMAPI coexistence/ingress.
- See `contracts/live-gateway-database-bindings.md`; no new domain terms or ADR needed.

## TDD plan

- RED: first four focused behaviors fail against fail-closed placeholder exports;
  process-mode selection then fails with zero starts instead of one; invalid config
  later demonstrates an unwanted DB open (one instead of zero). A SELECT-only role
  then reproduces token fencing failure with a row lock; a read-only repeatable-read
  snapshot makes that test green without broadening privileges.
- GREEN: encrypted round trip; missing/invalid/disabled binding; provider allowlist;
  Jev disabled/missing/update/endpoint drift; storage failure; startup cleanup.
- Reuse existing owned catalog tests for sourceAlias, IAM and health TTL invariants.
- Run focused tests, both builds, typecheck, lint, planning checker, compatibility
  check and the full check command; record exact results in the PR.

## Delivery

- Add tests, bindings, startup wrapper, contract and rollout blocker audit.
- Rollback: stop the new listener and retain the previous ingress and FreeLLMAPI;
  preserve ciphertext, usage and audit. No secret rotation or database writes here.
- This slice alone is not a declaration that LXC 125 is ready for cutover.
- Exact remaining scopes are tracked in #1201 (authority adapters) and #1202
  (actual LXC 125 composition/coexistence).
