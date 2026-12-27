# Provider-neutral local streaming primitives

THE-267 slice 1 ([plan](../docs/plans/1251-neutral-stream-primitives.md)) extracts shared local contracts without changing either public API base or provider execution.

- `src/streaming/stream-chunks.ts` owns scoped text/function payloads, decoding, function-fragment snapshots and chunk identity. `text-stream-sequence.ts` and `function-stream-sequence.ts` own existing terminal/usage/DONE ordering and bounded private assembly. `client-sse.ts` owns the existing client wire projection.
- Native OpenAI, Anthropic and Google stream consumers and managed text/function delivery import these neutral modules. They load and execute with OpenRouter/delegated modules unavailable and provider fetch denied in an isolated regression process.
- OpenRouter-named local modules remain compatibility aliases to the same functions/classes/types. Error constructor identity, fixed diagnostics, accepted/rejected events, aliases and SSE bytes are preserved; there is no duplicate parser implementation or reverse dependency from neutral primitives to an outbound adapter.
- Refusal, reasoning/details, indexed function fragments, Google thought signatures, probability metadata, usage omission/unknown values and immutable summaries retain their existing boundaries. Native normalizers still reject unsupported extensions; the extraction does not widen their accepted inputs.
- Existing `/v1` and `/api/v1` gateway tests remain authoritative for authentication, IAM, limits/reservations, clean EOF, cancellation and required audit/usage handoff before final frames. No orchestration or transport lifecycle is changed here.
- Delegated providers, saved routes, presets, custom URLs, storage/migrations and historical metadata remain unchanged. This contract makes no total zero-OpenRouter-request claim. Active removal and the full zero-request matrix are later reviewed phases.

See [existing stream chunks](openrouter-stream-chunks.md), [sequence](openrouter-stream-sequence.md), [SSE projection](openrouter-client-sse.md), [native functions](native-function-response.md) and [cancellation](openrouter-stream-cancellation.md) for preserved behavior.
