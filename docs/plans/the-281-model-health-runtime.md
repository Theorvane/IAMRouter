# THE-281 Phase 2 Model Health Runtime Plan

## Issue and problem

- Issue: Linear `THE-281` Phase 2 backend follow-up to the merged Phase 1 four-layer model health core (`704a9283`, PR #1264). Base: `Theorvane/IAMRouter` `main` at `f18e87d054fb1e5145842139536e3d8e933d871d`.
- Problem and affected users: Large self-service inventories contain stale, unauthenticated, non-chat, and transiently failing models. Phase 1 added pure policy, an optional PostgreSQL health store, and an opt-in probe runner but no runtime wiring. Live inference still attempts every eligible candidate in order, has no durable failure learning, no verified-200 ranking, no fine-grained modality purpose/opt-in separation, and its audit events discard the safe 404 diagnostics needed to explain fallbacks.
- Current behavior and evidence:
  - `src/gateway/self-service-runtime.ts` resolves enabled candidates without durable health filtering, invokes every candidate in priority order, and does not persist classified upstream outcomes.
  - `src/storage/model-health-store.ts` has a strict health store and bounded read-only audit query, but the query does not require numeric HTTP `200` or the current `routeVersion`, and the upsert carries a long-failure streak into the next short-cooldown failure.
  - `src/providers/model-modality.ts` uses legacy `MODEL_MODALITIES` and does not project the Phase 1 health taxonomy, so `gliner2-pii` and `starcoder2-15b` are neither tagged as specialized non-chat nor consistently separated from chat routing.
  - `src/shared/audit/event-projection.ts` projects failed attempts without 404 diagnostic enums and has no successful `httpStatus: 200` evidence; `src/gateway/self-service-runtime.ts` cannot therefore support verified-200 ranking from real runtime events.
  - `src/providers/direct-chat.ts` rejects several canonical non-usage/non-content 404 shapes that owner decision `e23045` permits for safe unverified fallback.

## Scope and expected behavior

- In scope:
  - Preserve `MODEL_MODALITIES` and SQL checks; project Phase 1 `HEALTH_MODEL_MODALITIES` as registered-model `healthModality`, and its non-`unknown` subset as router `purpose` (default `"chat"`).
  - `chatOptIn?: true` stored in model definition JSONB and covered by the canonical revision, omitted from write input, derived only from audited `allowUnclassified` confirmation, retained on same-binding edits, cleared on disable or rebind. Provider hard blocks always win for chat.
  - Strict router schema with `purpose`, repair defaults, expanded byte accounting, generation CAS, per-router addition/purpose-change validation, preservation of removable legacy mismatches that runtime skips, and config-only non-chat purposes that may reference matching saved (including disabled) models.
  - Layer 1 runtime failure learning through the optional model health store with missing/incompatible -> legacy routing, read-only -> cooldown consumption only, and writable -> read/write behavior. LXC 125 remains SELECT-only.
  - Layer 3 verified HTTP 200 ranking from bounded audit history when audit storage is readable, indexed and carries the strict numeric `200` plus current `routeVersion` markers. Verification uses candidate membership or unique delegated upstream identity within authorized scope; ambiguous, stale or unmarked rows are ignored.
  - Runtime audit enrichment: successful attempts may carry numeric `httpStatus: 200`; failed 404 attempts carry enum-only `diagnosticReason`, `bodyShape`, `contentTypeClass` and `retryBlockedBy`. No raw body text, credentials, prompts or secrets are persisted or logged.
  - Canonical exact-match non-usage/non-content 404 shapes on the non-OpenAI `e23045` path keep `possiblyBilled: true` and `billingGuarantee: 'unverified'`.
  - Contract and documentation updates, including stale pre-Malkuth-2B Jev boundary statements.
- Out of scope:
  - UI/i18n files, `model-router-panel.ts`, `playground-panel.ts`, workflows, deployment files, live `llm.sanhouse.kr`, live keys, migrations, digest changes, new inference endpoints, manual health reset/probe UI, or Phase 1 probe policy changes.
  - Changing LXC 125 privileges, `src/routing/jev-limits.ts` legacy readback, or `docs/routing.md` TypeSafe Choice documentation.
- User-visible behavior and API or data contract:
  - Registered model projections add `healthModality` and `purpose`; router models add strict `purpose` (default `"chat"`) while preserving stored legacy rows.
  - Non-chat purposes are configuration-only; chat discovery hides them and chat invocation rejects mismatches with `400 model_modality_unsupported` after IAM authorization and before Jev/reservation.
  - Health cooldowns skip/deprioritize failing candidates; verified HTTP 200 history breaks equal-priority ties; explicit priority always wins.
- Permission, secret, usage, and audit effects:
  - Existing IAM evaluation order, reservations, usage accounting, audit acknowledgement, `possiblyBilled`, retry dispositions and trace behavior remain unchanged except additive allowlisted metadata.
  - Health rows store only closed enum status/reason metadata; audit diagnostics store only closed enums; raw upstream text is used transiently in memory only for safe classification and discarded.

## Design

- Proposed flow and affected components:
  - `src/providers/model-modality.ts`: apply Phase 1 specialized other/completion heuristics before legacy chat guesses, map them to legacy `unknown` + heuristic fine labels, and export `healthModality`/`purpose` projection and chat-eligibility helpers. Provider evidence always wins.
  - `src/gateway/self-service-models.ts`: strict router `purpose`, save-time purpose omission preservation, strict `chatOptIn` storage/revision/lifecycle, per-router candidate validation, config-only non-chat routers, projection helpers, registry and sync filtering.
  - `src/gateway/self-service-runtime.ts`: optional-table health/audit probes, one `getHealthMap(distinct accounts)` per request, health recheck before liability, non-chat discovery/invocation rejection, health outcome recording after validated completion or effective upstream failure, verified-200 query once for multi-candidate calls, fallback tier adjustment, audit enrichment, and safe enum-only 404 diagnostics.
  - `src/routing/owned-route.ts`: skip duplicate local failure blocking when a durable writer handled health, while retaining latency/probe release and legacy local breaker when health storage is missing or write fails; reset older local blocks on durable reset/ok.
  - `src/storage/model-health-store.ts`: reset streak on long-to-short transition, strict numeric-200 + `routeVersion`/alias filtering before grouping, and bounded target resolution.
  - `src/shared/audit/event-projection.ts`: allowlist `httpStatus: 200` only on succeeded attempts and closed enum 404 diagnostics only on failed attempts.
  - `src/providers/direct-chat.ts`: exact canonical 404 shape allowlist for the non-OpenAI `e23045` path only.
- Alternatives considered and reason for the choice:
  - Making health output part of the resolve fingerprint would prevent same-request fallback after recording a failure; health stays out of the fingerprint and is read/checked separately.
  - Storing raw failure text for diagnosis was rejected; only in-memory classification plus closed enum audit fields are permitted.
  - Reusing global `existingRouterCandidates` for router validation would let legacy mismatches leak into new routers; validation is per router and per purpose change.
- Open decisions and dependencies:
  - Optional `model_health_state` SQL and `gateway_audit_succeeded_time_idx` remain unregistered operational prerequisites; absence fails safe to legacy routing or unverified ranking as specified.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/model-health-runtime.test.ts` with failing cases for projected `healthModality`/`purpose`, `gliner2-pii`/`starcoder2-15b` exclusion and opt-in, strict router purpose/chat-opt-in persistence, optional health SQL modes (absent/read-only/full), failover/cooldown/ranking, strict numeric-200 + `routeVersion` verification, enum-only 404 diagnostics, canonical 404 shapes, and no raw-text persistence. Run it before implementation and record failures against `f18e87d0`.
- Additional success, denial, failure, and edge cases:
  - Update `test/model-modality-classification.test.ts`, `test/self-service-models.test.ts`, `test/self-service-ranking.test.ts`, `test/model-health-store.test.ts`, `test/postgres-gateway-audit.test.ts`, and run embedding/openrouter/direct/LXC regressions. Cover IAM denial precedence, same-binding chat opt-in retention, disable/rebind clearing, legacy mismatch removal, non-chat config-only references, read-only role degradation, race/reset guards, stale/ambiguous audit rows, short streak reset, and failover without fingerprint drift.
- Smallest implementation expected to make the tests pass:
  - Add pure helpers and store/runtime wiring in the allowed write set; no migrations or UI changes.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/{model-health-runtime,self-service-models,self-service-ranking,model-health-store,model-modality-classification,postgres-gateway-audit,embedding-vertical,openrouter-client-paths,model-health-policy,owned-routing,direct-chat,sanhouse-strategy,lxc125-gateway-deployment}.test.ts`
  - `npm run typecheck`, `npm run lint`, Biome on changed TypeScript files, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`.

## Delivery

- Implementation steps:
  1. Write this plan and red tests.
  2. Implement modality projection, self-service schema/validation/runtime, owned-route durable-health handoff, store strict query/streak reset, audit projection and canonical 404 shapes.
  3. Update contracts and docs, run focused and full checks, commit with required trailers, push and open a non-draft PR targeting `main`.
- Risks and rollback or recovery:
  - Health/audit storage are optional and fail safe; removing this change restores legacy routing/discovery without migration rollback. Non-destructive. LXC SELECT-only remains unchanged.
- Verification evidence to include in the pull request:
  - Red/green test output, exact commands and counts, optional/restricted PostgreSQL coverage, changed-file boundary check, and CI state.
