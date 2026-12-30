# Model Health Four-Layer Contract

This contract defines the four-layer model health interfaces, statuses, cooldown rules, modality taxonomy, audit-history verification query, runtime wiring, and opt-in `max_tokens: 1` probing guarantees. It introduces no UI changes and no registered database migrations.

See [docs/plans/model-health-four-layer.md](../docs/plans/model-health-four-layer.md) for Phase 1 and [docs/plans/the-281-model-health-runtime.md](../docs/plans/the-281-model-health-runtime.md) for Phase 2 backend runtime wiring and the zero-overlap boundaries.

## 1. Status Enum and Badges

Closed-set status values persisted in `model_health_state.status` and returned by policy/prober APIs:

| Status | Trigger | Default Cooldown | Badge Label | Tone |
| --- | --- | --- | --- | --- |
| `ok` | HTTP 200 success (runtime or probe) | None (clears cooldown) | `OK` | `success` |
| `not_found` | HTTP 404 | Long (24h default) | `Not Found` | `danger` |
| `unauthorized` | HTTP 403 (or 401) | Long (24h default) | `Unauthorized` | `danger` |
| `rate_limited` | HTTP 429 | Short (30s-5m backoff) | `Rate Limited` | `warning` |
| `non_chat` | HTTP 400/422 modality mismatch | Long (24h default) | `Non-Chat` | `muted` |
| `error` | HTTP 5xx, 408, timeout, network, or other 400/422 | Short (30s-5m backoff) | `Error` | `warning` |
| `unverified` | No recorded health outcome or after manual reset | None | `Unverified` | `neutral` |

All status values and `reason_code` values are closed-set allowlisted enums (`MODEL_HEALTH_STATUSES` and `MODEL_HEALTH_REASON_CODES`: `http_200`, `http_404`, `http_403`, `http_401`, `modality_mismatch`, `http_400`, `http_422`, `http_429`, `http_5xx`, `timeout`, `network_error`, `unexpected_http_status`, `unknown_error`, `origin_blocked`, `manual_reset`). Arbitrary regex-shaped strings such as `not_in_enum` are rejected by both the store and SQL `CHECK` constraints. Raw upstream error bodies, prompts, responses, and credentials are never persisted, logged, or returned.

## 2. Layer 1 — Failure Learning and Cooldowns

- **Long cooldown (`cooldownKind: 'long'`)**:
  - Default duration: `86_400_000` ms (24 hours), configurable per caller.
  - Triggered by: `404` (`not_found`), `403`/`401` (`unauthorized`), and `400`/`422` modality mismatches (`non_chat`).
  - Clearable via manual reset (`resetHealth`) or a subsequent successful `ok` observation.
- **Short circuit-breaker cooldown (`cooldownKind: 'short'`)**:
  - Default backoff schedule: `[30_000, 60_000, 120_000, 300_000]` ms (30s, 1m, 2m, 5m) indexed by `consecutiveTransientFailures`.
  - Triggered by: `429` (`rate_limited`), `5xx`, `408`, timeout, network errors, and generic non-modality `400`/`422` errors.
  - Bounded `Retry-After`: when a valid positive `retryAfterSeconds` value is provided for `429` (or `503`), cooldown uses `min(maxRetryAfterMs, ceil(retryAfterSeconds) * 1000)` with a default cap of `300_000` ms (5m).
- **Success (`cooldownKind: 'none'`)**:
  - HTTP 200 clears any active cooldown, resets `consecutive_failures` to `0`, records `last_ok_at_ms`, and clears `manual_override`.
- **Cooldown evaluation**:
  - Active when `cooldownUntilMs !== null && cooldownUntilMs > nowMs`.
  - Expired when `cooldownUntilMs === null || cooldownUntilMs <= nowMs`.
