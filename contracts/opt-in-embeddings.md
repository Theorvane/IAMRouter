# Opt-in embeddings (#1237 / THE-245)

This vertical depends on THE-244 PR #1236 at fce10d1a4e13eb42476ca83e1a222804f36f84d4 and extends [model execution eligibility](model-execution-eligibility.md). Metadata PR #1234 is inherited through main 97b983a48280caab13349bddc6f5cc97c7460cbe, rather than a separate feature prerequisite. Default-off requests to `POST /v1/embeddings` and `GET /v1/embeddings/models` return 404 without authentication, SQL, secret access or provider contact through those paths. No other endpoint alias is introduced.

## Explicit scope and enablement

Trusted gateway database bindings must set both `selfServiceModels: true` and `embeddingsEnabled: true`. Console bootstrap separately uses `IAMROUTER_EMBEDDINGS_ENABLED=true` or the equivalent trusted boolean port. Neither flag activates any model. The optional [SQL contract](sql/self-service-embeddings.sql), least-privilege role grants, an active registered OpenAI API-key account, explicit Models activation, Routing membership and a current durable reservation policy are all prerequisites. An absent table or unavailable authority closes execution; there is no heuristic or chat fallback. No production enablement is part of this change.

The single client alias is `embedding/default`. Every binding uses the registered provider kind `openai`, exact origin `https://api.openai.com`, POST `/v1/embeddings`, exact upstream `text-embedding-3-small`, float output and 1536 dimensions. Custom origins, OpenRouter, alternate models/providers, dimension transformations, vector normalization and user URL overrides are unsupported. Family compatibility here means that exact model and dimension tuple, not merely matching vector lengths. Future provider or model additions require their own reviewed compatibility decision.

## Embedding catalog

When enabled, `GET /v1/embeddings/models` is the isolated OpenRouter-style embedding catalog. It authenticates through the same proxy credential as execution and rechecks current identity and policy authority. Model IAM (`llm:InvokeModel` on `model:embedding/default`), direct transport/final provider IAM (`llm:UseProvider` on each exact `provider:<accountId>`), current configuration and a current enabled routed registered OpenAI binding must all pass. An authenticated principal with at least one authorized current binding receives `{ "object": "list", "data": [{ "id": "embedding/default", "object": "model", "created": 0, "owned_by": "iamrouter" }] }`; zero authorized bindings return an empty `data` array. The response exposes only that fixed safe alias metadata and never account IDs, credentials, DNS answers, upstream hostnames, provider payloads or inference usage. Listing resolves no secrets, contacts no provider, reserves no liability and writes no usage record.

Listing commits the required `models-listed` audit event with the returned count and fails closed with 503 when authority, configuration or required audit is unavailable. Every success and error response on `GET /v1/embeddings/models`, including the Node HTTP fallback, carries `Cache-Control: no-store`. The fixed alias `embedding/default` is reserved against chat aliases: chat catalogs reject or omit collisions, public `GET /v1/models` remains strictly chat-only with no embedding, image, audio, video, moderation or unknown entries, and chat routing rejects `embedding/default` without consulting Jev or inference.

## Request and response

Only `model`, `input`, optional `dimensions: 1536` and optional `encoding_format: float` are accepted. Input is one nonempty string or 1–16 nonempty strings; each UTF-8 input is at most 8192 bytes and aggregate input is at most 32768 bytes. The HTTP JSON body is capped at 65536 bytes with a five-second read deadline. Token-ID inputs, base64, user tags, streaming and extra fields are rejected. Byte-based quota units include 512 framing units as a conservative admission bound, not a provider token measurement or price quote.

External clients must explicitly request float output when they otherwise choose base64. The pinned OpenAI Node SDK is verified over a real local HTTP socket with `encoding_format: float`; its default base64 request is intentionally rejected with 400 before upstream contact. This is a documented compatibility limit, not general SDK-default parity.

Clients should disable automatic retries (`maxRetries: 0` in the pinned SDK) for this initial subset. The gateway does not replay a contacted attempt, but it does not provide cross-request idempotency or prevent a caller from submitting a new request; each submission receives independent admission and accounting.

Successful output is an OpenAI-style `object: list`, client model alias and indexed `object: embedding` float vectors. The parser checks exact upstream model identity, complete unique index coverage, batch cardinality, 1536 finite values per vector, a 1 MiB response cap and reported usage consistency. Unknown provider fields are discarded. Missing usage is omitted from the response and recorded as missing, never zero. Reported prompt/total tokens are preserved; completion tokens are zero only when input usage was reported. There is no provider-billed-cost attestation; billed cost stays null.

## Authority, accounting and fallback

The existing proxy attachment authenticator supplies the immutable principal. Model IAM (`llm:InvokeModel` on `model:embedding/default`) and direct transport/final provider IAM (`llm:UseProvider` on each exact `provider:<accountId>`) remain mandatory; Deny overrides Allow. Current identity/policy/credential, configuration and account binding are rechecked before custody/contact. The existing pinned public-network transport validates every DNS answer and pins TLS host/address; the adapter binds only its constant embedding path. Credentials come from the existing encrypted envelope resolver and never enter responses, errors, logs or configuration JSON.

The existing owned route executor selects at most three ordered compatible account bindings, subject to 1–3 maximum attempts, a 500–30000 ms total deadline and four concurrent embedding requests per principal. A current durable reservation policy is mandatory even when chat has no such policy. Reservation atomically covers configured per-attempt USD liability ceilings, and attempts receive durable identities before decryption/contact. Account quota admission shares the existing advisory-lock namespace and liability history with chat; missing/unsupported quota measurement fails closed. The ceiling is unverified administrator liability, not provider-billed cost.

