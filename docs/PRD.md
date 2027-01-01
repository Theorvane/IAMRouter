## Scoped inference guardrails (#1322 / THE-300 Lane C2)

A trusted installation may opt into [guardrail egress](../contracts/guardrail-egress.md) for owned chat and streams, self-service chat, Playground, model probes and the separate embedding executor. The shipped composition leaves it off. Enabling it requires an operator-supplied policy store, approved budget storage and current evidence for strict destinations. This change registers and applies no DDL.

Each destination must satisfy organization, principal, key, router and matching provider-account restrictions alongside existing IAM and limits. Missing monetary caps stay uncapped. UTC calendar budgets retain unsettled liabilities. Crossing 80% normally queues one alert after commit. Reaching the cap admits the last unit and signals `hard_stop`. Exceeding it returns 429 without a hold.

Strict zero data retention (ZDR) requires current administrator-reviewed evidence. NVIDIA, Ollama, Zhipu, Groq, Google and Mistral remain unverified by default. Unverified Jev, stored cache creation and references are unavailable under strict ZDR. Lane D owns Routing controls. Lane E owns the opt-in five-minute idle tie-break between equally ranked destinations, preserving a valid Jev winner. Neither UI nor affinity is activated here.

## Jev skip labeling and bounded selection diagnostics (#1317)

Contract reviews and server decisions remain unchanged: self-service `single-candidate` and `tool-continuation` skips are labeled with matching outcome and `jevFallbackReason` and contact no Jev loader, credential, DNS, or transport; tool continuation keeps precedence for one candidate. Optional non-secret `owned-selection` JSONB diagnostics (`jevCandidateCount`, `shortlistCount`, closed `jevFailureStage`, early validated `jevHttpStatus`) require no DDL and never store prompts, tokens, URLs, PII, error text or raw responses; malformed, out-of-range, unknown-stage or secret-bearing metadata is rejected by both stored validation and append projection. Playground prioritizes skip outcomes even on historical `jev-error` skip traces and shows neutral EN/KO skip messages instead of unavailable/no-choice text. No network, custody, health, retry, durable-reservation, threshold or default-off routing-quality flag change is introduced. See [plan](plans/1317-jev-skip-diagnostics.md) and [audit contract](../contracts/owned-routing-audit.md).

## Jev v3 compact JSON request state and selectionOptions audit (#1308 / PR 3B)

Compact self-service Jev now renders a JSON state with `"v":3` containing request facts (`task`, bounded `languages`, `needsImage`, `tools`, closed `contextDemand`/`outputDemand`) and bounded short-ID options (`A`..`H`, a single named header and aligned rows share the unchanged compact `350/400` token and `1200`-char caps) with `id`, `taskTier`, `speed`, `reliability`, `estimatedCost`, `vision` (verified provider or exact reviewed catalog capability; never inferred from names), `localRemaining`, `providerRemaining`, `room` and `warmth` closed buckets and explicit `unk` unknowns. Paid and free Google/Gemini candidates remain eligible when authorized. `owned-strategy.ts` budgets the actual serialized JSON per added option, keeps deterministic rank/account round-robin diversity, validated short-ID mapping, and deterministic fallback when fewer than two options fit. Code-side IAM, health, exclusions/vetoes, modality, language, limits, price restrictions and locked reservation/start rechecks remain authoritative; Jev thresholds stay `0.70 / 0.20`. Optional versioned `selectionOptions` audit JSON records actual sent ordered option IDs, aligned bucket snapshots and selected index or `null` with strict validation and no DDL, prompts, secrets, endpoints, balances or probability vectors; process-local v2 trace reads remain supported and v3 traces carry aligned option/candidate mappings stripped for self-scoped reads. Offline calibration covers Korean greeting/coding, mixed, vision, paid/free Google, missing/stale quota, low headroom, outages and shuffled order, recommending unchanged thresholds pending owner review of live and held-out evidence. See [plan](plans/1308-jev-selection-v3.md) and [audit contract](../contracts/owned-routing-audit.md).

## Opt-in embeddings (#1237 / THE-245)

Embeddings remain disabled by default. The first opt-in vertical supports only registered OpenAI accounts, text-embedding-3-small and 1536-dimensional float vectors through `/v1/embeddings` and the separate default-off `GET /v1/embeddings/models` catalog. The catalog returns only the fixed safe `embedding/default` alias metadata after proxy authentication, current model `llm:InvokeModel` and direct provider `llm:UseProvider` IAM for an enabled routed OpenAI binding (empty data with zero authorized bindings), uses `Cache-Control: no-store` on every success/error response including Node fallback, commits required `models-listed` audit with fail-closed 503, and never resolves secrets, contacts providers, reserves liability or writes usage. `embedding/default` is reserved unconditionally against chat aliases so public `GET /v1/models` remains strictly chat-only, runtime chat resolution rejects collisions, and chat routing refuses the alias without calling Jev or inference. Models alone activates separate embedding bindings; Routing alone edits their ordered compatible candidates, attempt/deadline and liability settings. There is no import UI, chat-catalog expansion or embedding Playground. Authentication, IAM, account quotas, mandatory durable budget reservations, usage and audit precede/guard contact. See [contract](../contracts/opt-in-embeddings.md) and [plan](plans/1237-opt-in-embeddings.md). No production enablement is included.

## Saved-model limit and bulk removal (#1225)

The Models page shows how many of the 1,024 places for saved models are used, before and after every action. A selection that does not fit is explained and not sent. The result of each action appears in the bar that stays in view, with the number of models that were changed and not changed, and unchanged models stay selected. Administrators can remove many saved models at once after a confirmation that names the routers using any of them; those models stay. After activation the page leads to Routing and says that a model can also be called directly. See the [plan](plans/1225-model-limit-bulk-remove.md).

## Accessible model table and bulk selection (#1222)

Models uses a flat semantic table with model, provider, account, enabled state and actions. Administrators select rows independently of persisted state, select all filter matches with a mixed-state checkbox, and inspect selected/matching/total counts before using existing bulk enable/disable actions. Hidden selections remain explicit. This supersedes provider grouping in the earlier #1217 presentation without changing its model activation or per-router ranking contract. See the [plan](plans/1222-model-table-bulk.md).

## Model activation and per-router ranking (#1217 / THE-228)

An administrator turns models on in Models, then ranks those models separately inside each router. Whether a model is used is set only in Models, and how requests are routed only in Routing & Fallback. Activated models appear under each router's ranking for the administrator to add; they are never ranked automatically. In priority mode the saved ranking is the real execution and fallback order. Other modes state how the order is used. Every eligible account loads its catalogue without using live-test capacity, and OpenRouter, Google, Cloudflare Workers AI, Ollama Cloud and SEA-LION accounts take part. When a provider has no usable list, model IDs can be entered by hand. Account problems are summarized once, with a short reason and a retry. This replaces the shared discovery quota, the flat checkbox list and the stage-number editor described in the #1211 sections. See the [plan](plans/1217-model-activation-and-router-ranking.md).

## Self-service registered models and callable routers (#1211 / THE-224)

Registration shows only eligible provider accounts and actionable localized reasons for excluded accounts and discovery failures. Existing compatible accounts remain usable after migration 021 without key rotation. See the [repair plan](plans/1211-self-service-registration-repair.md).

