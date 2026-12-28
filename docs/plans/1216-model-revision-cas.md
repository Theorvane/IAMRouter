# Implementation Plan: Atomic Expected-Revision CAS for Self-Service Model Updates (#1216)

## Issue and problem

- Issue: `#1216`
- Problem and affected users: Management administrators editing a registered self-service model's settings can silently overwrite concurrent changes made by another administrator between the preflight read and the `POST /management/v1/registered-models/write` (`action: "update"`) request, including concurrent enable/disable transitions.
- Current behavior and evidence: PR #1215 review 6474555978 and PR #1219 confirmed that client-side preflight reconciliation narrows the race window, but `src/gateway/self-service-models.ts` performs an unconditional overwrite on `action: "update"` with no expected-revision comparison.

## Scope and expected behavior

- In scope:
  - Deterministic, migration-free per-model `revision` projection on `GET /management/v1/registered-models` (both unpaged and paged responses) and strictly monotonic `updated_at_ms` advancement on model updates in `self_service_registered_models`.
  - Atomic `expectedRevision` compare-and-swap (CAS) on `POST /management/v1/registered-models/write` (`action: "update"`) inside the PostgreSQL transaction lock (`FOR UPDATE`) and guarded SQL `UPDATE ... WHERE` predicate.
  - Structured HTTP `409` conflict response (`{ error: "conflict", reason: "model_revision_conflict", current: ProjectedRegisteredModel }`) carrying the authoritative current model state without secrets, plus durable `conflict` audit recording.
  - Conflict handling in both management consoles (built-in and shadcn via `mountModelRouterPanel`, EN/KO, desktop/mobile) that sends `expectedRevision` on settings saves, reconciles the authoritative current model state on `409`, preserves the administrator's unsaved draft edits, displays both overlapping field conflicts and concurrent external changes (such as enablement flips), and requires explicit review (`Keep my values` or `Discard edits`) before saving again.
  - Additive EN/KO i18n error-code entries in `src/management/i18n/en.ts` and `src/management/i18n/ko.ts`.
  - Focused restricted-role PostgreSQL concurrency/stale-revision tests and panel/browser regressions for both consoles.
- Out of scope:
  - Schema migrations or PostgreSQL role/grant changes (`self_service_registered_models` already stores `definition` and `updated_at_ms`).
  - `src/gateway/lxc125-gateway-deployment.ts` and Playground panel files (`src/management/playground-panel.ts`).
  - Router CAS (`expectedGeneration` already exists on `POST /management/v1/router-models/save`).
- User-visible behavior and API or data contract:
  - `GET /management/v1/registered-models` projects read-only `revision` (64-char lowercase hex SHA-256 of canonical `definition` and `updated_at_ms`) on every returned model without altering stored `definition` JSONB.
  - `POST /management/v1/registered-models/write` (`action: "update"`) accepts optional `expectedRevision` (64-char lowercase hex) for clear backward compatibility with older clients during rollout; malformed values return `400`, and any stale or non-matching `expectedRevision` fails closed with `409` `{ error: "conflict", reason: "model_revision_conflict", current }`. Both management consoles always send `expectedRevision` whenever the server reports `revision`.
  - On `409`, both consoles retain the open Settings draft, update the saved baseline to the authoritative state, surface conflicting and concurrently changed fields (including `Enabled`), disable `Save settings` until explicit confirmation (`Keep my values`) or `Discard edits`, and never auto-retry writes.
- Permission, secret, usage, and audit effects:
  - Preserves existing session auth, CSRF, `routing:WriteConfiguration` IAM, restricted-role PostgreSQL boundaries, and durable audit logging (`conflict` outcome on stale `expectedRevision`, `not_found` on concurrent deletion).
  - Never includes provider credentials, secrets, or raw SQL errors in `revision` or `409` responses.

## Design

- Proposed flow and affected components:
  - `src/gateway/self-service-models.ts`:
    - Add `computeModelRevision(model, updatedAtMs)` hashing `[String(updatedAtMs), canonicalModelValue(model)]` with SHA-256.
    - Stamp `updated_at_ms` from the durable transactional audit identity sequence (`MODEL_VERSION_BASE + eventId`, with `GREATEST(..., updated_at_ms + 1)` on updates) across `create`, `update`, `set-enabled`, `activate`, `deactivate`, and `synchronizeModels`, preventing both same-millisecond ABA collisions and delete/bulk-remove + recreate revision reuse with zero schema or grant changes.
    - Project `revision` in `listProjectedModels` and `listModelPage` without adding `revision` to the strict stored `registeredModelSchema`.
    - Add optional `expectedRevision` to `writeSchema`'s `update` branch; inside `durable.transaction` under `lock(tx)` and `SELECT ... FOR UPDATE`, compare `currentRevision` with `expectedRevision` in constant time, and execute an atomic conditional `UPDATE ... WHERE model_id=$1 AND updated_at_ms=$5::bigint AND definition=$6::jsonb RETURNING updated_at_ms::text`. On mismatch, throw `SelfServiceError(409, 'model_revision_conflict', { current })` with the authoritative `ProjectedRegisteredModel`.
  - `src/gateway/builtin-management-http.ts`:
    - Preserve existing audit handling for `409` (`conflict`), evaluate `routing:ReadConfiguration` (`operations.authorizeProviderAccounts(actor, 'list')`) before including `current`, and return a minimal audited `409` `{ error: "conflict", reason: "model_revision_conflict" }` without `current` for write-only or read-denied callers.
  - `src/management/model-router-panel.ts`:
    - Validate optional `revision` on parsed models (`parseModelRow`) and keep it out of `wireModel`.
    - Send `expectedRevision: beforeBase.revision` on `action: "update"` when `revision` is present.
    - Catch `409` `model_revision_conflict` (and plain `409`), reconcile authoritative `current` state (and read back `registered-models`), keep the original pre-conflict baseline (`conflictBase`) while the conflict is active and recompute external differences whenever saved state is accepted (dropping reverted warnings while preserving draft edits and explicit review), disable `Save settings` until explicit `Keep my values` or `Discard edits`, and render clear EN/KO guidance in both desktop and mobile layouts.
  - `src/management/i18n/en.ts` and `src/management/i18n/ko.ts`:
    - Add `error.code.model_revision_conflict` in both dictionaries.
  - `contracts/self-service-models.md` and `docs/acceptance.md`:
    - Document the revision projection, atomic `expectedRevision` CAS semantics, structured `409` response, backward compatibility boundary, and console conflict UX.
