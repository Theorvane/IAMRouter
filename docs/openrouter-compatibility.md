# OpenRouter external-client compatibility

## Opt-in privacy controls (#1322 / THE-300 Lane C2)

With the optional server `guardrailEgress` port enabled, both `/v1/chat/completions` and `/api/v1/chat/completions` accept the narrow `"provider": {"zdr": true}` control on supported owned requests, including streams. The separate enabled embedding executor accepts the same boolean control. False cannot relax a policy lock. Other provider keys and non-booleans fail validation. This grants no provider override. Unsupported legacy transports fail closed when guarded. The absent or disabled port preserves prior request validation and performs no guardrail queries.

Strict ZDR rejects unverified destinations, remote Jev and explicit external cache operations including `google_cache` and `cached_content`. Errors retain the existing format for each base. A validated nonempty `X-Session-Id` is consumed locally, scoped with HMAC and stripped from native requests. Body `session_id` retains its independent compatibility rules. There is no sticky routing yet. Lane D owns the console and Lane E owns affinity. No migrations or DDL activation accompany this [contract](../contracts/guardrail-egress.md).

## Vision evidence (#1309 / THE-289)

[Self-service discovery](../contracts/self-service-models.md) limits rich catalog joins to Ollama and checks reviewed image support before selection and each send. The existing inline image format and unsupported-request response remain unchanged. This adds no client routes, fields, streaming or tool behavior. IAM, limits, audit, usage and retired OpenRouter execution controls remain unchanged.

## General-router catalog and closed providers (#1284 / THE-283)

Free mode (`#1281`) is removed: router-models responses contain `generation`/`routers` plus the optional `embeddings` key only when opt-in embeddings is enabled, never `freePlan`; old `action:"free-plan"` saves return `400` without mutation, and legacy optional Free-plan tables are ignored untouched. Provider selection preserves stored metadata for all 42 kinds but exposes only A/A+B general providers and verified supported B-only pairs as actionable; `custom`, C, and retired D (`openrouter`) rows are blocked from registration, discovery, ranking and execution, including existing enabled rows, while remaining readable, disableable and deletable. No new client field, route, protocol adapter, stream, tool or provider import UI is added and no complete compatibility claim follows. See [plan](plans/1284-general-router-catalog.md), [self-service contract](../contracts/self-service-models.md), [discovery contract](../contracts/discovery-policy.md) and [retired destinations](../contracts/retired-provider-destinations.md).


## Model health runtime, purpose separation and canonical 404 diagnostics (THE-281 Phase 2)