- **Unambiguous success**: Only exact HTTP `200` with no `timeout` or `networkError` flag returns `ok` and clears cooldowns. Non-200 2xx statuses (for example `204`) and transport failures carrying `httpStatus: 200` classify as short-cooldown `error` (`unexpected_http_status`, `timeout`, or `network_error`).
- **Freshness and monotonic state protection**: `recordHealthResult` and `resetHealth` guard writes atomically (`ON CONFLICT ... WHERE` / `UPDATE ... WHERE`). When a guarded write returns zero rows (stale write after a concurrent `READ COMMITTED` winner), the store executes a **fresh separate `SELECT` statement** so callers receive the post-commit retained state rather than a pre-wait CTE snapshot. On exact timestamp ties: `manual_reset` wins over non-reset observations; live `runtime`/`probe` wins over `audit_backfill`; within live observations, non-`ok` failure wins over `ok`. `resetHealth` advances `last_checked_at_ms` and ignores stale reset timestamps older than the stored observation.
- **Safety invariant**: Upstream error messages passed into `classifyModelHealthFailure` are scanned purely in memory only for positive, declarative, unqualified model-level evidence that **chat itself** is unsupported for the model (for example, `not a chat model` or `this model does not support chat completions`). Modality labels (including descriptions of mixed-capability models), standalone endpoint advice (for example, `Please use /v1/embeddings` or `Please use /v1/images/edits`), interrogative troubleshooting hints ending in `?` (for example, `Not a chat model? Check whether you selected the right endpoint.`), and request-specific unsupported input errors (for example, `Unsupported modality: image. Text only.` or `Image input is not supported on /v1/chat/completions. Text only.`) are insufficient for 24h model-wide `non_chat` exclusions and classify as short-cooldown `error` (`http_400`/`http_422`). Raw messages are immediately discarded and never echoed in `reasonCode`, logs, or stored rows.

## 3. Layer 2 — Metadata and Modality Taxonomy

Pure classification taxonomy exported by `src/routing/model-health-policy.ts` (standalone and compatible with repo conventions without importing or modifying `src/providers/model-modality.ts`):

- `chat` — chat-completions compatible LLM (default eligible)
- `embeddings` — vector embedding model such as `nvclip` (excluded by default from chat routers)
- `rerank` — document reranker (excluded by default from chat routers)
- `image` — image generation/editing model (excluded by default from chat routers)
- `audio-stt` — speech-to-text / transcription model (excluded by default from chat routers)
- `audio-tts` — text-to-speech / speech generation model (excluded by default from chat routers)
- `completion` — legacy text-completion-only model such as `starcoder2-15b`, `text-davinci-003`, `gpt-3.5-turbo-instruct` (excluded by default from chat routers)
- `other` — specialized non-chat classifier/NER/PII/guard/moderation/decision/translation/calibration model such as `gliner2-pii`, `llama-guard-3`, `shieldgemma`, `nemoguard`, `safety-guard`, `decision`/`decider`, `riva-translate`, or `ising-calibration` (excluded by default from chat routers)
- `unknown` — unclassified model ID with no explicit metadata (never chat-eligible; strict gate refuses it)

Phase 2 projects this taxonomy onto registered models as `healthModality`, and exposes `purpose` as `healthModality` (with `unknown` mapped to `other`; no `unknown -> chat` default). Legacy `MODEL_MODALITIES` and SQL checks remain unchanged as negative evidence vocabulary only. In the provider/legacy classifier, Phase 1 specialized `other`/`completion` heuristics run before legacy chat guesses, map to legacy `unknown` + `heuristic` when no legacy non-chat bucket applies, and recompute the fine label from the model ID; provider-declared evidence always wins. `gliner2-pii` and `starcoder2-15b` remain visible for cleanup but are never auto-synced into chat and are excluded from chat discovery, chat routers, published chat, probes, and Jev shortlisting.

Owner decision `73dca9d7` (Option A) keeps only `chat` (plus isolated real embeddings outside chat menus) in active UI/discovery/catalog surfaces; `image`, `video`, `audio`/`speech`/`transcription`, `rerank`, `moderation`/`decision`, `completion`, `other`, and `unknown`/`unclassified` remain classifier/storage negative vocabulary only. Owner decision `e26038` adds exact provider+ID chat evidence only for `nvidia` + `poolside/laguna-xs-2.1`, `thinkingmachines/inkling-2-mini`, `thinkingmachines/inkling-2-small`, and `nvidia/cosmos-reason2-8b`; there is no broad NVIDIA family allowlist and provider-declared exclusions or negative classifiers still win.

Classification order:

1. Explicit `/models` metadata capability hints: `architecture.output_modalities`, `output_modalities`, `modalities.output`, `architecture.modality` arrow string, `pipeline_tag`, `task`, `type`, `model_type`, and full order-independent `endpoints`/`supported_endpoint_types` set inspection (up to 256 entries, failing closed identically regardless of order above 256). `capabilities.chat === false` (or `chat_completions === false`) always denies chat eligibility while preserving any explicitly declared non-chat modality (for example, `embeddings`).
2. Deterministic ID heuristics (checking specialized non-chat/NER/PII, rerank, embeddings, image, audio-stt, audio-tts, and completion-only patterns before positive chat LLM families).
3. Explicit `unknown` fallback.