- Alternatives considered and reason for the choice:
  - Adding a new `revision bigint` column via migration `022`: rejected because `lxc125-gateway-deployment.ts` pins migration manifests/digests and must not be modified in this scope, and `updated_at_ms` + canonical `definition` already provides strict monotonicity and collision resistance with zero schema or grant changes.
  - Requiring `expectedRevision` unconditionally on all `update` requests: rejected as an unannounced breaking change for rolling upgrades and legacy API callers; instead, optional `expectedRevision` preserves rollout compatibility while both consoles always send it and any supplied stale/malformed value fails closed.
- Open decisions and dependencies:
  - None blocking implementation; strict mandatory `expectedRevision` for non-console API callers can be evaluated in a future major contract revision after rolling clients upgrade.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - [Self-service models contract](../../contracts/self-service-models.md)
  - [Acceptance scenarios](../acceptance.md)

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Restricted-role PostgreSQL regression in `test/self-service-models.test.ts`: create a model, read its projected `revision`, concurrently disable it (and also test concurrent settings edit and same-millisecond ABA enable/disable), then submit an `update` with the stale `expectedRevision` through both `writeModel` and HTTP `POST /management/v1/registered-models/write`. Expected red result: stale `update` returns `200` and overwrites `enabled: false` back to `true` (or rejects `expectedRevision` as an unrecognized key).
  - Panel/console regression in `test/model-router-panel.test.ts`: simulate an intervening admin disable and an intervening admin settings change between preflight GET and POST in EN/KO, plus browser/shadcn mount verification. Expected red result: `Save settings` sends no `expectedRevision` and silently overwrites or fails to surface the conflict with preserved draft edits.
- Additional success, denial, failure, and edge cases:
  - Matching `expectedRevision` succeeds and advances `revision`.
  - Same-millisecond ABA (`true -> false -> true`) advances `revision` and still rejects stale `expectedRevision`.
  - Concurrent deletion returns `404` and does not recreate the row.
  - Malformed `expectedRevision` returns `400`; missing `routing:WriteConfiguration` still returns `403` before CAS; failed audit still rolls back.
  - Conflict response contains authoritative current model (with updated `revision` and `enabled`) and never contains provider credentials.
  - Both built-in and shadcn console mounts (`SelfServicePanel.tsx` / `mountModelRouterPanel`) surface the conflict, retain draft edits, block save until `Keep my values`, and succeed on subsequent save with the updated revision.
- Smallest implementation expected to make the tests pass:
  - Revision computation + monotonic `updated_at_ms` + conditional `UPDATE` CAS in `src/gateway/self-service-models.ts`, structured `409` body forwarding in `src/gateway/builtin-management-http.ts`, and Settings CAS conflict handling in `src/management/model-router-panel.ts` + i18n keys.
- Refactoring and full-check commands:
  - Focused tests (`test/self-service-models.test.ts` with and without local PostgreSQL socket, `test/model-router-panel.test.ts`, `test/self-service-ranking.test.ts`, `test/i18n*`), `npm run typecheck`, `npm run lint`, management builds, `python3 scripts/check.py`, `npm run compatibility:check`, and `npm run check`.

## Delivery

- Implementation steps:
  1. Write plan and update `contracts/self-service-models.md` and `docs/acceptance.md`.
  2. Add failing restricted-role PostgreSQL and panel/console regression tests (record red output).
  3. Implement backend revision projection and atomic CAS in `src/gateway/self-service-models.ts` and HTTP 409 response wiring in `src/gateway/builtin-management-http.ts`.
  4. Implement Settings conflict handling in `src/management/model-router-panel.ts` and additive i18n keys in `src/management/i18n/en.ts` and `ko.ts`.
  5. Run restricted-role PostgreSQL tests, browser/panel regressions, builds, and full `npm run check`.
  6. Commit with authorized DCO sign-off and open PR targeting `main`.
- Risks and rollback or recovery:
  - Rolling deployment: newer browsers omit `expectedRevision` only when talking to an older server that does not project `revision`; older browsers continue working against a newer server until reloaded.
  - Rollback is non-destructive because no schema migration, grant change, or stored JSONB key change is introduced.
- Verification evidence to include in the pull request:
  - Red/green test output for restricted-role PostgreSQL CAS and both console surfaces (EN/KO).
  - Typecheck, lint, management build, `python3 scripts/check.py`, `npm run compatibility:check`, and full `npm run check` outcomes.
