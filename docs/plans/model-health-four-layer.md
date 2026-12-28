# Model Health Four-Layer Exclusion and Capability-Aware Plan

## Issue and problem

- Reference: Linear `THE-281`, Owner decision `feb5d038`, Orchestrator item `1861`, IAMRouter PM item `1862`.
- Branch/plan naming note: `CONTRIBUTING.md` specifies `<type>/<issue-number>-<topic>` and `docs/plans/<issue-number>-<topic>.md`. Because no GitHub issue exists yet for Linear `THE-281`, this Phase 1 standalone PR uses an explicitly documented exception (`feat/model-health-phase1-core` and `docs/plans/model-health-four-layer.md`). Phase 2/3 follow-ups should cross-reference a GitHub issue once opened.
- Base commit: `Theorvane/IAMRouter` `main` at `3216e60c58e46b51a34601b412af0fd52ceba456`.
- Problem and affected users: Large self-service catalogs (2,218+ discovered models across free-tier and account-scoped providers) contain stale, unauthorized, non-chat (embeddings, rerank, image, STT/TTS, completion-only, NER/PII), and transiently rate-limited models. Without structured health tracking and capability pre-filtering, routers repeatedly attempt unusable candidates, increasing latency, error rates, and avoidable quota/billing risk.
- Current behavior and evidence:
  - `src/providers/model-modality.ts` provides catalog-time modality classification, and `src/routing/target-state.ts` tracks in-memory transient circuit-breaker state (`rate-limit`, `server-error`, `timeout`, `network`).
  - `src/routing/failure-disposition.ts` stops on unverified 404/403/400/422 errors without persisting durable cooldowns across restarts.
  - `migrations/003_gateway_audit.sql` defines `gateway_audit_events` with `(event_id, occurred_at_ms, kind, request_id, principal_id, credential_id, policy_versions, details)`. Successful attempts emit `kind = 'attempt'` or `kind = 'delegated-attempt'` with `details->>'outcome' = 'succeeded'`, `modelAlias`, `candidateId` (managed) or `upstreamModelId` (delegated), without an `account_id` column.

## Role separation rule (2026-12-24)

This plan strictly honors the separation between **Models** and **Routing**:

- **Models** owns enablement, modality tags, manual opt-in overrides for non-chat/unknown entries, health badges (`ok`, `not_found`, `unauthorized`, `rate_limited`, `non_chat`, `error`, `unverified`), cooldown visibility, manual reset/re-probe controls, and opt-in billing-risk-confirmed probes.
- **Routing** owns selection strategy (`priority`, `weighted`, `latency`, `jev`), fallback stages, candidate ordering (explicit user priority first, then `verified` HTTP 200 history ahead of `unverified` on ties), and skipping cooling-down or excluded candidates. Routing never silently re-enables a disabled model or bypasses IAM evaluation.

## Four-layer architecture

1. **Layer 1 — Failure learning (reactive cooldowns)**
   - Long cooldown (default 24h, configurable, clearable by manual re-probe/reset) for `not_found` (404), `unauthorized` (403/401), and `non_chat` (400/422 modality mismatch).
   - Short circuit-breaker cooldown (30s -> 1m -> 2m -> 5m backoff, capped `Retry-After`) for transient `rate_limited` (429), `5xx`, timeout (408/timeout), and network errors.
   - Closed-set `reason_code` values only; never stores raw upstream messages, prompts, responses, or credentials.
2. **Layer 2 — Metadata and modality pre-filter**
   - Pure taxonomy: `chat`, `embeddings`, `rerank`, `image`, `audio-stt`, `audio-tts`, `completion`, `other`, `unknown`.
   - Metadata-first classification using explicit `/models` capability hints (`architecture`, `output_modalities`, `modalities`, `pipeline_tag`, `task`, `type`, `endpoints`, `capabilities`), followed by deterministic ID heuristics (handling `gliner2-pii`, `starcoder2-15b`, `embed`, `rerank`, `whisper`, `tts`, `dall-e`, `flux`, `sdxl`, etc.).
   - Non-chat models are excluded by default from chat routers while remaining visible and tagged on Models with explicit manual opt-in.