Only `chat` has `chatEligibleByDefault: true`. Every non-chat modality (`embeddings`, `rerank`, `image`, `audio-stt`, `audio-tts`, `completion`, `other`) and `unknown` has `chatEligibleByDefault: false`; `isEligibleForChatRouting` ignores manual opt-in and returns `true` only for positively classified chat. Strict chat writes also require positive `chat` modality, compatible fine label, and no contrary output-generation evidence; missing/unknown never defaults to chat and `allowUnclassified`/`chatOptIn` cannot bypass the gate.

## 4. Layer 3 — Success-History Ranking

- Uses a bounded, read-only SQL query over the existing `gateway_audit_events` table (`migrations/003_gateway_audit.sql`):
  - Verified real columns: `event_id`, `occurred_at_ms`, `kind`, `request_id`, `principal_id`, `credential_id`, `policy_versions`, `details`.
  - Success predicate: `kind IN ('attempt', 'delegated-attempt') AND details->>'outcome' = 'succeeded'`.
  - Bounded time window (`sinceMs` to `nowMs`, default 30 days) and bounded aggregation input (`scanLimit`, default `10_000`, hard max `50_000`) plus bounded result count (`limit`, default `1_000`, hard max `10_000`).
  - **Scan bound & deployment prerequisite**: Without the optional partial index `gateway_audit_succeeded_time_idx` (documented in `contracts/sql/model-health.sql`), PostgreSQL must sequentially scan matching rows in `gateway_audit_events` before applying `LIMIT scanLimit` (so `scanLimit` bounds aggregation input, not physical pages scanned). Deployments running large audit tables should install `gateway_audit_succeeded_time_idx` to enable a bounded index scan.
- **Schema note**: `gateway_audit_events` does not currently contain an `account_id` column. Managed attempts store `details->>'modelAlias'` and `details->>'candidateId'`; delegated attempts store `details->>'modelAlias'` and `details->>'upstreamModelId'`. Callers supply an optional `resolveTarget` callback to map audit rows to `(accountId, modelId)` pairs without guessing schema fields.
- **Phase 2 strict verified-200 mode**: runtime verification filters before grouping to `details->>'outcome' = 'succeeded'`, numeric `details->'httpStatus' = 200`, the current `routeVersion`, optional current alias, and rows carrying `candidateId` or `upstreamModelId`. A target is accepted only when the row's alias matches the current alias and its managed `candidateId` is a member of the current authorized candidate scope, or its delegated `upstreamModelId` is unique within that scope; ambiguous, stale, unmarked and immutable-scope-mismatched rows are ignored. Verification runs once per multi-candidate call within the default 30-day / 10,000-scan / 1,000-result bounds. Unreadable audit storage or a missing optional `gateway_audit_succeeded_time_idx` index degrades to unverified ranking; it never fails inference.
- **Deterministic ranking rule**:
  1. Explicit user `priority` (lower integer wins) always takes precedence when priorities differ or when one candidate specifies priority and the other does not.
  2. When user priority is equal or unspecified, `verified === true` (HTTP 200 success history) ranks ahead of `verified !== true`.
  3. Ties break deterministically by ASCII `id` ascending.

## 5. Layer 4 — Opt-In Rate-Limited `max_tokens: 1` Probe

Probing executes real upstream requests and may incur monetary charges or consume provider quota (such as RPD, RPM, or credits). Every caller and UI surface must honor these fail-closed requirements:

