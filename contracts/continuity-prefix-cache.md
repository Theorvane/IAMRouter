# Stateless continuity, prefix cache stability and opt-in Google caching

Issue `#1288` (`THE-290` PR 1). Plan: [1288-continuity-prefix-cache](../docs/plans/1288-continuity-prefix-cache.md).

## Stateless cross-model continuity

Self-service routers pre-check adapter compatibility for every eligible candidate before strategy selection and dispatch, using the same pure request snapshot and candidate-specific wire preparation as the direct transport (including both the creation and continuation halves of explicit Google caching). A candidate that cannot carry the request is skipped before secrets or upstream contact; when no candidate can preserve required semantics or signatures, the request fails cleanly with `400 invalid_request`. Signed Google `thoughtSignature` history and correlated tool call/result groups are replayed only on verified Google destinations. Reasoning and `reasoning_details` history remains rejected for direct transports rather than synthesized or silently dropped; the gateway never invents reasoning blocks. For ID-less Google tool calls, the existing local client correlation ID (`og_google_missing_id_<uuid>`) is generated for client-visible tool-call correlation; native Google replay omits that synthetic ID and preserves the original call name, arguments, signature and order.

One canonical original request is frozen per invocation and every attempt builds a fresh immutable body from it. Failover preserves the original messages, tools, schema and controls; partial Model A output is never appended to Model B's request. Each attempt still performs the existing authenticated IAM/Deny, limits, reservation, audit/usage and cancellation checks.

## Prefix cache stability and verified gate fields

Generated request bodies use deterministic static-first field order and dynamic fields last:

- OpenAI: `model`, `tools`/`tool_choice`/`parallel_tool_calls`, `messages`, then dynamic options.
- Anthropic: `model`, `cache_control`, `tools`/`tool_choice`, `system`, `messages`, then dynamic generation/output fields.
- Google: `cachedContent` (explicit reference only), `tools`/`toolConfig`, `systemInstruction`, `contents`, then `generationConfig`.

Caller array order, validated pass-through message/function-tool property order, JSON Schema property order, exact OpenAI tool argument strings and native signatures are preserved. Caller JSON is never globally sorted.

Provider cache fields are gated by verified transport origin plus protocol and candidate model capability: OpenAI `prompt_cache_key`, `prompt_cache_options` and prompt-cache breakpoints require `kind=openai` with verified `https://api.openai.com` origin and `openai` protocol (or the fixed managed OpenAI transport) and a cache-capable candidate model matching `^(?:gpt-(?:4o|4\.[1-9]|5)(?:$|[-.])|o[134](?:$|[-.]))` (for example `gpt-4o`, `gpt-4.1-mini`, `gpt-5`, `o3-mini`); Anthropic `cache_control` requires verified `https://api.anthropic.com` and `anthropic` protocol (or its fixed managed transport) and a cache-capable candidate model matching `^claude-(?:3(?:$|[-.])|(?:opus|sonnet|haiku)-(?:3|4|5)(?:$|[-.]))` (for example `claude-3-5-sonnet`, `claude-sonnet-4-5`, `claude-opus-4-1`). Arbitrary, legacy or otherwise unsupported models on the same official transport are incompatible and never receive cache fields; model eligibility is not expanded by any cache field. Unverified OpenAI-compatible self-service hosts (Groq, Cerebras, NVIDIA, Mistral, Cohere, Cloudflare, Hugging Face, Ollama, Zhipu and other compatible accounts) never receive those fields: an unsupported field marks the candidate incompatible and, if no verified candidate remains, returns `400 invalid_request` before secrets or upstream contact. Delegated OpenRouter retains its existing verified compatible wire contract.

## Opt-in Google explicit `CachedContent`

`google_cache` is optional on chat requests and defaults to off; a request without it creates zero cache resources and never emits native `cachedContent`.

- `{mode:"create", ttl_seconds?, display_name?}` explicitly creates one `cachedContents` resource for the request's static prefix (system/developer instructions, function tools and the conversation slice before the final user turn) through the pinned official origin `https://generativelanguage.googleapis.com` and then sends only the disjoint dynamic tail with that `cachedContent`. Cached and generated content are strictly disjoint; an empty static prefix (for example one user turn with no system instructions or tools) rejects with `400` before any paid `cachedContents` call. The completion includes `google_cache:{name,expires_at_ms}` only for this explicit mode.
- `{mode:"reference", name}` explicitly reuses an owned handle with continuation message contents. Top-level `cached_content` is accepted as an alias for a reference handle string or `google_cache` object and cannot be combined with `google_cache`.

Bounds: TTL minimum `60` seconds, default `600` seconds, maximum `3600` seconds (`MAX_GOOGLE_CACHED_CONTENT_TTL_SECONDS`); at most `1024` process-local ownership scopes. Handle syntax is `cachedContents/[A-Za-z0-9._-]{1,128}`. Malformed options, non-integer/out-of-range TTLs, unknown keys, extra reference fields and handles on non-Google or unverified OpenAI-compatible routes fail with `400 invalid_request` before secrets or contact. Only the pinned official origin is contacted for create and delete; arbitrary URLs are never accepted.

Ownership scopes bind the handle to the authenticated principal, provider account and upstream model and expire with the TTL. Reference, failover and explicit `runtime.deleteGoogleCachedContent` reject a handle from another principal/account/model; expired or unknown handles fail closed. Delete uses the pinned official origin and treats Google `404`/`410` as already removed. Errors expose no prompts, keys, handles or upstream bodies. Explicit creation happens at most once per request inside the authorized attempt; retries/failovers never create or delete a billed cache. When explicit creation succeeds, the owner-scoped cleanup handle is returned in the dedicated `x-google-cache-handle` response header on success and on later generation failure (including `502`), never in an error body; the owning principal can pass it to `runtime.deleteGoogleCachedContent` even when generation fails, while other principals are denied. The runtime method is provided for explicit cleanup; no background creation, renewal or deletion loop exists and handle values are process-local/restart fail-closed. Deployments serving browser clients must expose `x-google-cache-handle` via CORS `Access-Control-Expose-Headers`, and reverse proxies must forward response headers on error responses including `502`, so callers can retrieve the owner-scoped cleanup handle after failed generation.

Reported Google `usageMetadata.cachedContentTokenCount` continues to project to `prompt_tokens_details.cached_tokens` for nonstream and stream paths; it is reported usage only and never bills or invents totals.

Explicit cache metadata records whether the cached prefix contains function declarations or call/result history (including signed tool groups). That metadata is enforced through creation and owned reference lookup: explicit `reasoning_effort` rejects before paid cache creation and on reuse when the cached prefix has functions, and text-only tails preserve `generationConfig.thinkingConfig.thinkingBudget: 0` in line with [gemini-client-functions](gemini-client-functions.md).

## Follow-up boundaries

PR 2 adds cache-token ledger storage. PR 3 adds `THE-289` cache-warm affinity (5 minute idle, same-tier ties only). PR 4 adds client-held opt-in session memory. Durable Google cache ownership across process restarts/replicas and live provider verification remain open; process-local ownership fails closed after restart and bounded TTL prevents indefinite orphans.