3. **Layer 3 — Success-history ranking (passive verification)**
   - Bounded read-only query over existing `gateway_audit_events` HTTP 200 successes (`kind IN ('attempt', 'delegated-attempt') AND details->>'outcome' = 'succeeded'`).
   - Marks matching targets as `verified` and ranks them ahead of `unverified` models when explicit user priority is equal or unspecified. Explicit user priority always wins.
4. **Layer 4 — Opt-in rate-limited `max_tokens: 1` probe**
   - Disabled by default; never auto bulk-probes all 2,218+ models.
   - Fails closed unless `confirmBillingRisk: true` is explicitly passed.
   - Enforces per-account concurrency=1, per-account rate limit (min interval), bounded batch size cap (default 20, hard max 100), `AbortSignal` cancellation, and injected origin/SSRF validation.
   - Optional background scheduler helper defaults to disabled.

## Phased delivery and zero-overlap boundary

### Phase 1 (this branch: `feat/model-health-phase1-core`)

Standalone new files only; **zero edits** to any existing runtime, UI, routing, audit, or migration file:

- In scope:
  - `docs/plans/model-health-four-layer.md` (this plan)
  - `contracts/model-health.md` (complete 4-layer contract)
  - `contracts/sql/model-health.sql` (optional idempotent DDL, NOT registered in runtime migrations)
  - `src/routing/model-health-policy.ts` (pure classifier, modality helper, ranking comparator, cooldown/badge helpers)
  - `src/storage/model-health-store.ts` (PostgreSQL store on `PostgresConnection` + bounded read-only `gateway_audit_events` query)
  - `src/gateway/model-health-prober.ts` (opt-in `max_tokens: 1` probe runner and default-disabled scheduler helper)
  - Focused TDD tests: `test/model-health-policy.test.ts`, `test/model-health-store.test.ts`, `test/model-health-prober.test.ts`