- **Explicit billing/quota risk confirmation**: `createModelHealthProber(...).runBatch` refuses to run unless `confirmBillingRisk: true` is provided, throwing `ProbeConfirmationRequiredError` before invoking any origin check, timer, transport, or store write.
- **Never auto bulk-probe**: Refuses any batch exceeding `maxBatchSize` (default `20`, hard ceiling `100`), throwing `ProbeBatchLimitExceededError`. Callers must never automatically probe all 2,218+ catalog models at once.
- **Synchronous target snapshot**: `runBatch` checks `targets.length > maxBatchSize` **before** reading or copying any entry, bounds the copy loop, and copies each target's primitive string fields (`accountId`, `modelId`, `origin`) synchronously before any `await`, so oversized inputs are rejected immediately and caller mutations cannot swap destinations.
- **Timer overflow protection**: Scheduler `intervalMs` and prober `minIntervalMs` reject values exceeding Node.js `MAX_SAFE_TIMER_MS` (`2_147_483_647` ms, ~24.85 days) with `RangeError`; `defaultSleep` also chunks long waits and rechecks the deadline so delays never overflow `setTimeout`/`setInterval` to 1 ms.
- **Per-account concurrency = 1**: At most one probe request may be in flight per `accountId` at any time, even across concurrent calls sharing the same prober instance.
- **Per-account rate limit**: Enforces a minimum interval between probe starts on the same `accountId` (default `2_000` ms, configurable up to `MAX_SAFE_TIMER_MS`).
- **Minimal payload**: Probes always send `maxTokens: 1` and a fixed non-secret ping prompt (`[{ role: 'user', content: 'ping' }]`). No user prompts or arbitrary caller-supplied URLs are accepted.
- **Cancellation**: Respects `AbortSignal` before each probe, after origin validation (both success and throwing paths), during rate-limit waits, right before transport dispatch, and inside the injected transport. If the transport resolves with a network error or timeout after cancellation, the probe is skipped. Completed HTTP 200 responses without transport failures still count. Aborted items are reported as skipped with `cancelled: true` without recording false error cooldowns.
- **Origin/SSRF validation**: Accepts an injected `validateOrigin(origin)` hook so Phase 3 cleanly reuses `resolvePublicEndpoint` / `isSafePublicHttpsOrigin` / destination policy without duplicating network checks. Non-abort origin validation failures fail closed as `reasonCode: 'origin_blocked'` without calling the transport.
- **Secret and body hygiene**: Raw response bodies, headers, prompts, and API keys are never logged, stored, or included in returned probe diagnostics or error messages.
- **Optional background scheduler**: Disabled by default (`enabled: false`). Enabling it still requires `confirmBillingRisk: true`, validates `intervalMs` against `[1000, MAX_SAFE_TIMER_MS]`, skips overlapping ticks, catches both synchronous throws and async rejections from ticks **and** from `onTickError` (reporting only closed-set code `'tick_failed'` and always releasing the running flag), respects `AbortSignal`, and supports clean shutdown via `stop()`.

## 6. Storage Contract

Optional PostgreSQL DDL lives in [contracts/sql/model-health.sql](sql/model-health.sql). It is deliberately NOT registered in `src/storage/postgres-migrations.ts` so existing migration history digests remain intact and rollback is non-destructive.

## 7. Phase 2 Runtime Integration

- **Optional-table degradation**: runtime probes `model_health_state` outside critical transactions via `to_regclass`, exact column/type shape, primary-key shape, RLS usability, and separate SELECT/INSERT/UPDATE privilege checks. Missing or incompatible tables keep legacy routing/breaker behavior. A read-only role (including the SELECT-only LXC 125 inference role) consumes stored cooldowns but never attempts health writes. Writable storage adds durable failure learning; stale-write guards remain enforced by the store.
- **Runtime failure learning**: after IAM/capability planning the runtime reads one health map for distinct accounts, keys records by `(accountId, upstreamModelId)`, filters cooling candidates with `isHealthSelectable`, and rechecks health before liability insertion. Health state is not part of the resolve fingerprint so same-request fallback remains allowed. After a validated completion or effective upstream failure (never predispatch, local, cancelled, or malformed 200 success), runtime classifies the outcome and records `source: 'runtime'`, `checkedAtMs`, actual pinned HTTP status, closed reason code, and `cooldownUntilMs` from `stamp + cooldownMs` (or `null` for non-cooldown outcomes), supplying the prior short streak. Long-to-short transitions reset the short streak in the store. Raw upstream text is used transiently in memory only for classifier inspection and is never logged or persisted.
- **Verified ranking and durable breaker handoff**: successful attempt audit events carry numeric `httpStatus: 200` only after observation; failed 404 attempts carry enum-only diagnostics (`diagnosticReason`, `bodyShape`, `contentTypeClass`, `retryBlockedBy`). Runtime adds `chatFallbackTier + (verified ? 0 : 4)` so explicit priority still wins while verified HTTP 200 history breaks equal-priority ties without changing stage, weighted randomness, latency-first selection, Jev's actual choice, or deterministic shortlist bounds. Durable health writers suppress the duplicate local failure block (`owned-route.ts`) while retaining latency/probe release and the legacy local breaker when health storage is missing, read-only, or write fails; durable reset/ok clears older local blocks.
- **Canonical non-usage 404 retry**: the non-OpenAI `e23045` path additionally retries exact non-usage/non-content canonical shapes (`empty`, `Not Found`, `404 page not found`, `{"detail":"Not Found"}`, `{"message":"Not Found"}`, `{"code":404,"message":"Not Found"}`, `{"error":"Not Found"}`) with `possiblyBilled: true` and `billingGuarantee: 'unverified'`. Extra fields, usage/content, stream data, malformed JSON, faults, and direct-OpenAI strict-contract mismatches remain terminal.

