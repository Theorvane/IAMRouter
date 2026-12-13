# Offline NVIDIA GLM text request preview (#1140)

`previewNvidiaGlmText` is a pure, inactive, versioned request preview. It supplies no invoker, credentials, transport, registry entry, admission, approval, grant, response decoder, health source or runtime bridge. Backend's existing safety hold and all inactive migration destinations remain unchanged.

## Documentation mapping

Retrieved 2026-12-13: [NVIDIA build example](https://build.nvidia.com/z-ai/glm-5-3-flash/build), [API reference](https://build.nvidia.com/z-ai/glm-5-3-flash/apireference), and [model card](https://build.nvidia.com/z-ai/glm-5-3-flash/modelcard).

The page slug uses hyphens; the API payload uses exact `z-ai/glm-5.3-flash`. The preview requires that dotted identifier, explicit `max_tokens` and `stream:false`, and a bounded plain system/user/assistant history. It projects to the documented fixed HTTPS chat-completions endpoint. Optional temperature/top_p, frequency/presence penalties, seed and stop retain their caller values; no service defaults are invented. Sampling ranges follow the API reference. Seed is restricted to JavaScript safe integers despite the wider documented range. Synthetic review bounds are 8192 serialized UTF8 request bytes, 16 messages, 1024 output tokens, and at most four nonempty stop strings of at most 256 UTF16 code units. These are offline parser limits, not operational or cost authority. Input is captured without invoking accessors; output is detached and frozen; failure uses one constant error.

Streaming, images, tools, richer response fields and separate reasoning content are not implemented. The model card advertises these capabilities but does not supply enough exact request semantics here to certify them. Its reasoning-effort and chat-template clear-thinking guidance is not guessed into an extra-body encoding. Unsupported fields reject, including endpoint/provider overrides. No response or external-client conformance is claimed.

## Reconciliation and evidence limits

Current main 4bcd1c8 contains merged PR1056's offline single-function codec pinned to `nvidia/nemotron-3-super-120b-a12b`. Its source-specific serial-tool framing and strict response contract are preserved. The administrator fixed-origin adapter is not NVIDIA admission; changing an OpenAI base URL does not establish an approved NVIDIA destination. This separate text facet closes only an offline request-preview gap.

Sanitized Infra347 e15113 records the exact selected GLM model, an opaque local credential-record reference and historical success counts. It reports absent served-model fields, unknown provider account and region, and no established operational approval. A selected model is not actual served-model attestation; a credential row is not provider-account identity. The model card's Global deployment geography establishes neither the serving region of this route nor approved absent-region semantics. Credential-health read time cannot renew original attempt time. No legacy record is imported or converted to healthy evidence.

Separate external item1394 proposal tests require an exact synthetic destination/region/model label, source hash/identity, approval validity and original observation freshness. That proposal has no account field or actual served-model attestation. Matching labels alone can pass synthetic health checks while those facts remain unknown; strict rejection of an added account/servedModel field is shape validation, not semantic verification. It must not be used as a production readiness gate. Unknown region/model, stale time and foreign source reject using existing checks; unknown account and served-model remain explicit unrepresented blockers.

Required before any separately authorized runtime work: independently approved destination/account/region and effective-model evidence, source provenance and access authority, request/response/stream/tool conformance, IAM/limits/audit/usage integration and resolution of existing held prerequisites. No provider invocation or production access was used.