Self-service runtime now projects Phase 1 health modalities (`healthModality`) and router `purpose` (default `"chat"`), enforces the strict chat eligibility gate without any legacy unknown/non-chat `allowUnclassified`/`chatOptIn` bypass, keeps non-chat candidates out of default chat discovery/Jev shortlists, and treats non-chat router purposes as configuration-only (`400 model_modality_unsupported` after alias IAM and before Jev/reservation). Optional writable health storage learns closed-set runtime failure cooldowns and success outcomes; read-only roles consume cooldowns only; absent/incompatible tables keep legacy routing. Bounded audit-history verified ranking requires numeric `httpStatus: 200`, current `routeVersion`, readable audit storage and the optional audit partial index; equal-priority ties prefer verified history while explicit priority, stage, weighted randomness, latency-first and actual Jev choices remain unchanged. Successful attempt audit retains observed numeric `httpStatus: 200`; failed 404 audit persists enum-only `diagnosticReason`, `bodyShape`, `contentTypeClass` and `retryBlockedBy`, never raw body/secret/prompt text. The non-OpenAI `e23045` path also accepts exact canonical non-usage/non-content 404 shapes (`Not Found`, `404 page not found`, `{"detail":"Not Found"}`, `{"message":"Not Found"}`, `{"code":404,"message":"Not Found"}`, `{"error":"Not Found"}`) while keeping `possiblyBilled: true` and `billingGuarantee: 'unverified'`. Direct OpenAI strict verification and all existing IAM/limit/audit/usage controls remain unchanged; this adds no client request/response fields, provider adapters or complete compatibility claim. See [plan](plans/the-281-model-health-runtime.md) and [self-service contract](../contracts/self-service-models.md#model-health-runtime-and-purpose-separation-the-281-phase-2).

## Large Jev shortlisting and verified direct-OpenAI 404 failover (#1249 / THE-263)

On both 404 paths, unknown structured error values, prose outside the accepted 404 forms or conflicting payment evidence stop fallback with `possiblyBilled: true`. The [self-service contract](../contracts/self-service-models.md#large-jev-shortlisting-and-http-404-fallback-retry-1249--the-263-owner-decision-e23045) lists accepted fields. The offline `e23045` matrix checks direct OpenAI and NVIDIA, including clean model names containing `feedback`, `billboard` and `coffee`.

Jev-strategy routes shortlist deterministically in administrator order (`priority` ascending, `chatFallbackTier` tie-break, then stable ASCII ID ascending) within the Malkuth-2B contract (`2..8` distinct nonempty `<= 160`-char options, conservative `head_max_len: 384`, `max_rendered_tokens: 512`, `MAX_JEV_WIRE_STATE_CHARS = 1200`), skipping Jev cleanly with `state-limit` or `invalid-options` when fewer than 2 valid options fit. HTTP 422 Jev rejections propagate sanitized `fallbackReason: 'invalid-request'` and `httpStatus: 422` through trace and optional `owned-selection` audit fields without upstream body text or secrets. Exact direct OpenAI (`https://api.openai.com`) HTTP `404` keeps strict `model_not_found` verification (`possiblyBilled: false`, `billingGuarantee: 'verified-nonbillable'`); under owner decision `e23045`, non-OpenAI self-service HTTP `404` responses proven free of usage, choices, generated content, and stream data retry the next candidate while keeping `possiblyBilled: true` and `billingGuarantee: 'unverified'` with enum-only `diagnosticReason`. This adds no external client request/response fields and does not claim complete OpenRouter compatibility. See [self-service contract](../contracts/self-service-models.md#large-jev-shortlisting-and-http-404-fallback-retry-1249--the-263-owner-decision-e23045).

## Account discovery policy (#1239 / THE-250)

Management recommendations and future disabled registration use the per-account discovery policy. OpenRouter is permanently retired (THE-267) and custom endpoints are closed (#1284), so neither is a selectable discovery destination; other active non-official providers stay reviewed and B-only membership requires verified exact signed-catalog pairs. Show all grants no permission or activation. Public IAM-filtered discovery/counts, binding IDs, router semantics, quota/liability/audit/usage and existing streaming gaps remain unchanged; no hosted catalogue parity or entitlement certification is claimed. See [contract](../contracts/discovery-policy.md) and [integration tests](../test/discovery-policy-store.test.ts).

## Bounded embedding endpoint (#1237 / THE-245)

An independent default-off `/v1/embeddings` vertical supports only exact fixed-origin OpenAI text-embedding-3-small with 1536-dimensional float output, and the separate default-off `GET /v1/embeddings/models` catalog returns only fixed safe `embedding/default` metadata after proxy authentication, current model/provider IAM for an enabled routed OpenAI binding and required `models-listed` audit (fail-closed 503, empty data with zero authorized bindings). The GET `/v1/embeddings/models` catalog discovery endpoint uses `Cache-Control: no-store` on every success/error response including Node fallback; POST `/v1/embeddings` 404/401 responses omit it; listing resolves no secrets, contacts no providers, reserves no liability and writes no usage. It does not invoke OpenRouter, broaden chat discovery, change `/api/v1/models` filtering/count or implement general OpenRouter embedding parity; `embedding/default` is reserved against chat aliases so public chat catalogs stay strictly chat-only and chat routing refuses it without calling Jev or inference. Model/transport/final-provider IAM, limits, durable reservation, audit, usage, no replay after possible contact and secret/content protections apply. Strict synthetic [conformance cases](../test/embedding-vertical.test.ts) and [authenticated integration cases](../test/self-service-models.test.ts) cover the supported subset; token-array/base64 inputs, alternate providers/models/dimensions remain unsupported. See [endpoint contract](../contracts/opt-in-embeddings.md). Existing request/response/stream/tool/external-client gaps elsewhere remain open; no complete compatibility or live provider validity claim is made.

## Modality separation (THE-241)

Self-service discovery, management, and execution now classify models into OpenRouter-aligned invocation modalities (`chat`, `image`, `video`, `audio` [`speech`/`transcription`], `embeddings`, `rerank`, `moderation` [`decision`], and explicit `unknown`), using a closed-set allow-list for modality labels so raw upstream strings and credentials are never echoed or stored. Provider-declared non-chat models (`classificationSource === "provider" && modality !== "chat"`, including dual-output image/video models such as `architecture.output_modalities: ["image", "text"]`) are unconditionally separated in management UI, rejected before upstream contact with 400 `model_modality_unsupported` (after IAM checks), excluded from chat writes/eligibility and omitted from public chat discovery. Unknown and heuristic-only non-chat models are likewise excluded from automatic discovery sync, activation, chat routing, public catalogs and Jev shortlists; legacy `allowUnclassified`/`chatOptIn` confirmation cannot bypass the strict chat gate, and pre-existing rows remain available only for authorized cleanup (disable/remove) rather than chat execution. Management surfaces show only Chat (LLM) and the isolated Embeddings section.

Classified self-service chat-callable models expose internal read-time modality labels (`output: ["text"]` plus sanitized input modalities) so `GET /api/v1/models?output_modalities=text`, `GET /api/v1/models/user`, and `GET /api/v1/models/count` accurately include them without fabricating unattested pricing, moderation, or detail-link metadata. Optional offline table `contracts/sql/self-service-model-metadata.sql` shares sanitized classifications across separate console and public gateway instances when installed; when absent or unreadable, instances emit a deduplicated warning log, Models surfaces a notice, and console/public gateway classifications can differ for provider-declared models until the table and grants are applied. Live `/v1/images/*`, `/v1/videos/*`, `/v1/audio/*`, `/v1/rerank`, `/v1/moderations`, and `/v1/responses` (404 `not_found`) execution endpoints remain unimplemented; the isolated default-off `/v1/embeddings` and `GET /v1/embeddings/models` paths above are the only supported embedding surface, so complete OpenRouter compatibility is not claimed. This phase adds zero migrations and zero new keys to stored JSONB definitions or routers, preserving non-destructive rollback to `9bb292d9`. See [plan](plans/the-241-modality-separation.md) and [self-service contract](../contracts/self-service-models.md#modality-separation-the-241).

## Self-service OpenRouter, Google and Cloudflare models (#1217)

Registered models can now use OpenRouter, Google AI Studio and Cloudflare Workers AI accounts for nonstream chat through the existing adapters. OpenRouter requests pin one final provider with `provider.only`, and that provider must be allowed by IAM. `/v1/models` and router-as-model chat keep their request and response shapes; model discovery adds these models and omits switched-off router entries. Streaming, Responses and automatic OpenRouter provider selection remain unavailable on this path, so complete compatibility is not claimed.

## Self-service discovery and router execution (#1211)

Callable management choices now honor current account eligibility while retaining saved repair definitions. Unsupported keyless metadata fails closed; genuine supported keyless accounts remain eligible. External request/response coverage and IAM/accounting controls are unchanged.

Registration repair adds management-only account eligibility/reason fields and fixes narrow audit-returning grants. The PostgreSQL owner journey now executes with separate reader, writer and inference roles. External nonstream chat, IAM, limits, audit and usage retain the existing compatible contract; delegated OpenRouter and provider-specific OAuth/session dialects remain excluded from the direct JSON self-service path. These diagnostics do not establish complete protocol compatibility. See the [diagnostic contract](contracts/self-service-registration-diagnostics.md) and `test/self-service-models.test.ts`.

Slice 2 consumes these existing contracts in both management surfaces and publishes a selected-ID external Bearer chat example. Controller tests cover explicit discovery/registration, bounds, independent candidate order/weights, CAS conflicts, denial/session expiry and live fallback trace projection; the disposable browser fixture uses real session/CSRF/IAM/DB/gateway boundaries and a loopback synthetic upstream. This UI does not expand certified protocol coverage or authorize rollout. See [UI plan](plans/1211-model-router-ui.md) and `test/model-router-panel.test.ts` and `test/playground-panel.test.ts`, which replaced the original controller test (#1217, #1218).

Explicitly configured self-service runtime composition adds enabled registered model IDs and active callable router IDs to both existing model-discovery bases. The entries and their authorization are unchanged by #1225; only the shared checks of one listing now run once. The existing strict client parser and response projection handle nonstream compatible chat; the owned routing coordinator retains model/provider IAM, fallback, configured principal reservations, provider quotas, audit and per-attempt usage. The management Playground uses the same execution pipeline behind session/CSRF authorization; its multi-turn chat (#1218) changes only the management request bound and the trace on failed management responses, not any external Bearer path, field or limit. Missing provider billing is explicitly unverified only for DB-registered models; existing attested and sourceAlias routes retain strict settlement. No claim is made for self-service streaming, Responses, media, native Anthropic/Google/Cloudflare or provider-specific OAuth/session dialects. Existing static paths and their conformance cases are preserved. See the [self-service contract](../contracts/self-service-models.md) and `test/self-service-models.test.ts`.

## Router presets (#1209)

The management preset catalog creates ordinary source-bound custom routers; it introduces no external inference fields or adapter behavior. Optional router names are private metadata and aliases remain client model IDs on both compatible bases. Removing all owned routes through atomic Save selects a deny-only empty configuration. Existing sourceAlias IAM, exact approvals, health, limits, audit and usage apply unchanged; full compatibility remains subject to this matrix. See the [routing settings contract](../contracts/routing-settings.md).

## LXC 125 composition (#1202)

Explicit empty deployment destination/provider-reference lists now permit deny-only
startup (#1207). An unpublished registry returns authenticated empty model lists and
rejects chat requests before provider dispatch on both compatible bases. Management
uses the exact same catalog; IAM, limits, audit and usage boundaries remain unchanged.
This adds no protocol fields, providers or supported external-client cases and does
not claim complete compatibility. Empty-list and mismatched-list regressions are in
`test/lxc125-empty-registry.test.ts`.

The opt-in installed factory shares existing owned inference/catalog authority with
management and preserves all IAM, health, limit, audit and usage controls. It changes
no request/response fields or provider adapters. Disposable authenticated sourceAlias
text, stream and tool fixtures verify composition; this is not complete OpenRouter
or production external-client certification. See the
[deployment contract](../contracts/lxc125-gateway-deployment.md).

## Live authority adapters (#1201)

The opt-in authority readers reuse the existing runtime approval, health and settlement
ports. Shared catalog regression cases retain exact sourceAlias, candidate and provider
scope. No client fields, routing overrides, request/response codecs, streams or tool
protocols change. The existing owned gateway conformance cases remain required for
both URL bases and all client paths, with the same IAM, limits, audit and usage controls.
This library does not activate a deployment or expand the compatibility matrix. See
[authority contract](../contracts/live-gateway-authorities.md).

## Database-owned runtime composition (#1200)

The explicit DB composition reuses existing owned OpenRouter request/response/stream
and tool adapters, sourceAlias IAM, health checks, reservations, usage and audit.
It introduces no client fields or provider-routing overrides. Provider credential
references are allowlisted; unknown refs never fall back to another secret source.
This wiring does not expand the supported protocol subset or claim complete external
client compatibility. Existing conformance cases remain the acceptance boundary.

## Named route settings and discovery (#1195)

New source-bound model IDs require caller model IAM on both the exposed ID and approved source alias, with exact source transport/account/final-provider bindings and health retained across fallback and Jev selection. No new external request field is required; sourceAlias is private administrator configuration only. Source revocation, chains/cycles and ID collisions fail closed. Legacy IDs keep their established behavior unless an explicit settings Save replaces the selected owned configuration.

Stable unique configured route aliases use the existing `model` request field and appear through both `/v1/models` and `/api/v1/models` when the selected runtime can authorize and serve them. Independent aliases select independent chains; model Deny filters discovery and denies inference. The shared catalog retains owned model/transport/final-provider IAM and current approval/health checks; quota admission remains an inference concern. Explicit legacy composition preserves existing managed/delegated request, response, limits, audit and usage behavior and rejects alias collisions. Public model metadata exposes no fallback chains or credentials. Synthetic conformance in [owned gateway tests](../test/postgres-owned-gateway.test.ts) exercises both URL bases and distinct IDs; existing streaming, tool-call and external-client conformance remains required. No complete OpenRouter compatibility or deployment activation is claimed. See [settings contract](../contracts/routing-settings.md).

## Supervised owned startup (#1156)

The closed Infra347 owned-chat workload reuses the existing owned HTTP handler after validation-only startup. It adds no client fields, routes, model discovery projection or provider transport. Proxy authentication, model/transport/final-provider IAM, limits, mandatory audit and usage/reservation controls remain unchanged. Feature-disabled rollback responds503 and retains durable history/audit. Synthetic supervision verifies denial and failure at actual HTTP boundaries; existing owned/OpenRouter conformance remains required. This integration does not claim complete OpenRouter compatibility or external-client/streaming cases beyond the compatibility matrix. See [contract](../contracts/supervised-owned-chat.md).

## Offline NVIDIA GLM request preview (#1140)

The isolated exact-model plain-text preview adds no public adapter or discovery registration. Focused synthetic request conformance covers supported sampling and rejection of unsupported caller intent. Response, stream, tools, reasoning and external-client conformance remain unimplemented; no complete compatibility is claimed. Future compatible runtime paths still require the same IAM, limits, audit and usage controls. See [contract](../contracts/nvidia-glm-offline.md).

## Built-in management dashboard (#1135 / THE-183)

The dashboard adds session-authorized management routes only on the separate private management listener. It changes no public OpenAI/OpenRouter request, response, streaming, tool-call, discovery or provider adapter path, and no external conformance case. The model detail projection reuses the existing published metadata. This is no claim of complete OpenRouter compatibility.

## Private management authentication (#1128 / THE-170)

The new opt-in private management launcher changes no public OpenAI/OpenRouter API, provider adapter or inference accounting path. Its read-only model catalog reuses existing publication parsing and model/final-provider IAM checks, with fresh principal policies and required durable management audit; it exposes no provider invocation. Existing client discovery and all external conformance cases remain unchanged. Built-in browser credentials/cookies are accepted only on this separate management listener; explicit OIDC remains the existing Bearer API without fallback. Interactive OIDC remains draft #1127. This is no claim of complete OpenRouter compatibility. See [contract](../contracts/builtin-management-auth.md).

## Offline ElectronHub WAV speech (#1094 / THE-105)

The three-row pure speech codec and reusable bounded PCM16 inspector change no public chat/model discovery API or OpenRouter route. Explicit voice/WAV bodies, strict supplied byte containers and zero-contact resource/intent tests are protocol evidence only; rate/channel output guards do not guarantee a native response, and MP3/richer formats remain unsupported. Actual model/transport/final-provider IAM, Default Deny, limits, audit/accounting/no replay remain integration prerequisites. No live/native quality/current validity or complete compatibility claim; see [contract](../contracts/electronhub-wav-speech.md).

## Offline Mistral/Typhoon transcription (#1090 / THE-103)

The pure six-row WAV multipart codec changes no public chat/model discovery API or OpenRouter route. Actual entity parseback, native option denials and strict supplied response tests are offline protocol evidence, not installed audio endpoint or external-client certification. Model/transport/final-provider IAM, Default Deny, limits, mandatory per-attempt audit/accounting and no replay remain required integration controls. No network, richer format, live validity or full parity claim; see [contract](../contracts/mistral-typhoon-wav-transcription.md).

## Offline JamAI source facet (#1088 / THE-102)

The unintegrated pure text codec and mock-only source formatter change no public chat/model discovery API or OpenRouter routing. Exact native model/history/stop, malformed response, unknown usage and bounded serialization tests are protocol evidence only. Tools, streaming and richer source modalities remain unsupported in this facet. Model/transport/final-provider IAM, Default Deny, limits, audit and usage remain mandatory integration prerequisites; no complete compatibility or live validity claim is made. See [contract](../contracts/freellmapi-jamai-text-format.md).

## Inactive Gemini 3.5 proposal (#1046 / THE-63)

The separate item362 offline request preview is not an OpenRouter-compatible model registration or runtime adapter. Synthetic conformance cases reject unsupported caller intent rather than silently dropping deprecated sampling fields. Response/stream/tool/external-client certification, effective-version evidence, account/billing readiness and full model/transport/final-provider IAM integration remain required before any activation. See [contract](../contracts/gemini35-offline-candidate.md); historical source inventory is untouched.

## Non-routable Cloudflare source codec (#1096 / THE-106)

The pure text codec changes no public chat/model discovery API, active provider kind or OpenRouter route. Eighteen native wire proposals preserve source normalization under strict intent/response limits, while target account remains UNKNOWN/routable:false and source platform credentials absent. This is not an admitted account endpoint, native streaming/tools/current API certification or full compatibility. Actual model/transport/final-provider IAM, Default Deny, limits, mandatory audit/accounting/no replay remain integration prerequisites. See [contract](../contracts/cloudflare-nonroutable-chat.md).
## Zhipu console namespace source facet (#1098 / THE-107)

The pure codec changes no public chat/model discovery API, active registry kind, OpenRouter route or existing1054 admitted endpoint consumer. Both console origins are source proposals with credential namespace UNKNOWN/routable:false; native string-history/stop/stream:false and strict response tests do not establish native vision/stream/tools/current key compatibility. Complete model/transport/final-provider IAM, Default Deny, limits, mandatory audit/accounting/no replay and real console binding remain integration prerequisites. No full compatibility/live claim; see [contract](../contracts/zhipu-console-text.md).

The provider-local Rime WAV codec (#1100) is an offline protocol proposal, not an OpenRouter public speech API or integrated route. It requires explicit native speaker/English/WAV fields and preserves both static literals, ZERO catalog models, unknown key binding and inactive destinations. Supplied PCM16/container checks prove no provider quality/current validity; actual auth/IAM/approval/health/quota/audit/accounting/invocation remains uncomposed. See [contract](../contracts/rime-wav-speech.md); no new compatibility claim.

## Offline owned OpenCode baseline (#1035 / THE-51)

The explicit offline gate measures actual OpenCode 1.18.5 text streaming against the authenticated owned gateway on both bases with fixed-host direct OpenAI and singleton OpenRouter fixtures, real reservations and mandatory usage/audit. Its 24 cases preserve Default Deny and model/transport/final-provider Deny, and withhold successful client completion after mandatory audit failure without replay. OpenCode's configured model listing performs no HTTP discovery; separate authenticated harness GET models checks the exact visible alias without admission. No runtime capability or API behavior is expanded; owned tools/images/signed Gemini, interactive cancellation/retry variants, automatic discovery, other versions and deployed/live/full #116 acceptance remain open. See [reproduction](opencode-conformance.md#authenticated-owned-gateway-baseline-1035--the-51) and [plan](plans/1035-owned-opencode.md).

## Offline Puter native driver (#1092 / THE-104)

The unintegrated text codec changes no public chat/model discovery API or OpenRouter route. Its41 static source wire aliases remain proposals with ZERO source catalog linkage. Offline native serialization/substitution/usage/malformed-response tests do not certify streaming/tools/richer modes, external clients, active keys or runtime authority. Default Deny and exact destination IAM/limits/audit/usage/no replay remain mandatory integration controls. No complete compatibility or live validity claim; see [contract](../contracts/puter-driver-text.md).

## Installed owned routing evidence (#1037 / THE-53)

The supported gateway executable accepts explicit IAMROUTER_ROUTING_MODE=owned and a separate createOwnedGatewayPorts factory using the reviewed versioned approval/health, binding-key, secret and settlement interfaces. Legacy remains the default; invalid modes/bootstrap fail startup and missing/invalid/stale request evidence fails closed without legacy fallback. Both compatible chat bases retain full model/transport/final-provider IAM, Default Deny, real reservations, durable audit/accounting and no uncertain replay. Production-only local artifact verification uses installed disposable PostgreSQL, synthetic loopback providers, authenticated success, denial/evidence failure and clean shutdown; this does not certify production provisioning, container/platform digests, live providers, all client cases or complete OpenRouter compatibility. See [plan](plans/1037-installed-owned-gateway.md), [service guide](guides/service.md#explicit-owned-routing) and [contract](../contracts/gateway-service.md).


## Explicit owned text streaming (#1023 / THE-36)

With separate administrator text-stream-v1 approval, the opt-in owned handler accepts the existing bounded text request and stream:true/validated stream_options on both chat bases. Existing text adapter normalization, identity checks, client SSE formatting, bounded delivery/cancellation and pre/post-stream errors are reused with owned IAM, real reservations and mandatory per-attempt usage/audit. OpenRouter stays fixed to one model and one verified provider.only slug. Final usage/DONE waits for active durable completion; response-started failures/cancellation never replay and unknown usage remains unknown.

This extends only the earlier nonstream profile exclusion below; nonstream-text-v1 approvals do not authorize streams. Tools/function-call continuations and function streams, richer controls, external-client completeness and installed/operational acceptance remain open under THE-20/#116. Fixtures make no live-provider certification. No schema pin/dependency/default route changes. See [plan](plans/1023-owned-text-stream.md), [contract](../contracts/owned-runtime-gateway.md) and test/postgres-owned-gateway.test.ts.

## Explicit owned nonstream text composition (#1021 / THE-33)

The separately selected owned handler supports authenticated nonstream plain-text system/user/assistant history, one completion and existing output-limit alias normalization on both chat bases. Omitted limits are explicitly bounded by administrator-approved candidate defaults. Existing discovery list/detail/count/user validation, privacy, pagination, no-store and audit are reused without consuming request budgets. Real local HTTP and pinned OpenAI SDK calls with retries disabled exercise both bases and discovery; all provider transports in those tests are local fixture fetchers, not live inference.

Current model/transport/final-provider IAM, exact approved provider/model/origin/capability/output/limit evidence, automatic health, real reservation/intent, immutable usage/audit and active final completion apply before success. OpenRouter attempts carry one fixed model/verified `provider.only` slug and one managed accounting identity, never nested delegated usage. Server-owned request binding and candidate metadata are not caller request fields. Unknown/mismatched/expired authority denies before contact; uncertain or response-started execution cannot automatically replay and remains held with unknown billing.

Observed registered429/503 and timeout status handling plus safe Retry-After keep the existing base-specific conventions; unobserved network failure remains generic502. Missing server infrastructure is private503, actual admission denial429 and IAM denial403. Unsupported owned tools/images/developer/function history, streams and richer controls return400 before provider contact. This is a bounded opt-in profile, not a reduction in legacy handler capability or a claim of full #116/THE-20 compatibility. Remaining tool/stream/client and installed/operational acceptance is explicit in the [contract](../contracts/owned-runtime-gateway.md) and [plan](plans/1021-authenticated-owned-text.md).

## Owned configuration remains separate from client discovery (#641 / THE-17)

The opt-in configuration/publication API requires registered approved HTTPS origins, credential references and exact verified OpenRouter model/final-provider slug mappings. A transport registration is not permission for its final inference provider. Saved or published revisions do not change either client API base, model discovery, adapter dispatch, stream replay, IAM, quota or per-attempt audit/accounting. Existing external-client conformance cases remain authoritative; this persistence slice neither activates the owned core nor establishes complete compatibility or live operational readiness. See [configuration contract](contracts/owned-route-configuration.md).

## Opt-in owned-routing core (#7 / THE-10)

The exported owned core can select registered OpenRouter and direct transports using the existing adapters. A captured-fetch conformance case verifies a singleton `provider.only`, one fixed model and no `models` fallback array after direct failure, with distinct per-attempt usage and final-provider plus transport-provider IAM. Its libraries alone do not change public request/response fields, discovery or default gateway wiring. Separate merged reservation/audit/configuration/health prerequisites and the explicitly selected #1021 composition supply the bounded nonstream path described above; richer streams/tools and full #116/THE-20 client/operational acceptance remain incomplete. The pinned schema is unchanged. See [contract](contracts/owned-provider-routing.md), [plan](plans/7-owned-provider-routing.md), and `test/owned-routing.test.ts`.

## Observed upstream timeout statuses (#560)

Nonstream and pre-stream text/function JSON failures on /api/v1 now preserve actual registered HTTP408/504 with matching numeric error.code, after required failed-attempt usage/outcome audit. /v1 retains502/symbolic upstream_failed. Existing other/upstream408 and server-error504 classification, fixed messages/unmapped metadata/request IDs, complete IAM/limits and private missing/possibly-billed accounting remain. Known observed matching metadata alone grants status authority; transport deadlines without a response, unclassified exceptions and malformed/mismatched metadata remain generic502.

No new Retry-After is captured for408/504; constructors and route projection also suppress contradictory hints for validated timeout statuses on both bases. Existing429/503 hints remain. Already-started HTTP200/SSE, interruption audit, fallback eligibility/final-outcome isolation and cancellation remain unchanged. Actual pinned OpenAI/OpenRouter/AI SDK probes cover both bases/all four routes/three modes with retries disabled; this does not certify automatic policy, precise provider timeout internals or free retry. Broader errors/date/402, full #116 and unresolved Jev #7 remain open. Pins, dependencies and storage are unchanged. See [plan](plans/560-timeout-statuses.md) and [contract](../contracts/openrouter-error-schema.md#observed-upstream-timeout-statuses-560).

## Pre-stream upstream transient errors (#558)

Text/function stream requests now retain observed registered HTTP429/503 before client SSE starts: /api/v1 returns that JSON status/numeric error.code; /v1 keeps502/symbolic errors. Both receive the existing bounded canonical Retry-After, including zero, only after required failure usage/outcome audit. Missing/invalid hints do not suppress a valid status. Rejected-body cancellation, fixed messages/unmapped metadata/request IDs, complete IAM/limits and private missing/possibly-billed accounting remain intact.

After streaming starts, HTTP200 and generic safe SSE failures remain unchanged; upstream status/hints are discarded, interruption-audit failures keep their own safe error, and no final usage/DONE acknowledges failed persistence. Local/persistence/unclassified errors, other statuses and final fallback outcomes cannot inherit stale metadata. No retry eligibility, retry/sleep, raw diagnostic, exact provider cause/date/402, source-pin/dependency/storage or full #116 change; Jev #7 remains unresolved. Actual pinned OpenAI/OpenRouter/AI SDK probes cover both bases/all four routes/text-function modes with retries disabled. See [plan](plans/558-prestream-errors.md) and [contract](../contracts/openrouter-error-schema.md#pre-stream-observed-status-and-retry-hints-558).

## AI SDK inline-image tool continuations (#556)

Actual pinned generateText/streamText now measures one inline PNG composed with a two-request function/result loop across both chat bases/all four adapters. Exact first and continued native history preserves MIME/bytes/text order and correlation. Fresh failed authentication, implicit/model/provider Deny or limit exhaustion prevents a second provider/secret access after local tools run. Required usage/outcome-audit failure on either request withholds completion acknowledgment; streams expose safe errors without actual final usage/DONE even if text has arrived. Per-attempt IDs/accounting and operational content/credential privacy remain intact; client summaries/events are not billed-cost or persistence proof.

All 160 new cases pass without runtime, dependency, source-pin or storage changes. Empty-only media-download plans and bounded local endpoint fetches certify inline bytes only. Signed Gemini, remote/richer media/tool/live/version/endpoint coverage, full #116 and unresolved Jev #7 remain open. See [plan](plans/556-ai-sdk-image-tools.md), [contract](../contracts/ai-sdk-client-workflows.md#inline-image-tool-continuations-556) and [reproduction](ai-sdk-conformance.md#inline-image-tool-reproduction-556).

## Compatible upstream 429/503 statuses (#554)

Nonstream /api/v1 retains exact registered upstream 429/503 after required failed-attempt usage/outcome audit. Legacy /v1 retains generic 502/symbolic errors. Known observed response state and matching classification must validate; missing/malformed/mismatched/unclassified metadata and other statuses/timeouts remain generic 502. Fixed bodies, unmapped safe type metadata, request IDs, bounded Retry-After, IAM/limits, fallback and private billing/usage remain intact. Status and hint validity are independent; local/persistence/success paths never inherit earlier values.

Actual pinned OpenAI/OpenRouter/AI SDK probes cover status/header delivery across all adapters/bases with retries disabled. This supersedes #548's compatible generic 502 behavior for two observed codes only; automatic client policy, exact causes, streaming/date/402/broader error parity, full #116 and unresolved Jev #7 remain unclaimed. No pins, dependency or storage changes. See [plan](plans/554-upstream-statuses.md) and [contract](../contracts/openrouter-error-schema.md#compatible-observed-upstream-statuses-554).

## AI SDK structured object workflows (#552)

Actual pinned Output.object with generateText/streamText now measures exact schema/name/description/strict forwarding on both bases through managed OpenAI and delegated OpenRouter. Native Anthropic/Gemini schema requests retain pre-secret rejection. Malformed JSON/wrong property types produce client-local NoObjectGeneratedError after successful server completion/accounting; default Zod can strip extra fields while the original text remains exact. A strict request or parsed object does not certify returned-instance conformance or server enforcement.

Required persistence failures retain shared gates: nonstream output is withheld; streams emit errors and omit actual final usage/DONE. This client may still resolve an object from delivered text after a stream persistence error, so object/finish events do not acknowledge server persistence. Schema/content/credentials stay private in operational records/errors. No runtime, pin, dependency or storage changes; other Output/partial/native/live cases, full #116 and unresolved Jev #7 stay open. See [plan](plans/552-ai-sdk-structured-output.md), [contract](../contracts/ai-sdk-client-workflows.md#structured-object-workflows-552) and [reproduction](ai-sdk-conformance.md#structured-object-reproduction-552).

## AI SDK inline PNG inputs (#550)

Actual pinned createOpenRouter with generateText/streamText now measures application-owned PNG bytes between two text parts across both bases and all four adapters. Exact native/compatible capture preserves bytes/MIME/order; explicit no-download and bounded local provider-fetch guards keep these fixtures independent of external image hosts. Current auth/model/provider Deny, limits, required audit/usage failures and stream cancellation retain shared privacy and possibly-billed accounting. Client finish events/usage summaries remain insufficient server persistence/billing evidence.

This is a controlled single-PNG input conformance increment with no runtime, pin, dependency or storage change. One image+tool composition is measured separately under #556 above. The complete image MIME/count/size/detail matrix, remote/file media, rich outputs, signed Gemini, live providers and full #116 remain uncertified for this client; unresolved Jev #7 is unchanged. See [plan](plans/550-ai-sdk-inline-images.md), [contract](../contracts/ai-sdk-client-workflows.md#inline-png-workflows-550) and [reproduction](ai-sdk-conformance.md#inline-png-reproduction-550).

## Bounded nonstream retry hints (#548)

Both chat bases and all four adapters preserve validated integer-seconds Retry-After from upstream 429/503 on the existing 502 upstream_failed response. Typed hints are emitted only after failed-attempt usage and required outcome audit succeed. Zero and leading zeros are supported; dates, malformed/private/oversized/unsafe/repeated values, other statuses, success and local/persistence errors receive no hint. Current statuses, fixed bodies, IAM/limits, approved hosts, billing flags and fallback stay unchanged; successful fallback clears earlier hints and terminal failures use only their own hint.

Actual pinned OpenAI/OpenRouter/AI SDK sockets receive the header with retries disabled. This is header-delivery evidence, not automatic-backoff, live capacity or duplicate-billing certification. Source pins, dependencies, storage and streaming are unchanged. HTTP-date/stream hints, exact error causes/status parity, full #116 and unresolved Jev #7 remain open. See [plan](plans/548-upstream-retry-hints.md) and [error contract](../contracts/openrouter-error-schema.md#bounded-nonstream-retry-after-548).

## AI SDK nonstream parallel tool loops (#546)

Actual pinned createOpenRouter/generateText now measures two-request JSON function/result continuation on both bases and delegated OpenRouter/managed OpenAI/Anthropic/Gemini. Distinct calls complete in reverse order on the client while exact native history preserves ID/argument/result correlation. Fresh continuation provider Deny, initial admission/limit/audit failures and required persistence failures prevent unauthorized upstream work or undelivered client tool execution. The client owns tool side effects; a later Deny cannot undo them.

Measured AI SDK summaries recompute totalTokens from input/output rather than preserving independent reported totals. Controlled 2/3/reported 7 responses appear as 5 per step in this client; raw HTTP and server ledger retain 7. Outcome-audit failure may follow provider work and successful usage persistence, so an error is not evidence of zero accounting. Production code, six pins, dependencies and storage remain unchanged. Signed Gemini/richer workflows, other endpoints and full #116 remain uncertified; unresolved Jev #7 is unchanged. See [plan](plans/546-ai-sdk-nonstream-tools.md), [contract](../contracts/ai-sdk-client-workflows.md#nonstream-parallel-continuations-546) and [reproduction](ai-sdk-conformance.md#nonstream-parallel-tool-reproduction-546).

## Reviewed model response source checkpoint (#543)

Response pin v4 records the reviewed 2026-10-27 removal of seven nullable:true markers, preserving explicit null type arrays, optionality/formats and the rest of all 21 selected definitions. Its structure equals historical v2, but v1/v2/v3 pins remain stale: independently reviewed provenance and the validator version must move together. The complete v3 digest is reconstructible by restoring exactly those markers, which remain monitored structural data rather than ignored annotations.

The other five pins and all runtime API/model-metadata/IAM/limits/audit/usage code, dependency versions and storage remain unchanged. Controlled CLI probes still detect restored markers, stale v3, malformed/private failures, multiple drift and unintended writes. See [plan](plans/543-model-response-drift.md) and [contract](../contracts/model-response-schema.md#reviewed-version4-checkpoint-543). This reconciles the source observation below; it does not certify full schema instances/graph/client behavior, full #116 or unresolved Jev #7.


## Observed model response source drift (2026-10-27)

The live fixed-source comparison passes five selections and detects drift against model-response pin v3. Exactly seven nullable:true markers were removed from DefaultParameters and TopProviderInfo while their selected type arrays and other structures remain unchanged. Follow-up [#543](https://github.com/Theorvane/IAMRouter/issues/543) records the exact paths and independent review scope. No pin was rewritten by #542; the reviewed model-response-only reconciliation is recorded under #543 above. Offline integrity and runtime compatibility are separate checks, and full #116 remains open.


## Both-base unknown nonstream fingerprints (#542)

Both /v1 and /api/v1 now expose system_fingerprint:null when a normalized nonstream completion omits the upstream value. This resolves the measured legacy official OpenRouter SDK validation failure for text and managed OpenAI/delegated two-request function/result workflows. Exact supplied strings/null remain intact; unavailable metadata is not a backend identity or determinism assertion.

Projection still follows required ledger/outcome audit and preserves authentication/model/provider IAM, limits, malformed-native accounting, opaque results and immutable originals. Both-base usage omission from #540 remains unchanged. This intentionally changes legacy fingerprint property presence; legacy symbolic errors and stream fingerprint/schema gaps retain their contracts. No pin/dependency/API-version/migration/ledger change or full #116 certification follows. Jev #7 stays open. See [plan](plans/542-legacy-fingerprints.md), [fingerprint contract](../contracts/compatible-completion-fingerprints.md#both-base-unknown-fingerprint-projection-542) and [SDK tools](../contracts/official-sdk-tools.md).


## Both-base incomplete nonstream usage omission (#540)

Legacy /v1 now uses the same complete-counter requirement as /api/v1 for normalized chat completions: omit the whole usage object when any required numeric aggregate is unavailable or invalid. This resolves the actual OpenRouter AI SDK sparse-Google parse failure recorded in #538. Complete counters/categories, zero values and independent reported totals remain exact; the protected ledger still retains known partial counters and unknown totals. SDK zero defaults do not become server accounting evidence.

Both-base raw/native/SDK cases cover sparse/invalid and complete usage, metadata/frozen input preservation and shared IAM/limits/required persistence. This intentionally changes prior /v1 sparse usage output; legacy fingerprint omission is resolved separately by #542 above; symbolic errors, streaming and opaque results remain unchanged. Other legacy SDK gaps and full #116 are not certified. Six pins, dependencies, migrations and ledger schemas remain unchanged; Jev #7 stays open. See [plan](plans/540-legacy-usage.md), [contract](../contracts/compatible-completion-usage.md#both-base-numeric-usage-omission-540) and [AI SDK reproduction](ai-sdk-conformance.md).


## OpenRouter AI SDK client workflows (#538)

Pinned OpenRouter-maintained provider 3.1.0 with AI SDK 7.0.153 now exercises actual sockets on both bases and delegated OpenRouter/managed OpenAI/Anthropic/Gemini for nonstream text, streamed text and client function execution/result continuation. Its optional tool-result name is accepted only when it matches the pending call's function name, then removed before transport. This measured extension is absent from the selected official ChatToolMessage property map; all six source pins remain unchanged. Other speaker-name restrictions and tool correlation remain intact.

Fresh auth/model/provider IAM, limits, required persistence, follow-up Deny and cancellation remain shared. The SDK may synthesize finish-step after an error and zero token totals for missing usage; neither is server success/billing evidence. The legacy sparse Gemini parser failure measured here is resolved by #540 above; both bases omit incomplete usage while the client displays zero and the ledger remains partial/null rather than zero. See [reproduction](ai-sdk-conformance.md), [contract](../contracts/ai-sdk-client-workflows.md) and [plan](plans/538-ai-sdk-workflows.md). Development-only dependencies also move zod from the existing 4.6.5 to the compatible patched 4.6.6 used for fixture input validation. These probes do not certify discovery, signed-Google/images/reasoning, other endpoints, live providers or full #116. Jev #7 remains open.


## Reported Anthropic response tiers (#536)

Direct Anthropic native usage.service_tier now reaches compatible response service_tier on both bases for nonstream/text/refusal/function responses. This closes the native response-projection gap mentioned in #534 only. Preserve exact strings, null and omission; future strings are metadata rather than new request authority. Initial and later SSE reports merge with omission retaining the prior value and explicit null replacing it. Emit the latest supplied tier only in the completed final metadata frame after required audit/usage, never in content deltas. The shared encoder now retains tier-only final frames when counters are absent/incomplete without manufacturing a usage object; ledger missing-usage semantics stay intact.

Actual OpenAI7.23.0/OpenRouter1.4.18 SDK sockets verify controlled native JSON/SSE across both bases. The installed compatible response schema accepts nullable strings; native standard/priority/batch are preserved without translating them to normalized request preferences. Invalid nonstring/non-null reports fail privately with existing possible-billing semantics. [Anthropic service tiers](https://platform.claude.com/docs/en/api/service-tiers) and [Messages API](https://platform.claude.com/docs/en/api/http/messages/create), checked2026-10-25, describe reported native usage metadata. This is no live tier-eligibility, capacity, latency, SLA or billed-price certification. Six pins, dependencies, storage/accounting schemas and request admission remain unchanged. See [plan](plans/536-anthropic-served-tiers.md) and [contract](../contracts/service-tier-requests.md#reported-anthropic-response-tiers-536); full #116 and Jev #7 remain open.


## Direct Anthropic service-tier requests (#534)

Normalized auto/default now map to native auto/standard_only for direct Anthropic on both bases and supported nonstream/text/refusal/function streams. Null/omission stays omitted; unsupported recognized values reject before credentials. The same prepared request retains the approved host/model, cap, version header, IAM/limits/audit/usage and cancellation boundaries. Other providers and delegated endpoint-tier admission keep their existing subsets; no speed or region mapping is added.

Actual OpenAI7.23.0/OpenRouter1.4.18 sockets use controlled native JSON/SSE responses and verify both mapped values plus null. Request tiers do not establish served-tier metadata, eligibility, capacity, latency, SLA or billed price; native served-tier projection is covered separately in #536 above. See [plan](plans/534-anthropic-service-tiers.md), [contract](../contracts/service-tier-requests.md#direct-anthropic-capacity-mapping-534) and [official capacity controls](https://platform.claude.com/docs/en/api/service-tiers), checked2026-10-25. Six pins and storage/accounting schemas remain unchanged; full #116 and Jev #7 stay open.


## Delegated request-level12h (#532)

Delegated OpenRouter now preserves explicit prompt_cache_options.ttl:12h through both bases, nonstream/text/refusal/function streams, typed OpenRouter1.4.18 requests and an explicit OpenAI7.23.0 transport extension pointed at this gateway. Existing30m/null/omission, independent text-boundary TTL and all shared controls remain unchanged. All direct native routes reject root12h before credentials; direct OpenAI retains its current30m subset, with no Responses-to-Chat support inference. This extends the earlier root30m exclusion only for delegated routing and does not alter per-block TTL/SDK limitations.

[Official OpenRouter chat](https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion) describes root30m/12h; [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) still narrows root TTL to30m, while [its caching guide](https://developers.openai.com/api/docs/guides/prompt-caching) describes root12h for Responses (checked2026-10-25). Preserve this scope difference in capability claims. No pin updates, live capability, cache cost/retention guarantees or full #116 closure; Jev #7 remains open. See [plan](plans/532-delegated-cache-ttl.md) and [contract](../contracts/prompt-cache-options.md#delegated-request-ttl12h-532).


## Explicit text breakpoint TTL (#530)

Both chat bases preserve optional per-text-breakpoint ttl:30m|12h for managed OpenAI and delegated OpenRouter across all existing roles and supported nonstream/text/refusal/function streaming paths. Own TTL is captured once before credentials; null/undefined omits it locally and absence injects no default. Preserve mixed boundary lifetimes and independent root options without native cache conversion, inferred cost/usage or retention guarantees. This supersedes the earlier text-marker TTL exclusion only; Anthropic/Gemini and richer/mixed marker formats retain their prior restrictions. The v33 source's nullable unconstrained string remains unchanged by this bounded runtime subset.

Actual OpenAI7.23.0 SDK sockets preserve TTL on both bases/routes. Actual OpenRouter1.4.18 sockets show its generated serializer removes TTL before HTTP; raw compatible HTTP supports the field, but typed support for that pinned client is not certified. See [plan](plans/530-breakpoint-ttl.md), [contract](../contracts/prompt-cache-breakpoints.md#optional-text-breakpoint-ttl-530), [official OpenAI reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) and [OpenRouter schema](https://openrouter.ai/openapi.json), checked 2026-10-25. Full #116 and Jev #7 remain open.


## User model operation source guard (#528)

The sixth structural pin monitors GET /models/user, its four inline query objects, explicit operation bearer security and HTTP 200 list-root/array/Model definitions. The offline/live commands validate all six pins and compute complete source projections before printing results, with one bounded credential-free fetch and no pin writes. Security requirements retain literal keys and scopes; missing/malformed explicit declarations fail safely. See [contract](../contracts/user-model-schema.md) and [plan](plans/528-user-model-schema.md). This closes only the separate selected-operation monitoring gap. Rich metadata publication, unsupported query values, upstream preferences/privacy/regions and full #116 remain release gates; #7 is unchanged.

## Reviewed source drift checkpoint (#526)

Request pin v33 records optional PromptCacheBreakpoint.ttl:string|null. Query pin v5 removes only offset's nullable:false marker, retaining integer/null semantics. Model-response pin v3 restores seven nullable:true markers alongside explicit nullable arrays. Independent shapes, previous full digests and controlled CLI drift/stale/no-write cases preserve bounded structural tracking. Count/single pins and runtime restrictions remain unchanged; this does not enable breakpoint TTL. Existing drift was reconciled before adding the separate user-operation source guard, which remains follow-up work under #116. Jev #7 is unchanged. See [plan](plans/526-reviewed-source-drift.md) and [official source](https://openrouter.ai/openapi.json).

## Proxy user model collection (#524)

OpenRouter1.4.18 models.listForUser reaches /api/v1/models/user with explicit operation bearer, text output defaults and bounded output/sort/paging. Current proxy model/provider IAM, full catalog capture, per-page private audit and no-store remain shared; fixed relative continuations stay on the user route and reevaluate permissions. The compatible collection ID is reserved over OpenAI retrieval; legacy user alias reads remain available. Typed SDK rich-row validation still rejects explicit all when basic aliases are present. Upstream account preferences/privacy/regions, metadata provisioning, this operation's source pin and full #116 remain open; no Jev #7 decision changes. See [plan](plans/524-user-model-discovery.md), [contract](../contracts/user-model-discovery.md) and [official source](https://openrouter.ai/openapi.json).

## OpenAI-style model retrieval extension (#522)

Installed OpenAI7.23.0 models.retrieve(id) now uses one encoded model parameter on /v1/models/{model} and /api/v1/models/{model}, returning a bare exact listing row, including basic aliases. Preserve model/final-provider IAM, whole-catalog capture, private count0/1 audit and no-store; metadata targets never redirect. OpenRouter models.get remains a separate wrapped rich-only singular operation. Local encoding/length/syntax and compatible count-path precedence are explicit restrictions; no claim is made for raw nested aliases, new proxy behavior or full discovery. Five OpenRouter pins remain unchanged and do not certify this OpenAI operation. Full #116 and unresolved #7 remain open. See [plan](plans/522-openai-model-retrieval.md), [contract](../contracts/openai-model-retrieval.md) and [official OpenAI reference](https://developers.openai.com/api/reference/resources/models/methods/retrieve).

## Private model discovery responses (#518)

Legacy/compatible listing, compatible count and exact model lookup now consistently emit Cache-Control: no-store on recognized paths, including errors and Node pre-header fallback. Installed OpenRouter1.4.18/OpenAI7.23.0 socket tests retain payload compatibility, current model/provider IAM, required private audit and fresh continuations. This is a local privacy guarantee for compliant HTTP caches; previous copies, client-internal state and proxy configuration remain external. Schema pins, routing and accounting are unchanged; complete compatibility #116 and unresolved #7 remain open. See [plan](plans/518-discovery-no-store.md) and [contract](../contracts/model-discovery-cache.md).

Tracking issue: [#116](https://github.com/Theorvane/IAMRouter/issues/116).

## Single model source guard (#515)

A fifth version1 pin now selects getModel path/operation, complete author/slug required path parameters, HTTP200 JSON root and whole ModelResponse/Model definitions. Existing model-response coverage continues to monitor referenced metadata bodies. Five-pin offline/live commands retain one bounded credential-free retrieval, all-pin validation before fetch, atomic invalid-source output and separate drift results without writes. Previous four pin bytes and runtime controls stay unchanged. This closes the selected lookup structural gap, with semantic/instance validation, unselected targets/status/media/headers, broad alias resolution and complete #116 still open. See [plan](plans/515-single-model-schema.md) and [contract](../contracts/single-model-schema.md).

## Exact single model discovery (#514)

The installed OpenRouter models.get operation now reaches GET /api/v1/model/{author}/{slug} for exact published rich aliases, including explicit variants and safe Unicode. Shared full catalog validation, current model/final-provider IAM and required sanitized audit apply; hidden/unknown models share404, visible missing rich metadata returns503 and recognized responses are no-store. Metadata slug targets never grant redirects or routing authority. The local bounded path/encoding/query rules are explicit restrictions; broad slug alias resolution and endpoint inventory remain open. The fifth source guard now monitors selected operation/path/root/Model structures alongside existing metadata definitions; structural coverage remains bounded. Complete compatibility #116 and unresolved #7 remain open. See [plan](plans/514-single-model-discovery.md) and [contract](../contracts/single-model-discovery.md).

## Exact advertised price query ranges (#512)

Compatible discovery supports min_price/max_price/min_output_price/max_output_price with inclusive USD-per-million semantics and exact decimal comparison against captured base per-token prices. Unknown prices cannot match selected ranges; omitted ranges preserve existing listing behavior. Bounded local syntax, exact reversed-pair rejection, original continuation spelling, shared model/provider IAM/private audit and installed SDK socket cases apply. Query pin v4 adds four complete official parameter objects and preserves previous/historical projections; other pins remain byte-identical. Prices may be stale/inaccurate, and SDK numeric serialization can lose precision before transmission. This does not certify billed cost, refresh data, choose routes or complete #116. See [plan](plans/512-model-price-ranges.md) and [contract](../contracts/model-price-ranges.md).

## Reviewed official source drift (#509)

Request pin v32 records new optional alignment/safeguard response references and both optional boolean defer_loading declarations. Model-response pin v2 removes only seven legacy nullable:true markers while retaining explicit nullable number/integer arrays. Independent shapes, old-version rejection, exact prior-digest reconstruction and controlled CLI drift cases cover the refresh; query/count pins remain unchanged. Alignment/AlignmentCallRecord/ArmorSafeguardResult bodies were inspected but remain outside the fixed target selection. Structural tracking does not implement these runtime fields or plugins, certify safeguards or change IAM/audit/usage. Full #116 and unresolved #7 remain open. See [plan](plans/509-reviewed-schema-drift.md), [chat contract](../contracts/openrouter-schema-drift.md) and [response contract](../contracts/model-response-schema.md).

## Product requirement and release gate

The contributor requires external tools to register and use IAMRouter with OpenRouter-compatible model APIs. Compatibility is a release requirement, covering client registration, discovery, request/response formats, streaming and tool-call workflows across approved delegated and managed destinations. Each supported operation must preserve authentication, IAM, limits, metadata audit and usage accounting. Never declare complete compatibility from a successful text-chat demo.

The current build is partial. The table is an implementation inventory, not a claim that missing capabilities are optional. Provider-specific native APIs remain a separate scope.

## External-client configuration

For tools supporting a configurable OpenRouter/OpenAI-compatible endpoint:

- Base URL: `https://<gateway-host>/api/v1` (existing `/v1` also remains available).
- API key: the user's IAMRouter proxy token; provider keys stay server held.
- Model: an administrator-published alias visible to that token. An OpenRouter-style alias such as `openai/example-model` must be explicitly published; arbitrary model IDs do not become eligible.
- Optional upstream attribution: user is an exact string on managed OpenAI/delegated OpenRouter requests. Authenticated IAMRouter identity still controls permissions, limits and operational attribution; the field is not a login or credential. Native Anthropic/Gemini supplied values reject before secrets.
- Current text-chat request: model plus string-content messages (exact text-part arrays on supported roles also normalize to strings), optional stream false (or true for delegated text/function streams and managed OpenAI text/refusal/function or Anthropic text/function or Gemini text/function streams when the corresponding trusted invoker is installed), optional n=1 and positive-integer max_tokens or max_completion_tokens and optional stop (string or up to four strings), optional top_p (finite number in 0..1), and optional temperature (finite number in 0..2; direct Anthropic 0..1). Discovery uses GET models; chat uses POST chat/completions relative to the base.

Tools with a hardcoded openrouter.ai host need a configurable endpoint or an integration change. Path aliases alone do not make tools needing streaming, function calls or advanced parameters work.

## Compatibility matrix

| Area | Current state | Remaining acceptance gate |
| --- | --- | --- |
| Base paths and Bearer token | /api/v1 chat/models aliases and IAM-filtered /models/count; shared proxy authorization; pinned OpenAI SDK smoke tests | Broader direct streaming and named-client workflows; OpenCode 1.18.5 explicit custom-provider registration/text is verified on delegated and managed OpenAI/Anthropic/Gemini fixture routes |
| Model discovery | IAM-filtered aliases and exact single rich model lookup; optional administrator-published SDK-required and bounded descriptive/date/identifier metadata, bounded offset/limit paging and bounded all-member input/parameter lists, minimum-context filters and standalone text or all output-modality filters (parsers reject combined text,image lists), literal name/slug/alias search, inclusive exact base-price and Artificial Analysis index ranges and creation/context/benchmark/exact-price ordering on /api/v1; separate supported-query structural pin | Metadata provisioning/refresh, remaining filters/sorts, broader optional fields and complete discovery workflows |
| Non-streaming text chat | One normalized choice with portable output/sampling controls, provider-bounded verbosity/effort, delegated min_p/top_a/repetition_penalty, bounded OpenAI/OpenRouter logprobs/top_logprobs with content/refusal token alternatives and bytes, and Gemini chosen/alternative probabilities with unavailable bytes | Anthropic probability mapping, remaining request/response schema, sampling and capability metadata |
| Streaming | Managed OpenAI/delegated OpenRouter nullable probability controls and bounded choice-level content/refusal token alternatives/bytes, including private final usage-choice probabilities after required handoffs; managed Gemini HTTP text/function streams with exact initial version identity, complete objects with bounded same-part signatures through raw HTTP/OpenAI SDK and explicitly configured OpenCode, dense call indices, clean framed EOF, final reported totals and actual SDK/persisted direct/dual checks on both bases; managed Anthropic HTTP text/function streams with bounded JSON arguments, generated persisted direct/dual wiring, cumulative aggregate usage and actual OpenAI/OpenRouter SDK checks on both bases; managed OpenAI HTTP text/refusal/indexed function streams with per-attempt usage/audit, generated persisted direct/dual wiring and actual SDK checks on both bases; delegated HTTP text/refusal/scalar/detail reasoning and indexed function streams with bounded validation, awaited delivery, cancellation, final usage metadata and interruption audit; both installed SDKs exercise function workflows on both bases; OpenCode 1.18.5 reads a fixture through a streamed function and completes correlated results on delegated and managed OpenAI/Anthropic/Gemini fixture routes | Gemini partial-argument streams and Anthropic/Gemini thinking/server-tool streams, native custom/multimodal and other tool variants, unselected schema targets, additional stream option fields and full named external-client conformance |
| Tool calling | Validated function-tool requests and complete text-only result histories; delegated OpenRouter nonstream/stream assistant calls and direct OpenAI nonstream/stream calls and bounded managed Anthropic nonstream/stream declarations/choices/calls/correlated results; bounded managed Gemini nonstream/stream declarations/choices/calls/results with thinking disabled, plus official nonstream/stream same-part tool-call signature replay through raw HTTP/OpenAI SDK and explicitly configured OpenCode; SDK socket tests cover two-function continuations and fresh IAM | Server/custom tools, rich content, other native mappings and broader named external-tool workflows and application configurations |
| Rich inputs and outputs | Bounded canonical inline user images on direct OpenAI/delegated OpenRouter; omitted-detail native images on Anthropic (PNG/JPEG/WebP/GIF) and Gemini (PNG/JPEG/WebP), with native history maximum20; pinned OpenCode local PNG/text/tool-result/Deny/cancellation probes on four routes and both bases; text-only parts normalize to strings; validated refusal, scalar reasoning (including bounded reasoning-only stop/length) and summary/text/encrypted detail responses; service tier/fingerprint/native finish metadata on supported routes | Remote/file images, supplied native detail/resolution controls, broader MIME/image caching/output/audio/video/file content, native thinking/block semantics, broader structured reasoning request controls and native detail history, local JSON-schema output enforcement and server-tool details |
| Client routing controls | Rejected today | Client preferences narrow approved model/provider scope; no arbitrary destinations or authority widening |
| Errors | /api/v1 numeric status codes, fixed messages, safe local reason/typed metadata, request ID and compatible midstream error chunks; observed408/429/503/504 for nonstream/pre-stream JSON failures with bounded Retry-After only for429/503; legacy /v1 symbolic codes/generic upstream502 | Broader upstream error_type/status propagation, noncanonical HTTP-date forms, midstream retry hints and full provider streaming errors |
| Other model-use endpoints | Not implemented | Inventory completions, responses, embeddings and generation lookup against external-tool requirements and authorization |
| Usage reporting | Aggregate counters with missing/partial/invalid classifications; bounded nonstream categories on direct OpenAI/delegated OpenRouter and final delegated, managed OpenAI and bounded Anthropic/Gemini aggregate stream usage and Gemini informational cached/reasoning categories and Anthropic cache-aware aggregates/read-write categories on nonstream and text/function streams | Other native categories, category ledger reporting, provider-billed cost/BYOK/server-tool projection and complete usage certification |
| Operational IAMRouter APIs | Usage/audit extensions on /v1 | Keep their authorization and contracts explicit during compatibility expansion |

## Compatible models count endpoint (#506)

GET /api/v1/models/count returns data.count through installed OpenRouter 1.4.18 sockets with shared proxy authentication, enabled model/final-provider IAM, full catalog capture/validation and required private models-counted audit. Only output_modalities is accepted: omitted defaults to text, explicit `text`, or standalone `all`; other, mixed or repeated values reject before catalog reads. Success is no-store; existing list defaults remain unchanged. Raw and SDK fixtures verify visible alias counts, Deny/fresh state, private dependency failures and persisted audit/history projection. Local proxy-token IAM defines credential visibility independently of upstream management-key error examples. The separate fourth count pin now monitors selected count structures; other endpoints, full #116 and unresolved #7 remain open. See [plan](plans/506-model-count.md), [contract](../contracts/model-count.md) and [official reference](https://openrouter.ai/docs/api/api-reference/models/get-total-count-of-available-models).

## Official count schema pin (#508)

A separate version1 fourth pin selects GET /models/count identity, complete output_modalities parameter, HTTP200 application/json response reference and ModelsCountResponse definition. Offline/live CLI checks cover it alongside the unchanged three pins with one bounded credential-free fixed-host download. Independent source/CLI fixtures cover count and simultaneous drift, malformed/private failure and no writes. Runtime defaults/IAM/bounds are not manufactured into the official shape. This closes the selected count structural-drift gap; instance conformance, unselected reference bodies/status/media/headers, other endpoints, full #116 and unresolved #7 remain open. See [plan](plans/508-model-count-schema.md) and [contract](../contracts/model-count-schema.md).

## Current conformance checkpoint (2026-10-06)

The separate version-2 model-query pin covers eight supported discovery parameter objects and GET operation identity; both offline/live commands validate it alongside the chat pin and the separate version-1 model-response pin. The latter covers the exact GET models HTTP200 application/json envelope and twenty-one reviewed referenced metadata definitions. This does not certify runtime instances, unselected/ref targets or complete discovery.

The version-31 pin tracks thirty-four selected request fields, twenty-four selected request/history definitions, five stream definitions, five successful-response definitions, three usage/billing definitions and eight reasoning definitions, plus the selected message-name and tool-history maps. The message-role union, complete system/developer/user definitions, whole image_url definition and content-item union are now selected; whole assistant/tool schemas remain tracked through their existing maps. Structural drift coverage does not validate every runtime instance or certify every referenced capability. In particular, server-tool schema coverage does not enable server tools, and the documented verbosity/native-finish extensions remain outside the published chat schema or pinned OpenRouter SDK surface.

Actual OpenRouter 1.4.18 and OpenAI 7.23.0 SDK socket tests cover the supported subsets with controlled upstream fixtures. They do not certify named external applications or live model capability. Compatible /api/v1 completions project unavailable fingerprints to null and omit incomplete usage, while the ledger preserves known counters and missing/partial/invalid status. Legacy omissions/sparse usage and null stream fingerprints retain their measured SDK gaps. The pinned OpenRouter chat SDK strips native_finish_reason; raw HTTP and the OpenAI SDK preserve that extension.

Installed OpenCode 1.18.5 separately passes ninety-eight isolated local-gateway probes (fifty existing plus forty-eight image cases): delegated and managed OpenAI/Anthropic/Gemini registration, text/function-result workflows, local PNG attachment and image-preserving read-result continuation, initial and follow-up Deny, process-disconnect accounting and explicit signed-Google namespace success on both bases. Image probes explicitly configure text/image input modalities and retain omitted detail; signed-image combinations are not certified. Default signed-Google loss is an intentionally bounded failure measurement because its outer 5xx retries have no cap. The transport is mocked at fixed approved hosts. This does not certify automatic gateway model discovery, general interactive cancellation/retry behavior, live providers, other client versions or complete external-tool compatibility. See [reproduction guide](opencode-conformance.md).

Managed OpenAI text/refusal streams now reach both public chat bases through the optional trusted direct stream port, generated from stored native registrations in direct/dual PostgreSQL servers. Captured fixed-host transport and exact configured upstream IDs pass through the existing managed IAM/limits/Jev/order coordinator, per-attempt usage/audit and bounded HTTP delivery. Final usage/DONE require successful handoffs; no fallback follows emitted output or cancellation. Both installed SDKs pass socket probes on both bases, including native-body abort accounting. Unsupported selected native registrations fail before provider-key lookup without changing selection. Managed OpenAI function streams now use the same controls and complete two-call/result lifecycles with both SDKs on both bases; completed calls stay outside routing/accounting metadata. Trusted function availability is checked per route kind. Generated PostgreSQL direct/dual adapters replace runtime overrides. Custom/server tools, native thinking/rich streaming, model snapshot equivalence and broader named-application conformance remain open; the isolated OpenCode 1.18.5 managed text/function/Deny/process-disconnect subset is now verified. See [function plan](plans/388-public-managed-functions.md) and [function contract](../contracts/public-managed-functions.md). See [plan](plans/380-managed-gateway-stream.md) and [contract](../contracts/managed-gateway-stream.md).

All supported paths keep authentication, complete destination IAM with explicit Deny precedence, limits, required audit and usage persistence. Sensitive reasoning/opaque details, prompts, responses and credentials stay out of operational records/errors. Complete final usage and DONE require successful persistence; final tier/fingerprint/native metadata comes only from the actual usage event, and scalar/detail reasoning is never replayed there. Physical socket acknowledgment, durable failed-audit recovery, remaining native/rich streaming and other tool variants, transitive fragment-schema drift, metadata refresh, structured reasoning request controls, native history mappings and named external-client workflows remain release gates under #116.

## Implementation sequence

1. Base paths and an integration harness: this issue.
2. Supported model metadata and standard request controls with provider capability mapping.
3. Tool-call lifecycle and structured output normalization.
4. Streaming across providers with audited interruption and unknown-usage handling.
5. Source-pinned conformance cases plus SDK and named external-tool smoke tests for the supported surface. Compatibility gaps block the release claim.

Every feature needs its own issue, English plan and red/green contract cases. Routing and privileged debug fields must retain the security invariants; accepting arbitrary JSON and forwarding it upstream does not satisfy compatibility.

The first streaming preparation slice parses bounded SSE data events without exposing a streaming client route. It handles line and byte boundaries, comments, multiline data, strict UTF-8, incomplete EOF, backpressure and early reader cancellation. It leaves `[DONE]`, provider chunks, usage and midstream errors to later layers. See [plan](plans/188-bounded-sse-parser.md) and [contract](../contracts/streaming-sse-framing.md).

The next internal decoder classifies individual delegated OpenRouter text chunks, the documented content-free repeated-finish usage chunk, an empty-choice usage compatibility variant, `[DONE]` and top-level midstream errors. It validates selected model scope and rejects malformed, multi-choice, tool and rich deltas with fixed errors. It does not validate sequence, persist usage or emit client SSE. See [plan](plans/190-openrouter-stream-chunks.md) and [contract](../contracts/openrouter-stream-chunks.md).

The internal sequence validator checks stable response identity and client model alias, terminal ordering, final usage and `[DONE]` over decoded text events. It treats upstream errors, malformed order and incomplete streams as possibly billed failures, without retaining response text. It does not integrate transport, accounting, audit or client SSE. See [plan](plans/192-openrouter-stream-sequence.md) and [contract](../contracts/openrouter-stream-sequence.md).

The internal byte-stream consumer composes framing, text-chunk decoding and sequence validation for an already opened upstream stream. It awaits validated delta delivery, stops on `[DONE]` or an upstream error, and converts framing, transport and callback failures into safe possibly-billed failures. It does not yet open the provider request, persist usage/audit or emit client SSE. See [plan](plans/196-openrouter-stream-consumer.md) and [contract](../contracts/openrouter-stream-consumer.md).

The internal HTTP response boundary checks status, SSE media type and body before invoking that consumer. It classifies non-200 responses without reading their bodies and converts incomplete or invalid streams to existing safe delegated failures. It does not issue the HTTP request, write audit/usage or enable a client stream. See [plan](plans/198-openrouter-stream-response.md) and [contract](../contracts/openrouter-stream-response.md).

The delegated OpenRouter request adapter captures the IAM-approved upstream model and final-provider slug set before resolving a credential. Its HTTP body and response-scope check use that immutable attempt, even if a caller-owned object changes during the await. The delegated streaming invoker reuses this boundary. See [plan](plans/200-openrouter-attempt-snapshot.md) and [contract](../contracts/openrouter-attempt-snapshot.md).

The internal delegated text-stream invoker now sends one `stream:true` request to the same fixed endpoint with the same captured model/provider scope and text/sampling request preparation as the non-streaming adapter. It rejects tool controls before credential lookup, awaits validated SSE deltas, and returns final usage only after a complete sequence. The delegated HTTP composition now wires it to both chat paths through shared IAM, limits, accounting and audit; direct/tool streams remain unsupported. See [plan](plans/202-openrouter-stream-invoker.md) and [contract](../contracts/openrouter-stream-invoker.md).

The internal client SSE encoder projects validated text deltas, complete usage and `[DONE]` into OpenRouter-shaped frames using the authorized client model alias. It escapes text within a single data frame and suppresses incomplete usage instead of fabricating counters. This suppression is an explicit gap against OpenRouter's documented final usage frame. The encoder does not validate event order, send HTTP bytes, record usage/audit or enable client `stream:true`. See [plan](plans/204-openrouter-client-sse.md) and [contract](../contracts/openrouter-client-sse.md).

The delegated text-stream composition now runs validated deltas through the existing IAM, verified provider mapping, limit, usage and audit coordinator. It returns usage and `[DONE]` frames only after the success handoff; partial output on later failures has no terminal success frames. The [HTTP composition](../contracts/delegated-http-stream.md) implements bounded delivery, client cancellation and post-accounting interruption audit. Direct-provider streams, physical socket acknowledgment and durable failed-audit recovery remain open. See [plan](plans/206-delegated-text-stream.md) and [contract](../contracts/delegated-text-stream.md).

## Sources checked 2026-09-28

OpenRouter documents /api/v1 with Bearer authentication and configurable SDK base URLs: [authentication](https://openrouter.ai/docs/api_reference/authentication). Its unified chat schema includes additional parameters, tools, richer messages and response fields: [API overview](https://openrouter.ai/docs/api_reference/overview). Streaming uses SSE and has distinct pre-stream and mid-stream errors: [streaming](https://openrouter.ai/docs/api_reference/streaming). The [official OpenAPI specification](https://openrouter.ai/openapi.json) supplies the selected structural drift pin; full instance and client conformance remain open.

## Output-token limit conformance

The current adapters support max_tokens through both client paths, including direct registration caps, omission defaults, malformed-value rejection and captured values during asynchronous credential resolution. See [contract](../contracts/client-output-limits.md) and [plan](plans/118-client-output-limits.md). Full compatibility remains pending.

## Error display conformance

Fixed error.message is available for all gateway failures and the Node bridge fallback. Legacy /v1 symbolic codes remain unchanged; /api/v1 uses numeric HTTP status, metadata.iamrouter_code and allowlisted metadata.error_type. Pre-frame JSON and sanitized compatible midstream error chunks are implemented. Precise upstream error_type propagation, retry hints and broader provider stream mappings remain open. See [contract](../contracts/safe-client-errors.md).

Numeric error envelope conformance is tracked in [plan](plans/122-openrouter-error-schema.md) and [contract](../contracts/openrouter-error-schema.md).

## Stop-sequence conformance

Portable stop strings/lists map across all four adapters without exposing their contents in metadata. Null/omission, bounded dense lists, immutable capture and combined output settings are covered. Provider-specific longer lists and per-model capability handling remain open. See [contract](../contracts/client-stop-sequences.md).

## Completion-token alias conformance

max_completion_tokens maps to the existing output-maximum pipeline across both paths and four adapters. Equal simultaneous maxima are accepted; differing pairs reject as an explicit local restriction rather than claiming undocumented OpenRouter precedence. Native reasoning-model field selection and broader request/model capabilities remain open. See [plan](plans/126-completion-token-alias.md) and [contract](../contracts/client-output-limits.md).

## Temperature conformance

Client temperature maps to native fields across four adapters with omission/capture, combined-stop/output and security/accounting coverage. Client range is 0..2; direct Anthropic enforces 0..1 without clamping. Per-model and paired sampling support remain compatibility gaps. See [contract](../contracts/client-temperature.md) and [plan](plans/130-client-temperature.md).

## top_p conformance

The portable 0..1 top_p field maps across four adapters with omission, captured-value, combined-stop/output and security/accounting cases. Model-dependent sampling restrictions remain open, particularly current Anthropic restrictions; native mapping does not imply universal model support. See [contract](../contracts/client-top-p.md) and [plan](plans/128-client-top-p.md).

## Single-choice and SDK smoke conformance

Optional n=1 maps to the current one-choice contract across four adapters; other counts reject explicitly. Pinned development-only OpenAI SDK 7.23.0 exercises configured baseURL/proxy token, model discovery, text chat and safe failures on loopback gateway sockets. This is partial SDK coverage: streaming, tool workflows, official-schema drift, full response validation and named external applications remain open. See [plan](plans/134-single-choice-sdk.md) and [contract](../contracts/client-single-choice.md).

## Local typed error conformance

Fixed metadata.error_type is available alongside numeric codes and local reasons on compatible paths. Known local causes map to documented vocabulary; dependency failures use server and collapsed provider failures remain unmapped. Precise upstream cause propagation, retry hints and broader provider stream-error mappings remain open. See [plan](plans/132-typed-client-errors.md) and [contract](../contracts/openrouter-error-schema.md).

## Official request schema drift coverage

A provenance-checked version-7 structural pin covers eighteen source-declared chat request fields, six selected request definitions, four streaming response definitions, four message-name fields and tool-call/result message structures, plus required fields and request reference/document versions. The offline gate checks integrity; an explicit fixed-host network command detects selected structural drift without auto-updating the pin. Other referenced definitions and full schema instance validation remain uncovered. The retrieved ChatRequest does not declare n; local n=1 is SDK support. Optional model and broader source behaviors remain gaps. See [base plan](plans/138-openrouter-schema-drift.md), [tool plan](plans/186-function-tool-schema-drift.md), [stream plan](plans/193-stream-response-schema-drift.md) and [contract](../contracts/openrouter-schema-drift.md).

## Nullable optional chat controls

The four nullable token/sampling controls now enter the existing omission path across both client paths and four adapters. No native null/default is injected. Official model omission, other fields, streaming/tools and complete external-client conformance remain open. See [plan](plans/140-nullable-chat-controls.md) and [output contract](../contracts/client-output-limits.md).

## Upstream single-choice conformance

OpenAI/OpenRouter/Gemini normalize only a validated native singleton rather than truncating alternatives. OpenAI/OpenRouter index must be 0; optional Gemini index is validated. Anthropic multi-block text remains one message. Safe post-response failure accounting remains effective. Multichoice and complete response conformance remain open. See [contract](../contracts/upstream-single-choice.md) and [plan](plans/136-upstream-choice-count.md).

## User text content parts

Text-only content arrays on system/developer/user/assistant are normalized to strings across both external paths and four providers. Native block/cache boundaries are not retained; mixed modalities, tools and streaming remain open. See [plan](plans/144-user-text-parts.md) and [contract](../contracts/client-user-text-parts.md).

## Developer instruction prefix

Leading developer text instructions are supported with immutable capture. OpenAI/OpenRouter preserve roles; Anthropic/Gemini use a combined native instruction field without separate role priority. Mid-conversation instructions, rich/tool messages and full external-client workflows remain open. See [plan](plans/142-developer-messages.md) and [contract](../contracts/client-developer-messages.md).

## Instruction and assistant-history text parts

Both prefixes accept exact text arrays on all four supported roles using literal concatenation. Leading instruction order, immutable capture, strict keys, IAM/limits/audit and safe usage remain enforced across four adapters and actual SDK cases. Native string contracts remain unchanged; block/cache semantics, multimodal/refusal/tool arrays and stream workflows remain open. See [plan](plans/148-message-text-parts.md) and [contract](../contracts/client-user-text-parts.md).

## Non-streaming refusal/filter response subset

OpenAI and delegated OpenRouter preserve optional string/null refusal and content_filter, including null content only when refusal/filter signals justify it. SDK and both-prefix coverage retains security/accounting controls and safe malformed-response failures. Valid refusals are successful deliveries; metadata audit does not record their text. Bounded native Anthropic refusal/Gemini SAFETY mappings, non-streaming function outcomes and delegated refusal streams are implemented separately. Rich native outcomes, direct/tool streams and complete response-schema coverage remain open. See [plan](plans/146-refusal-outcomes.md) and [contract](../contracts/refusal-outcomes.md).

## Direct Anthropic refusal subset

Explicit non-streaming Anthropic refusal with valid empty/text-only content maps to null-content/content_filter and refusal=null. Partial text and stop_details are not forwarded. Both prefixes, actual SDK, normal text parity, configured backup, usage/missing/invalid accounting and security gates are covered. Rich native blocks, provider billing-category projections, automatic refusal fallback and stream/tool workflows remain incomplete. See [plan](plans/152-anthropic-refusals.md) and [contract](../contracts/anthropic-refusals.md).

## Direct Gemini SAFETY subset

Empty direct Gemini SAFETY prompt/candidate blocks map to null-content/content_filter with success-delivery accounting and no fallback. Both prefixes, actual SDK, usage/missing/invalid accounting, malformed-block and security gate cases are covered. Bounded Anthropic explicit refusals are implemented separately; other native reasons, populated block shapes and native tool/stream workflows remain open. See [plan](plans/150-gemini-safety.md) and [contract](../contracts/gemini-safety.md).

## Frequency and presence penalty subset

Optional nullable penalties in [-2,2] map to OpenAI/OpenRouter native names and Gemini camelCase fields with exact values and omission defaults. Direct Anthropic non-null values fail before credentials/transport. Both paths, SDK, scalar capture, Google standalone settings and security/accounting cases are covered. Per-model support, capability-aware selection and broader sampling/tool/stream conformance remain pending. See [plan](plans/156-penalty-controls.md) and [contract](../contracts/client-penalties.md).
## Portable response-format subset

Exact text/json_object controls are captured and mapped across both paths. OpenAI/OpenRouter forward the format; Gemini maps MIME; Anthropic text uses its default and JSON fails before secret/transport. SDK, omission/capture, combined controls and security/accounting cases are covered. Per-model support, local output validation/repair, native schema mappings, native Anthropic JSON, capability selection and full tool/stream conformance remain pending. See [plan](plans/154-response-formats.md) and [contract](../contracts/client-response-formats.md).

## Client top-k subset

Nullable nonnegative safe-integer top_k preserves supplied values/defaults on both bases and SDK serialization. OpenRouter/Anthropic retain the external field; Gemini uses int32-bounded generationConfig.topK and direct OpenAI rejects supplied controls before secrets. Capture, settings-only configuration, malformed inputs and shared security/accounting are covered. Newer Anthropic and model-specific Gemini restrictions remain upstream/model dependent; capability routing and full tool/stream/client conformance remain incomplete. top_k is included in the reviewed thirteen-field source projection; native schema/capability validation remains open. See [plan](plans/162-top-k.md) and [contract](../contracts/client-top-k.md).

## Client seed subset

Nullable safe-integer seed controls preserve omission defaults and values across both client bases and SDK requests. OpenAI/OpenRouter forward seed; Gemini generationConfig.seed is bounded by native signed int32, while Anthropic supplied seeds reject before credentials. Native capture, settings-only configuration and security/accounting paths are covered. Model-dependent support, deterministic output, native fingerprint synthesis and full client/tool/stream workflows remain open. Seed and top_k are now included in the reviewed source-drift allowlist; this does not guarantee runtime model support. See [plan](plans/160-client-seed.md) and [contract](../contracts/client-seed.md).

## Sampling-field source drift

The thirteen-field source projection includes seed/top_k integer/nullability structure and constraints, with missing/malformed/rehashed-map and annotation/unrelated-change coverage. The selected request fields and two format definitions are retained in version 3. Native provider schemas, runtime model support, other references and full instance/response/tool/stream/client conformance remain open. See [plan](plans/164-sampling-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Optional text speaker names

String name is supported on all four existing text roles and normalized text arrays. Both bases and SDK preserve exact OpenAI/OpenRouter names with immutable capture; direct Anthropic/Gemini reject supplied names before credentials. Names cannot override authenticated authority or accounting identity and stay out of metadata audit/errors. Native named-speaker semantics, other referenced-message fields and full tool/multimodal/stream/client workflows remain open. See [plan](plans/166-message-names.md) and [contract](../contracts/client-message-names.md).

## Referenced message-name source drift

The message-name subset introduced in version 3 remains selected in version 7. Malformed source containers, required lists and rehashed maps fail safely. Annotation and unrelated message-field changes are ignored. Full ChatMessages traversal, other fields and instance/stream/response conformance remain open. See [plan](plans/168-message-name-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## System fingerprint subset

Direct OpenAI and delegated OpenRouter preserve supplied string/null system_fingerprint, including normal/refusal/filter outcomes and SDK paths. Malformed fields fail safely with post-response accounting; native Anthropic/Gemini do not fabricate metadata. Fingerprints stay out of operational metadata and cannot establish authority, provider identity or deterministic output. Delegated text streaming also preserves validated chunk metadata and the actual usage-event fingerprint; null is a local OpenAI compatibility allowance. Direct/tool streams, full validation and other response metadata remain open. See [stream plan](plans/216-stream-fingerprints.md), [stream contract](../contracts/stream-fingerprints.md) and [plan](plans/170-system-fingerprint.md) and [contract](../contracts/system-fingerprint.md).

For normalized nonstream completions on /api/v1, an unavailable system_fingerprint is projected as null after required accounting and audit. Actual socket regressions with official OpenRouter SDK 1.4.18 accept managed OpenAI and delegated OpenRouter responses with unknown fingerprints. Native Anthropic/Gemini responses also receive this compatible null marker; native adapters and /v1 retain omission. Supplied values, SSE, errors and opaque generic responses remain unchanged. This repairs one required nullable response field, not full SDK certification: discovery metadata, sparse usage and other streaming/client cases remain separate work. See [plan](plans/226-compatible-fingerprint-null.md) and [contract](../contracts/compatible-completion-fingerprints.md).

## Function invocation response normalization

OpenAI/OpenRouter now preserve valid non-streaming function tool-call responses with matching tool_calls finish reason. Malformed, mismatched or legacy invocations still fail safely rather than dropping semantics. No-invocation defaults preserve ordinary text/refusal/filter outcomes; safe failure accounting and shared security controls remain covered. Text-only tool-result continuation is supported separately; broader tool compatibility remains open. See [plan](plans/182-function-tool-responses.md) and [contract](../contracts/function-tool-responses.md).

## Non-streaming finish reason validation

OpenAI/OpenRouter preserve stop/length/content_filter/explicit null. Unsupported/error/malformed/missing reasons now fail safely instead of being collapsed into successful null outcomes. Both SDK bases, ordinary/refusal/filter responses, shared denial controls and failed-attempt accounting are covered. Native mappings, full response-schema validation, tool/stream support and precise upstream error categories remain separate. See [plan](plans/174-upstream-finish-reasons.md) and [contract](../contracts/upstream-finish-reasons.md).

## Direct native stop reason validation

Anthropic end_turn/stop_sequence/max_tokens and Gemini STOP/MAX_TOKENS map to the supported stop/length text subset. Existing bounded refusal/SAFETY mappings stay intact. Other, malformed or missing native reasons now fail safely rather than reporting successful null-finish text. HTTP/SDK bases, failed-attempt accounting and shared security gates are covered. Other native blocked outcomes, tools, streams and complete response/client conformance remain open. See [plan](plans/176-native-stop-reasons.md) and [contract](../contracts/native-stop-reasons.md).

## Nullable client logit-bias subset

Omitted/null or exact finite numeric maps enter both compatible paths and SDK serialization. OpenAI/OpenRouter forward captured maps; direct Anthropic/Gemini reject non-null maps before secrets. IAM/limits/audit and usage attribution remain shared, with malformed inputs and failed attempts safely accounted for. The reviewed version-7 source-drift pin selects this official field; native model ranges and full tool/stream/client conformance remain open. See [plan](plans/178-client-logit-bias.md) and [contract](../contracts/client-logit-bias.md).

Validated non-streaming function-tool request controls pass through both compatible paths and the installed OpenAI SDK to delegated OpenRouter/direct OpenAI. Malformed and server-tool requests reject before route lookup; direct Anthropic/Gemini reject supplied controls before credentials. Valid assistant function-call responses preserve IDs, names, serialized arguments and matching finish reason; malformed, duplicate, mismatched or legacy calls fail with safe possible-billing accounting. Streaming, rich content, server tools and native mappings still block full compatibility. See [request plan](plans/180-function-tool-requests.md), [response plan](plans/182-function-tool-responses.md) and [response contract](../contracts/function-tool-responses.md).

## Client socket cancellation prerequisite

The Node bridge propagates interrupted uploads and premature response disconnections through Request.signal and preserves progressive backpressure-aware response delivery. The delegated HTTP text composition now observes that signal through upstream cancellation and separate interruption audit; direct/tool streaming remains open. See [plan](plans/208-http-client-disconnection.md) and [contract](../contracts/http-client-disconnection.md).

## Internal upstream cancellation prerequisite

The delegated text-stream invoker accepts a per-call abort signal, combines it with timeout, prevents cancelled pre-dispatch HTTP and terminates stalled SSE reads. Dispatched cancellation remains possibly billed with existing failed-attempt accounting and no replay. The delegated HTTP handler now supplies that signal and supports text streaming with interruption metadata and safe midstream errors; direct-provider cancellation remains open. See [plan](plans/210-openrouter-stream-cancellation.md) and [contract](../contracts/openrouter-stream-cancellation.md).

## Delegated client HTTP text streaming subset

Both bases accept delegated text-only stream:true with a configured trusted port; PostgreSQL dual composition supplies it. IAM, final-provider scope, limits, attempt usage and audit remain shared. Bounded delivery propagates request/body cancellation and uses safe JSON errors before frames or fixed SSE errors afterward, without terminal success on failure. Separate interruption metadata preserves accounted upstream success after delivery loss. Direct/tool/multimodal streams, additional stream option fields, incomplete final usage and named external-tool workflows remain gaps. See [plan](plans/212-delegated-http-stream.md) and [contract](../contracts/delegated-http-stream.md).

## Bounded stream usage options

Both bases accept nullable stream_options and exact optional boolean include_usage on delegated streams. The official [OpenAPI](https://openrouter.ai/openapi.json), checked 2026-10-02, marks that flag deprecated with no effect: false preserves final usage and all shared accounting/security gates. Non-null nonstream options reject as a local restriction; unknown options, direct/tool streams and missing final usage remain gaps. Version 6 selects the request field plus nested option structure. See [plan](plans/214-stream-usage-options.md) and [contract](../contracts/stream-usage-options.md).

## Delegated streaming fingerprint subset

Both bases and pinned SDK streamed chunks preserve opaque system_fingerprint string/null/omission, including independently supplied final usage metadata. The official OpenRouter stream schema selects strings; null is a local compatibility allowance. Malformed values fail safely with possible-billing accounting. Fingerprints stay outside IAM, limits, audit and ledger metadata, and missing token counters still yield no fabricated final usage frame. Other metadata, direct/tool/multimodal streams and full client conformance remain open. See [plan](plans/216-stream-fingerprints.md) and [contract](../contracts/stream-fingerprints.md).

## Pinned official OpenRouter SDK subset

Development-only @openrouter/sdk 1.4.18 runs twelve actual socket tests across both bases, through the real HTTP/Node boundary and delegated invoker with fixed-host fake upstream transport. Stream text/complete or unknown usage, portable serialized controls, supplied nonstream fingerprints, authorization/limit status and failed accounting are covered. No live inference or production dependency is added.

Compatible nonstream unknown fingerprints now deserialize as null. Actual SDK validation still rejects legacy omitted fingerprints, basic unconfigured/legacy discovery catalogs and legacy standalone midstream errors. Compatible /api/v1 midstream errors now deserialize as yielded error chunks with finishReason:error followed by EOF; callers must inspect their error fields. The official stream schema also rejects the gateway's local null fingerprint allowance. Tests recording gaps are an inventory and must evolve with implementing features, not certification of full compatibility. Named external-tool workflows, metadata provisioning/refresh, richer/direct/tool streams and complete conformance remain open. See [plan](plans/224-official-sdk.md) and [contract](../contracts/official-openrouter-sdk.md).

## Compatible midstream error subset

Started /api/v1 delegated failures now use delivered chunk identity and finish_reason:error alongside existing fixed numeric errors. Pre-frame JSON and legacy /v1 remain unchanged. EOF/no DONE, required accounting/audit and cancellation controls stay shared. Raw upstream error propagation, precise retry types and complete client conformance remain gaps. See [plan](plans/222-midstream-error-chunks.md) and [contract](../contracts/midstream-error-chunks.md).

## Delegated streaming refusal subset

Both chat bases support validated optional string/null refusal deltas and content_filter termination without fallback/replay. JSON framing preserves exact response text, with safe malformed-value failures and shared security/accounting controls. Usage-only events cannot discard substantive refusal text; missing usage remains unknown. Direct/tool/multimodal streams, structured request/history reasoning and full external-client conformance remain open; delegated scalar/detail reasoning response streams are implemented separately. See [plan](plans/218-stream-refusals.md) and [contract](../contracts/stream-refusals.md).

## Logit-bias source drift subset

Version 7 selects nullable logit_bias object/numeric-map structure as the eighteenth request field. Nullability, numeric type/format, key/count/value constraints and literal defaults cause drift; editorial annotations remain ignored. Exact-map/integrity gates reject malformed/rehashed/stale pins. Existing selected structures are unchanged. Runtime behavior, provider capability certification, full instance validation and other compatibility gaps remain unchanged. See [plan](plans/220-logit-bias-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Streaming native finish reason coverage

Delegated text streaming preserves exact optional native_finish_reason string/null on choices through both HTTP bases, including the actual repeated-finish usage event. Final metadata never falls back to earlier deltas, and empty-choice usage supplies none. Incomplete usage remains unknown to clients; malformed metadata fails safely even with incomplete usage. Canonical reasons, IAM, limits, required usage/audit gates and operational secrecy remain unchanged. Ordinary and terminal chunks, safe first/later failures, denial paths and actual OpenAI SDK retention are covered by [contract](../contracts/stream-native-finish-reason.md) and [plan](plans/266-stream-native-reason.md). Current official ChatStreamChoice and the pinned OpenRouter SDK omit this extension; SDK stripping and source coverage remain explicit gaps. Managed/tool streaming, full instance conformance and release gate #116 remain open.

## Delegated verbosity coverage

Both chat bases accept optional nullable verbosity with low/medium/high/xhigh/max for delegated nonstream and text streaming. Capture and forward supplied values exactly without defaults; null is a local omission allowance. Invalid values reject before routing, and native Google Gemini rejects supplied non-null values before credentials; direct OpenAI supports low/medium/high and Anthropic maps all five levels to effort. Existing IAM, limits, required accounting/audit, fixed destination scope and operational secrecy remain unchanged. Public HTTP, immutable request, tool-history and SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/268-client-verbosity.md). Current official ChatRequest and pinned OpenRouter SDK omit this documented field; SDK stripping, native capability mappings and source drift selection remain explicit gaps. No complete compatibility claim; release gate #116 remains open.

## Direct OpenAI verbosity coverage

Registered direct OpenAI nonstream chat forwards optional low/medium/high verbosity at top level on both HTTP bases. Null/omission inject no field/default; xhigh/max on direct OpenAI and non-null Gemini values reject before credentials; Anthropic maps all five levels to effort. Exact capture, sampling/output/tool controls, IAM, limits, required ledger/audit and safe possibly-billed failures remain effective. HTTP and actual SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/270-openai-verbosity.md). Model capability differences, Google mapping, native thinking/rich responses, managed streaming and OpenRouter source/SDK gaps remain explicit. Depends on PR #269; release gate #116 remains open.

## Direct Anthropic verbosity coverage

Registered direct Anthropic nonstream chat maps optional low/medium/high/xhigh/max verbosity to output_config.effort through both HTTP bases. Null/omission inject no output_config/default; no beta header or thinking configuration is added. Preserve native output caps, sampling/instruction translation, immutable capture and IAM/limits/required ledger/audit controls. Model support differs; existing non-text/thinking blocks still fail safely with possibly-billed accounting. Tests cover HTTP, actual compatible SDK sockets and that response limitation. See [contract](../contracts/client-verbosity.md) and [plan](plans/272-anthropic-verbosity.md). Depends on #271/#269; Google/native stream/thinking response/source/SDK compatibility and release gate #116 remain open.

## Delegated reasoning effort coverage

Both chat bases accept optional nullable reasoning_effort with max/xhigh/high/medium/low/minimal/none for delegated nonstream and text streaming. Capture and forward exact supplied values without defaults; approved model/provider scope, IAM, limits, output controls and required accounting/audit stay unchanged. Invalid values reject before routing, while direct Anthropic and unsupported Gemini values reject before credentials; direct OpenAI and the bounded Gemini subset map native fields. Actual SDK mapping and public-boundary cases are covered by [contract](../contracts/client-reasoning-effort.md) and [plan](plans/274-reasoning-effort.md). Fresh official OpenAPI and pinned SDK include max, unlike the shorter parameter overview. The current schema pin tracks reasoning_effort. Structured reasoning, other native mappings and richer request/history/response remain explicit gaps; request forwarding alone does not certify full reasoning compatibility. The direct OpenAI extension depends on PR #275; release gate #116 remains open.

## Direct OpenAI reasoning effort

Direct OpenAI forwards optional none/minimal/low/medium/high/xhigh/max as native reasoning_effort on nonstream requests through both bases. Null/omission inject no field or default; capture occurs once before credentials. Anthropic and unsupported Gemini non-null values reject before secrets, and managed streaming remains unsupported. IAM, Deny, limits, required audit/ledger and safe possibly-billed errors retain existing behavior. Model support/defaults differ; forwarding does not certify native reasoning response/history/usage capabilities or structured reasoning. See [plan](plans/278-openai-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Direct Gemini thinking levels

Direct Gemini maps optional minimal/low/medium/high to generationConfig.thinkingConfig.thinkingLevel without changing maxOutputTokens or other native settings. Null/omission add no thinking config/default; none/xhigh/max reject before credentials. No budget or nearest-level alias is invented. Models support different levels and Gemini 2.5 requires separate budgets; upstream capability rejection remains safely accounted. Returned thought:true or malformed thought flags fail safely instead of merging thinking into visible text; absent/false flags retain ordinary text behavior. IAM, Deny, limits, required audit/ledger and billing uncertainty remain shared. Thinking signatures/history/token details and managed streams remain gaps. Anthropic reasoning-effort mapping and its interaction with verbosity remain unresolved. See [plan](plans/280-gemini-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).


## Trusted model discovery subset

Optional administrator-published complete snapshots in the PostgreSQL catalog provide bounded OpenRouter model fields on /api/v1/models. The official SDK 1.4.18 now deserializes configured rich model lists and empty IAM-filtered lists over actual sockets; the page result retains exact context/price/moderation values. Legacy /v1 and unconfigured aliases retain basic behavior and documented SDK gaps. Filtered total_count and continuation links do not expose denied entries. Strict validation and deep capture preserve required audit, no upstream/secrets/limits/usage calls, and safe malformed-catalog failures.

Configured metadata supports the model response schema and bounded offset/limit iteration through the official SDK, including terminal empty pages. Administrator review/refresh, conservative multi-candidate metadata, publication APIs, broader optional fields, source-pinned model schema tracking and broader query filters remain separate work. Unconfigured aliases still lack required SDK metadata; complete discovery workflows remain unverified. Prices are advertised metadata, not billed cost. See [metadata plan](plans/228-discovery-metadata.md), [metadata contract](../contracts/model-discovery-metadata.md) and [paging contract](../contracts/model-list-paging.md).

## IAM-filtered model paging subset

/api/v1/models supports strict bounded offset/limit after complete-catalog validation and shared IAM filtering. Defaults0/500, limit1..1000, no-query full lists, visible total_count and fixed relative links match the reviewed bounded model-list behavior. Actual SDK 1.4.18 iteration is verified for small/default pages, null offset, exact multiples/terminal empty requests and a 501-model unpaged initial list. Legacy queries and other filters remain rejected. Current authorization is reevaluated for every page; denied metadata/counts stay hidden, and audit/immutable capture/no inference-side effects remain shared. No cross-request snapshot or full conformance claim is made. See [plan](plans/230-model-list-paging.md) and [contract](../contracts/model-list-paging.md).

## Official SDK non-streaming function-tool subset

Sixteen actual socket cases verify SDK 1.4.18 declarations/choice serialization, exact assistant function calls and a second text-result request through both bases and delegated OpenRouter/direct OpenAI. Follow-ups reevaluate authentication/IAM/limits/audit, retain separate attempt usage and keep tool content out of operational metadata. Malformed upstream calls and post-response audit failures remain safe failures. Streaming/native/server tools, rich results, automatic execution and named external-client workflows remain open. See [plan](plans/234-official-sdk-tools.md) and [contract](../contracts/official-sdk-tools.md).

## Referenced finish-reason source drift subset

Version 8 selects the common ChatFinishReasonEnum definition referenced by non-streaming and streaming choices. Enum/type/nullability, constraints, literal defaults and the unknown-value extension now cause drift without a reference change. All prior selected structures and the canonical official source hash remain unchanged. Runtime accepted reasons, native mappings, full response-instance validation and complete client conformance remain separate. See [plan](plans/236-finish-reason-schema.md) and [contract](../contracts/openrouter-schema-drift.md).


## Delegated streaming reasoning text subset

Both bases preserve optional string/null reasoning through bounded delegated streams and actual SDK 1.4.18 validation. Decoder/encoder checks, safe framing/failure, existing IAM/limits/usage/audit and cancellation controls remain shared; reasoning never enters operational metadata or completed summaries. Final usage cannot discard substantive reasoning or replay earlier text. Non-streaming scalar/detail responses and delegated streamed details are implemented in their separate contracts below. Structured request/history reasoning, native Anthropic/Gemini thinking responses and full external-client conformance remain open. The existing ChatStreamDelta source pin already selects this field. See [plan](plans/238-stream-reasoning.md) and [contract](../contracts/stream-reasoning.md).

## Non-streaming reasoning text subset

Already-valid direct OpenAI/delegated OpenRouter assistant responses preserve optional reasoning string/null through both bases and actual SDK 1.4.18 sockets. Current text/refusal/tool validation, IAM/limits, required accounting/audit and safe failed-attempt semantics stay shared; reasoning never enters operational metadata and missing usage stays unknown. Structured request controls and detailed history, native Anthropic/Gemini thinking mappings and full external-client conformance remain open. Summary/text/encrypted detail responses are implemented separately below. See [plan](plans/240-nonstream-reasoning.md) and [contract](../contracts/nonstream-reasoning.md).


## Nonstream response source drift

Version 9 tracks the official successful nonstream response reference plus ChatResult, ChatChoice and ChatAssistantMessage structures. Required fields, nullability, references and structural constraints cause drift; annotations remain ignored. Previously selected structures and source digest are unchanged. This is structural source tracking, not runtime certification or recursive usage/rich-content/reasoning-detail conformance. Release gate #116 remains partial. See [plan](plans/242-response-schema.md) and [contract](../contracts/openrouter-schema-drift.md).


## Chat usage source drift

Version 10 selects ChatUsage, CostDetails and ServerToolUseDetails, including inline token details, as bounded structural source coverage shared by chat and stream responses. Source selection does not imply runtime support for every field, server tools or complete usage/SDK conformance. Unknown usage and estimated versus billed costs retain existing behavior. All previous selections and the official source digest are unchanged. See [plan](plans/244-usage-schema.md) and [contract](../contracts/openrouter-schema-drift.md).


## Compatible nonstream usage availability

Normalized nonstream /api/v1 completions omit incomplete usage while keeping internal missing/partial/invalid reporting, allowing official OpenRouter SDK 1.4.18 to deserialize successful responses. Complete safe counters, including zero, remain. Actual socket tests cover direct OpenAI/delegated OpenRouter and sparse native Anthropic/Gemini normalization, shared denials and accounting failures. Detailed billing/token-category projection, incomplete stream usage, legacy SDK sparse usage and full conformance remain open. See [plan](plans/246-compatible-usage.md) and [contract](../contracts/compatible-completion-usage.md).


## Nonstream service tier metadata

Optional nonstream service_tier string/null is preserved by direct OpenAI and delegated OpenRouter across both bases and pinned official OpenRouter/OpenAI SDKs. Malformed values fail safely; IAM/limits/accounting remain shared and operational metadata excludes tier values. This is response metadata only; native tier mappings, request controls and complete conformance remain open; delegated streamed tier metadata is implemented separately below. See [plan](plans/248-service-tier.md) and [contract](../contracts/service-tier-responses.md).


## Delegated stream service tier metadata

Delegated text streams preserve optional service_tier string/null in chunks and actual final usage metadata through both bases and pinned official SDK sockets. Values do not influence policy/limits/accounting and remain outside operational metadata/errors. Malformed values retain safe first/later failures; absent final usage/tier is never inferred from prior chunks. Direct/tool/native streams, tier request controls and full conformance remain open. See [plan](plans/250-stream-service-tier.md) and [contract](../contracts/stream-service-tiers.md).


## Delegated min-p sampling subset

Nullable min_p finite 0..1 now passes both chat bases and pinned official SDKs to delegated OpenRouter nonstream/text-stream requests with exact values and approved provider scope. Direct OpenAI/Anthropic/Gemini supplied controls reject before credentials; null/omission preserves defaults. IAM/limits/audit/usage and safe failures remain shared. The current schema pin tracks min_p. Individual model capability, native mappings and complete compatibility remain open. See [plan](plans/252-min-p.md) and [contract](../contracts/client-min-p.md).

## Min-p request source drift

Version 11 selects min_p as the nineteenth request field. This bounded source guard does not certify native-provider support, runtime instance validation or full compatibility. Release gate #116 remains partial. See [plan](plans/254-min-p-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated top-a sampling subset

Nullable top_a finite 0..1 now passes both chat bases and pinned official SDKs to delegated OpenRouter nonstream/text-stream requests with exact values and approved provider scope. Direct OpenAI/Anthropic/Gemini supplied controls reject before credentials; null/omission preserves defaults. IAM/limits/audit/usage and safe failures remain shared. The current schema pin tracks top_a. Individual model capability, native mappings and complete compatibility remain open. See [plan](plans/256-top-a.md) and [contract](../contracts/client-top-a.md).

## Top-a request source drift

Version 12 selects top_a as the twentieth request field. This bounded source guard does not certify native-provider support, runtime instance validation or full compatibility. Release gate #116 remains partial. See [plan](plans/258-top-a-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated repetition-penalty sampling subset

Nullable repetition_penalty finite 0..2 now passes both chat bases and pinned official SDKs to delegated OpenRouter nonstream/text-stream requests with exact values and approved provider scope. Direct OpenAI/Anthropic/Gemini supplied controls reject before credentials; null/omission preserves defaults. IAM/limits/audit/usage and safe failures remain shared. The current schema pin tracks repetition_penalty. Individual model capability, native mappings and complete compatibility remain open. See [plan](plans/260-repetition-penalty.md) and [contract](../contracts/client-repetition-penalty.md).

## Repetition penalty request source drift

Version 13 selects repetition_penalty as the twenty-first request field. This bounded source guard does not certify runtime instance validation, native model support or full compatibility. Release gate #116 remains partial. See [plan](plans/262-repetition-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Nonstream native finish reasons

Documented nonstream native_finish_reason now survives both HTTP bases and OpenAI SDK raw JSON. Current official ChatChoice and pinned OpenRouter chat SDK omit the field, and that SDK strips it; source/SDK coverage is not claimed. Delegated streaming preserves this extension under its separate contract below. Native synthesis and full response/client conformance remain open. See [plan](plans/264-native-finish-reason.md) and [contract](../contracts/native-finish-reason.md).

## Reasoning-effort source drift subset

Version 14 selects reasoning_effort as the twenty-second request field. This bounded source guard does not certify runtime instance validation, native support or complete compatibility; release gate #116 remains open. See [plan](plans/276-reasoning-effort-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Referenced reasoning-detail source drift

Version 15 adds exactly eight reasoningDefinitions for nonstream/stream arrays, their shared union, summary/encrypted/text/server-tool-call variants and ReasoningFormat. Track structure, references, discriminator mappings, required lists, types/nullability, constraints, extensions and literal defaults while ignoring annotations. Missing/malformed source definitions and rehashed invalid exact maps fail safely; versions 1..14 reject. All version-14 selections and source provenance remain unchanged. Existing whole assistant/stream delta selections retain parent field/reference/required tracking. This does not enable runtime reasoning details, server tools, signatures/history, or complete reasoning/client compatibility. IAM, credentials, usage and audit behavior are unchanged. See [plan](plans/282-reasoning-details-schema.md).

## Nonstream reasoning-detail subset

Direct OpenAI and delegated OpenRouter preserve optional reasoning_details arrays, including empty arrays, with validated summary/text/encrypted items. Preserve opaque payloads, optional nullable string metadata and safe integer indices without parsing/verifying them. Unknown fields, malformed data and unsupported server-tool-call items fail safely with possibly-billed failed accounting. Existing finish/content/refusal/function rules, IAM/Deny/limits, required audit/ledger and missing usage remain unchanged. Operational records/errors exclude details and credentials. This response subset does not enable server tools or native thinking; delegated history details are covered by the separate history contract below. Delegated streamed details are implemented under their separate contract below. See [plan](plans/284-nonstream-reasoning-details.md) and [contract](../contracts/nonstream-reasoning-details.md).

## Delegated stream reasoning details

Both chat bases preserve validated reasoning_details arrays on delegated text-stream deltas, including empty arrays and omitted fields, in frame and item order. The summary/text/encrypted subset uses immutable snapshots and preserves opaque nullable metadata without interpretation or reconstruction. Malformed items, unknown fields and server-tool-call items fail safely with possibly-billed accounting. Any supplied detail field on a usage-only event rejects, including empty arrays and incomplete token counts, as an explicit local content-free-frame restriction. IAM/Deny/limits, required audit/ledger, cancellation and unknown usage remain shared; details stay outside operational records and errors. Direct/tool streams, structured reasoning request controls, native thinking and full external-client conformance remain open; delegated history details are covered separately below. See [plan](plans/286-stream-reasoning-details.md) and [contract](../contracts/stream-reasoning-details.md).

## Independent SSE content validation

The client encoder captures delta content/refusal once and rejects injected substantive or malformed fields on usage-only events before incomplete-count suppression. Absent/null/empty usage fields remain permitted without replay; exact delta strings/null/omission and JSON frame escaping remain intact. Authentication, IAM/Deny, limits, required audit/usage and operational content exclusion remain unchanged. This bounded validation does not certify all fields or complete external-client conformance. See [plan](plans/288-sse-content-validation.md) and [contract](../contracts/openrouter-client-sse.md).

## Nonstream token usage details

Direct OpenAI and delegated OpenRouter preserve recognized prompt/completion detail categories with exact omission/null/empty/zero semantics on both chat bases. Immutable allowlisted projection omits malformed groups independently and preserves aggregate accounting; details never fabricate totals or add ledger charges. Compatible incomplete usage remains omitted. Authentication/IAM/Deny/limits and required audit/usage gates stay unchanged. Native category mappings, detailed ledger/cost projection and complete certification remain open; delegated final stream categories follow their separate contract below. See [plan](plans/290-nonstream-token-details.md) and [contract](../contracts/nonstream-token-details.md).

## Final stream token usage details

Delegated streaming preserves the bounded prompt/completion categories from actual final usage events on both bases, with immutable allowlisted snapshots and independent malformed-group omission. Snapshots never derive missing totals or replay earlier content/metadata; categories do not change aggregate accounting. Complete usage and DONE remain gated by required persistence. IAM/Deny, limits, cancellation/backpressure and interruption audit remain unchanged. Native/direct/tool streams, category ledger/cost reporting and complete certification remain open. See [plan](plans/292-stream-token-details.md) and [contract](../contracts/stream-token-details.md).

## Bounded JSON-schema formats

Direct OpenAI/delegated OpenRouter accept bounded json_schema requests, including existing delegated streams, through both bases and actual OpenAI/OpenRouter SDK sockets. Immutable JSON capture rejects malformed/resource-excessive/accessor inputs before dispatch; unsupported native Anthropic/Gemini reject before credentials. Required authentication/IAM/limits/audit/usage and safe errors remain shared. The gateway does not dereference schema URLs, validate or repair output, infer model capability or alter provider scope. Other referenced format definition drift, native schema mappings, managed streams and full external-client conformance remain open. See [plan](plans/296-json-schema-formats.md) and [contract](../contracts/client-response-formats.md).

## JSON-schema format source drift

Version 16 selects the JSON-schema wrapper/config definitions in addition to every prior selection. Inner type/reference/name/schema/description/strict/required/default changes cause drift with unchanged parent references; annotations stay ignored and invalid sources/rehashed maps/older pins reject. The explicit source refresh preserves prior structures and source digest. No runtime, IAM, secret, usage or audit behavior changes, and complete instance/client certification remains open. See [plan](plans/298-json-schema-drift.md) and [contract](../contracts/openrouter-schema-drift.md).

## Optional schema configuration

Named json_schema configurations preserve schema omission exactly through both bases, direct OpenAI/delegated OpenRouter and actual SDK sockets, including existing delegated streams. Supplied object/empty-object validation and bounded immutable snapshots remain intact; native unsupported modes, IAM/limits and required persistence retain their controls. No schema/default or output-conformance guarantee is fabricated. Model capabilities, native mappings, local enforcement and complete external-client compatibility remain open. See [plan](plans/300-optional-config-schema.md) and [contract](../contracts/client-response-formats.md).

## Detail-only nonstream reasoning

Direct OpenAI/delegated OpenRouter support missing/null content on stop/length when the validated detail snapshot contains nonempty summary/text/encrypted data. Valid empty and metadata-only details follow the optional-content stop/length contracts below. Exact details and existing IAM/limits/required persistence/unknown usage controls remain shared through both bases and actual SDK sockets, without decrypting or verifying opaque data. Native thinking/history, direct/tool streams and complete reasoning/external-client conformance remain open. See [plan](plans/302-detail-only-reasoning.md) and [contract](../contracts/nonstream-reasoning-details.md).

## Scalar assistant reasoning history

Delegated OpenRouter preserves optional scalar reasoning on assistant ordinary/complete function histories through both bases and actual SDK sockets, including existing ordinary delegated text streams. Nonempty reasoning permits ordinary missing/null content; malformed/non-assistant/incomplete tool histories reject. Direct OpenAI/Anthropic/Gemini reject supplied reasoning before secrets. Immutable snapshots retain IAM/limits/required persistence/accounting and exclude history from operational records. Native mappings, structured request controls and complete external-client certification remain open; delegated detail history is implemented in the following bounded subset. See [plan](plans/304-assistant-reasoning-history.md) and [contract](../contracts/client-reasoning-history.md).

## Delegated assistant reasoning details history

Delegated OpenRouter accepts assistant reasoning_details history with validated summary/text/encrypted arrays on both chat bases, including existing ordinary text streams and nonstream complete function groups. Preserve omission, empty arrays, opaque payloads/signatures, nullable metadata and item order in immutable snapshots before asynchronous routing. Ordinary null/missing assistant content is accepted independently of scalar or detailed payloads under the delegated no-text history contract. Malformed/non-assistant fields and incomplete tool results reject before routing; all direct providers reject supplied details before credentials. Authentication, complete destination IAM/Deny, limits, required persistence and safe failure accounting remain shared; history never enters operational records/errors. No decryption, authenticity, token inference, server tools, tool streams or native mapping is enabled. Actual SDK sockets replay returned details through both bases; full #116 certification stays open. See [plan](plans/306-assistant-reasoning-details-history.md) and [contract](../contracts/client-reasoning-details-history.md).

## Referenced message history source drift

Version 17 adds exactly ChatMessages, ChatSystemMessage, ChatDeveloperMessage and ChatUserMessage to the existing definitions map (thirteen total). Role discriminator/union/reference, full role/content/required shapes, configuration references, structural bounds/extensions and literal defaults cause drift with unchanged parent references. Editorial annotations and unselected rich/configuration definitions stay ignored. Missing/malformed source containers, invalid rehashed exact maps and versions 1..16 reject. Every version-16 selection remains unchanged. The explicit 2026-10-04 refresh updates source provenance after reviewing unrelated Models API v2, unselected nullability, audio/provider and parameter/SDK-name changes. Runtime/provider/IAM/secrets/accounting behavior is unchanged; selected references do not enable rich/configuration capabilities or complete instance/client certification. See [plan](plans/308-message-history-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated reasoning summary request subset

Both chat bases accept an optional reasoning object with optional summary auto/concise/detailed/null for delegated OpenRouter nonstream and existing ordinary text streams. Preserve omission, empty object and null summary without defaults. Immutable single captures precede routing/credentials; malformed/unknown keys and values reject early. Top-level reasoning_effort and nested effort follow the bounded alias rules below; legacy inclusion, budget, exclusion and activation follow their documented subsets below. All direct providers reject supplied configurations, including {}, before secrets. Shared authentication, full destination IAM/Deny, limits, required audit/usage, safe possible-billing outcomes and operational privacy remain intact; stream final success still requires persistence. Actual SDK sockets cover both bases/modes and effort coexistence. Forwarding does not guarantee summaries, authenticate history, infer costs or enable native/tool streams. Pin v18 now selects the reasoning request field and summary enum; broader controls and complete #116 certification remain open. See [plan](plans/310-reasoning-summary.md) and [contract](../contracts/client-reasoning-summary.md).

## Reasoning summary request source drift

Version 18 adds exactly the whole ChatRequest.reasoning inline field and ChatReasoningSummaryVerbosityEnum (23 fields and 14 main definitions). Summary reference/type/enum/nullability/default/constraint/extension and inline reasoning required/effort changes cause drift with unchanged parents. Annotations stay ignored while literal annotation-named data remains structural. Missing/malformed source containers, rehashed invalid exact maps and versions 1..17 reject. The explicit source refresh preserves every prior selection and source digest. This structural selection itself does not enable nested effort or alter runtime/provider/IAM/secret/accounting behavior; runtime effort follows the separate bounded contract below. Full JSON-instance, native and external-client certification remain open. See [plan](plans/312-reasoning-summary-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated nested reasoning effort subset

Delegated OpenRouter now accepts optional reasoning.effort max/xhigh/high/medium/low/minimal/none/null beside optional summary on both chat bases, nonstream and existing ordinary text streams. Preserve omission/empty/null and exact values in immutable single captures before async routing/credentials. Equal simultaneously forwarded named aliases are preserved; differing strings reject early without precedence. Nested null plus a forwarded shorthand string stays an unsupported local subset pending clarification; existing top-level null omission remains unchanged. Direct structured configurations still reject before secrets. IAM/Deny/limits, complete history validation, required audit/usage, safe failures and operational privacy stay shared. Actual SDK sockets cover supported nested/equal aliases and differing-alias denial. Pin v18 is unchanged; alias prose is outside structural drift. Broader budget controls, broader legacy controls, native mappings and full #116 certification remain open. See [plan](plans/314-nested-reasoning-effort.md) and [contract](../contracts/nested-reasoning-effort.md).

## Delegated reasoning exclusion preference

Both chat bases accept optional reasoning.exclude true/false for delegated nonstream and existing ordinary text streams, alongside supported effort/summary and unchanged alias conflict rules. Immutable single capture preserves omission/exact booleans without defaults before async work; null/own undefined/malformed controls reject early. Native structured configurations stay pre-secret unsupported. This forwards the documented preference without locally filtering returned reasoning/details, inferring free/reduced usage or promising summary precedence. Empty-string length responses remain successful; no-text length responses follow the supported subset below; other null/missing-content outcomes remain bounded. Authentication, complete IAM/Deny, limits, required audit/usage, persistence-gated streams and operational privacy stay shared. Actual OpenAI-compatible SDK sockets preserve the extension on both bases/modes; pinned OpenRouter SDK sockets expose stripping. The current official OpenAPI omits exclude, so unchanged pin v18 does not certify it. Null semantics, broader budget/broader legacy controls, native mappings, tool streams and full #116 certification remain open. See [plan](plans/316-reasoning-exclusion.md) and [contract](../contracts/client-reasoning-exclusion.md).

## Delegated reasoning activation preference

Both chat bases accept optional reasoning.enabled true/false for delegated nonstream and existing ordinary text streams, preserving exact booleans/omission and optional summary/exclusion without default effort injection. Supplied enabled plus any nested effort (including null) or forwarded named shorthand is outside this local subset pending raw-chat interaction clarification; this is not an official conflict rule. Existing top-level null omission and effort-only alias rules remain unchanged. Immutable single captures precede async work; null/own undefined/malformed controls reject early and native structured configurations stay pre-secret unsupported. Forwarding does not guarantee activation, filter returned reasoning or infer reduced/free usage. Authentication, complete IAM/Deny, limits, required audit/usage, stream persistence, operational privacy and safe possible-billing failures remain shared. Actual OpenAI-compatible SDK sockets preserve the extension on both bases/modes; pinned OpenRouter SDK sockets demonstrate stripping. Current OpenAPI omits enabled and unchanged v18 cannot certify it. Effort interactions, null/summary precedence, broader budget/broader legacy controls, native mappings, tool streams and full #116 certification remain open. See [plan](plans/318-reasoning-activation.md) and [contract](../contracts/client-reasoning-activation.md).

## Delegated reasoning token budget

Both chat bases accept optional reasoning.max_tokens as positive safe integers for delegated nonstream and existing ordinary text streams. Numeric bounds are an explicit local subset, not official generic constraints. Preserve exact values/omission and optional summary/exclusion without effort/default/clamp injection. A supplied budget with any nested effort, forwarded named shorthand or supplied enabled remains outside the local subset pending conflicting/unspecified source guidance; no precedence is invented. Existing top-level null normalization and effort/activation-only contracts stay intact. Immutable single captures precede async work; invalid/null/zero/negative/fraction/unsafe controls reject early, native structured configurations reject pre-secret, and the outer output maximum remains independent and unchanged. IAM/Deny/limits, required audit/usage, stream persistence, operational privacy, actual/unknown usage and safe possible-billing failures stay shared; budget does not fabricate charges or filter responses. Actual compatible SDK sockets preserve the raw extension on both bases/modes; pinned OpenRouter SDK sockets demonstrate stripping. Current OpenAPI omits this child field and unchanged v18 cannot certify it. Provider-specific constraints/exact-token guarantees, mixed controls/null/zero semantics, native mappings, tool streams and full #116 certification remain open. See [plan](plans/320-reasoning-budget.md) and [contract](../contracts/client-reasoning-budget.md).

## Legacy reasoning inclusion aliases

Both chat bases accept optional include_reasoning true/false for delegated nonstream and existing ordinary text streams, normalizing the documented equivalents true to reasoning {} and false to reasoning {exclude:true} while removing the legacy field upstream. Preserve omission and independent named shorthand without defaults. Null/malformed flags and simultaneous supplied reasoning configurations reject before routing/credentials as an explicit local subset restriction; no mixed-field precedence is invented. HTTP and adapter boundaries capture once and freeze before async work; native providers reject supplied flags, including false, pre-secret with safe accessor errors. IAM/Deny/limits, complete history validation, required audit/usage, stream persistence, operational privacy and safe possible-billing failures remain shared; no local response filtering or usage inference. Actual compatible SDK sockets send raw aliases and gateway normalization works on both bases/modes; pinned OpenRouter SDK sockets demonstrate stripping with independent effort preserved. Current OpenAPI omits the flag and unchanged v18 cannot certify it. Mixed configurations/null semantics, native mappings, tool streams and complete #116 certification remain open. See [plan](plans/322-legacy-reasoning-alias.md) and [contract](../contracts/client-legacy-reasoning.md).

## No-text length completions

Direct OpenAI and delegated OpenRouter nonstream preserve null/missing assistant content with finish_reason length on both bases, independently of request flags or reasoning token details. Missing content normalizes to null consistently with existing response shape; preserve length and valid optional fields without fabricating text/usage/costs. Existing role/envelope/model/finish/tool/refusal/reasoning validation remains enforced; malformed values and tool mismatches fail safely. Stop without payload follows the optional-content contract below; unsupported finishes remain rejected. IAM/Deny/limits, required audit/usage, operational privacy and safe failures stay shared; delivered length outcomes record success only after required persistence and missing usage stays unknown. Actual OpenAI/OpenRouter SDK sockets retain canonical null/length on both bases/routes. Response acceptance does not widen history inputs or native/stream thinking. Pin v18 already selects the assistant shape and is unchanged. Broader no-content/native/tool-stream cases and full #116 certification remain open. See [plan](plans/324-no-text-length.md) and [contract](../contracts/no-text-length.md).

## Optional content on stop completions

Direct OpenAI and delegated OpenRouter nonstream stop responses accept null/missing assistant content on both bases independently of substantive reasoning/refusal, request controls or usage categories. Preserve canonical missing-to-null shape, stop and validated optional fields without fabricated text/reasoning/zero usage/costs. Valid empty/metadata-only details may accompany supported stop/length; inherited reasoning/details stay unprojected and no metadata grants authority. Existing malformed field/role/envelope/model/tool/finish checks, IAM/Deny/limits, required usage/audit delivery gates, privacy and safe possible-billing failures remain intact. Delivered stop records success only after persistence and does not guarantee visible text; missing usage stays unknown. Actual OpenAI/OpenRouter SDK sockets retain canonical null/stop on both bases/routes. Current optional nullable assistant schema/SDK supports this; unchanged v18 already selects the shape and no fresh full-source comparison is asserted. History input/native thinking/stream rules are unchanged. Broader optional-content/rich/native/tool-stream/history cases and full #116 certification remain open. See [plan](plans/326-no-text-stop.md) and [contract](../contracts/no-text-stop.md).

## Delegated no-text assistant history

Both chat bases accept delegated OpenRouter null/missing ordinary assistant histories independently of substantive reasoning, including existing ordinary text streams. Missing content normalizes to null; validated empty/metadata-only fields remain preserved without authority. Empty tool-call lists also accept null/missing content nonstream; tool fields remain unsupported in streams and complete pending-result integrity stays enforced. Direct providers reject bare-null ordinary/empty-call histories before secrets; direct OpenAI supplied refusal follows the separate refusal history contract below, and complete nonempty function groups stay supported. Malformed/non-assistant content rejects early. Immutable capture, authentication, full destination IAM/Deny, limits, required usage/audit delivery gates, privacy and possible-billing failures remain shared; missing usage stays unknown. Actual pinned SDK sockets cover both bases/modes. Earlier schema retrieval and SDK support this subset; unchanged v18 and timed-out fresh retrieval do not establish fresh source comparison. Native/rich/tool-stream and full #116 certification remain open. See [plan](plans/328-no-text-history.md) and [contract](../contracts/no-text-history.md).

## Assistant refusal history

Both chat bases preserve optional assistant refusal string/null on delegated OpenRouter and direct OpenAI ordinary and complete nonstream function histories. Omission/null/empty/Unicode remain exact in immutable single captures; missing content normalizes to null. Direct OpenAI permits canonical null with a supplied validated refusal, while bare-null history stays unsupported. Anthropic/Gemini reject all supplied markers pre-secret. Existing delegated ordinary text streams carry refusal history; tool/direct streams stay open; refusal content parts follow the translation contract below. Malformed/non-assistant/own undefined markers, unknown fields and incomplete tool groups reject early. History grants no authority; IAM/Deny/limits, required usage/audit gates, safe possibly-billed failures, unknown usage and operational privacy remain shared. Actual OpenAI/OpenRouter SDK sockets cover both bases, with delegated ordinary streams. Current OpenAI reference/installed SDK and earlier OpenRouter schema support the subset; unchanged v18 does not assert fresh source comparison or full #116 certification. See [plan](plans/330-refusal-history.md) and [contract](../contracts/client-refusal-history.md).

## Assistant refusal content-part translation

Both chat bases translate exactly one assistant refusal content part with string payload into canonical content:null/refusal:string for direct OpenAI and delegated OpenRouter history. Preserve empty/Unicode/newline payloads and supported metadata/function groups in single captures; downstream immutable snapshots resist mutation. Mixed/duplicate/malformed/nonassistant/unknown parts and simultaneous explicit scalar refusal reject early as a bounded local ambiguity restriction without invented precedence. Native Anthropic/Gemini reject canonical refusal pre-secret; existing delegated ordinary streams remain supported, tool/direct streams remain open. Pending tool integrity, auth/IAM/Deny/limits, required usage/audit, safe failures, unknown usage and operational privacy remain shared. Actual OpenAI SDK sockets cover both routes/bases and delegated ordinary streams. OpenRouter SDK rejects raw parts but accepts canonical scalar refusal, so this is client translation rather than raw-array conformance. Pin v18 is unchanged; no fresh OpenRouter full-source comparison or complete #116 certification is asserted. See [plan](plans/332-refusal-parts.md) and [contract](../contracts/client-refusal-parts.md).

## Content-part capture consistency

The public HTTP content normalizer captures fixed indexed part positions before validation and each supported discriminator/payload once. Normalization uses only the first validated value; no second-value coercion or retry occurs, and array replacement/append during field validation cannot change captured positions. Preserve exact text/refusal JSON shapes, own refusal fields, existing inherited text behavior, dense/exact validation and downstream immutable snapshots. HTTP JSON cannot contain getters; public helper regressions reproduce the defect without a claimed network exploit. Existing provider/SDK/security/accounting/privacy paths stay unchanged, and all four established text mappings retain canonical values over both bases. Pin v18 stays unchanged; full #116 certification remains open. See [plan](plans/334-content-part-capture.md) and [contract](../contracts/content-part-capture.md).

## Function history capture consistency

Public history snapshots capture fixed message/call positions and used fields once. The same validated call IDs drive uniqueness, pending registration and output, and the same result ID drives matching and output; function names/arguments and own call arrays retain their first captures. Invalid first values reject without retries. Dense/exact/bounded arrays, complete groups, own optional markers and existing inherited required fields remain unchanged; immutable snapshots resist credential-await mutation. Public accessor and direct/delegated adapter regressions verify exact payloads or safe pre-secret failure. HTTP JSON has no getters, so no network exploit is claimed. Existing auth/IAM/Deny/limits/persistence/privacy/accounting/SDK behavior and pin v18 stay fixed; full #116 certification remains open. See [plan](plans/336-function-history-capture.md) and [contract](../contracts/function-history-capture.md).

## Function tool control capture consistency

Public tool declaration/choice snapshots capture fixed positions/length and used definition fields once, validating and freezing only first values. Declared/selected names, descriptions, strict and parameter references cannot drift between checks and projection. Optional undefined omission, exact/plain/dense/name/count limits and deep frozen schema copies stay unchanged. Shared JSON arrays use one length while descriptor-based nested accessors, cycles, depth/node budgets and response-format consumers retain their gates. Direct/delegated regressions verify exact payloads through credential mutation or safe pre-secret failure. HTTP JSON has no accessors, so no network exploit is claimed. Existing provider/policy/auth/IAM/limits/persistence/privacy/accounting/SDK contracts and pin v18 stay fixed; full #116 certification remains open. See [plan](plans/338-function-tool-capture.md) and [contract](../contracts/function-tool-capture.md).

## Assistant function response capture consistency

The shared non-streaming assistant normalizer captures the call count, fixed entries and used call/function fields once, then validates and projects the same values. Legacy function_call is captured once. Preserve unique IDs, the 128-call cap, exact argument strings, unknown-field omission, inherited scalar projection and existing finish/content/refusal gates. Both provider adapters sanitize normalization exceptions with possibly-billed failure accounting. Regressions exercise local accessor-backed provider responses on both HTTP bases; JSON itself cannot contain accessors. IAM, explicit Deny, limits, persistence, privacy, SDK behavior and pin v18 stay unchanged. Full #116 compatibility, native and tool-stream support remain open. See [plan](plans/340-function-response-capture.md) and [contract](../contracts/function-tool-responses.md).

## Stop sequence capture consistency

The shared stop snapshot uses one validated zero-to-four array count and reads indexed strings once, ignoring caller iterators. Length changes/appended entries cannot expand the captured range, and invalid/throwing captures fail safely before secrets across all four adapters. Preserve literal Unicode/string/null/empty behavior, inherited indexed lookup for local arrays, frozen copies and existing native stop/output-limit mappings. HTTP JSON cannot carry the local accessor/Proxy/iterator inputs used in regressions; no network exploit is claimed. Shared IAM/Deny/limits/persistence/privacy/accounting and pin v18 remain unchanged. Model-specific stop capabilities and complete #116 compatibility remain open. See [plan](plans/342-stop-capture.md) and [contract](../contracts/client-stop-sequences.md).

## Internal streamed function fragments

A separate internal function-stream decoder validates partial tool_calls alongside existing delegated chunk metadata and model/alias scope. Required indices and optional nonnullable IDs/type/function name/arguments preserve empty fragments without assembly or execution. The 128-entry/index subset, per-chunk uniqueness and exact keys are explicit local restrictions. Deeply frozen fragments, tool-bearing usage rejection, fixed errors and bounded SSE/SDK regressions are covered. Existing text decoder and public HTTP/provider tool-stream guards stay closed; authorization, limits, audit/usage and privacy execution remain unchanged. Sequence assembly/termination, call/finish consistency, accounting integration, client SSE/cancellation and external-tool workflows remain under #116. Pin v18 is unchanged and the transitive ChatStreamToolCall drift gate stays open. See [plan](plans/344-function-stream-chunks.md) and [contract](../contracts/function-stream-chunks.md).

## Internal function stream sequence assembly

A separate sequence assembles decoded argument fragments by index and validates stable IDs/type/names, dense complete unique calls, tool/finish and cross-chunk refusal consistency. Success requires terminal, matching usage and DONE; errors/incomplete ordering stay safely possibly billed. A shared 1,048,576 UTF-16-unit local budget bounds retained call data; private state clears on failure/end. Completed calls are frozen response content, never operational audit/usage metadata; missing/invalid usage stays unknown. Existing text/public HTTP/provider stream guards and IAM/limits/persistence/privacy/accounting execution remain unchanged. Consumer/transport/SSE/cancellation/accounting integration, transitive tool schema drift and full #116 workflows remain open. See [plan](plans/346-function-stream-sequence.md) and [contract](../contracts/function-stream-sequence.md).

## Internal function stream consumer

The internal function consumer composes bounded SSE, decoded fragments and complete sequence assembly with awaited delta delivery and a captured model scope. It returns calls/usage only after terminal/usage/DONE, cancels/releases readers on early termination and sanitizes framing/order/transport/callback/cancellation failures. Explicit discard clears private calls on external failure. Pending reads/callbacks honor cancellation; late callback rejections stay observed. Response-bearing calls/deltas never become operational audit/usage metadata. Original text consumer and public tool-stream guards, IAM/limits/persistence/accounting/privacy execution remain unchanged. Transport/accounting/client SSE integration, transitive schema drift and complete #116 workflows stay open; pin v18 is unchanged. See [plan](plans/348-function-stream-consumer.md) and [contract](../contracts/function-stream-consumer.md).

## Internal function stream HTTP response boundary

A separate upstream response boundary admits only HTTP 200 SSE bodies to the scoped function consumer and preserves frozen calls/usage after complete termination. Status failures classify 429/5xx/other safely without reading bodies; malformed streams, delivery failures and cancellation retain fixed response-started/possibly-billed errors. Best-effort cleanup cannot stall safe HTTP failure. Completed calls/deltas remain response content, never operational audit/usage metadata. Original text response and public/request tool-stream guards, IAM/limits/persistence/accounting execution remain unchanged. Request adapter/client SSE/accounting integration, transitive schema drift and #116 remain open; pin v18 is unchanged. See [plan](plans/350-function-stream-response.md) and [contract](../contracts/function-stream-response.md).

## Internal scoped function stream invoker

- A separate function invoker accepts validated function declarations, choice,
  parallel controls and complete history, captured before credential awaits.
- Fixed approved upstream model/provider slugs, server-only secrets, cancellation
  and timeout handling compose the existing function HTTP response boundary.
- Invalid requests reject pre-secret; dispatched failures remain safely possibly
  billed with no retry. Existing text controls and public HTTP guards stay closed.

See [plan](plans/352-function-stream-invoker.md) and [contract](../contracts/function-stream-invoker.md).
Public HTTP function streams, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Internal function stream client SSE projection

- A separate encoder preserves bounded indexed function fragments and tool_calls finish reasons using safe JSON framing. Partial arguments stay literal response content with no parsing or execution.
- Function fragments are forbidden on usage events and in the text encoder; malformed values fail with fixed errors. Missing usage emits no fabricated counts.
- Existing metadata, text, reasoning, usage and DONE projection stays shared; the public HTTP function-stream gate remains closed.

See [plan](plans/354-function-stream-sse.md) and [contract](../contracts/function-stream-sse.md).
Public HTTP function streams, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Internal delegated function stream accounting composition

- Compose internal function delivery with approved model and final-provider IAM, explicit Deny, limits, required selection audit, usage handoff and attempt audit.
- Deliver awaited function frames with frozen identity-only metadata; project the completed result to accounting-only fields without reading or retaining toolCalls.
- Return final usage and DONE only after required persistence succeeds. Missing usage stays unknown; dispatched, cancellation and output failures remain sanitized and possibly billed, without retry.
- Public HTTP function streams remain disabled; no function execution or new permission authority is introduced.

See [plan](plans/356-delegated-function-stream.md) and [contract](../contracts/delegated-function-stream.md).
Public HTTP function streams, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Controlled function HTTP stream responses

- A separate function HTTP response entry point uses the existing awaited bounded body handoff, cancellation and safe JSON or SSE error envelopes.
- Function fragments are delivered as response content with identity-only error metadata; failure after delivery records a content-free stream interruption without replay.
- Required usage/audit persistence precedes final usage and DONE. IAM/limit denial emits safe JSON before frames. Public request activation remains subsequent work.

See [plan](plans/358-function-http-stream.md) and [contract](../contracts/function-http-stream.md).
Public HTTP function streams, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Delegated public function stream activation

- Both chat bases accept validated function declarations, choice, parallel controls and complete histories when a trusted function-stream invoker is installed. Text-only installations retain early tool rejection; managed direct streaming stays unsupported.
- Select the function coordinator for supplied tool controls/history, or for function-only installations; ordinary text requests retain the text path when installed.
- Persisted dual-route composition installs the function adapter using server credentials and verified mappings. Authentication, model/provider IAM including Deny, limits and required audit/usage precede or gate delivery as before.
- Safe errors, bounded flow control, cancellation, unknown usage and content-free operational records stay shared. Earlier internal-stage gate descriptions are superseded by this delegated activation; external SDK workflows and complete compatibility remain subsequent work.

See [plan](plans/360-public-function-stream.md) and [contract](../contracts/public-function-stream.md).
Further client conformance, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Official SDK streamed function workflow conformance

- Installed OpenAI 7.23.0 and OpenRouter 1.4.18 clients are verified on real local sockets over both chat bases with interleaved indexed function fragments and a subsequent complete tool-result request.
- Re-evaluate authentication, model/provider IAM and limits on each request; verify Deny prevents the second call and secrets. Usage/audit persistence gates final success, missing usage stays unknown, safe failures do not replay, and SDK cancellation reaches the upstream read.
- Response arguments stay out of operational records. This test-only stage changes no production behavior, SDK versions or pin; broader external-tool certification, direct streaming and transitive schema drift remain open.

See [plan](plans/362-sdk-function-stream.md) and [contract](../contracts/sdk-function-stream.md).
Further client conformance, transitive schema drift and full #116 remain open;
pin v18 is unchanged.

## Installed client error and cancellation behavior

OpenAI 7.23.0 may end iteration normally after explicit client abort; the gateway
still cancels the upstream read and records failed possibly-billed usage and an
interruption. OpenRouter 1.4.18 can yield a structured error chunk on /api/v1
after partial output, while its legacy /v1 parser rejects the legacy error
envelope. A yielded error must be treated as failure by consumers; the gateway
withholds final usage and DONE after required persistence or upstream failure.
Conformance verifies error signaling and server accounting, not identical SDK
exception behavior. No production or SDK version changes are made here.

## Streamed function fragment schema drift selection

- Extend selected streaming definitions from four to five by pinning the entire ChatStreamToolCall definition, including its inline function name and arguments. Keep 23 request fields and all other selected maps unchanged.
- Preserve verified canonical source provenance from the cached 2026-10-04 official document; version 19 records the expanded projection, not a fresh full-source comparison.
- Detect unchanged-parent nested structural drift and malformed or rehashed stale/extra/missing maps; editorial annotations remain ignored. Runtime bounds and exact-key rules remain local restrictions without invented source limits.
- No service, IAM, audit, usage or request behavior changes. Named external-tool and broader structural coverage remain open under #116.

See [plan](plans/364-stream-fragment-drift.md) and [contract](../contracts/stream-fragment-drift.md).
Further client conformance, transitive schema drift and full #116 remain open;
pin v19 tracks five selected stream definitions.

## Isolated OpenCode text conformance

Register a custom @ai-sdk/openai-compatible provider with an explicit proxy-token environment reference and chosen model. Verify installed OpenCode 1.18.5 with an opt-in local socket runner over both bases, fresh temporary config/data/cache/work directories, bounded lifetime and cleanup. Do not write real user configuration or call a real upstream. Named-client model registration is explicit and does not claim automatic GET models discovery. This first test subject is reversible; broader clients and #116 remain open.

See [plan](plans/366-opencode-text-conformance.md) and [contract](../contracts/opencode-text-conformance.md).
Further client conformance, transitive schema drift and full #116 remain open;
pin v19 tracks five selected stream definitions.

## OpenCode streamed tool lifecycle and controls

Extend installed OpenCode 1.18.5 conformance over both bases with incremental read-function fragments, an actual temporary fixture-file read and correlated tool-result continuation. Evaluate fresh IAM and limits for every request; verify explicit model and provider Deny before secrets and process-termination cancellation with failed accounting. Restrict reads to the single temporary fixture, deny all other tools and external skills, and retain bounded child lifetime/output and cleanup. No product API, provider routing or schema behavior changes; broader app cancellation/failure semantics, direct streaming and full #116 remain open.

See [plan](plans/367-opencode-tool-conformance.md) and [contract](../contracts/opencode-tool-conformance.md).
Further client conformance, transitive schema drift and full #116 remain open;
pin v19 is unchanged.

## Direct OpenAI text-stream transport preparation

Expose an internal fixed-host direct OpenAI text-stream transport. Reuse existing native request controls and administrator output caps; capture approved candidate identity, client alias and complete prepared body before awaiting secrets. Nonstream adapters use the same captured scope. Always request include_usage for internal streams; reject other provider kinds and tool declarations/history before credentials. Support cancellation/deadline while awaiting secrets and fetch without inference retry. Response consumption and public managed streaming follow separately.

See [plan](plans/370-direct-stream-transport.md) and [contract](../contracts/direct-stream-transport.md).
Public managed streaming and full #116 remain open; pin v19 is unchanged.

## Native direct OpenAI text-stream response boundary

Consume an already-opened direct OpenAI SSE response with native text/refusal guards, usage:null ordinary chunks and exactly one empty-choice final usage event before DONE. Reuse bounded framing and validated sequence primitives while rejecting delegated reasoning/native-finish extensions and tools. Capture exact approved model scope; require stable response identity and preserve unknown final usage. Await delivery, interrupt on cancellation and classify HTTP/stream failures as response-started and possibly billed without reading failure bodies. Unsuffixed-to-snapshot identity mapping, other native modalities/providers and public managed streaming remain open.

See [plan](plans/371-direct-openai-stream-response.md) and [contract](../contracts/direct-openai-stream-response.md).
Public managed streaming and full #116 remain open; pin v19 is unchanged.

## Internal direct OpenAI text-stream invoker

Compose the captured direct OpenAI transport and native SSE response boundary into an internal text/refusal invoker. Preserve fixed registered host, exact approved upstream identity and immutable client alias, existing controls/caps, forced native final usage, awaited callback delivery and deadline/cancellation. Return a content-free native completion only after terminal/usage/DONE; failures retain sanitized categories and response-started/possibly-billed semantics with no inference replay. Unsupported providers/tools reject before secrets. The caller must already authorize the managed candidate; public managed IAM/limits/usage/audit streaming composition, identity alias equivalence and other native providers remain subsequent work.

See [plan](plans/373-direct-openai-stream-invoker.md) and [contract](../contracts/direct-openai-stream-invoker.md).
Public managed streaming and full #116 remain open; pin v19 is unchanged.

## Managed text stream coordination

Compose authorized managed candidates with the trusted direct OpenAI text stream port. Preserve model and final-provider IAM, limits, Jev/order selection, per-attempt metadata-only usage and required audit. Deliver scoped text frames with awaited backpressure; expose final usage/DONE only after successful usage and audit. Never retry after any emitted delta or cancellation. Public HTTP activation remains a subsequent increment.

See [plan](plans/376-managed-text-stream.md) and [contract](../contracts/managed-text-stream.md).
Public managed streaming and full #116 remain open; pin v19 is unchanged.

## Controlled managed HTTP stream delivery

Reuse the existing single-pending-frame HTTP controller for managed text streams. Preserve awaited delivery, zero high-water mark, cancellation, metadata-only interruption audit and post-accounting final frame gates. Project managed provider/credential/usage/audit failures safely for OpenAI and OpenRouter formats; public gateway activation is a subsequent increment.

See [plan](plans/378-managed-http-stream.md) and [contract](../contracts/managed-http-stream.md).
Public managed streaming and full #116 remain open; pin v19 is unchanged.

## Public managed OpenAI text streaming

Activate managed OpenAI text/refusal streaming through an optional trusted gateway port on both /v1 and /api/v1 and generate that port from stored native registrations in persisted direct/dual servers. Retain complete model/final-provider IAM, limits, Jev/order selection, required usage/audit and bounded cancellation. Reject managed tools/tool histories before inference; unsupported native registrations fail before provider-key lookup without silently changing candidate selection. Exact upstream model IDs remain required. Native tools, Anthropic/Gemini streaming and full #116 remain open.

See [plan](plans/380-managed-gateway-stream.md) and [contract](../contracts/managed-gateway-stream.md).
Managed OpenAI text streaming is activated; broader native streaming and full #116 remain open. Pin v19 is unchanged.

## Native OpenAI function stream response validation

Consume native OpenAI indexed function deltas through bounded framing and the existing function sequence. Preserve exact model scope and stable response identity/timestamp. Ordinary usage:null is a delta extension, final empty-choice usage is required before DONE. Completed calls remain response content; rich/custom/deprecated fields fail safely. Classify opened-stream failures as possibly billed and cancel body on delivery failure or abort.

See [plan](plans/382-native-function-response.md) and [contract](../contracts/native-function-response.md).
Managed OpenAI text streams remain supported. Public managed function streaming and full #116 remain open; pin v19 is unchanged.

## Registered OpenAI function stream invoker

Introduce an explicit function-stream mode on captured direct request transport. Reuse validated OpenAI tools/choice/parallel controls and correlated result history, fixed registered host, output caps, immutable pre-secret scope/body, timeout and cancellation. Compose native function response validation. Preserve text-only rejection and fail unsupported kinds/invalid controls before keys. No inference retry in the adapter.

See [plan](plans/384-native-function-invoker.md) and [contract](../contracts/native-function-invoker.md).
Managed OpenAI text streams remain supported. Public managed function streaming and full #116 remain open; pin v19 is unchanged.

## Managed function stream coordination and HTTP delivery

Compose trusted native function streams with existing managed IAM, limits, Jev/order selection, per-attempt usage and required audit. Explicitly exclude completed tool calls from routing/accounting responses. Gate usage/DONE after required handoffs, retain safe pre-output fallback accounting and prohibit retry after output/cancellation. Add a function entry point on the shared bounded HTTP controller with safe interruption projection.

See [plan](plans/386-managed-function-stream.md) and [contract](../contracts/managed-function-stream.md).
Managed OpenAI text streams remain supported. Public managed function streaming and full #116 remain open; pin v19 is unchanged.

## Public managed OpenAI function streaming

Activate the trusted native function stream port on both chat bases and generate it from stored native registrations in direct/dual PostgreSQL servers. Preserve authentication, complete model/final-provider IAM, limits, Jev/order selection, accounting/audit gates, no replay and cancellation. Both installed SDKs must complete two interleaved calls and correlated tool-result continuation on both bases with fresh Deny, persistence errors, unknown usage and abort. Keep exact native model IDs and rich/custom/server-tool/other-native-provider gaps open.

See [plan](plans/388-public-managed-functions.md) and [contract](../contracts/public-managed-functions.md).
Managed OpenAI text streams remain supported. Managed OpenAI function streams are activated; broader compatibility and full #116 remain open. Pin v19 is unchanged.

## OpenCode managed native streaming conformance

Extend isolated OpenCode 1.18.5 probes from delegated routes to managed OpenAI text/function streams on both bases. Verify explicit custom-provider/model registration, text rendering, real fixture-only read-function execution and correlated result continuation, fresh IAM/limits, model/provider Deny and process-disconnect billed/missing accounting. Preserve fixed mocked upstream, isolated temporary Git/config/env and bounded process output/time. Default CI verifies both fixture route kinds; the installed-client gate runs 20 probes.

See [plan](plans/390-opencode-managed-streams.md) and [contract](../contracts/opencode-managed-streams.md).
Managed OpenAI text/functions remain supported. Broader named-client cases and full #116 remain open; pin v19 is unchanged.

## Native Anthropic text response validation

Internal response-only preparation validates native Anthropic text SSE, exact model identity, sequential blocks, cumulative aggregate usage, safe failure and cancellation. Anthropic transport, public activation, functions, reasoning and server tools remain follow-up work.

See [plan](plans/392-anthropic-text-response.md) and [contract](../contracts/anthropic-text-response.md). OpenAI managed text/function support remains in place; full #116 compatibility and #7 unresolved decisions remain open. Pin v19 is unchanged.

## Registered Anthropic text stream invocation

Internal native Anthropic text invocation uses an explicit transport mode, captured administrator registration and Messages request, fixed host and headers, capped output, timeout and caller cancellation. Existing OpenAI-only stream modes remain restricted. This stage does not yet wire persisted public Anthropic streams or tools.

See [plan](plans/393-anthropic-text-invoker.md) and [contract](../contracts/anthropic-text-invoker.md). OpenAI managed text/function support remains in place; full #116 compatibility and #7 unresolved decisions remain open. Pin v19 is unchanged.

## Managed Anthropic public text streaming

Public managed Anthropic text streaming is activated through a captured registration-kind dispatcher and generated persisted direct/dual handlers. Both API bases and actual OpenAI/OpenRouter SDK text consumption preserve authentication, model/provider Deny, limits, required usage/audit, cancellation and safe partial failure. Gemini and Anthropic functions/thinking/server tools remain unsupported.

See [plan](plans/395-anthropic-managed-stream.md) and [contract](../contracts/anthropic-managed-stream.md). OpenAI managed text/function support remains in place; full #116 compatibility and #7 unresolved decisions remain open. Pin v19 is unchanged.

## Managed Gemini public text streaming

Add bounded native Gemini text SSE validation, an explicit registered Google streaming transport and generated managed text dispatch through both API bases and persisted direct/dual composition. Preserve exact approved version scope, stable response identity, native output caps, authentication, model/provider Deny, limits, required usage/audit and cancellable backpressure.

See [plan](plans/398-gemini-managed-stream.md) and [contract](../contracts/gemini-managed-stream.md). Exact native version identity and final reported Google totals are required; functions/thoughts/signatures/server tools and full #116 remain open. Pin v19 is unchanged.

## Gemini reported-only aggregate totals

Native Google nonstream text and supported prompt/candidate safety outcomes preserve only supplied totalTokenCount. Missing total stays partial despite known prompt/candidate counters; hidden thinking prevents deriving their sum. Both API bases, known/invalid counters, provider regressions and operational secrecy are covered. See [plan](plans/399-google-reported-totals.md) and [contract](../contracts/direct-usage-availability.md). Full #116 remains open.

## Managed Anthropic nonstream client functions

Registered Anthropic nonstream routes now map bounded custom function declarations, choice/parallel controls, mixed text/tool_use responses and complete correlated tool-result histories on both API bases. Adjacent parallel results form one native user turn; argument inputs are bounded JSON objects. Preserve immutable pre-secret bodies, authentication, model/final-provider IAM, limits, required aggregate usage/audit and safe failures. Tools execute only in the external client. Persisted direct/dual servers and both installed SDKs are covered by fixture tests.

See [plan](plans/402-anthropic-client-functions.md) and [contract](../contracts/anthropic-client-functions.md). Anthropic function streaming, native thinking/server tools, Gemini functions and broader named-client conformance remain open. No live-provider certification or complete #116 compatibility is claimed; #7 remains unresolved and pin v19 is unchanged.

## Managed Anthropic client function streaming

Activate registered Anthropic Messages function streams on both compatible bases and in generated persisted direct/dual handlers. Validate exact native model identity, sequential text/tool blocks, bounded JSON-object argument assembly, dense compatible tool indices and cumulative usage; require complete native terminal order. Preserve authentication, complete model/final-provider IAM and Deny, limits, immutable pre-secret requests, required usage/audit, cancellation and no replay. Completed calls remain private response content; the gateway never executes them. Both installed SDKs complete two Unicode calls and correlated result continuation through fixture sockets.

See [plan](plans/404-anthropic-function-streams.md) and [contract](../contracts/anthropic-function-streams.md). No-delta empty tool inputs retain the official SDK placeholder; incomplete/invalid arguments and tool-bearing max_tokens responses fail this complete-call subset safely. Native thinking/server/rich tools, Gemini functions, model equivalence and broader named-client conformance remain open. Full #116 and unresolved #7 remain open; pin v19 is unchanged.

## Bounded managed Gemini nonstream client functions

Registered generateContent routes now translate bounded custom declarations, choice modes, signature-free mixed text/function calls and complete correlated text-result histories on both API bases. Results preserve exact strings and original call order; native IDs remain exact and missing IDs use reserved local correlation IDs omitted on native replay. Function paths request thinkingBudget:0 and reject explicit reasoning conflicts, strict:true and unenforceable parallel:false controls before keys (NONE remains valid). Signature/thought/rich or incomplete native calls fail safely; no tool executes inside the gateway. Preserve complete model/provider IAM, limits, immutable secret boundaries, reported-only Google totals and required usage/audit.

See [plan](plans/406-gemini-client-functions.md) and [contract](../contracts/gemini-client-functions.md). Both installed SDKs and persisted direct/dual servers exercise fixture round trips and fresh Deny. Native function streams, thinking/signature replay, models requiring thinking, strict/single-call equivalence and broader named clients remain open. Full #116 and unresolved #7 remain open; pin v19 is unchanged.

## Bounded managed Gemini function streaming

Registered streamGenerateContent routes now emit bounded complete custom function objects and text on both compatible bases through the captured registration dispatcher and generated persisted direct/dual servers. Validate exact initial model/response identity, whole events before delivery, dense indices, unique native IDs, reserved missing-ID replay, bounded objects and clean terminal/EOF. Preserve existing signature-free thinking controls, fixed hosts, administrator caps, model/final-provider IAM and Deny, limits, pre-secret immutability, cancellation, required usage/audit and reported-only Google totals. Tools execute only in external clients.

See [plan](plans/408-gemini-function-streams.md) and [contract](../contracts/gemini-function-streams.md). Both installed SDKs cover Unicode calls, results, missing IDs, fresh Deny, failure gates and abort through fixture sockets. Partial argument streaming, thinking/signature replay, models requiring thinking, strict/single-call equivalence and broader named clients remain open. This is not live-provider certification. Full #116 and unresolved #7 remain open; pin v19 is unchanged.

## Managed Gemini nonstream function thought signatures

Managed Gemini nonstream function calls now preserve exact bounded Part.thoughtSignature metadata as the documented tool_calls[].extra_content.google.thought_signature extension and replay it on the same native call part. Preserve parallel/sequential call association, reserved missing-ID semantics, immutable pre-secret history, complete model/provider IAM and Deny, limits, required usage/audit, reported-only totals and metadata privacy. Invalid/oversized signatures fail safely; other native/delegated adapters and native text streams reject this extension before keys. Signed text and visible thought content remain unsupported.

See [plan](plans/410-gemini-function-signatures.md) and [contract](../contracts/gemini-function-signatures.md). Raw HTTP and installed OpenAI SDK socket/persisted direct/dual probes exercise exact replay and fresh Deny. Installed OpenRouter 1.4.18 strips tool-call extra_content; socket tests measure lost-signature continuation failure, so signed Gemini SDK compatibility is still incomplete. No reasoning-detail/tool association is invented. Existing thinkingBudget:0 and effort conflict remain; signed text, standalone signature chunks, models requiring thinking and broader clients stay open. Full #116 and unresolved #7 remain open; pin v19 is unchanged and fixture tests do not certify live providers.

## Managed Gemini function signature streams

For #412, native Google function streams preserve complete same-part thoughtSignature values as tool_calls[].extra_content.google.thought_signature in client deltas, completed calls and signed history replay on both bases. Retain original parallel/sequential association and missing-ID semantics. Trusted outbound projection admits this exact frozen extension; unrelated inbound decoders and adapter histories remain closed. The shared one-MiB retained string-unit budget now includes signatures with IDs, names and arguments; conflicts and malformed/overflow content discard private assembly.

Raw HTTP, installed OpenAI 7.23.0 raw SDK streams and stored direct/dual probes cover signed calls, fresh Deny, limits, required usage/audit failure and privacy. Installed OpenRouter 1.4.18 strips the extension; measured missing-signature continuation fails safely, so signed Gemini OpenRouter SDK compatibility remains incomplete. Native signed text, thoughts, partial arguments and standalone late signatures remain unsupported; no reasoning-detail/tool bridge or model eligibility/default change is inferred. Function requests retain thinkingBudget:0 and effort conflict. Completion still requires supported terminal and clean framed EOF; signatures stay out of operational errors, ledger and audit metadata.

See [plan](plans/412-gemini-signature-streams.md) and [contract](../contracts/gemini-signature-streams.md). This supersedes the prior nonstream signature contract's native function-stream exclusion only. Full #116 and unresolved #7 remain open; pin v19 is unchanged and fixture conformance is not live-provider certification.

## OpenCode managed Anthropic and Gemini conformance

For #414, extend the pinned OpenCode 1.18.5 conformance harness to administrator-registered managed Anthropic/Gemini fixtures on both API bases, retaining delegated/OpenAI probes. Verify explicit custom-provider/model registration, rendered text, real fixture-only read execution, native correlated result continuation, administrator output caps, fresh per-request IAM/limits, initial model/provider Deny, follow-up provider Deny, cancellation with possibly-billed missing usage and private operational metadata. Fixed mocked hosts, secret references, environment allowlist, isolated temporary Git/config/data, exact read permission, disabled plugins/external config, bounded process output/time and cleanup remain enforced.

The pinned OpenCode OpenAI-compatible SDK loses signed Google call metadata with the default custom-provider namespace. Explicit provider.iamrouter.options.name="google" preserves complete same-part signatures while keeping model="iamrouter/chat", the gateway baseURL and proxy token. This selects the SDK metadata namespace only; it grants no model/provider IAM authority, changes no registered destination and is not a universal client default. Probe both safe failed native default continuation and configured successful signed replay. OpenCode's outer session policy retries 5xx without a cap; deliberately terminate the default negative probe at the existing five-second process deadline and verify unsigned result replay plus failed possibly-billed missing accounting, without claiming immediate terminal client error or normal completion. Later signature-only chunks, thinking-model eligibility, automatic discovery, other clients/versions and live-provider certification remain outside this subset. Installed OpenRouter 1.4.18 signature stripping remains an independent gap.

See [plan](plans/414-opencode-native-providers.md) and [contract](../contracts/opencode-native-providers.md). Full #116, unresolved #7 and pin v19 remain unchanged.

### Explicit signed-Google OpenCode configuration

Use this option only for a known administrator-published native Google route requiring the supported complete same-part signature subset. Keep the usual explicit provider/model registration and use the user's proxy token:

```json
{
  "model": "iamrouter/chat",
  "provider": {
    "iamrouter": {
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "name": "google",
        "baseURL": "https://<gateway-host>/api/v1",
        "apiKey": "{env:IAMROUTER_PROXY_TOKEN}"
      },
      "models": {
        "chat": { "name": "Published Google alias" }
      }
    }
  }
}
```

Replace chat with the exact published alias in both model registration and model selection; the option does not publish or infer model eligibility. Pin-specific behavior is evidenced by the [OpenCode factory](https://raw.githubusercontent.com/anomalyco/opencode/v1.18.5/packages/opencode/src/provider/provider.ts) and [OpenAI-compatible SDK history converter](https://raw.githubusercontent.com/vercel/ai/@ai-sdk%2Fopenai-compatible@2.0.41/packages/openai-compatible/src/chat/convert-to-openai-compatible-chat-messages.ts), and must pass actual isolated socket probes.

Pinned installed-client validation npm run compatibility:opencode -- /Users/jungwon/.opencode/bin/opencode passes fifty probes: ten delegated/OpenAI cases, thirty-six managed OpenAI/Anthropic/Google cases including follow-up Deny, and four Google signature probes across both bases. Forty-six ordinary/Deny/cancel probes, two intentionally bounded default-signature loss probes and two configured signed successes are separately verified. Configured Google probes execute read, preserve exact signature replay and render final completion. Default probes verify unsigned native replay and failed possibly-billed missing accounting before deliberate five-second termination; they do not certify default signed success or a final client error. The default CI socket/process suite passes sixty-three cases, including thirty-seven added regressions. This is fixture conformance, not live-provider certification.

## Gemini informational cached and reasoning usage

For #416, supported managed Google nonstream text/safety/function completions and text/function streams preserve supplied cachedContentTokenCount as prompt_tokens_details.cached_tokens and thoughtsTokenCount as completion_tokens_details.reasoning_tokens on both chat bases. Accept nonnegative safe integers including zero; native absent/null/invalid categories remain omitted independently. Ignore native modality/tool/cost fields and OpenAI-shaped groups. Capture immutable allowlisted snapshots.

Preserve native aggregate availability and reported totals without derivation, sum/subset inference, cached subtraction or thought addition. Details alone cannot manufacture usage. Compatible nonstream /api/v1 omits incomplete usage; legacy sparse usage remains available. Final streams take details only from terminal usage or its allowed replacement tail, never earlier snapshots or merged groups, and emit final usage/DONE only after required ledger/audit persistence. Existing IAM, limits, registered hosts, cancellation and per-attempt aggregate accounting remain shared; categories are client-only and stay out of operational records.

No thinking/default/eligibility, cached-content request, native thought-body, category ledger, SDK or schema pin change. Anthropic/modality/server-tool categories, detailed billing, full #116, live-provider certification and unresolved #7 remain open. See [plan](plans/416-gemini-token-details.md) and [contract](../contracts/gemini-token-details.md). Source: [Gemini UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata).

## Anthropic cache-aware native usage

For #418, managed Anthropic nonstream text/refusal/functions and text/function SSE include reported disjoint cache_creation_input_tokens and cache_read_input_tokens in native prompt normalization once, then derive prompt+output total within safe integer bounds. Expose valid cache reads/writes as optional prompt_tokens_details.cached_tokens/cache_write_tokens without adding projected categories again. New per-attempt aggregate ledger records receive the corrected totals; category fields stay client-only and establish no billed-cost authority.

Both cache fields wholly absent retain the historical bounded input/output-only mapping, which does not certify complete cache reporting. If initial/nonstream cache reporting is present, missing/null components leave prompt/total unavailable; malformed/overflow counts or sums make prompt invalid. Known cache details alone cannot manufacture input or total usage. Stream input/cache counters preserve prior values across omitted/null deltas and replace supplied nonnull cumulative updates, never sum event snapshots. Final output comes from the latest message_delta, without initial-estimate fallback.

Shared authentication, complete model/provider IAM/Deny, limits, fixed hosts, cancellation, privacy and required usage/audit before final usage/DONE remain enforced. Historical records, pricing, cache requests/defaults, thinking/models, schema/SDK pins, live-provider certification, full #116 and unresolved #7 remain outside this bounded fix. See [plan](plans/418-anthropic-cache-usage.md) and [contract](../contracts/anthropic-cache-usage.md). Sources: [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) and [official accumulator](https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/src/lib/MessageStream.ts).

## Nonstream token log probabilities

Managed OpenAI/delegated OpenRouter support nullable logprobs/top_logprobs (0..20 with true dependency) and preserve bounded deep immutable choice-level content/refusal probabilities, alternatives and bytes on both bases and installed SDKs. Native Anthropic controls reject before credentials; #424 extends supported streaming paths and #426 adds nonstream Gemini normalization. Shape/bounds failures preserve safe possibly-billed accounting; probabilities never enter operational records or generate usage. This is a nonstream subset with explicit local bounds, not per-model/live-provider certification. Version 20 now selects these request fields and whole probability definitions; remaining native maps and full instance/client validation remain open under #116. See [plan](plans/420-nonstream-logprobs.md) and [contract](../contracts/nonstream-logprobs.md).

## Probability source drift guard

Version 20 adds nullable logprobs/top_logprobs and whole ChatTokenLogprobs/ChatTokenLogprob (25 request fields/five response definitions), retaining all earlier selections. Nested content/refusal/bytes/alternative structure is selected even with unchanged parents. Runtime bounds and true dependency are not invented in the official projection. Guard coverage alone does not enable native probabilities or certify runtime instances/models. See [plan](plans/422-logprob-schema.md) and [contract](../contracts/logprob-schema.md).

## Streamed chat token probabilities (#424)

Both API bases extend nullable logprobs/top_logprobs controls to managed OpenAI/delegated OpenRouter text/refusal/function streams with exact pre-secret capture. Preserve bounded immutable choice-level content/refusal probabilities, alternatives and bytes without synthesis or usage derivation. Native Anthropic and streaming Gemini controls still reject before secrets; #426 extends nonstream Gemini. Native OpenAI usage:null delta and empty-choice final usage conventions remain unchanged.

Delegated final content-free usage choices retain only one private bounded probability snapshot outside routing summaries, ledger and operational audit/error data. Release it after required usage/outcome audit succeeds; missing aggregate usage permits a metadata-only frame without fabricated counters. Invalid data and persistence failures withhold final metadata/DONE and preserve safe possibly-billed accounting. Existing IAM/Deny, limits, fixed hosts, backpressure and cancellation stay effective. Per-model guarantees, remaining native probability mappings, live-provider certification, full #116 and unresolved #7 remain open. See [plan](plans/424-stream-logprobs.md) and [contract](../contracts/stream-logprobs.md).

## Nonstream Gemini token probabilities (#426)

Both API bases accept the same nullable probability controls on nonstream managed Google, mapping captured exact values to responseLogprobs/logprobs without changing model, output or function thinking defaults. Preserve reported chosen tokens and available aligned alternatives as bounded immutable choice-level content probabilities. Native bytes are unavailable (null); no text/bytes/refusal/function-argument probabilities, usage or costs are inferred. Missing native token/logProbability fields cannot default to empty/zero. ProtoJSON empty repeated fields and entirely absent alternative lists produce no alternative records; nonempty mismatched steps fail safely.

Prompt/candidate SAFETY suppresses probability metadata with existing empty output. IAM/Deny, limits, fixed hosts, required usage/audit before content, reported-only aggregate accounting and operational privacy remain shared. Google streams and all Anthropic supplied probability controls still reject before credentials. This supersedes earlier nonstream Google exclusions only; native stream semantics, per-model/live-provider guarantees, full #116 and unresolved #7 remain open. See [plan](plans/426-gemini-logprobs.md) and [contract](../contracts/gemini-logprobs.md).

## Client end-user request metadata (#428)

Both API bases preserve an optional non-nullable client user string for upstream attribution on managed OpenAI/delegated OpenRouter nonstream/stream text/refusal/function requests. Exact empty, Unicode and case-sensitive strings are captured before credential awaits; no trimming, hashing, derived defaults or response echoing. Null/malformed values reject before route work. Native Anthropic/Gemini supplied strings reject before secrets because no exact unrestricted mapping is verified. Authenticated principal/credential/policy identities still govern IAM, limits, audit and ledger attribution; the caller field cannot override them or enter operational records. Existing delivery, cancellation, missing usage and safe failure accounting remain shared.

Version 21 now selects exactly 26 request fields, adding user while retaining every prior selected definition/map. Fresh fixed-host retrieval and canonical source/projection digests verify prior selections; nullable/type/required/default/bounds/extension drift is detected without source-invented runtime limits. OpenAI HTTP nullable user, native identity mappings, safety_identifier/prompt_cache_key, registration APIs, full #116 and unresolved #7 remain open. See [plan](plans/428-client-user.md) and [contract](../contracts/client-user.md).

## Prompt cache request keys (#430)

Both API bases capture nullable optional prompt_cache_key once before credentials and preserve exact string preferences for managed OpenAI/delegated OpenRouter nonstream/stream text/refusal/function requests. Null/omission leaves the upstream field unset; empty/Unicode/whitespace/case-sensitive strings remain exact, and malformed types reject before route work. Native Anthropic/Gemini supplied strings reject before secrets; no cache_control/cachedContent translation or prompt-context change is inferred. User attribution and cache preferences remain independent, with authenticated principal/credential/policy IAM, limits and operational attribution unchanged. Keys are not echoed or logged and do not create cache-hit, usage, savings or billed-cost claims. Existing body bounds, missing usage and required delivery handoffs remain enforced.

Version 22 selects exactly 27 fields, adding only nullable string prompt_cache_key while retaining all prior definitions/maps. Fresh source/projection digests and canonical removal equality are verified, with explicit fixed-host live drift checks. Native cache semantics/retention/resource ownership, provider/model guarantees, full #116 and unresolved #7 remain open. See [plan](plans/430-prompt-cache-key.md) and [contract](../contracts/prompt-cache-key.md).

## Bounded client request metadata (#432)

Both API bases preserve optional non-nullable metadata string dictionaries on managed OpenAI/delegated OpenRouter nonstream/stream text/refusal/function requests. Enforce published 16-pair/64-key-character/512-value-character bounds with a documented local Unicode-code-point interpretation (upstream counting is unspecified); preserve exact strings, empty maps and arbitrary JSON keys. Capture immutable own entries before credentials. Null/malformed/exceeded values reject before routes; native Anthropic/Gemini supplied maps reject before secrets without inequivalent user_id/labels translation. Authenticated attribution, approved destinations, IAM/Deny, limits, usage and required persistence remain shared. Tags are excluded from operational records/errors and response echoes and cannot enable storage, content auditing or trace/broadcast.

Version 23 selects 28 request fields, adding only object/string-dictionary metadata without inventing prose bounds in the structural pin. Earlier maps/definitions remain canonically identical; fresh source/projection provenance and explicit drift checks are verified. OpenAI nullable metadata, native mappings, upstream storage/query semantics, live certification, tier routing, full #116 and unresolved #7 remain open. See [plan](plans/432-client-metadata.md) and [contract](../contracts/client-metadata.md).

## Explicit prompt cache request controls (#434)

Both chat bases capture optional non-nullable cache_control={type:"ephemeral",ttl?:"5m"|"1h"} once before credentials and forward it exactly to delegated OpenRouter/managed Anthropic nonstream/stream text/refusal/function paths. Omission injects no directive/TTL default. Null/malformed/extra fields and unknown TTL reject before routing; native OpenAI/Gemini supplied directives reject before secrets without inequivalent cache-key/options/resource translation. Anthropic nullable extension, explicit block markers and mixed TTLs remain outside this bounded subset. Existing output caps and version header remain shared; no beta header or prompt-content transformation is added.

Provider/model availability, minimum prompt sizes, TTL pricing and cache effectiveness remain upstream behavior. Request preferences never prove hits, savings, billed cost or usage, and never enable local content auditing. Preserve existing reported cache-aware aggregate/category rules, authenticated attribution, approved models/providers/hosts, IAM/Deny/limits, required persistence before final frames and safe failure/cancellation accounting. Controls remain outside operational records/errors and response echoes.

Version 24 selects 29 fields/16 request-history definitions, adding only cache_control and whole directive/TTL targets. Fresh canonical provenance and removal equality preserve version 23; source TTL open-enum semantics stay tracked while unknown runtime strings are unsupported. Actual SDKs exercise captured fixture requests; live cache/model certification, broader native/block-level semantics, full #116 and unresolved #7 remain open. See [plan](plans/434-cache-control.md) and [contract](../contracts/cache-control.md).

## Bounded predicted text outputs (#436)

Both chat bases preserve nullable optional prediction={type:"content",content:string|text-parts} on managed OpenAI/delegated OpenRouter nonstream and text/refusal streams. Null/omission injects no field; exact empty/Unicode/whitespace strings, empty arrays and part order survive immutable pre-secret capture. The local text-only subset rejects unknown fields/malformed parts and more than 128 parts under existing complete body limits. Reject normalized supplied tool/probability controls (including empty/none/false), function history, positive penalties and non-null max_completion_tokens before routes/credentials. Nullable unset controls remain shared. Nonpositive penalties, max_tokens and administrator caps retain passthrough; the guide does not discuss max_tokens, so model/control support is not universally guaranteed.

Native Anthropic/Gemini supplied predictions reject before secrets without prefill/alternate-method translation; null/omission preserves defaults. Expected output never changes message history, approved destinations, authenticated IAM/Deny/limits or operational attribution. Do not synthesize response echoes/usage/savings/billed cost or subtract rejected prediction tokens; actual provider text may match expected text and remains valid output. Existing reported prediction-token categories stay informational, missing usage stays missing, and required audit/ledger, safe failure/cancellation behavior and private operational projection remain shared.

Version 25 selects 30 fields/18 request-history definitions, adding only prediction and its root/text-part targets. Fresh canonical provenance and removal equality preserve version 24; transitive nullable/type/enum/required/default/count/length/extensions remain guarded without inventing runtime restrictions in the source pin. SDK fixtures cover request/delivery controls; rich parts, broader combinations/native mappings, model/live guarantees, full #116 and unresolved #7 remain open. See [plan](plans/436-predicted-output.md) and [contract](../contracts/predicted-output.md).

## Explicit request cache options (#438)

Both /v1 and /api/v1 accept optional nullable prompt_cache_options={mode:"explicit",ttl?:"30m"|null} for managed OpenAI/delegated OpenRouter nonstream and text/refusal/function streams. Capture/freeze own known fields once before credentials. Null options omit the field; null/undefined TTL omits that member as an explicit local normalization, not a claim about native null semantics. Omission adds no mode/TTL default. Malformed/non-record/extra fields, missing/implicit/unknown mode and other TTL strings reject before routes. The TTL/extra-field restrictions are local: OpenRouter's source declares nullable string TTL with no enum/default/length or additionalProperties:false. Native OpenAI permits optional implicit mode, but that extension is not exposed here.

Native Anthropic/Gemini supplied options reject before secrets without cache_control/cachedContent/retention translation; null/omission preserves defaults. Simultaneous non-null cache_control rejects as a conservative local restriction because request-level precedence is unverified. The #438 slice left message normalization unchanged; #442 later enables the bounded explicit text-marker subset in its separate contract. Supporting OpenAI models document explicit-only requests without markers as disabling prompt caching, but forwarding cannot certify a provider/model outcome or billed savings. Administrator model eligibility is unchanged; unsupported upstream combinations retain safe failure handling.

Independent user/key/metadata/prediction, function history and existing controls retain their validators and projection. Approved model/final-provider/host scope, authenticated IAM/Deny/limits, secret references, private operational records/errors, required audit/ledger before final delivery, missing usage, possibly-billed failures and cancellation stay shared. Options never supply usage zeroes, cache read/write categories, retention proof or billed cost. No synthetic request-field echoes or routing-content disclosure.

Version 26 selects 31 request fields and 19 request/history definitions, adding only prompt_cache_options and its whole PromptCacheOptions target. Removing these two selections reproduces version 25 canonically; source shape retains nullable object, required explicit mode, nullable string TTL and absence of defaults/bounds. Transitive structural drift and missing/malformed/stale/rehashed exact-map cases are guarded. Installed SDK socket fixtures exercise control paths, not live model/caching certification. Block boundaries, implicit/arbitrary-TTL extensions, native translations/cross-control precedence, broader endpoints, full #116 and unresolved #7 remain open.

See [plan](plans/438-prompt-cache-options.md) and [contract](../contracts/prompt-cache-options.md).

## Explicit text output modality (#440)

Both /v1 and /api/v1 accept exact modalities=["text"] for managed OpenAI/delegated OpenRouter nonstream and text/refusal/function streams. Null/omission omits the field without a default; null normalization is an explicit native OpenAI-compatible local extension because the official OpenRouter field/SDK is nonnullable. Capture root, length and own index zero once and freeze a fresh tuple before credentials. Reject non-array, empty, sparse, duplicate/multi-item, audio/image/unknown entries and extra enumerable array members before routes. Singleton/cardinality/extra-member restrictions are local; the source declares no minimum, maximum, uniqueness or default.

Native Anthropic/Gemini supplied selectors reject before secrets without implicit native responseModalities/default translation; null/omission preserves current behavior. Text selection enables no richer output and changes no model eligibility. Existing prediction/tool/control validators, exact independent cache/user/key/metadata fields and correlated function-result history remain shared. Accepting the selector does not certify every model/control combination.

Approved model/final-provider/host scope, authentication/IAM/Deny/limits, secret references, private operational projection/errors, required audit/ledger before final frames, missing usage and possibly-billed failure/cancellation stay shared. Never derive usage or synthesize request-field echoes; actual provider text/probability output remains valid client content. Installed OpenAI 7.23.0 and OpenRouter 1.4.18 socket fixtures exercise controlled requests through both bases/routes and all supported modes/streams, not live model certification.

Version 27 selects 32 fields/19 request-history definitions, adding only the raw modalities field. Removing it reproduces version 26 canonically. Preserve the source nonnullable array, text/image/audio item enum and unknown-values extension, with absent cardinality/uniqueness/default. Structural drift and missing/malformed/stale/rehashed maps reject. Audio/image/rich workflows, broader array semantics, native mappings, model/live guarantees, full #116 and unresolved #7 remain open.

See [plan](plans/440-text-modality.md) and [contract](../contracts/text-modality.md).

## Explicit text cache breakpoints (#442)

Both chat bases preserve optional nullable prompt_cache_breakpoint={mode:"explicit"} on text parts in all five history roles through managed OpenAI/delegated OpenRouter nonstream and text/refusal/function streams. Any non-null marker retains the complete immutable array, exact empty/Unicode/whitespace text, order and correlated function-result boundaries; null-only/unmarked arrays retain literal concatenation. Capture before credentials. The local 128-part bound does not represent provider cache write/lookup limits. Malformed/extra/prototype markers, unknown mode/TTL and sparse/rich/refusal/prediction markers reject safely. Simultaneous request cache_control rejects as an unverified mixed-format restriction; independent root prompt_cache_options omission injects no mode/TTL.

Native Anthropic/Gemini reject marked history before secrets, including explicit converter guards, without inequivalent format/resource translation. Shared authentication, approved model/final-provider/host scope, IAM/Deny/limits, private operational records/errors, required audit/usage, missing usage and possibly-billed failure/cancellation remain enforced. Opt-in Jev disclosure joins exact text without marker metadata/object coercion. No cache hit, retention, usage, savings or billed cost is inferred; upstream model support and catalog eligibility remain unchanged.

Version 28 selects 32 fields/22 request-history definitions, adding whole ChatContentText, PromptCacheBreakpoint and ChatContentCacheControl; removal reproduces version 27 canonically. Preserve raw nullable/required/enum/reference shapes without local bounds/defaults. Source block-cache selection does not enable block directives. Actual installed SDK fixtures exercise controlled sockets; native conversions, mixed formats/block directives, richer parts, live certification, full #116 and unresolved #7 remain open. This supersedes earlier exclusions only for these explicit text markers. See [plan](plans/442-prompt-cache-breakpoints.md) and [contract](../contracts/prompt-cache-breakpoints.md).

## Explicit text block cache directives (#444)

Both chat bases preserve optional non-null cache_control={type:"ephemeral",ttl?:"5m"|"1h"} on text parts for delegated OpenRouter across all five history roles and managed Anthropic instruction/user/assistant blocks with complete unmarked tool results. Nonstream/text/refusal/function streams retain complete immutable arrays, exact text/order and omitted TTL. Capture known fields once before credentials; plain arrays keep prior concatenation. Reject null/malformed/extra/prototype directives, rich/refusal/prediction fields, empty marked text, over 128 parts, more than four directives per history and 1h markers following effective 5m markers. These are local delegated restrictions following native limits; no default field is injected.

Native Anthropic preserves system text blocks with plain newline separator blocks between instruction messages and appends tool_use after assistant text parts. All-string instructions retain prior joined strings; block token equivalence is not guaranteed. The #450 final-only result subset now maps the last nested directive to outer tool_result under documented compatibility. Earlier/partial markers remain rejected before secrets; do not move those boundaries. Native OpenAI/Gemini reject block controls before secrets. The #444 slice initially rejected all root controls; #448 permits bounded automatic/explicit cache_control coexistence. Root prompt_cache_options or any OpenAI breakpoint still reject before routes without assumed format conversion. Shared IAM/Deny/limits/hosts, private operational projection, required audit/usage, reported-only cache accounting, missing usage and safe possibly-billed failures/cancellation remain enforced. Jev opt-in disclosure keeps its text view; no hits/retention/savings/billed cost or model eligibility is inferred.

Version 28 already selects the complete text/directive/TTL shapes and remains unchanged (32 fields/22 request-history definitions); verify fresh fixed-host structural equality. Actual SDK sockets certify controlled boundaries, not live caching. This supersedes earlier block exclusions only for this subset; native nested results, tool-definition/rich directives, mixed controls, other native formats, live certification, full #116 and unresolved #7 remain open. See [plan](plans/444-text-block-cache-control.md) and [contract](../contracts/text-block-cache-control.md).

## Function tool cache directives (#446)

Both chat bases preserve optional non-null cache_control={type:"ephemeral",ttl?:"5m"|"1h"} on portable function-tool wrappers for delegated OpenRouter and managed Anthropic nonstream/text/refusal/function output and function-capable streams. Capture/freeze wrapper/directive fields once before credentials. Anthropic places the directive on the native tool alongside name/input_schema/description/strict; existing choice/parallel/history behavior remains shared. Null/malformed/extra/prototype directives, nested function cache fields, unknown type/TTL and server/custom tools reject safely. Native OpenAI/Gemini reject supplied tool directives before secrets without conversion; plain tools retain defaults.

Count tools first, then instruction/message text blocks: at most four directives total and 1h before effective 5m, with omitted TTL used only for order checking. Valid tool/text combinations are supported; #448 permits bounded same-format automatic/explicit cache_control coexistence. Root prompt_cache_options or any OpenAI history breakpoint still reject as unverified mixed formats. Shared approved destination IAM/Deny/limits/hosts, private operational projection, required audit/usage, reported-only cache accounting, missing usage and safe possibly-billed failures/cancellation remain enforced. Preferences do not broaden Jev disclosure or infer hits/retention/savings/billed cost/model eligibility.

Version 28 already tracks whole function/cache/directive/TTL shapes (32 fields/22 request-history definitions) and remains unchanged; verify fresh fixed-host equality. Actual SDK sockets exercise controlled boundaries, not native OpenAI or live caching. This supersedes earlier tool-definition exclusions only for portable wrapper directives; nested/server/custom fields, mixed controls/conversions, native partial results, live certification, full #116 and unresolved #7 remain open. See [plan](plans/446-function-tool-cache-control.md) and [contract](../contracts/function-tool-cache-control.md).

## Automatic and explicit cache control coexistence (#448)

Both chat bases support root cache_control together with explicit function-tool and instruction/user/assistant text directives for managed Anthropic and delegated OpenRouter in nonstream/text/refusal/function streams. Preserve immutable controls, whole arrays, exact text/order and correlated string tool results without injected markers/TTL or moved boundaries. This supersedes the blanket root/explicit exclusions in #434/#444/#446 only for this same-format subset.

Automatic caching reserves one of four slots, including final same-TTL no-ops: at most three explicit directives. Evaluate tools→system→messages, with 1h before effective5m. Omitted TTL counts as5m only for validation. Skip empty text when finding the final eligible block; native tool_use/outer tool_result remain eligible even with empty result strings. Instruction newline separator/joining behavior remains shared. Reject final differing effective TTL, root1h after explicit5m and four explicit markers plus root before routing/credentials. The #450 subset permits final-only tool-result markers; combined earlier/partial result markers still reject before routes/credentials. OpenAI marker/options mixtures, unsupported native OpenAI/Gemini mappings and richer targets remain outside scope.

Authentication, complete approved IAM/Deny/limits/host scope, private operational records/errors, pre-secret capture, required audit/usage, reported-only cache usage, missing usage and possibly-billed failure/cancellation remain shared. No cache hit, retention, savings, model eligibility or provider-billed cost is inferred. The unchanged version28 source pin, fresh fixed-host drift and installed OpenAI7.23.0/OpenRouter1.4.18 controlled socket tests gate this subset. Full #116, unresolved #7, live model certification, mixed conversions and nested tool-result mapping remain open. See [plan](plans/448-automatic-explicit-cache-control.md) and [contract](../contracts/automatic-explicit-cache-control.md).

## Final tool-result cache directives (#450)

Both chat bases support final-only Anthropic-style cache_control on correlated tool-result text arrays for managed Anthropic/delegated OpenRouter nonstream/text/refusal/function streams. Anthropic places the last nested directive on the parent tool_result, preserving exact plain inner text blocks/order/Unicode/empty-unmarked parts and grouping adjacent parallel results. Delegated requests retain original arrays/directives. This supersedes the earlier blanket native/combined marked-result exclusion only for this documented final boundary.

Native earlier/multiple/missing-final directives reject before secrets; empty marked text and mixed OpenAI/rich content remain rejected. Combined automatic requests reject earlier result markers before routes; valid final-only results use the outer directive as automatic target even with later empty messages. Preserve the four-slot/reserved-automatic count, tools→system→messages TTL order and effective5m omission handling without injected defaults. Native exported conversion shares safe final-only validation; explicit-only delegated partial arrays retain prior forwarding.

Immutable pre-secret captures and mutation safety, complete approved IAM/Deny/limits/hosts, private operational records/errors, required audit/usage, reported/missing accounting and possibly-billed failure/cancellation remain shared. No live caching/model eligibility/retention/hits/savings/billed cost is inferred. Unchanged version28 source integrity/fresh fixed-host drift and actual OpenAI7.23.0/OpenRouter1.4.18 sockets gate this bounded mapping. Richer/partial/mixed mappings, full #116 and unresolved #7 remain open. See [plan](plans/450-tool-result-cache-control.md) and [contract](../contracts/tool-result-cache-control.md).

## Delegated session identifiers (#452)

Both chat bases accept optional non-null session_id for delegated OpenRouter nonstream/text/refusal/function streams. A present body value takes precedence over x-session-id, including empty strings; invalid body values reject rather than falling back. Missing body uses the platform-parsed header, with empty values retained through the Node bridge. Capture exact primitive strings before routing/credentials, with at most 256 Unicode code points. Astral characters count once and combining marks separately; preserve case/Unicode/whitespace without hashing or trimming. Selected null/nonstrings/overlong identifiers reject before routes; a valid body ignores an unselected overlong header. Omission adds no default. Header exactness refers to parsed values after HTTP normalization, not raw bytes.

Only the selected delegated body field is forwarded, with unchanged approved fixed model/provider.only/final-provider enforcement. Native OpenAI/Anthropic/Gemini explicit body identifiers reject before secrets without user/cache key/metadata substitution. Independent user, prompt_cache_key, metadata, cache directives and function history retain prior behavior. Session preferences cannot create gateway session state, supply principal/credential/request/accounting identity or broaden Jev disclosure. Authentication, IAM/Deny/limits/hosts, private operational records/errors, required audit/usage, reported/missing accounting and possibly-billed failure/cancellation remain shared. No live stickiness, cache hit, retention, savings or provider-billed cost is inferred.

Version 29 selects 33 request fields and the unchanged 22 request-history definitions, adding only the raw non-null string/maxLength256 field. Canonical removal reproduces version 28; fresh provenance, offline integrity, fixed-host structural drift and stale/rehashed map guards apply. Actual OpenAI 7.23.0/OpenRouter 1.4.18 sockets test body/header precedence, empty headers, Unicode and oversized request rejection. Native equivalents, routing overrides, trace/broadcast integration, live provider certification, full #116 and unresolved #7 remain open. See [plan](plans/452-session-identifiers.md) and [contract](../contracts/session-identifiers.md).

## Bounded service-tier requests (#454)

Both chat bases accept nullable service_tier on supported nonstream/text/refusal/function paths. Managed OpenAI forwards exact auto/default/flex/scale/priority/fast literals; delegated OpenRouter forwards explicit default only. Omission/null omit the upstream field without a default. Unknown/types reject before routes; unsupported recognized delegated tiers, native OpenAI ultrafast and Anthropic/Gemini supplied values reject before secrets. Capture once before asynchronous work without trimming, coercion or alias rewriting.

OpenRouter tier preferences admit separate tier endpoint slugs under base-provider matching, so expanded delegated selection remains deferred pending endpoint-scope authorization. Preserve existing approved model/host/provider.only and final-provider controls; default-versus-trusted-tier-slug precedence is not claimed. Native Anthropic/Gemini mappings remain separate work. Requested tiers never manufacture served response metadata or prices: upstream omission and different served values remain authoritative. Auth/IAM/Deny/limits, private audit/usage/errors, required persistence, missing usage and possibly-billed failure/cancellation remain shared.

Version 30 adds only the raw nullable service_tier enum and unknown-value extension to 34 selected fields, retaining prior definitions. Removal reproduces version 29; offline integrity, fresh fixed-host drift and structural/stale/rehashed guards apply. Installed OpenAI 7.23.0/OpenRouter 1.4.18 sockets use captured mock upstreams; no live eligibility, cost, latency or tier guarantees are certified. Expanded delegated tiers, native equivalents, full #116 and unresolved #7 remain open. See [plan](plans/454-service-tier-requests.md) and [contract](../contracts/service-tier-requests.md).

## Authorized model discovery filters (#456)

GET /api/v1/models supports bounded singleton output_modalities (`text` or standalone `all`), supported_parameters (one to64 distinct exact lower_snake_case tokens, each at most128 characters; extended by #474), and context (canonical positive safe integer minimum). Omitted filters preserve the current list without an implicit text default. Multi-values and undocumented normalization/combination behavior remain unimplemented; conjunction is an explicit local subset. Filter-only requests retain full-list behavior; offset/limit keep existing defaults and bounds. /v1 still rejects queries.

Validate the whole catalog and fresh enabled model/final-provider IAM before applying every asserted condition to frozen administrator metadata and then paging in catalog order. Missing metadata/null context cannot establish a filtered capability; output all imposes no modality condition. total_count and fixed relative continuation links describe only authorized matching aliases and preserve all accepted filters. Required audit precedes delivery; filters/metadata stay out of operational events/errors. Listing calls no secrets, limits, inference routes or usage ports, and cannot grant routing authority. Metadata may describe a model-level union across providers; it does not certify feature support on the selected authorized endpoint.

Actual OpenRouter 1.4.18/OpenAI 7.23.0 sockets test scalar filters and OpenRouter page iteration with current-policy denial; each page rechecks current catalog/IAM without cross-page snapshots. The version-30 chat pin remains unchanged. Issue #458 adds a separate structural guard for the five supported model queries; metadata refresh/provisioning, broader filters/sorting and complete discovery/client workflows remain open, together with #116 and unresolved #7. See [plan](plans/456-model-discovery-filters.md) and [contract](../contracts/model-discovery-filters.md).

## Supported model-query structural drift (#458)

A separate version-1 pin selects GET /models (operationId getModels) and the entire five supported query parameter objects: offset, limit, output_modalities, supported_parameters and context. Preserve query location, explicit/omitted optionality, actual nullability/defaults/bounds, serialization and structural extensions. The source represents both filters as plain strings: modality vocabulary/text default/comma semantics and local syntax limits are not invented as schema constraints.

Offline integrity and explicit live compatibility commands now check both pins. Exact envelope/maps and canonical provenance/projection digests reject stale/malformed/rehashed invalid selections; one fixed-host credential-free bounded fetch serves both comparisons. Drift and availability failures are content-free, nonzero and never mutate pins. Parameter order/editorial changes stay ignored while literal defaults and annotation-named properties stay structural. Chat pin version30 is byte-identical.

Fresh source canonical SHA-256: 0f220980d0c335ca4b4efd5684e1055f88eb84e73d4e34b0b9a859c9d2cf0458. Query projection SHA-256: daa5d309dfc66e8b404f50fb06a64ab4d7e244de8a7f68f78f943a9f94ee4c7a. Partial change detection does not certify runtime instances, responses, unknown reference targets, inherited queries, newly required unsupported fields or live providers. No query/routing/accounting behavior changes. Full #116 and unresolved #7 remain open. See [plan](plans/458-model-query-schema.md) and [contract](../contracts/model-query-schema.md).

## Authorized discovery search and ordering (#460)

GET /api/v1/models adds input_modalities=text/image/audio/file (one to four distinct values, requiring all; extended by #474), literal case-insensitive q search across alias/published name/canonical_slug, and sort=newest/context-high-to-low. Search accepts1..256 Unicode code points, preserves internal spaces/punctuation, rejects outer whitespace/C0/C1 controls and uses locale-independent Unicode lowercasing without regex/wildcards/accent or normalization equivalence. These are explicit local subsets; malformed input lists and other sort values remain rejected before catalog reads. Legacy /v1 rejects queries.

Validate the complete catalog and enabled model/final-provider IAM before all conditions, stable descending ordering and paging. Missing input metadata cannot establish capability; primary context null/absence sorts after known zero, and equal values preserve trusted catalog order. Newest uses published alias creation rather than provider freshness. Basic aliases can match their alias and sort by creation. Omitted sort preserves catalog order; without offset/limit, the matching sorted list remains complete. Matching totals and fixed relative continuations preserve every accepted field. Current catalog/IAM applies independently per page and may shift offsets.

Required audit, private operational errors/events and no route/secret/inference/limit/usage calls remain shared. Metadata/output order is captured before asynchronous audit; model metadata cannot grant routing authority or guarantee live endpoint capability. Actual OpenRouter1.4.18/OpenAI7.23.0 sockets cover scalar exploration, filtered ordered pagination, current Deny and safe malformed fields.

The separate query pin version2 selects eight complete objects, adding input_modalities/q/sort without changing the previous five canonical selections or version30 chat pin. Preserve full source sort enum/open-values extension; runtime only implements two literals. Fresh fixed-host structural comparison covers both pins. Fuzzy/ranked/locale search, other sorts/provider/region fields, metadata refresh/provisioning, full #116 and unresolved #7 remain open. See [plan](plans/460-model-discovery-exploration.md) and [contract](../contracts/model-discovery-exploration.md).

## Model response source guard (#462)

A separate version1 pin selects GET /models (operationId getModels), HTTP200 application/json and all21 component definitions reachable in the reviewed source. Capture complete envelope/model/metadata schemas, including optional fields that remain unimplemented at runtime. Nested references, required/nullability/enum/default/format/bounds/extensions and annotation-named literal data are structural; editorial annotations, unrelated operations/status/media/headers/components are excluded. New reference targets are not automatically fetched or expanded.

Offline checks validate all three pins without network; explicit live checks validate them before one fixed-host credential-free bounded retrieval, compute every comparison before success output, report each subset independently and never write pins. Malformed containers, missing selections and stale/rehashed malformed maps expose fixed errors. Preserve byte-identical chat version30/query version2 pins and all runtime gateway/IAM/audit/secrets/limits/accounting behavior. Source equality does not validate instances, provision metadata, certify live capabilities or enable optional fields. Full #116 and unresolved #7 remain open. See [plan](plans/462-model-response-schema.md) and [contract](../contracts/model-response-schema.md).

## Inline user image inputs (#464)

Both chat bases accept bounded user image_url arrays with plain text, preserving exact order/empty text and omission of optional auto/low/high detail. Accept only canonical nonempty base64 data:image/png/jpeg/webp/gif URLs: at most524288 UTF-16 units per full URL and786432 across history, at most128 parts per image-bearing message; existing1MiB HTTP body cap remains. Validate encoding without certifying image pixels/MIME or live model capability. Reject other roles, remote/file URLs, original/unknown detail, unknown fields and any request/block/tool caching mixture before routes. Freeze captured primitives/parts/history before async work.

Managed OpenAI/delegated OpenRouter forward images on nonstream/text/refusal/function streams through shared approved model/final-provider IAM/Deny, limits, fixed hosts, required audit/usage and safe missing/possibly-billed failure/cancellation handling. Native Anthropic/Gemini initially rejected images before secrets; #468 adds the omitted-detail native subset documented below. Jev text disclosure rejects image histories before selector credentials rather than dropping or disclosing images; metadata-only selection remains available. Images never enter operational records/errors or generate inferred tokens/cost; no gateway image fetch or output-image support is added.

Actual installed OpenAI7.23.0/OpenRouter1.4.18 sockets exercise wire shapes, streamed/nonstream completions and image/function continuation with fresh Deny. Existing structural pins stay byte-identical; transitive image definitions, native/cache/remote/richer mappings, live model certification, full #116 and unresolved #7 remain open. See [plan](plans/464-inline-image-inputs.md) and [contract](../contracts/inline-image-inputs.md).

## Image content source guard (#466)

Version 31 adds complete ChatContentItems and ChatContentImage source definitions to the chat pin: 24 request/history targets and the same 34 fields. Capture nested URL/detail/required/enum/open-values structures and the six-variant union with discriminator/reference strings, without recursively selecting audio/video/file target bodies. Removing both additions reproduces the reviewed version-30 digest; all prior selections and both discovery pins remain unchanged. Editorial annotations are ignored, while literal defaults and annotation-named properties remain structural.

Independent fixtures cover nested image and union drift, missing/non-object targets, stale version-30 and rehashed invalid exact maps. Controlled live CLI cases verify chat-only drift, one fixed-host credential-free retrieval, unchanged pins, no fetch for stale pins and no success output for malformed selected image sources. Full checks and a fresh official three-pin comparison apply.

This extends source coverage following #464; the bounded inline-image runtime contract, authorization, secrets, audit, usage and provider restrictions stay unchanged. Remote URLs, original/unknown detail, richer content, broader native image mappings, live model certification, full #116 and unresolved #7 remain open. See [plan](plans/466-image-content-schema.md) and [contract](../contracts/image-content-schema.md).

## Bounded native inline images (#468)

Direct Anthropic and Gemini map omitted-detail user images on both chat bases and nonstream/text/function streams. Anthropic selects PNG/JPEG/WebP/GIF base64 image sources; Gemini selects PNG/JPEG/WebP inlineData as a conservative subset. Generic Gemini Blob documentation also lists GIF, so its exclusion is a local restriction. Preserve exact MIME/base64, part order, empty text, image-only/multiple arrays and correlated function-result histories. All supplied detail values reject before credentials without invented resolution equivalence.

Native histories accept at most20 image occurrences across all turns, including repeated parts; existing URL/history/part/body budgets also apply. Snapshot and serialize before secret resolution. No remote/file fetch, pixel validation, resizing, output images or marked-image caching is added. Google native plain/marked arrays without images remain rejected; public text-only normalization and Anthropic cache/function behavior stay intact.

Authentication, complete model/final-provider IAM/Deny, limits, fixed registered hosts, private operational audit/usage/errors, required persistence and missing/possibly-billed failed attempts remain shared. Actual installed OpenAI7.23.0/OpenRouter1.4.18 sockets cover both bases, streams/nonstream function follow-ups and fresh provider Deny; SDK image stream cancellation cancels native bodies and retains failed possible-billing records. Raw cases cover selected MIME, count boundaries, detail/GIF/cache/role denial, mutation, secret failure and usage/persistence errors.

All three source pins remain byte-identical. Jev text disclosure still rejects image histories before selector credentials and metadata-only selection remains available. Native resolution/detail equivalence, broader MIME/caching/output/richer inputs, remote references, live per-model certification, full #116 and unresolved #7 remain open. See [plan](plans/468-native-inline-images.md) and [contract](../contracts/native-inline-images.md).

## OpenCode inline image conformance (#470)

The pinned named application attaches a valid synthetic PNG through its actual CLI, with explicit image input modalities and omitted detail. Forty-eight new probes cover delegated OpenRouter and managed OpenAI/Anthropic/Gemini on both bases across text, actual read-result continuation, initial model/provider Deny, fresh follow-up Deny and cancellation. Exact inline/native bytes and private metadata are checked; no live inference or signed-image/client-version/general image certification follows. See [plan](plans/470-opencode-inline-images.md), [contract](../contracts/opencode-inline-images.md) and [reproduction guide](opencode-conformance.md).

The #452 advisory-header regression is corrected: header-only X-Session-Id is validated/captured before awaits and converted to session_id only for delegated OpenRouter after route resolution. Managed bodies omit that header-derived field; explicit body values remain unsupported natively. Authentication/IAM/routing/limits/accounting identity remain independent.

## Output modality list extension (#472)

Compatible model discovery distinguishes ordinary list and count defaults: ordinary list omits output_modalities with no implicit modality filter, while count defaults omitted output_modalities to text; explicit standalone text or standalone all are accepted on both, and combined text,image lists reject before catalog reads, retaining cross-filter conjunction, search/order/paging, current IAM and required audit. Public and installed OpenRouter/OpenAI SDK cases cover standalone all, continuation retention and fresh Deny. Local bounds/duplicate rejection remain stricter than the upstream plain-string schema; broader discovery queries and full discovery remain open. See [plan](plans/472-model-output-filters.md) and [contract](../contracts/model-output-filters.md). Existing three source pins are unchanged.

## All-member input and parameter filters (#474)

GET /api/v1/models accepts one comma string containing one to four distinct exact input modalities (text/image/audio/file) and one comma string containing one to64 distinct lower_snake_case parameter identifiers, each1..128 characters. Require every requested input and parameter in captured published metadata after enabled model AND final-provider IAM. Missing/empty metadata cannot establish capability. Output lists still match any; different fields combine conjunctively. Parameter all and unknown valid tokens remain exact identifiers, never ignored/wildcarded. Input all, duplicates, blanks, unknown input values, case/whitespace variants, excessive bounds and repeated keys reject before catalog reads.

Complete credential-free official pair queries in both orders matched singleton intersections and contained every requested member. This supports the bounded AND contract empirically; the plain-string source schema does not encode it. Local64 capacity, uniqueness/vocabulary and exact unknown-parameter behavior are explicit restrictions. Preserve omitted-filter behavior, all other search/order/paging semantics, complete filter-only lists, fixed relative continuations retaining ordered scalar lists, fresh page IAM, whole-catalog validation, required private audit and no inference/secret/limit/usage calls. Installed SDK sockets and public boundaries cover success, Deny and failure. All three pins remain unchanged; metadata freshness, selected-provider capability, other query fields, full #116 and unresolved #7 remain open. See [plan](plans/474-model-capability-lists.md) and [contract](../contracts/model-capability-lists.md).

## Administrator-published descriptive metadata (#476)

Complete model snapshots may include own optional description strings of 0..8192 UTF-16 units and expiration_date/knowledge_cutoff strings of 0..256 units or null. Preserve exact whitespace, empty strings, explicit date null and omission; reject supplied undefined, wrong scalar types and excessive bounds safely. Dates remain opaque informational strings: they do not automatically disable aliases, change approved routes or expand search/order. Required metadata fields remain required.

OpenRouter 1.4.18 consumes description and camelCase expirationDate/knowledgeCutoff; OpenAI 7.23.0 preserves the raw extra JSON fields despite narrower declared Model types. The official schema uses optional plain string and string/null without calendar validation or bounds; these local length limits are explicit compatibility restrictions. Existing model-response selection already contains all three fields, so all three pins remain byte-identical. This subset does not certify metadata freshness, live capabilities, remaining optional fields or full #116. Stronger calendar/expiry policy and unresolved #7 remain open. See [plan](plans/476-model-descriptive-metadata.md) and [contract](../contracts/model-descriptive-metadata.md).

## Informational model identifiers (#478)

Compatible rich discovery supports bounded own optional hugging_face_id:string|null and architecture.tokenizer:string/instruct_type:string|null. OpenRouter 1.4.18 maps huggingFaceId/instructType and preserves open tokenizer/format strings; OpenAI 7.23.0 preserves raw additional JSON fields despite narrower declared Model types. Fresh official schema inspection on 2026-10-11 confirms the selected shapes and open enum extension. All three pins remain byte-identical. Metadata is opaque administrator information, not model fetching, tokenizer-based accounting or prompt-formatting authority. Local 256 UTF-16 unit bounds/own capture are restrictions; stale metadata, remaining fields, publication/refresh, full #116 and unresolved #7 remain open. See [plan](plans/478-model-identifier-metadata.md) and [contract](../contracts/model-identifier-metadata.md).

## Reasoning and alias discovery metadata (#480)

Compatible rich discovery publishes bounded reasoning and alias_target objects, including open nullable effort strings/arrays and exact slug/name metadata. OpenRouter 1.4.18 consumes aliasTarget and camelCase reasoning fields; OpenAI 7.23.0 retains raw extra JSON. Fresh 2026-10-11 source/SDK checks confirm shapes already selected by the unchanged three pins. This is informational administrator data: SDK shape validity cannot certify semantic consistency, live reasoning support, target existence or permissions. No defaults are applied and no aliases redirected. Local bounds/own required fields/unknown-key rejection, stale metadata and downgrade cleanup remain explicit limitations; publication/refresh, remaining fields, full #116 and unresolved #7 remain open. See [plan](plans/480-model-capability-metadata.md) and [contract](../contracts/model-capability-metadata.md).

## Informational model benchmarks (#482)

Compatible rich discovery publishes bounded own benchmarks with required design_arena and optional artificial_analysis. OpenRouter 1.4.18 maps artificialAnalysis/designArena and intelligenceIndex/codingIndex/agenticIndex/winRate; OpenAI 7.23.0 preserves raw extra JSON fields. Fresh official source/SDK inspection on 2026-10-11 confirms the selected shapes already covered by the unchanged model-response pin. Scores/rates are finite, indices nullable, ranks signed safe integers, with exact text, empty arrays, duplicates and order. No unencoded score/rate ranges, normalization or automatic ranking is inferred.

Local 64-row/256-UTF-16 bounds, own-required/unknown-key rules and the existing aggregate JSONB storage cap are explicit restrictions. Valid instances do not certify source-relative benchmark accuracy/freshness, live capabilities or authority to route, authorize or account for inference. No benchmark fetching or query expansion is added; publication/refresh, broader discovery/conformance, full #116 and unresolved #7 remain open. All three pins stay byte-identical. See [plan](plans/482-model-benchmark-metadata.md) and [contract](../contracts/model-benchmark-metadata.md).

## Informational model pricing adjustments (#484)

Compatible rich discovery adds own optional discount:number and overrides:PricingOverride[] to existing scalar prices. Fresh 2026-10-11 source/SDK inspection confirms PublicPricing/PricingOverride match the unchanged model-response pin. All override fields are optional/non-null; preserve finite numeric values without unencoded ranges, exact price strings, empty/duplicate rows and open/duplicate UTC day labels. OpenRouter1.4.18 maps inputAudioCache/inputCacheRead/inputCacheWrite/inputCacheWrite1h/minPromptTokens/utcDays/utcStart/utcEnd; OpenAI7.23.0 preserves raw extra JSON.

Enforce the official utc_days minItems=1 even though this SDK accepts empty arrays. Existing nonnegative decimal/scientific price grammar, 128-unit prices, local 64-row/day and 256-UTF-16 day bounds, own-required/known-field checks and aggregate JSONB cap are explicit restrictions; the SDK accepts arbitrary price strings and strips unknown fields. Projection neither applies discount/conditions nor establishes billed cost, ranking or accuracy/freshness. All three pins and migrations remain byte-identical. Publication/refresh, pricing application policy, broader discovery/conformance, full #116 and unresolved #7 remain open. See [plan](plans/484-model-pricing-adjustments.md) and [contract](../contracts/model-pricing-adjustments.md).

## SSO management identity read foundation (#486)

The contributor confirmed pre-registered issuer/subject bindings and API-specific SSO JWT access tokens for human-only management. An internal persisted binding reader now resolves existing active humans with exact keys and safe failures; it neither verifies tokens nor exposes a management API or changes proxy credentials, discovery, IAM, audit, limits or usage. All three OpenRouter pins remain unchanged. JWT/HTTP management, catalog provisioning/refresh, full #116 and unresolved #7 remain open. See [plan](plans/486-sso-identity-bindings.md) and [contract](../contracts/sso-identity-bindings.md).

## Internal SSO token-management composition (#488)

The management-only composition derives an actor from an injected verified API access-token identity and its active human binding before existing current IAM/audit/credential operations. Caller identity/policy/owner fields are ignored, and raw access tokens/issuer/subject are excluded from decision/lifecycle records and fixed errors. A configured RFC 9068 verifier uses immutable registered RS256 public keys, exact issuer/API audience, one-hour lifetime/age, 60-second tolerance and required auth_time under trusted issuer end-user semantics. No proxy chat/discovery/limit/usage/provider change or public management route is added. Manual rotation requires rebuilding configuration; public authentication audit, network JWKS/introspection/replay and audited provisioning remain separate. All migrations and three OpenRouter pins remain unchanged; full #116/#7 remain open. See [plan](plans/488-sso-token-management.md) and [contract](../contracts/sso-token-management.md).

## Reusable SSO human authentication (#490)

The management-only JWT/binding stage is now reusable and remains separate from proxy credentials and client traffic. Existing SSO issue/revoke retains current IAM/audit/owner caps and safe errors. Public management HTTP/audit choices remain separate; no discovery, provider, limit, usage, migration or OpenRouter pin changes occur. Full #116 and unresolved #7 remain open. See [plan](plans/490-sso-human-authentication.md) and [contract](../contracts/sso-human-authentication.md).

## Public SSO proxy-token management HTTP (#492)

POST /management/v1/proxy-tokens accepts exact {principalId, expiresAt} (nonnegative safe integer epoch milliseconds or literal `"never"`) and returns 201 {credentialId, token}; POST /management/v1/proxy-tokens/revoke accepts exact {credentialId} and returns 200 {revoked}. Separate configured/injected Fetch and unbound Node factories authenticate an API-specific RFC 9068 Bearer against the current pre-registered active-human binding before bounded UTF-8 JSON/body/query validation. Derive actor IDs internally and reload current direct/role IAM afterward. No administrator bypass, caller actor/cap fields or authentication cache is added.

All responses, including routing and Node fallback, use no-store and fixed safe errors. Authentication denial/failure must append anonymous management-auth-denied/management-auth-unavailable metadata to gateway_audit_events with only server ID, timestamp and issue/revoke operation; failure returns 503. Preserve current IAM/Deny, required decision audit recording `lifetime_mode` and atomic credential lifecycle events. After Allow/audit, past/equal-now or over human30/service90-day finite expiry has a safe typed lifetime error mapped to 400; explicit `"never"` skips only finite expiry comparison while retaining owner-kind lookup and clock validation; broken clock/owner/database remain 503. Unknown revoke denies; already-revoked tokens still require current owner IAM before revoked:false.

Migration `023` adds explicit never-expires lifetime storage and decision `lifetime_mode`; no proxy client API, provider/route, limits, usage or source-pin changes occur. Factories do not activate owned runtimes. Concurrent changes between reads are not revalidated. Request IDs only correlate; lost issuance responses can leave valid unseen tokens, so no automatic retries/deduplication are provided. Audited binding provisioning, deployment ingress configuration, key refresh/replay/introspection, full #116 and unresolved #7 remain open. See [plan](plans/492-sso-management-http.md), [plan](plans/1301-proxy-token-lifetimes.md) and [contract](../contracts/sso-management-http.md).

## Selectable proxy-token lifetimes (#1301)

Proxy-token issuance accepts selectable finite lifetimes (1d, 7d default, 30d human cap, 90d service cap, custom UTC/Unix milliseconds) or explicit `"never"` for both `iam:Manage` and self-scoped `token:ManageSelf` with explicit Deny precedence, audited `lifetime_mode` on Allow/Deny decisions, explicit second confirmation warning, localized Never display, and unchanged ID-only revocation. Migration `023` couples nullable `expires_at_ms` to explicit `never_expires`, and all credential readers reject malformed/contradictory rows. This changes management authorization/audit/storage only; it adds no inference wire field, provider adapter, streaming/tool behavior or OpenRouter source-pin change, and makes no complete compatibility claim. See [plan](plans/1301-proxy-token-lifetimes.md) and [contract](../contracts/proxy-token-lifetimes.md).

## Owned SSO management runtime (#494)

Trusted deployment code can explicitly start the separate SSO proxy-token management listener with migrated PostgreSQL storage and a shared server/connection lifecycle. This does not change OpenRouter-compatible chat, model discovery, routing, usage or provider adapters and does not mount management endpoints on an inference listener. The existing SSO authentication, IAM, audit and no-store HTTP contracts remain in force. No OpenRouter source pin changes; full #116 and unresolved #7 remain open. See [plan](plans/494-sso-management-runtime.md) and [contract](../contracts/sso-management-runtime.md).

## Schema CLI test runtime portability (#496)

The conformance children disable Node's experimental warning while exercising the unchanged offline/live schema command on supported Node 22.14. Exact safe diagnostics, drift results, bounded fixture downloads and pin-preservation assertions remain required. This removes the global warning-suppression workaround from the local gate; production commands, all three source pins and the supported client API are unchanged. Full #116 and unresolved #7 remain open. See [plan](plans/496-schema-cli-warnings.md).

## Benchmark model discovery sorts (#498)

Compatible discovery accepts intelligence-high-to-low, coding-high-to-low, agentic-high-to-low and design-arena-elo-high-to-low using captured administrator indices and best ELO across arenas, with missing scores last and stable local ties. Fresh official OpenAPI inspection on 2026-10-18 confirms selected score/missing semantics; ties are a local guarantee. Raw and installed SDK sockets cover filtering/paging/IAM/privacy and signed/extreme values. Existing query pin v2 already covers these enum values; all three pins remain unchanged. Metadata freshness/provisioning, other sorts, full #116 and unresolved #7 remain open. See [plan](plans/498-model-benchmark-sort.md) and [contract](../contracts/model-benchmark-order.md).

## Exact base-price model sorts (#500)

Compatible discovery accepts pricing-low-to-high and pricing-high-to-low using the exact sum of published base prompt/completion prices, equivalent to their mean order. Sparse decimal arithmetic preserves precision, carries, extreme finite sums and underflow without exponent-sized allocation; metadata, discounts, overrides and optional charge fields retain their values. Missing metadata last and stable ties are local rules. Public and installed SDK fixtures preserve IAM/paging/audit/privacy and original price spelling. Existing query pin v2 covers both literals; all three pins remain unchanged. Prices may be stale/inaccurate and do not establish actual request cost or candidate ranking. Remaining sorts/refresh, full #116 and unresolved #7 stay open. See [plan](plans/500-model-price-sort.md) and [contract](../contracts/model-price-order.md).

## Benchmark range discovery queries (#502)

Compatible discovery supports six inclusive min/max Artificial Analysis index bounds with nonnegative finite numeric queries, unknown-score exclusion, fresh model/provider IAM, existing filters/sorts/paging and required private audit. Raw and installed SDK fixtures cover managed/delegated discovery and current-policy continuations. Local 128-unit syntax and reversed-pair restrictions remain explicit. Query pin v3 tracks all six official numeric/null shapes and reviewed offset nullable:false drift; the integer/null type array and runtime offset behavior remain unchanged. Request/response pins are unchanged. Published scores may be stale/inaccurate; remaining queries, provisioning/refresh, full #116 and unresolved #7 remain open. See [plan](plans/502-model-benchmark-ranges.md) and [contract](../contracts/model-benchmark-ranges.md).

## Root-relative model details links (#504)

The official listing example uses a root-relative links.details path. Compatible rich discovery and PostgreSQL metadata readers now preserve such safe links, including path/query/fragment text, alongside credential-free absolute HTTPS links. Single-slash, raw character and 2,048-unit restrictions remain local. Installed OpenRouter/OpenAI SDK sockets consume the strings on managed/delegated catalogs with current IAM and private audit; links are never followed, fetched or made into upstream destinations. The referenced endpoint is not implemented by this extension. Source pins/migrations/queries are unchanged; complete endpoint/client conformance #116 and unresolved #7 remain open. See [plan](plans/504-relative-model-links.md), [contract](../contracts/model-details-links.md) and [official example](https://openrouter.ai/docs/api/api-reference/models/list-all-models-and-their-properties).

## Bounded non-strict Gemini schema transport (#572)

Superseding earlier blanket native-schema rejection only for this subset: direct Gemini text/nonstream accepts explicit strict:false with a supplied conservative object-root schema and no tool controls. It forwards exact captured JSON as responseJsonSchema with application/json MIME. Unknown keywords/references/unions and strict requests reject before credentials. Format labels do not become native instructions. Required persistence, IAM/limits, private operational records and usage boundaries remain shared; no local output validation, live model certification or complete #116 follows. Anthropic remains unsupported; AI SDK Output.object strict:true still rejects Gemini. See [plan](plans/572-gemini-response-schema.md) and [contract](../contracts/client-response-formats.md#bounded-direct-gemini-json-schemas-572).


## Bounded Gemini schema enum transport (#574)

Extends [#572](plans/572-gemini-response-schema.md) with exact captured string/finite-number/integer enums, restricted to1..128 unique matching scalars. Other enum node types and malformed lists reject before secrets. Native nonstream/text stream and installed OpenAI SDK sockets share transport; no output enforcement, strict equivalence or live-model certification follows. All prior security/accounting and unsupported-native restrictions remain. See [plan](plans/574-gemini-schema-enums.md) and [contract](../contracts/client-response-formats.md#bounded-gemini-string-and-numeric-enums-574). Full #116 and unresolved #7 stay open.

## Gemini numeric schema transport (#576)

The bounded non-strict object-root subset additionally transports finite minimum/maximum on explicit number/integer nodes without rounding fractional bounds. Ordered/equal/one-sided bounds retain captured JSON values; malformed/inappropriate/reversed bounds reject before secrets. Both bases, installed SDK sockets, native text streams, immutable capture, IAM/limits/persistence and privacy are covered by regressions. This does not enforce generated outputs, certify satisfiability/live-model compatibility or complete #116/#7. See [plan](plans/576-gemini-numeric-schema.md) and [contract](../contracts/client-response-formats.md).


## Bounded Gemini array lengths (#578)

The strict:false object-root Gemini subset additionally transports minItems/maxItems only on explicitly typed arrays with an items schema. Lengths must be nonnegative safe integers; pairs must be ordered, with equality and one-sided bounds allowed. Nested lengths and captured values are preserved on nonstream/text streams. Wrong-type, negative, fractional, unsafe, nonfinite and reversed bounds reject before credentials. This is not generated-output enforcement or satisfiability certification. All existing IAM/limits/persistence/privacy and tool/strict/root restrictions remain; #116/#7 stay open. See [plan](plans/578-gemini-array-lengths.md).

## Bounded Gemini additional property schemas (#580)

The strict:false object-root subset additionally transports schema-valued additionalProperties on explicit object nodes, recursively applying the same type/keyword and depth<=16 restrictions as properties/items. Boolean values retain existing behavior. Typed nested object/array/scalar schemas are captured and forwarded unchanged in nonstream and native text streams; untyped, malformed, unsupported or excessive-depth schemas fail before credentials. This supersedes the earlier boolean-only limitation, not unsupported union/reference/strict/tool behavior. No generated-output enforcement, satisfiability or live-model certification follows. IAM, limits, audit/usage and privacy boundaries remain covered; #116/#7 remain open. See [plan](plans/580-gemini-property-schemas.md).


## Bounded Gemini nested anyOf (#582)

The strict:false explicitly object-root responseJsonSchema subset additionally accepts nested anyOf lists of 1..16 recursively validated branches. AnyOf-only nodes may contain title/description; explicitly typed nodes retain all type-specific rules. Branches share the depth<=16 boundary with properties/items/additionalProperties. Capture and transport remain immutable on nonstream and native text streams. Malformed/empty/oversized lists, unsupported branch keywords and excessive depth reject before secrets. Untyped root unions, oneOf/references, strict/tool composition remain unsupported. This is transport only, not output enforcement, satisfiability or live-model certification. The transport remains deprecated in the upstream API; full #116 and unresolved #7 stay open. See [plan](plans/582-gemini-anyof.md).


## Bounded Gemini prefixItems (#584)

The strict:false explicitly object-root subset additionally transports prefixItems only on typed arrays, with 1..16 recursively validated schemas and optional supported items schema. Prefix-only arrays are allowed; arrays without prefixItems still require items. Prefix children/items share depth<=16 and all existing type/keyword restrictions. Empty prefixes, boolean items/children and oversized/malformed lists reject before credentials. Local bounds and boolean-schema restrictions are explicit compatibility limitations, not tuple/output enforcement or satisfiability certification. Immutable nonstream/native text-stream capture, IAM/limits/persistence/accounting/privacy remain unchanged. Deprecated responseJsonSchema transport does not certify live-model compatibility, full #116 or unresolved #7. See [plan](plans/584-gemini-prefix-items.md).


## Bounded Gemini string format annotations (#586)

The strict:false explicitly object-root subset accepts format only on explicitly typed string nodes, preserving exact 0..256 UTF-16 units including empty, whitespace and unknown names under all supported recursive nodes. Wrong-type, oversized and untyped annotations reject before credentials. The string-only and length bounds are local restrictions; official GenerationConfig lists format without a name enum. This is opaque annotation transport, not output validation, format enforcement, type conversion, satisfiability or live-model certification. Immutable nonstream/native text-stream capture, installed SDK sockets, IAM/limits/persistence/accounting/privacy retain existing boundaries. The responseJsonSchema transport is deprecated upstream; full #116 and unresolved #7 stay open. See [plan](plans/586-gemini-string-format.md).


## Bounded Gemini property ordering (#588)

The strict:false explicitly object-root subset accepts non-standard propertyOrdering only on explicitly typed objects: exact ordered lists of 0..128 unique strings naming own declared properties, including partial/empty lists and exact empty/prototype-like names when declared. Count, uniqueness and membership rules are local restrictions. Existing recursive depth/capture bounds apply; malformed/wrong-type/unknown/duplicate/oversized lists reject before credentials. This is immutable annotation transport on nonstream/native text streams, not generated-output ordering enforcement, satisfiability or live-model certification. IAM/limits/persistence/accounting/privacy remain unchanged. responseJsonSchema is deprecated upstream; full #116 and unresolved #7 remain open. See [plan](plans/588-gemini-property-ordering.md).


## Bounded Gemini nullable type pairs (#590)

Nested schemas accept exact two-member type arrays containing one supported non-null type and null in either order. Root must remain literal object and strict:false; malformed/duplicate/unknown/larger arrays and wrong-type keywords reject before credentials. Exact immutable nonstream/native-stream transport retains existing recursive/capture limits, non-null enum restrictions and IAM/accounting/privacy. This is nullable annotation transport, not output validation or live-model certification; deprecated responseJsonSchema, full #116 and unresolved #7 remain open. See [plan](plans/590-gemini-nullable-types.md).


## Bounded Gemini oneOf transport (#592)

On strict:false explicitly object-root schemas, nested oneOf transports1..16 recursively supported branches unchanged on nonstream/native text streams. Gemini officially interprets oneOf as anyOf: exclusive matching is NOT guaranteed. This subset is immutable transport, not generated-output validation, satisfiability or JSON Schema equivalence. Same-node anyOf plus oneOf is locally rejected; malformed/count/depth/root/strict/keyword errors fail before secrets. Existing IAM/limits/persistence/accounting/privacy and capture bounds remain. Deprecated responseJsonSchema, unsupported references/tools/Anthropic, full #116 and unresolved #7 stay open. See [plan](plans/592-gemini-oneof.md) and [contract](../contracts/client-response-formats.md).

## Bounded Gemini local schema references (#594)

The strict:false literal object-root subset additionally transports root-only $defs (1..128 simple ASCII identifier names, max64) and sole-key #/$defs/name references without rewriting. All definitions, including unused ones, and every resolved use are checked against the subset, expanded depth<=16 and shared 20,000-visit budget. Cyclic/dangling/external/escaped refs, reference siblings, nested $defs, $id/$anchor and unsupported schema keywords reject before secrets. No URL is fetched. This is immutable schema transport, not generated-output validation, recursive-reference support, satisfiability or live-model certification. Deprecated responseJsonSchema and strict/tool/Anthropic limitations remain; full #116 and unresolved #7 stay open. See [plan](plans/594-gemini-local-refs.md).

## Bounded Gemini array-root schemas (#596)

Explicit strict:false schemas additionally accept literal array roots with the same recursive keyword, depth<=16 and shared20,000-visit bounds as object roots. Items/prefixItems, min/maxItems and root-only local definitions/references are transported unchanged on nonstream/native text streams. Root scalar, nullable/type-array and untyped union/reference roots remain unsupported before credentials, as do strict/tool/Anthropic combinations. This supersedes the prior object-only root limitation, not generated-output validation, array-output guarantees, satisfiability or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; full #116 and unresolved #7 stay open. See [plan](plans/596-gemini-array-root.md) and [contract](../contracts/client-response-formats.md).


## Bounded Gemini scalar-root schemas (#598)

Explicit strict:false schemas additionally accept literal string, number, integer and boolean roots with unchanged recursive keyword/type/reference, expanded depth<=16 and shared20,000-visit bounds. Existing scalar enum/numeric/string-format restrictions apply at the root; schemas remain immutable on nonstream/native text streams. Root null, nullable/type-array and untyped union/reference roots, strict/tool/Anthropic combinations remain unsupported before credentials. This supersedes prior scalar-root-only rejection, not generated-output validation, scalar-output guarantees, satisfiability or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; full #116 and unresolved #7 stay open. See [plan](plans/598-gemini-scalar-root.md).


## Bounded Gemini nullable-root schemas (#600)

Explicit strict:false transport additionally accepts two-member type-array roots with null plus one supported concrete type (object, array, string, number, integer or boolean), in either order. Recursive type/keyword/local-reference/expanded-depth<=16/shared20,000-visit bounds still apply; captured schemas remain unchanged on nonstream and native text streams. Root null, malformed type arrays, untyped union/reference roots and strict/tool/Anthropic combinations remain unsupported before credentials. This supersedes prior nullable-root-only rejection, not generated-output validation, null-output guarantees, satisfiability, schema equivalence or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; full #116 and unresolved #7 stay open. See [plan](plans/600-gemini-nullable-root.md).


## Bounded Gemini union-root schemas (#602)

Explicit strict:false transport additionally accepts untyped anyOf/oneOf roots with 1..16 recursively validated branches and optional root-only $defs. Existing local-reference, expanded-depth<=16 and shared20,000-visit bounds apply across definitions and branch expansion; captured schemas remain unchanged on nonstream/native text streams. Root references, literal root null, malformed/dual unions, nested definitions and strict/tool/Anthropic combinations remain unsupported before credentials. This supersedes prior untyped-union-root rejection, not output validation, satisfiability, oneOf exclusivity (upstream treats it as anyOf), schema equivalence or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; pinned AI SDK strict:true native rejection is unchanged. Full #116 and unresolved #7 stay open. See [plan](plans/602-gemini-union-root.md).


## Bounded Gemini root local references (#604)

Explicit strict:false transport additionally accepts root $ref plus root-only $defs, without other reference siblings. Simple local names and all definitions (including unused ones), resolved targets, cycles, expanded depth<=16 and shared20,000-visit budget retain the existing recursive subset checks. Captured schemas remain unchanged on nonstream/native text streams; no URL fetching, inlining, output validation, satisfiability, equivalence or live-model certification. Resolved targets can use the existing scalar/object/array/nullable/union/null subset; literal root null remains unsupported. Malformed/dangling/external/escaped references, nested definitions, other siblings and strict/tool/Anthropic combinations fail before secrets. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; actual AI SDK strict:true native rejection remains. This supersedes only earlier root-reference exclusions; full #116 and unresolved #7 remain open. See [plan](plans/604-gemini-root-local-ref.md).


## Bounded Gemini literal null-root schemas (#606)

Explicit strict:false transport additionally accepts literal type:null roots with existing annotations and optional root-only definitions. All unused definitions, local-reference/cycle checks, expanded depth<=16, shared20,000-visit budget and wrong-type keyword restrictions remain enforced before credentials. Captured schemas pass unchanged on nonstream and native text streams. Null enums, malformed type arrays, nested definitions and strict/tool/Anthropic combinations remain unsupported; actual AI SDK strict:true rejection is unchanged. This supersedes earlier literal-root-null-only exclusions, not generated-output validation, forced-null output, satisfiability, equivalence or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged. Full #116 and unresolved #7 stay open. See [plan](plans/606-gemini-null-root.md).


## Bounded Gemini definition-local anchors (#608)

Explicit strict:false transport additionally accepts unique 1..64 ASCII $anchor names only on direct root-$defs entries and local #name references to those entries. Pointer and anchor references share canonical definition identity for cycle checks. All unused definitions, expanded depth<=16, shared20,000-visit and 128-definition bounds remain enforced; captured schemas pass unchanged on nonstream/native text streams. Root/nested anchors, anchors on reference nodes, $id, malformed/duplicate/dangling/external/escaped references and strict/tool/Anthropic combinations remain pre-secret failures. No URI fetching, generated-output validation, satisfiability, equivalence or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged. This supersedes only earlier anchor-only exclusions; full #116 and unresolved #7 remain open. See [plan](plans/608-gemini-definition-anchors.md).


## Bounded Gemini anchored definition aliases (#610)

Explicit strict:false transport additionally accepts $anchor on direct root-$defs entries containing $ref, enabling named local aliases through existing pointer/anchor resolution. Canonical mixed-alias cycle detection, all unused definitions and expanded depth<=16/shared20,000-visit/128-definition bounds remain enforced. Captured schemas pass unchanged on nonstream/native text streams. Arbitrary reference siblings, root/nested anchors, $id, remote/dangling/malformed references and strict/tool/Anthropic combinations remain pre-secret failures. This supersedes only reference-entry-anchor rejection, not generated-output validation, satisfiability, equivalence or live-provider certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; full #116 and unresolved #7 stay open. See [plan](plans/610-gemini-anchored-aliases.md).


## Bounded Gemini dotted definition keys (#614)

Explicit strict:false transport accepts literal ASCII dots after the initial letter/underscore in root-$defs keys and matching #/$defs/name references, retaining 1..64 characters. Direct pointers and named anchor aliases transport unchanged through both HTTP bases, actual OpenAI SDK sockets and native text streams. Dots are literal: no percent decoding, path normalization, JSON Pointer escaping or remote fetching. Canonical mixed cycles, unused definitions, depth16/shared20,000 visits/128 definitions, strict/tool/Anthropic pre-secret rejection and IAM/limits/accounting/persistence/privacy remain enforced. No generated-output validation, equivalence, live-model or operational certification. This supersedes only the earlier dotted-definition-key exclusion; full #116 and unresolved #7 remain open. See [plan](plans/614-gemini-dotted-definition-keys.md).


## Bounded Gemini root identity (#616)

Root-only canonical HTTPS $id metadata now survives immutable Gemini nonstream/native-stream transport with unchanged local-only references and resource/IAM/privacy boundaries. Actual OpenAI SDK sockets on both bases preserve captured schema identity. No network resolution, nested base changes, generated-output validation or live/operational certification. See [plan](plans/616-gemini-root-schema-id.md); full #116 and unresolved #7 remain open.


## Bounded Gemini root anchor metadata (#618)

Explicit strict:false Gemini schemas may carry root $anchor using the existing 1..64-character ASCII anchor grammar. Root anchors coexist with optional root $id and typed/nullable/union/local-reference roots; duplicate root/definition names reject before credentials. Named root references remain invalid recursive schemas; existing local root-$defs resolution is unchanged, with no fetching or nested-base changes. Immutable both-base HTTP, actual OpenAI SDK sockets and native captured streams retain the metadata. Nested non-definition anchors, malformed/dangling/cyclic refs, unused invalid definitions and strict/tool/Anthropic exclusions remain pre-secret failures. Depth16/shared20,000 visits/128 definitions and IAM/limits/accounting/persistence/privacy bounds remain. This supersedes earlier root-anchor exclusions only, not generated-output validation, equivalence or live/operational certification. Full #116 and unresolved #7 remain open. See [plan](plans/618-gemini-root-anchor.md).

## Canonical HTTP-date retry normalization (#620)

Existing upstream429/503 nonstream and pre-stream errors accept exact canonical IMF-fixdate hints in addition to bounded delta-seconds. Normalize once at rejection capture to nonnegative ceiling-rounded seconds using the local wall clock, with past dates yielding zero; preserve required persistence, IAM/limits/privacy and no-replay gates. No untrusted upstream Date-header adjustment, automatic retry, raw date forwarding or post-frame hint is added. Obsolete/noncanonical dates and complete error/RFC/#116 conformance remain open. See [contract](../contracts/openrouter-error-schema.md#canonical-http-date-retry-hints-620) and [plan](plans/620-http-date-retry.md).

## Asctime HTTP-date retry hints (#622)

Exact24-character asctime-date now joins canonical IMF-fixdate and numeric Retry-After on the existing observed429/503 nonstream/pre-stream paths. UTC is implicit; space-padded and zero-padded single digits both follow RFC9110 grammar. Strict calendar/weekday and year1601..9999 checks precede existing capture-time ceiling normalization. Both public bases/all four adapters and actual pinned SDK error headers are covered without automatic retries. No raw upstream date/body enters client error or operational records; required usage/audit and post-frame isolation remain. This supersedes only previous asctime exclusions; RFC850 two-digit years, leap seconds, broader error parity, full #116/#7 and deployment/live-provider certification remain open. See [plan](plans/622-asctime-retry.md).


## Bounded RFC850 retry capture (#624)

Exact RFC850 joins numeric, IMF-fixdate and asctime retry hints; full weekday/calendar validation and capture-clock rolling50-UTC-calendar-year resolution precede safe seconds on existing429/503 nonstream/pre-stream paths. Supported capture-clock UTC years are1601..9999 for RFC850. Noncanonical syntax/leap seconds and out-of-range dates remain rejected. Actual pinned OpenAI/OpenRouter/AI SDK socket tests disable retries; no automatic-backoff, live provider, full HTTP-date tolerance or complete #116 claim. Prior RFC850-only exclusions are superseded. See [plan](plans/624-rfc850-retry.md).


## Bounded Gemini escaped definition pointers (#626)

Explicit strict:false Gemini schema transport accepts ASCII slash/tilde after the initial letter/underscore in root-$defs keys (decoded length1..64), with exact RFC6901 ~1/~0 escapes in a single local pointer token. Resolution decodes once; literal a~1b and a/b stay distinct. Captured schemas transport unchanged through both bases, actual OpenAI SDK sockets and native text streams. Named anchors and escaped pointers share canonical cycle identity. All unused definitions, depth16/shared20,000 visits/128 definitions, IAM/limits/accounting/privacy and existing strict/tool/Anthropic exclusions remain enforced. Raw pointer path separators, malformed escapes, URI decoding, fetching and nested definitions remain unsupported. No generated-output validation, equivalence, live-provider or operational certification. This supersedes only prior slash/tilde-key and escaped-token exclusions; full #116 and unresolved #7 remain open. See [plan](plans/626-escaped-definition-pointers.md).


## Bounded Gemini numeric-leading definition names (#628)

Explicit strict:false Gemini schema transport additionally permits ASCII digits as the initial character of root-$defs keys and their single local pointer token. Names retain decoded length1..64 and existing subsequent character/escaping bounds. Object member names remain literal: 0 and 00 are distinct, never integer-normalized. Captured schemas pass unchanged through both chat bases, actual OpenAI SDK sockets and native text streams. Anchors still start with a letter/underscore. Canonical mixed cycles, unused definitions, depth16/shared20,000 visits/128 definitions, pre-secret strict/tool/Anthropic rejection, IAM/limits/accounting/privacy remain enforced. No URI decoding, fetching, arbitrary paths, output enforcement, live-provider or operational certification. This supersedes only the earlier initial-digit definition-name exclusion; full #116 and unresolved #7 remain open. See [plan](plans/628-numeric-definition-names.md).


## Codex operator OAuth first slice (#635)

The operator command adds isolated official-CLI device login, status and logout only. It does not register a subscription-backed inference provider, change OpenRouter/OpenAI-compatible APIs, or bypass IAM, limits, audit or usage. Success does not establish model entitlement or live acceptance. A separate app-server/Responses adapter and authenticated streaming/tool-call E2E remain pending. See the [operator guide](guides/codex-oauth.md), [contract](../contracts/codex-oauth.md), and [plan](plans/635-codex-device-oauth.md).


## Required common audit acknowledgement (#780)

Both `/v1/chat/completions` and `/api/v1/chat/completions` now reject malformed required SQL authentication-denial acknowledgements with503 before model, route, limits, usage or upstream work. Valid pg/PGlite identities preserve401. Existing native string codes and OpenRouter numeric codes plus `metadata.iamrouter_code` remain unchanged and private. This shared fail-closed control is covered in `test/gateway-audit-acknowledgement.test.ts`; it does not add model/provider support, retries, live-provider certification or a complete compatibility claim. See the [contract](../contracts/gateway-audit-acknowledgement.md).

## Durable reservation recovery metadata (#1016)

The opt-in reservation infrastructure retains the existing complete model/transport/final-provider IAM, audit, usage and no-response-start-replay controls. It does not activate owned routing or change OpenRouter chat/model request, completion or stream schemas. Authorized IAMRouter usage-history projections can additionally contain a fenced crash-recovery record with outcome unknown and latencyMs null; actual provider, numeric usage, estimated cost and provider-reported cost remain absent/unknown rather than fabricated. JSON/CSV/detail boundary regressions preserve these values and existing known-outcome records, alongside the full offline SDK/conformance suite and all six unchanged schema pins. This management accounting extension is not an OpenRouter billing response, provider invoice or claim of complete external-client compatibility. See [contract](../contracts/durable-reservations.md); full #116 and gateway composition THE-20 remain open.

## Administrative approved-registry discovery (#1026 / THE-40)

The authenticated configuration-management read variant `{ view: 'approved-registry' }` exposes only deployment-approved direct/OpenRouter registrations, credential reference IDs and verified model/final-provider mappings under current SSO, explicit configuration-read IAM and mandatory private audit. It makes no provider calls and does not change compatible `/v1/models` or `/api/v1/models`, client chat fields, provider adapters, routing, limits or usage. HTTP/PGlite conformance cases in `test/owned-configuration.test.ts` cover both direct and OpenRouter metadata, Deny/revocation, privacy and audit failure. This administrative boundary is separate from upstream OpenRouter live discovery and does not establish complete compatibility; full #116 remains open. See [contract](contracts/owned-route-configuration.md#approved-registry-discovery-1026--the-40).

## Bounded authenticated owned function composition (#1029 / THE-41)

The opt-in owned gateway now composes the existing function declarations, tool-call/result continuations and function SSE profile on both chat bases under explicit separate nonstream-function-v1/function-stream-v1 approval. Text authority does not widen. OpenRouter remains an ordinary registered transport with one administrator-approved model/final-provider slug per attempt; model/transport/final-provider IAM, real reservations, mandatory audit/per-attempt usage and cancellation match direct execution. Malformed or response-started execution never replays, and mandatory failure withholds final usage/DONE. Arguments remain opaque and tools execute on the client. Local HTTP and pinned OpenAI SDK stream fixtures are bounded conformance evidence; broader owned-routing AI SDK/OpenCode workflows, signed Gemini history, richer controls, live providers and full #116 remain uncertified. See [plan](plans/1029-owned-functions.md) and [contract](../contracts/owned-runtime-gateway.md#function-profiles-1029--the-41).

## Offline owned AI SDK baseline (#1032 / THE-46)

Actual pinned ai 7.0.153 with @openrouter/ai-sdk-provider 3.1.0 consumes the authenticated owned gateway over both local HTTP bases for explicitly approved text/function nonstream and streaming profiles. Deterministic direct OpenAI and singleton OpenRouter fixtures cover text delivery, client-side function execution and call/result continuations with separate authenticated admissions and per-request usage. Additional actual-client cases verify authentication, Default Deny, model/transport/final-provider Deny, quota and capability/expiry denial before contact, mandatory audit barriers, post-response expiry/malformed output without replay, cancellation retaining unknown usage and fresh continuation authorization. Client retries are disabled and client fetches are origin bounded; upstream responses are injected without network access. This is offline pinned-consumer evidence, not OpenCode certification, other providers/versions/options, installed PostgreSQL, distributed or live operational acceptance, nor complete #116. No runtime or default activation changes. See [plan](plans/1032-owned-ai-sdk.md).

## Isolated administrator-endpoint consumer (1053)

A provider-local offline adapter increment supplies admitted public HTTPS endpoint framing for explicit direct-provider plain-text nonstream bindings. It is not integrated into the active four-kind registry or gateway and does not expand externally supported OpenRouter compatibility. Source OpenRouter row6 is excluded from generic dispatch; final-provider enforcement must retain the existing bounded OpenRouter path. Full request admission, IAM, limits, mandatory audit/accounting and unknown usage remain required. Three source-derived representative facets, fake transport tests and a preserved68-row backlog do not establish45-row family parity, operational readiness or live credential validity. See [contract](../contracts/administrator-endpoint.md) and [plan](plans/1053-admitted-openai-endpoints.md).

## Offline Moondream input subsets (#1086 / THE-101)

The two exact historical source models use separately tagged text-only and one-inline-image DATA proposals with explicit native output/reasoning selectors. Synthetic tests must preserve all68 credential namespaces, reject malformed/remote URL/base64/role/history/wire/model/usage frames with zero fetch, and keep imageValidationEvidence not-validated even for canonical non-PNG bytes. No PNG/pixel/rendering/quality/provider-acceptance/cost or actual vision capability proof follows; public API/discovery/admission/IAM/invocation/accounting and full OpenRouter/provider/runtime parity are unchanged. See [plan](plans/1086-moondream-inputs.md) and [contract](../contracts/source-moondream-input.md).

## Source-bound embedding codecs (1057)

Provider-local pure embedding codecs add37-row source reconciliation and synthetic protocol validation only. They expose no external embeddings API, transport, registry route or real approval/accounting bridge, and do not expand current OpenRouter-compatible gateway support. OpenRouter embedding framing does not establish enforceable final-provider scope; such routes remain inactive/unready. Fixed model/dimension/count/index/finite-vector checks, unknown usage and unsupported richer facets remain explicit. See [contract](../contracts/source-embedding-protocol.md) and [plan](plans/1057-source-embedding-codecs.md).

## Parallel REST/MCP search fixture codec (#1071)

Pure bounded search/MCP fixture parsing is not an OpenRouter chat route, actual network stream or complete external-client compatibility. Source mode/session/URL metadata and data fingerprints never waive IAM, limits, health, approval, audit or usage safeguards; actual invoker/accounting/credential authority remain absent and safety-held. See [contract](../contracts/source-parallel-search-protocol.md); full THE55 remains active.


## Offline Cohere text subset (#1064 / THE-90)

The provider-local historical Cohere compatibility/v1 codec adds no public chat API, stream or tool support. Source literal/model framing and strict text/usage projections are synthetic offline conformance only; required model/transport/final-provider IAM, limits, audit, real accounting/cancellation and runtime admission remain separate held integration. Unsupported multimodal/tool/schema stripping is denied, missing usage stays unknown, and no current upstream or complete OpenRouter compatibility claim is made. See [contract](../contracts/source-cohere-text-protocol.md).

## Keenable search source codec (#1070)

This separate pure search codec is not an OpenRouter chat route or complete client compatibility. Explicit anonymous/keyed source metadata and unfetched results grant no capability, key assignment or IAM/limits/audit/usage exception; the real invoker and mandatory admission/accounting integration remain absent and safety-held. See [contract](../contracts/source-keenable-search-protocol.md); full THE55 remains incomplete.

## Offline Linkup result/answer subset (#1068 / THE-92)

The pure Linkup codec adds no public search/chat endpoint or gateway capability. Explicit requested mode selects native results versus sourced-answer data without switching based on metadata; source-disabled credential52/NULL selection and unknown answer final-provider scope remain non-executable. All links are unfetched data and usage/cost unknown; no IAM/admission/audit/accounting/cancellation/transport integration or complete compatibility is implied. See [contract](../contracts/source-linkup-search-protocol.md).

## Offline Speechify audio protocol (#1062 / THE-89)

A provider-local pure native JSON/base64 codec covers three historical Speechify model rows and explicit mp3/wav/ogg/aac envelopes with bounded structural parsing. It adds no public audio/chat endpoint or change to OpenRouter request/response/stream/tool paths. Conformance tests preserve exact source scope and unknown usage; actual model/transport/final-provider IAM, approval, limits, audit, cancellation and per-attempt accounting must be composed separately before invocation. No runtime bridge, credential selection, current upstream validity or full compatibility is established. See [contract](../contracts/speechify-audio-protocol.md).

## Offline Google inline audio subset (#1082 / THE-99)

The six exact historical REST audio source identities require explicit voice/rate/profile and strict single-candidate/audio-only framing. Synthetic tests must verify bounded canonical inline PCM-to-WAV and supplied WAV byte preservation, no guessed rate, malformed/ambiguous intent and resource denials, duplicate raw JSON, absent-versus-zero usage and zero fetch. These pure codecs do not establish native Live/current model validity, sound quality, billing, invocation, authority, public API/discovery or full OpenRouter/provider/runtime parity. See [plan](plans/1082-google-inline-audio.md) and [contract](../contracts/source-google-inline-audio.md).

## Decision source choice/noul codec (#1075)

Pure HALX/AISense wire/data parsing creates no OpenRouter chat or /decisions HTTP endpoint and claims no complete client compatibility. Source protocol metadata and judgment labels never bypass model/provider IAM, limits, audit or usage; mandatory actual admission/accounting integration remains absent/safety-held. See [contract](../contracts/source-decision-choice-noul.md); all remaining source decision/provider/media facets stay open.

## Source search JSON codecs (1060)

Provider-local source evidence and three pure search codecs do not expose an external search API, proxy result links, register endpoints or expand OpenRouter-compatible gateway support. Source engine/credential flags, fixed endpoint metadata and parser fingerprints never grant routing or satisfy held approval/accounting integration. Unknown usage, unmeasured billing, unsupported native/richer facets and the remaining family/media/decision backlog remain explicit. See [contract](../contracts/source-search-json-protocol.md) and [plan](plans/1060-source-search-codecs.md).

Result URLs require explicit nonempty HTTP(S) authority before URL parsing; authority-less and raw-backslash normalization or userinfo markers reject. Valid encoded path/query data remains unchanged and unfetched. This parser correction adds no route authorization, DNS/HTTP work or transport SSRF guarantee; the evidence helper and helper-only downstream code are unchanged.

## FreeLLMAPI migration limitation (#1040 / THE-55)

The offline preservation boundary retains all 68 credential identities and unsupported modalities/custom origins without activation. Its bounded opt-in Google nonstream text adapter reuses existing direct normalization behind the owned IAM/eligibility/reservation/audit/usage controls; it does not widen OpenRouter request/response, streaming, tool or external-client support. Source aliases remain unresolved and destination aliases are explicit administrator bindings. Direct nonstream cancellation/deadline now covers response-body parsing, with unknown usage and no replay after response start. [Source-derived synthetic conformance tests](../test/freellmapi-google-text.test.ts) and [inventory reconciliation](../test/freellmapi-migration.test.ts) are offline only; full FreeLLMAPI parity and complete OpenRouter compatibility remain open. See [contract](../contracts/freellmapi-migration.md).

## Offline Brave/SerpSearch GET subset (#1066 / THE-91)

Pure historical GET framing/parser coverage adds no external search/chat endpoint or compatible stream/tool changes. Source target/query/header metadata and result links never grant routing approval, credential selection or URL following; mandatory IAM/limits/audit/accounting/cancellation remain held integration. Synthetic conformance includes exact percentencoding and response bounds, generated-rank provenance, unknown usage and no fetch. Full provider/search/OpenRouter compatibility and live validity remain unestablished. See [contract](../contracts/source-search-get-protocol.md).

Result URLs require explicit nonempty HTTP(S) authority before URL parsing. Authority-less or raw-backslash normalization and userinfo markers reject; valid encoded path/query data remains unfetched and unchanged. This is display-data validation, not route authorization or a transport SSRF guarantee.

## Isolated NVIDIA function protocol (1055)

The provider-local NVIDIA single-function codec adds source-derived synthetic request/response validation only, with strict closed primitive-object schemas and caller parallel=true denial. It supplies no transport/active registry/gateway route, tool execution or real authority/accounting bridge; external OpenRouter compatibility does not expand. Native source declarations and proposed aliases/key bindings do not grant capability or establish live validity. Full tools/streams/richer schemas and other providers remain incomplete. See [contract](../contracts/nvidia-single-function.md) and [plan](plans/1055-nvidia-single-function.md).

## Kokoro source media codec (#1073)

This pure internal SpeechParams-shaped codec adds no OpenRouter/OpenAI HTTP speech route or complete client compatibility. Explicit source voice mapping and unfetched artifact data cannot waive destination IAM, limits, audit or usage safeguards; unknown usage and absent/safety-held invoker/bridge remain explicit. See [contract](../contracts/source-kokoro-media-protocol.md); broader WAV/voice/media/provider parity remains incomplete.

## Multipart transcription source codec (#1078)

This pure six-row upload/JSON-text normalization codec creates no OpenRouter/OpenAI audio HTTP route or complete client conformance. Fixed source metadata, copied binary/hash and no-auth OVH source behavior never waive IAM/approval/health/limits/audit/usage safeguards; actual transport/admission/accounting and richer formats remain absent or safety-held. See [contract](../contracts/source-multipart-transcription.md); no provider/key validity or full THE55 parity claim.

## Offline ElectronHub inline PNG subset (#1080 / THE-98)

The pure two-model codec preserves exact proposals and all9 image rows, serializes no invented PNG selection field, validates bounded noninterlaced RGB/RGBA PNG rasters, and rejects malformed or unsupported bytes with constant errors and zero fetch. Independent synthetic FFmpeg raster hashes establish only container/raster behavior. Usage, quality, provider validity and authority remain unknown; no public API, discovery, transport, admission/accounting or OpenRouter compatibility expansion is established. See [plan](plans/1080-electronhub-inline-png.md) and [contract](../contracts/source-electronhub-inline-png.md).

## Offline AI Horde text subset (#1084 / THE-100)

The pure source codec must preserve31 original models/30 literal identities plus the unresolved inactive row, exact68 credential namespaces and NULL key assignments. Explicit bounded text history, output minimum16 without flooring/defaulting, stop-array intent and strict supplied model/choice/finish/JSON/usage parsing must pass synthetic zero-fetch tests. This blocking historical proxy framing is not native streaming, anonymous permission, billed/free usage, worker identity, actual admission/invocation or complete OpenRouter/provider/runtime parity. See [plan](plans/1084-aihorde-text.md) and [contract](../contracts/source-aihorde-text.md).

The #1211 provider catalog checkbox workflow changes management discovery and model selection only. It uses the existing supported direct OpenAI-compatible account path, including NVIDIA NIM, and does not admit delegated OpenRouter or native/OAuth adapters. External IAM-filtered `/v1/models`, router-as-model chat, usage bounds and existing nonstream limitations are unchanged; this UI work does not certify additional OpenRouter request or streaming compatibility.

Management catalog discovery has an eight-request subset limit within the unchanged twelve-request discovery/Playground principal window. This reserves interactive management capacity and changes no external Bearer model-listing/chat admission, policy scope, billed-cost or usage semantics.

Router configuration capacity (#1228) is 1,024 candidates; the external chat wire contract, IAM, per-request attempt bounds, timeout, reservation and settlement controls remain unchanged. Synthetic authenticated regression cases cover execution beyond candidate 32 after eligibility filtering; this is not live-provider certification.
## Thousands-scale self-service model discovery (#1230)

The self-service catalogue supports 8,192 saved entries independently of per-request attempts. OpenAI-compatible `/v1/models` stays unpaged and includes every caller-eligible saved model/router without truncation. The 5,000-entry conformance case uses maximum-width identifiers, checks each returned ID and explicit account-provider Deny, and measures output bytes. Management pages and disabled automatic inventory do not grant inference permission. OpenRouter final-provider selection remains required before activation; account and final-provider IAM, usage, audit and limits are unchanged. This does not claim complete OpenRouter compatibility or remove other recorded gaps.

## Large catalogue review boundaries (#1230)

Maximum-width discovery uses a finite 4 MiB response envelope. Audit history preserves complete events and uses a 3 MiB event-page budget with a continuation probe inside a 4 MiB transport/client envelope; aggregate audit CSV downloads remain bounded at 8 MiB, while usage downloads retain 2 MiB. Tests cover 5,000 discovered models and three complete 8,192-candidate selection events across successive pages. Supported integer weights use a prefix-sum tree for full weighted ordering; authorization and reservation liability still cover every eligible candidate, and execution stays at at most 32 attempts. Public model listing remains complete and caller scoped.

New paged browser assets require the corresponding server. When downgrading, deploy matching assets/server and reload clients; query rejection closes access until compatible code is restored. Retain large configuration, audit and financial rows without truncation. Older validators cannot display larger selection evidence or operate larger bindings, so restoring a compatible build is the non-destructive recovery.

## Self-service execution eligibility (#1235)

Registered-model management reads distinguish classification provenance, live canonical chat endpoint compatibility, activation confirmation and model-level routing state through additive execution projections. Public compatible model discovery/count/filter and chat eligibility retain Phase 1 behavior, IAM, limits, audit and usage controls; input image capability does not enable image output endpoints, and enabled unknown/heuristic models retain chat compatibility. No non-chat endpoint or complete external-client parity is claimed. See [contract](../contracts/model-execution-eligibility.md).

## Optional self-service metadata reliability (#1233)

Optional classification schema/grant/query failures retain the existing cache/ID fallback without aborting authoritative management saves. This changes neither compatible request/response shapes nor executable endpoints, IAM, limits, audit or usage controls. The shared-metadata notice reflects the console role only; fallback can still differ from a separately configured gateway. Existing external-client and modality conformance remains required and no complete compatibility claim is added. See [contract](../contracts/self-service-models.md) and [plan](plans/1233-metadata-isolation.md).


## Retired OpenRouter execution (THE-267 / #1253)

Known OpenRouter destinations, including explicit custom origins, are unavailable before provider secrets, DNS/network or reservation. Local /v1 and /api/v1 client compatibility and unrelated approved generic providers remain. Stored accounts, flags, models, metadata, mappings, audit/usage and ordered router definitions remain readable without rewriting rows or migrations. Active catalog, discovery/final-provider lookup and hosted dispatch are retired; an old binary can restore connectivity and needs a separate guarded rollback decision. See [plan](plans/1253-retire-openrouter.md), [contract](../contracts/retired-provider-destinations.md) and [ADR 0018](adr/0018-retire-openrouter-execution.md). This supersedes older hosted-provider requirements, not local wire compatibility, and makes no production egress claim.
## Shared local streaming extraction (#1251)

THE-267's first code slice moves shared local payload/decoder, sequence and SSE primitives into provider-neutral modules. The existing OpenRouter module names are aliases to the same implementation, preserving exact `/v1` and `/api/v1` wire behavior and existing delegated support. Native consumers no longer import those legacy modules; their isolated regression execution denies OpenRouter/delegated module loading and provider fetch. This does not remove active OpenRouter support or certify total zero requests. See [plan](plans/1251-neutral-stream-primitives.md) and [contract](../contracts/provider-neutral-streams.md).

Historical retired-provider records support non-activating management edits without granting execution. Renaming an account, resubmitting its unchanged enabled flag/origin, or changing an existing model's display/timeout/bounds preserves runtime retirement; actual enabling, rotation, registration and destination rebinding remain blocked. The management panel's retired-provider explanation is localized inside its serialized mount function. The existing self-service all-retired route response remains unchanged pending a separate authorization-aware availability classification.

## Free-model routing verification (#1258 / THE-276)

The synthetic authenticated router-ID matrix exercises Playground and both local `/v1/chat/completions` and `/api/v1/chat/completions` boundaries with quota/cooldown skips, authorized alternate bindings, 429/strict direct-OpenAI 404 continuation, ambiguous 404 stop, IAM Deny, attempts, deadlines and reservation rejection. The disposable browser bridge now dispatches both prefixes to the gateway and no longer attempts retired OpenRouter registration. No production wire, provider, entitlement or accounting behavior changes. See [source evidence and verification limits](verification/1258-free-routing-verification.md).

## Item 1908: fallback walking, failed HTTP status and compact Jev judgment

Self-service compatible non-OpenAI HTTP 404 responses with complete empty/plain/unique-key JSON bodies and no forbidden usage/billing/content/auth/request/output/stream evidence now walk to the next approved candidate with `possiblyBilled: true` and unverified billing; direct-OpenAI strict `model_not_found` remains unchanged. Explicit hard quota/payment 429 bodies veto failover; transient pressure and pre-delivery 5xx/network/timeout continue. Failed attempt audit preserves observed numeric `httpStatus` 100–599 (including failed 200), while succeeded stays strictly numeric 200. Complete empty/whitespace or proven empty service-error 2xx responses without usage route through typed `nonAnswer` failover. Compact self-service Jev Choice sends concise labels and bounded 4-signal state with immutable local ID mapping; optional descriptor-only reply judgment defaults to preserving semantic 200 responses (`allowSemanticNonAnswerRetry=false`) and records bounded telemetry. These changes add no client request/response fields, provider endpoints or complete compatibility claim; IAM, limits, audit, usage, reservation and no-replay controls remain unchanged. See [plan](plans/item-1908-jev-fallback.md).

## Cache read/write token accounting (#1297 / THE-290 PR 2)

Reported normalized cache read/write categories now persist in the existing `usage_records.record` JSONB as optional nullable `cacheReadTokens`/`cacheWriteTokens` without double-counting prompt tokens or altering billing estimates, reservations or quotas. Legacy rows without these fields read as unknown (`null`), explicit `0` remains `0`, and management JSON/CSV, details, summaries and scoped traces surface coverage, hit rate and matched-row token fraction with unknown on zero denominators and separate duplicate attempts. Existing client request/response shapes, IAM, limits, audit and redaction are unchanged; no migration or complete compatibility claim is added. See [plan](plans/1297-cache-token-accounting.md) and [contract](../contracts/cache-token-accounting.md). PR 3 `THE-289` cache-warm affinity and PR 4 client-held opt-in session memory remain separate follow-ups.

## Cache-warm affinity (#1302 / THE-290 PR 3)

Owned self-service routes add a bounded process-local `cacheWarm` LRU (4,096 entries, five-minute sliding idle TTL refreshed only on completed successful reuse, true LRU) keyed by HMAC-SHA256 over tenant/principal/handle kind (`session` vs `google-cache`)/explicit opaque handle/account/origin/model/provider/credential revision with a per-instance random secret. Explicit validated body `session_id` (stripped locally before upstream serialization) or explicit `google_cache` reference handles activate it; absent/header-only handles do no writes and no prefix/body hashing is introduced. Optional `cacheWarm?: boolean` candidate/Jev evidence breaks only equal-priority/same-tier ties and never overrides priority, tier, Jev winner, explicit pin, IAM, health, quota, reservation or capability gates; disabled/cooldown/quota-exhausted-or-unknown/capability-mismatched candidates suppress it before ranking without refreshing TTL/LRU, and unsuccessful exits/failures/binding changes/Google cache delete/expired-scope pruning/eviction invalidate it using stored principal/name per handle kind. No raw handles, prompts, keys or responses are stored, logged, traced or audited, and no migration, reservation/quota/billing/pricing or retired `openrouter` behavior changes. See [plan](plans/1302-cache-warm-lru.md) and [contract](../contracts/cache-warm-affinity.md). PR 4 client-held opt-in session memory and complete external-client parity claims remain separate.

## Client-held opt-in Playground session memory (#1306 / THE-290 PR 4)

Playground adds a default-off browser-local memory option scoped by principal and origin: zero storage writes before opt-in, bounded `50`-conversation/`524,288`-byte replay-safe whitelist, safe malformed/oversized payload discard, immediate wipe on opt-out/delete/clear/sign-out, and no stored secrets, headers, tokens or provider blobs. It changes no client request/response schema, endpoint, IAM/limit/audit path, migration, billing/quota/reservation/pricing behavior or retired `openrouter` behavior; oversize context still rejects before model contact with zero hidden summarization. See [plan](plans/1306-playground-session-memory.md) and [contract](../contracts/playground-session-memory.md).

## Continuity, prefix cache gating and opt-in Google caching (#1288 / THE-290 PR 1)

Self-service direct candidate compatibility is pre-checked before routing selection using the shared direct-chat snapshot; incompatible signed/provider-specific history is skipped or rejected with `400` before secrets/contact, and one canonical original request is preserved per attempt. Deterministic static-first/dynamic-last body ordering preserves caller order, schema property order, exact OpenAI argument strings and signatures. OpenAI cache directives and Anthropic `cache_control` remain restricted to their verified transports and documented cache-capable model subsets; unsupported models and unverified OpenAI-compatible hosts do not receive them, while existing delegated OpenRouter behavior is unchanged. Explicit `google_cache` create/reference/delete is limited to the native Google dialect on pinned `generativelanguage.googleapis.com` with bounded TTL (60–3600 seconds, default 600), disjoint cached/dynamic slices, empty-prefix `400` before paid creation, owner-scoped `x-google-cache-handle` recovery header, scoped ownership and zero implicit or retry/failover cache creation/deletion. See [contract](../contracts/continuity-prefix-cache.md) and [plan](plans/1288-continuity-prefix-cache.md).


## Self-service Jev selection and fail-closed vision (#1298 / THE-289 PR 2)

This change adds no client request/response fields, model-discovery shapes, hosted OpenRouter transport or external-client claims. Self-service image requests now require fresh positive provider-declared chat image capability and reject unknown candidates with the existing unsupported `400` response, while Jev selection-only state remains internal to self-service Choice; existing OpenRouter compatibility, IAM, limits, audit, usage and no-replay controls are unchanged. See [contract](../contracts/self-service-models.md) and [plan](plans/1298-jev-selection-wiring-ui.md).

## Routing quality enforcement public error compatibility (#1308 / PR 2)

Default-off routing-quality enforcement adds no request fields, streaming changes, provider endpoints or external-client claims. When explicitly enabled and every otherwise eligible candidate is excluded only by reviewed quality evidence or quarantine, both `/v1/chat/completions` and `/api/v1/chat/completions` return fixed HTTP `403` `no_eligible_model` without model identifiers or criteria: IAMRouter format uses `error.code: "no_eligible_model"` and the OpenRouter-compatible format uses `error.code: 403` with `error.metadata.iamrouter_code: "no_eligible_model"` and `error_type: "permission_denied"`. IAM-only denials keep `403 forbidden`, limits keep `429`, and audit/usage/reservation controls remain unchanged. No `selectionOptions` or raw probability vector is added to durable client or trace contracts in PR 2. See [plan](../docs/plans/1308-routing-quality-enforcement.md).

## Reviewed routing exclusion veto and quality switch compatibility (#1320 / PR 3A activation)

The always-on explicit reviewed exclusion veto adds no request/response fields, streaming changes, provider endpoints, or external-client compatibility claims. With `IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED` omitted or false (default), the active default binding (`allam-2-7b` at `https://api.groq.com`, `/openai/v1`) is skipped before selection/reservation/send; when explicit veto alone leaves zero eligible candidates, both `/v1/chat/completions` and `/api/v1/chat/completions` return the existing fixed HTTP `403` `no_eligible_model` (`error.code: 403`, `metadata.iamrouter_code: "no_eligible_model"`, `error_type: "permission_denied"` in OpenRouter format) with no model IDs or criteria, while IAM-only denials remain `403 forbidden` and the same model ID on another origin or base path routes normally. The environment switch only controls the separate default-off `#1315` enforcement path; exact `"true"` enables it and invalid values stay disabled. No complete OpenRouter compatibility or external-client claim is added. See [plan](../docs/plans/1308-reviewed-routing-seeds.md).