## 8. Phase 3 Management and Probe Integration

- **Read projection**: `GET /management/v1/registered-models` (full and paged) returns per-model `health: { status, cooldownUntilMs, lastCheckedAtMs, reasonCode, httpStatus }` and top-level `healthStorage: 'available' | 'missing' | 'unavailable'`. Absent/incompatible/unreadable health storage projects unverified defaults and reports its distinct storage status; read access degrades rather than failing model listing.
- **Management mutations**: `POST /management/v1/registered-models/reset-health` (`{id,expectedRevision}`), `POST /management/v1/registered-models/chat-opt-in` (`{id,expectedRevision,enabled:boolean}`) and `POST /management/v1/registered-models/probe` (`{id,expectedRevision,confirmBillingRisk:true}` with literal boolean `true`). All three require the management session, same-origin/CSRF protections, `authorizeProviderAccounts` write and strict 4096-byte bodies; probe has a 125000 ms socket deadline. Invalid input is rejected with 400 before dispatch, IAM/model-provider denials with 403, stale revisions with 409 `model_revision_conflict`, admission with 429, and unavailable permissions/storage with 503. No URLs, prompts, secrets or bulk operations are accepted and none fall through to Playground.
- **Transaction semantics**: reset-health and chat-opt-in lock the model row, compare the revision, write the change and its audit event in one transaction. Reset-health is a safe no-op for an absent health row and never enables a model. Chat-opt-in only changes the stored `chatOptIn` exception flag (eligible unclassified/non-chat rows; provider-declared non-chat refused), never changes enablement and never clears a cooldown. Successful probe state and probe-history rows are written atomically with `source: 'probe'` and `recordHistory: true`; preflight checks state SELECT/INSERT/UPDATE, events INSERT and the probe-history identity sequence USAGE.
- **Runtime single-target probe**: one runtime prober uses `maxBatchSize: 1`, per-account serialization, `minIntervalMs: 2000` and shares `admitManagement` (12/min/principal). Per-run authenticated context is captured in a closure before queue waits; after waiting, the transport revalidates the registered direct alias, revision, enablement, public origin and principal. Execution uses only the internal `resolveRoute`/`invokeOwned` scope with fixed ping `max_tokens: 1`, no fallback, target-only health cooldown bypass, preserved model/provider IAM, pinned secrets, quota/limits, reservation, usage and audit, real upstream outcome capture, separate local-denial propagation, duplicate runtime-learning suppression and `AbortSignal` cancellation without false health writes. Responses and audit carry only closed-set sanitized health/outcome fields. Probe accounting, reconciliation and outcome-audit failures after an upstream response propagate as 503 without consuming the captured upstream outcome, retrying upstream or writing health; malformed/invalid HTTP 200 bodies never report `ok` or clear an existing cooldown; local admission quota skips return 429 with denied/throttled audit and no health write while an actual upstream HTTP 429 remains a recorded `rate_limited` provider outcome. The background scheduler remains disabled by default.
- **Management UI role separation**: shared built-in/workspace `model-router-panel` shows all seven health statuses (health `non_chat` remains a health outcome, not a standalone model menu), cooldown expiry, storage availability and billing-risk-confirmed per-model probing on Models, where enablement, reset and legacy cleanup live. `chat-opt-in` and the HTTP route `/management/v1/registered-models/chat-opt-in` are closed. Routing owns strategy, strict chat candidate pickers without `Show unclassified / other`, safe non-destructive review/removal of legacy incompatible saved rows, and tied-priority preservation. Regression edits in deferred `builtin-management-dashboard.ts:3377-3619` wait for PR #1290/#1291. The probe confirmation dialog defaults focus to Cancel, restores focus, blocks double submit and refreshes models after the result; probe controls are disabled with localized explanations for disabled or chat-ineligible/non-chat rows until the model is enabled and chat-eligible.