- Out of scope (zero-overlap with 5 active parallel PRs: #1206, #1216, #1223, focus-ring CSS, and Jev 422/404 retry/fallback order):
  - `src/gateway/lxc125-gateway-deployment.ts`
  - `src/gateway/self-service-models.ts`
  - `src/gateway/self-service-runtime.ts`
  - `src/providers/direct-chat.ts`
  - `src/providers/model-modality.ts`
  - `src/routing/jev-limits.ts`, `owned-strategy.ts`, `sanhouse-choice.ts`, `routing-trace.ts`, `plan-route.ts`
  - `src/shared/audit/event-projection.ts`
  - `src/management/**`
  - `src/storage/postgres-migrations.ts` and all `migrations/*.sql`

### Phase 2 (after Jev 422/404 retry/fallback PR lands)

Exact planned integration points:

1. `src/gateway/self-service-runtime.ts`:
   - Wire `createModelHealthStore(connection)` with optional-table probing (`to_regclass('model_health_state')`, mirroring `src/gateway/optional-model-metadata.ts`) so deployments without the optional DDL degrade cleanly.
   - Feed upstream outcomes through `classifyModelHealthFailure` into `recordHealthResult` after each attempt, keeping `direct-chat.ts` error classification aligned.
   - Pass active health/cooldown snapshots and Layer 3 `verified` flags into candidate planning while preserving IAM evaluation order (authenticate -> resolve candidates -> evaluate policy -> check limits -> call upstream).
2. `src/routing/plan-route.ts` and `src/routing/owned-strategy.ts`:
   - Exclude cooling-down candidates (recording `cooldown` / `unhealthy` in `routing-trace.ts` exclusions).
   - Apply `compareModelHealthPriority` as the deterministic tie-breaker when explicit user priority is equal or unspecified.
   - Exclude Layer 2 non-chat candidates from chat routers unless manually opted in.
3. `src/providers/model-modality.ts` and `src/providers/direct-chat.ts`:
   - Reconcile any extra ID heuristics (e.g., `gliner2-pii`, `starcoder2-15b`) between `model-health-policy.ts` and `model-modality.ts` into a single canonical source to avoid drift.
   - Emit safe closed-set modality-mismatch signals for 400/422 responses without exposing raw upstream text.
4. `src/shared/audit/event-projection.ts`:
   - Decide whether to add optional `accountId` / `modelId` fields to `attempt` events so Layer 3 does not need secondary joins against `self_service_registered_models`.

### Phase 3 (after #1216, #1223, and focus-ring CSS PRs land)

Exact planned integration points:

1. `src/gateway/self-service-models.ts` and `src/gateway/builtin-management-http.ts`:
   - Expose read-only health badge projections and `verified` flags on Models endpoints.
   - Add administrator-authorized endpoints for manual cooldown reset and opt-in `confirmBillingRisk: true` bounded probes, reusing `resolvePublicEndpoint` / `isSafePublicHttpsOrigin` / destination policy for SSRF/origin validation.
   - Persist manual opt-in overrides for non-chat/unknown models with management audit logging.
2. `src/management/**`:
   - **Models UI**: display status badges (`ok`, `not_found`, `unauthorized`, `rate_limited`, `non_chat`, `error`, `unverified`), cooldown expiry, modality tags, manual opt-in toggle, reset button, and explicit billing-risk confirmation modal for bounded probes.
   - **Routing UI**: show health/verified indicators as read-only strategy context and skip non-chat candidates by default while keeping enablement/reset controls exclusively on Models.
3. `src/gateway/lxc125-gateway-deployment.ts`:
   - Add optional grant-check awareness for `model_health_state` if installed (never mandatory for rollback compatibility).

## Open decisions

- **Canonical `account_id` in `gateway_audit_events`**: Today, `gateway_audit_events` stores `modelAlias` and `candidateId` / `upstreamModelId` inside `details` JSONB without `account_id`. Phase 1 uses a caller-supplied `resolveTarget` mapper; Phase 2 must decide between joining against `self_service_registered_models` or extending audit projection.
- **Modality classifier unification**: Phase 1 duplicates lightweight modality heuristics inside `src/routing/model-health-policy.ts` to keep zero overlap with `src/providers/model-modality.ts`. Phase 2 should unify them behind one canonical module.
- **Probe cadence & billing limits**: Background probe scheduling remains disabled by default; any default production cadence, max probes/day, or dedicated non-inference probe token budget requires separate owner approval.

## Permission, secret, usage, and audit effects

- Phase 1 makes **no** runtime, authentication, authorization, usage-ledger, or migration changes.
- All SQL objects in `contracts/sql/model-health.sql` execute `REVOKE ALL ... FROM PUBLIC` and require explicit least-privilege grants.
- No provider API keys, user tokens, prompts, or raw upstream response bodies are logged, persisted, or returned by any Phase 1 module.
- Probes send only a minimal `max_tokens: 1` synthetic message and fail closed without explicit `confirmBillingRisk: true`. Because even a `max_tokens: 1` request may incur provider billing or consume quota (e.g., RPD/RPM), callers and Phase 3 UI must disclose that risk explicitly before enabling probes.

## TDD plan

1. **Red phase**: Write focused test files (`test/model-health-policy.test.ts`, `test/model-health-store.test.ts`, `test/model-health-prober.test.ts`) importing the new standalone modules; run `node --experimental-strip-types --test test/model-health-*.test.ts` and record `ERR_MODULE_NOT_FOUND` failures.
2. **Green phase**: Implement `src/routing/model-health-policy.ts`, `src/storage/model-health-store.ts`, and `src/gateway/model-health-prober.ts` with the smallest strict TypeScript code satisfying all cases.
3. **Refactor and verify**: Run `npm run format`, focused tests, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `npm run check`.

## Review 6525586159 remediation notes

- **P1 timer overflow**: Exported `MAX_SAFE_TIMER_MS` (`2_147_483_647`), rejected out-of-range `intervalMs`/`minIntervalMs` with `RangeError`, and chunked `defaultSleep` waits with deadline rechecks.
- **P1 synchronous target snapshot**: `runBatch` copies the target list and primitive fields (`accountId`, `modelId`, `origin`) synchronously before any `await`.
- **P2 freshness preservation**: `recordHealthResult` and `resetHealth` use atomic `ON CONFLICT ... WHERE` / `UPDATE ... WHERE` CTEs to reject older observations and preserve retained rows with deterministic tie-break rules (`manual_reset` > live `runtime`/`probe` > `audit_backfill`; live non-`ok` beats live `ok`).
- **P2 unsupported input vs. non-chat**: Narrowed `CHAT_UNSUPPORTED_MODEL_PATTERN` so request-specific errors like `"Unsupported modality: image. Text only."` stay short-cooldown `error` instead of 24h model-wide `non_chat`.
- **P2 explicit chat capability & endpoint order**: Checked `capabilities.chat === false` before generic `text` output and evaluated the full normalized endpoint set before inferring eligibility.
- **P2 unambiguous success**: Transport failures (`timeout`/`networkError`) take precedence over `httpStatus`; only exact HTTP `200` returns `ok`.
- **P2 cancellation after validation**: Rechecked `AbortSignal` after `validateOrigin` (both success and throw paths) and before dispatch.
- **P2 scheduler tick failures**: Caught both sync throws and async rejections inside `setInterval`, emitting only safe code `'tick_failed'` and always clearing `running`.
- **P2 audit scan bound**: Documented that `scanLimit` bounds aggregation input rows unless the optional partial index `gateway_audit_succeeded_time_idx` is installed, and verified the index-backed plan with PGlite `EXPLAIN ANALYZE`.
- **P3 closed-set reason codes**: Exported `MODEL_HEALTH_REASON_CODES` / `isModelHealthReasonCode` and enforced the identical `IN (...)` allowlist in policy, store, and `contracts/sql/model-health.sql`.

## Review 6525677228 Round 2 remediation notes

- **P2 READ COMMITTED snapshot consistency** (`src/storage/model-health-store.ts`): Replaced single-statement fallback CTEs in `recordHealthResult` and `resetHealth` with a fresh separate `SELECT` when the guarded write returns 0 rows (retrying once on concurrent delete), preventing stale pre-wait reads and concurrent-insert `no row` throws. Verified on two real local PostgreSQL 17 connections at `READ COMMITTED`.
- **P2 model-level chat rejection** (`src/routing/model-health-policy.ts`): Removed broad `"not supported on /v1/chat"` match so `"Image input is not supported on /v1/chat/completions. Text only."` remains short-cooldown `error` (`http_422`).
- **P2 async `onTickError` rejection** (`src/gateway/model-health-prober.ts`): Caught promise rejections returned by `onTickError` in addition to synchronous throws so async observers cannot crash the process or stall subsequent ticks.
- **P3 cap-before-copy snapshot** (`src/gateway/model-health-prober.ts`): Checked `targets.length > maxBatchSize` before reading/copying any entry and bounded the copy loop.
- **P3 oversized endpoint sets & `chat:false` modality preservation** (`src/routing/model-health-policy.ts`): Added `classifyEndpoints` (scans up to 256 entries, fails closed order-independently above 256) and preserved explicitly declared non-chat modalities (e.g., `embeddings`) when `capabilities.chat === false`.

## Review 6525828418 Round 3 remediation notes

- **P2 unqualified model-level chat rejection** (`src/routing/model-health-policy.ts`): Anchored `CHAT_UNSUPPORTED_MODEL_PATTERN` to require sentence/clause termination (`[.!;]` or EOF) so qualified feature restrictions (`"This model doesn't support chat completions with images."`, `"This model does not support chat completions with tools enabled."`) remain short-cooldown `error` (`http_422`), while unqualified `"This model does not support chat completions."` remains 24h `non_chat`.
- **P3 endpoint size bound & specific non-chat priority** (`src/routing/model-health-policy.ts`): Checked endpoint-list size bounds (`> 256`) before returning generic `output_modalities: ['text']` chat inference, and preferred specific non-chat label/endpoint declarations (e.g., `/v1/completions` -> `'completion'`) over generic `text` output when `capabilities.chat === false`.

## Review 6525995751 Round 4 remediation notes

- **P2 complete-message rejection evaluation** (`src/routing/model-health-policy.ts`): Replaced substring matching with `^...$` anchored complete-statement matching after `.trim()` plus a feature/input qualification guard (`FEATURE_QUALIFICATION_PATTERN`), so leading qualifications (`"For streaming, this model does not support chat completions."`) and feature-qualified messages containing endpoint hints (`"This model does not support chat completions with images. Please use /v1/images for image generation."`) stay short-cooldown `error` (`http_422`).
- **P3 trimmed unpunctuated & model-identity explanations** (`src/routing/model-health-policy.ts`): Trimmed before matching so unpunctuated `"This model does not support chat completions   "` and model-identity explanations (`"This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?"`) remain 24h `non_chat`.

## Review 6526293342 Round 5 remediation notes

- **P2 endpoint advice alone** (`src/routing/model-health-policy.ts`): Removed the standalone `"Please use /v1/..."` branch so endpoint advice alone (`"Please use /v1/images/edits to edit images. Plain text chat is supported."`, `"Please use /v1/audio/transcriptions to transcribe audio."`) stays short-cooldown `error` on 400 and 422.
- **P3 first-sentence model identity before explanation filter** (`src/routing/model-health-policy.ts`): Checked the trimmed first sentence against unequivocal `MODEL_IDENTITY_PATTERNS` before running `FEATURE_QUALIFICATION_PATTERN` on later sentences, so `"This is not a chat model. It is designed for image generation."` returns 24h `non_chat` while feature-qualified rejections remain short `error`.

## Review 6526463476 Round 6 remediation notes

- **P2 preserve sentence terminator** (`src/routing/model-health-policy.ts`): Captured the first sentence's terminator (`.`, `!`, `?`, or end-of-string) instead of stripping `?`, so interrogative hints (`"Not a chat model? Check whether you selected the right endpoint."`) stay short-cooldown `error` on 400 and 422 while declarative assertions (`.`, `!`, EOF) remain 24h `non_chat`.
- **P3 contract alignment** (`contracts/model-health.md`): Removed `use /v1/embeddings` from positive-evidence examples and explicitly documented that standalone endpoint advice and interrogative hints are insufficient for 24h `non_chat`.

### Round 7 review 6526682623

- Test HTTP 400 and 422 with bare modality labels and mixed-capability prose. Require explicit chat rejection or a structured mismatch for a 24-hour exclusion.
- Test cancellation when transport resolves with a network error or timeout. Skip the cancelled probe without writing health history and preserve completed HTTP 200 results.
- Correct the billing confirmation entry point in contract §5.

## Delivery

- Branch: `feat/model-health-phase1-core` created from `3216e60c58e46b51a34601b412af0fd52ceba456`.
- Rollback: Deleting the new standalone Phase 1 files restores baseline behavior completely; no existing tables, migrations, or runtime paths are modified.
- Contract reference: [contracts/model-health.md](../../contracts/model-health.md) and [contracts/sql/model-health.sql](../../contracts/sql/model-health.sql).
