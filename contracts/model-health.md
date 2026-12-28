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

All status values and `reason_code` values are closed-set ASCII strings (`^[a-z0-9][a-z0-9._-]{0,63}$`). Raw upstream error bodies, prompts, responses, and credentials are never persisted, logged, or returned.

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
- **Safety invariant**: Upstream error messages passed into `classifyModelHealthFailure` are scanned purely in memory for modality-mismatch indicators (for example, `not a chat model`, `use /v1/embeddings`, `does not support chat completions`) and are immediately discarded. They are never echoed in `reasonCode`, logs, or stored rows.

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

1. Explicit `/models` metadata capability hints (`architecture.output_modalities`, `output_modalities`, `modalities.output`, `architecture.modality` arrow string, `pipeline_tag`, `task`, `type`, `model_type`, `endpoints`, `supported_endpoint_types`, `capabilities`).
2. Deterministic ID heuristics (checking specialized non-chat/NER/PII, rerank, embeddings, image, audio-stt, audio-tts, and completion-only patterns before positive chat LLM families).
3. Explicit `unknown` fallback.

Non-chat models (`embeddings`, `rerank`, `image`, `audio-stt`, `audio-tts`, `completion`, `other`) default to `chatEligibleByDefault: false` so chat routers skip them automatically, while remaining visible and tagged on the Models surface with explicit manual opt-in (`isEligibleForChatRouting(classification, manualOptIn)`).

## 4. Layer 3 — Success-History Ranking

- Uses a bounded, read-only SQL query over the existing `gateway_audit_events` table (`migrations/003_gateway_audit.sql`):
  - Verified real columns: `event_id`, `occurred_at_ms`, `kind`, `request_id`, `principal_id`, `credential_id`, `policy_versions`, `details`.
  - Success predicate: `kind IN ('attempt', 'delegated-attempt') AND details->>'outcome' = 'succeeded'`.
  - Bounded time window (`sinceMs` to `nowMs`, default 30 days) and bounded row scan (`scanLimit`, default `10_000`, hard max `50_000`) plus bounded result count (`limit`, default `1_000`, hard max `10_000`).
- **Schema note**: `gateway_audit_events` does not currently contain an `account_id` column. Managed attempts store `details->>'modelAlias'` and `details->>'candidateId'`; delegated attempts store `details->>'modelAlias'` and `details->>'upstreamModelId'`. Callers supply an optional `resolveTarget` callback to map audit rows to `(accountId, modelId)` pairs without guessing schema fields.
- **Deterministic ranking rule**:
  1. Explicit user `priority` (lower integer wins) always takes precedence when priorities differ or when one candidate specifies priority and the other does not.
  2. When user priority is equal or unspecified, `verified === true` (HTTP 200 success history) ranks ahead of `verified !== true`.
  3. Ties break deterministically by ASCII `id` ascending.

## 5. Layer 4 — Opt-In Rate-Limited `max_tokens: 1` Probe

Probing executes real upstream requests and may incur monetary charges or consume provider quota (such as RPD, RPM, or credits). Every caller and UI surface must honor these fail-closed requirements:

- **Explicit billing/quota risk confirmation**: `runModelHealthProbes` refuses to run unless `confirmBillingRisk: true` is provided, throwing `ProbeConfirmationRequiredError` before invoking any origin check, timer, transport, or store write.
- **Never auto bulk-probe**: Refuses any batch exceeding `maxBatchSize` (default `20`, hard ceiling `100`), throwing `ProbeBatchLimitExceededError`. Callers must never automatically probe all 2,218+ catalog models at once.
- **Per-account concurrency = 1**: At most one probe request may be in flight per `accountId` at any time, even across concurrent calls sharing the same prober instance.
- **Per-account rate limit**: Enforces a minimum interval between probe starts on the same `accountId` (default `2_000` ms, configurable).
- **Minimal payload**: Probes always send `maxTokens: 1` and a fixed non-secret ping prompt (`[{ role: 'user', content: 'ping' }]`). No user prompts or arbitrary caller-supplied URLs are accepted.
- **Cancellation**: Respects `AbortSignal` before each probe, during rate-limit waits, and inside the injected transport. Aborted items are reported as skipped without recording false error cooldowns.
- **Origin/SSRF validation**: Accepts an injected `validateOrigin(origin)` hook so Phase 3 cleanly reuses `resolvePublicEndpoint` / `isSafePublicHttpsOrigin` / destination policy without duplicating network checks. Origin validation failures fail closed as `reasonCode: 'origin_blocked'` without calling the transport.
- **Secret and body hygiene**: Raw response bodies, headers, prompts, and API keys are never logged, stored, or included in returned probe diagnostics or error messages.
- **Optional background scheduler**: Disabled by default (`enabled: false`). Enabling it still requires `confirmBillingRisk: true`, skips overlapping ticks, respects `AbortSignal`, and supports clean shutdown via `stop()`.

## 6. Storage Contract

Optional PostgreSQL DDL lives in [contracts/sql/model-health.sql](sql/model-health.sql). It is deliberately NOT registered in `src/storage/postgres-migrations.ts` so existing migration history digests remain intact and rollback is non-destructive.
