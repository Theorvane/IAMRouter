# Model Health Four-Layer Contract

This contract defines the Phase 1 standalone interfaces, statuses, cooldown rules, modality taxonomy, audit-history verification query, and opt-in `max_tokens: 1` probing guarantees. Phase 1 introduces no runtime wiring, no UI changes, and no registered database migrations.

See [docs/plans/model-health-four-layer.md](../docs/plans/model-health-four-layer.md) for the phased rollout and zero-overlap boundaries.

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
- `embeddings` — vector embedding model (excluded by default from chat routers)
- `rerank` — document reranker (excluded by default from chat routers)
- `image` — image generation/editing model (excluded by default from chat routers)
- `audio-stt` — speech-to-text / transcription model (excluded by default from chat routers)
- `audio-tts` — text-to-speech / speech generation model (excluded by default from chat routers)
- `completion` — legacy text-completion-only model such as `starcoder2-15b`, `text-davinci-003`, `gpt-3.5-turbo-instruct` (excluded by default from chat routers)
- `other` — specialized non-chat classifier/NER/PII/guard/moderation model such as `gliner2-pii`, `llama-guard-3`, `shieldgemma` (excluded by default from chat routers)
- `unknown` — unclassified model ID with no explicit metadata (default eligible until observed non-chat or manually excluded)

Classification order:

1. Explicit `/models` metadata capability hints: `architecture.output_modalities`, `output_modalities`, `modalities.output`, `architecture.modality` arrow string, `pipeline_tag`, `task`, `type`, `model_type`, and full order-independent `endpoints`/`supported_endpoint_types` set inspection (up to 256 entries, failing closed identically regardless of order above 256). `capabilities.chat === false` (or `chat_completions === false`) always denies chat eligibility while preserving any explicitly declared non-chat modality (for example, `embeddings`).
2. Deterministic ID heuristics (checking specialized non-chat/NER/PII, rerank, embeddings, image, audio-stt, audio-tts, and completion-only patterns before positive chat LLM families).
3. Explicit `unknown` fallback.

Non-chat models (`embeddings`, `rerank`, `image`, `audio-stt`, `audio-tts`, `completion`, `other`) default to `chatEligibleByDefault: false` so chat routers skip them automatically, while remaining visible and tagged on the Models surface with explicit manual opt-in (`isEligibleForChatRouting(classification, manualOptIn)`).

## 4. Layer 3 — Success-History Ranking

- Uses a bounded, read-only SQL query over the existing `gateway_audit_events` table (`migrations/003_gateway_audit.sql`):
  - Verified real columns: `event_id`, `occurred_at_ms`, `kind`, `request_id`, `principal_id`, `credential_id`, `policy_versions`, `details`.
  - Success predicate: `kind IN ('attempt', 'delegated-attempt') AND details->>'outcome' = 'succeeded'`.
  - Bounded time window (`sinceMs` to `nowMs`, default 30 days) and bounded aggregation input (`scanLimit`, default `10_000`, hard max `50_000`) plus bounded result count (`limit`, default `1_000`, hard max `10_000`).
  - **Scan bound & deployment prerequisite**: Without the optional partial index `gateway_audit_succeeded_time_idx` (documented in `contracts/sql/model-health.sql`), PostgreSQL must sequentially scan matching rows in `gateway_audit_events` before applying `LIMIT scanLimit` (so `scanLimit` bounds aggregation input, not physical pages scanned). Deployments running large audit tables should install `gateway_audit_succeeded_time_idx` to enable a bounded index scan.
- **Schema note**: `gateway_audit_events` does not currently contain an `account_id` column. Managed attempts store `details->>'modelAlias'` and `details->>'candidateId'`; delegated attempts store `details->>'modelAlias'` and `details->>'upstreamModelId'`. Callers supply an optional `resolveTarget` callback to map audit rows to `(accountId, modelId)` pairs without guessing schema fields.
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