The Playground is a multi-turn chat in both management surfaces (#1218). An operator picks an active router or a single activated model, holds a conversation, and sees for every answer the serving provider and model, latency, reported token usage and the ordered attempts with plain-language reasons. Failed requests show the same attempts and a next step. Stop, retry, clear, a system prompt, opt-in sampling values and text attachments are included. Requests use the normal inference path and its IAM, limits, liability and audit. Conversations stay in browser memory by default; an explicit default-off opt-in can keep a bounded principal-and-origin-scoped browser-local copy that restores validated messages and is wiped on opt-out, delete/clear or sign-out. Streaming, image input and server-side stored transcripts are not included. See the [plan](plans/1218-playground-chat-rebuild.md) and the [opt-in memory note](plans/1306-playground-session-memory.md).

Slice 2 exposes registration, bounds, model lifecycle, independent router selection and ordered fallbacks in both management surfaces. Discovery requires explicit registration, dedicated router Save confirms persisted state, and live Playground shows actual output, selected target, attempt status/reasons and latency. Scoped proxy-token guidance and a copyable external chat example accompany the selected ID. Existing provider account custody and additional routing/Jev settings remain available. See [UI plan](plans/1211-model-router-ui.md); production deployment and real-provider verification follow review and rollout coordination.

Slice 1 adds explicit PostgreSQL registered models backed by encrypted provider accounts, bounded upstream discovery, atomic router-model Save, authorized external model discovery and live nonstream chat execution through the existing owned strategy coordinator. Administrators can configure cross-model routers without a source alias. The session-authenticated live Playground returns actual assistant output and sanitized fallback/latency/Jev telemetry. Per-model bounds, configured principal reservations, provider quotas and unverified billing records replace deployment-only destination provisioning only for this new self-service path. Existing attested and sourceAlias routes cannot downgrade. Slice 2 implements both management surfaces against the [API contract](../contracts/self-service-models.md); UI and production deployment are separate. See [plan](plans/1211-self-service-models-and-router-models.md) and [ADR 0017](adr/0017-self-service-execution-boundary.md).

## Built-in routers and custom routers (#1209 / THE-222)

Routing & Fallbacks starts with an inspectable Jev, Priority, Weighted and Latency catalog, including empty approved registries. Administrators create independent custom routers from these templates and approved model groups, edit names, stable model IDs, modes, Jev controls and fallback stages, and save or remove routers with one atomic Save. Missing approvals and Jev connections are explicit prerequisites; no preset grants runtime authority. See [plan](plans/1209-builtin-router-presets.md), [ADR](adr/0016-router-presets-as-templates.md) and [contract](../contracts/routing-settings.md).

## LXC 125 gateway composition (#1202 / THE-215)

An explicitly empty destination or provider-reference allowlist supports deny-only
startup (#1207). New registries expose the shared empty model catalog to authenticated
management and discovery while chat requests fail before provider dispatch. Operators
can configure Routing & Fallbacks in the UI before separately authorizing inference.
Installed schema, restricted-role validation and encrypted binding custody still apply.

An explicit trusted deployment factory composes the live PostgreSQL authorities and
DB-only runtime, shares its exact catalog with management, validates installed schema
history with a restricted inference role, and owns a separate pinned loopback listener.
FreeLLMAPI remains independent. The owner enters Jev credentials in the site UI;
startup never seeds them. Infra owns separately authorized deployment and rollback.
See [deployment contract](../contracts/lxc125-gateway-deployment.md) and
[plan](plans/1202-lxc125-gateway-composition.md). Production inventory, source provenance,
native authentication and actual service/ingress approval remain deployment gates.

## Live gateway authority adapters (#1201 / THE-215)

Opt-in PostgreSQL adapters provide approved per-principal snapshots, exact-destination
status collection with explicit TTL/lifecycle, and independent provider-billed settlement.
Missing, denied, stale, drifted or unavailable evidence withholds authority; estimates
never settle money. Actual source provisioning, approved writers, service composition
and deployment remain #1202. See [contract](../contracts/live-gateway-authorities.md)
and [plan](plans/1201-live-gateway-authority-adapters.md).

## Database-owned gateway composition (#1200 / THE-215)

An explicit `owned-database` process mode binds an encrypted PostgreSQL reservation
key, allowlisted provider credentials and the latest site-managed Jev configuration
to the existing owned gateway. It never writes saved credentials or starts management.
Live approval, health, settlement and ingress prerequisites remain explicit; this
first slice alone is not ready for LXC 125 cutover. See the
[contract and rollout audit](../contracts/live-gateway-database-bindings.md) and
[plan](plans/1200-live-gateway-database-bindings.md).

## Named routing settings (#1195 / THE-215)

Administrators can read current routing settings and unsaved approved defaults, then explicitly Save a complete configuration under the existing Write and Publish permissions. Save selects the validated revision atomically without changing deployment mode. Independent route aliases remain stable model IDs for discovery and inference. A shared runtime catalog allows Models to use the selected gateway's IAM and availability checks, and explicit legacy composition preserves disjoint existing models. Configured Jev Choice supports consent-aware bounded request state and default priority fallback on unavailable configuration. The standard settings screen exposes Jev/Custom selection, editable named model IDs, approved targets, stage ordering, fallback presets and one explicit Save. Models remains a public authorized catalog with editor links for authorized administrators; read-only viewers do not fetch private route settings. English/Korean and light/dark browser checks use synthetic fixtures, without claiming production activation. See [contract](../contracts/routing-settings.md) and [plan](plans/1195-named-routing-settings.md).

## Offline private launch preflight (#1146)

The separate opt-in custodied management executable (#1162) requires live actual-target lifecycle/DDL custody and exact019 structural validation before readiness and through serving. Missing/mismatched authority denies; restart revalidates and invalidates old process-local sessions. Existing defaults remain unchanged. Actual release, grants, first-human IAM, protected service/credential delivery, private TLS and distinct management recovery remain held. See [contract](../contracts/custodied-management.md) and [plan](plans/1162-custodied-management.md).

The #1150 single-host reference supervisor adds durable per-target admission for deploy/migrate/explicit019 rollback, detected-lock-loss ingress withdrawal and exact workload/DB-session fencing before replacement. #1152 requires a bounded exact administrator-owned HTTPS management origin and propagates it to the built-in factory. Delegated bypass denial relies on restricted daemon/service/configuration and DB capabilities, not an application flag. Production authority, multi-host operation and all prior activation holds remain unresolved; see [contract](../contracts/offline-supervision.md).

The supported isolated offline entrypoint pins an immutable runtime and complete SQL bundle, then requires exact already-applied canonical target history before private management launch. It performs no migrations and hands the validated read connection to the runtime. Historical raw launchers remain ungated. Rollback after019 requires a019-capable artifact and trusted correlation-disabled composition preserving history/audit. No approved production bootstrap or prior hold is resolved; see [contract](../contracts/offline-private-launch.md).

The #1148 validators retain transaction-held relation locks through zero-row SELECTs, allowing one reviewed column grant per owned/protected table plus separate history version/checksum reads. Granted column values and row counts remain visible. Supported deployment requires an operator-enforced shared fence covering preflight/service lifetime and all migration steps; the application does not enforce it. Direct raw launch is excluded from support. Production grant approval ownership, packaging/admission and fence enforcement remain unresolved.

## Offline NVIDIA GLM request preview (#1140)

An inactive pure text request preview covers the documented exact `z-ai/glm-5.3-flash` payload independently of PR1056's Nemotron codec. It grants no admission or health authority and supplies no runtime integration. Account, region, actual served model, source approval and held prerequisites remain unresolved. See [contract](../contracts/nvidia-glm-offline.md).

## Offline inactive import operation (#1124)

A local one-request operator executable wraps the existing protected inactive import
bootstrap with explicit reviewed verifier/connection inputs, a read-only exact `001..019`
migration history preflight and the same history re-verified inside every bootstrap
transaction. It preserves human binding, both permissions and inactive-only audit/apply/
rollback semantics. Adapter approval and operational deployment remain separate. See the
[operator contract](../contracts/protected-import-operator.md).

## Inactive Gemini 3.5 candidate (#1046 / THE-63)

The distinct item362 proposal supplies only a versioned inactive manifest and pure offline plain-text preview. It rejects deprecated sampling controls and final model turns without activating a provider or replacing historical source rows. Exact effective-model, account entitlement and comprehensive liability evidence remain blocked. See [plan](plans/1046-gemini35-offline-candidate.md) and [contract](../contracts/gemini35-offline-candidate.md).

## Inert FreeLLMAPI preservation and bounded Google text (#1040 / THE-55)

Preserve all 68 source credential identities and 785 model inventory rows as inactive sanitized metadata, including unsupported providers/modalities and six separate custom rows. An unused opt-in Google adapter binds one exact source model to an administrator-supplied destination alias/credential reference and supports only the reviewed nonstream string-text subset. Inventory reconciliation, source contract tests, operational approval and live acceptance are distinct. No activation, automatic alias/key migration, bootstrap or full-parity claim is introduced; see [plan](plans/1040-freellmapi-migration.md), [inventory report](freellmapi-migration.md) and [contract](../contracts/freellmapi-migration.md).

## Automatic routing health collection (#1019)

## Installed entry-point opt-in (#1037 / THE-53)

The supported gateway executable accepts explicit IAMROUTER_ROUTING_MODE=owned and a separate createOwnedGatewayPorts factory using the reviewed versioned approval/health, binding-key, secret and settlement interfaces. Legacy remains the default; invalid modes/bootstrap fail startup and missing/invalid/stale request evidence fails closed without legacy fallback. Both compatible chat bases retain full model/transport/final-provider IAM, Default Deny, real reservations, durable audit/accounting and no uncertain replay. Production-only local artifact verification uses installed disposable PostgreSQL, synthetic loopback providers, authenticated success, denial/evidence failure and clean shutdown; this does not certify production provisioning, container/platform digests, live providers, all client cases or complete OpenRouter compatibility. See [plan](plans/1037-installed-owned-gateway.md), [service guide](guides/service.md#explicit-owned-routing) and [contract](../contracts/gateway-service.md).


## Bounded owned text streaming (#1023 / THE-36)

The explicitly selected owned gateway additionally supports authenticated text SSE on both chat bases with a separately approved text-stream-v1 capability. Existing nonstream approvals grant no stream authority. Shared text adapters/framing and bounded HTTP delivery preserve cancellation, all model/transport/final-provider IAM, real admission/intent and per-attempt durable usage/audit. Final usage/DONE requires fresh active completion; partial output may already have escaped and failure never replays. Unknown usage and liability remain unknown/held. Tool continuations/function streams, richer controls, deployment provisioning and installed/operational acceptance remain THE-20 work. See [plan](plans/1023-owned-text-stream.md) and [contract](../contracts/owned-runtime-gateway.md).

An opt-in collector derives timestamped destination health from trusted passive telemetry and an optional non-inference status reader, with explicit administrator policy and no numeric production defaults. Missing/stale/insufficient evidence fails closed; timeout, cancellation and bounded backoff prevent optimistic restoration. Health grants no IAM, capability, quota, monetary or replay authority. Default gateways remain unchanged; provider-specific sources and THE-20 composition remain open. See [plan](plans/1019-automatic-health.md) and [contract](../contracts/automatic-routing-health.md).

## Durable owned-routing reservations (#1016 / THE-18)

An opt-in internal PostgreSQL service enforces explicitly provisioned principal request quotas in epoch-aligned UTC windows and single-currency monetary exposure across every candidate attempt. Administrator-attested ceilings must remain valid through the execution lease; absent policies/bounds deny. Unknown or possibly billed attempts retain liability across expiry and new windows until authoritative evidence establishes final charges. Estimates and provider-reported cost remain separate from settlement evidence. No production cap, gateway activation, billing collection or Jev call is introduced. See [plan](plans/1016-durable-reservations.md) and [contract](../contracts/durable-reservations.md).

## Opt-in owned-route configuration (#641 / THE-17)

Read-only approved-registry discovery (#1026 / THE-40, owner decision THE-38) exposes current trusted provider registrations, credential reference IDs and verified model/final-provider mappings through the existing authenticated configuration read API. Explicit read permission, current human identity and mandatory audit apply; empty installations are supported. No secrets are resolved, no live provider discovery occurs and no attestations are provisioned. The bounded administration UI uses these choices to create complete new immutable revisions with integer priorities, candidate omission and separate prompt-sharing consent while Jev stays disabled/research-only. Saving, publication and unknown runtime readiness remain distinct. Registry provisioning and in-place revision editing remain follow-ups. Bounded authenticated revision metadata navigation is available under THE-48 with the existing read permission and audit contract. See [discovery plan](plans/1026-approved-configuration-discovery.md) and [registration plan](plans/641-first-registration.md).

Authenticated active SSO humans with explicit configuration permissions can save complete versioned provider/owned-route drafts, read them and separately publish or roll back with revision/generation concurrency control. Credential references, administrator-approved origins and verified model/final-provider mappings are required; research Jev remains disabled/private by default. Explicit legacy import creates a draft only. Saved/published state does not imply runtime readiness, health, quota or gateway activation. UI and operational acceptance remain THE-18/19/20/21 work. See [plan](plans/641-owned-route-configuration.md) and [contract](contracts/owned-route-configuration.md).

## Explicit history CSV file saves (#642)

An opt-in caller-owned browser adapter starts a fixed-filename UTF-8 CSV download for one already-authorized usage/audit page, preserving server bytes. Dispose with the identity epoch; no automatic fetch, authority or public-entry activation. Download dispatch is not completion. See [plan](plans/642-csv-download.md) and [contract](../contracts/management-csv-download.md).

# IAMRouter Product Requirements

## Bounded authenticated owned gateway (#1021 / THE-33)

An explicitly selected owned PostgreSQL handler composes current proxy identity/IAM, persisted publication, versioned administrator runtime evidence, automatic health and real durable admission with existing fixed direct/OpenRouter adapters. Its first profile supports authenticated nonstream plain text on both compatible chat bases; unsupported richer controls, tools/images and streams deny before contact. Default listeners and legacy catalogs are not implicitly activated or converted. Model discovery lists authorized/capable/healthy aliases without request-quota or monetary reservation, even when actual invocation admission would fail.

The bounded request and approved routing scope have a private server-owned immutable binding. No caller destination, capability, origin or limit can grant execution. Every attempt requires fresh approved scope and committed fenced intent before secrets/contact, immutable usage handoff and mandatory audit; final success additionally requires a current active-completion proof. Uncertain/response-started execution never automatically replays and unresolved money remains held through expiry/restart. Production evidence/limits/keys/invoice provisioning, distributed/installed acceptance and full THE-20 tools/streams remain separate; see [plan](plans/1021-authenticated-owned-text.md) and [runtime contract](../contracts/owned-runtime-gateway.md).

## Owned provider routing direction (#7 / THE-10)

OpenRouter is a registered transport provider alongside direct providers; IAMRouter owns candidate selection and fallback. The default uses administrator priority with stable ID ties; optional strategies cannot widen IAM/capability/health/quota eligibility. The first opt-in core requires reservation infrastructure and retains existing accounting and replay barriers. Persisted configuration, gateway integration and provider/strategy UI remain separate prerequisites; existing public gateways are not switched. Sanhouse Jev is disabled by default and research-only, with separate explicit prompt sharing and deterministic failure fallback. See [plan](plans/7-owned-provider-routing.md), [contract](contracts/owned-provider-routing.md), and [ADR 0009](adr/0009-owned-provider-routing.md), which supersede older route-kind restrictions for the new contract.

## Reviewed model response source checkpoint (#543)

Reconcile only the model-response structural pin to reviewed version4 after seven redundant nullable:true markers disappear from the official source. Retain explicit null type arrays and all runtime restrictions. Source/version/provenance tracking must reject stale pins even when an older projection happens to match current structure. Other five pins and all product runtime behavior remain unchanged. See [plan](plans/543-model-response-drift.md) and [contract](../contracts/model-response-schema.md#reviewed-version4-checkpoint-543).


## Unknown nonstream fingerprints on both bases (#542)

Both /v1 and /api/v1 represent unavailable system_fingerprint as null for normalized nonstream chat completions, allowing the official OpenRouter SDK to consume text and function/result workflows without a fabricated backend identity. Preserve supplied exact strings/null, all other metadata and required IAM/limits/audit/usage. This intentionally changes legacy property presence. See [plan](plans/542-legacy-fingerprints.md) and [contract](../contracts/compatible-completion-fingerprints.md#both-base-unknown-fingerprint-projection-542).


## Compatible nonstream usage on both bases (#540)

Both /v1 and /api/v1 omit incomplete numeric usage from normalized chat completions so compatible clients can consume the response without fabricated totals or zero counters. Preserve complete aggregates/details and all partial data in existing protected usage history. This intentionally changes legacy sparse usage output; fingerprint/error behavior and streaming stay unchanged. See [plan](plans/540-legacy-usage.md) and [contract](../contracts/compatible-completion-usage.md#both-base-numeric-usage-omission-540).


## OpenRouter AI SDK application workflows (#538)

Support the measured OpenRouter-maintained AI SDK chat provider with custom gateway URL and proxy token for text and streamed client function/result loops across both bases and delegated/direct routes. Accept a redundant tool-result name only when it exactly matches its pending call, then remove it before transport. Preserve per-request fresh IAM, limits, audit/usage and safe cancellation. See [plan](plans/538-ai-sdk-workflows.md), [contract](../contracts/ai-sdk-client-workflows.md) and [reproduction](ai-sdk-conformance.md).


## Reported Anthropic response tiers (#536)

Preserve an actually reported native usage.service_tier as compatible response service_tier on both bases for nonstream/text/refusal/function responses. Retain exact strings, null and omission without inferring a served tier from a request preference. Streaming updates retain the prior value when omitted, replace it on explicit null, and expose the latest report only after required audit/usage. Tier-only reports retain metadata without inventing token usage or cost. See [plan](plans/536-anthropic-served-tiers.md) and [contract](../contracts/service-tier-requests.md#reported-anthropic-response-tiers-536).


## Direct Anthropic capacity preferences (#534)

Support normalized service_tier auto/default for direct Anthropic, mapping to native auto/standard_only through existing nonstream/text/refusal/function streams. Preserve omission, current model/provider IAM, limits, required audit/accounting and private errors. Do not turn preferences into served-tier metadata, billing or capability guarantees. See [plan](plans/534-anthropic-service-tiers.md) and [contract](../contracts/service-tier-requests.md#direct-anthropic-capacity-mapping-534).


## Delegated request cache TTL12h (#532)

Accept explicit request-level12h for delegated OpenRouter alongside the existing30m subset. Preserve both SDK transports, supported streaming modes, current permissions/limits/audit/usage and independent text-boundary controls. Direct OpenAI retains root30m until its Chat Completions contract supports expansion; other native providers still reject options before secrets. See [plan](plans/532-delegated-cache-ttl.md) and [contract](../contracts/prompt-cache-options.md#delegated-request-ttl12h-532).


## Explicit text cache boundary lifetimes (#530)

Accept optional 30m/12h TTL on existing explicit text breakpoints for managed OpenAI/delegated OpenRouter across both client bases and nonstream/stream outputs. Preserve exact histories, shared controls and absence/null without injecting defaults or inferring cache usage, cost or retention guarantees. The pinned OpenRouter SDK drops TTL before sending; raw HTTP and the installed OpenAI SDK preserve it. See [plan](plans/530-breakpoint-ttl.md) and [contract](../contracts/prompt-cache-breakpoints.md#optional-text-breakpoint-ttl-530).


## User model source conformance (#528)

Monitor the separate user model operation with a sixth official source pin: its four complete query objects, explicit bearer security, HTTP 200 JSON root and list/array/item definitions. Detect selected structural and authentication-contract drift without changing proxy IAM, supported runtime values or upstream preference behavior. This does not close full compatibility #116 or Jev #7. See [plan](plans/528-user-model-schema.md) and [contract](../contracts/user-model-schema.md).

## Reviewed schema checkpoint (#526)

Track the optional source breakpoint TTL field and reviewed nullable-marker changes with request/query/model-response pins v33/v5/v3. Retain previous selections, runtime restrictions and count/single pins unchanged. Source equality does not enable new runtime parameters or certify complete compatibility. See [plan](plans/526-reviewed-source-drift.md).

## Proxy user model list (#524)

Expose OpenRouter models.listForUser through /api/v1/models/user using the proxy principal's current model/final-provider IAM. Default to text, retain bounded output/sort/paging and fixed user-path continuations with fresh authorization and mandatory private audit per page. This local scope does not import upstream account preferences or privacy/region settings. Typed SDK rows still require published rich metadata. See [plan](plans/524-user-model-discovery.md) and [contract](../contracts/user-model-discovery.md).

## OpenAI SDK exact model retrieval (#522)

Support models.retrieve(id) on both existing API bases with a bare model matching the exact authorized published alias's listing projection, including basic aliases. Preserve current model/provider IAM, whole-catalog capture, required private model-read audit and no-store. The compatible count collection path retains precedence; encoded single-parameter/local syntax restrictions are explicit. OpenRouter singular lookup remains wrapped and rich-only. See [plan](plans/522-openai-model-retrieval.md) and [contract](../contracts/openai-model-retrieval.md).

Status: Dual routing direction, routing controls, fallback boundary, provider-level authorization, and first adapters are agreed; audit and operational settings remain open. Updated 2026-09-27.

## 1. Problem and goal

LLM subscriptions and API keys spread across teams make it difficult to revoke access, control models, attribute cost, and audit use. IAMRouter will expose approved models through one internal API and answer **who used which model, through which route, under which permission, and how much**. It can add IAM and audit controls in front of an existing OpenRouter account or route directly to registered model providers.

Success means unauthorized principals cannot obtain provider credentials or invoke models; administrators can inspect permissions and usage by principal, role, and model; and auditors can trace permission changes and denied calls.

## Single model source conformance (#515)

The conformance harness monitors the single lookup operation, path parameters and ModelResponse/Model structures through a fifth official source pin, alongside existing metadata definition coverage. This detects selected structural drift without changing runtime lookup permissions or claiming complete compatibility. See [plan](plans/515-single-model-schema.md) and [contract](../contracts/single-model-schema.md).

## Private model discovery caching (#518)

All recognized model discovery paths now require Cache-Control: no-store, including listing/count/lookup success, errors and Node fallback. Every page still reevaluates current IAM and required audit. Headers cannot invalidate previously stored copies or guarantee external proxy compliance. See [plan](plans/518-discovery-no-store.md) and [contract](../contracts/model-discovery-cache.md).

## Compatible single model lookup (#514)

Expose GET /api/v1/model/{author}/{slug} for exact published rich model aliases through the installed OpenRouter SDK. Apply the same current model/final-provider IAM, complete catalog validation and required private audit as listing. Hide inaccessible/unknown models behind404, fail safely on unavailable required metadata and retain no-store responses. Do not resolve metadata aliases into routing authority. See [plan](plans/514-single-model-discovery.md) and [contract](../contracts/single-model-discovery.md).

## Compatible advertised price ranges (#512)

Compatible model discovery accepts inclusive input/output minimum/maximum base-price filters in USD per million tokens. Apply exact decimal comparison to trusted per-token metadata, excluding unknown prices and retaining current IAM, audit, filters and paging. This does not estimate a bill or refresh prices. See [plan](plans/512-model-price-ranges.md) and [contract](../contracts/model-price-ranges.md).

## 2. Users

| User | Primary task |
| --- | --- |
| Platform administrator | Register provider subscriptions, model mappings, and secret references; manage policies and limits |
| Developer | Call authorized models through one internal endpoint |
| Service account | Let an internal application call authorized models without a human session |
| Team administrator | Inspect team users and usage; delegated administration scope remains undecided |
| Auditor | Review and export configuration changes, denials, credential events, and usage history |

## 3. Initial release scope

1. **Catalog and routes:** Register an OpenRouter upstream and direct OpenAI, Anthropic, and Google Gemini upstreams, their secret references, approved model aliases and routes, and versioned price information. Never redisplay a raw upstream credential in the UI.
2. **Identity:** Distinguish human users from service accounts. Human users sign in through company SSO; issue and revoke service-account credentials. Proxy tokens use an opaque versioned format with a random lookup ID and secret, a stored digest, selectable finite expiry or an explicit never-expires mode, and immediate revocation. A trusted internal management coordinator evaluates `iam:Manage` on the token owner's `principal:<id>` or self-scoped `token:ManageSelf` before issue or revoke. OIDC, pre-registered issuer/subject bindings, API-specific SSO JWT access tokens and owner-specific lifetime caps are selected; the internal RFC 9068 verifier uses registered RS256 public keys, one-hour lifetime/age, 60-second tolerance and required auth_time; public HTTP issue/revoke factories now authenticate before body validation and apply no-store responses with mandatory anonymous authentication audit.
3. **Authorization:** Attach policies to principals and roles. Evaluate principal, action, resource, and supported conditions on every request. Deny by default and give explicit Deny precedence. A PostgreSQL reader can load a principal's direct and inherited policy snapshot from one consistent SQL statement; an internal policy simulator can evaluate a current persisted principal/action/resource and return only the decision and policy versions. Simulation checks IAM only and does not grant execution; public simulator authentication, reader visibility, and access audit remain undecided. Policy-management writes remain separate work.
4. **Gateway and routing:** Provide the core OpenAI-compatible `POST /v1/chat/completions` and `GET /v1/models` shapes. A delegated route sends an authorized request to OpenRouter; a managed route has IAMRouter choose among registered direct OpenAI, Anthropic, and Google Gemini adapters. Both use the same proxy-token, policy, limit, and audit path. The routing controls resemble OpenRouter's: administrator-approved provider allowlists and order, price/latency/throughput preferences, health-aware selection, optional Jev-assisted selection, and bounded fallback. Jev may recommend only a destination that passed all IAMRouter eligibility checks. Fallback may try another authorized candidate of the same route kind; it cannot silently switch between delegated and managed routes. Reject unsupported fields and routing overrides clearly. Delegated text streaming is implemented; direct-provider, tool and complete external-client streaming remain required release work.
5. **Usage:** Record request ID, principal, credential ID, requested alias, route kind, upstream, actual model and provider when known, timestamp, status, latency, input and output tokens, estimated cost, and upstream-reported cost separately. Represent unavailable token usage as unknown.
6. **Audit:** Record authentication and credential events; policy, role, model, and provider changes; access decisions; and credential revocation. Include actor, target, time, outcome, and request ID. Make prompt and response retention configurable for company audit needs. Default behavior, configuration scope, retention, and reader permissions remain undecided.
7. **Review:** Filter usage and audit events by time, principal, and model, and export CSV. Ordinary users see only their own usage.

## 4. Authorization semantics

The initial resource formats include `model:<alias>` and `provider:<inference-provider-id>`. The starting action set is `llm:InvokeModel`, `llm:UseProvider`, `llm:ListModels`, `usage:ReadSelf`, `usage:ReadAll`, `audit:Read`, `iam:Manage`, and `catalog:Manage`. For usage history, `usage:ReadSelf` applies to the authenticated `principal:<id>` resource; specifying `principal_id` requires `usage:ReadAll` on that target resource, even when it names the caller. A candidate is eligible only when the principal may invoke its model and use its inference provider. A policy contains statements with `Allow` or `Deny`. Any matching Deny rejects that candidate; absent a matching Allow on either resource, that candidate is also denied. Evaluated candidates are immutable copies of known route fields, so later in-process source updates cannot change the request’s evaluated destination scope during asynchronous selection, mapping, or fallback. Roles reuse policies across principals. This is not an implementation of the full AWS IAM policy language.

For example, an `analyst` role may allow `model:approved-*`, while a policy attached directly to one principal denies `model:approved-expensive`. Internal denial details may identify the matching policy, but must not expose secrets.

## 5. Main flow

1. An administrator registers OpenRouter or direct provider upstreams, credential references, model aliases, approved routes, and prices.
2. The administrator creates policies and roles and attaches them to human users or service accounts.
3. A principal requests a model alias through the internal API. The gateway authenticates, resolves approved route candidates, evaluates policy, checks limits, and calls OpenRouter or a direct provider according to the selected route.
4. The gateway normalizes usage and records audit events. If content auditing is enabled for this request, it stores prompts and responses separately under the content-audit policy.
5. Authorized readers inspect usage, denials, and permission changes.

The current implementation has an HTTP slice for non-streaming text chat and delegated text streaming (`model`, string-content `messages`, optional `max_tokens`/`max_completion_tokens`, optional `stop`, optional `top_p`, optional `temperature`, and optional `n=1`) and an OpenAI-compatible `GET /v1/models` list of IAM-visible published aliases. Additional supported chat fields are documented below; unsupported fields fail validation, and the release-level supported-field list remains an open decision. Direct OpenAI, Anthropic, and Gemini adapters and a bounded OpenRouter chat adapter cover the chat subset through secret references. A managed route can omit Jev and select the first IAM-eligible direct candidate in administrator order, recording an ordered decision; price, latency, and throughput ranking remain open. The HTTP gateway dispatches a trusted delegated route through IAM filtering, a verified provider-slug mapping port, a limit check, attributed audit, and the OpenRouter adapter. An identity adapter resolves direct and role policy attachments from a trusted snapshot before the HTTP boundary evaluates model and provider permissions. A PostgreSQL-backed proxy-token primitive issues, verifies, and revokes opaque tokens with atomic nonsecret lifecycle events. A trusted internal coordinator checks `iam:Manage`, target ownership, and required decision audit before using that primitive; a PostgreSQL internal factory now composes it with credential storage and persists sanitized allow/deny decisions. An allowed decision does not certify a completed mutation; atomic credential lifecycle events record completion. An internal PostgreSQL service reloads the authenticated actor’s persisted direct and role policies for every token-management operation, so changes affect the next operation without caller-maintained snapshots. Actor IDs must come from trusted prior authentication; the separate configured public SSO management factories now provide actor authentication and issue/revoke HTTP operations; owned runtime activation remains separate. Concurrent policy changes after the snapshot read are not revalidated. Authenticated request and attempt audit events carry nonsecret principal, credential, and policy-version identifiers; unauthenticated failures remain anonymous. A PostgreSQL adapter can append allowlisted gateway and route audit metadata; retention, tamper-resistant export, and exactly-once delivery remain open. The gateway hands one normalized usage record per upstream attempt to an injected ledger port, including possibly billed failures and managed fallback attempts. A PostgreSQL adapter implements idempotent append for that port and is tested against embedded PostgreSQL. A failed handoff does not replay inference. A node-postgres connection factory provides query, dedicated-transaction, and shutdown ports. Deployment startup, recovery, pricing, and reconciliation are still missing. An authenticated `GET /v1/usage` extension supports IAM-scoped self and specified-principal history with bounded pagination validated against deterministic descending occurrence-time/UTF-8 attempt-ID order, exact model-alias filters, and occurrence-time ranges; A bounded CSV page format is available with explicit continuation headers; full-history export jobs and aggregates remain open. A PostgreSQL read adapter now supplies the injected published-model and active-route ports; catalog publication writes remain missing. A PostgreSQL resolver supplies exact model/provider OpenRouter slugs from enabled, administrator-verified mappings; mapping management and operational verification remain separate work. A dual-route handler and unbound server factory now compose both stored direct registrations and the fixed-host OpenRouter adapter with that resolver, sharing authentication, IAM, limits, audit, and usage on one socket. Unbound factories leave migrations and listening/database lifetime to callers. A dual-route owned runtime now loads and applies the complete migration bundle, opens a trusted connection, composes both route kinds, listens on an explicit host/port, and closes HTTP before DB; its lifecycle is shared with the existing direct runtime. A PostgreSQL composition function connects credentials, IAM, catalog, audit, and usage to the HTTP boundary. A Node server factory can expose that composition over HTTP without automatically listening. A migration-gated factory now verifies and applies trusted schema sources before loading registrations and returning an unbound server. A bundled-source loader and convenience factory supply the complete manifest automatically, rejecting missing or unexpected SQL entries before database activity. Deployment code ships the SQL files, owns listening and shutdown, and serializes migrators. A PostgreSQL reader supplies enabled direct-provider registration snapshots containing secret references and validated output limits. An asynchronous handler/server factory can load these snapshots and construct the direct invoker automatically; custom-invocation factories remain available. Live configuration reload and registration-management writes remain missing. A runtime function now loads bundled sources, opens an owned connection through a trusted port, verifies schema, starts HTTP on an explicit host/port, and closes HTTP before the database. CLI/environment configuration, process signals, TLS deployment, shutdown deadlines, limits, secret resolution, and upstream wiring remain deployment work.

A PostgreSQL audit reader returns bounded, sanitized metadata history for one principal. The authenticated `GET /v1/audit` boundary requires `audit:Read` on `principal:<target-id>` even for the caller's own events, supports exact model-alias and occurrence-time range filters, validates the entire page, and records metadata for successful, denied, and unavailable reads. Authorized audit pages can also be downloaded as bounded CSV with explicit continuation headers; full-history/tamper-resistant export jobs remain open. Anonymous and organization-wide audit searches remain open.

## 6. Nonfunctional requirements

- Keep production provider keys in a secret manager; keep only references in the application database. Retrieve secrets only for authorized calls. The owner-approved #1160 exception permits isolated opt-in authenticated provider ciphertext storage with wrapping keys outside PostgreSQL through trusted bootstrap. Inference activation remains disabled pending independent authorization and production key-custody decisions; see [contract](../contracts/encrypted-provider-storage.md).
- Include least privilege, credential rotation and immediate revocation, TLS, encryption at rest, and operator access control in release validation.
- Support export of audit events to tamper-resistant storage. A database row alone does not establish tamper resistance. Protect retained content under separate access and retention rules.
- Identify duplicate requests and disclose possible double billing on provider retries.
- Separate dashboard-reading permissions from model-invocation permissions.
- Support both AWS and on-premises deployment without making AWS IAM a runtime dependency.
- Apply PostgreSQL schema files in version order and verify historical checksums before database-backed adapters start. Production connection and rollout orchestration remain separate work.
- Implement the service and management UI in TypeScript, following [the coding rules](coding.md).

## 7. Out of scope and open decisions

Unrestricted cross-mode fallback, credit resale, every provider-specific API parameter, and multitenancy are outside the initial release. Price-aware managed routing across registered direct providers and an OpenRouter-delegated route are **in scope**. Optional content auditing is **in scope**.

| Decision | Current position |
| --- | --- |
| IAM integration | Internal IAM-style policy engine; no direct AWS IAM integration |
| First users | Internal developers and service accounts |
| First upstreams | OpenRouter plus direct OpenAI, Anthropic, and Google Gemini adapters |
| Managed route selection | OpenRouter-like health and price-aware selection with configurable order, price/latency/throughput preferences, and same-kind fallback. For Jev-assisted direct routes, only explicitly classified failures before any upstream response can retry through the previously authorized candidates once each. Current direct adapters stop after an HTTP 429/5xx response and may retry a pre-response timeout. Exact scoring and budget reservation remain open. |
| Jev-assisted managed selection | Optional TypeSafe Jev decision over already eligible direct candidates; IAMRouter validates the choice and makes the provider call. The authorized fallback policy is confirmed; the TypeSafe integration target and prompt-disclosure default remain provisional in [the routing contract](routing.md). |
| Delegated IAM | Require permission for the model and every eligible final inference provider; restrict OpenRouter to the authorized provider set before sending |
| Fallback boundary | Within delegated routes or within managed routes, never silently between the two kinds |
| Human sign-in | OIDC company SSO; pre-registered issuer/subject binding reader; API-specific RFC 9068 verifier and internal management composition; separate Fetch/Node issue/revoke HTTP factories; opt-in owned management runtime available; ingress configuration pending |
| Deployment | AWS and on-premises support; release order TBD |
| Content audit | Configurable; default, scope, retention, and readers TBD |
| Streaming and monthly limits | Streaming required for external-client compatibility; failure/accounting contracts and monthly limits remain to specify |

## 8. Release gate

The scenarios in [acceptance.md](acceptance.md) must pass, including unauthorized-call rejection, Deny precedence, non-disclosure of credentials, failure auditing, usage attribution, and isolation of each principal's view.

## Compatible model counts (#506)

GET /api/v1/models/count returns a no-store data.count envelope containing only enabled aliases authorized for both model and final provider. Accept output_modalities as `text` or standalone `all` with a text default; missing/empty metadata cannot establish a match and unknown metadata cannot establish text output. All query, authentication, whole-catalog validation and mandatory private audit gates apply. Count aliases once without inference, credentials, limits or accounting. A distinct models-counted event persists only visible count/attribution through audit storage/history. Existing list defaults remain unchanged, and source pins do not yet track this separate endpoint. See [plan](plans/506-model-count.md) and [contract](../contracts/model-count.md).

## Model count source drift (#508)

The compatibility harness tracks official count query and HTTP200 response structures using a separate fourth pin. Offline integrity and explicit live checks validate all pins before one bounded credential-free download; valid count drift is independent and malformed data withholds success. Existing runtime IAM/audit/API behavior and previous three pins remain unchanged. This detects selected source changes rather than certifying instance or full client compatibility. See [plan](plans/508-model-count-schema.md) and [contract](../contracts/model-count-schema.md).

## References

- [AWS IAM default denial and explicit Deny](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html)
- [OpenRouter's unified API format](https://openrouter.ai/docs/quickstart)
- [AWS Secrets Manager's credential storage and rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/intro.html)

## Chat input encoding

Chat JSON must be well-formed UTF-8; reject malformed or incomplete byte sequences before routing and inference. Preserve valid Unicode across request chunks. See [encoding contract](../contracts/chat-utf8.md).

## Direct usage availability

Preserve partial direct-provider token counts and distinguish invalid supplied counters from missing ones without retaining their raw values. See [usage availability contract](../contracts/direct-usage-availability.md).

## Delegated usage availability

Preserve partial and invalid recognized token reporting from OpenRouter using the same sanitized projection as direct routes. Billing reconciliation remains separate. See [contract](../contracts/delegated-usage-availability.md).

## Direct timeout configuration validation

Validate and capture direct-provider attempt timeouts before resolving secrets, rejecting invalid durations through the existing non-retryable, non-billable failure contract. See [contract](../contracts/direct-timeout-validation.md).

## Delegated timeout snapshot

OpenRouter attempts use the timeout value validated before credential lookup, retaining it across asynchronous configuration changes. Subsequent calls validate the current setting. See [contract](../contracts/openrouter-timeout-snapshot.md).

## Provider usage container validation

Distinguish malformed usage containers from absent reporting across all four adapters without storing their raw values. Preserve successful completion outcomes and existing ledger statuses. See [contract](../contracts/provider-usage-containers.md).

## Chat JSON media type

Require the exact case-insensitive application/json type, preserving existing parameter handling. Unsupported prefix lookalikes fail through existing request denial before downstream work. See [contract](../contracts/chat-media-type.md).

## Agreed SSO management foundation

Company SSO uses OIDC. The first management API authenticates SSO human users only; services remain proxy users. New proxy-token lifetime caps are 30 days for human owners and 90 days for service owners. Callers may also select the explicit literal `"never"` lifetime (valid until manually revoked, requiring an explicit second confirmation warning) for both `iam:Manage` and self-scoped `token:ManageSelf`, preserving explicit Deny precedence and audited `lifetime_mode` on both Allow and Deny issuance decisions. Zero is not a permanent sentinel and there is no mandatory free-text reason. Administrator-pre-registered issuer/subject bindings and API-specific SSO JWT access tokens were confirmed on 2026-10-11; the internal RFC 9068 verifier and token-management composition are delivered under #488, with separate public HTTP factories delivered under #492. Existing IAM and mandatory decision audit apply. See [planning contract](../contracts/sso-management-foundation.md) and [plan](plans/105-sso-management-foundation.md).

## Internal proxy-token lifetime enforcement

New issuance through the internal PostgreSQL management service enforces the agreed owner finite limits: human 30 days, service 90 days, and supports the explicit `"never"` lifetime (valid until manual revocation). Trusted owner-kind lookup follows IAM and required audit; finite caps use the same timestamp as credential creation. Existing credentials are not retroactively changed. Migration `023` adds explicit `never_expires` coupled to nullable `expires_at_ms` and nullable decision `lifetime_mode`; readers reject malformed/contradictory rows. The internal SSO verifier/composition are delivered separately; public management HTTP is implemented separately under #492. See [contract](../contracts/proxy-token-lifetimes.md) and [plan](plans/1301-proxy-token-lifetimes.md).

## Internal management operation snapshots

Capture each token-management operation and actor policy context before asynchronous work so decision audit and credential mutation retain the same values. Caller updates affect later operations. See [contract](../contracts/token-management-snapshots.md).

## Gateway authenticated context

Capture immutable known-field principal and policy context immediately after authentication, retaining it through asynchronous HTTP request processing. No database policy revalidation is added.
See [contract](../contracts/gateway-principal-snapshots.md).

## Authenticated policy data validation

Malformed active authentication fails before routing, catalog, history, limits and inference, with required anonymous safe failure audit. Valid Allow/Deny, wildcard, empty-policy and inactive behavior remains unchanged. See [contract](../contracts/gateway-policy-validation.md).

## OpenRouter external-tool compatibility requirement

External tools must be able to register and use IAMRouter through OpenRouter-compatible model APIs, including streaming and tool-call workflows. The current subset does not meet full compatibility. Exact /api/v1 chat/models aliases share existing authorization and execution; further gaps remain explicit release gates in the [compatibility matrix](openrouter-compatibility.md).

## Client output token limits

Both chat paths accept positive safe-integer max_tokens. Native adapters map a captured limit and retain direct registration caps and existing defaults; invalid supplied values fail before external work. IAM, limits, required audit and usage are unchanged. See [contract](../contracts/client-output-limits.md).

## Safe external-client errors

All gateway errors and Node pre-header internal failures include fixed allowlisted English messages, preserving status/reason semantics and required audit behavior without exposing private details. See [contract](../contracts/safe-client-errors.md).

## OpenRouter numeric errors

/api/v1/ failures use numeric status codes with fixed messages and allowlisted metadata.iamrouter_code. Legacy /v1 codes, successful payloads and all security controls remain unchanged. Format selection does not expose additional endpoints. See [contract](../contracts/openrouter-error-schema.md).

## Client stop sequences

Both chat paths support literal stop strings or dense arrays of up to four strings, with null/omission preserved as no explicit condition. Adapters capture and map native stop fields while retaining output limits and existing security/accounting. Malformed values fail before external work. See [contract](../contracts/client-stop-sequences.md).

## Completion-token alias

The chat subset accepts max_completion_tokens as an alternative name for the output maximum. Equal simultaneous values are accepted; conflicting or invalid supplied values reject clearly. Existing administrator caps and security/accounting behavior apply. This adds a client parameter alias, while reasoning-model capabilities and other compatibility work remain open. See [output-limit contract](../contracts/client-output-limits.md).

## Client temperature sampling

The chat subset accepts optional finite temperature in 0..2 and maps native fields across four adapters without injecting defaults. Direct Anthropic enforces 0..1 before credential lookup; values are never silently clamped. Existing stop/output settings and IAM, limits, audit and usage controls remain effective. Per-model restrictions and supported sampling combinations remain open. See [contract](../contracts/client-temperature.md).

## Client top_p sampling

The current chat subset accepts optional top_p as a finite number in 0..1 and maps it across four adapters without injecting an omission default. Existing stop/output settings and authorization, limits, audit and usage controls remain effective. Per-model parameter restrictions remain open; unsupported upstream values use safe provider failure handling. See [contract](../contracts/client-top-p.md).

## Explicit single-choice client requests

The text-chat subset accepts optional n=1; other counts reject clearly until multi-choice response/accounting behavior is implemented. Four adapters retain the one-choice contract and native settings. Pinned OpenAI SDK smoke tests cover local discovery/chat/error handling; they do not establish full external-tool compatibility. See [contract](../contracts/client-single-choice.md).

## Typed compatible client errors

Compatible /api/v1 failures expose fixed metadata.error_type alongside local iamrouter_code. Known local causes use the documented vocabulary; dependency/internal failures use server and undifferentiated upstream failures use unmapped. Statuses, messages, legacy errors and security/accounting remain unchanged. Precise provider diagnostics and streaming remain open. See [contract](../contracts/openrouter-error-schema.md).

## Nullable optional chat controls

Optional max_tokens, max_completion_tokens, temperature and top_p accept explicit null as omission. Existing numeric validation, alias conflict handling, native mappings and security/accounting remain effective. See [plan](plans/140-nullable-chat-controls.md) and [output contract](../contracts/client-output-limits.md).

## Native single-choice response enforcement

The current response contract rejects OpenAI/OpenRouter/Gemini responses with unexpected alternative counts or indices rather than silently selecting their first result. Anthropic multi-text-block messages remain one response. Post-response rejection preserves safe audit and possibly-billed usage without exposing content. See [contract](../contracts/upstream-single-choice.md).

## User text content parts

Both chat paths accept user text-part arrays and normalize their ordered text into the existing string-content native path. All security/accounting controls remain effective; this is a text-only subset. See [plan](plans/144-user-text-parts.md) and [contract](../contracts/client-user-text-parts.md).

## Developer instruction prefix

The text subset accepts leading string-content developer instructions alongside system instructions. Four adapters preserve or explicitly translate them while authorization and accounting remain shared. See [plan](plans/142-developer-messages.md) and [contract](../contracts/client-developer-messages.md).

### Instruction and history text arrays

Both client prefixes accept exact text-only arrays on system/developer/user/assistant roles, normalized to literal strings for the existing four provider mappings. Leading instruction order, IAM and metadata secrecy remain enforced. Native block/cache semantics and mixed modalities are not implemented. See [contract](../contracts/client-user-text-parts.md).

### Non-streaming provider refusals

OpenAI and delegated OpenRouter preserve optional refusal text/null and content_filter finish reasons through both client prefixes. Assistant null content requires a nonempty refusal or content_filter. These are successful response deliveries with provider usage, not IAM denials. See [contract](../contracts/refusal-outcomes.md). Native Anthropic/Gemini blocked-outcome mappings remain pending.

### Native Anthropic refusals

Direct non-streaming Anthropic refusal outcomes with empty/text-only content are delivered as null-content/content_filter with refusal=null. Discard incomplete text and keep stop_details outside the client envelope and metadata. Preserve existing usage/accounting and no fallback after delivery. See [contract](../contracts/anthropic-refusals.md).

### Gemini SAFETY completions

Direct Gemini SAFETY prompt/singleton candidate blocks without output are compatible null-content/content_filter completions with existing usage accounting and no fallback. Contradictory/malformed block data remains safe failure. Other filtering/refusal mappings remain incomplete. See [contract](../contracts/gemini-safety.md).

### Portable frequency and presence penalties

Both client paths accept nullable penalty controls in [-2,2]. OpenAI/OpenRouter forward them and Gemini maps native fields; direct Anthropic rejects supplied non-null controls before credentials/transport. Preserve omission defaults and exact zero/negative values. Per-model capabilities remain pending. See [contract](../contracts/client-penalties.md).

### Portable response formats

Both client paths support exact text/json_object format controls. OpenAI/OpenRouter forward them; Gemini maps native MIME; direct Anthropic supports text only and rejects JSON before credential/transport. Direct OpenAI and delegated OpenRouter also forward the bounded json_schema format with required name and optional schema/description/strict, preserving schema omission without a default; unsupported direct Anthropic/Gemini reject before credentials. Native output generation is model-dependent; local schema enforcement, native schema mappings and capability selection remain pending. See [contract](../contracts/client-response-formats.md).

### Nullable top-k sampling

Both chat prefixes accept nullable nonnegative safe-integer top_k. OpenRouter/Anthropic preserve supplied values, Gemini maps native topK with int32 bounds, and direct OpenAI rejects supplied values before credentials. Omission preserves defaults; model-dependent support remains explicit. See [contract](../contracts/client-top-k.md).

### Client seed controls

Both compatible chat paths support nullable safe-integer seed values. OpenAI/OpenRouter preserve them, Gemini applies native int32 bounds and Anthropic rejects supplied seeds before credentials. Omission keeps native defaults. Reproducibility and per-model support are not guaranteed. See [contract](../contracts/client-seed.md).

### Named text messages

Both chat bases accept optional string names on the four supported text roles. OpenAI/OpenRouter preserve names; native Anthropic/Gemini reject supplied names before credentials. Names never override authenticated identity, IAM or usage/audit attribution. Provider-specific named-message semantics and full tool/stream workflows remain open. See [contract](../contracts/client-message-names.md).

### Referenced name drift subset

The version-3 official schema pin tracks name constraints and name-required status for four supported text-message definitions. This quality gate changes no runtime API or security controls and does not certify full message/client conformance. See [plan](plans/168-message-name-schema.md).

### Non-streaming backend fingerprints

Compatible OpenAI/OpenRouter responses retain optional string/null system_fingerprint so clients can observe upstream backend changes. No identity or deterministic-output guarantee follows from it. Native Anthropic/Gemini omit the field. See [plan](plans/170-system-fingerprint.md).

### Function invocation responses

OpenAI/OpenRouter preserve validated non-streaming function tool-call responses with their IDs, names, serialized arguments and tool_calls finish reason. Malformed, mismatched and legacy invocations fail safely rather than dropping semantics. No-invocation defaults retain existing text outcomes. Streaming and native tool mappings remain open. See [plan](plans/182-function-tool-responses.md) and [contract](../contracts/function-tool-responses.md).

### Upstream termination semantics

Non-streaming OpenAI/OpenRouter preserve supported finish reasons and explicit null; error/unsupported/malformed/missing reasons fail instead of becoming successful null outcomes. Full response/tool/stream conformance remains open. See [plan](plans/174-upstream-finish-reasons.md).

### Direct native termination semantics

Anthropic and Gemini text responses retain only supported completed/truncated stop mappings plus their existing bounded refusal/SAFETY outcomes. Other, malformed or missing native reasons fail instead of becoming successful null-finish text. See [plan](plans/176-native-stop-reasons.md).

### Client token-bias maps

Both compatible chat bases accept nullable logit_bias maps. Direct OpenAI and delegated OpenRouter preserve them; direct Anthropic/Gemini reject supplied maps before credentials. IAM, limits and usage/audit attribution remain based on authenticated authority. See [plan](plans/178-client-logit-bias.md).

## Function-tool request subset

Both OpenRouter-compatible chat paths accept validated non-streaming function-tool declarations, selection and nullable parallel-call controls. Delegated OpenRouter and direct OpenAI receive captured requests; direct Anthropic/Gemini reject supplied controls before credential access. Existing IAM, limits, audit and usage remain authoritative. Text-only tool-result history is supported separately; streaming and OpenRouter server tools remain unsupported. See [plan](plans/180-function-tool-requests.md) and [contract](../contracts/client-function-tools.md).

## Function-tool continuation subset

OpenRouter-compatible clients can return a completed assistant function-call group and matching tool results through either chat prefix. Direct OpenAI and delegated OpenRouter receive an immutable, ordered history; direct Anthropic/Gemini reject that history before credentials. Each model request repeats IAM, limits, audit and usage controls. The gateway never executes a function. Streaming, server tools, rich content and native tool mappings remain release gaps. See [plan](plans/184-function-tool-history.md) and [contract](../contracts/function-tool-history.md).

## HTTP client disconnection prerequisite

The Node transport supplies a per-request signal for interrupted uploads and premature response disconnections, preserves progressive body delivery, and avoids fallback writes after socket loss. Upstream cancellation and audited client chat streaming remain release work; this transport prerequisite alone does not enable stream:true. See [contract](../contracts/http-client-disconnection.md).

## Internal delegated streaming cancellation

An optional per-call signal stops internal OpenRouter text-stream work before HTTP or during fetch/body consumption. Pre-dispatch cancellation is non-billable; dispatched attempts retain possible billing, unknown usage and the existing failure accounting path without replay. Client HTTP wiring and audited interruption remain pending. See [contract](../contracts/openrouter-stream-cancellation.md).

## Delegated client text streaming

Both chat paths support delegated text-only stream:true through the same IAM, limits, usage and audit controls. First-frame errors remain JSON; later failures use fixed SSE errors without DONE. Client cancellation stops upstream work, with separate interruption metadata preserving already accounted successes. Managed/tool streams and unknown stream options remain unsupported; incomplete usage remains unknown. See [contract](../contracts/delegated-http-stream.md).

## Delegated stream usage options

Nullable stream_options and exact optional boolean include_usage are supported on delegated streams. The deprecated OpenRouter flag does not suppress final usage or any ledger/audit control, including when false. Non-null nonstream options and unknown fields reject explicitly. See [contract](../contracts/stream-usage-options.md).

## Delegated streaming fingerprint metadata

Delegated text and final usage frames preserve optional opaque system_fingerprint strings; null is a local OpenAI compatibility allowance. Final usage preserves its own source metadata rather than borrowing a previous fingerprint. Malformed values fail safely with possible-billing accounting. Fingerprints cannot establish authority and remain outside operational metadata. See [contract](../contracts/stream-fingerprints.md).

## Compatible midstream failure delivery

Started /api/v1 delegated failures retain delivered chunk identity and one content-free finish_reason:error choice alongside fixed safe errors. Pre-frame JSON and legacy errors remain unchanged; no DONE or fabricated usage follows failure. See [contract](../contracts/midstream-error-chunks.md).

## Unknown compatible completion fingerprints

Normalized /api/v1 nonstream completions represent absent upstream fingerprint as null so compatible clients can deserialize unavailable metadata. Exact supplied fingerprints, native/legacy omission, streaming and accounting remain unchanged. See [contract](../contracts/compatible-completion-fingerprints.md).


## Delegated streaming refusal deltas

Delegated streamed refusal string/null deltas are delivered as successful upstream responses under existing IAM, limits, required accounting/audit and cancellation controls. Refusal text remains response content, never operational metadata. Malformed values fail safely; usage-only chunks reject substantive refusal text rather than silently discard it. See [contract](../contracts/stream-refusals.md).

## Logit-bias source drift coverage

The reviewed structural pin tracks the already-supported logit_bias request field, including object/null and numeric-map structure. This does not expand runtime capabilities or assert provider/model support. See [plan](plans/220-logit-bias-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Streaming native finish reasons

Delegated text streaming preserves exact optional native_finish_reason string/null on choices through both HTTP bases, including the actual repeated-finish usage event. Final metadata never falls back to earlier deltas, and empty-choice usage supplies none. Incomplete usage remains unknown to clients; malformed metadata fails safely even with incomplete usage. Canonical reasons, IAM, limits, required usage/audit gates and operational secrecy remain unchanged. Ordinary and terminal chunks, safe first/later failures, denial paths and actual OpenAI SDK retention are covered by [contract](../contracts/stream-native-finish-reason.md) and [plan](plans/266-stream-native-reason.md). Current official ChatStreamChoice and the pinned OpenRouter SDK omit this extension; SDK stripping and source coverage remain explicit gaps. Managed/tool streaming, full instance conformance and release gate #116 remain open.

## Delegated verbosity controls

Both chat bases accept optional nullable verbosity with low/medium/high/xhigh/max for delegated nonstream and text streaming. Capture and forward supplied values exactly without defaults; null is a local omission allowance. Invalid values reject before routing, and native Google Gemini rejects supplied non-null values before credentials; direct OpenAI supports low/medium/high and Anthropic maps all five levels to effort. Existing IAM, limits, required accounting/audit, fixed destination scope and operational secrecy remain unchanged. Public HTTP, immutable request, tool-history and SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/268-client-verbosity.md). Current official ChatRequest and pinned OpenRouter SDK omit this documented field; SDK stripping, native capability mappings and source drift selection remain explicit gaps. No complete compatibility claim; release gate #116 remains open.

## Direct OpenAI verbosity controls

Registered direct OpenAI nonstream chat forwards optional low/medium/high verbosity at top level on both HTTP bases. Null/omission inject no field/default; xhigh/max on direct OpenAI and non-null Gemini values reject before credentials; Anthropic maps all five levels to effort. Exact capture, sampling/output/tool controls, IAM, limits, required ledger/audit and safe possibly-billed failures remain effective. HTTP and actual SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/270-openai-verbosity.md). Model capability differences, Google mapping, native thinking/rich responses, managed streaming and OpenRouter source/SDK gaps remain explicit. Depends on PR #269; release gate #116 remains open.

## Direct Anthropic verbosity controls

Registered direct Anthropic nonstream chat maps optional low/medium/high/xhigh/max verbosity to output_config.effort through both HTTP bases. Null/omission inject no output_config/default; no beta header or thinking configuration is added. Preserve native output caps, sampling/instruction translation, immutable capture and IAM/limits/required ledger/audit controls. Model support differs; existing non-text/thinking blocks still fail safely with possibly-billed accounting. Tests cover HTTP, actual compatible SDK sockets and that response limitation. See [contract](../contracts/client-verbosity.md) and [plan](plans/272-anthropic-verbosity.md). Depends on #271/#269; Google/native stream/thinking response/source/SDK compatibility and release gate #116 remain open.

## Delegated reasoning effort controls

Both chat bases accept optional nullable reasoning_effort with max/xhigh/high/medium/low/minimal/none for delegated nonstream and text streaming. Capture and forward exact supplied values without defaults; approved model/provider scope, IAM, limits, output controls and required accounting/audit stay unchanged. Invalid values reject before routing, while direct Anthropic and unsupported Gemini values reject before credentials; direct OpenAI and the bounded Gemini subset map native fields. Actual SDK mapping and public-boundary cases are covered by [contract](../contracts/client-reasoning-effort.md) and [plan](plans/274-reasoning-effort.md). Fresh official OpenAPI and pinned SDK include max, unlike the shorter parameter overview. The current schema pin tracks reasoning_effort. Structured reasoning, other native mappings and richer request/history/response remain explicit gaps; request forwarding alone does not certify full reasoning compatibility. The direct OpenAI extension depends on PR #275; release gate #116 remains open.

## Direct OpenAI reasoning effort

Direct OpenAI forwards optional none/minimal/low/medium/high/xhigh/max as native reasoning_effort on nonstream requests through both bases. Null/omission inject no field or default; capture occurs once before credentials. Anthropic and unsupported Gemini non-null values reject before secrets, and managed streaming remains unsupported. IAM, Deny, limits, required audit/ledger and safe possibly-billed errors retain existing behavior. Model support/defaults differ; forwarding does not certify native reasoning response/history/usage capabilities or structured reasoning. See [plan](plans/278-openai-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Direct Gemini thinking levels

Direct Gemini maps optional minimal/low/medium/high to generationConfig.thinkingConfig.thinkingLevel without changing maxOutputTokens or other native settings. Null/omission add no thinking config/default; none/xhigh/max reject before credentials. No budget or nearest-level alias is invented. Models support different levels and Gemini 2.5 requires separate budgets; upstream capability rejection remains safely accounted. Returned thought:true or malformed thought flags fail safely instead of merging thinking into visible text; absent/false flags retain ordinary text behavior. IAM, Deny, limits, required audit/ledger and billing uncertainty remain shared. Thinking signatures/history/token details and managed streams remain gaps. Anthropic reasoning-effort mapping and its interaction with verbosity remain unresolved. See [plan](plans/280-gemini-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Trusted discovery snapshots

Administrator-published aliases can carry bounded informational OpenRouter metadata in the persistent catalog. /api/v1 models exposes reviewed context/capability/price data after unchanged model/final-provider IAM filtering and required audit; alias IDs and publication timestamps remain gateway-owned. Missing snapshots retain basic-list behavior, and /v1 remains basic. No price inference, route aggregation or catalog fetching is introduced. See [contract](../contracts/model-discovery-metadata.md).

## Compatible discovery paging

/api/v1 model lists accept bounded offset/limit within the IAM-filtered visible sequence and expose only visible total_count and relative next links. No-query lists remain complete; legacy queries and unknown filters still reject. Every request reevaluates current authorization/catalog, retaining required audit and no inference-side effects. See [contract](../contracts/model-list-paging.md).

## Official SDK tool lifecycle evidence

The existing bounded non-streaming function-tool subset is validated through the pinned official OpenRouter SDK on both client bases and delegated OpenRouter/direct OpenAI. Caller-supplied results form a separate authenticated inference request with unchanged IAM, limits, audit and usage controls. No gateway tool execution or runtime behavior is added. See [contract](../contracts/official-sdk-tools.md).

## Referenced finish-reason source drift

The version-8 structural pin tracks the shared official finish-reason definition so enum/nullability changes cannot evade detection through an unchanged reference. This guards existing runtime contracts without accepting new reasons or certifying full response conformance. See [plan](plans/236-finish-reason-schema.md).

## Delegated streaming reasoning text

Optional upstream reasoning string/null deltas are preserved as response content on both client bases through unchanged IAM, limits, audit, usage and cancellation controls. No transcript enters operational metadata or completed summaries. Structured/native/non-streaming reasoning and request controls remain separate work. See [contract](../contracts/stream-reasoning.md).

## Non-streaming reasoning response content

Already-valid direct OpenAI/delegated OpenRouter assistant outcomes preserve optional reasoning string/null on both client bases. It remains response content under existing authentication/IAM/limits/audit/usage controls, with malformed values rejected safely and no operational retention. Reasoning alone does not relax content validation or infer usage. See [contract](../contracts/nonstream-reasoning.md).


## Nonstream response source drift

The version-9 source guard tracks successful nonstream response, choice and assistant-message structures, including required fields and nullable fingerprints/reasoning. This improves drift detection without expanding runtime capabilities or resolving remaining compatibility requirements. See [plan](plans/242-response-schema.md).


## Chat usage source drift

The version-10 structural source guard tracks chat token and cost usage definitions shared by nonstream and stream responses. Existing unknown usage, estimated versus provider-billed cost and supported field projection remain unchanged; full usage/client conformance remains open. See [plan](plans/244-usage-schema.md).


## Compatible nonstream usage availability

Normalized /api/v1 nonstream completions omit incomplete/invalid usage instead of making compatible clients reject successful text or inventing token counters. Internal missing/partial/invalid accounting and protected usage history retain the reported state. Complete counters, legacy /v1 and required security/accounting gates remain unchanged. See [contract](../contracts/compatible-completion-usage.md).


## Nonstream service tier metadata

Direct OpenAI/delegated OpenRouter nonstream completions preserve optional exact string/null service_tier response metadata. It cannot change permissions, destinations, limits or usage/cost accounting. Native/request/stream tier semantics remain separate. See [contract](../contracts/service-tier-responses.md).


## Delegated stream service tier metadata

Delegated OpenRouter text streams preserve optional string/null service_tier response metadata, including the actual final usage event, without changing IAM, limits or accounting. Reported tiers cannot establish authority or price. Direct/tool/native stream and tier request semantics remain separate. See [contract](../contracts/stream-service-tiers.md).


## Delegated min-p sampling subset

Optional nullable finite min_p in 0..1 is accepted on both chat bases and forwarded exactly for delegated OpenRouter nonstream/text streams. Registered direct adapters reject supplied non-null controls before credentials rather than silently discard them. Defaults and security/accounting remain shared; model support and structural drift selection remain open. See [contract](../contracts/client-min-p.md).

## Min-p request source drift

The version-11 source guard tracks optional nullable min_p request structure without changing runtime sampling controls or provider capabilities. Existing security and accounting contracts remain unchanged. See [plan](plans/254-min-p-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated top-a sampling subset

Optional nullable finite top_a in 0..1 is accepted on both chat bases and forwarded exactly for delegated OpenRouter nonstream/text streams. Registered direct adapters reject supplied non-null controls before credentials rather than silently discard them. Defaults and security/accounting remain shared; model support and structural drift selection remain open. See [contract](../contracts/client-top-a.md).

## Top-a request source drift

The version-12 source guard tracks optional nullable top_a request structure without changing runtime sampling controls or provider capabilities. Existing security and accounting contracts remain unchanged. See [plan](plans/258-top-a-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated repetition-penalty sampling subset

Optional nullable finite repetition_penalty in 0..2 is accepted on both chat bases and forwarded exactly for delegated OpenRouter nonstream/text streams. Registered direct adapters reject supplied non-null controls before credentials rather than silently discard them. Defaults and security/accounting remain shared; model support and structural drift selection remain open. See [contract](../contracts/client-repetition-penalty.md).

## Repetition penalty request source drift

The version-13 source guard tracks optional nullable repetition_penalty request structure without changing runtime controls, provider capabilities, security or accounting contracts. See [plan](plans/262-repetition-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Nonstream native finish reasons

Nonstream OpenAI-compatible/OpenRouter choices preserve supplied optional native_finish_reason strings/null independently of the canonical reason. Security/accounting remain shared; streaming, native synthesis and complete compatibility remain open. See [plan](plans/264-native-finish-reason.md) and [contract](../contracts/native-finish-reason.md).

## Reasoning-effort source tracking

The version-14 source guard tracks optional nullable reasoning_effort without changing runtime controls, provider capabilities, security or accounting. See [plan](plans/276-reasoning-effort-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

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

### Detail-only assistant reasoning completions

Direct OpenAI/delegated OpenRouter preserve supported nonempty summary/text/encrypted detail payloads even when stop/length completions omit visible content, normalized to null. Metadata/signature-only details do not certify a successful output. No decryption, signature verification or complete native thinking compatibility is claimed. Existing IAM, audit and usage controls remain required. See [contract](../contracts/nonstream-reasoning-details.md).

### Scalar assistant reasoning history

Delegated OpenRouter accepts optional string/null reasoning in assistant conversation history, preserving ordinary text and complete function-call groups. Null/missing ordinary content requires nonempty scalar reasoning; unsupported direct OpenAI/Anthropic/Gemini reject the field before credentials. Client reasoning stays untrusted data and retains IAM, limits, audit and usage controls. Detailed history/native thinking and complete compatibility remain open. See [contract](../contracts/client-reasoning-history.md).

### Delegated assistant reasoning details history

Delegated OpenRouter accepts assistant reasoning_details history with validated summary/text/encrypted arrays on both chat bases, including existing ordinary text streams and nonstream complete function groups. Preserve omission, empty arrays, opaque payloads/signatures, nullable metadata and item order in immutable snapshots before asynchronous routing. Ordinary null/missing assistant content is accepted independently of scalar or detailed payloads under the delegated no-text history contract. Malformed/non-assistant fields and incomplete tool results reject before routing; all direct providers reject supplied details before credentials. Authentication, complete destination IAM/Deny, limits, required persistence and safe failure accounting remain shared; history never enters operational records/errors. No decryption, authenticity, token inference, server tools, tool streams or native mapping is enabled. Actual SDK sockets replay returned details through both bases; full #116 certification stays open. See [plan](plans/306-assistant-reasoning-details-history.md) and [contract](../contracts/client-reasoning-details-history.md).

### Delegated reasoning summary configuration

Both chat bases accept an optional reasoning object with optional summary auto/concise/detailed/null for delegated OpenRouter nonstream and existing ordinary text streams. Preserve omission, empty object and null summary without defaults. Immutable single captures precede routing/credentials; malformed/unknown keys and values reject early. Top-level reasoning_effort and nested effort follow the bounded alias rules below; legacy inclusion, budget, exclusion and activation follow their documented subsets below. All direct providers reject supplied configurations, including {}, before secrets. Shared authentication, full destination IAM/Deny, limits, required audit/usage, safe possible-billing outcomes and operational privacy remain intact; stream final success still requires persistence. Actual SDK sockets cover both bases/modes and effort coexistence. Forwarding does not guarantee summaries, authenticate history, infer costs or enable native/tool streams. Pin v18 now selects the reasoning request field and summary enum; broader controls and complete #116 certification remain open. See [plan](plans/310-reasoning-summary.md) and [contract](../contracts/client-reasoning-summary.md).

### Reasoning summary source validation

Pin/projector v18 selects ChatRequest.reasoning and ChatReasoningSummaryVerbosityEnum, preserving all prior structures. Unchanged-parent summary enum/reference/null/default/constraint/extension and inline required/effort changes cause drift; annotations remain ignored while literal data remains structural. Malformed/missing source containers, invalid rehashed exact maps and older versions reject. The explicit fixed-host refresh preserves the prior source digest; offline checks do not fetch or rewrite pins. Runtime scope, destination IAM, credential access, audit and accounting are unchanged. Broader nested controls, native mapping and full instance/external-client certification remain open. See [plan](plans/312-reasoning-summary-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

### Delegated nested reasoning effort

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

## Gemini informational cached and reasoning usage

For #416, supported managed Google nonstream text/safety/function completions and text/function streams preserve supplied cachedContentTokenCount as prompt_tokens_details.cached_tokens and thoughtsTokenCount as completion_tokens_details.reasoning_tokens on both chat bases. Accept nonnegative safe integers including zero; native absent/null/invalid categories remain omitted independently. Ignore native modality/tool/cost fields and OpenAI-shaped groups. Capture immutable allowlisted snapshots.

Preserve native aggregate availability and reported totals without derivation, sum/subset inference, cached subtraction or thought addition. Details alone cannot manufacture usage. Compatible nonstream /api/v1 omits incomplete usage; legacy sparse usage remains available. Final streams take details only from terminal usage or its allowed replacement tail, never earlier snapshots or merged groups, and emit final usage/DONE only after required ledger/audit persistence. Existing IAM, limits, registered hosts, cancellation and per-attempt aggregate accounting remain shared; categories are client-only and stay out of operational records.

No thinking/default/eligibility, cached-content request, native thought-body, category ledger, SDK or schema pin change. Anthropic/modality/server-tool categories, detailed billing, full #116, live-provider certification and unresolved #7 remain open. See [plan](plans/416-gemini-token-details.md) and [contract](../contracts/gemini-token-details.md). Source: [Gemini UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata).

## Anthropic cache-aware native usage

For #418, managed Anthropic nonstream text/refusal/functions and text/function SSE include reported disjoint cache_creation_input_tokens and cache_read_input_tokens in native prompt normalization once, then derive prompt+output total within safe integer bounds. Expose valid cache reads/writes as optional prompt_tokens_details.cached_tokens/cache_write_tokens without adding projected categories again. New per-attempt aggregate ledger records receive the corrected totals; category fields stay client-only and establish no billed-cost authority.

Both cache fields wholly absent retain the historical bounded input/output-only mapping, which does not certify complete cache reporting. If initial/nonstream cache reporting is present, missing/null components leave prompt/total unavailable; malformed/overflow counts or sums make prompt invalid. Known cache details alone cannot manufacture input or total usage. Stream input/cache counters preserve prior values across omitted/null deltas and replace supplied nonnull cumulative updates, never sum event snapshots. Final output comes from the latest message_delta, without initial-estimate fallback.

Shared authentication, complete model/provider IAM/Deny, limits, fixed hosts, cancellation, privacy and required usage/audit before final usage/DONE remain enforced. Historical records, pricing, cache requests/defaults, thinking/models, schema/SDK pins, live-provider certification, full #116 and unresolved #7 remain outside this bounded fix. See [plan](plans/418-anthropic-cache-usage.md) and [contract](../contracts/anthropic-cache-usage.md). Sources: [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) and [official accumulator](https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/src/lib/MessageStream.ts).

The bounded nonstream probability subset accepts nullable logprobs/top_logprobs on managed OpenAI/delegated OpenRouter and preserves reported content/refusal tokens, alternatives and bytes. Unsupported native controls fail before credentials; #424 extends supported streaming paths and #426 adds nonstream Gemini normalization; metadata never creates usage or enters operational records. Per-model support, remaining native probability maps and other unselected schema targets remain unresolved compatibility work. See [contract](../contracts/nonstream-logprobs.md).

The reviewed version-20 probability source guard tracks both supported request controls and the complete referenced token/group structures. It does not itself enable native probabilities or replace the bounded runtime contract and full compatibility release gate. See [contract](../contracts/logprob-schema.md).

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

GET /api/v1/models supports bounded output_modalities (`text` or standalone `all`; extended by #472), supported_parameters (one to64 distinct exact lower_snake_case tokens, each at most128 characters; extended by #474), and context (canonical positive safe integer minimum). Omitted filters preserve the current list without an implicit text default. Undocumented normalization and broader query fields remain unimplemented; conjunction across different filters is an explicit local subset. Output matching is defined in the [output contract](../contracts/model-output-filters.md). Filter-only requests retain full-list behavior; offset/limit keep existing defaults and bounds. /v1 still rejects queries.

Validate the whole catalog and fresh enabled model/final-provider IAM before applying every asserted condition to frozen administrator metadata and then paging in catalog order. Missing metadata/null context cannot establish a filtered capability; output all imposes no modality condition. total_count and fixed relative continuation links describe only authorized matching aliases and preserve all accepted filters. Required audit precedes delivery; filters/metadata stay out of operational events/errors. Listing calls no secrets, limits, inference routes or usage ports, and cannot grant routing authority. Metadata may describe a model-level union across providers; it does not certify feature support on the selected authorized endpoint.

Actual OpenRouter 1.4.18/OpenAI 7.23.0 sockets test scalar filters and OpenRouter page iteration with current-policy denial; each page rechecks current catalog/IAM without cross-page snapshots. The version-30 chat pin remains unchanged. Issue #458 adds a separate structural guard for the five supported model queries; metadata refresh/provisioning, broader filters/sorting and complete discovery/client workflows remain open, together with #116 and unresolved #7. See [plan](plans/456-model-discovery-filters.md) and [contract](../contracts/model-discovery-filters.md).

## Supported model-query source guard (#458)

The compatibility release harness tracks official GET /models identity and the five implemented paging/capability query objects in a separate provenance/digest pin. Offline integrity and explicit live structural comparison cover both pins without changing discovery semantics. The guard does not certify instances, prose-only defaults, referenced targets or live capabilities. See [plan](plans/458-model-query-schema.md) and [contract](../contracts/model-query-schema.md).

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

Measure OpenCode 1.18.5 local PNG attachments through delegated OpenRouter and managed OpenAI/Anthropic/Gemini on both bases. Use an explicitly image-capable fixture alias, omitted detail and exact inline/native bytes; require rendered text and image-preserving actual read-function/result continuation. Verify initial model/provider Deny, fresh result-follow-up provider Deny, disconnect accounting and private metadata. Keep isolated temporary configuration, fixed mocked hosts and bounded children. This expands named-client conformance and fixes advisory session-header scope; runtime image policy and unsupported native body session_id remain unchanged. It does not certify live models, remote images, general image capability or complete #116. See [contract](../contracts/opencode-inline-images.md).

OpenCode automatically sends X-Session-Id. Validate and capture bounded selected headers before awaits, but turn header-only identifiers into session_id only for delegated OpenRouter routes after resolving the approved route. Managed calls omit header-derived identifiers, while explicit native body session_id still rejects before secrets. This header never controls authentication, IAM, route choice, limits or accounting identity.

## Authorized output modality lists (#472)

GET /api/v1/models accepts one comma-separated output_modalities value limited to `text` or standalone `all`. `text` selects any matching captured published output after enabled model AND final-provider IAM; missing/empty metadata cannot establish a match. `all` is a standalone sentinel imposing no modality condition; omitted filters preserve the complete current authorized chat-scoped list without an implicit text default. Reject empty/duplicate/unknown/non-text/case/whitespace items, mixed `all`, and repeated query keys before catalog reads. Duplicate rejection and finite vocabulary bounds are explicit local restrictions.

Retain conjunction with other fields, search/order/paging, full-list behavior above500, and fixed relative continuation links preserving validated list order. Each page reevaluates current catalog/IAM. Whole-catalog validation, required private audit, metadata capture, safe dependency errors and no inference/secret/limit/usage calls remain enforced. Installed OpenRouter1.4.18/OpenAI7.23.0 socket tests cover text/all, pagination and fresh Deny. All three source pins remain byte-identical; metadata freshness, broader discovery queries, full #116 and unresolved #7 remain open. See [plan](plans/472-model-output-filters.md) and [contract](../contracts/model-output-filters.md).

## All-member input and parameter filters (#474)

GET /api/v1/models accepts one comma string containing one to four distinct exact input modalities (text/image/audio/file) and one comma string containing one to64 distinct lower_snake_case parameter identifiers, each1..128 characters. Require every requested input and parameter in captured published metadata after enabled model AND final-provider IAM. Missing/empty metadata cannot establish capability. Output lists still match any; different fields combine conjunctively. Parameter all and unknown valid tokens remain exact identifiers, never ignored/wildcarded. Input all, duplicates, blanks, unknown input values, case/whitespace variants, excessive bounds and repeated keys reject before catalog reads.

Complete credential-free official pair queries in both orders matched singleton intersections and contained every requested member. This supports the bounded AND contract empirically; the plain-string source schema does not encode it. Local64 capacity, uniqueness/vocabulary and exact unknown-parameter behavior are explicit restrictions. Preserve omitted-filter behavior, all other search/order/paging semantics, complete filter-only lists, fixed relative continuations retaining ordered scalar lists, fresh page IAM, whole-catalog validation, required private audit and no inference/secret/limit/usage calls. Installed SDK sockets and public boundaries cover success, Deny and failure. All three pins remain unchanged; metadata freshness, selected-provider capability, other query fields, full #116 and unresolved #7 remain open. See [plan](plans/474-model-capability-lists.md) and [contract](../contracts/model-capability-lists.md).

## Administrator-published descriptive metadata (#476)

Complete model snapshots may include own optional description strings of 0..8192 UTF-16 units and expiration_date/knowledge_cutoff strings of 0..256 units or null. Preserve exact whitespace, empty strings, explicit date null and omission; reject supplied undefined, wrong scalar types and excessive bounds safely. Dates remain opaque informational strings: they do not automatically disable aliases, change approved routes or expand search/order. Required metadata fields remain required.

Only enabled model AND final-provider IAM-authorized aliases expose these values on /api/v1/models after complete catalog validation, filters/order/paging and required private audit. Legacy/basic payloads retain their current shape. No listing inference, secret, limit or usage work is added. Metadata publication/refresh, stricter date policy, broader discovery, full #116 and unresolved #7 remain open. See [plan](plans/476-model-descriptive-metadata.md) and [contract](../contracts/model-descriptive-metadata.md).

## Informational model identifiers (#478)

Complete administrator snapshots may supply own optional hugging_face_id and architecture.instruct_type strings or null, and architecture.tokenizer strings. Preserve exact text, null, omission and future enum strings, with a local 0..256 UTF-16 unit bound. Expose only compatible rich rows after complete validation, enabled model/final-provider IAM, existing filters/order/paging and required private audit. Basic/legacy payloads remain unchanged. These values never fetch models, load tokenizers, transform prompts, establish capabilities or change routes, limits, token estimates or billing. Metadata publication/refresh and full #116/#7 remain open. See [plan](plans/478-model-identifier-metadata.md) and [contract](../contracts/model-identifier-metadata.md).

## Reasoning and alias discovery metadata (#480)

Complete administrator snapshots may include own optional reasoning and alias_target objects. Reasoning requires mandatory:boolean, with optional boolean defaults/max-token support, nullable default effort and nullable arrays of nullable effort strings. Alias targets require slug/name strings. Preserve exact open values, omission/null, empty/duplicate arrays and order within local bounds: 64 efforts and 256 UTF-16 units per string. Only compatible rich discovery exposes these objects after full validation, enabled model/final-provider IAM, current queries/pages and required private audit. They never enable reasoning, apply defaults, resolve aliases or change route/limit/billing authority. Broader publication/refresh and full #116/#7 remain open. See [plan](plans/480-model-capability-metadata.md) and [contract](../contracts/model-capability-metadata.md).

## Informational model benchmarks (#482)

Complete administrator snapshots may include own optional non-null benchmarks, requiring design_arena rows and optionally artificial_analysis indices. Preserve finite scores/rates, nullable indices, signed safe-integer ranks, exact blank/Unicode labels, empty arrays, duplicates and order. Local bounds are 64 rows and 256 UTF-16 units per label; no score/rate normalization or ranking policy is inferred. Compatible rich discovery exposes these values only after complete validation, enabled model/final-provider IAM, existing query/paging and required private audit. Benchmarks do not change search/order, routes, limits or accounting and do not certify freshness, accuracy or live capability. Publication/refresh, broader discovery/conformance, full #116 and unresolved #7 remain open. See [plan](plans/482-model-benchmark-metadata.md) and [contract](../contracts/model-benchmark-metadata.md).

## Informational model pricing adjustments (#484)

Complete administrator pricing snapshots may include optional finite discount and bounded override rows with optional exact price strings, finite token/time conditions and open UTC day labels. Preserve omission, empty/duplicate rows, exact spelling and order; supplied day arrays require at least one item. Existing nonnegative decimal/scientific price restrictions remain. Only compatible rich discovery publishes these values after complete validation, enabled model/final-provider IAM, existing queries/pages and required private audit. They never apply discounts/conditions, rank routes, calculate billed cost or certify pricing freshness. Publication/refresh, pricing application policy, broader discovery/conformance and #116/#7 remain open. See [plan](plans/484-model-pricing-adjustments.md) and [contract](../contracts/model-pricing-adjustments.md).

## Pre-registered SSO identity read foundation (#486)

Exact issuer/subject bindings resolve only to existing active human principals. Missing mappings, inactive humans and services yield no identity; no account creation or email fallback occurs. A persisted internal reader captures bounded opaque fields once and reloads current state each operation. It does not verify JWTs, authenticate public requests, grant IAM rights or mutate configuration. Existing policy/audit and proxy behavior remain required. See [plan](plans/486-sso-identity-bindings.md) and [contract](../contracts/sso-identity-bindings.md).

## Internal SSO token management (#488)

An internal service accepts an access token and captured issue/revoke operation fields instead of a nominated actor ID. A trusted injected verifier supplies verified issuer/subject, the current pre-registered active human binding derives the actor, and the existing token-management service reloads IAM policies and retains owner scoping, Deny, required decision audit, lifetime caps and atomic credential lifecycle writes. Forged caller identity/policy/owner fields have no authority. The configured factory verifies RFC 9068 access tokens with registered RS256 public keys, a one-hour lifetime/age and 60-second clock tolerance, requiring signed auth_time under trusted issuer end-user semantics. It returns only a verified identity and enables no public login route. HTTP authentication/audit and audited provisioning remain separate. See [plan](plans/488-sso-token-management.md) and [contract](../contracts/sso-token-management.md).

## Reusable SSO human authentication (#490)

The confirmed JWT-to-active-human boundary is reusable independently of a management operation. It returns only the current bound human principal ID and adds no IAM rights, policy reads or mutations. Existing issue/revoke reuses it with unchanged validation, audit and lifetime behavior. Public management HTTP remains a separate contract. See [plan](plans/490-sso-human-authentication.md) and [contract](../contracts/sso-human-authentication.md).

## Public SSO proxy-token management HTTP (#492)

POST /management/v1/proxy-tokens accepts exact {principalId, expiresAt} (nonnegative safe integer epoch milliseconds or literal `"never"`) and returns 201 {credentialId, token}; POST /management/v1/proxy-tokens/revoke accepts exact {credentialId} and returns 200 {revoked}. Separate configured/injected Fetch and unbound Node factories authenticate an API-specific RFC 9068 Bearer against the current pre-registered active-human binding before bounded UTF-8 JSON/body/query validation. Derive actor IDs internally and reload current direct/role IAM afterward. No administrator bypass, caller actor/cap fields or authentication cache is added.

All responses, including routing and Node fallback, use no-store and fixed safe errors. Authentication denial/failure must append anonymous management-auth-denied/management-auth-unavailable metadata to gateway_audit_events with only server ID, timestamp and issue/revoke operation; failure returns 503. Preserve current IAM/Deny, required decision audit (with `lifetime_mode` on issuance Allow/Deny rows), and atomic credential lifecycle events. After Allow/audit, past/equal-now or over human30/service90-day finite expiry has a safe typed lifetime error mapped to 400; `"never"` skips only finite expiry comparison while retaining owner-kind lookup and clock validation; broken clock/owner/database remain 503. Unknown revoke denies; already-revoked tokens still require current owner IAM before revoked:false; revocation is ID-only and works for indefinite tokens.

Migration `023` adds explicit never-expires lifetime storage and decision `lifetime_mode`; no proxy client API, provider/route, limits, usage or source-pin changes occur. Factories do not activate owned runtimes. Concurrent changes between reads are not revalidated. Request IDs only correlate; lost issuance responses can leave valid unseen tokens, so no automatic retries/deduplication are provided. Audited binding provisioning, deployment ingress configuration, key refresh/replay/introspection, full #116 and unresolved #7 remain open. See [plan](plans/492-sso-management-http.md), [plan](plans/1301-proxy-token-lifetimes.md) and [contract](../contracts/sso-management-http.md).

## Owned SSO management runtime (#494)

Trusted deployment code may explicitly start a separate PostgreSQL-backed SSO proxy-token management listener with a configured host, port, API-specific RFC 9068 issuer/audience and registered public keys. It applies bundled migrations and owns the database/server close lifecycle. The existing inference runtimes do not mount or start this listener automatically. SSO authentication, current binding and IAM, required audits, no-store HTTP errors and atomic credential events follow the existing management contract. Binding provisioning, ingress configuration, key refresh, issuance deduplication and broader management UI remain separate work. See [plan](plans/494-sso-management-runtime.md) and [contract](../contracts/sso-management-runtime.md).

## Compatible benchmark discovery ordering (#498)

GET /api/v1/models supports descending intelligence, coding and agentic Artificial Analysis indices and best Design Arena ELO across published arenas. Missing scores sort last; zero/negative scores remain known, and equal/missing scores retain catalog order. Complete catalog validation and model/final-provider IAM precede matching/sorting, then paging and required audit. Each continuation reloads current state. This ordering uses administrator-published informational values, without fetching/verifying benchmarks or choosing inference providers. Source pins and legacy queries remain unchanged. See [plan](plans/498-model-benchmark-sort.md) and [contract](../contracts/model-benchmark-order.md).

## Exact base-price discovery ordering (#500)

GET /api/v1/models accepts pricing-low-to-high and pricing-high-to-low by the exact equally weighted prompt/completion base-price mean. Known zero remains known, missing metadata is last in both directions and equal sums preserve catalog order. Retain original decimal strings and all existing query/IAM/paging/private-audit gates. Discounts, conditional overrides, optional charges, actual request token mix, price fetching and billed-cost calculation are outside this ordering. Existing sorts, legacy queries, storage and source pins retain their behavior. See [plan](plans/500-model-price-sort.md) and [contract](../contracts/model-price-order.md).

## Benchmark discovery ranges (#502)

Compatible discovery accepts inclusive min/max intelligence, coding and agentic Artificial Analysis indices together with existing filters/sorts. Unknown/null scores cannot match selected bounds. Numeric score semantics and bounded decimal/scientific input apply; reversed/invalid pairs reject before catalog access after authentication. Full model/final-provider IAM, fresh page policy and private audit remain required. No score fetching, provider ranking or capability guarantee is added. See [plan](plans/502-model-benchmark-ranges.md) and [contract](../contracts/model-benchmark-ranges.md).

## Root-relative model details links (#504)

Compatible rich model discovery and persisted metadata accept safe root-relative links.details values in addition to existing credential-free absolute HTTPS links. Preserve original text and shared model/provider IAM, full-catalog validation and required private audit. Do not fetch/follow links or infer that the referenced endpoint exists. See [plan](plans/504-relative-model-links.md) and [contract](../contracts/model-details-links.md).

## Bounded nonstream upstream retry hints (#548)

On both chat bases and all four adapters, a registered upstream 429/503 Retry-After consisting of at most 16 ASCII digits representing nonnegative safe-integer seconds is delivered as a canonical response header after required failure usage/audit persistence. Preserve zero; omit malformed/date/duplicate/oversized/private values. Existing502 upstream_failed, fixed bodies, model/provider IAM, limits, failure billing flags and same-kind fallback remain unchanged. Successful fallback or a local/persistence error must not inherit an earlier provider hint.

The advisory is not an automatic retry or capacity/billing guarantee and remains outside audit bodies/ledger/public error JSON. Only nonstream delta-seconds is covered; HTTP dates, precise error causes/status parity, streaming and full #116 remain open. Six source pins/dependencies/storage are unchanged; unresolved Jev #7 is unchanged. See [plan](plans/548-upstream-retry-hints.md) and [error contract](../contracts/openrouter-error-schema.md#bounded-nonstream-retry-after-548).

## Compatible observed upstream 429/503 (#554)

Nonstream /api/v1/chat/completions retains exact registered upstream 429/503 after failed-attempt usage and required outcome audit; numeric error.code matches HTTP status while fixed text, upstream_failed/unmapped metadata and request IDs remain safe. Legacy /v1 retains 502/symbolic errors. Capture only a known observed response with matching classification; malformed/missing/mismatched/unclassified metadata and other upstream statuses/timeouts remain generic 502.

Both paths preserve IAM/limits, fixed destinations, fallback, conservative possible-billing/missing usage and bounded Retry-After. Local/persistence failures and success cannot inherit stale upstream status/hints. No streaming, raw diagnostic forwarding, retry/sleep, exact provider error_type, HTTP-date/402 handling or complete #116 parity is introduced. Pins, dependencies and storage are unchanged; unresolved Jev #7 is unchanged. See [plan](plans/554-upstream-statuses.md) and [contract](../contracts/openrouter-error-schema.md#compatible-observed-upstream-statuses-554).

## Pre-stream upstream transient failures (#558)

For stream:true text/function chat, preserve registered observed429/503 on /api/v1 before client streaming starts, with matching numeric error.code and existing bounded Retry-After. /v1 retains502/symbolic errors while receiving the same safe hint. Required failed-attempt usage and outcome audit precede JSON error delivery. Preserve fixed messages/request IDs, model/final-provider IAM, limits, possible-billing/missing usage and current fallback/cancellation semantics.

After streaming starts, keep HTTP200 and existing generic safe SSE failure behavior without upstream status/hint projection. Local/persistence failures cannot inherit provider metadata; failures withhold final usage/DONE. No new retries, raw diagnostics, exact provider cause, date/402 or full #116 claim is added. Pins/dependencies/storage and unresolved Jev #7 are unchanged. See [plan](plans/558-prestream-errors.md) and [contract](../contracts/openrouter-error-schema.md#pre-stream-observed-status-and-retry-hints-558).

## Observed upstream HTTP408/504 (#560)

Preserve actual registered upstream408/504 as compatible /api/v1 JSON status/error.code on nonstream and pre-stream text/function failures after required failed-attempt usage/outcome audit; legacy /v1 retains502/symbolic errors. Known observed classification-matching metadata alone grants authority. A no-response transport timeout, raw diagnostics or unclassified/malformed metadata must not fabricate a status. Keep fixed messages/unmapped safe metadata/request IDs, complete IAM/limits and private missing/possibly-billed accounting.

Do not capture or project new retry hints for validated408/504 on either base; existing429/503 behavior remains. Started HTTP200 streams retain generic safe SSE errors, and local/persistence/fallback/cancellation controls remain. No new retry eligibility, precise timeout-internal claim, pins/dependencies/storage or full #116 change; Jev #7 remains unresolved. See [plan](plans/560-timeout-statuses.md) and [contract](../contracts/openrouter-error-schema.md#observed-upstream-timeout-statuses-560).

## Optional container packaging (#566)

The existing gateway executable has an optional non-root Node22 image with locked production dependencies, bundled migrations, root-owned application files and direct SIGTERM ownership. Bootstrap, database, secrets and real limits remain explicit deployment ports; no authorization, usage, audit or HTTP contract changes. A context allowlist excludes local configuration and development files. The [container guide](guides/container.md) describes explicit bridge binding, read-only mounts and external shutdown grace. The Container workflow must validate actual image build, missing-bootstrap denial, runtime files/dependencies, disposable PostgreSQL startup, unauthenticated401 and clean SIGTERM exit on a read-only filesystem. This is packaging, not complete operational readiness: production credentials, load, readiness, SSO and backup/recovery acceptance remain outstanding. See [plan](plans/566-container-packaging.md).

## Optional Linux service supervision (#570)

An opt-in hardened systemd unit launches the existing gateway directly as a dedicated non-root account with a required deployment-owned environment file/bootstrap, loopback defaults, read-only system paths and no automatic restart/replay. The default40-second supervisor stop grace exceeds the application30-second deadline. Static unit verification is not running-host or production acceptance; secret/limit/database integrations, host permissions, readiness, recovery and SSO lifecycle remain explicit operator work. No HTTP, IAM, usage or audit behavior changes. See the [systemd guide](guides/systemd.md) and [plan](plans/570-systemd-service.md).


## Bounded Gemini oneOf transport (#592)

On strict:false explicitly object-root schemas, nested oneOf transports1..16 recursively supported branches unchanged on nonstream/native text streams. Gemini officially interprets oneOf as anyOf: exclusive matching is NOT guaranteed. This subset is immutable transport, not generated-output validation, satisfiability or JSON Schema equivalence. Same-node anyOf plus oneOf is locally rejected; malformed/count/depth/root/strict/keyword errors fail before secrets. Existing IAM/limits/persistence/accounting/privacy and capture bounds remain. Deprecated responseJsonSchema, unsupported references/tools/Anthropic, full #116 and unresolved #7 stay open. See [plan](plans/592-gemini-oneof.md) and [contract](../contracts/client-response-formats.md).

## Bounded Gemini local schema references (#594)

The strict:false literal object-root subset additionally transports root-only $defs (1..128 simple ASCII identifier names, max64) and sole-key #/$defs/name references without rewriting. All definitions, including unused ones, and every resolved use are checked against the subset, expanded depth<=16 and shared 20,000-visit budget. Cyclic/dangling/external/escaped refs, reference siblings, nested $defs, $id/$anchor and unsupported schema keywords reject before secrets. No URL is fetched. This is immutable schema transport, not generated-output validation, recursive-reference support, satisfiability or live-model certification. Deprecated responseJsonSchema and strict/tool/Anthropic limitations remain; full #116 and unresolved #7 stay open. See [plan](plans/594-gemini-local-refs.md).


## Bounded Gemini literal null-root transport (#606)

Explicit strict:false response schemas may use literal type:null roots, retaining existing recursive keyword restrictions, root-only definition validation, local-reference/depth/shared-budget bounds and immutable capture. No output validation or forced-null output is performed. Strict/tool/Anthropic combinations remain pre-secret unsupported; full #116 and unresolved #7 stay open. No live-provider or operational certification. See [plan](plans/606-gemini-null-root.md) and [contract](../contracts/client-response-formats.md).


## Bounded Gemini definition-local anchors (#608)

Explicit strict:false transport additionally accepts unique 1..64 ASCII $anchor names only on direct root-$defs entries and local #name references to those entries. Pointer and anchor references share canonical definition identity for cycle checks. All unused definitions, expanded depth<=16, shared20,000-visit and 128-definition bounds remain enforced; captured schemas pass unchanged on nonstream/native text streams. Root/nested anchors, anchors on reference nodes, $id, malformed/duplicate/dangling/external/escaped references and strict/tool/Anthropic combinations remain pre-secret failures. No URI fetching, generated-output validation, satisfiability, equivalence or live-model certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged. This supersedes only earlier anchor-only exclusions; full #116 and unresolved #7 remain open. See [plan](plans/608-gemini-definition-anchors.md).


## Bounded Gemini anchored definition aliases (#610)

Explicit strict:false transport additionally accepts $anchor on direct root-$defs entries containing $ref, enabling named local aliases through existing pointer/anchor resolution. Canonical mixed-alias cycle detection, all unused definitions and expanded depth<=16/shared20,000-visit/128-definition bounds remain enforced. Captured schemas pass unchanged on nonstream/native text streams. Arbitrary reference siblings, root/nested anchors, $id, remote/dangling/malformed references and strict/tool/Anthropic combinations remain pre-secret failures. This supersedes only reference-entry-anchor rejection, not generated-output validation, satisfiability, equivalence or live-provider certification. IAM/limits/accounting/persistence/privacy and deprecated responseJsonSchema transport remain unchanged; full #116 and unresolved #7 stay open. See [plan](plans/610-gemini-anchored-aliases.md).

### Canonical retry date transport (#620)

For existing eligible upstream429/503 failures, normalize canonical IMF-fixdate Retry-After to advisory nonnegative integer seconds at rejection capture using the local wall clock. Preserve existing numeric hints and all required persistence/security/no-replay gates. No retries, upstream clock correction, raw date forwarding, obsolete-date/full-RFC or complete compatibility claim. See [plan](plans/620-http-date-retry.md).

## Bounded asctime retry hints (#622)

Continue the existing #116 HTTP-date error gap with exact asctime-date syntax from RFC9110. Existing upstream429/503 nonstream/pre-stream paths normalize the implicit-UTC calendar to nonnegative capture-time ceiling seconds, preserving numeric and IMF-fixdate behavior and all IAM/limits/required persistence/privacy gates. This supersedes only the prior asctime exclusion. RFC850, complete error parity, live providers and overall #116/#7 remain open. See [plan](plans/622-asctime-retry.md).


## Bounded RFC850 retry hints (#624)

The remaining exact RFC850 HTTP-date grammar now normalizes upstream429/503 Retry-After at capture, using the trusted clock and RFC9110 rolling50-calendar-year rule for two-digit years. Full weekday/calendar validation, year1601..9999, public safe integer seconds, existing IAM/limits/audit/usage and pre-stream/privacy boundaries remain. No new retries, statuses, arbitrary date syntax or live/operational certification. Supersedes only prior RFC850 exclusion; #116/#7 remain incomplete. See [plan](plans/624-rfc850-retry.md).


## Bounded Gemini escaped definition pointers (#626)

Explicit strict:false Gemini schema transport accepts ASCII slash/tilde after the initial letter/underscore in root-$defs keys (decoded length1..64), with exact RFC6901 ~1/~0 escapes in a single local pointer token. Resolution decodes once; literal a~1b and a/b stay distinct. Captured schemas transport unchanged through both bases, actual OpenAI SDK sockets and native text streams. Named anchors and escaped pointers share canonical cycle identity. All unused definitions, depth16/shared20,000 visits/128 definitions, IAM/limits/accounting/privacy and existing strict/tool/Anthropic exclusions remain enforced. Raw pointer path separators, malformed escapes, URI decoding, fetching and nested definitions remain unsupported. No generated-output validation, equivalence, live-provider or operational certification. This supersedes only prior slash/tilde-key and escaped-token exclusions; full #116 and unresolved #7 remain open. See [plan](plans/626-escaped-definition-pointers.md).


## Bounded Gemini numeric-leading definition names (#628)

Explicit strict:false Gemini schema transport additionally permits ASCII digits as the initial character of root-$defs keys and their single local pointer token. Names retain decoded length1..64 and existing subsequent character/escaping bounds. Object member names remain literal: 0 and 00 are distinct, never integer-normalized. Captured schemas pass unchanged through both chat bases, actual OpenAI SDK sockets and native text streams. Anchors still start with a letter/underscore. Canonical mixed cycles, unused definitions, depth16/shared20,000 visits/128 definitions, pre-secret strict/tool/Anthropic rejection, IAM/limits/accounting/privacy remain enforced. No URI decoding, fetching, arbitrary paths, output enforcement, live-provider or operational certification. This supersedes only the earlier initial-digit definition-name exclusion; full #116 and unresolved #7 remain open. See [plan](plans/628-numeric-definition-names.md).


## Codex operator OAuth first slice (#635)

The operator command adds isolated official-CLI device login, status and logout only. It does not register a subscription-backed inference provider, change OpenRouter/OpenAI-compatible APIs, or bypass IAM, limits, audit or usage. Success does not establish model entitlement or live acceptance. A separate app-server/Responses adapter and authenticated streaming/tool-call E2E remain pending. See the [operator guide](guides/codex-oauth.md), [contract](../contracts/codex-oauth.md), and [plan](plans/635-codex-device-oauth.md).

## Durable SSO catalog metadata audit (#641)

A dedicated PostgreSQL append adapter preserves actual SSO principal/policy attribution without fabricated proxy credentials. Migration 012 adds metadata-only storage; it does not mount a runtime or establish retention, export or installed acceptance. See [contract](../contracts/sso-catalog-audit.md) and [plan](plans/641-sso-catalog-audit.md).

## SSO catalog body-free reads (#641)

The server-facing SSO catalog list/detail GET boundary rejects body framing before service work, including real Node requests whose bodies are discarded during Fetch adaptation. Existing authentication, IAM and required audit semantics remain unchanged. See [plan](plans/641-catalog-request-framing.md) and [HTTP contract](../contracts/sso-model-catalog-http.md).

## Durable SSO catalog HTTP composition (#641)

An optional PostgreSQL handler/non-listening server factory composes registered RFC9068 authentication, fresh IAM/catalog and mandatory dedicated SSO audit without an externally supplied audit callback. It adds no session, permission, ingress or runtime activation. See [plan](plans/641-durable-catalog-http.md).

## Owned management catalog listener (#641)

Explicit SSO management startup now serves existing authorized catalog list/detail on its single migrated database connection, alongside owner-scoped token operations and optional static browser assets. Catalog replies require fresh IAM and durable attributed audit; no browser session, inference or new deployment is granted. See [plan](plans/641-catalog-runtime.md) and [contract](../contracts/sso-management-runtime.md).


## Exact audit principal references (#642)

Existing audit JSON/CSV queries and durable actor/target projection support exact bounded Unicode principal references, without normalization, new authority or relaxed non-principal identifiers. Current target IAM, explicit Deny and mandatory audit remain enforced. No SSO/session/runtime/schema activation. See [contract](../contracts/audit-principal-references.md) and [plan](plans/642-audit-unicode-principal.md).

## Management transport privacy (#639)

The shared Node HTTP bridge forces no-store and nosniff on exact /management and slash descendants, including handler errors and custom fallback responses. This preserves existing status/body/authentication/audit behavior and activates no routes or session. See [contract](../contracts/management-http-privacy.md) and [plan](plans/639-management-http-privacy.md). Loopback socket evidence is not native-browser, company SSO or installed ingress acceptance.

## Management error-path containment (#639)

The shared HTTP bridge contains broken custom fallback factories/bodies before sending headers or bytes, retaining a fixed private-error envelope and management response privacy. This is a transport reliability slice, not browser login/session activation. See [plan](plans/639-management-fallback-containment.md).

## Management response isolation (#639)

Pre-commit Node response failures discard staged response metadata before fixed errors are sent. Successful headers and streaming remain unchanged. No session, authentication, policy or deployment decision is introduced. See [plan](plans/639-node-response-headers.md).

## SSO usage history Fetch integration (#642)

An unactivated GET /management/v1/usage factory now reuses the existing fresh-SSO scoped usage service, filters, keyset JSON/CSV and mandatory audit. Signed JWT/migrated embedded SQL/Fetch tests cover scoped/empty pages, explicit-self ReadAll, current Deny/revocation, query/SQL failures, cross-principal hidden lookahead and awaited/failed audit. Durable SSO audit composition, runtime/session/UI and installed/browser acceptance remain open. See [contract](../contracts/sso-usage-history.md).


## Browser CSV usage transport (#642)

Explicit caller-authorized export adapter reads one bounded CSV page with existing principal/model/time/limit/opaque-cursor filters, preserves unknown billing and pagination, and cancels stale identity results. No UI/session/runtime activation or installed acceptance is implied. See [contract](../contracts/management-usage-export.md) and [plan](plans/642-browser-usage-export.md).

## Explicit durable SSO usage HTTP composition (#642)

`createPostgresSsoUsageHistoryHandler` composes the existing signed-bearer Fetch usage handler with fresh SSO/IAM reads and mandatory awaited PostgreSQL metadata audit. Migration 013 adds dedicated `sso_usage_audit_events` without rewriting historical usage or fabricating proxy credentials. Persist server request ID, actor, policy versions, target principal, self/all mode, outcome and returned row count only. Never store bearer credentials, query strings, model filters, CSV/usage rows or content in this metadata table. JSON/CSV and anonymous/denied/error responses are withheld with HTTP 503 if the audit insert or acknowledgement fails. Additional callback properties cannot replace the durable writer. Existing query, authorization and no-store response contracts remain unchanged.

Acceptance: signed SSO JSON/CSV and empty pages persist attribution; malformed query and fresh Deny persist zero-count outcomes; no response completes while its insert is pending; failed insert withholds results. Additive migration preserves previous checksums and data and is idempotent under the existing runner. The factory is unactivated; database migration/lifecycle, runtime mount, browser sessions, retention/readers and installed PostgreSQL/IdP/provider E2E remain separate gates. See [plan](plans/642-durable-sso-usage-http.md).


## CSV continuation progress (#642)

Browser CSV export rejects repeated or backwards next-cursor metadata before consuming the body. Continuations must advance in descending timestamp and UTF-8 attempt-ID order relative to the serialized request cursor, including when the caller mutates its filters while transport is pending. Invalid metadata yields a private unavailable state and cancels the unread body. This is a transport guard, not CSV-row revalidation, session activation or installed/browser acceptance. See [plan](plans/642-export-cursor-progress.md).

## Verbatim CSV encoding (#642)

Preserve an existing leading UTF-8 byte-order mark, including when it is split across stream chunks; never add a marker to an unmarked export. Strict UTF-8 decoding and existing byte/time bounds remain enforced. This transport-only correction does not activate UI/session/downloads. See [plan](plans/642-csv-byte-order-mark.md).

## CSV response length integrity (#642)

Reject identity-encoded CSV whose observed UTF-8 byte length disagrees with a supplied Content-Length; never return partial text as ready. Compare bytes rather than characters. For compressed Fetch responses, the browser exposes decoded bytes, so do not compare them to the compressed wire length. Existing decoded byte/deadline bounds, scope and cancellation remain unchanged. No UI, session, runtime or installed acceptance is implied. See [plan](plans/642-csv-length-integrity.md).

## Browser JSON usage review transport (#642)

An explicit caller-authorized JSON page adapter preserves unknown usage, estimated/billed decimal costs and duplicate markers; validates and sanitizes the entire page, filter isolation, order and opaque continuation; bounds bytes/time and suppresses stale identity results. No UI/session/runtime activation. Local signed-SSO + migrated embedded SQL + durable-audit Fetch integration is not installed/browser acceptance. See [contract](../contracts/management-usage-client.md) and [plan](plans/642-browser-usage-history.md).

JSON usage transport also withholds complete-looking pages when uncompressed Content-Length disagrees with observed UTF-8 bytes. Exact multibyte lengths, absent lengths and compressed Fetch decoded bodies remain accepted within the existing bounds. No UI/session/runtime activation.

## Usage review lifecycle (#642)

Read-only SSO usage lifecycle copies filters, follows only current opaque continuation and replaces pages. Loading, identity change, expiry and teardown clear old rows; stale completions cannot publish. Unknown costs and duplicate markers are preserved. Caller owns trusted authorization, expiry and rendering; no session/runtime activation. See [plan](plans/642-usage-review-session.md) and [contract](../contracts/management-usage-session.md).

## Complete audit metadata pages (#856)

Audit review and CSV export reject missing positions in untrusted SQL and injected event collections, including lookahead, instead of exposing partial evidence or null JSON entries. Preserve target audit:Read scope, redaction, mandatory audit and private errors. See [plan](plans/856-audit-page-completeness.md) and [contract](../contracts/audit-page-completeness.md).

## Canonical management artifact build (#853)

The canonical management UI may reuse explicitly reviewed pure shared TypeScript sources via exact build-time publicSources grants. Default management-only restrictions, entry containment, transitive grant requirements, node/package denial and atomic artifact publication remain unchanged. No browser session or API activation is implied. See [plan](plans/853-reviewed-browser-sources.md) and [contract](../contracts/management-browser-build.md).


## Scoped SSO audit metadata history (#642)

An explicit unactivated signed-bearer service and Fetch factory reuse existing principal-scoped PostgreSQL gateway metadata, strict time/model filters, keyset JSON/CSV and whole-page validation. Require fresh SSO/IAM and audit:Read on the target even for self; mandatory awaited access-audit failure withholds all service outcomes. No durable writer, migration, runtime/session activation or content retention is implied. See [contract](../contracts/sso-audit-history.md) and [plan](plans/642-sso-audit-history.md).

## Durable SSO audit-history access attribution (#642)

An explicit unactivated PostgreSQL/Fetch composition now selects a dedicated metadata-only audit writer for scoped SSO audit-history reads. Additive migration 014 stores actor/current policies/target/outcome/count/request/time without bearer credentials, queries, filters, results or content. JSON/CSV and service errors are withheld on failed append; pending inserts block completion. Migration/runtime/session/retention activation and installed/browser/provider acceptance remain separate gates. See [plan](plans/642-durable-sso-audit-history.md) and [contract](../contracts/sso-audit-history.md#concrete-durable-composition-642).


## Optional reviewed management artifact pin (#643)

Explicit SSO browser bootstrap accepts a reviewed SHA-256 pin for the exact public UI bytes. Configured mismatch/malformed pin fails before DB/migration/listener ownership; absence preserves the separate legacy opt-in process. This is an operator integrity gate, not deployment approval or live installed certification. See [contract](../contracts/sso-operator-bootstrap.md#optional-installed-artifact-integrity-pin-643) and [plan](plans/643-browser-artifact-pin.md).

## Exact audit request trace (#642)

Existing proxy and SSO audit JSON/CSV intersect optional exact request_id with principal/model/time/keyset scope. Bind SQL and own reader inputs before await; reject mismatching visible and hidden rows. No UI/session/runtime/content activation. See [plan](plans/642-audit-request-trace.md) and [contract](../contracts/audit-request-trace.md).


## Explicit canonical read-only management review (#637, #642)

An opt-in Fetch composition and unbound server combine the existing signed-SSO catalog list/detail, scoped usage JSON/CSV and scoped audit JSON/CSV with their canonical mandatory durable access audits. An optional public shell grants no authority. Existing runtime defaults, token writes, sessions, IAM and migrations are unchanged. See [plan](plans/637-canonical-review-composition.md) and [contract](../contracts/canonical-review-composition.md).

## Explicit owned canonical review runtime (#637)

An explicitly invoked listener owns migration, SQL and shutdown for canonical signed-SSO catalog, usage and audit reads. Existing token runtime and session contracts are unchanged. See [plan](plans/637-owned-canonical-review.md) and [contract](../contracts/owned-canonical-review.md).

## Reviewed canonical browser artifact bootstrap (#637, #643)

An explicit separately named bootstrap requires an exact reviewed public-artifact SHA-256 before SQL ownership and connects that snapshot to the owned canonical read-only catalog, usage and audit listener. Legacy token bootstrap, session contracts and service defaults remain unchanged. See [plan](plans/637-canonical-browser-artifact.md) and [contract](../contracts/canonical-browser-artifact.md). This is not browser-login or installed deployment certification.

## Explicit canonical review process (#637, #643)

A separate opt-in executable connects the reviewed SHA-256-pinned public artifact to the owned canonical read-only SSO APIs. It preserves existing launchers and does not acquire a browser session or approve deployment. See [operator instructions](canonical-review-process.md).

## Exact usage cost comparison (#642)

Usage CSV appends an exact same-currency reported-versus-estimated comparison and delta, with explicit missing-source and currency-mismatch states. Original amounts and duplicate/unknown-usage flags remain independent; equal amounts never certify invoice reconciliation. See [contract](../contracts/usage-cost-comparison.md) and [plan](plans/642-usage-cost-comparison.md). No session or deployment activation.

## Authorized usage JSON cost projection (#642)

Existing proxy and signed-SSO usage JSON rows expose the same exact cost comparison as CSV, preserving original amounts and independent unknown/duplicate markers. Decimal deltas remain strings and comparisons are recomputed from validated metadata, not persisted or trusted from injected fields. Scope, keyset continuation and mandatory durable audit remain unchanged. This is API support, not rendered browser or invoice certification. See [plan](plans/642-usage-json-cost-comparison.md) and [contract](../contracts/usage-cost-comparison.md#authorized-json-rows-642).

## Browser transport cost comparison (#642)

The authorized usage JSON client now retains a freshly recomputed exact comparison rather than dropping it at the row allowlist boundary. It supports legacy rows, ignores forged projections and preserves original metadata and unknown/duplicate markers. This is browser transport support, not a rendered cost screen, session or deployment certification. See [plan](plans/642-browser-cost-comparison.md) and [contract](../contracts/management-usage-client.md#validated-cost-comparison-642).

## CSV browser page progress (#642)

The authorized usage CSV page transport rejects equal or regressing continuation keys against the exact serialized request cursor before exposing a page. This prevents stalled browser pagination without parsing CSV rows, granting authority, or activating sessions. See the [contract](../contracts/management-usage-export.md) and [plan](plans/642-csv-client-progress.md). Native browser and installed acceptance remain separate.

## Browser audit metadata transport (#642)

An already-authorized browser request port reads one filtered, paginated signed-SSO audit JSON page with existing metadata redaction, immutable scope and bounded cancellation. It does not render a screen, establish identity or activate sessions. See [contract](../contracts/management-audit-client.md) and [plan](plans/642-browser-audit-history.md). Native browser and installed acceptance remain separate.

## Browser audit CSV transport (#642)

An already-authorized browser port can request an existing signed-SSO audit CSV page with preserved filters, exact bigint continuation and safe bounded cancellation. It retains server-produced CSV without reconstructing JSON or bypassing access audit. See [contract](../contracts/management-audit-export.md) and [plan](plans/642-browser-audit-export.md). This is transport support, not rendered UI, canonical browser-build integration or deployment certification.


## Audit review screen state (#642)

An opt-in DOM-free coordinator now joins existing authorized audit JSON and CSV clients for immutable filter searches, exact next/back navigation, loading/empty/safe failures, explicit current-page export and terminal identity teardown. New searches reset pagination; stale requests cannot republish rows or export CSV. A fresh 401/403 removes rows and blocks port reuse. Server IAM and mandatory durable access audit remain authoritative. See [contract](../contracts/management-audit-review.md) and [plan](plans/642-audit-review-state.md). No browser entry, DOM, session, canonical-build integration or deployment activation is included; native browser acceptance remains outstanding.


## Usage review screen state (#642)

An opt-in DOM-free coordinator joins authorized usage JSON and CSV clients for once-captured filters, opaque next/back cursors, retry, loading/empty/safe errors and explicit current-page export. It preserves exact estimated/reported cost comparisons, missing token usage and independent duplicate/billing markers without inventing totals or reconciliation. New searches and identity teardown cancel stale work; fresh 401/403 clears rows and blocks port reuse. Server scope and mandatory durable access audit remain unchanged. See [contract](../contracts/management-usage-review.md) and [plan](plans/642-usage-review-state.md). No DOM/entry/builder/session, provider or deployment activation; native browser acceptance remains separate.

## Confirmed token revocation panel (#640)

The additive [token revocation panel](../contracts/token-revocation-panel.md) requires an already-authorized request port, explicit credential-ID review and confirmation before the existing SSO revoke POST. It renders safe success/no-revocation/uncertain outcomes without secret input or automatic mutation replay. Fresh 401/403 terminally clears the mounted identity; dispose on all identity changes. This is a reusable native DOM component, not completed application navigation, session, live deployment or browser acceptance. See [plan](plans/640-token-revocation-panel.md).

An independently mountable proxy-token issuance panel now reuses the existing authorized SSO issuance API with explicit review/confirmation and a one-time in-memory credential display. Clearing/disposal removes displayed credentials, not the issued token; uncertain outcomes never trigger automatic reissuance. Canonical navigation/session wiring and native-browser/installed acceptance remain separate.

## Shared token-management lifecycle (#640)

The additive shared token-management panel composes explicit issuance and revocation with a common terminal authentication/authorization boundary, clearing sibling one-time credentials and aborting pending work on fresh 401/403. Canonical navigation, approved session wiring and installed acceptance remain separate gates. See [contract](../contracts/token-management-panel.md) and [plan](plans/640-token-management-panel.md).

### Dedicated history review service (#642)

The dedicated canonical read-only review service serves Usage and Audit JSON and CSV with fresh SSO binding, scoped IAM, and mandatory durable access audit. The SSO management listener continues to serve Account, catalog, and token operations. This source change does not enable sessions or select a production deployment.

## Canonical usage browser artifact (#642)

The usage JSON client and JSON/CSV review coordinator can now be built by the canonical public-source browser builder using one shared pure validation and exact-cost projection closure. Server exports retain the same functions and error classes. Only five named shared modules are admitted transitively; arbitrary server/shared imports remain forbidden. This removes a usage artifact integration blocker, not session acquisition, navigation, audit artifact integration or installed acceptance. See [plan](plans/642-shared-usage-browser-contracts.md) and [contract](../contracts/shared-usage-browser-contracts.md).

## Shared history identity boundary (#642)

One opt-in history workspace composes the canonical usage/audit review clients for a caller-owned authorized request port. Fresh 401/403 in either JSON or explicit CSV operation clears both histories, aborts sibling work and terminally blocks port reuse. Independent filters/cursors and ordinary local failures remain separate. Caller disposal on known identity teardown is mandatory. See [contract](../contracts/management-history-workspace.md) and [plan](plans/642-history-workspace.md). Canonical artifact execution against the owned loopback HTTP/migrated fixture runtime does not complete DOM navigation, browser login, approved sessions or installed acceptance.

Management token issuance/revocation body cleanup does not await untrusted producer cancellation before rejecting invalid input. This preserves the authentication-first bounded body contract, without adding request deadlines, session authority or automatic retries.

## Management rejection delivery on Node sockets (#640)

The Node management transport preserves bounded invalid-body responses while an upload remains open. Cancellation does not destroy the shared response socket; incomplete input disables connection reuse without draining unbounded bytes. Authentication, audit and mutation contracts remain unchanged. See [plan](plans/640-management-socket-cancellation.md).

## Rejected response producer disposal (#640)

The Node HTTP adapter initiates best-effort cancellation of discarded normal/custom fallback bodies before emitting its safe fallback. Invalid metadata cannot leave an untouched private response producer running. Cancellation rejection, synchronous failure, or an unsettled promise cannot delay or replace the fallback. Valid streams remain unchanged. Locked/consumed streams may refuse cleanup; this is not forced resource reclamation, a total request deadline, or mutation rollback. See [plan](plans/640-node-response-disposal.md).

## Scoped history screen integration (#642)

The opt-in history DOM mount now connects trusted SSO usage/audit request ports to native tab/filter, paging, retry and one-page CSV controls. It distinguishes exact estimated/reported/unknown costs and possible duplicates, projects only audit metadata, and clears both histories/download leases on fresh denial or caller teardown. Public session acquisition and entry activation remain unresolved and disabled. See [plan](plans/642-history-dom.md) and [contract](../contracts/history-dom.md); structural DOM and synthetic browser evidence do not certify installed SSO/PostgreSQL or real providers.

## History CSV delivery failures (#642)
The history DOM mount preserves the CsvDownloadResult port contract: only `started` means browser delivery initiation, not completed file persistence. Returned `unavailable`, `invalid`, `disposed`, and thrown adapter errors show a generic retryable CSV alert in the originating tab. Explicit retry clears that delivery alert; other tabs do not inherit it. Raw diagnostics are never rendered, and synchronous disposal during save cannot restore DOM or errors. This adds no session acquisition, authority, retention, deployment or provider behavior.

## Caller-owned operations navigation (#637)

An explicit approved caller can mount History and Proxy tokens together. Navigation disposes the previous screen, aborts local work and clears one-time token displays; a pending mutation may still complete and clearing never revokes tokens. Current-screen 401/403 terminates the whole mount. No session acquisition or public-entry activation is added. See [plan](plans/637-operations-navigation.md) and [contract](../contracts/management-operations.md).

### Trusted-session operations lifecycle (#637)
The opt-in history/token operations adapter consumes an existing trusted request and absolute expiry, automatically clears visible issued secrets and aborts pending local work on known expiry, logout, identity replacement or disposal. It does not acquire a session or activate the public browser entry; installed login/API acceptance remains outstanding. See contracts/management-operations.md.

### Operations streamed-body deadline (#637)
The trusted operations lifecycle must enforce known expiry through body consumption, not only at response headers. A late streamed issuance body must never reveal its bearer secret after the deadline even with missed timer delivery; existing server authorization and uncertain mutation-outcome guidance remain unchanged.


## Late operations response disposal (#637)

If an abort-ignoring trusted request returns headers after logout, expiry, identity replacement, navigation or disposal, the operations adapter rejects it and attempts to cancel its unused body without waiting. Cancellation failures stay private; local cleanup does not guarantee remote resource reclamation or mutation rollback. Existing success, denial and streamed authority checks remain unchanged. No public entry or session acquisition is enabled. See docs/plans/637-operations-stream-teardown.md (repository-root relative).

## Bounded authenticated token request bodies (#640)

Existing signed-SSO issuance/revocation now reject stalled or trickling JSON bodies within a single 15-second read budget before service dispatch, with private cancellation cleanup. Authentication/IAM/audit and post-dispatch mutation semantics remain unchanged. No session or deployment activation. See [plan](plans/640-management-body-deadline.md) and [contract](../contracts/sso-management-http.md#whole-request-body-read-deadline-640).

## Complete token-management actor snapshots (#640)

Token issue/revoke reject missing or inherited entries in trusted actor statements, action/resource arrays and evaluated policy versions before owner lookup, decision audit or credential mutation. Dense valid contexts preserve existing authorization and immutable attribution; this adds no browser authority. See [plan](plans/640-complete-token-actor.md) and [contract](../contracts/token-management-snapshots.md).

## Versioned attempt estimate calculation (#642)

The existing accounting handoff can now attach an exact flat aggregate token-cost estimate from an explicitly caller-supplied applicable version. Preserve unknown usage as unknown, actual zero as zero and estimates separately from reported bills. No automatic price selection, discovery repricing, gateway configuration activation, invoice reconciliation or budget semantics. See [contract](../contracts/versioned-attempt-estimates.md) and [plan](plans/642-versioned-attempt-estimates.md).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).

## Canonical Account identity read (#637 / #639)

The canonical read composition now routes exact /management/v1/me and /management/v1/principal to fresh registered-key active-human authentication and mandatory dedicated SQL audit. This ports the existing PR769/771/775/777 Account contract, not a browser login/session approval or IAM grant. The me response contains only principalId; principal contains only id and kind. The explicit optional [audit SQL contract](../contracts/sql/current-principal-audit.sql) is NOT a default migration and is never auto-installed; missing audit storage fails closed. Caller-owned committed/autocommit SQL and schema approval remain prerequisites. No runtime activation or deployment is included. See [contract](../contracts/canonical-current-principal.md) and [plan](plans/639-canonical-current-principal.md).


## Owned management Account routing (#639)

The explicitly started management listener now dispatches exact /management/v1/me and /management/v1/principal to the canonical fresh-SSO identity and mandatory audit boundary on its owned connection. This also applies to its existing optional public-artifact bootstrap. No login/session, migration, default process selection, or deployment activation changes. Missing optional identity audit schema still fails closed; approval and installation remain prerequisites. See [plan](plans/639-current-principal-owned-runtime.md) and [contract](../contracts/current-principal-owned-runtime.md).


## Canonical Account client (#639)

An opt-in caller-authorized transport reads the exact canonical human identity at /management/v1/principal with bounded JSON, cancellation and a whole-operation deadline. It never authenticates a session or grants model access, and does not activate the public entry. See [contract](../contracts/current-principal-client.md) and [plan](plans/639-current-principal-client.md).
## Opt-in SSO operations HTTP checkpoint (#637)

A new caller-owned HTTP composition connects existing human bearer-authenticated token issue/revoke to canonical models list/detail and usage/audit JSON/CSV. Existing read-only review remains read-only; existing fresh authentication, IAM and durable audits are reused. No browser session acquisition, new authority, runtime activation or deployment is introduced. Migrated embedded SQL and bound loopback HTTP are local integration evidence, not installed PostgreSQL, external IdP/browser login or provider acceptance. See [plan](plans/637-sso-operations-http.md) and [contract](../contracts/sso-operations-http.md). Original PRD, administrator login, CRUD and deployment/handoff goals remain open.
## Canonical review DOM integration (#637)

Integrate existing usage/audit review DOM with canonical shared validators, preserving exact browser build restrictions and server exception identity. No session source or public activation is introduced. See [plan](plans/637-review-dom-main-integration.md).

## Disconnected management response cleanup (#637)

The shared Node adapter discards a response returned after client disconnect without awaiting its producer cancellation. This lets request listeners settle even when cleanup stalls; cleanup remains best-effort, not forced producer reclamation or mutation rollback. See [plan](plans/637-disconnected-response-cleanup.md) and [contract](../contracts/disconnected-management-response.md). Actual local socket tests cover cancellation and continued service, not administrator login, installed deployment or provider acceptance.

## CSP-compatible model descriptions (#637)
The public management shell serves a fixed no-store stylesheet and links it explicitly. Published multiline descriptions use a fixed class and literal text, never inline styles or HTML. CSP remains unchanged; static method/framing/query checks and exact API delegation remain in force. See [plan](plans/637-model-description-csp.md) and [contract](../contracts/model-description-csp.md). Local native-browser rendering is not company SSO, installed PostgreSQL, deployment or provider acceptance.

### Account identity panel integration (#639)

mountCurrentPrincipalPanel(root, request) consumes the canonical current-principal client via a caller-authorized port. It renders loading, exact identity details, refresh and sanitized retryable errors; 401/403 remove identity and end the mount. Refresh/dispose clear identity synchronously and invalidate pending work. The trusted host must dispose on logout, expiry or identity changes. This display-only module does not activate the frontend shell, establish sessions or grant permissions. Local synthetic JWT/embedded PostgreSQL tests do not establish installed SSO/browser login or deployment acceptance.


### Account trusted-session lifetime (#639)

The opt-in Account host consumes an existing caller-owned request and absolute expiry, clears identity on expiry/logout/replacement and prevents late headers or streamed bodies from restoring it. This is lifetime enforcement, not a login/session source or public-entry activation. See [contract](../contracts/current-principal-session.md), [plan](plans/639-account-session-lifecycle.md) and [local evidence](plans/639-account-session-evidence.md).

### Account operations integration (#639)

The approved-caller management operations workspace now connects Account alongside History and Proxy tokens. Account reads the canonical principal API; existing session lifecycle and denial handling apply across navigation. This does not implement company login or activate a deployment.


## Scoped audit record details (#642)

The explicit history screen lets users expand already-authorized audit metadata records to inspect exact event references and individually labeled diagnostic fields. Native details are collapsed initially and require no second fetch. Loading and identity teardown remove displayed details; no content retention or new permission is introduced. See [contract](../contracts/management-audit-record-details.md) and [plan](plans/642-audit-record-detail.md).

## History initialization recovery (#642)

The approved-caller operations screen now exposes explicit Retry history when its CSV adapter cannot initialize. Only successful initialization starts the existing history read. Epoch guards prevent detached retry controls from reopening disposed, denied or replaced screens. No session acquisition, public entry, deployment or provider activation is added. See [plan](plans/642-history-adapter-retry.md) and [contract](../contracts/management-operations.md).


## Fresh history page re-entry (#642)

Re-entering a loaded Usage/Audit tab now clears its prior rendered records before freshly reading the applied filters and exact current page cursor. An explicit Refresh current page does the same without applying unsubmitted filter edits. Existing shared fresh-401/403 handling clears both histories; this is not continuous IAM polling or browser session acquisition. See [plan](plans/642-history-fresh-return.md) and [contract](../contracts/history-fresh-return.md).

## Scoped usage record inspection (#642)

The existing authorized usage list now provides collapsed [content-free record details](../contracts/management-usage-record-details.md): attempt, route, and provider provenance, partial counters, historical price version, separate estimated/reported costs and exact comparison. The Usage and Audit detail panels omit credential IDs and recorded policy versions. When present, a recorded upstream target is distinguished from the actual model served. Audit explains when a recorded attempt may have incurred a charge. Usage details reuse the current page without additional requests or authority; loading, failure, denial and disposal remove them. Unknown values are not zero, and recorded billing metadata is not invoice reconciliation. Original login, installed deployment and live-provider release gates remain open.


## Issued-token revocation handoff (#640)

The combined Proxy tokens screen now connects successful issuance to explicit revocation review without manual credential-ID copying. The handoff clears the one-time token display but sends no request; a separate confirmation invokes the existing authorized revoke API. Pending mutation, denial and disposal cannot be replaced or replayed. See [contract](../contracts/issued-token-revocation.md) and [plan](plans/640-issued-token-revocation.md). This does not establish administrator login or installed acceptance.


## Account response byte integrity (#639)
The caller-authorized Account client rejects malformed, oversized or mismatched identity/no-encoding Content-Length before publishing identity. It cancels declared overflow without waiting for EOF. Fetch-decoded compressed representations are not compared with their compressed wire length; all decoded bodies remain limited to 4096 bytes and fatal UTF-8. Rejection uses the existing unavailable/retry UI, never partial identity or raw diagnostics. No session, endpoint, authorization, storage or deployment change. See [plan](plans/639-account-response-integrity.md).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).


## Request-scoped usage review (#642)

Usage now accepts an exact Request ID filter and a row action that reloads authorized attempts for that request while preserving the current principal mode and applied model/time bounds. Self mode does not gain an explicit principal_id (which would require usage:ReadAll); explicit target mode retains its existing authorization. Fresh loads reset cursors; paging and current-page CSV retain request_id. JSON rows are checked against the captured exact request ID, and invalid IDs never reach transport. No complete-history, invoice-total, session or deployment claim. See [plan](plans/642-request-usage-browser.md) and [contract](../contracts/usage-request-review.md).


## Account to token issuance preparation (#640)

The opt-in operations workspace now prepares the existing token form from the exact validated signed-in Account ID, without manual copying. Expiry remains blank and issuing still requires a separate review and confirmation. Account identity is not an IAM grant; fresh Deny and mandatory audit remain enforced by the actual API. No login/session or installed acceptance is claimed. See [contract](../contracts/account-token-handoff.md) and [plan](plans/640-account-token-handoff.md).
## Usage history bodyless GET enforcement (#642)

The existing SSO Usage JSON/CSV handler now rejects Transfer-Encoding and nonzero/noncanonical Content-Length before identity/usage SQL or service audit, matching Audit and Models even when Node omits a GET body. Normal absent/zero-length requests retain fresh IAM and awaited audit. Signed-token PGlite plus loopback HTTP tests are not real IdP, browser login or installed PostgreSQL/provider acceptance. No runtime/session activation. See [plan](plans/642-usage-get-framing.md) and [contract](../contracts/sso-usage-history.md).

## Account-scoped history handoff (#637, #642)

Explicitly mounted Account can open usage and audit with its exact principal filter, preserving server authorization and fresh Deny/audit-failure behavior. Explicit usage targets still require usage:ReadAll; identity alone is not a grant. Manual History does not retain this default. No session or deployment activation. See [plan](plans/642-account-history-navigation.md) and [contract](../contracts/account-history-navigation.md).


## Canonical row model drilldown (#988)

The canonical Usage history now provides View usage for this model per authorized row. It reloads the existing protected endpoint with the exact model, preserving applied principal/request/time bounds, never substituting row principal in self mode. A fresh load resets cursors and pending CSV; paging/CSV retain model scope. Model draft follows the action, while unrelated edits are not applied. Audit filters are independent; detached controls, denial and disposal cannot revive reads. Loading, empty and error states remove old rows. This is not a complete-history aggregation, session acquisition or installed/live acceptance. See [plan](plans/988-canonical-model-drilldown.md).


### Canonical history integration (#988)
The current-page cost summary, explicit active-tab filter reset and model drilldown are composed in one canonical history mount. Estimates and reported costs remain distinct, missing values stay Unknown, and reset cancels old work before a fresh authorized read. Combined mounted tests cover scoped CSV and denial cleanup; synthetic browser evidence is not installed login or live-provider acceptance. Source PRs #983/#985/#987 remain unmerged pending consolidation review.

## Canonical history keyboard filters (#988)
Usage/Audit filters support native Enter submission as well as Apply filters without document navigation or changing existing API/IAM boundaries. This is source integration of #979; its stacked features are not implicitly activated.

## Canonical unapplied history filter drafts (#988, #637, #642)
The current Usage/Audit workspace preserves per-tab edits independently of applied read/CSV scope and announces unapplied changes. Guarded input events do not query or widen authority. Pending completion and navigation preserve drafts; denial/disposal erase them. Canonical Clear filters behavior is unchanged. This is a partial integration of PR980 only, not installed/login/E2E acceptance. See [contract](../contracts/history-dom.md#canonical-partial-draft-integration-988-637-642) and [plan](plans/988-canonical-model-drilldown.md).

## Canonical history UTC presentation (#988, #642)

Reuse the existing readable-time scope in the canonical Usage/Audit workspace: explicit UTC list/detail and exact raw Unix milliseconds, preserving epoch and numeric fallback. No API/CSV or authority change. See [contract](../contracts/history-readable-time.md) and [plan](plans/988-canonical-model-drilldown.md).

## Canonical UTC range input (#988, #637, #642)
Integrate the existing PR980 strict UTC-or-Unix-ms range input into canonical history, preserving exact drafts, applied numeric API/CSV scope and all existing authorization boundaries. This is partial source integration only. See [contract](../contracts/history-readable-time.md) and [plan](plans/988-canonical-model-drilldown.md).

## Canonical filter focus continuity (#988)
Asynchronous same-tab history renders preserve focus and selection only for the currently focused filter draft. External focus and tab changes never trigger restoration. Denial and disposal clear private filters without refocusing them. UTC draft text, applied request/CSV scope and authorization remain unchanged. Source980 is only partially integrated. See test/history-filter-focus.test.ts and the #988 plan.

## Canonical history applied query scope (#988, #637, #642)

Usage and Audit display the applied query scope separately from unapplied edits, including principal/self, model/request, UTC time bounds and page size. Only ready/empty pages expose it; pending/failure/invalid/terminal states hide it. Current-page CSV retains the same applied filters. This is not effective permissions or complete history. Clear filters retains its explicit all-filter reset behavior. See [contract](../contracts/history-applied-scope.md) and [plan](plans/988-canonical-model-drilldown.md).


## Canonical operations page-exit integration (#990, #637)

Integrate PR981 pagehide teardown into canonical PR989: dispose the complete trusted operations adapter for both persisted and nonpersisted exits, clearing Account/History/token display, pending local work, timers and download ownership. Retained controls and pageshow cannot reuse its grant. A new adapter and fresh trusted authority are required. No login acquisition, entry/runtime activation, IAM or DDL change, token revocation or mutation rollback claim. See docs/plans/990-canonical-operations-page-exit.md (repository-root relative); test/canonical-operations-page-exit.test.ts covers the public mount. Independent review/CI and parent gates remain mandatory; synthetic tests do not certify installed E2E.


## Canonical model discovery integration (#992, #637, #641)

Port existing PR952 name/description list discovery and PR964 exact published modality/parameter selectors into the canonical catalog. Filtering is local to the current authorized publication; fresh details/refresh retain existing IAM/audit. Preserve canonical detail projection, unknown/empty distinction, safe text and retired-control invalidation. No session/runtime/DDL/entry activation or installed acceptance. See [contract](../contracts/canonical-model-discovery.md) and [plan](plans/992-canonical-model-discovery.md). Source PRs are not wholly superseded.

## Canonical Audit-to-Usage request investigation (#994)
An authorized Audit row can open Usage for its exact request ID. Intersect destination applied Usage principal/model/time/page-size filters, clear its cursor and unapplied drafts, and require a fresh Usage read. Never copy Audit scope or infer Usage permission from Audit visibility. Canonical tab departure cancels pending CSV delivery; stale responses/controls cannot download or restore data after denial/disposal. Empty results are not proof of no provider call, bill, or complete history. Preserve pending JSON coalescing and all existing session/activation gates. See [plan](plans/994-canonical-audit-usage-investigation.md).

## Canonical request decision investigation (#996)
The explicitly mounted canonical history UI links Usage rows to a fresh exact-request Audit read, intersected with applied Audit scope. Usage visibility does not grant Audit authority; unsubmitted destination edits and pagination are discarded. Empty results do not establish no decision or complete history. See [history workspace contract](../contracts/management-history-workspace.md). This is source UI behavior, not installed login or live E2E acceptance.


## Required common gateway acknowledgement (#780)

The existing common SQL audit append succeeds only after exactly one own result row with an own positive signed-bigint event_id (safe integer number or canonical decimal string). Missing, sparse, inherited, malformed or out-of-range acknowledgement fails privately with GatewayAuditUnavailable. Existing management credential denial returns no-store503 audit_unavailable before mutation; both public chat bases preserve their existing error envelopes and return503 instead of401 when required audit fails. No new host, schema, grant, retry or activation. An acknowledgement is not independent proof of transaction commit or exactly-once persistence. See [consolidation plan](plans/1006-boundary-hardening-consolidation.md).


## Owned reader scope and terminal cancellation (#1006)

Usage SQL reads copy principal/filter/limit and nested cursor coordinates before awaiting SQL so parameters and post-await validation use one owned scope. The canonical audit reader retains its existing scalar snapshot and gains the original mutation regressions. Usage and audit loading cancellation preserve exact retry scope but do not overwrite reentrant disposal or newer work after transport abort. No endpoint, permission, schema, route, accounting policy or activation changes. See [plan](plans/1006-reader-scope-consolidation.md).

## Preserved prerequisite migration histories (#1016 / THE-32)

Upgrading either published015 history must preserve configuration/publication/audit, usage, reservation intents and unresolved monetary holds without rewriting prior migration checksums or silently resetting databases. The complete trusted bundle supports fresh/014 and both exact015 histories through an additive016 bridge, with unknown or conflicting state denied. Migration does not activate routing, provision production policies or release funds. See [plan](plans/1016-migration-history-bridge.md).

Required schema compatibility is checked transactionally before and after016 and on already016 reopen, preserving all published SQL bytes and retained history. Missing or incompatible required columns, types, defaults and constraints deny migration without repair or a successful016 history insert.


## Bounded owned-routing audit projection (#1014)

The existing audit store can project bounded owned-selection-started, owned-selection and owned-denied metadata while retaining principal-scoped audit permissions. This is metadata compatibility with the merged opt-in core, not gateway activation, durable reservation delivery or operational certification. See [plan](plans/1014-owned-audit-projection.md) and [contract](../contracts/owned-routing-audit.md).

## Explicit reservation policy configuration (#1041 / THE-56)

Trusted tooling can validate complete explicit reservation policy settings against expected principal/version/currency/window and current expiry without defaults, coercion, rounding or writes. Exact principal references and decimal spelling are preserved. Validation grants no IAM, admission, provisioning or settlement authority, and expiry never releases uncertain holds. See [plan](plans/1041-reservation-policy-configuration.md) and [contract](../contracts/reservation-policy-configuration.md).

## Authenticated owned function profiles (#1029 / THE-41)

The opt-in owned gateway composes bounded function declarations, assistant calls and matching text tool results on both chat bases, with separate explicit nonstream-function-v1 and function-stream-v1 runtime authority. Existing text/stream authority grants no function permission. Current destination IAM, real reservations, mandatory durable audit/per-attempt usage, cancellation, no response-start replay and terminal success barriers apply unchanged. Clients execute tools; argument strings remain opaque and no tool-dispatch permission is introduced. Rich controls, live/external-client certification and operational acceptance remain THE-20 work. See [plan](plans/1029-owned-functions.md) and [contract](../contracts/owned-runtime-gateway.md#function-profiles-1029--the-41).

## Inactive protected source provisioning (#1052 / THE-66)

An operator-configured protected snapshot can be checked and imported as inactive evidence after existing exact human authentication and routing WriteConfiguration plus ImportConfiguration authorization. Dry-run, explicit digest/snapshot/generation confirmation, immutable replay, explicit changed-row reconciliation, mandatory metadata audit and scoped rollback retain source identities and historical disabled flags. Sensitive settings and credentials remain references; source observations grant no model/provider permission, approval, health, price, budget, endpoint or runtime publication. The dedicated assembly has no mounted HTTP endpoint, startup toggle or production identity/trust provisioning. See [plan](plans/1052-protected-inactive-import.md) and [contract](../contracts/protected-source-import.md).

## Copy saved revision to draft (#641 / THE-21)

An exactly read saved revision can initialize a separate draft in the existing editor. Copy preserves provider membership and exact route/candidate identities, destinations and priorities, requires fresh matching approvals, resets private disabled research consent and allows explicit re-consent. Source revision is an editor-only label; ordinary immutable saving and separate publication remain unchanged. See [plan](plans/641-configuration-copy-draft.md) and [viewer contract](contracts/owned-configuration-viewer.md).

### Approved management SSO transport (#1105)

The canonical management operations session can optionally receive an already approved management SSO access token from its caller. It uses the existing session and forwards the token only for the scoped [management operations transport](../contracts/sso-management-operations-transport.md). Management routing configuration retains its separate authority.

### Readable proxy-token expiry (#1107)

The canonical management issuance panel accepts a selectable lifetime preset (1d, 7d default, 30d human max, 90d service max), custom explicit UTC ISO/Unix milliseconds, or unselected-by-default Never expires with an explicit second confirmation warning and immutable review snapshot. Localized Never display replaces epoch-zero coercion; the gateway remains responsible for issuance permission, audit and lifetime policy. See [plan](plans/1301-proxy-token-lifetimes.md).

### Return from request audit to Usage (#1109)

A request investigation opened from Usage offers an explicit return to the prior Usage page. A fresh authorized read retains its applied filters, page cursor, and unsaved edits.

### Scoped internal proxy credential metadata (#1111)

Internal administration code can look up one credential or page through credential metadata for one exact principal. The read model exposes lifecycle metadata under the [metadata contract](../contracts/proxy-credential-metadata.md); public authorization and read auditing are separate requirements.

### Bounded whole filtered history CSV (#1113)

The management layer supports an explicit whole-filtered CSV operation over existing authorized Usage and Audit pages. It applies one action deadline and bounded page and byte limits. See the [export contract](../contracts/filtered-history-csv.md).

## Canonical Audit row scope filters (#784)

An authorized Audit row can filter the current Audit history by its principal or projected model. The action preserves the other applied filters, restarts pagination and requires a fresh authorized read. See the [workspace contract](../contracts/management-history-workspace.md).

## Audit current-page metadata CSV (#784)

Audit offers a separate six-column metadata download for the current page. It uses a fresh authorized read and the applied filters and cursor. See the [workspace contract](../contracts/management-history-workspace.md).

## Retry an unavailable model lookup (#784)

The Models catalog can retry a temporarily unavailable list or the same model detail. The retry uses a fresh request under the current grant, and controls from earlier renders are disabled.

## Unified built-in management dashboard (#1135 / THE-183)

Operators signed in to `/management` get a six-section dashboard (Overview, Models, Providers & Routing, Proxy Tokens, Usage & Audit, Account) over the real management services: model metadata, usage and audit history with current-page CSV export, owned routing revisions and publication, and opt-in proxy-token issue/revoke. Every read and write keeps existing IAM, CSRF and durable audit. Quota/plan limits, provider health, proxy-token inventory, session inventory, owned-routing activation and offline import status have no backend; they are shown as not available. A trusted environment loader for the approved routing registry remains an open decision. See [plan](plans/1135-unified-management-dashboard.md).

## Private management built-in authentication (#1128 / THE-170)

The separate `start-private-management.ts` launcher defaults to built-in browser authentication without an issuer or Keycloak. Operators enroll existing active human principals; no default credentials, public signup or IAM grants are created. Passwords use versioned salted scrypt; opaque sessions have bounded capacity, login throttling, idle/absolute expiry, logout and restart invalidation. Credentials and required audit are durable; each authenticated read resolves fresh IAM. The initial browser surface provides own identity and the IAM-filtered model catalog only.

Explicit `oidc` selects the existing supported **Bearer API**, without authentication fallback. Interactive OIDC remains separate draft #1127. Existing public/proxy, bearer management and standalone SSO launchers retain their behavior. Trusted configuration supplies the HTTPS management origin. No provisioning, external exposure, provider work, deployment, cutover or merge is implied. See [contract](../contracts/builtin-management-auth.md) and [plan](plans/1128-builtin-management-auth.md).


## Independent management readback (#1138)

Built-in authenticated GET health and self reservation readback require separate default-deny health:Read and reservations:ReadSelf permissions; no production grants or inherited usage/configuration authority are added. Exact principal-scoped durable policy/count/exposure and approved fresh collector evidence remain timestamped observations, with mandatory audit, redacted fields and unavailable results for missing/stale evidence. Synthetic normal-entry tests cover default/explicit Deny, foreign scope, revoked sessions, audit failure, expired evidence, blocked/zero quota and cross-window monetary exposure. Infra loader provenance, scoped grants/database privileges, private ingress and operational cutover acceptance remain separate; UI cards and held bridges/items 348/349 are unchanged. See [contract](../contracts/management-readback.md) and [plan](plans/1138-health-quota-readback.md).


## Offline passive evidence library (#1142)

The optional #1144 extension correlates an accepted synthetic envelope with protected management audit using envelope, pinned binding and public-key digests. It preserves public redaction and legacy rows/reads with nullable additive schema, and fails closed on unavailable correlation storage. It confers no source authority or operational acceptance. See the [correlation contract](../contracts/synthetic-passive-health.md#optional-protected-correlation-1144) and [plan](plans/1144-offline-audit-correlation.md).

An opt-in synthetic signed-evidence library supports bounded cancellable reads and original-timestamp management snapshots, exercised through existing session/IAM and protected durable audit. It supplies no operational source approval, bootstrap, grant, provider access or activation. Repeated evidence references require presence and format but do not establish independent attestation. See [contract](../contracts/synthetic-passive-health.md) and [plan](plans/1142-bounded-offline-health.md).

## Validation-only owned startup boundary

An explicit validation-only owned runtime seam supports restricted startup against an already migrated, pinned target; it preserves the existing installed startup mode and enables no inference cutover. See [contract](../contracts/owned-validation-startup.md).

The Infra347 supervisor can explicitly select one closed owned-chat workload with a pinned embedded factory and validation-only same-target startup, or an explicit019-compatible feature-disabled rollback. Optional writers, SSO and alternate credentials remain denied. Operational authority and cutover remain separate. See [contract](../contracts/supervised-owned-chat.md) and [plan](plans/1156-supervised-owned-chat.md).

## Staged independent admission (#1165)

The opt-in independent signed-request gate is a defensive library only. It
requires durable one-use commit before a protected credential operation and does
not activate inference or establish issuer, key-custody or deployment authority.
Management-only startup remains separate. See
[contract](../contracts/signed-credential-admission.md).

The #1211 provider workflow automatically loads supported enabled account catalogs when Models opens after account save or enable. Administrators select persistent model enablement by checkbox; advanced direct registration and bounds remain in Models. Router identity, strategy, ordered/weighted candidates and fallback are configured in Routing & Fallback. Failed and empty catalogs remain distinguishable and existing registrations remain manageable.


## Router capacity (#1228)

Routers support up to 1,024 configured model candidates with ranking priorities 0–1,023, independent of request attempts (still 1–32), deadlines and liability admission. Save and stored reads round-trip 33 and 1,024 candidates. Existing configurations remain valid. Eligibility is evaluated before strategy selection and attempt truncation, so an eligible destination beyond position 32 can execute while attempts stay bounded. Both management surfaces support filtered bulk addition of eligible enabled models without changing account or model activation. See [plan](plans/1228-router-model-cap.md) and [contract](../contracts/self-service-models.md).

The #1228 maximum-identifier follow-up validates the expanded editable router envelope before committing under a 1 MiB Save bound; owned configuration/dry-run and routing/catalog reads use 4 MiB bounds. Jev locally enforces the Malkuth-2B 2–8 option limit (each <= 160 characters), 384 head-token and 512 rendered-token bounds, and 1200 complete-state characters, with explicit whole-pool fallback instead of sliced metadata; legacy 255-option audit/trace readback remains supported. See the updated self-service contract and verification.

The second #1228 review adds prewrite owned read/edit-envelope validation at 4 MiB and a 16 MiB aggregate preauthentication request-body reservation cap per private management listener. Boundary rejection stores no revision or publication change; reservations release on failure, and damaged duplicate model IDs preserve first-match behavior.

## Optional modality metadata reliability (#1233 / THE-243)

Optional shared classification storage must not make authoritative model/router saves or account revocation unavailable when its schema, grants or queries fail. Preserve mandatory audit and authoritative transaction failure behavior, surface local degraded metadata health without sensitive diagnostics, and bound repeated optional SQL waits. This reliability slice adds no endpoint, capability UI or embeddings execution. Existing model/router JSON and migration history remain unchanged; see [plan](plans/1233-metadata-isolation.md) and [contract](../contracts/self-service-models.md).

## Model health runtime and purpose separation (THE-281 Phase 2)

Self-service runtime projects Phase 1 `healthModality` and router `purpose`, enforces the strict chat eligibility gate without any legacy unknown/non-chat `allowUnclassified`/`chatOptIn` bypass, applies per-router candidate/purpose validation, and keeps non-chat purposes configuration-only. Unknown and non-chat models stay out of chat discovery, public catalogs and Jev shortlists; provider hard blocks always win. Optional model-health storage learns runtime failures/cooldowns with closed reason codes and read-only degradation; bounded audit-history verified-200 ranking requires numeric `httpStatus: 200` and current `routeVersion` plus the optional audit index. Durable writers suppress duplicate local blocking while retaining legacy fallback; audit persists only enum-only 404 diagnostics and successful `httpStatus: 200`, never raw upstream text. Existing IAM, limits, retry, billing and usage behavior, migrations and client fields remain unchanged; see [plan](plans/the-281-model-health-runtime.md) and [contract](../contracts/model-health.md).
## Thousands-scale provider catalogues (#1230)

Provider account saves attempt bounded discovery and populate Models with disabled registrations. Discovery and refresh add inventory without enabling models, assigning routers or removing disappeared records. Failed population preserves the saved account and reports an explicit retry state. Models owns enablement; Routing owns membership. Saved inventory and each router support up to 8,192 models; the independent 32-attempt inference ceiling remains unchanged. Both consoles retrieve saved registrations in pages of at most 100. Public OpenAI discovery remains unpaged and caller-specific. See [plan](plans/1230-large-model-catalogue.md).

## Capability, activation and routing eligibility (#1235 / THE-244)

Account discovery (#1239 / THE-250) defaults official direct OpenAI, Google and Mistral to all valid candidates, and other accounts to reviewed/free-evidenced candidates. Missing price stays unknown. Explicit per-account auto/all/reviewed preference is separate from billing and activation. Show all is temporary presentation only; every automatic sync caller respects policy and creates only disabled rows. Saved/legacy rows and routing order remain intact. See [contract](../contracts/discovery-policy.md) and [plan](plans/1239-discovery-policy.md).

Provider-declared capability, local endpoint compatibility, saved model activation and model-level routing eligibility are distinct observations. Models owns activation; Routing owns membership/selection; Playground offers current callable chat targets. Preserve Phase 1 chat/unknown compatibility and provider non-chat denial without non-chat execution or implicit activation/router changes. See [contract](../contracts/model-execution-eligibility.md) and [plan](plans/1235-capability-eligibility.md).


## Retired OpenRouter execution (THE-267 / #1253)

Known OpenRouter destinations, including explicit custom origins, are unavailable before provider secrets, DNS/network or reservation. Local /v1 and /api/v1 client compatibility and unrelated approved generic providers remain. Stored accounts, flags, models, metadata, mappings, audit/usage and ordered router definitions remain readable without rewriting rows or migrations. Active catalog, discovery/final-provider lookup and hosted dispatch are retired; an old binary can restore connectivity and needs a separate guarded rollback decision. See [plan](plans/1253-retire-openrouter.md), [contract](../contracts/retired-provider-destinations.md) and [ADR 0018](adr/0018-retire-openrouter-execution.md). This supersedes older hosted-provider requirements, not local wire compatibility, and makes no production egress claim.

## Item 1908: Jev fallback judgment and compatible 404 walking

Compatible non-OpenAI HTTP 404 responses now walk to the next admitted candidate for any complete bounded UTF-8 empty/plain/canonical or unique-key JSON object after a strengthened recursive forbidden-evidence scan; strict direct-OpenAI `model_not_found` verification remains unchanged. Explicit hard quota/payment 429 responses veto failover while transient 429/408/5xx/network/timeout failures before delivery continue. Complete 2xx empty/whitespace or proven service-error wrappers with no usage or delivered content carry a typed non-answer failover marker; malformed ambiguous bodies stop. Failed attempts persist observed numeric `httpStatus` 100–599 including failed 200, while succeeded rows stay strictly verified positive 200 and enum-only 404 diagnostics remain on failed 404 or legacy missing-status rows. Unverified retries keep `possiblyBilled: true`, missing/null usage and costs, and duplicate markers.

Self-service Jev Choice uses compact safe labels mapped locally to exact candidate IDs, a bounded 4-signal (`p`/`q`/`a`/`r`) state built from bounded recent outcomes, target state, optional `SELECT`-only model health and readable audit evidence, and measured `state-chars`/`head`/`rendered`/`options` caps without slicing rows. Optional typed reply judgment sends only fixed ordered service-error descriptors with a fresh 250 ms/custody/route-budget signal and at most one call per request. Confident `service_error_only` HTTP 200 responses are preserved and telemetry-logged by default; semantic retry stays behind the explicit default-false `allowSemanticNonAnswerRetry` option to avoid duplicate charges, and failed Jev judgment is always `unknown`. See [plan](plans/item-1908-jev-fallback.md).


## General-router catalog and closed providers (#1284 / THE-283)

IAMRouter removes the `#1281` Free-plan preference store, SQL contract, `freePlan` readback and `action:"free-plan"` save path, returning `400` without mutation for the old action and leaving optional legacy tables untouched. Stored provider metadata preserves all 42 kinds for historical rows, while the live catalog selects only A/A+B general providers and B-only providers with verified supported exact model pairs; checked-in reviewed catalog data is plain entries and currently empty pending the signed `freellmapi.co` roster. Closed C kinds (including `custom`) and retired D `openrouter` are blocked from registration, discovery, ranking and execution for both existing and new rows, with only readonly history, disable, delete/unrank cleanup, existing audit and canonical-origin checks preserved; B-only unverified rows cannot register, re-enable, rank or execute. Both consoles remove custom/free affordances/history badges and show `Unavailable` with disable/delete for historical rows; no FreeLLMAPI import/migration menu or new HTTP route is added. Rollout must inspect stranded accounts/routes and drain old binaries because rollback can reopen `custom` execution. See [plan](plans/1284-general-router-catalog.md), [self-service contract](../contracts/self-service-models.md), [discovery contract](../contracts/discovery-policy.md), and [retired destinations](../contracts/retired-provider-destinations.md).

## Google account default tier (#1287 / THE-291)

New Google AI Studio accounts default to `standard` / `payg` with no default quota cap instead of `free_tier` / `free` / 1,500 RPD. Explicit billing tiers and quota caps remain available and enforced, paid or unpriced Gemini models continue to discover, sync, enable and route normally, and Overview does not classify uncapped PAYG Google accounts as free-tier. Existing stored Google accounts are not migrated automatically and retain their saved tier and cap until individually updated. See [plan](plans/1287-google-default-general-tier.md).

## Cache read/write token accounting (#1297 / THE-290 PR 2)

Existing `usage_records.record` JSONB usage rows add optional nullable `cacheReadTokens` and `cacheWriteTokens` from already-normalized provider usage details; legacy rows without fields read as unknown (`null`), explicit `0` stays `0`, and unknown is never zero. Cache tokens never add to prompt/input totals and never change reservation, quota or billing estimate math. Management details, current-page analytics, provider usage summaries, JSON/CSV exports and sanitized routing traces expose reporting coverage, hit rate and matched-row token fraction, returning unknown on zero denominators and keeping possible duplicates separate without inferring savings. Existing permissions, audit and redaction remain unchanged; zero migrations are introduced. See [plan](plans/1297-cache-token-accounting.md) and [contract](../contracts/cache-token-accounting.md). PR 3 `THE-289` cache-warm affinity and PR 4 client-held opt-in session memory remain separate follow-ups.

## Cache-warm affinity (#1302 / THE-290 PR 3)

Owned self-service routes keep a bounded process-local `cacheWarm` LRU per runtime instance: 4,096 entries max, five-minute idle TTL with sliding refresh on completed successful reuse, true LRU eviction and HMAC-SHA256 keys/fingerprints from a per-instance random 32-byte secret scoped to tenant, principal, handle kind (`session` or `google-cache`), explicit opaque handle, account, origin, model, provider and credential/account revision. Only explicit validated handles activate it — an explicit body `session_id` (consumed locally and stripped before compatibility/dispatch) or an explicit `google_cache` reference handle; identical strings across kinds never share a key. Header-only `X-Session-Id`, absent handles, prefix hashes and body-content heuristics never activate or write the store. The store retains no raw session IDs, cache handles, API keys, prompts or response content in keys, entries, errors, logs, traces or audit/usage records. Optional `cacheWarm?: boolean` on candidate/Jev evidence provides a same-priority/same-tier tie-break only, never overriding priority, fallbackTier, a valid Jev winner, explicit strategy pins, IAM/Deny, health, quota, reservation or capability gates. Disabled, cooldown, quota-blocked/unavailable/unknown-quota, capability-mismatched candidates suppress warm preference before ranking without refreshing TTL/LRU; unsuccessful exits, upstream failure (4xx/5xx/network/timeout), binding fingerprint change, explicit Google cache delete, expired Google scope pruning/eviction and idle expiry invalidate immediately. No migrations, reservation/quota/billing/pricing changes or retired `openrouter` changes are introduced. See [plan](plans/1302-cache-warm-lru.md) and [contract](../contracts/cache-warm-affinity.md). PR 4 client-held opt-in session memory and router-policy affinity persistence remain separate follow-ups.

## Client-held opt-in Playground session memory (#1306 / THE-290 PR 4)

Playground browser memory is default off: zero storage writes occur until the user explicitly opts in, and storage lives under a principal-and-origin-scoped key with no shared global key or unsigned scope. Opt-in stores only bounded preferences and replay-safe conversation memory (at most `50` conversations and `524,288` bytes) using whitelisted chat-completion `role`/`text` turns and conversation title/target/system prompt; API keys, tokens, cookies, auth headers, provider blobs and traces are excluded. Restore validates byte size and message contract, rejecting/discarding malformed or oversized payloads safely. Turning opt-in off, Clear/Delete, saved-chat deletion, sign-out/401 or session clear removes the stored key immediately. Context-size limits still show the existing clear error before any model call with zero hidden summarization; no migrations, billing/quota/reservation/pricing or retired `openrouter` changes are introduced. See [plan](plans/1306-playground-session-memory.md) and [contract](../contracts/playground-session-memory.md).

## Stateless continuity, prefix cache stability and opt-in Google caching (#1288 / THE-290 PR 1)

Self-service routes pre-check direct adapter compatibility for every eligible candidate before strategy selection and dispatch, skip destinations that cannot preserve signed/provider-specific history, and reject cleanly with `400` when no candidate can preserve required semantics. One frozen canonical original request is sent unchanged to each attempt; partial Model A output is never appended to Model B. Generated provider bodies use deterministic static-first/dynamic-last field order while preserving caller array/property/schema order, exact OpenAI argument strings and signatures. Provider cache fields require verified origin, protocol and a documented cache-capable candidate model subset; unverified OpenAI-compatible hosts never receive OpenAI-only cache fields or Anthropic `cache_control`. Optional `google_cache` provides strictly opt-in, bounded (`60`–`3600` seconds, default `600`) explicit Google `CachedContent` create/reference with pinned `generativelanguage.googleapis.com` origin, disjoint cached prefix and generated tail (empty prefix rejects `400` before paid creation), owner-scoped `x-google-cache-handle` recovery header after creation even on later `502`, principal/account/model scope, explicit delete with `404`/`410` idempotency, and zero implicit or retry/failover creation/deletion. See [plan](plans/1288-continuity-prefix-cache.md) and [contract](../contracts/continuity-prefix-cache.md). PR 2 cache-token ledger storage, PR 3 `THE-289` cache-warm affinity and PR 4 client-held opt-in session memory remain separate follow-ups.

## Durable Jev selection evidence (#1289 / THE-289 PR 1)

Additive migration `022_jev_selection_evidence.sql` adds durable price, benchmark and quota evidence keyed by exact account, canonical trusted origin, stored base path and upstream model. Reviewed evidence can be imported or cleared only through the authenticated management API with a strict payload, ETag CAS inside the admission lock, dry-run preview, ARNs/IAM and same-transaction durable audit. Quota headers are parsed in a bounded distinct-value parser, delivered only on `2xx`/`429`, never stored raw, and coalesced in a bounded one-second unref'd writer with locked, snapshot-guarded writes. Missing, denied or malformed optional evidence storage degrades reads and returns `503` for management writes without affecting inference. Runtime selection wiring, UI and vision/tie-break behavior remain PR 2 scope.


## Jev selection evidence wiring, fail-closed vision and management panels (#1298 / THE-289 PR 2)

Self-service live inference consumes durable reviewed price, benchmark and quota evidence plus one grouped local-liability query; optional-table reads degrade independently to unknown, provider quota stays advisory, and quota observations from live `2xx`/`429` responses are persisted only with the captured account version while discovery, probes and Playground never write them. Image requests fail closed unless fresh provider-declared chat input includes `image` and the adapter is compatible, revalidating before each attempt and send across fallbacks and returning the existing unsupported response when no candidate remains. Equal-priority Jev Choice considers only the lowest eligible numeric priority and best fallback tier, rejects cross-priority winners, ranks tied candidates deterministically by reviewed evidence buckets with unknown last, keeps fallback-tier-first account round-robin diversity, verified ranking, soft-cooldown sinking, fallback-tier deferral grouping and complete independent fallback, and renders the compact 8-option selection-only state within the 350/400 compact token cap while reply judgment stays unchanged. Optional `cacheWarm?: boolean` on `JevOptionEvidence` carries the eligible THE-290 PR 3 LRU hint as the last evidence tie-break before ASCII ID. One shared process-local trace store carries bounded v2 selection rows and counts/caps/choice/margin/fallback; callers without `routing:ReadConfiguration`, including Playground and self-scoped trace reads, have rows stripped. EN/KO management panels show Providers `Observed quota` with stale-response account-switch guarding, Models `Reviewed rates and benchmarks` with preview then explicit import/clear bound to the preview ETag/inputs/target/action, and Routing `Signals sent to Jev` with an explicit same-priority control and singleton explanation that never auto-renumber saved priorities. No new SQL migration, hosted OpenRouter revival, production/LXC execution or calibrated Jev thresholds are introduced; see [plan](plans/1298-jev-selection-wiring-ui.md) and [contract](../contracts/self-service-models.md).

## Vision metadata enrichment and reviewed allowlist (#1309 / THE-289)

Ollama Cloud's dual `/v1/models` envelope merges matching rich `models` entries into `data` rows by exact identifier only, preserving provider-declared `input_modalities` (for example `gemma4:31b` image input), keeping text-only rows text-only, and skipping `supported_in_api: false` or conflicting declarations without cross-model mixing. Google, NVIDIA and Zhipu models whose official documentation attests image input gain an immutable server-side reviewed vision allowlist keyed by exact canonical origin, stored base path and upstream model ID, with citations, review dates and expiry that fails closed; reviewed evidence is never labelled as provider metadata or exposed to `/management.js`. Provider-positive evidence stays provider, explicit provider text-only/non-chat/non-image denials win, and only the exact live Google origin/stored base path whose API emits no modality field treats synthesized `["text"]` as eligible for a reviewed match. Both pre-selection and attempt/send rechecks use the same fresh resolver with zero new migrations and no billing/quota/reservation changes. See [plan](plans/1309-vision-metadata-enrichment.md) and [contract](../contracts/self-service-models.md).

## Routing quality enforcement (#1308 / PR 2)

Self-service inference and Playground can opt into routing-quality enforcement behind the explicit default-off `routingQualityEnforcementEnabled` boolean option; omitting or disabling it preserves prior task, ranking, capability eligibility, SQL and denial behavior byte-for-byte even with an empty manifest. When enabled, one local classification of the original ordered request text (including history, tools, images, explicit reasoning and truncation flags; never sanitized shared excerpts or image bytes; over 4,096 code points fail closed to unknown language) selects the trusted benchmark task and compact Jev task; explicit coding verbs/algorithm requests and explicit reasoning directives select their matching high `code`/`reasoning` task, and unambiguous output-language directives add required languages and trigger the Korean high floor. An immutable reviewed routing-quality manifest (`REVIEWED_ROUTING_QUALITY_CATALOG`, empty until owner-approved seeds exist) is joined in memory with the existing account-bound current benchmark by exact origin, base path, upstream model ID, revision and required task; missing, malformed, duplicate/conflicting (including duplicate rows preserved at the query boundary), future, expired or mismatched evidence always denies rather than relaxing to low or bypassing enforcement. Low tier is allowed only for anchored simple greetings and trivial easy prompts (single arithmetic facts and easy quoted translations) when verified language coverage exists, while ordinary standard chat including multi-turn English history requires verified mid, and coding, reasoning, vision/complex, mixed-script, and non-greeting or explicit Korean-output prompts require verified high tier with complete required languages; anchored standalone Korean greetings additionally require verified Korean coverage. A bounded process-local rolling map (20 attempts over five minutes, success-only nearest-rank p50/p95 rounded up to 100 ms, exact integer quarantine `n >= 5 && ok * 5 < n`, 1,024-key eviction keyed by digest of route fingerprint, exact binding revision and model ID) excludes terminal probe, local/pre-send, client-cancellation, overall-deadline and late Playground-success outcomes while keeping billing independent. Equal-priority ranking uses effective (capped) task benchmark, descending rolling band, local then provider headroom, cost, rolling p95 bucket, room, warmth and ASCII ID, while compact wire buckets and the existing 0.70/0.20 Jev thresholds remain unchanged. When every otherwise authorized, healthy, quota/runtime-eligible (including known sufficient already-fetched local balance and demand) candidate is quality-excluded, the audit reason stays `no-candidates` and the public response is fixed HTTP `403 no_eligible_model` with no model IDs or criteria; IAM-only denials remain `403 forbidden` and limits remain `429`. Gemini Google accounts remain standard/payg with no free-only filter. No new SQL, migrations, durable counter, durable trace option/probability schema, or reviewed model seed rows are introduced; PR 3 compact Jev calibration/trace work and owner approval of seed coverage, denial wording/status and staged activation remain separate gates. See [plan](plans/1308-routing-quality-enforcement.md) and [contract](../contracts/owned-routing-audit.md).

## Reviewed routing exclusion veto activation and quality switch (#1320 / PR 3A activation)

The shared non-chat modality gate (`isExcludedNonChatLiveModelId`) is always on without any flag, while `#1315` routing-quality enforcement stays default off behind `routingQualityEnforcementEnabled?: boolean` and the new server-side `IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED` environment variable (strict exact `"true"` enables; omitted, empty, `false`, or invalid values keep it disabled). Both production constructors (`builtin-management-runtime.ts` and `live-gateway-database-bindings.ts`) pass that default-off option into `createSelfServiceRuntime`. The explicit reviewed exclusion veto catalog (`REVIEWED_ROUTING_EXCLUSIONS`, injectable via `reviewedRoutingExclusions` and defaulting to the frozen catalog containing `allam-2-7b` at `https://api.groq.com`, `/openai/v1`) is always active independently of quality enforcement: active or fail-closed exclusions are filtered before Jev shortlist/selection with one clock per pass and rechecked at admission before liability or upstream send, with zero reservation lookups for initially vetoed pools and zero liability or sends for bindings vetoed at attempt admission; only-vetoed pools return fixed HTTP `403 no_eligible_model` with no model IDs or criteria, IAM-only denials stay `403 forbidden`, and the same model ID on another origin or base path is unaffected. `nano-banana` image heuristics now match only the final slash leaf in both classifiers, so `nano-banana/gpt-4o` and `gemini-nano-banana/gpt-4o` remain chat while `nano-banana-pro-preview`, `gemini-nano-banana-2.1`, and `gemini-nano-banana-3` remain image/excluded. `isReviewedRoutingExcluded` uses a single clock per call by recompiling a mismatched compiled snapshot at `input.nowMs`, and duplicate/conflicting exclusion records fail closed even when expired or future. No DDL, migrations, durable-session changes, Jev thresholds, or PR 3B compact state/trace schema are included. See [plan](plans/1308-reviewed-routing-seeds.md).