Only a provably pre-contact failure can fall back, and only after mandatory usage handoff. The contact marker is set before transport invocation: DNS/credential failure can advance, but socket errors, HTTP errors (including 429/5xx), response parsing failure, timeout or cancellation after possible contact stop without replay. Uncertain outcomes retain the reservation liability and missing usage. Mandatory audit/usage/reconciliation failure returns unavailable and does not acknowledge success. Existing reservation recovery/retention applies.

## Models, Routing and isolation

`self_service_embedding_models` stores account bindings and activation; `self_service_embedding_routing` stores its independent CAS generation, ordered candidates, attempts, timeout and liability ceiling. Neither table contains input strings or vectors. Old b7dbba81 chat readers never query them. There are no new migrations or keys in chat definition/router JSON, and embedding rows never enter chat catalogs or Playground. Existing unknown/heuristic chat eligibility is unchanged.

Management read responses optionally include a separate `embeddings` object. Its embedding-specific `execution` projection uses THE-244 field meanings and `/v1/embeddings`; existing chat projections still use the chat-only derivation and old-client guards. With the feature off or on an old server the extra object is absent. Older clients ignore it and cannot activate or route these rows accidentally. Old servers reject new action discriminants without changing chat configuration.

Models alone sends `registered-models/write` with `{action: embedding-activation, accountId, enabled}`. Routing alone sends `router-models/save` with `{action: embedding-routing, expectedGeneration, candidates, maxAttempts, totalTimeoutMs, liabilityCeilingUsd}`. Strict schemas reject projection echoes and cross-domain fields. Existing authenticated session, same-origin/CSRF, write/publish IAM and durable management audit boundaries apply. Neither action modifies the other domain or existing chat configuration. Both consoles share the serialized/imported mount with EN/KO copy. No import/migration menu or embedding Playground is added.

Activation audit operations distinguish `embeddings:model:activate` and `embeddings:model:deactivate` and identify `embedding/<accountId>`; routing saves identify `embedding/default`. The audit commits atomically with its configuration change and contains no embedding content or credential.

Bodies and vectors exist only for the bounded exchange/response. They are not stored in usage, audit, liability, configuration, logs or errors; embedding content auditing/history is unsupported. Existing metadata retention governs usage/audit/reservations and operational liability records. Disabling the flags restores the 404 boundary without deleting saved configuration.

## Verification and unresolved work

See [plan](../docs/plans/1237-opt-in-embeddings.md) and [verification](../docs/verification/1237-opt-in-embeddings.md). Synthetic tests exercise protocol success/denial/failure, strict old-client writes, precontact fallback, stopped contacted failure, missing usage, quota/budget authority and b7dbba81 rollback with separate embedding state. FreeLLMAPI [cd65d648 embeddings.ts:493–575](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/server/src/services/embeddings.ts#L493-L575) supplies historical family/dimension evidence only; no live provider validity or complete compatibility is claimed. Its broader source-ledger codec remains inert and is not turned into execution authority.

Further providers/families, embeddings discovery in general chat model catalogs, semantic equivalence beyond the exact tuple, per-input provider tokenizer admission, content auditing and provider-billed reconciliation remain separate decisions. Embedding discovery is exposed only through the isolated `GET /v1/embeddings/models` endpoint above. Image/video/audio/rerank/moderation and `/v1/responses` remain unsupported. THE-244 is merged; checks and independent review must pass on the actual main-targeting head.

## Deferred Option A follow-up ranges

Active overlapping pull requests keep these ranges unchanged in this change:

- `src/gateway/self-service-runtime.ts` (`reservedAliases` and `listPublishedModels` at 785-795, 861, 934-972): fixed `embedding/default` reservation against stored chat aliases and shared strict chat scope remain deferred behind active PR #1303.
- `src/gateway/self-service-models.ts` (paged modality visibility and list filtering at 598-600, 1098-1170): follow-up cleanup remains deferred behind active PR #1298/#1303.
- `src/management/builtin-management-dashboard.ts` (modality filter/display ranges at 3474-3619) and its i18n key migration remain deferred behind active PR #1298.
- `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`: shared contract-document folds remain deferred behind active PR #1303.

## Deadline and binding inventory review corrections

The total execution deadline starts at invocation entry. Configuration and authority preflight must fit the minimum supported 500 ms budget; the configured route budget is then measured from that same entry. Scoped SQL transactions set PostgreSQL statement and lock timeouts from the remaining budget, fence late continuations, and check authority again immediately before contact. A timed-out request returns unavailable without waiting for a delayed account port, and cannot later contact an upstream. Durable finalization has a separate bounded one-second cleanup allowance; uncertain finalization retains liability and pending-attempt recovery instead of acknowledging success or replaying. An external port that ignores cancellation can remain pending, but its late result has no authority to contact or commit.

The server serializes new binding creation against the routing singleton and rejects a new account binding at 128 persisted bindings with 409 embedding_binding_limit. Missing singleton authority fails closed before mutation. Existing larger inventories, including disabled bindings, remain readable and editable; Models paginates 128 controls per page and Routing remains available. The read projection exposes bindingLimit for this creation bound.

THE-244 is merged in main b1d389c2d90301cede99d1e6b853fa2ad28c00de; the draft must pass checks and independent review on its actual main-targeting head before merge.
