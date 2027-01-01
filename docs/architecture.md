## Guardrail egress integration (#1322 / THE-300 Lane C2)

The optional `guardrailEgress` port in [the gateway contract](../contracts/guardrail-egress.md) defaults off. No process bootstrap, migration source or database grant changes. The server binds authenticated identity and actual router/account IDs to the Lane A context. C1 screens authorized candidates before ranking and returns original indexes. Every attempt repeats admission inside its owning transaction after existing account quota and intent checks. A single transaction-bound Lane B ledger and SQL executor own the reserve savepoint. Any failure rolls back that transaction, including new alert keys. Only a committed fresh hold may dispatch. The runtime rechecks the target, policy revisions and retention evidence before credentials and send. Usage handoff uses a fresh settlement transaction and retains unknown liability when billing is incomplete.

Strict requests bypass unverified Jev Choice and judging, including descriptor-only calls. The planner uses local priority fallback with existing health, deferral, veto and retry constraints. Management checks effective policy before live previews and connection tests. Stored cache creation and references are blocked under strict ZDR. Authorized cleanup stays separate. The optional management operations port uses the existing Routing IAM actions, compare-and-set, same-transaction readback and audit. Lane D owns UI and endpoint composition. Lane E can consume a scoped HMAC digest on the planner input. It currently changes no ordering or session state.

## Account discovery policy (#1239 / THE-250)

Raw cached discovery is independent of account policy. Recommendation projection and common synchronization re-read the optional v1 account override. Reviewed selection uses explicit zero-price evidence, exact-ID deduplication, deterministic sorting and a 500-candidate cap; official direct OpenAI/Google/Mistral have no additional curated cap. Optional reads are bounded and isolated; explicit writes and audit are authoritative. A validated cascading account FK protects old/new lifecycle cleanup. No primary JSON key or runtime migration changes. See [contract](../contracts/discovery-policy.md) and [plan](plans/1239-discovery-policy.md).

## Isolated opt-in embedding execution (#1237 / THE-245)

Separate optional embedding binding/routing tables preserve exact b7dbba81 chat-reader compatibility without new migrations or chat JSON keys. An explicit trusted flag adds the authenticated `/v1/embeddings` boundary; default-off does not query those tables. The same flag exposes the separate default-off `GET /v1/embeddings/models` catalog, which authenticates, rechecks current identity/policy and model/provider IAM for a current enabled routed OpenAI binding, returns only fixed safe `embedding/default` metadata (empty with zero authorized bindings), commits required `models-listed` audit with fail-closed 503, uses `Cache-Control: no-store` on every success/error response including Node fallback, and never resolves secrets, contacts providers, reserves liability or writes usage. `embedding/default` is reserved unconditionally against chat resolution and listing so public chat catalogs stay strictly chat-only and chat routing refuses the alias before Jev or inference. The embedding adapter uses strict bounded JSON/model/vector validation, existing pinned public-network guards, the owned-route executor, envelope custody, shared account quota/liability admission and mandatory durable reservations/usage/audit. Fallback stays within exact text-embedding-3-small/1536 bindings and stops after any possible upstream contact. Local endpoint support uses a distinct embedding eligibility derivation; existing chat eligibility and catalogs remain unchanged. See [contract](../contracts/opt-in-embeddings.md), [plan](plans/1237-opt-in-embeddings.md), and [verification](verification/1237-opt-in-embeddings.md). THE-244 is the sole code dependency; optional SQL reliability PR #1234 remains separate.

## Model listing and removal (#1225)

A self-service model listing loads definitions, routers, catalog aliases and the published configuration once, plus one read per provider account in use, and passes that snapshot to `resolve()`. IAM for the entry, each candidate model and each provider is still evaluated for every entry. Execution passes no snapshot, so a chat request reads current data on every resolution. Bulk removal and router saves take the same configuration lock; a ranked model is therefore refused on the server and not only in the browser.

# Architecture Draft

## Model table composition (#1222)

The serializable `mountModelRouterPanel` controller supplies the same native semantic table and selection primitives to both management surfaces. It retains the existing write lane, 128-model batches, readback validation, permission checks and server limits. Selection is separate from enablement and keyed by stable binding identity; filtering changes only which rows select-all targets. A scroll region retains native table semantics on narrow screens. The React design-system wrappers retain Radix behavior and share explicit button type, header scope and mixed-checkbox presentation defaults. This changes presentation, not the gateway or persistence architecture.

## Self-service dialects, discovery and ranking (#1217)

`self-service-dialect.ts` maps an account to one wire dialect, and `bindAdapterRequest` attaches that dialect's fixed path and header to an already resolved public address. All dialects therefore share DNS pinning, TLS verification, credential custody, leak checks and failure classification. Discovery has a separate admission window, a six-request semaphore and a process-local cache keyed by a credential digest. Router rank uses the existing candidate stage; no second ranking store exists. `mountModelRouterPanel` serves Models and Routing & Fallback in both consoles, and `mountPlaygroundPanel` serves the Playground (#1218). The earlier shared controller is removed.

## Explicit self-service execution boundary (#1211)

Account eligibility is computed by the same backend validator used for registration/discovery and returned as redacted diagnostics. API-key/keyless JSON compatibility is checked separately from protocol naming. Browser errors map reviewed reason codes to local messages; operational exceptions and upstream bodies remain private. Durable audit appends require the writer's narrow `SELECT(event_id)` privilege. See the [diagnostic contract](contracts/self-service-registration-diagnostics.md).

The serialized built-in dashboard and React workspace mount the same self-contained self-service browser controller using their existing private request adapters. Session capabilities gate composition, not authorization; the backend remains authoritative for reads, mutations and inference. The controller keeps drafts local, uses only dedicated registration/router/live endpoints, confirms saved state, and discards late rendering after disposal. Other routing/Jev settings remain separate from callable-router Save. No backend execution boundary changes in Slice 2.

The Playground chat is one framework-free module, `src/management/playground-panel.ts`, used by both management surfaces (#1218). The built-in console serializes it into `/management.js`; the workspace mounts it from a thin React view. It receives the request, storage, clipboard, navigation and translation functions from its host, renders model Markdown as DOM nodes and never as HTML, and keeps conversations in a per-principal memory session. An explicit default-off opt-in may mirror bounded replay-safe conversation data to origin-and-principal-scoped browser storage with validation and immediate wipe on opt-out, delete, clear or sign-out. It adds no inference path: every message is one nonstream call to the existing Playground action, with the target list narrowed by account eligibility and the IAM-filtered model list. If either list is missing or malformed, no target is added: a first load offers nothing and a refresh keeps the last validated targets. The dry-run and trace APIs remain, without a form on this page.

Additive migration 021 stores registered model definitions, one CAS-protected router-model configuration, durable management metadata audit and unverified per-attempt liability. Existing encrypted provider account/envelope custody remains the only key source. The self-service runtime is explicitly composed beside the existing attested runtime, sharing the common HTTP parser, authentication, owned strategy coordinator, gateway audit, usage ledger and configured principal reservations. Neither path falls through to the other on an alias collision or failed authority. DB-backed approved choices and runtime model discovery refresh without per-model deployment artifacts. Public HTTPS DNS pinning and strict body/deadline bounds protect discovery and inference; the live management Playground calls the same self-service execution pipeline. See [ADR 0017](adr/0017-self-service-execution-boundary.md) and [contract](../contracts/self-service-models.md) for the owner-approved unverified-settlement boundary and one-time service opt-in.

## Router preset catalog (#1209)

Built-in routers are immutable management templates over the existing source-bound owned-route contract, not implicit runtime model registrations. Shared workspace helpers instantiate approved candidates; the serialized built-in dashboard maintains the same mapping without external imports. Optional private names leave aliases and dual-ID IAM unchanged. Empty owned selections allow removal of the last custom router and remain deny-only. Atomic Save, immutable revisions, audit, CSRF and CAS are reused. See [ADR 0016](adr/0016-router-presets-as-templates.md) and [contract](../contracts/routing-settings.md).

## LXC 125 composition (#1202)

Explicit empty deployment destination/provider-reference lists are valid deny-only
scopes (#1207); the existing approval checks cannot authorize a destination or provider
outside either list. Empty health collection performs no source reads and retains
cancellable polling. An unpublished configuration produces the same absent snapshot
and empty model list in inference and management. No alternate catalog or synthetic
approval is introduced. All installed schema, privilege, binding and Jev metadata
checks still run. The image additionally packages the explicitly selected combined
executable, preserving its standalone default entrypoint.

The trusted factory owns the #1201 authority adapters, cancellable status collector
and one restricted inference connection. Installed-only startup pins the migration
bundle and validates existing history without DDL. The exact runtime catalog is shared
by inference and built-in management, whose separate writer ports stay unchanged.
The dedicated combined executable pins distinct loopback inference/management ports,
starts management after inference and closes inference on management failure.
FreeLLMAPI has an independent service lifetime. No runtime source writes, environment
credential seeding or separate custody broker are added. Production manifest/role,
source provenance and ingress/rollback acceptance belong to Infra's later deployment.
See [contract](../contracts/lxc125-gateway-deployment.md).

## Live gateway authorities (#1201)

Optional PostgreSQL authority tables have independent administrator/status/billing
writers and narrow runtime readers. Approved runtime snapshots pin complete current
IAM; the existing catalog enforces sourceAlias and destination scope. Original status
observations feed the existing collector with explicit lifecycle. Independent final
billing evidence matches durable reservation bindings with audited unique receipt/attempt
pins. No usage estimate is billing authority. The adapters supply existing database-owned
startup ports; actual source provenance, grants and complete service/management/ingress
composition remain #1202. See [contract](../contracts/live-gateway-authorities.md).

## Database-owned gateway composition (#1200)

The explicit process mode composes existing encrypted storage and owned runtime
without a separate key broker. A DB credential allowlist excludes the reservation
binding and Jev references. The Jev loader rechecks its captured configuration in a
read-only repeatable-read token-decryption snapshot, withholding credentials after
endpoint drift without adding UPDATE privileges for credential reads.
Approval, health and settlement sources remain mandatory injected authorities.
The helper exposes the same catalog for a future combined management bootstrap;
standalone inference startup owns only its listener and migrated connection. See
[contract](../contracts/live-gateway-database-bindings.md).

## Shared named routing settings (#1195)

The configuration executor adds an atomic settings Save over immutable revision storage and publication CAS. It preserves the existing Write and Publish IAM checks and records selection under the existing publish audit operation; no migration or gateway-mode inference is added. Current settings reads derive unsaved private/default-priority chains from the validated registry only before first selection. The owned catalog's existing approval, IAM and health logic is shared between inference and an explicitly bound management catalog. Optional legacy adapters preserve existing execution paths while duplicate aliases fail closed. The optional fresh Jev Choice loader reuses configured Choice clients with bounded consent-aware state and never falls back to the old endpoint on a wired loader failure. Runtime composition, custody, approval and reservation prerequisites remain explicit. See [contract](../contracts/routing-settings.md). Both management surfaces use a settings Save workflow with revisions kept internal. Authorized catalog-to-editor links reuse the same selected model IDs; read-only Models does not read private configuration.

## Phase 1 multi-stage fallback routing, encrypted DB lookup, dry-run planner, and v4 console (#1178)

Owner-approved `bb31ad4d` updates the opt-in owned routing path (`invokeOwnedRoute`, `createPostgresOwnedChatHandler`, and `createDurableReservations`) to perform automatic multi-stage failover on retryable upstream failures (HTTP 429, 5xx, and network/timeout errors) before any content is delivered to the client, while stopping immediately on non-retryable client errors (`400`, `401`, `403`, `404`, `422`), post-content delivery failures, caller aborts, and audit/usage barriers. A pure deterministic planner (`src/routing/plan-route.ts`) is shared between live inference and `POST /management/v1/routing/dry-run`, supporting ordered stages, stage-level Priority, Weighted, Latency (measured EMA), and Jev Choice strategies, failure-cause-aware Cooldown & Circuit Breaker state (`src/routing/target-state.ts`), `maxAttempts`, and total deadline budgets. Opt-in just-in-time encrypted PostgreSQL provider credential resolution (`src/gateway/encrypted-provider-secret-resolver.ts`) wires `createEncryptedProviderStore` behind explicit custody configuration with fail-closed behavior and immediate buffer clearing. Structured non-secret per-attempt routing traces (`src/routing/routing-trace.ts`) and the v4 Routes & Fallback Chain Editor plus Test / Dry-Run Playground are wired into both the built-in management dashboard and shadcn workspace. See [plan](plans/1178-phase1-routing-improvements.md) and [encrypted provider storage contract](../contracts/encrypted-provider-storage.md).

The opt-in [custodied management executable](../contracts/custodied-management.md) (#1162) binds protected actual-target inputs, the shared1150 lifecycle lease and retained table-DDL locks before exact019 structure/no-inheritance preflight and loopback readiness. Existing builtin audit/session/commit guards and live authority checks apply through serving; default entrypoints are unchanged. Ongoing DDL/role/function/sequence custody, protected service delivery, reader target-function grants, first-human IAM, private TLS and a distinct management recovery release/restore ceremony remain approval gates. No image/VM activation is implied.

## Isolated provider envelope storage (#1160)

The opt-in storage adapter uses authenticated versioned envelopes and external bootstrap wrapping keys. Its optional SQL is absent from runtime migrations, and no inference composition imports it. If activated, gateway decryption authority expands the trust boundary and process compromise defeats in-process controls. Independent issuer signatures can preserve separate issuance without a new service, but custody, exact request binding, atomic one-use consumption and activation remain unresolved. Production protected wrapping-key delivery is unconfirmed. See [contract](../contracts/encrypted-provider-storage.md) and [plan](plans/1160-encrypted-provider-storage.md).

The #1150 reference supervisor uses one persistent local target gate/journal alongside a dedicated actual-target PostgreSQL advisory session. Unique operation DB LOGINs and exact labeled Docker workload identities permit independent process/connection fencing; failed confirmation blocks replacement even after advisory-lock reacquisition. The supervisor runs inside a Docker internal network and owns loopback ingress and restricted daemon/configuration capabilities. #1152 validates a required exact HTTPS `managementOrigin` (maximum 2048 characters) and passes it unchanged through the fixed container environment into the built-in factory; TLS/proxy mapping remains separately approved infrastructure. It is single-host synthetic reference scope; production authority and multi-host/crash recovery remain held. See [contract](../contracts/offline-supervision.md).

The #1146 isolated offline host wrapper verifies an immutable local Docker image ID and runs that exact ID with pull disabled. Its in-image entrypoint uses the complete SQL loader, independently pinned bundle digest and shared canonical history comparison in a read-only transaction. A process-local bootstrap handoff passes the same validated connection to the unchanged raw private launcher. Pending/unknown/mismatched history fails before launch; migration execution is separate. This point-in-time gate does not fence concurrent migrations, attest optional writer/health targets, gate historical/raw bypasses or approve production composition. See [contract](../contracts/offline-private-launch.md) and [plan](plans/1146-offline-launch-preflight.md); all prior operational holds remain.

The #1148 schema validators use zero-column, zero-row SELECTs on their fixed relation identifiers to retain AccessShareLock until transaction end with one-column SELECT privileges; the catalog/constraint and history checks are unchanged. This reduces payload privileges while exposing the granted column values and row counts. A deployment-owned database fence must cover preflight through service shutdown versus all migration steps; no application lease API exists. Raw direct launch is unsupported, but packaging/admission enforcement and the production grant approval owner remain unresolved. See the [privilege/fence plan](plans/1148-offline-privilege-fence.md) and [contract](../contracts/offline-private-launch.md).

## Offline NVIDIA GLM request preview (#1140)

The isolated pure request projection has no transport, runtime, registry, grant or admission dependency. It preserves PR1056's source-pinned Nemotron codec and all safety holds. Separate external synthetic proposal checks do not attest provider accounts or actual served models. See [contract](../contracts/nvidia-glm-offline.md).

## Homeserver Jev Choice routing (#1134 / THE-181)

The opt-in owned-routing gateway (`IAMROUTER_ROUTING_MODE=owned`) now wires `createJevStrategy` and `createSanhouseTransport` (`https://jev.sanhouse.kr/v1/decisions`) into `createPostgresOwnedChatHandler`, `startPostgresOwnedRoutingGateway`, and `runGatewayService` while keeping `jevEnvironment` defaulted to `production` (closed). Legacy `catalog_routes` and hosted TypeSafe routing (`src/routing/jev-managed-routing.ts`) remain unchanged. `schemaVersion: 1` owned configurations gain backward-compatible support for `strategy: 'jev-research'`, `research.enabled`, deployment-attested `research.credentialRef` (verified against `registry.jev` at fixed origin `https://jev.sanhouse.kr`), configurable `minProbability`/`minMargin` heuristics (defaults `0.7` / `0.2`), and bounded optional candidate `description` (`<= 256` chars). Pre-filtering (model, transport-provider, and final-provider IAM, fresh health, capability/size bounds, and atomic durable reservations) runs before Jev. `src/routing/jev-request-state.ts` builds bounded, credential-redacted request state and non-prompt signals (`hasTools`, `hasImage`, `messageCount`, `estimatedContextTokens`, `isToolContinuation`, `requestedMaxOutput`), omitting messages unless `sharePrompt: true`. Single-candidate sets and `role === 'tool'` continuation turns short-circuit without calling Jev. `createSanhouseTransport` validates the exact HTTPS endpoint, rejects redirects, disables retries, enforces a bounded 64 KiB response cap before `JSON.parse`, and falls back deterministically to administrator priority order (`eligible[0]`) on any error, timeout, unknown option, or threshold miss without re-normalizing probabilities. See [plan](plans/1134-homeserver-jev-routing.md), [owned-routing contract](contracts/owned-provider-routing.md), and [configuration contract](contracts/owned-route-configuration.md).

## Offline protected import executable (#1124)

The local entry point consumes one bounded stdin request and an explicit reviewed operator
module. A `SET TRANSACTION READ ONLY` complete `001..019` migration-history check precedes
the unchanged protected import bootstrap; the same exact history is re-verified inside every
bootstrap transaction, including the serialized mutating store transaction that runs the
017 reopen gate, so history changed after preflight fails closed. Signal handlers interrupt
a blocked stdin read and stay attached until cleanup completes. Literal-true reference checks, existing
authentication/human binding and current dual IAM permissions retain their authority; no
migrations, trust, grants, secrets, routes or listeners are created by the executable. See the
[operator contract](../contracts/protected-import-operator.md).

## Built-in management dashboard (#1135 / THE-183)

The built-in management handler gains eight session-authorized domain routes. `builtin-management-operations.ts` adapts them to the existing usage history, audit history, model catalog projection, owned-configuration executor and token-management services through actor-based entry points, so the cookie session supplies the policy context instead of a Bearer token. Writes use optional separate writer ports. The browser dashboard is typed TypeScript serialized into `/management.js`; no build step or static path is added. Gateway activation of owned routing remains out of scope.

## Opt-in built-in private management (#1128 / THE-170)

The separate private management executable chooses `builtin` by default and delegates explicit `oidc` to the unchanged bearer management service, labeled **Bearer API**. It imports none of draft #1127's interactive BFF code. Existing public/proxy and standalone SSO launchers retain their prior contracts. The new built-in composition owns one loopback socket and an autocommit PostgreSQL connection, validates installed credential/audit contracts before listening, and runs no DDL or enrollment at startup. Trusted configuration fixes its HTTPS origin and Host; forwarding headers are not authority.

Operator enrollment binds a versioned salted Node scrypt record to an existing active human with one atomic credential/audit statement. Password stdin is bounded and private. No public signup, default account or automatic IAM policy exists. Process-local opaque sessions are bounded by capacity, wall and monotonic idle/absolute deadlines, credential revision and current human status; restart invalidates all sessions. Every private read reloads complete IAM attachments. Model discovery reuses existing catalog parsing and model/final-provider candidate authorization; no upstream invocation is reachable. Mandatory nonsecret PostgreSQL audit precedes login cookies/private responses. Logout destroys local authority before its required audit append.

The separate bounded socket adapter preserves raw canonical targets, exact Host, singleton headers, fixed trusted request origin, bounded nonstreaming bodies and response cancellation. The fixed browser shell uses same-origin Fetch Metadata/private request markers, mutation Origin/CSRF checks and Secure/HttpOnly/SameSite=Strict host-only cookies. Private TLS ingress, actual target-browser acceptance and independent exact-head review remain separate gates. See [contract](../contracts/builtin-management-auth.md), [operator guide](guides/builtin-management.md) and [plan](plans/1128-builtin-management-auth.md).

## Offline Gemini 3.5 proposal (#1046 / THE-63)

The isolated preview has no runtime dispatch, credentials or registration wiring. Model-specific request projection is distinct from response compatibility, authorization and billing evidence; see [contract](../contracts/gemini35-offline-candidate.md). Historical PR1042/inventory and THE61 transport-cleanup limits are unchanged.

## Installed owned composition (#1037 / THE-53)

The supported gateway executable accepts explicit IAMROUTER_ROUTING_MODE=owned and a separate createOwnedGatewayPorts factory using the reviewed versioned approval/health, binding-key, secret and settlement interfaces. Legacy remains the default; invalid modes/bootstrap fail startup and missing/invalid/stale request evidence fails closed without legacy fallback. Both compatible chat bases retain full model/transport/final-provider IAM, Default Deny, real reservations, durable audit/accounting and no uncertain replay. Production-only local artifact verification uses installed disposable PostgreSQL, synthetic loopback providers, authenticated success, denial/evidence failure and clean shutdown; this does not certify production provisioning, container/platform digests, live providers, all client cases or complete OpenRouter compatibility. See [plan](plans/1037-installed-owned-gateway.md), [service guide](guides/service.md#explicit-owned-routing) and [contract](../contracts/gateway-service.md).

## Configuration revision navigation (#641 / THE-48)

The opt-in configuration read service exposes bounded descending keyset metadata pages under the existing active-human SSO, explicit ReadConfiguration policy and mandatory audit transaction. Only numeric revision IDs and creation times are selected; list reads do not load configuration JSON or registry secrets. Cursors carry a validated page size and existing revision position, grant no authority and provide no multi-page snapshot guarantee. The management panel replaces each page, invalidates stale controls and requires an exact revision read to obtain current publication CAS metadata. No schema migration, write grant, provisioning, gateway activation or runtime-readiness claim is added. See [plan](plans/641-configuration-revision-navigation.md) and [contract](contracts/owned-route-configuration.md).

## Owned text stream composition (#1023 / THE-36)

The owned lifecycle supplies authorized direct/OpenRouter attempts to shared text delivery checks and the existing bounded HTTP coordinator. It never nests a second routing executor. Runtime capability is mode-specific and captured in the existing immutable request/approval binding; final usage/DONE follows real handoff, required audit, current authority and active completion. Client cancellation aborts upstream and pending output, retaining uncertain usage/liability without replay. Function streams/tool continuations and operational provisioning remain separate. See [plan](plans/1023-owned-text-stream.md) and [contract](../contracts/owned-runtime-gateway.md).

## Explicit owned nonstream composition (#1021 / THE-33)

The separately selected PostgreSQL owned handler reuses the common HTTP parser, current proxy/IAM attachments, discovery formatter and completion/error projection. A coherent publication/revision read is re-attested against a strictly copied administrator runtime artifact; fixed origins, destination/capability/input/output/limit evidence and matching automatic health govern eligibility. Private single-use references and a keyed bounded-request binding are internal authority. Discovery branches before admission and never consumes quota/money; actual invocation reserves the complete eligible set once, commits exact candidate intent before secrets/fetch and rechecks authority across awaits. Existing adapters dispatch one fixed direct destination or singleton-bounded OpenRouter attempt, with one managed usage identity per real durable slot.

```mermaid
flowchart TD
  A[Authenticated principal] --> S[Approved published scope]
  S --> I[Model, transport and final-provider IAM]
  I --> E[Capability and fresh health]
  E --> D[Authorized discovery: no reservation]
  E --> R[Bounded invocation and real admission]
  R --> T[Fresh authority and committed intent]
  T --> P[Registered adapter]
  P -->|known completion| U[Usage handoff and required audit]
  P -->|uncertain| X[Unknown handoff and cleanup: no replay]
  U --> C{Active completion succeeds?}
  C -->|yes| O[Successful HTTP response]
  C -->|no| F[Withhold success and retain liability]
  X --> F
```

`completeActive` verifies current policy/owner/lease and committed successful handoff in one transaction, refreshing time after ledger reads. Idempotent cleanup remains available after failure/expiry and never becomes success authority or a TTL write-off. Completion promises are retained before awaiting, preventing automatic mutation replay after an uncertain acknowledgment. Default listeners/catalogs are not converted; tools/streams, operational source/key/invoice provisioning and installed/distributed acceptance remain parent work. See [contract](../contracts/owned-runtime-gateway.md), [plan](plans/1021-authenticated-owned-text.md) and [ADR0011](adr/0011-separate-successful-completion-from-cleanup.md).

## Automatic health collector boundary (#1019)

The opt-in server-owned collector captures a fixed destination registry and explicit versioned health policy. Passive ingestion and an abortable sequential status polling loop produce bounded in-memory evidence; source timestamps govern freshness. One pending status read per destination, capped exponential failure backoff and generation fencing prevent overlap or late-response resurrection. No fetcher, inference, secret, ledger or gateway port exists. An injected status reader must use approved non-inference metadata with exact destination scope; integration and source provisioning remain separate. See [contract](../contracts/automatic-routing-health.md) and [plan](plans/1019-automatic-health.md).

## Durable reservation infrastructure (#1016)

The opt-in service locks a permanent principal-policy row for admission, intent, usage handoff, settlement and recovery. Empty migration tables add no default allowance. Complete candidate exposure, cross-window uncertainty and current-window settled debit are counted with exact decimal arithmetic. Opaque owner tokens fence execution; start intent commits before adapter entry. Handoff composes the existing immutable usage ledger and allowlisted reservation audit into the same existing transaction connection. Expiry/recovery revoke execution and release only never-entered slots. Trusted evidence resolution remains separate from provider reports; overrun is preserved and blocks admission. The service independently applies existing model, transport and final-provider IAM. Authenticated HTTP/stream composition with the merged opt-in core and policy/bound provisioning remain separate work; using only the old core reserve/complete port is insufficient. See [contract](../contracts/durable-reservations.md).

## Separate owned-configuration publication (#641 / THE-17)

Approved-registry discovery (#1026 / THE-40) is a strict alternative body on the existing read operation. It reuses current SSO/IAM and the transaction-aware trusted loader, validates and deterministically orders reference-only metadata, and requires the existing read audit before returning the snapshot version and choices. No database migration, parallel permission path, secret resolution, external discovery or gateway behavior changes are introduced. Subsequent writes/publication retain current-registry attestation. See [discovery plan](plans/1026-approved-configuration-discovery.md).

The opt-in administration panel reads that snapshot through its existing authorized request port and keeps approved references only in ephemeral registration state. Complete new revisions use the existing create endpoint; saved configuration is projected without references and requires a subsequent read before existing publication CAS review. Denial/disposal clears drafts and cancels pending discovery/create; uncertain create acknowledgements never automatically retry. No backend, authentication acquisition, gateway or deployment integration is added. See [registration plan](plans/641-first-registration.md) and [UI contract](contracts/owned-configuration-viewer.md).

An opt-in SSO management handler/server composes current human bindings, IAM attachments and a dedicated transaction-capable PostgreSQL connection. Additive migration 015 stores immutable complete revisions, a singleton publication pointer with monotonic generation, and allowlisted administrative audit. Trusted deployment supplies a versioned exact provider/host/credential-reference/mapping registry through a transaction-aware loader; HTTP cannot self-attest. Mutation and audit commit atomically; CAS locks the pointer and rollback revalidates. No existing gateway, catalog/discovery or IAM pointer is changed. The merged owned core remains an opt-in library; activation, runtime translation, reservations and owned-event projection are separate prerequisites. See [contract](contracts/owned-route-configuration.md) and [plan](plans/641-owned-route-configuration.md).

## Opt-in owned routing core (#7 / THE-10)

`invokeOwnedRoute` snapshots registered destinations, reuses model/final-provider IAM and additionally checks transport-provider IAM, filters trusted eligibility evidence, obtains a required all-attempt reservation and invokes a common bounded strategy. Administrator priority and code-unit ID order provide deterministic default/fallback. Dispatch uses existing direct/OpenRouter adapters and managed audit/usage execution, with singleton verified OpenRouter provider bounds and response-start replay barriers. No existing gateway path is changed; persisted configuration, concrete reservations, gateway/stream composition and UI remain prerequisites. See [contract](contracts/owned-provider-routing.md), [plan](plans/7-owned-provider-routing.md), and [ADR 0009](adr/0009-owned-provider-routing.md).

## Model-response v4 provenance review (#543)

Use the existing structural projector/fixed-source transport without widening traversal or ignoring nullable keys. Pair the response pin v4 with its validator gate; remove only the seven reviewed markers and refresh its canonical source/projection digests. Restore markers in independent tests to reconstruct the complete previous digest. Other five pin bytes, all runtime source and operational schemas remain unchanged. See [plan](plans/543-model-response-drift.md) and [contract](../contracts/model-response-schema.md#reviewed-version4-checkpoint-543).


## Unified nonstream fingerprint projection (#542)

The existing post-persistence completion projector now handles unknown fingerprints on both bases and no longer takes an error-format parameter. Both success branches still use it after required accounting/audit. Clone only for missing fingerprint or incomplete usage, preserving frozen originals and supplied metadata. Error formatting, opaque values, native validation and streaming remain separate and unchanged. See [plan](plans/542-legacy-fingerprints.md) and [contract](../contracts/compatible-completion-fingerprints.md#both-base-unknown-fingerprint-projection-542).


## Both-base nonstream usage projection (#540)

The existing post-persistence completion projector now checks numeric usage on both chat bases. Clone only when omitting an incomplete usage object or applying the existing /api/v1-only missing-fingerprint projection. Preserve the original normalized response/accounting input, complete counters/categories and legacy fingerprint/error behavior. No adapter, stream, dependency, pin, storage or ledger changes. See [plan](plans/540-legacy-usage.md) and [contract](../contracts/compatible-completion-usage.md#both-base-numeric-usage-omission-540).


## Correlated tool-result name normalization (#538)

The shared pre-await history snapshot tracks pending call ID to function name. Optional own tool-result names must match that mapping and are stripped before constructing the immutable internal ChatMessage. Native preparation and delegated wire shapes are unchanged; client hints grant no new destination or execution authority. Pinned development-only OpenRouter AI SDK probes use actual local sockets with bounded retries/steps and fixed approved upstream fixtures. See [plan](plans/538-ai-sdk-workflows.md) and [contract](../contracts/ai-sdk-client-workflows.md).


## Anthropic response-tier normalization (#536)

A shared narrow reader captures only the own primitive usage.service_tier separately from the token counter. Native JSON normalization projects it onto service_tier; native text/function SSE consumers retain initial/later reports in summary state without adding it to content deltas. Omitted updates retain state, explicit null replaces it, and malformed selected values use existing private failure/possible-billing paths. The common compatible SSE encoder retains a tier-only final metadata frame even when counters are absent/incomplete, without a fabricated usage object. Required audit/usage still precedes final metadata. No request admission, dependency, pin or operational schema changes. See [plan](plans/536-anthropic-served-tiers.md) and [contract](../contracts/service-tier-requests.md#reported-anthropic-response-tiers-536).


## Anthropic service-tier preparation (#534)

The common registered direct transport admits only auto/default for Anthropic before credentials. Its native body builder preserves auto and translates explicit default to standard_only. Existing immutable primitive capture, host/model/output-cap/version headers and all nonstream/text/function invoker boundaries stay shared. Omission injects no tier, other native/delegated subsets remain unchanged, and no response tier or operational metadata is synthesized. See [plan](plans/534-anthropic-service-tiers.md) and [contract](../contracts/service-tier-requests.md#direct-anthropic-capacity-mapping-534).


## Route-specific root cache TTL (#532)

The shared immutable root-options snapshot accepts30m/12h; the registered direct transport rejects12h during preparation before credential access. All direct nonstream/text/function stream invokers reuse that transport, preserving native constraints without duplicating parsers. Delegated serialization retains the captured value and existing approved destination scope. No default, cross-format conversion, TTL inheritance, cache accounting, pin or schema mutation is added. See [plan](plans/532-delegated-cache-ttl.md) and [contract](../contracts/prompt-cache-options.md#delegated-request-ttl12h-532).


## Text breakpoint TTL capture (#530)

Extend only the shared immutable text-marker snapshot with an own optional 30m/12h TTL read once before credentials. Existing external/internal message snapshots and registered invokers preserve this field through supported delegated/managed paths; no new serializer or native translation is needed. Null/undefined becomes omission locally, and root options keep their existing bounds. Native Anthropic/Gemini retain pre-secret unsupported-marker rejection. Six source pins, events, migrations and accounting are unchanged. See [plan](plans/530-breakpoint-ttl.md) and [contract](../contracts/prompt-cache-breakpoints.md#optional-text-breakpoint-ttl-530).


## User model source guard (#528)

A bounded projector selects listModelsUser, four inline query objects, literal explicit operation security, the success root and ModelsListResponse/ModelsListResponseData/Model. Validate all six pins before one shared bounded credential-free fetch; compute every comparison before output. Do not inherit top-level security, strip security requirement keys as annotations, traverse new reference targets or mutate pins. Existing metadata guards cover the remaining selected definitions; runtime controls are unchanged. See [plan](plans/528-user-model-schema.md) and [contract](../contracts/user-model-schema.md).

## Reviewed structural source drift (#526)

The existing projectors retain their exact selections and normalization while paired pin validators advance to request33/query5/response3. Record only the reviewed optional breakpoint TTL property, removed offset marker and seven restored response markers with fresh provenance. Historical tests reconstruct prior32/4/2 projections before older migrations; CLI probes still validate all five before one bounded fetch and never write pins. Runtime/IAM/accounting behavior is unchanged. See [plan](plans/526-reviewed-source-drift.md).

## User-scoped collection discovery (#524)

Register exact compatible GET models/user before OpenAI model-parameter lookup. Reuse the complete catalog snapshot, enabled model/provider IAM, output/sort filters, models-listed count audit and no-store flow. A narrow four-key parser adds the text default; continuation serialization accepts only the trusted regular/user collection path choice. Reserve compatible user (including encoded model-ID spellings) while preserving the legacy alias read. No upstream preferences, new event kinds or migrations are introduced. See [plan](plans/524-user-model-discovery.md) and [contract](../contracts/user-model-discovery.md).

## OpenAI model lookup projection (#522)

A narrow classifier recognizes one encoded model parameter on both bases, excluding the compatible count collection path. Decode once into a bounded exact catalog key after authentication; never treat embedded alias slashes as routing authority. Reuse the existing catalog/IAM/model-read flow and capture output before audit. Return a bare listing row and require rich metadata only for the existing singular OpenRouter lookup. Shared discovery classification applies no-store at Fetch and Node boundaries. Existing pins/events/migrations remain unchanged. See [plan](plans/522-openai-model-retrieval.md) and [contract](../contracts/openai-model-retrieval.md).

## Private discovery cache boundary (#518)

One shared pathname predicate identifies legacy/compatible model lists, compatible count and singular model lookup. Gateway errors and list success set no-store; count/lookup success retain it. The Node bridge overrides conflicting response cache headers and applies the same directive to pre-header generic/configured fallbacks. Preserve existing payloads, status, request IDs, IAM, snapshot validation, required audit and socket cancellation. Conditional headers do not create304 or skip authorization/audit. See [plan](plans/518-discovery-no-store.md) and [contract](../contracts/model-discovery-cache.md).

Status: Internal authorization, portable deployment, dual upstream modes, initial selection controls, and same-kind fallback are decided; exact scoring and several release policies remain open. Updated 2026-09-27.

## Core decision

IAMRouter does **not** call AWS IAM to decide access. Its policy engine adopts default denial, explicit Deny precedence, and principal/action/resource concepts. It does not reproduce every AWS IAM policy type, STS, AssumeRole, SigV4, or cross-account semantics. A role is an assignable policy grouping, not a temporary role session in the first release.

## Single model source guard (#515)

A separate fixed projection selects getModel, two inline required path parameters, its HTTP200 JSON root and whole ModelResponse/Model definitions. Validate it with the prior four pins before a shared bounded credential-free download, compute all comparisons before output and preserve separate drift results. Existing model-response coverage monitors referenced metadata bodies. No automatic traversal, pin mutation or runtime control change is introduced. See [plan](plans/515-single-model-schema.md) and [contract](../contracts/single-model-schema.md).

## Single model lookup boundary (#514)

Decode bounded path segments after authentication, then reuse discovery's full catalog capture, model/final-provider IAM and rich row projection. Match exact published aliases only; build output before mandatory audit. model-read records only count0/1 and model-read-unavailable has empty details through the shared PostgreSQL sanitizer/history. All recognized lookup responses use no-store. No route, provider, metadata target, secret or inference is resolved. The fifth source guard now monitors selected lookup structures; migrations and runtime controls remain unchanged. See [plan](plans/514-single-model-discovery.md) and [contract](../contracts/single-model-discovery.md).

## Exact advertised price filtering (#512)

Capture bounded price-query strings and immutable range objects, reject exactly reversed pairs before catalog access and prepare sparse decimal bound keys with a minus-six position shift for per-million units. After full catalog validation and model/final-provider IAM, filter captured base prices before existing sort/paging and required audit. Reuse exact ordering digit logic without floating-point money operations, exponent-sized allocation, provider calls or routing authority. Query pin v4 adds four raw parameter objects; other pins are unchanged. See [plan](plans/512-model-price-ranges.md) and [contract](../contracts/model-price-ranges.md).

## Request path

```mermaid
flowchart LR
    C[Internal app or user] --> G[API gateway]
    G --> A[Authentication]
    A --> P[Policy engine]
    P --> Q[Limit check]
    Q --> R[Route planner]
    R --> J[Optional Jev decision service]
    R --> S[Secret store]
    R --> O[OpenRouter adapter]
    R --> U[Direct provider adapter]
    O --> N[Usage normalization]
    U --> N
    N --> C
    G --> E[Audit events]
    N --> E
    N --> M[Usage ledger]
    M --> D[Review UI]
    E --> D
```

Authenticate and resolve the model alias to administrator-approved route candidates before authorization. Evaluate the applicable policy and limits for the requested model and the complete enforceable destination scope before contacting an upstream. A route that could select an unevaluated destination is rejected. Track upstream errors, timeouts, and client cancellation by request ID. If an upstream does not report token usage, store it as unknown rather than zero.

## Routing modes

| Mode | Selection owner | Credential and destination | Audit and accounting |
| --- | --- | --- | --- |
| Delegated | OpenRouter selects its eventual inference provider within an approved and enforceable route scope | IAMRouter uses a server-held OpenRouter key; the caller never receives it | Record IAMRouter's decision plus OpenRouter generation ID, actual model/provider when reported, and upstream cost |
| Managed | IAMRouter selects a registered direct provider and model | IAMRouter uses the selected provider's server-held key and registered host | Record the candidate set, selected route, attempted routes, provider response, and cost source |

A managed route may use TypeSafe Jev as a decision service. IAMRouter first applies IAM and all other eligibility checks, then sends only approved candidate descriptions to Jev. Jev returns a candidate ID; IAMRouter checks membership in the eligible set and calls the direct provider itself. Jev never supplies the upstream URL, provider credential, or route kind. Its API credential is a separate server-held secret. If Jev fails or gives an unusable recommendation, the confirmed fallback policy selects the first eligible candidate in administrator order and records the fallback reason. Sending prompt text to Jev requires an explicit administrator setting; the default request contains route metadata only. This disclosure default and the TypeSafe integration target remain pending product-owner confirmation. See [the routing contract](routing.md) and [ADR 0005](adr/0005-jev-as-managed-decision-service.md).

The TypeScript managed invocation coordinator connects IAM candidate filtering, a limit-check port, an audit-write port, and a direct-adapter invocation port. When a trusted route includes Jev settings, it also uses a Jev secret-reference port and the decision client; without those settings it selects the first eligible candidate in administrator order and records `source: "order"` before inference. The trusted caller must already authenticate the principal and provide a versioned route snapshot whose candidates have passed capability and health checks. The coordinator writes the start and decision audit events before the external decision and inference calls respectively. Its ports are tested with fakes; concrete HTTP authentication, durable stores, and usage reconciliation are still required for a runnable gateway.

The authenticated gateway requires a principal ID, credential ID, and policy IDs/versions before route lookup. These nonsecret references travel with the fixed request snapshot into invalid-request, route-failure, authorization, selection, decision, and attempt events. Authentication failures retain only the request ID because the caller's identity is untrusted. Missing attribution fails closed. Deployment wiring of durable audit storage, reader authorization, and retention remain separate work.

A PostgreSQL append adapter now projects the existing gateway, managed-route, and delegated-route audit events into allowlisted metadata fields before inserting them. It stores occurrence time, request ID, kind, authenticated attribution when present, and event-specific JSONB details. Anonymous authentication failures keep identity columns null. Unknown kinds, malformed details, and database errors produce fixed safe errors; required audit calls can therefore fail closed. The adapter does not serialize the original event object or retain prompts, responses, credentials, or upstream error bodies. Connection provisioning, read authorization, retention, tamper-resistant export, and retry/deduplication after ambiguous writes remain open.

A PostgreSQL audit reader selects one principal's events with a bound principal filter and descending event-ID keyset cursor. It validates every row and reuses the append projector to remove unexpected JSONB properties before returning a page. It rejects mixed-principal, anonymous, malformed, oversized, or out-of-order results as a whole. The authenticated `GET /v1/audit` boundary uses this injected reader after evaluating `audit:Read` on the target `principal:<id>`, including when the target defaults to the caller. It reprojects the returned page before responding and audits successful, denied, and unavailable reads. Anonymous/organization-wide search, retention, and export remain separate work.

A text-only, non-streaming `POST /v1/chat/completions` HTTP handler authenticates the presented proxy token through an injected identity port, validates the minimal request shape, resolves a trusted route, and dispatches a managed or delegated coordinator. The identity adapter verifies a credential through a port, loads a trusted principal/role/policy snapshot, and resolves every direct and inherited attachment before passing statements to the gateway. A PostgreSQL-backed credential store supplies an opaque-token verifier to that port. It stores only the SHA-256 digest of a versioned token containing independent random lookup and secret components. Every verification checks expiry and revocation, and issue and revoke writes append nonsecret lifecycle events atomically. The raw token is returned only on successful issuance. A trusted internal management coordinator evaluates `iam:Manage` on the target `principal:<id>` and writes a nonsecret decision audit before using the token primitive. For revocation it looks up the credential's immutable owner; a caller cannot nominate another target to widen authority. Successful mutation and lifecycle audit remain atomic in the token service. The coordinator takes an already authenticated actor with resolved policy statements, so SSO and an HTTP management endpoint remain separate work. Revoked or inactive identities and incomplete attachments fail closed; a missing or inconsistent snapshot returns a safe availability error. A Node HTTP server bridge exposes the handler on a socket; integration tests reach both route kinds with real HTTP requests and fake infrastructure ports. Direct OpenAI, Anthropic, and Gemini adapters translate the text subset against fixed official hosts through injected secret and HTTP ports. Provider-slug mapping reads now have a PostgreSQL adapter; secret and limit implementations remain deployment work; several snapshot, route, audit, and usage storage adapters are available but not yet wired into a deployment. This slice does not settle the release-level API field or streaming contract. See [ADR 0006](adr/0006-opaque-proxy-tokens.md).

A PostgreSQL catalog read adapter supplies the published-model and route-resolution ports. Each alias stores publication time, enabled state, and a reference to one active versioned route snapshot for that same alias. The reader returns only that active route, with ordered candidate IDs and secret references; it validates the entire bounded catalog snapshot before returning. Managed route snapshots may contain complete Jev settings or omit them entirely; missing Jev settings select the first IAM-eligible candidate in administrator order. The publication management API remains separate work. The storage choice of one active route for this reader does not settle how the product chooses among multiple routes in a future release.

The same authenticated HTTP boundary serves `GET /v1/models` from an injected administrator-published catalog. It returns an alias once if at least one managed or delegated candidate passes both model and final-provider IAM checks. Disabled, denied, malformed, or duplicate catalog entries never leak into a partial response; malformed or unavailable catalog snapshots fail closed with a safe service error. The response uses the alias's trusted publication timestamp and `owned_by: "iamrouter"`. Listing does not call Jev, limits, secrets, or inference providers. A nonsecret listing audit event records the visible count before the response is returned.

A bounded OpenRouter adapter accepts one trusted model slug and an already-authorized set of OpenRouter provider slugs for the same text-only chat subset. It constructs `provider.only`, calls the fixed official endpoint with a server-held key, and normalizes the generation ID and known usage without exposing the key. The delegated coordinator filters model and final-provider IAM permissions, selects one upstream model, obtains exact verified slugs from an injected trusted mapping port, checks limits, writes attributed selection audit including the exact `provider.only` set, invokes the adapter, and writes the outcome before replying. Missing or ambiguous mappings fail closed. The concrete mapping verification workflow remains unresolved; an unverified broader slug would violate the IAM boundary and must not be supplied by a deployment.

After a Jev choice, the coordinator can try each remaining authorized managed candidate once when a direct adapter explicitly classifies a failure before any upstream response starts. It records every attempt before moving on, never crosses into a delegated route, and never re-queries Jev during that request. Current direct adapters treat an HTTP 429 or 5xx response as response-started and stop replay; a pre-response timeout may retry. An unclassified failure or any response-started failure ends the chain. Adapters must report possible billing for uncertain attempts; durable usage reconciliation remains separate work.

Both modes expose the same OpenAI-compatible API subset and use the same principal, proxy token, IAM evaluator, limits, and audit pipeline. An administrator may publish different model aliases for different modes or attach multiple approved routes to one alias. A route change is a configuration change with an audit event and version. Fallback stays within the selected route kind; it never silently switches between OpenRouter-delegated and direct managed paths. The [routing contract](routing.md) defines candidate filtering and selection controls; exact scoring and retry triggers remain open.

OpenRouter may use `models`, presets, automatic routing, and provider preferences to pick a model or provider. IAMRouter evaluates `llm:InvokeModel` on the alias and `llm:UseProvider` on each eligible final inference provider. It sends a server-generated `provider.only` allowlist to OpenRouter and rejects any routing field or configuration that could reach an unevaluated model/provider pair. OpenRouter model fallback is handled as separate bounded attempts, not as an unchecked forwarded array. A response's actual model and provider are recorded, but post-response inspection cannot substitute for pre-call authorization. [OpenRouter provider selection](https://openrouter.ai/docs/guides/routing/provider-selection), [OpenRouter fallback](https://openrouter.ai/docs/guides/routing/model-fallbacks).

## Data boundaries

| Component | Data owned | Boundary |
| --- | --- | --- |
| Identity store | Human users, service accounts, role assignments | Separate external IdP identity from internal principal ID |
| Policy store | Versioned policies, attachments, change history | Retain the policy version used for a decision |
| Model catalog and route store | Alias, approved route candidates, upstream model ID, subscription, active state, route version | Callers cannot specify an upstream URL or an unregistered route |
| Secret store | Raw OpenRouter and direct-provider credentials | Application database holds reference and version only |
| Usage ledger | Per-attempt tokens, status, estimated and upstream-reported cost, route and principal attribution | Keep immutable events separate from reporting aggregates; correlate attempts by request ID and reconcile OpenRouter generation IDs |
| Audit event store | Actor, action, target, outcome, request ID | Do not embed raw keys, prompts, or responses |
| Content-audit store | Optionally retained prompts and responses | Link by event ID; separate encryption, access, and retention |

The usage-record builder prepares one content-free record per upstream attempt. Both route coordinators hand it to an injected ledger port before retrying another candidate or returning a response. A stable request ID, route kind, and attempt ordinal identify the handoff. A PostgreSQL adapter stores an allowlisted JSONB record behind a unique attempt ID; exact retries are no-ops and conflicting retries never overwrite the original. Its parameterized migration and write path are verified against embedded PostgreSQL. A failed handoff stops fallback, emits a nonsecret failure audit event when possible, and returns a safe service error without replaying inference. Missing token counts and the actual OpenRouter provider remain unknown. When one OpenRouter call permits several candidates, its selected candidate also remains unknown. Estimated and upstream-billed costs retain separate provenance, but neither is calculated here. Connection provisioning, deployment migration orchestration, recovery after database outages, and reconciliation remain later work.

A TypeScript migration runner accepts the ordered SQL sources and a dedicated transaction-capable PostgreSQL connection. It tracks each applied version with a SHA-256 checksum, rejects changed or missing historical versions before later SQL, and commits each migration's SQL with its history row in one transaction. Tests apply all current migrations together against embedded PostgreSQL. The runner does not open production connections, coordinate multiple migrator processes, or provide down migrations; deployments must run one migrator per database until those operational controls are designed.

The authenticated `GET /v1/usage` extension reads one principal at a time. An omitted `principal_id` evaluates `usage:ReadSelf` on the caller's `principal:<id>` resource; an explicit `principal_id` evaluates `usage:ReadAll` on that target, even when the target is the caller. The PostgreSQL reader always binds the principal filter and uses occurrence time plus attempt ID for bounded keyset pagination. The HTTP boundary validates and projects stored rows, rejects mixed-principal or malformed results as a whole, and writes a nonsecret read audit event before returning. CSV export, aggregate views, and deployed connection provisioning remain later work.

## Policy contract

Example:

```json
{
  "version": "1",
  "statements": [
    {"effect": "Allow", "actions": ["llm:InvokeModel"], "resources": ["model:approved-*"]},
    {"effect": "Deny", "actions": ["llm:InvokeModel"], "resources": ["model:approved-expensive"]}
  ]
}
```

Evaluation: principal active state → credential scope → direct and role policies → explicit Deny → Allow → default Deny. Only `*` is a wildcard; regular expressions are not supported. Administrators pass through policy evaluation, with an explicit system policy granting bootstrap rights. Supported conditions, such as time or team, require a separate decision. The policy simulator must call the same evaluator as the gateway.

A PostgreSQL identity reader stores principals, roles, versioned policies, and their attachments in normalized tables. It loads one principal's direct policy IDs, assigned roles, and referenced policies in one SQL statement to retain a consistent database view. The reader validates the JSONB policy statements and returns only the fields expected by the existing attachment authenticator. Missing principals return no snapshot; malformed or incomplete references fail closed with a safe availability error. Management writes, SSO identity mapping, policy version history, and connection provisioning remain separate work.

## API and operations

Implementation language: TypeScript on Node.js 22. Code rules and quality gates are in [coding.md](coding.md). PostgreSQL is implemented for the usage-ledger write adapter; API framework, UI library, and persistence choices for the other stores remain open.

- External API: `GET /v1/models`, `POST /v1/chat/completions`, `GET /v1/usage`, and `GET /v1/audit` (the latter two are authenticated extensions).
- Management API: principals, roles, policies, providers/subscriptions, models, credentials, usage, and audit events.
- Upstream adapters: normalize requests, responses, errors, and token data. Build OpenRouter, OpenAI, Anthropic Messages, and Google Gemini adapters for the first release.
- Route planner: resolve aliases, filter to registered and allowed model/provider pairs, select healthy candidates using price by default or an administrator's order/latency/throughput preference, and document every attempted route. Fallback stays within one route kind. Exact scores and retry triggers remain open.
- Deployment: support AWS and on-premises installations through environment-specific implementations of storage and infrastructure interfaces.
- Observability: collect request IDs, latency, status, provider failure rates, and audit-write failures. Keep raw prompts out of operational logs and metrics; only store them in the protected content-audit store when enabled.

## Failure and security boundaries

Fail closed when authentication, policy, route bounds, secrets, or required audit writes fail. If usage recording fails after a completed upstream call, recover the ledger through a retry queue and alert. Enforce request-size and time limits. Restrict upstream destinations to administrator-registered hosts and test defenses against redirects, private IPs, and DNS changes. The internal delegated text-stream composition reuses IAM, limits, usage and audit controls before returning terminal frames; Delegated HTTP interruption, cancellation and post-accounting delivery failures follow the [delivery contract](../contracts/delegated-http-stream.md); physical socket acknowledgment and durable failed-audit recovery remain open. A direct OpenRouter key outside IAMRouter can bypass its policies; an organization that requires enforcement must govern direct key access separately.

## Decisions still needed

1. Supported OpenRouter request options and first API capability set across all four adapters.
2. Public OIDC management HTTP routes/errors/authentication audit and administrator provisioning. Exact pre-registered active-human binding, the internal RFC 9068 verifier/composition and owner-specific lifetime caps are implemented; issuer auth_time semantics remain a deployment trust prerequisite.
3. Operational configuration, secret delivery, migration coordination, and process startup for the PostgreSQL driver and secret stores in AWS and on-premises deployments.
4. Whether monthly limits warn or block, and how concurrent calls reserve capacity.
5. Content-audit default, configuration scope, retention, reader permissions, and tamper-resistant export.
6. Streaming interruption, cancellation and usage accounting contracts for required external-client compatibility.
7. Exact managed-route score, metric freshness, and retry triggers.
8. OpenRouter provider-ID mapping and verification of provider restrictions for delegated routes.

## Compatible model count boundary (#506)

The exact GET count route shares the model listing snapshot, full catalog validation, enabled-alias model/provider authorization and output filter flow. A narrow parser accepts only output_modalities (`text` or standalone `all`) and supplies text when absent; other values reject before catalog reads, count requests construct no model payload and return data.count with no-store after models-counted audit succeeds. Existing list defaults remain unchanged. The audit allowlist projects the new attributed success kind into a nonnegative safe count for PostgreSQL storage and principal-scoped history; existing denial/unavailable kinds and migrations remain shared. Count-specific structural drift remains outside existing pins. See [plan](plans/506-model-count.md) and [contract](../contracts/model-count.md).

## Count schema guard composition (#508)

A separate model-count projector captures GET /models/count identity, output_modalities parameter and HTTP200 application/json schema plus ModelsCountResponse. It reuses bounded structural normalization and an exact version1 provenance/digest envelope. The CLI validates four pins before one optional fixed-host download and computes every comparison before emitting results. Count drift is independent; malformed selected input uses a fixed private error and no pin writes. Previous pin bytes and runtime/catalog/audit behavior are unchanged. See [plan](plans/508-model-count-schema.md) and [contract](../contracts/model-count-schema.md).

## References

- [AWS IAM policy evaluation](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html)
- [OpenRouter API format](https://openrouter.ai/docs/quickstart)
- [AWS Secrets Manager](https://docs.aws.amazon.com/secretsmanager/latest/userguide/intro.html)

## PostgreSQL gateway composition

`createPostgresChatHandler` connects the existing credential verifier, IAM snapshot reader, model catalog, audit append/history, and usage append/history to the HTTP handler through one injected query client. The caller supplies request IDs, clock, limits, secrets, and registered provider ports. It neither opens connections nor runs migrations, issues tokens, or creates management endpoints. Embedded PostgreSQL integration tests apply all migrations and exercise issued tokens through HTTP authorization, inference, and persisted history. Connection provisioning and process startup remain deployment work.

`createNodeRequestServer` adapts an already-composed Fetch-style handler to a Node socket server. The original gateway-port factory and `createNodePostgresChatServer` share that bridge. The PostgreSQL server factory returns an unbound server; callers own listen/close, database connections, and process lifecycle. Socket integration tests reach the PostgreSQL stores and a registered direct adapter through real HTTP, with a fake provider transport.

## PostgreSQL driver ownership

`createPostgresConnection` creates a node-postgres pool from trusted deployment configuration. Its query port supports existing stores and HTTP composition; its transaction port supports migrations. `adaptPostgresPool` owns an injected pool with the same lifecycle. Transactions acquire one dedicated client, invalidate the callback handle before commit/release, roll back callback failures, reject success after even a caught query failure, and discard connections after uncertain commits or failed rollback. Checked-out client error events prevent commit and discard the connection. Driver errors become fixed `PostgresUnavailable` errors without SQL, parameters, connection credentials, or nested driver causes. Application callback errors survive successful rollback. No transaction or inference is automatically replayed.

An optional idle-error notification receives only that safe error; notification failures cannot crash the pool listener. `close()` is idempotent, rejects new work, and drains existing pool clients. Callers own HTTP shutdown order, configuration/TLS, secret delivery, pool limits, migrations, and concurrent migrator coordination. The factory does not load environment variables or start a process. CI uses a disposable PostgreSQL service to verify the full migration set, parameter binding, rollback, and closure. Local integration runs require `IAMROUTER_TEST_DATABASE_URL` pointing to a disposable database; never point this test at production.


## Persisted direct provider registrations

Migration `007` adds `direct_provider_registrations` for administrator-managed OpenAI, Anthropic, and Google configuration: provider ID, kind, secret reference, enabled state, and optional output-token limit. Anthropic requires an explicit positive limit; any configured limit must fit a JavaScript safe integer. This table holds references, not provider keys or arbitrary upstream URLs.

`createPostgresDirectProviderRegistrationReader` queries enabled rows in provider-ID order and validates the complete snapshot with the same validator used by the direct invoker. It returns only allowlisted fields, makes defensive copies, and exposes a fixed safe availability error for SQL failures or malformed/duplicate rows. Disabled or unregistered providers cannot trigger secret lookup or transport through an invoker built from this snapshot. All hosts remain fixed by provider kind and IAM still governs model/provider eligibility.

Deployment code explicitly loads registrations and constructs the direct invoker. It must reload and rebuild that invoker after configuration changes; the snapshot does not provide immediate live disablement or rotation. Publication writes, configuration-change audit, IAM-protected management, and reload orchestration remain separate work. No new HTTP endpoint is added.

## Usage history filters

`GET /v1/usage` accepts optional `model`, `from_ms`, and `to_ms` in addition to principal selection, limit, and cursor. `model` is an exact requested alias, not an upstream model ID; aliases must be nonblank, at most 256 characters, without control characters. Times are canonical nonnegative safe-integer decimal milliseconds since the Unix epoch. The start is inclusive and the end is exclusive; a supplied start must precede a supplied end. Unknown or repeated parameters remain invalid.

The existing self/specified-principal IAM requirements apply to all filtered reads. PostgreSQL binds filter values alongside the principal predicate and descending keyset cursor, then validates all returned records against those filters. The HTTP boundary repeats this check for any injected ledger. Invalid queries return 400; out-of-filter pages fail with safe 503 and the required unavailable-read audit. No partial response is returned. Clients repeat the filters on subsequent pages; a cursor only sets a position and does not grant a different principal scope. The existing principal/time index supports narrowing; modelAlias uses JSONB extraction and has no dedicated index yet. CSV export and aggregation remain separate work.

## Gateway composition with persisted direct registrations

`createPostgresDirectChatHandler` loads one validated registration snapshot and supplies a direct invoker to the existing PostgreSQL HTTP handler. `createNodePostgresDirectChatServer` exposes that handler as an unbound Node server after the load succeeds. Both accept the caller's secret resolver, limits, clock, request IDs, and optional delegated/Jev ports. Direct transport and timeout options are forwarded to the existing adapter. Construction reads configuration only: no provider secret lookup, inference, migration, listening, or database shutdown occurs.

Unavailable or malformed registration storage rejects construction with its fixed safe error; no server is returned. Empty registrations are valid for deployments that have only delegated routes or no published managed models. Registered direct calls still pass through token authentication, full IAM destination evaluation, limits, audit, and usage accounting. The configuration is a startup snapshot, so deployments rebuild the handler/server after changing registrations. Callers continue owning database and HTTP resource lifecycle. Existing custom-invoker factories retain their signatures.

## Audit occurrence-time filters

`GET /v1/audit` accepts optional inclusive `from_ms` and exclusive `to_ms` occurrence-time bounds in epoch milliseconds. Values must be canonical nonnegative safe-integer decimals; when both are present, start must precede end. Duplicate and unknown query fields remain invalid. The target principal's `audit:Read` requirement applies to every range, including self reads.

The PostgreSQL reader binds the time predicates alongside the principal and event-ID cursor, and validates every row, including its lookahead record. The HTTP projection independently checks occurrence times for injected readers. Out-of-range data rejects the whole page with safe availability errors and required read auditing. Pagination remains descending by event ID, even when recorded occurrence times are not monotonic. Clients repeat the range with the next cursor; the cursor is only a position and never expands principal scope. No dedicated time index or schema change is introduced; benchmark ranges before changing indexes. Retention, organization-wide search, and content auditing remain separate work.

## Usage CSV page export

`GET /v1/usage?format=csv` exports the same authorized, validated usage page as JSON. `format=json` is explicit JSON; JSON remains the default. Unknown or repeated formats return 400. Existing principal selection, model/time filters, limit (at most 100), and cursor continue applying before serialization. No new permission or unbounded scan is introduced.

The response has `text/csv; charset=utf-8`, a fixed attachment filename, `Cache-Control: no-store`, `X-Request-Id`, and `X-Has-More`. `X-Next-Cursor` appears only when additional records exist. Clients repeat filters with that cursor. A file is one page, not a claim that the entire history was exported. Empty pages still contain the header row. Failures remain safe JSON errors, and required attributed usage-read auditing must succeed before any CSV is returned.

Columns are request/attempt/principal/credential identifiers, policy versions, requested alias, route kind, upstream model, candidate/provider attribution, occurrence time, latency, outcome, possibly-billed/duplicate flags, usage availability and counts, estimated decimal amount/currency/price version, and billed decimal amount/currency/source. Unknown values are empty cells; decimal amounts remain strings. The serializer reprojects only the metadata contract, excluding prompts, responses, raw tokens, keys, and extra fields.

Every cell is quoted, embedded quotes are doubled, and rows use CRLF. Formula-looking text (including whitespace, control-prefix, and full-width variants) receives a leading apostrophe for initial spreadsheet import. This intentionally changes CSV cell text; use JSON for exact machine-readable values. Spreadsheet save/reopen behavior varies, so this is not a universal formula-safety guarantee. See [OWASP guidance](https://owasp.org/www-community/attacks/CSV_Injection). Complete-history export jobs, audit CSV, and aggregates remain separate work.


## Audit CSV page export

`GET /v1/audit?format=csv` exports the same fully projected page as JSON; omitted format and explicit `format=json` retain JSON. Invalid/repeated formats return 400 before storage. The target-principal `audit:Read` check, occurrence-time bounds, event-ID cursor, maximum 100 events, and required read audit apply to both formats. Out-of-range, mixed-principal, anonymous, malformed, or unordered pages fail as safe JSON errors before any CSV response.

The response uses `text/csv; charset=utf-8`, the fixed `iamrouter-audit.csv` filename, no-store caching, request ID, `X-Has-More`, and optional `X-Next-Cursor`. Clients repeat the principal/time filters with that event-ID cursor. Empty exports contain headers only; each file is one bounded page.

Columns contain event ID, occurrence time, kind, request/principal/credential IDs, policy versions, and sanitized details. Policy versions and details are quoted JSON cells, not arbitrary event bodies. The serializer reuses page projection with explicit target/query context before encoding. Usage and audit share CSV quoting, CRLF, and the documented apostrophe transformation for formula-looking text; usage's output contract stays unchanged. No content, provider keys, raw proxy tokens, or unexpected fields are exported. JSON is the exact machine-readable form. This download is not a tamper-resistant archive; full-history jobs, external retention, and verification remain separate work.

## Persisted token-management decisions

Migration `008` adds `token_management_decisions`; migration `023` adds nullable constrained `lifetime_mode` (`finite` or `never`) for historical/revoke compatibility. `createPostgresTokenManagementAuditStore` validates and projects only operation, outcome, actor, target owner, request, optional credential, issuance `lifetime_mode` (`finite`/`never` required for issue rows, null for revoke rows), policy IDs/versions, and occurrence time into parameterized SQL. It never serializes the input object or policy statements wholesale. Unknown-owner and inactive-actor revocation denials may have a null target. Revocation decisions have a credential ID; issuance decisions do not yet have one. There is no credential foreign key because nonexistent-credential denials must remain recordable.

`createPostgresTokenManagementCoordinator({ client, now })` connects that required append port to the existing IAM coordinator and PostgreSQL credential service. Trusted callers authenticate actors and resolve their policies before invoking it. Required decision-write failure stops mutation. Credential mutation and lifecycle-event writes remain atomic; decision and mutation are separate writes. A grant can survive a failed mutation and means authorization only. Request and actor IDs correlate decisions with completed lifecycle events; request IDs are correlation values, not deduplication keys. Decisions are outside the gateway audit-history reader. Public management endpoints, history access policy, retention, reconciliation, and tamper resistance remain open.

## Migration-gated server construction

`createMigratedNodePostgresDirectChatServer` accepts the persisted-direct server ports, a query/transaction client, and the complete trusted SQL migration source set. It awaits the existing migration runner before reading registrations or composing the server. Unchanged historical checksums are verified on every construction; migration validation, checksum mismatch, and SQL failures prevent server construction. Fixed safe migration and registration-store errors remain observable without SQL, secrets, or driver causes. Startup does not resolve secrets or contact providers.

The returned Node server is unbound. Callers own listen/close, database shutdown, migration source provisioning/completeness, and exclusive migration coordination. Use repository migration files in version order; never obtain SQL sources from an HTTP caller. Sequential reconstruction skips unchanged migrations and reloads registration snapshots. Each migration commits independently; a later migration or registration-read failure leaves earlier commits intact. Existing lower-level factories remain available when deployment has a separate migration phase. This function does not start a process, provision secrets/limits, automatically roll back schema, or coordinate concurrent migrators.

## Bundled migration source provisioning

`loadPostgresMigrationSources(directory?)` loads the explicit manifest in `src/storage/postgres-migration-sources.ts`. The default directory is resolved relative to the module, not the process working directory. A trusted deployment may supply a local directory URL containing the same complete set. Every SQL entry must be a regular file with a listed name: missing trailing files, unregistered/duplicate-version names, and SQL symlink/directory entries fail before database access. Non-SQL notes are ignored. SQL is read as UTF-8 without rewriting whitespace, comments, or line endings, preserving its checksum text; whitespace-only SQL is rejected. Filesystem and validation failures expose only `MigrationSourceUnavailable`, without paths, SQL, or nested causes.

`createBundledNodePostgresDirectChatServer` accepts migration-capable server ports without a source array and an optional trusted `migrationDirectory`. It fully loads sources before invoking the migration-gated factory. A loading failure performs no database, clock, secret, or provider activity. The returned server remains unbound and retains existing HTTP authentication and IAM behavior.

Ship `migrations/` alongside the source modules and update the explicit manifest whenever adding a migration; the bundled-loader regression checks all shipped SQL files. The manifest detects completeness, not file authenticity. Deployment must protect its bundle from modification and serialize migrators. Filesystem race protection, artifact signing, automatic process startup, and resource shutdown remain outside this adapter. Lower-level source-array factories remain available.

## Owned gateway runtime lifecycle

`startPostgresGateway` accepts existing direct-server infrastructure ports without a client, plus a trusted `openConnection`, explicit bind `host`/`port`, and optional trusted `migrationDirectory`. Blank/whitespace/NUL-containing hosts and invalid port ranges reject before acquiring resources. Port zero requests an ephemeral listener. Complete source loading precedes connection opening; migrations and configuration loading precede listening. The connection becomes runtime-owned once the opening port returns it. Deployment can supply `openConnection: () => createPostgresConnection(config)` using its protected configuration.

The result contains the actual bound address and `close()`, without exposing the underlying server or connection. Close stops accepting HTTP, waits for active requests and their storage/audit writes, then attempts database closure. Concurrent/repeated closes share the same promise, including failure; no automatic cleanup retry occurs. Database closure is attempted even if server closure reports an error. Startup failure attempts to close every acquired resource and returns only `GatewayStartupUnavailable`; invalid bind configuration uses `InvalidGatewayRuntimeInput`, and failed shutdown uses `GatewayShutdownUnavailable`. These fixed errors contain no deployment values, SQL, filesystem paths, or nested causes. Cleanup failure cannot certify that external resources were released.

This library starts plain Node HTTP, matching the existing bridge. Production TLS/reverse-proxy configuration remains required deployment work. Operators supply secret/limit/upstream ports and serialize migration runs. CLI/environment parsing, process signal handling, readiness probes, and bounded/forced shutdown policy remain open. A close may wait for a stalled active request; no arbitrary timeout or forced cancellation is introduced. Already committed migrations survive later startup failures. Lower-level factories preserve caller-owned lifecycle behavior.

## Audit model-alias filtering

`GET /v1/audit?model=<alias>` adds exact, case-sensitive filtering to JSON and CSV pages. The value is nonblank, at most 256 characters, and contains no control characters; it is not trimmed or interpreted as a wildcard. Unknown aliases return an empty authorized page. The filter matches only the known event projection's `details.modelAlias`. Events without a single model alias (including model lists and audit reads) are excluded when filtering; unfiltered behavior is unchanged.

The PostgreSQL reader binds model equality alongside principal, event-ID cursor, and occurrence-time bounds. All rows, including lookahead, must match after known-field projection. An arbitrary stored field on an event whose contract has no alias cannot establish a match; it makes a filtered page unavailable. The HTTP boundary independently enforces this rule for injected readers, and CSV uses the same projection. Clients repeat model, principal, and time filters with each continuation cursor.

Target-principal `audit:Read` and required attributed read audit remain mandatory. No model-invocation permission is added: an auditor may inspect a model they cannot invoke. Out-of-filter pages fail as safe JSON errors before success audit or CSV response. No schema/index change or content/token-management history is introduced; benchmark filtered queries before choosing indexes.

## Complete usage pagination validation

Usage history uses strict descending occurrence-time and UTF-8 attempt-ID order. PostgreSQL applies `COLLATE "C"` to both tuple comparison and attempt-ID sorting; application validation compares UTF-8 buffers, so locale/UTF-16 differences cannot change tie ordering. See [ADR 0007](adr/0007-usage-pagination-order.md).

Internal cursor objects must contain a nonnegative safe-integer timestamp and a nonblank attempt ID of at most 512 characters before SQL runs. SQL validates every normalized row, including lookahead, against the cursor and previous key; duplicate attempt IDs are invalid even if timestamps differ. The HTTP boundary independently checks injected pages before continuation, success audit, or JSON/CSV output. A repeated cursor attempt, equal/newer position, duplicate, or ascending sequence fails the entire page as a safe availability error. Principal/model/time scope and metadata projection remain enforced separately.

Cursor encoding stays unchanged, but clients restart pagination when deploying or reverting this tie-ordering contract. No schema/index change is introduced. Under a non-C default database locale, the existing index may require an additional sort; benchmark before adding a matching index. No ledger mutation, new permission, inference replay, or usage aggregation is introduced.

## Current actor policies for token management

`createPostgresTokenManagementService({ client, now })` provides an internal trusted facade over the persisted token-management coordinator. It accepts `authenticatedActorId` from prior authentication, loads the existing single-statement PostgreSQL principal/role/policy snapshot on each operation, resolves all direct and inherited attachments, and explicitly projects only validated operation fields into the coordinator. Extra caller actor, policy, or owner fields are ignored. No public authentication or HTTP management route is added.

Missing/inactive actors enter the existing required denied-decision path with their trusted authenticated ID, inactive state, and empty evaluated policy versions. Active actors with no attachments default deny. Malformed, incomplete, or unavailable snapshots return only `TokenManagementUnavailable` and cannot authorize mutation; without a reliable snapshot, no policy decision is recorded. Required decision-store failure still prevents mutation. Revocation continues deriving its immutable target from stored credentials.

This adds no schema or cross-operation cache. Each actor snapshot is consistent at the read; concurrent changes after that read are not revalidated or locked across subsequent decision and mutation writes. Allowed decisions remain authorization evidence, while atomic credential lifecycle events record completion. The lower-level resolved-actor coordinator remains available to trusted callers responsible for providing fresh snapshots. See the [internal contract](../contracts/token-management.md).

## Persisted verified OpenRouter provider mappings

Migration `009` adds `openrouter_provider_mappings` keyed by inference-provider ID and upstream model ID. Rows carry provider slug, enabled state, and explicit verified state. A partial unique index prevents two enabled, verified IAM provider IDs from claiming the same model/slug; disabled or unverified staging rows cannot resolve. No provider credentials, arbitrary destinations, or caller overrides are stored here.

`createPostgresOpenRouterProviderMappingResolver(client)` implements the existing delegated mapping port through a parameterized exact-pair query. It validates inputs before SQL and validates every returned row's scope, activation/verification flags, and bounded OpenRouter slug syntax. Missing eligible rows yield no mapping; malformed/duplicate/out-of-scope rows and driver failures return fixed errors without causes. Only the slug leaves the reader.

Deployment code supplies this resolver explicitly after migrations. The existing coordinator filters IAM candidates before lookup and forwards only authorized slugs; a missing mapping stops before limits or inference. Verification is administrator attestation, not an automatic network check. Configuration writes and their required audits, verification procedures, and automatic composition remain separate work. Each lookup reads current state, but multiple candidate lookups do not share a transaction snapshot and changes after a read are not revalidated before inference. See the [mapping contract](../contracts/openrouter-provider-mappings.md).

## Persisted dual-route gateway composition

`createPostgresDualRouteChatHandler` reuses the persisted direct handler, supplies the per-call PostgreSQL verified provider mapping resolver, and constructs an OpenRouter invoker with each trusted delegated route's secret reference. Both adapter families share the injected secret resolver and optional transport/timeout configuration; omitted settings preserve their existing defaults. Generated mapping and invocation ports overwrite any extra runtime fields. Optional Jev configuration remains on the existing managed path.

`createNodePostgresDualRouteChatServer` wraps this handler with the existing request bridge and returns an unbound server. Construction loads enabled direct registrations but retrieves no secrets or upstream data; an empty registration set supports delegated-only installations. The caller applies migrations and owns listening and DB shutdown. Existing direct/custom factories remain available.

Both route kinds keep current token/attachment authentication, model/final-provider IAM, limits, sanitized audit, and per-attempt usage. Delegated mapping/configuration failures return existing safe errors before inference; upstream failures never switch to direct routes. Direct registrations remain a construction snapshot, while mappings read per lookup; concurrent changes after those reads are not revalidated. CLI/environment wiring, SSO, management endpoints, live reload, and secret/limit implementations remain separate work. See the [composition contract](../contracts/persisted-dual-gateway.md).

## Persisted policy simulation

`createPostgresPolicySimulator(client)` composes the existing single-statement identity reader and pure attachment evaluator for trusted internal diagnostics. It validates bounded principal/action/resource strings before SQL, loads a current complete snapshot per call, and explicitly passes only that snapshot plus the requested action/resource to evaluation. Caller policy/state fields cannot affect results. Missing principals return no result; valid inactive principals deny with empty evaluated policy versions. Malformed/incomplete/unavailable snapshots produce fixed simulator errors without driver causes or partial grants.

Results contain only effect, existing reason, and evaluated policy IDs/versions. No statements, secrets, content, credential writes, inference, audit append, or usage append are involved. This is IAM simulation only: it does not authenticate credentials, check catalog/provider readiness or limits, or guarantee a successful invocation. The caller restricts access to this internal read capability. Public simulator authentication, reader scope, read audit, and hypothetical policy editing remain open.

One snapshot is consistent at its read; later concurrent changes are not revalidated. Using the same evaluator aligns simulation and gateway IAM for the same persisted state. Tests compare current model/provider simulation to live PostgreSQL HTTP gateway Allow/Deny behavior. See the [simulator contract](../contracts/persisted-policy-simulator.md).

## Owned dual-route runtime

`startPostgresDualRouteGateway` owns connection opening, complete bundled schema verification/application, persisted dual server construction, listening, and shutdown. A private lifecycle helper is shared with `startPostgresGateway`; the public wrappers select fixed server compositions rather than exposing a caller-supplied server builder. Schema application now occurs in the shared lifecycle before either composition, preserving the prior direct startup order.

Both wrappers validate bind input before source/DB work, load SQL before opening a connection, and listen only after migrations and registrations succeed. They return a copied address and one shared shutdown promise. Shutdown drains active HTTP work before DB close; startup failures attempt cleanup and expose fixed errors. Cleanup is not automatically retried and carries no raw infrastructure cause.

The dual wrapper supplies generated direct/OpenRouter invokers and the persisted verified mapping reader, with unchanged token/IAM/limit/audit/usage paths. Shared lifecycle tests run against both wrappers; a fresh-schema socket test calls both route kinds and inspects stored history. No new schema, CLI/environment parser, process signal handling, TLS, shutdown deadline, or live reload is supplied. Operators still serialize migration startup and provide secret/limit implementations. See the [runtime contract](../contracts/dual-gateway-runtime.md).

## Evaluated route candidate snapshots

`authorizeCandidates` copies only candidate ID, route kind, upstream model ID, and provider ID before evaluating provider permission. Eligible objects, the ordered array, and the result are frozen; unrelated runtime fields are stripped. Source configuration remains caller-owned and mutable, but later updates cannot change the already evaluated destination or audit attribution.

Managed selectors/limits/fallback and delegated mapping callbacks therefore retain the evaluated candidate snapshot across async work. New source values affect a new authorization call only. This changes neither policy matching nor route order/kind isolation and does not add live reload, cross-operation DB locking, or policy snapshot revalidation. Consumers already receive readonly TypeScript values; attempted snapshot mutation now follows standard frozen-object behavior, with existing callback-exception handling unchanged. See the [snapshot contract](../contracts/route-candidate-snapshots.md).

## Strict chat input decoding

The chat boundary incrementally decodes UTF-8 with fatal errors and flushes at end of input to detect incomplete sequences. Invalid encoding follows the existing metadata denial audit and invalid-request response before route, limit, secret, usage, or inference work. Cancel unread input on decoding failure and always release the reader lock. Valid split Unicode and literal replacement characters are preserved; the byte-size cap remains unchanged. See [contract](../contracts/chat-utf8.md).

## Direct usage projection

Direct adapters normalize each recognized token counter independently. Valid supplied integers survive partial reporting; invalid values become null and absent fields remain absent. Derive a missing total only from two valid components and a safe sum. The existing gateway ledger then retains reported/partial/missing/invalid availability without raw upstream error values. See [contract](../contracts/direct-usage-availability.md).

## Shared completion token projection

Direct and OpenRouter adapters share the pure known-counter projector. Provider-specific field mapping precedes projection; gateway accounting classifies the projected counters with its existing availability labels. Missing and invalid supplied totals remain distinct, and no unsafe sum or raw invalid field enters normalized responses. Delegated provider bounds and failure metadata remain unchanged. See [contract](../contracts/delegated-usage-availability.md).

## Direct timeout boundary

The direct invoker captures and validates the attempt timeout before asynchronous credential resolution. It uses the captured value for the upstream signal even if source configuration changes during lookup. Invalid durations fail through existing other-category metadata before secret or network access; delegated and direct bounds agree. See [contract](../contracts/direct-timeout-validation.md).

## Delegated timeout capture

The delegated invoker reads the optional timeout once, validates its resolved duration before credential lookup, and uses that local value for the upstream signal. Source configuration updates during lookup affect later attempts only. See [contract](../contracts/openrouter-timeout-snapshot.md).

The delegated invoker also copies and validates the exact IAM-approved upstream model and final-provider slug set before awaiting credential resolution. Request construction and response model validation use that immutable attempt snapshot, so mutations of the caller-owned attempt during an await cannot widen or replace the evaluated scope. See [plan](plans/200-openrouter-attempt-snapshot.md) and [contract](../contracts/openrouter-attempt-snapshot.md).

An internal delegated text-stream invoker shares the non-streaming adapter's request preparation, fixed OpenRouter endpoint, credential resolution and timeout handling. It sends `stream:true` for the supported text/sampling subset, excludes tool controls that the decoder cannot represent, and passes the HTTP response through bounded SSE and sequence validation. A timeout after response headers remains possibly billed and cannot trigger replay. This component does not participate in the gateway's IAM, limits, audit or usage flow until explicitly wired there; the delegated HTTP composition now supports text `stream:true` through the same controls. See [plan](plans/202-openrouter-stream-invoker.md) and [contract](../contracts/openrouter-stream-invoker.md).

## Usage container boundary

A shared pure boundary validates the upstream usage container before provider-specific known-counter projection. Absent/null means missing; a non-null primitive or array becomes a sanitized null-counter marker for the existing invalid ledger state. Empty/unrecognized-only objects remain missing. Response and accounting retain no raw malformed value. See [contract](../contracts/provider-usage-containers.md).

## Chat media type boundary

The JSON reader compares the normalized type segment exactly with application/json rather than matching a prefix. The existing authenticated invalid-request and audit-unavailable paths apply before body processing or downstream calls; UTF-8 and size bounds remain unchanged. See [contract](../contracts/chat-media-type.md).

## Agreed management foundation (implementation pending)

OIDC is selected for company SSO. Only SSO human users authenticate to the first management API; finite proxy-token lifetimes are capped by owner kind at 30 days for human principals and 90 days for service principals, and explicit `"never"` is also available for both target `iam:Manage` and self-scoped `token:ManageSelf` with explicit Deny precedence and audited `lifetime_mode`. The existing internal coordinator still requires a trusted authenticated actor and fresh IAM evaluation; the separate configured SSO management factories provide the selected verifier and issue/revoke HTTP endpoints without activating owned runtime routing. Administrator-pre-registered issuer/subject bindings and API-specific SSO JWT access tokens were confirmed on 2026-10-11; the local-key RFC 9068 profile is implemented under #488 and the confirmed public HTTP contract under #492. See [planning contract](../contracts/sso-management-foundation.md).

## Internal owner-specific lifetime guard

The internal management service supplies a trusted target-kind resolver to the PostgreSQL coordinator's optional issuance guard. After IAM decision persistence, exact owner-kind lookup selects the fixed 30-day human or 90-day service finite cap for numeric expiry; the literal `"never"` still performs the lookup and clock validation, then skips only finite expiry comparison and records explicit `never_expires` storage. One captured timestamp drives finite cap validation and credential creation. Missing target rows throw fixed invalid input; non-array rows, contradictory persisted states and query rejections (including `InvalidTokenManagementInput` errors) remain safe unavailable without credential/lifecycle mutation. Existing revocation and trusted primitives remain available; migration `023` adds the explicit lifetime columns and all readers reject malformed/contradictory rows. See [contract](../contracts/proxy-token-lifetimes.md) and [plan](plans/1301-proxy-token-lifetimes.md).

## Management operation snapshots

The service captures validated primitive request fields before loading the actor. The coordinator projects a deeply immutable known-field actor snapshot and captures operation fields before owner lookup or audit. Decision events are frozen at the audit boundary; audit exceptions retain existing safe failure behavior. This adds no cross-query transaction or persisted-policy revalidation guarantee. See [contract](../contracts/token-management-snapshots.md).

## Authenticated principal snapshots

Capture immutable known-field principal and policy context immediately after authentication, retaining it through asynchronous HTTP request processing. No database policy revalidation is added.
See [contract](../contracts/gateway-principal-snapshots.md).

## Authenticated policy data validation

Malformed active authentication fails before routing, catalog, history, limits and inference, with required anonymous safe failure audit. Valid Allow/Deny, wildcard, empty-policy and inactive behavior remains unchanged. See [contract](../contracts/gateway-policy-validation.md).

## OpenRouter client paths and compatibility gate

Exact /api/v1 chat/models aliases use the same security and execution pipeline as /v1. Managed/delegated chat, filtered discovery, denial, limit and required audit failures agree across paths; wrong methods and near-miss paths remain 404. Full external-tool compatibility requires the pending schema, streaming, tool-call and integration cases in the [compatibility matrix](openrouter-compatibility.md). See [path contract](../contracts/openrouter-client-paths.md).

## Client output token limits

Both chat paths accept positive safe-integer max_tokens. Native adapters map a captured limit and retain direct registration caps and existing defaults; invalid supplied values fail before external work. IAM, limits, required audit and usage are unchanged. See [contract](../contracts/client-output-limits.md).

## Safe external-client errors

All gateway errors and Node pre-header internal failures include fixed allowlisted English messages, preserving status/reason semantics and required audit behavior without exposing private details. See [contract](../contracts/safe-client-errors.md).

## OpenRouter numeric errors

/api/v1/ failures use numeric status codes with fixed messages and allowlisted metadata.iamrouter_code. Legacy /v1 codes, successful payloads and all security controls remain unchanged. Format selection does not expose additional endpoints. See [contract](../contracts/openrouter-error-schema.md).

## Client stop sequences

Both chat paths support literal stop strings or dense arrays of up to four strings, with null/omission preserved as no explicit condition. Adapters capture and map native stop fields while retaining output limits and existing security/accounting. Malformed values fail before external work. See [contract](../contracts/client-stop-sequences.md).

## Completion-token alias normalization

The HTTP decoder resolves max_tokens and max_completion_tokens to canonical max_tokens. The same pure resolver protects direct adapter callers before credential lookup. Each supplied field must be a positive safe integer; differing pairs reject, equal pairs remain valid. Native mappings and configured caps are unchanged. Native reasoning-model parameter selection remains pending. See [plan](plans/126-completion-token-alias.md).

## Client temperature capture

Shared scalar validation enforces the client 0..2 range and direct Anthropic 0..1 range. Capture occurs before credential lookup; native temperature fields coexist with output/stop settings. Omission adds no default. Provider-range failure uses existing non-billable adapter failures and failed-attempt audit without an unstarted usage ledger entry; globally malformed values fail at HTTP decoding. See [plan](plans/130-client-temperature.md).

## Client top_p capture and mapping

Shared scalar validation protects HTTP and adapters; the primitive is captured before credential lookup. OpenRouter/OpenAI/Anthropic receive top_p, while Gemini receives generationConfig.topP together with existing output/stop settings. Omission adds no default. Trusted model capability negotiation remains pending; supplied values are never silently clamped. See [plan](plans/128-client-top-p.md).

## Single-choice projection and SDK harness

Shared literal validation captures n=1 before credentials. OpenRouter/OpenAI send n, Gemini sends generationConfig.candidateCount, and Anthropic retains its one-message native contract. Development-only SDK socket tests bind loopback, use explicit local baseURL/token and disable retries; fake upstreams preserve normal gateway IAM/audit/usage execution. See [plan](plans/134-single-choice-sdk.md).

## Allowlisted typed error projection

The shared client-error serializer maps every local reason through a compile-time checked fixed table to metadata.error_type on /api/v1 paths. Node fallback uses the same table. No raw errors or arbitrary metadata are accepted; upstream_failed remains unmapped because provider causes have already been collapsed. See [plan](plans/132-typed-client-errors.md).

## Nullable optional chat controls

HTTP and adapter boundaries normalize nullable sampling fields before validation/capture. Shared token resolution normalizes both aliases before comparison. Internal ChatRequest and native payloads remain number-only; omission behavior is preserved. See [plan](plans/140-nullable-chat-controls.md) and [output contract](../contracts/client-output-limits.md).

## Native choice count boundary

Adapters validate collection cardinality before projecting one choice. OpenAI/OpenRouter require index 0; Gemini permits an omitted index but enforces 0 when supplied. Existing failure wrappers preserve post-response billing uncertainty. Anthropic multiple text blocks remain one message. See [plan](plans/136-upstream-choice-count.md).

## User text content parts

HTTP message decoding concatenates validated user text parts without separators into copied string content before routing. Native adapters retain their typed string contract; no unsupported object is forwarded or discarded. See [plan](plans/144-user-text-parts.md) and [contract](../contracts/client-user-text-parts.md).

## Developer instruction prefix

A shared pure message snapshot validates and copies text roles/content at gateway and adapter boundaries before async work. Native OpenAI/OpenRouter preserve roles; Anthropic/Gemini combine the leading instruction prefix in their native instruction field. Separate instruction priority and mid-conversation semantics remain unsupported. See [plan](plans/142-developer-messages.md) and [contract](../contracts/client-developer-messages.md).

### Message text-part decoding

HTTP text-part normalization applies to all supported roles before the shared immutable message validator. The validator retains exact message keys, supported roles and leading-only system/developer instructions. Provider adapters retain string contracts and existing instruction/history mapping; concatenation does not preserve native block/cache boundaries. See [plan](plans/148-message-text-parts.md).

### Refusal response normalization

OpenAI and OpenRouter share bounded assistant-output validation. Preserve string/null content, optional string/null refusal and content_filter while retaining singleton validation and existing post-response failure accounting. Null content without a refusal/filter signal and malformed refusal fail safely. Delivered refusals do not trigger fallback; audit attempt success means delivery success. No refusal/content is copied into metadata audit or usage. See [plan](plans/146-refusal-outcomes.md) and [contract](../contracts/refusal-outcomes.md). Bounded native Anthropic refusal and Gemini SAFETY mappings are implemented separately; richer native outcomes remain open.

### Anthropic refusal normalization

After content-array validation, explicit Anthropic refusal maps to the shared compatible filter envelope. Valid text blocks are discarded as incomplete output; malformed/mixed content remains safe failure with possible billing. Provider details are neither mapped to metadata nor used for model routing. Preserve usage without inferring a billing waiver or enabling automatic refusal fallback. See [plan](plans/152-anthropic-refusals.md).

### Gemini safety normalization

Before normal text validation, bounded Gemini SAFETY prompt blocks without candidates and singleton SAFETY candidate blocks without content map to content_filter/null-content. Preserve alias and usage; metadata excludes provider feedback. Contradictory/populated/malformed data fails with possible billing. This is compatible response mapping, not IAM denial, and successful delivery does not invoke fallback. See [plan](plans/150-gemini-safety.md).

### Penalty control capture and mapping

HTTP and native adapters normalize null to omission, validate finite penalty ranges and capture scalars before awaits. OpenAI/OpenRouter retain external names; Gemini emits native generation fields even without other settings. Direct Anthropic rejects any supplied non-null control, including zero, without secret/transport or a fabricated provider usage row. IAM/limits/audit and existing controls remain shared; capability routing is unchanged. See [plan](plans/156-penalty-controls.md).

### Response-format capture and mapping

A shared pure snapshot validates and freezes the bounded format at HTTP and native adapter boundaries. OpenAI/OpenRouter forward it, Gemini maps native MIME, and Anthropic rejects JSON before credential resolution; text uses its default. Keep permission/limit/audit ordering and existing safe failures. No provider usage is fabricated for a pre-transport rejection. No prompt rewriting, output repair or capability-based route selection is introduced. See [plan](plans/154-response-formats.md).

### Top-k capture and mapping

HTTP and native boundaries normalize null to omission and validate/capture nonnegative safe integers before awaits. OpenRouter/Anthropic forward top_k; Gemini emits generationConfig.topK even without other settings and validates its int32 upper bound. Direct OpenAI rejects supplied values before secrets/transport. Existing IAM, limits, audit, scoped fallback and accounting remain shared; model-specific restrictions are not guessed or silently clamped. See [plan](plans/162-top-k.md).

### Seed capture and native ranges

Validate safe integers and normalize null to omission at HTTP and native boundaries; capture the scalar before credential awaits. OpenAI/OpenRouter forward seed, Gemini creates/extends generationConfig with a signed int32 seed, and unsupported Anthropic or Gemini ranges fail before secret/transport without fabricated usage. Existing IAM, limits, audit and fallback scope remain shared. No capability-aware candidate selection or deterministic-output guarantee is added. See [plan](plans/160-client-seed.md).

### Immutable speaker-name protocol data

The existing HTTP text-array normalization retains message keys; the shared snapshot now validates and freezes optional string name alongside role/content. OpenAI/OpenRouter emit the captured fields unchanged. Direct Anthropic/Gemini reject supplied names before secret resolution rather than rewriting text or silently discarding speaker semantics. Authorization, limits and audit/usage attribution still use the authenticated principal exclusively. Names remain outside metadata audit/error output. See [plan](plans/166-message-names.md).

### Selected message-name schema projection

The version-3 projector selects four message definitions and captures only their structural name properties and name-required booleans. Exact map validation rejects stale/rehashed malformed pins; fixed-host bounded fetching and safe diagnostics remain unchanged. Other message fields and full reference traversal are unimplemented. See [plan](plans/168-message-name-schema.md).

### Backend fingerprint normalization

OpenAI/OpenRouter normalizers validate and preserve the optional string/null upstream field; malformed values fail through existing post-response accounting. Fingerprints never enter metadata audit or principal decisions, and native adapters never synthesize them. See [contract](../contracts/system-fingerprint.md).

### Function invocation response normalization

The shared assistant normalizer preserves valid non-streaming function tool calls only when the tool_calls finish reason matches. It rejects malformed, duplicate, mismatched and legacy calls; adapters translate rejection into safe post-response failure/accounting. Native Anthropic/Gemini mapping remains separate; tool-result history is handled by the shared request validator. See [contract](../contracts/function-tool-responses.md).

### Validated text completion finish reasons

Compatible adapter normalizers validate stop/length/content_filter/null explicitly. Other or missing reasons use existing safe post-response failure/accounting; native provider mapping and routing policy remain unchanged. See [contract](../contracts/upstream-finish-reasons.md).

### Native text stop validation

The direct Anthropic/Gemini normalizer accepts only explicit text completion/truncation reasons after existing refusal/SAFETY special cases. Unsupported or missing reasons use safe post-response failure/accounting, keeping route authorization and native adapter contracts intact. See [contract](../contracts/native-stop-reasons.md).

### Captured logit bias

The gateway snapshots a finite numeric map with exact own string keys before asynchronous routing. Direct and delegated invokers validate native calls independently before secret resolution; only OpenAI/OpenRouter emit maps. Null omits the field. This changes no IAM, route eligibility, audit attribution or fallback policy. See [contract](../contracts/client-logit-bias.md).

## Function-tool request boundary

The chat HTTP validator and both native invokers use a shared bounded snapshot of function-tool declarations, choice and parallel-call controls. The HTTP boundary rejects malformed or non-function tools before route lookup. Native adapters snapshot before credential awaits; OpenAI/OpenRouter forward, and Anthropic/Gemini reject supported controls before credentials. IAM and selected final-provider scope are unchanged. Validated function-call responses and text-only tool-result continuation are supported; broader tool compatibility remains open under #116. See [plan](plans/180-function-tool-requests.md) and [contract](../contracts/client-function-tools.md).

## Function-tool history boundary

The shared message snapshot validator tracks pending function-call IDs across one assistant group and its tool-result messages. It rejects orphan, duplicate, interrupted and unresolved groups before routing or credential lookup. The HTTP text-part normalizer handles tool-result text arrays and preserves assistant null/omitted content for call groups. Direct OpenAI and delegated OpenRouter forward the immutable history; native Anthropic/Gemini reject it before secrets. Each continuation is a new authenticated, policy-evaluated, limited and audited model request. See [plan](plans/184-function-tool-history.md) and [contract](../contracts/function-tool-history.md).

## HTTP client disconnection signal

The shared Node HTTP bridge attaches a per-request AbortSignal, aborts it on interrupted upload or premature response closure, and removes its lifecycle listeners when handling and delivery finish. Existing pipeline streaming preserves downstream backpressure and cancels the active body on connection loss. A response returned after disconnection is cancelled without a fallback socket write. Normal completed responses do not abort. The [delegated HTTP composition](../contracts/delegated-http-stream.md) integrates upstream signal propagation and audited interruption for public text streams; direct-provider cancellation remains open. See [contract](../contracts/http-client-disconnection.md) and [plan](plans/208-http-client-disconnection.md).

## Internal OpenRouter stream cancellation

The text-stream invoker accepts an optional per-call AbortSignal, captured before secret awaits and combined with the attempt timeout. Early cancellation prevents HTTP; dispatched and response-started cancellation retain conservative billing metadata. The SSE parser owns the reader abort listener, cancellation and lock cleanup, and stops buffered event emission after abort. Output callbacks remain cooperatively cancellable. Existing non-streaming defaults and route failure accounting remain intact; the [HTTP composition](../contracts/delegated-http-stream.md) implements public delegated text streaming and separate delivery-interruption audit. Physical socket acknowledgment and durable failed-audit recovery remain open. See [plan](plans/210-openrouter-stream-cancellation.md) and [contract](../contracts/openrouter-stream-cancellation.md).

## Delegated HTTP text stream delivery

The chat boundary dispatches validated delegated stream:true through the existing scoped coordinator and a one-frame, zero-high-water-mark Fetch response handoff. It returns SSE only at the first validated delta, awaits pulls, and links request/body cancellation to the per-attempt upstream signal. A fixed path-specific SSE error terminates started failures without DONE. Usage and required outcome audit precede final frames. PostgreSQL composition supplies the trusted streaming invoker; a separate allowlisted stream-interrupted event records delivery loss without changing a successful upstream usage record. Physical socket acknowledgment and durable failed-audit recovery remain open. See [plan](plans/212-delegated-http-stream.md) and [contract](../contracts/delegated-http-stream.md).

## Stream usage option capture

A shared pure snapshot validates nullable options and freezes only the optional include_usage boolean at HTTP and delegated native boundaries before awaits. Streaming requests forward the captured object; null/omission add no field. Non-null nonstream options reject before secrets. Final framing and accounting ignore the deprecated flag, preserving OpenRouter's unconditional usage convention. Version 6 pins the request reference and nested option definition. See [plan](plans/214-stream-usage-options.md) and [contract](../contracts/stream-usage-options.md).

## Delegated stream fingerprint projection

The decoder captures optional fingerprint scalars, the encoder validates their bounded type independently, and the sequence retains only the actual final usage-event fingerprint for the complete outcome. The coordinator projects that metadata after required usage/audit persistence. Fingerprints do not participate in IAM, route identity or usage attribution. See [contract](../contracts/stream-fingerprints.md).

## Midstream error identity capture

The coordinator supplies a frozen allowlisted id/created/model projection with validated frame callbacks. The HTTP adapter caches only completed body handoffs and uses this narrow identity for compatible error chunks, without retaining response content or widening operational metadata. See [contract](../contracts/midstream-error-chunks.md).

## Compatible completion projection

Managed/delegated nonstream success returns share a narrow client projection after required accounting/audit. Only compatible chat.completion objects with unavailable fingerprint are cloned with null; native adapters and opaque results are unchanged. See [plan](plans/226-compatible-fingerprint-null.md) and [contract](../contracts/compatible-completion-fingerprints.md).


## Delegated streaming refusal projection

The bounded decoder captures refusal string/null alongside optional role/content and the serializer independently validates and JSON-encodes it. Sequence state and complete outcomes retain no refusal transcript. Usage-only events remain content-free, including refusal; synthesized final frames never replay earlier text. See [contract](../contracts/stream-refusals.md).

## Logit-bias structural selection

Version 7 adds logit_bias to the exact source field map while preserving the existing definitions and streaming/message selections. Canonical provenance/projection digests require an explicit review; source comparison never updates the pin automatically. Runtime validation and security/accounting paths are unchanged. See [plan](plans/220-logit-bias-schema.md).

## Streaming native finish reason projection

Delegated text streaming preserves exact optional native_finish_reason string/null on choices through both HTTP bases, including the actual repeated-finish usage event. Final metadata never falls back to earlier deltas, and empty-choice usage supplies none. Incomplete usage remains unknown to clients; malformed metadata fails safely even with incomplete usage. Canonical reasons, IAM, limits, required usage/audit gates and operational secrecy remain unchanged. Ordinary and terminal chunks, safe first/later failures, denial paths and actual OpenAI SDK retention are covered by [contract](../contracts/stream-native-finish-reason.md) and [plan](plans/266-stream-native-reason.md). Current official ChatStreamChoice and the pinned OpenRouter SDK omit this extension; SDK stripping and source coverage remain explicit gaps. Managed/tool streaming, full instance conformance and release gate #116 remain open.

## Delegated verbosity request preparation

Both chat bases accept optional nullable verbosity with low/medium/high/xhigh/max for delegated nonstream and text streaming. Capture and forward supplied values exactly without defaults; null is a local omission allowance. Invalid values reject before routing, and native Google Gemini rejects supplied non-null values before credentials; direct OpenAI supports low/medium/high and Anthropic maps all five levels to effort. Existing IAM, limits, required accounting/audit, fixed destination scope and operational secrecy remain unchanged. Public HTTP, immutable request, tool-history and SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/268-client-verbosity.md). Current official ChatRequest and pinned OpenRouter SDK omit this documented field; SDK stripping, native capability mappings and source drift selection remain explicit gaps. No complete compatibility claim; release gate #116 remains open.

## Direct OpenAI verbosity mapping

Registered direct OpenAI nonstream chat forwards optional low/medium/high verbosity at top level on both HTTP bases. Null/omission inject no field/default; xhigh/max on direct OpenAI and non-null Gemini values reject before credentials; Anthropic maps all five levels to effort. Exact capture, sampling/output/tool controls, IAM, limits, required ledger/audit and safe possibly-billed failures remain effective. HTTP and actual SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/270-openai-verbosity.md). Model capability differences, Google mapping, native thinking/rich responses, managed streaming and OpenRouter source/SDK gaps remain explicit. Depends on PR #269; release gate #116 remains open.

## Direct Anthropic verbosity mapping

Registered direct Anthropic nonstream chat maps optional low/medium/high/xhigh/max verbosity to output_config.effort through both HTTP bases. Null/omission inject no output_config/default; no beta header or thinking configuration is added. Preserve native output caps, sampling/instruction translation, immutable capture and IAM/limits/required ledger/audit controls. Model support differs; existing non-text/thinking blocks still fail safely with possibly-billed accounting. Tests cover HTTP, actual compatible SDK sockets and that response limitation. See [contract](../contracts/client-verbosity.md) and [plan](plans/272-anthropic-verbosity.md). Depends on #271/#269; Google/native stream/thinking response/source/SDK compatibility and release gate #116 remain open.

## Delegated reasoning effort request preparation

Both chat bases accept optional nullable reasoning_effort with max/xhigh/high/medium/low/minimal/none for delegated nonstream and text streaming. Capture and forward exact supplied values without defaults; approved model/provider scope, IAM, limits, output controls and required accounting/audit stay unchanged. Invalid values reject before routing, while direct Anthropic and unsupported Gemini values reject before credentials; direct OpenAI and the bounded Gemini subset map native fields. Actual SDK mapping and public-boundary cases are covered by [contract](../contracts/client-reasoning-effort.md) and [plan](plans/274-reasoning-effort.md). Fresh official OpenAPI and pinned SDK include max, unlike the shorter parameter overview. The current schema pin tracks reasoning_effort. Structured reasoning, other native mappings and richer request/history/response remain explicit gaps; request forwarding alone does not certify full reasoning compatibility. The direct OpenAI extension depends on PR #275; release gate #116 remains open.

## Direct OpenAI reasoning effort

Direct OpenAI forwards optional none/minimal/low/medium/high/xhigh/max as native reasoning_effort on nonstream requests through both bases. Null/omission inject no field or default; capture occurs once before credentials. Anthropic and unsupported Gemini non-null values reject before secrets, and managed streaming remains unsupported. IAM, Deny, limits, required audit/ledger and safe possibly-billed errors retain existing behavior. Model support/defaults differ; forwarding does not certify native reasoning response/history/usage capabilities or structured reasoning. See [plan](plans/278-openai-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Direct Gemini thinking levels

Direct Gemini maps optional minimal/low/medium/high to generationConfig.thinkingConfig.thinkingLevel without changing maxOutputTokens or other native settings. Null/omission add no thinking config/default; none/xhigh/max reject before credentials. No budget or nearest-level alias is invented. Models support different levels and Gemini 2.5 requires separate budgets; upstream capability rejection remains safely accounted. Returned thought:true or malformed thought flags fail safely instead of merging thinking into visible text; absent/false flags retain ordinary text behavior. IAM, Deny, limits, required audit/ledger and billing uncertainty remain shared. Thinking signatures/history/token details and managed streams remain gaps. Anthropic reasoning-effort mapping and its interaction with verbosity remain unresolved. See [plan](plans/280-gemini-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Optional persisted discovery metadata

Migration 010 adds a nullable bounded JSONB snapshot to catalog_models. The reader and HTTP boundary share strict known-field validation and immutable capture. Malformed snapshots invalidate catalog reads, including SQL route resolution; successful listing snapshots are captured before audit awaits. Only /api/v1 includes rich fields plus filtered total_count and relative continuation links under the [paging contract](../contracts/model-list-paging.md); terminal pages use links.next:null. No live source fetching, aggregation rule, metadata publication API or broader filter support is settled here. See [plan](plans/228-discovery-metadata.md) and [contract](../contracts/model-discovery-metadata.md).

## Visible model-list paging

A pure strict query parser permits only compatible offset/limit. The handler validates the entire catalog, captures metadata and applies unchanged enabled/model/provider IAM filtering before slicing and projecting the selected page. Fixed relative continuation links avoid incoming-host influence; total_count reflects the visible list while audit count reflects returned entries. Current SQL catalog order is preserved. Fresh authorization/catalog is read on every page; stable multi-request snapshots are not inferred. See [plan](plans/230-model-list-paging.md).

## Official SDK non-streaming tool harness

Real local sockets connect the pinned official SDK to the Node/HTTP boundary and existing direct/delegated invokers with fixed-host controlled transport. A returned assistant call group supplies the subsequent bounded history; the SDK's camelCase fields are checked against exact upstream snake_case data. Fresh security gates and per-request usage are observed at public boundaries. The SDK remains development-only. See [contract](../contracts/official-sdk-tools.md).

## Shared finish-reason structural selection

Version 8 adds ChatFinishReasonEnum to the exact selected definitions map and retains all prior projections unchanged. The existing bounded annotation-aware projector tracks its structural enum/type/nullability and extension data without traversing other non-streaming response definitions. Provenance/hash/version changes are explicit; runtime validation and IAM/accounting remain unchanged. See [contract](../contracts/openrouter-schema-drift.md) and [plan](plans/236-finish-reason-schema.md).

## Delegated reasoning delta projection

The bounded decoder captures optional reasoning string/null alongside role/content/refusal and the client encoder independently validates and JSON-frames it. Sequence state, complete outcomes and accounting retain no transcript. Usage-only deltas reject substantive reasoning rather than discard content; synthesized usage never replays reasoning. Existing HTTP backpressure/cancellation/security gates remain shared. See [plan](plans/238-stream-reasoning.md) and [contract](../contracts/stream-reasoning.md).

## Non-streaming reasoning capture

The shared assistant normalizer captures optional reasoning once, validates string/null and projects it through both ordinary/refusal and function-call branches. Existing invokers already carry the normalized message through required accounting/audit and alias projection. Content/finish validation and native Anthropic/Gemini handling remain unchanged; no reasoning enters operational metadata or accounting schema. See [plan](plans/240-nonstream-reasoning.md) and [contract](../contracts/nonstream-reasoning.md).


## Nonstream response source drift

Version 9 projects the fixed successful JSON response reference and exactly ChatResult, ChatChoice and ChatAssistantMessage in responseDefinitions. Existing bounded annotation-aware canonicalization and integrity gates remain; prior projections and source digest are unchanged. Referenced usage, rich content and multimodal/reasoning-detail definitions are not traversed. Runtime validation and security/accounting controls remain unchanged. See [contract](../contracts/openrouter-schema-drift.md).


## Chat usage source drift

Version 10 adds an exact usageDefinitions map for ChatUsage, CostDetails and ServerToolUseDetails using existing bounded annotation-aware canonicalization. Inline token details and the two explicit referenced definitions are tracked without recursive schema traversal. Prior selections and official source hash are preserved. No runtime usage/accounting or security path changes. See [contract](../contracts/openrouter-schema-drift.md).


## Compatible nonstream usage availability

The shared managed/delegated success projection runs after required usage persistence and outcome audit. On /api/v1 it clones normalized completions needing adjustment and removes usage unless all three counters are safe nonnegative integers. It does not mutate native responses or ledger inputs, derive counters or change streaming/opaque responses. See [contract](../contracts/compatible-completion-usage.md).


## Nonstream service tier metadata

Both OpenAI-shaped normalizers capture service_tier once, reject non-string/non-null supplied values under existing safe possibly-billed failures and project valid optional scalars on ChatCompletion. Shared gateway cloning retains them; explicit audit/usage extraction excludes them. No native Anthropic/Gemini translation or source-pin refresh. See [contract](../contracts/service-tier-responses.md).


## Delegated stream service tier metadata

The decoder common metadata, independent encoder base, sequence outcome and delegated usage handoff carry optional serviceTier scalars. Final metadata comes only from the actual usage event, captured once at serialization; terminal identity remains id/created/model. Required ledger/audit precedes final frames. Existing source projection already selects ChatStreamChunk. See [contract](../contracts/stream-service-tiers.md).


## Delegated min-p sampling subset

HTTP parsing captures validated optional min_p, and shared delegated preparation repeats validation before asynchronous credentials and freezes the exact scalar in its body. Both delegated invocation modes reuse this boundary. Direct registered adapters reject non-null values before secrets. No routing/capability/default changes or source-pin refresh. See [contract](../contracts/client-min-p.md).

## Min-p request source drift

Version 11 adds min_p to the exact nineteen-field request map using the existing structural projector. All version-10 selections and source digest are preserved; current number/null and double format have no encoded bounds or default. See [plan](plans/254-min-p-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated top-a sampling subset

HTTP parsing captures validated optional top_a, and shared delegated preparation repeats validation before asynchronous credentials and freezes the exact scalar in its body. Both delegated invocation modes reuse this boundary. Direct registered adapters reject non-null values before secrets. No routing/capability/default changes or source-pin refresh. See [contract](../contracts/client-top-a.md).

## Top-a request source drift

Version 12 adds top_a to the exact twenty-field request map using the existing structural projector. All version-11 selections are preserved; source provenance is explicitly refreshed; current number/null and double format have no encoded bounds or default. See [plan](plans/258-top-a-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated repetition-penalty sampling subset

HTTP parsing captures validated optional repetition_penalty, and shared delegated preparation repeats validation before asynchronous credentials and freezes the exact scalar in its body. Both delegated invocation modes reuse this boundary. Direct registered adapters reject non-null values before secrets. No routing/capability/default changes or source-pin refresh. See [contract](../contracts/client-repetition-penalty.md).

## Repetition penalty request source drift

Version 13 adds repetition_penalty to the exact twenty-one-field request map. Every version-12 selection and official source digest are preserved. The current number/null and double shape encodes no bounds or default. See [plan](plans/262-repetition-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Nonstream native finish reasons

Two compatible normalizers capture native_finish_reason once, validate string/null/absence and preserve it on the normalized choice. Native adapters omit it; standard reason validation remains unchanged. Metadata stays outside operational accounting/audit/error bodies. See [plan](plans/264-native-finish-reason.md) and [contract](../contracts/native-finish-reason.md).

## Reasoning-effort request schema

Version 14 adds reasoning_effort to the exact twenty-two-field request map. All version-13 selections and the official source digest remain unchanged. The inline string/null enum includes seven string levels and null, with no default; its unknown-value extension remains structural data. See [plan](plans/276-reasoning-effort-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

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

## Bounded client JSON-schema format

The shared response-format snapshot captures an immutable, bounded JSON tree before asynchronous routing and provider credentials. Direct OpenAI/delegated OpenRouter forward json_schema, preserving supplied schema objects or exact omission without an invented default; direct Anthropic/Gemini reject it before secret resolution. Schema references remain literal data and grant no URL access or destination authority. Output validation/repair, native schema translation and capability-aware selection remain unresolved follow-up scope, with existing IAM, audit and usage controls unchanged. See [contract](../contracts/client-response-formats.md) and [plan](plans/296-json-schema-formats.md).

## Detail-only assistant completion normalization

The shared nonstream assistant normalizer checks its already-validated immutable detail snapshot for a nonempty summary/text/encrypted payload when stop/length has missing/null content. It projects that same snapshot and normalizes missing content to null, without interpreting signatures or encrypted data. Empty/metadata-only details cannot bypass content/tool/finish validation. Provider invocation, IAM, audit and accounting ordering are unchanged. See [contract](../contracts/nonstream-reasoning-details.md) and [plan](plans/302-detail-only-reasoning.md).

## Scalar reasoning history boundary

HTTP text normalization retains assistant reasoning markers for the strict message snapshot, which captures each scalar once into immutable ordinary/function histories before routing. Delegated transport forwards that snapshot. Direct adapters reject supplied reasoning before credentials until native mappings are defined; the OpenAI SDK has no equivalent request field. Pending tool-result validation and invocation/persistence ordering remain unchanged. Client-supplied reasoning grants no routing/execution or authenticated authority. See [contract](../contracts/client-reasoning-history.md) and [plan](plans/304-assistant-reasoning-history.md).

## Delegated assistant reasoning details history

Delegated OpenRouter accepts assistant reasoning_details history with validated summary/text/encrypted arrays on both chat bases, including existing ordinary text streams and nonstream complete function groups. Preserve omission, empty arrays, opaque payloads/signatures, nullable metadata and item order in immutable snapshots before asynchronous routing. Ordinary null/missing assistant content is accepted independently of scalar or detailed payloads under the delegated no-text history contract. Malformed/non-assistant fields and incomplete tool results reject before routing; all direct providers reject supplied details before credentials. Authentication, complete destination IAM/Deny, limits, required persistence and safe failure accounting remain shared; history never enters operational records/errors. No decryption, authenticity, token inference, server tools, tool streams or native mapping is enabled. Actual SDK sockets replay returned details through both bases; full #116 certification stays open. See [plan](plans/306-assistant-reasoning-details-history.md) and [contract](../contracts/client-reasoning-details-history.md).

## Message history source selection

Pin/projector version 17 explicitly selects ChatMessages and complete system/developer/user definitions in addition to all previous structures and already-selected assistant/tool schemas. Unchanged-parent role/union/discriminator/content/required/configuration-reference changes cause drift; editorial and unselected rich/configuration changes stay ignored. Missing/malformed source containers, rehashed invalid exact maps and older versions reject. The credential-free fixed-host refresh preserves prior selections and documents unrelated full-source changes. No runtime support, IAM, secret, usage or audit behavior changes; rich/configuration recursion and full external-client certification remain open. See [plan](plans/308-message-history-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated reasoning summary snapshot

Both chat bases accept an optional reasoning object with optional summary auto/concise/detailed/null for delegated OpenRouter nonstream and existing ordinary text streams. Preserve omission, empty object and null summary without defaults. Immutable single captures precede routing/credentials; malformed/unknown keys and values reject early. Top-level reasoning_effort and nested effort follow the bounded alias rules below; legacy inclusion, budget, exclusion and activation follow their documented subsets below. All direct providers reject supplied configurations, including {}, before secrets. Shared authentication, full destination IAM/Deny, limits, required audit/usage, safe possible-billing outcomes and operational privacy remain intact; stream final success still requires persistence. Actual SDK sockets cover both bases/modes and effort coexistence. Forwarding does not guarantee summaries, authenticate history, infer costs or enable native/tool streams. Pin v18 now selects the reasoning request field and summary enum; broader controls and complete #116 certification remain open. See [plan](plans/310-reasoning-summary.md) and [contract](../contracts/client-reasoning-summary.md).

## Reasoning summary source selection

Pin/projector v18 selects ChatRequest.reasoning and ChatReasoningSummaryVerbosityEnum, preserving all prior structures. Unchanged-parent summary enum/reference/null/default/constraint/extension and inline required/effort changes cause drift; annotations remain ignored while literal data remains structural. Malformed/missing source containers, invalid rehashed exact maps and older versions reject. The explicit fixed-host refresh preserves the prior source digest; offline checks do not fetch or rewrite pins. Runtime scope, destination IAM, credential access, audit and accounting are unchanged. Broader nested controls, native mapping and full instance/external-client certification remain open. See [plan](plans/312-reasoning-summary-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Captured reasoning effort aliases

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

Nonstream token probability controls are captured at client/adapter boundaries. Shared deep immutable choice-level snapshots validate content/refusal groups, alternatives and bytes under explicit local bounds; managed OpenAI/delegated OpenRouter preserve supplied data. Native Anthropic rejects supplied controls before secrets; #424 extends supported streaming paths and #426 adds nonstream Gemini normalization. Existing aggregate-only accounting, required handoffs and operational privacy remain shared. No probability synthesis, model capability defaults, or ledger migration is implied. See [contract](../contracts/nonstream-logprobs.md).

The fixed structural projection selects nullable probability controls and whole token/group definitions in version 20, keeping existing maps and trusted offline/live check boundaries. Native probability mappings and runtime model capabilities are separate; source-prose bounds remain outside structural validation. See [contract](../contracts/logprob-schema.md).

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

A separate version-1 projector captures GET /models (operationId getModels) and exactly offset, limit, output_modalities, supported_parameters and context inline operation parameter objects. Reuse existing canonical annotation handling; preserve structural schemas, explicit optionality, serialization and extensions. Exact maps/provenance/digests reject malformed/stale/rehashed invalid pins. Supported inherited parameter shapes/references require review; unselected structures and referenced schema targets remain outside detection.

The CLI validates both pins before one credential-free fixed-host bounded fetch, compares both selected subsets with safe fixed diagnostics and never writes pins. The chat version-30 pin stays byte-identical. Gateway/runtime/IAM/accounting behavior is unchanged. See [plan](plans/458-model-query-schema.md) and [contract](../contracts/model-query-schema.md).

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

The isolated runner attaches a valid synthetic one-pixel PNG using the pinned CLI file option and explicit fixture text/image input modalities. Reuse the real Node gateway and existing fixed-host native/delegated transport fixtures. Inspect image-bearing captured requests for exact omitted-detail URL/native MIME/base64, and require the attachment on every tool-result continuation. Image probes supply a fixed title to suppress auxiliary title generation and require exactly one image on every captured request. Existing non-image probes retain auxiliary calls. Cover six modes on four route/provider combinations and both bases while retaining child/config isolation, fixture-only tool permissions, authentication/IAM/limits and private usage/audit. The HTTP header fallback is scoped to delegated routes after approved route resolution; explicit native body session_id remains unsupported. No native session equivalent, discovery, schema-pin or authorization policy change is introduced. See [plan](plans/470-opencode-inline-images.md).

Preserve the body-presence marker from parsed JSON before asynchronous route resolution. Existing normalization validates/captures the selected identifier once. After resolving a managed route, remove only a header-derived session_id from the immutable-content request copy before shared invocation. Explicit body identifiers retain native rejection; delegated body/header precedence and exact forwarding remain unchanged. Do not forward arbitrary headers or substitute native user/cache/metadata.

## Authorized output modality lists (#472)

GET /api/v1/models accepts one comma-separated output_modalities value limited to `text` or standalone `all`. `text` selects any matching captured published output after enabled model AND final-provider IAM; missing/empty metadata cannot establish a match. `all` is a standalone sentinel imposing no modality condition; omitted filters preserve the complete current authorized chat-scoped list without an implicit text default. Reject empty/duplicate/unknown/non-text/case/whitespace items, mixed `all`, and repeated query keys before catalog reads. Duplicate rejection and finite vocabulary bounds are explicit local restrictions.

Retain conjunction with other fields, search/order/paging, full-list behavior above500, and fixed relative continuation links preserving validated list order. Each page reevaluates current catalog/IAM. Whole-catalog validation, required private audit, metadata capture, safe dependency errors and no inference/secret/limit/usage calls remain enforced. Installed OpenRouter1.4.18/OpenAI7.23.0 socket tests cover text/all, pagination and fresh Deny. All three source pins remain byte-identical; metadata freshness, broader discovery queries, full #116 and unresolved #7 remain open. See [plan](plans/472-model-output-filters.md) and [contract](../contracts/model-output-filters.md).

## All-member input and parameter filters (#474)

GET /api/v1/models accepts one comma string containing one to four distinct exact input modalities (text/image/audio/file) and one comma string containing one to64 distinct lower_snake_case parameter identifiers, each1..128 characters. Require every requested input and parameter in captured published metadata after enabled model AND final-provider IAM. Missing/empty metadata cannot establish capability. Output lists still match any; different fields combine conjunctively. Parameter all and unknown valid tokens remain exact identifiers, never ignored/wildcarded. Input all, duplicates, blanks, unknown input values, case/whitespace variants, excessive bounds and repeated keys reject before catalog reads.

Complete credential-free official pair queries in both orders matched singleton intersections and contained every requested member. This supports the bounded AND contract empirically; the plain-string source schema does not encode it. Local64 capacity, uniqueness/vocabulary and exact unknown-parameter behavior are explicit restrictions. Preserve omitted-filter behavior, all other search/order/paging semantics, complete filter-only lists, fixed relative continuations retaining ordered scalar lists, fresh page IAM, whole-catalog validation, required private audit and no inference/secret/limit/usage calls. Installed SDK sockets and public boundaries cover success, Deny and failure. All three pins remain unchanged; metadata freshness, selected-provider capability, other query fields, full #116 and unresolved #7 remain open. See [plan](plans/474-model-capability-lists.md) and [contract](../contracts/model-capability-lists.md).

## Administrator-published descriptive metadata (#476)

Complete model snapshots may include own optional description strings of 0..8192 UTF-16 units and expiration_date/knowledge_cutoff strings of 0..256 units or null. Preserve exact whitespace, empty strings, explicit date null and omission; reject supplied undefined, wrong scalar types and excessive bounds safely. Dates remain opaque informational strings: they do not automatically disable aliases, change approved routes or expand search/order. Required metadata fields remain required.

Extend the shared known-field snapshot validator with own-property conditional scalar capture, reading each value once and freezing the result before asynchronous handoffs. PostgreSQL listing and route resolution reuse that validator; valid past expiration retains the same approved route. Existing nullable JSONB object and 64 KiB cap require no migration/backfill. Malformed hidden metadata fails the whole catalog and required audit failure suppresses output. Optional inherited values are omitted, and getter failures stay private. See [plan](plans/476-model-descriptive-metadata.md) and [contract](../contracts/model-descriptive-metadata.md).

## Informational model identifiers (#478)

Extend the shared known-field metadata validator and own conditional projection for the root Hugging Face identifier and nested tokenizer/instruction-format fields. Read each supplied scalar once and freeze the root/architecture snapshot before asynchronous audit/database handoffs. Open enum strings remain opaque; nullable descriptive text handling is reused without weakening required nonblank names. Own undefined, wrong types, tokenizer null and overlong values fail the complete catalog safely. PostgreSQL route/list boundaries reuse this validation and retain existing routes, JSONB shape/cap and migrations. No loading, fetching, tokenization or native prompt translation is introduced. See [plan](plans/478-model-identifier-metadata.md) and [contract](../contracts/model-identifier-metadata.md).

## Reasoning and alias discovery metadata (#480)

Two own-object capture helpers extend the shared metadata validator: strict own required mandatory/slug/name, known optional fields, exact bounded strings, boolean validation and frozen nullable effort arrays. Capture root/nested/array values once before audit/database handoffs; inherited optional values stay omitted. Unknown/missing/malformed supplied fields fail the complete catalog safely. HTTP projection and PostgreSQL list/route validation reuse these snapshots, keeping approved routes and nullable JSONB/64 KiB storage unchanged. Metadata does not drive native request defaults, alias redirects, capability aggregation or accounting. See [plan](plans/480-model-capability-metadata.md) and [contract](../contracts/model-capability-metadata.md).

## Informational model benchmarks (#482)

Extend the shared snapshot validator with optional own benchmarks: own required design_arena and optional own artificial_analysis. Require all known row/index fields, finite scores, nullable indices and signed safe-integer ranks; preserve exact labels, duplicates and supplied row order within 64 rows/256 UTF-16 units. Capture each nested field and validated array length once; inspect bounded own indices without invoking supplied iterators or accepting inherited hole fillers. Freeze the benchmark root, indices, array and rows before asynchronous handoffs. Inherited optional fields are omitted; malformed hidden values and thrown getters fail safely before catalog filtering.

HTTP and PostgreSQL list/route boundaries reuse the captured snapshot without changing IAM, audit, approved routes or metadata authority. Existing nullable JSONB object/64 KiB cap and migrations stay unchanged; independently valid row/label bounds may exceed the aggregate storage cap and be rejected by storage. No benchmark fetch, refresh, normalization, ranking/route choice or query expansion is added. See [plan](plans/482-model-benchmark-metadata.md) and [contract](../contracts/model-benchmark-metadata.md).

## Informational model pricing adjustments (#484)

Extend the shared pricing snapshot with explicit required own prompt/completion, optional own discount and overrides. Capture each known own price once using the existing 128-unit nonnegative decimal/scientific validator. Capture finite optional discount/token/time numbers without inferred ranges. Override arrays contain 0..64 known-field objects; optional UTC day arrays contain 1..64 open strings of 0..256 UTF-16 units. Empty override objects and duplicate rows/days are preserved. Capture validated lengths and bounded own indices once, reject inherited holes and ignore supplied iterators; deeply freeze all pricing/override/day objects and arrays before handoffs. Inherited optional fields are omitted and thrown getters fail privately.

HTTP projection and PostgreSQL list/route validation reuse this snapshot before filtering, preserving IAM/Deny, required audit, existing queries/pages, approved routes and nullable JSONB object/64 KiB cap with no migration. Independently valid bounds can exceed the aggregate cap. No price fetching, discount arithmetic, condition matching, inherited-price calculation, ranking or accounting authority is added. See [plan](plans/484-model-pricing-adjustments.md) and [contract](../contracts/model-pricing-adjustments.md).

## Pre-registered SSO identity bindings (#486)

Migration011 adds C-collated exact issuer/subject keys, a composite primary key and a restricting FK to existing IAM principals; multiple bindings may name one principal. The bundled TypeScript reader captures own bounded well-formed opaque strings and freezes projected parameters before one joined binding/principal query. Return only an active human ID; missing/inactive/service state yields no identity, and malformed/ambiguous/mismatched/dependency failures expose fixed errors without claims or causes. No cache, normalization, email fallback, automatic account creation, JWT/key fetching or public authentication is introduced. State changed after this read is not revalidated; later verification and current policy/audit boundaries remain necessary. See [plan](plans/486-sso-identity-bindings.md) and [contract](../contracts/sso-identity-bindings.md).

## Internal SSO token-management composition (#488)

Project own access-token/request/target/expiry (finite number or literal `"never"`) fields once before asynchronous work. The trusted access-token verification port precedes binding SQL; only a verified exact current active-human mapping derives the internal authenticatedActorId. Reuse current-policy token management without copying IAM or mutation logic. Verification rejection or missing/non-human binding yields fixed unauthenticated errors before management; malformed verifier claims and verifier/binding failures expose safe authentication availability errors. Failed auth creates no management decision with an unverified actor. Existing decision/lifecycle events carry only approved management metadata, without raw access token or issuer/subject claims.

No authentication cache or public route is introduced. Binding and policy reads are separate and later changes are not transactionally revalidated. The configured factory wires a real local-key RFC 9068 verifier with immutable administrator issuer/audience/RS256 keys, mandatory bounded claims, one-hour lifetime/age, 60-second skew and required auth_time. Its end-user meaning depends on trusted issuer semantics. Configuration/key changes require a rebuilt verifier; no network JWKS lookup, replay/introspection or public authentication audit is added. All migrations and OpenRouter pins remain unchanged. See [plan](plans/488-sso-token-management.md) and [contract](../contracts/sso-token-management.md).

## Reusable SSO human authentication (#490)

Capture the trusted verification/query ports once; validate bounded token input, verify JWT identity and resolve the existing exact current active-human binding. Return only a principal ID; sanitize rejection and dependency failures. The SSO issue/revoke composition delegates this stage and re-exports existing error constructors while retaining its operation ordering. This supports a future HTTP authentication stage without duplicating JWT/binding work, introducing a cache or bypassing current IAM. No HTTP contract is selected by this refactor. See [plan](plans/490-sso-human-authentication.md) and [contract](../contracts/sso-human-authentication.md).

## Public SSO proxy-token management HTTP (#492)

POST /management/v1/proxy-tokens accepts exact {principalId, expiresAt} (nonnegative safe integer epoch milliseconds or literal `"never"`) and returns 201 {credentialId, token}; POST /management/v1/proxy-tokens/revoke accepts exact {credentialId} and returns 200 {revoked}. Separate configured/injected Fetch and unbound Node factories authenticate an API-specific RFC 9068 Bearer against the current pre-registered active-human binding before bounded UTF-8 JSON/body/query validation. Derive actor IDs internally and reload current direct/role IAM afterward. No administrator bypass, caller actor/cap fields or authentication cache is added.

All responses, including routing and Node fallback, use no-store and fixed safe errors. Authentication denial/failure must append anonymous management-auth-denied/management-auth-unavailable metadata to gateway_audit_events with only server ID, timestamp and issue/revoke operation; failure returns 503. Preserve current IAM/Deny, required decision audit recording `lifetime_mode` and atomic credential lifecycle events. After Allow/audit, past/equal-now or over human30/service90-day finite expiry has a safe typed lifetime error mapped to 400; explicit `"never"` skips only finite expiry comparison while retaining owner-kind lookup and clock validation; broken clock/owner/database remain 503. Unknown revoke denies; already-revoked tokens still require current owner IAM before revoked:false.

Migration `023` adds nullable `expires_at_ms` with explicit `never_expires` coupling and decision `lifetime_mode`; no proxy client API, provider/route, limits, usage or source-pin changes occur. Factories do not activate owned runtimes. Concurrent changes between reads are not revalidated. Request IDs only correlate; lost issuance responses can leave valid unseen tokens, so no automatic retries/deduplication are provided. Audited binding provisioning, deployment ingress configuration, key refresh/replay/introspection, full #116 and unresolved #7 remain open. See [plan](plans/492-sso-management-http.md), [plan](plans/1301-proxy-token-lifetimes.md) and [contract](../contracts/sso-management-http.md).

## Owned SSO management runtime (#494)

The opt-in management runtime reuses the migrated PostgreSQL server lifecycle and composes the existing configured RFC 9068 Node factory on its own listener. Trusted startup code supplies the bind address, clock, request IDs, database connection and issuer configuration. Invalid bind input stops before opening a connection; migration, configuration and bind failures close an opened connection and expose a fixed startup error. Close waits for active requests, closes the server before the connection and shares one promise. Existing direct and dual inference runtimes retain their routes and startup behavior. Ingress exposure, audited identity-binding provisioning, key refresh and retry policy for lost issuance responses remain separate operational decisions. See [plan](plans/494-sso-management-runtime.md) and [contract](../contracts/sso-management-runtime.md).

## Benchmark discovery ordering (#498)

The compatible query parser accepts four selected benchmark sort literals already covered by the model-query pin. A pure comparator reads only captured validated metadata: the selected Artificial Analysis index or maximum Design Arena ELO, with missing scores last and stable local ties. Relational comparisons avoid subtraction overflow for opposite finite extremes. The gateway sorts the authorized filtered copy before paging; deep capture prevents audit-time source mutation from changing output. No new schema, upstream request, IAM authority or inference-candidate scoring is introduced. See [plan](plans/498-model-benchmark-sort.md) and [contract](../contracts/model-benchmark-order.md).

## Exact price discovery ordering (#500)

Build request-local sum keys from the two validated bounded base-price strings. Sparse decimal digits use BigInt powers, normalize carries in ascending power order and compare nonzero digits lexicographically from highest power. Work/storage depends on string length, including astronomically distant negative exponents; no exponent-sized power/zero expansion or floating-point money operation is needed. A comparator caches keys only for immutable captured metadata within one request, handles missing data before direction and sorts the authorized filtered copy before paging. No billing, conditional price application, provider ranking, schema or pin change follows. See [plan](plans/500-model-price-sort.md) and [contract](../contracts/model-price-order.md).

## Benchmark discovery range query flow (#502)

The query parser captures immutable per-index numeric bounds after validating syntax, length, finiteness and pair order. The existing model listing boundary validates the complete catalog, authorizes enabled aliases and final providers, then conjunctively applies inclusive ranges to captured Artificial Analysis scores before existing sorting/paging. Missing/null scores cannot match. Relative continuations canonically serialize numeric bounds and reload current state/policy. Query pin v3 captures six official numeric/null objects and reviewed offset nullable:false drift without changing runtime offset behavior; other pins/storage remain unchanged. See [plan](plans/502-model-benchmark-ranges.md) and [contract](../contracts/model-benchmark-ranges.md).

## Model details link capture (#504)

The shared metadata boundary validates root-relative detail strings using a fixed synthetic HTTPS origin, rejecting network authorities, backslashes and raw whitespace/control characters before preserving the original string. It does not use request host/forwarding headers or access the network. Absolute HTTPS credential checks and the 2,048-unit cap remain unchanged. HTTP and PostgreSQL list/route readers share the frozen snapshot; links add no routes, destinations or permissions. All source pins and migrations remain unchanged. See [plan](plans/504-relative-model-links.md) and [contract](../contracts/model-details-links.md).

## Typed nonstream retry-hint projection (#548)

The nonstream direct/delegated adapter captures Retry-After only on upstream 429/503 using a pure bounded ASCII delta-seconds parser. Known failure classes carry optional validated retryAfterSeconds without raw header/body text. The existing route coordinator projects a valid retry-category scalar only for its terminal provider-failed/upstream-failed result after awaited failed-attempt usage and outcome audit. Persistence/local errors have no hint field; success and later attempts do not inherit an earlier hint.

The fixed error serializer revalidates the scalar and sets only Retry-After on the existing 502 upstream_failed response; it does not alter numeric/symbolic body formats, request IDs, policy/limits, failure billing flags or fallback eligibility. The hint never enters audit/ledger schemas. HTTP dates require a separate normalization/clock contract and remain unsupported; streaming transports/frames are unchanged. No retries/sleeps, new route authority, source pins/dependencies or migrations are added. See [plan](plans/548-upstream-retry-hints.md) and [contract](../contracts/openrouter-error-schema.md#bounded-nonstream-retry-after-548); full #116 and unresolved #7 remain open.

## Allowlisted terminal upstream statuses (#554)

The registered nonstream adapters preserve observed 429/503 as optional typed upstreamStatus on known failure classes, requiring responseStarted true and matching rate-limit/server-error classification. A pure allowlist validator is reused in terminal managed/delegated projection after required failed-attempt usage/outcome audit. Status validity is independent of the bounded retry-hint scalar; missing/contradictory/unclassified metadata cannot become status authority.

Only the compatible nonstream gateway selects this status; legacy keeps generic 502. The fixed serializer retains numeric/symbolic bodies and safe reason/type/request IDs, with validated Retry-After permitted for upstream_failed429/502/503. Persistence/local failures omit the scalar, and a successful or later unclassified fallback cannot inherit it. Existing retry eligibility, response-start/billing flags, missing/duplicate usage and audit schemas stay unchanged. Streaming paths do not capture/project this field. No source pins, dependencies, migrations, raw diagnostic forwarding or new upstream destinations are added. See [plan](plans/554-upstream-statuses.md) and [contract](../contracts/openrouter-error-schema.md#compatible-observed-upstream-statuses-554); full #116 and unresolved #7 remain open.

## Pre-stream transient metadata projection (#558)

Eight registered text/function response consumers reuse the bounded Retry-After parser and known failure constructor allowlists for observed HTTP429/503 only, preserving best-effort body cancellation and existing response-start/possible-billing flags. Existing route coordinators revalidate status/hint after required failed-attempt usage and outcome audit; no new schema is needed.

The shared HTTP streaming adapter carries optional bounded metadata only for upstream/provider-failed terminal results. Before its first SSE response handoff and without cancellation, compatible JSON status uses the observed code and both bases may add a safe hint; legacy status stays502. After handoff or cancellation it discards the upstream overrides and preserves existing generic SSE/interruption-audit logic. Local/persistence failures cannot inherit metadata, and success/final fallback outcomes do not accumulate previous advisories. Registration, IAM, limits, retry eligibility, backpressure, final usage/DONE gating and operational records remain unchanged. See [plan](plans/558-prestream-errors.md) and [contract](../contracts/openrouter-error-schema.md#pre-stream-observed-status-and-retry-hints-558).

## Observed timeout scalar projection (#560)

Extend the pure status allowlist to observed408 with other/upstream classification and504 with server-error. Nonstream adapters supply rejected HTTP status; text/function consumers supply their known response status through the same constructor allowlist. Keep responseStarted:true/possiblyBilled:true and existing classification without converting transport timeout categories into protocol evidence. Route projection still revalidates observed matching metadata after required accounting/audit; no HTTP handler/status-format expansion is needed beyond the existing scalar union.

Keep Retry-After parsing limited to429/503 and suppress contradictory hints for validated408/504 in both constructors and terminal route projection, so legacy502 cannot inherit them. Existing unknown-status behavior, generic started-stream errors/interruption audit, safe local/persistence errors, cancellation and fallback eligibility remain. No new route authority, schema, dependency or pin. See [plan](plans/560-timeout-statuses.md) and [contract](../contracts/openrouter-error-schema.md#observed-upstream-timeout-statuses-560).

## Executable service adapter (#564)

The npm start command composes the persisted dual-route runtime through an explicit trusted deployment bootstrap module. The executable validates environment configuration, owns listener/clock/request IDs and handles process signals with a single bounded drain. No secret-manager or limits policy is silently supplied. Readiness, manifests, secret adapters, quotas, SSO listener lifecycle and recovery remain separate. See the [service guide](guides/service.md) and [contract](../contracts/gateway-service.md).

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

### Canonical HTTP-date retry capture (#620)

The shared retry parser optionally receives a millisecond wall-clock instant (default Date.now), shape-checks canonical IMF-fixdate, requires exact UTC round-trip and converts to nonnegative ceiling-rounded seconds. All adapters retain existing observed429/503 capture and coordinator revalidation. Delay is not recalculated after persistence; upstream Date never overrides the local clock. Numeric validation, status/usage/audit/IAM/privacy and post-frame isolation remain unchanged. No new dependency, storage field, retry or irreversible domain decision. See [plan](plans/620-http-date-retry.md).

## Asctime normalization (#622)

The shared Retry-After parser recognizes the fixed24-character RFC9110 asctime grammar, converts its implicit UTC and either permitted day form to IMF-fixdate, then reuses exact weekday/calendar/year1601..9999 validation and capture-time ceiling normalization. No generic local-time parse, upstream Date skew correction, new status/fallback/retry behavior, persistence fields, dependencies or source pins. RFC850 and full HTTP-date remain unsupported. Existing privacy, required handoffs and post-frame isolation are unchanged. See [plan](plans/622-asctime-retry.md).


### RFC850 retry capture (#624)

The shared parser recognizes only exact full-weekday RFC850 grammar and normalizes to IMF-fixdate. A finite capture clock with UTC year1601..9999 sets a cutoff via UTC full-year +50 (February29 overflow follows UTC calendar normalization to March1). Select the latest matching two-digit year not later than that cutoff, then apply existing canonical calendar/weekday/year checks and safe ceiling seconds. Numeric/IMF/asctime retain their previous behavior. No Date-header trust, dependency, storage, retry/status or streaming changes. Supersedes earlier RFC850 exclusion only; liberal HTTP-date parsing remains unsupported. See [plan](plans/624-rfc850-retry.md).


## Bounded Gemini escaped definition pointers (#626)

Explicit strict:false Gemini schema transport accepts ASCII slash/tilde after the initial letter/underscore in root-$defs keys (decoded length1..64), with exact RFC6901 ~1/~0 escapes in a single local pointer token. Resolution decodes once; literal a~1b and a/b stay distinct. Captured schemas transport unchanged through both bases, actual OpenAI SDK sockets and native text streams. Named anchors and escaped pointers share canonical cycle identity. All unused definitions, depth16/shared20,000 visits/128 definitions, IAM/limits/accounting/privacy and existing strict/tool/Anthropic exclusions remain enforced. Raw pointer path separators, malformed escapes, URI decoding, fetching and nested definitions remain unsupported. No generated-output validation, equivalence, live-provider or operational certification. This supersedes only prior slash/tilde-key and escaped-token exclusions; full #116 and unresolved #7 remain open. See [plan](plans/626-escaped-definition-pointers.md).


## Bounded Gemini numeric-leading definition names (#628)

Explicit strict:false Gemini schema transport additionally permits ASCII digits as the initial character of root-$defs keys and their single local pointer token. Names retain decoded length1..64 and existing subsequent character/escaping bounds. Object member names remain literal: 0 and 00 are distinct, never integer-normalized. Captured schemas pass unchanged through both chat bases, actual OpenAI SDK sockets and native text streams. Anchors still start with a letter/underscore. Canonical mixed cycles, unused definitions, depth16/shared20,000 visits/128 definitions, pre-secret strict/tool/Anthropic rejection, IAM/limits/accounting/privacy remain enforced. No URI decoding, fetching, arbitrary paths, output enforcement, live-provider or operational certification. This supersedes only the earlier initial-digit definition-name exclusion; full #116 and unresolved #7 remain open. See [plan](plans/628-numeric-definition-names.md).


## Codex operator OAuth first slice (#635)

The operator command adds isolated official-CLI device login, status and logout only. It does not register a subscription-backed inference provider, change OpenRouter/OpenAI-compatible APIs, or bypass IAM, limits, audit or usage. Success does not establish model entitlement or live acceptance. A separate app-server/Responses adapter and authenticated streaming/tool-call E2E remain pending. See the [operator guide](guides/codex-oauth.md), [contract](../contracts/codex-oauth.md), and [plan](plans/635-codex-device-oauth.md).


## Management transport privacy (#639)

The shared Node HTTP bridge forces no-store and nosniff on exact /management and slash descendants, including handler errors and custom fallback responses. This preserves existing status/body/authentication/audit behavior and activates no routes or session. See [contract](../contracts/management-http-privacy.md) and [plan](plans/639-management-http-privacy.md). Loopback socket evidence is not native-browser, company SSO or installed ingress acceptance.


## Browser CSV usage transport (#642)

Explicit caller-authorized export adapter reads one bounded CSV page with existing principal/model/time/limit/opaque-cursor filters, preserves unknown billing and pagination, and cancels stale identity results. No UI/session/runtime activation or installed acceptance is implied. See [contract](../contracts/management-usage-export.md) and [plan](plans/642-browser-usage-export.md).

## Durable SSO usage Fetch composition (#642)

The explicit `createPostgresSsoUsageHistoryHandler` factory owns a non-overridable PostgreSQL metadata writer and composes the existing fresh signed-token SSO/IAM usage service. Additive migration 013 is included in the trusted source manifest. A dedicated SSO usage audit table retains request/actor/policy/target/mode/outcome/count metadata rather than synthetic proxy identities or content. The awaited INSERT must return one valid event ID before any service result is exposed. Database ownership, migration execution, session/BFF, listener and runtime mounting are not activated by the factory. See [plan](plans/642-durable-sso-usage-http.md).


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

## Audit collection traversal (#856)

The SQL reader and shared HTTP projector visit every bounded collection position through existing validators, so missing slots cannot bypass projection. JSON and CSV reuse the same fail-closed page boundary and mandatory read-failure audit. No schema, session or runtime activation change. See [contract](../contracts/audit-page-completeness.md).

## Explicit public browser import closure (#853)

The canonical management UI may reuse explicitly reviewed pure shared TypeScript sources via exact build-time publicSources grants. Default management-only restrictions, entry containment, transitive grant requirements, node/package denial and atomic artifact publication remain unchanged. No browser session or API activation is implied. See [plan](plans/853-reviewed-browser-sources.md) and [contract](../contracts/management-browser-build.md).

## CSV browser page progress (#642)

The authorized usage CSV page transport rejects equal or regressing continuation keys against the exact serialized request cursor before exposing a page. This prevents stalled browser pagination without parsing CSV rows, granting authority, or activating sessions. See the [contract](../contracts/management-usage-export.md) and [plan](plans/642-csv-client-progress.md). Native browser and installed acceptance remain separate.

## Browser audit metadata transport (#642)

An already-authorized browser request port reads one filtered, paginated signed-SSO audit JSON page with existing metadata redaction, immutable scope and bounded cancellation. It does not render a screen, establish identity or activate sessions. See [contract](../contracts/management-audit-client.md) and [plan](plans/642-browser-audit-history.md). Native browser and installed acceptance remain separate.

## Audit CSV browser request port (#642)

The additive audit export client shares the existing audit JSON transport lifecycle, query validator, immutable filters, deadline and byte-bounded UTF-8 decoder. It calls the server CSV branch directly and validates exact descending PostgreSQL bigint continuation headers. No CSV reconstruction, authority, session, DOM, builder or listener activation. See [contract](../contracts/management-audit-export.md).


## Audit review screen state (#642)

An opt-in DOM-free coordinator now joins existing authorized audit JSON and CSV clients for immutable filter searches, exact next/back navigation, loading/empty/safe failures, explicit current-page export and terminal identity teardown. New searches reset pagination; stale requests cannot republish rows or export CSV. A fresh 401/403 removes rows and blocks port reuse. Server IAM and mandatory durable access audit remain authoritative. See [contract](../contracts/management-audit-review.md) and [plan](plans/642-audit-review-state.md). No browser entry, DOM, session, canonical-build integration or deployment activation is included; native browser acceptance remains outstanding.


## Usage review screen state (#642)

An opt-in DOM-free coordinator joins authorized usage JSON and CSV clients for once-captured filters, opaque next/back cursors, retry, loading/empty/safe errors and explicit current-page export. It preserves exact estimated/reported cost comparisons, missing token usage and independent duplicate/billing markers without inventing totals or reconciliation. New searches and identity teardown cancel stale work; fresh 401/403 clears rows and blocks port reuse. Server scope and mandatory durable access audit remain unchanged. See [contract](../contracts/management-usage-review.md) and [plan](plans/642-usage-review-state.md). No DOM/entry/builder/session, provider or deployment activation; native browser acceptance remains separate.

## Confirmed token revocation panel (#640)

The additive [token revocation panel](../contracts/token-revocation-panel.md) requires an already-authorized request port, explicit credential-ID review and confirmation before the existing SSO revoke POST. It renders safe success/no-revocation/uncertain outcomes without secret input or automatic mutation replay. Fresh 401/403 terminally clears the mounted identity; dispose on all identity changes. This is a reusable native DOM component, not completed application navigation, session, live deployment or browser acceptance. See [plan](plans/640-token-revocation-panel.md).

## Additive confirmed token issuance component
The English-only DOM token-issuance panel consumes the existing caller-owned authorized CatalogRequest port and POST /management/v1/proxy-tokens contract, including presets, custom finite UTC/Unix milliseconds and unselected-by-default Never expires with an explicit second confirmation warning and an English Never label in review and result. The panel does not read inventory. Server authorization, lifetime and audit remain authoritative. Exact bounded JSON decoding rejects malformed success; clear/dispose wipes owned credential text nodes, with no storage or clipboard. The caller must dispose on identity change/logout/expiry. It adds no runtime session contract or canonical navigation. See [issuance contract](../contracts/token-issuance-panel.md).

## Shared token-management lifecycle (#640)

The shared token-management panel wraps the approved request port and composes the existing issuance/revocation modules without new endpoints, session decisions or IAM behavior. Fresh 401/403 terminates both children before rendering the safe boundary view. Caller disposal on known expiry/logout/identity/navigation remains mandatory; cleanup never implies revocation or rollback. See [contract](../contracts/token-management-panel.md) and [plan](plans/640-token-management-panel.md).

### Dedicated history runtime dispatch (#642)

The canonical read-only review runtime dispatches the exact Usage and Audit paths to their durable factories on its owned connection. The SSO management runtime leaves those paths unmounted and retains Account, token and catalog dispatch. No new schema, session authority or default activation.

## Shared usage wire projection (#642)

The pure usage record/attribution/stored-row/cost/JSON implementation lives in src/shared/usage. Existing audit/usage modules are compatibility re-exports; history query/cursor parsing stays server-side. Management usage transport imports the shared JSON projection directly. The canonical browser builder allows only these five explicit shared files as transitive imports, never entry points or a general server dependency graph. Audit projection extraction and application/session composition remain separate. See [contract](../contracts/shared-usage-browser-contracts.md).

## Shared history identity boundary (#642)

One opt-in history workspace composes the canonical usage/audit review clients for a caller-owned authorized request port. Fresh 401/403 in either JSON or explicit CSV operation clears both histories, aborts sibling work and terminally blocks port reuse. Independent filters/cursors and ordinary local failures remain separate. Caller disposal on known identity teardown is mandatory. See [contract](../contracts/management-history-workspace.md) and [plan](plans/642-history-workspace.md). Canonical artifact execution against the owned loopback HTTP/migrated fixture runtime does not complete DOM navigation, browser login, approved sessions or installed acceptance.

## Explicit history CSV download adapter (#642)

The additive csv-download module receives DOM/URL/deferred-cleanup ports. A bounded existing authorized CSV page becomes a short-lived object URL and one connected download anchor. Remove the anchor immediately; revoke on deferred cleanup or terminal identity teardown. No ambient global, network, storage, new authority or runtime activation. Caller owns session validity and disposal; external downloaded files cannot be erased. See [contract](../contracts/management-csv-download.md).

Management mutation body readers initiate cancellation without awaiting producer cleanup, release locks best-effort and keep cleanup failures private. This avoids retaining invalid-input responses on unresolved cancellation; transport-level read deadlines remain separate.

## Management body cancellation ownership (#640)

Management request bodies use a separate readable around the non-destructive IncomingMessage iterator. Cancelling the Fetch body does not destroy the socket required to deliver a safe rejection. Incomplete management input disables keep-alive for normal and fallback responses. Peer disconnect still aborts the request, and proxy body streaming is unchanged. See [contract](../contracts/management-socket-body.md).

## Rejected response producer disposal (#640)

The Node HTTP adapter initiates best-effort cancellation of discarded normal/custom fallback bodies before emitting its safe fallback. Invalid metadata cannot leave an untouched private response producer running. Cancellation rejection, synchronous failure, or an unsettled promise cannot delay or replace the fallback. Valid streams remain unchanged. Locked/consumed streams may refuse cleanup; this is not forced resource reclamation, a total request deadline, or mutation rollback. See [plan](plans/640-node-response-disposal.md).

## Scoped history screen integration (#642)

The opt-in history DOM mount now connects trusted SSO usage/audit request ports to native tab/filter, paging, retry and one-page CSV controls. It distinguishes exact estimated/reported/unknown costs and possible duplicates, projects only audit metadata, and clears both histories/download leases on fresh denial or caller teardown. Public session acquisition and entry activation remain unresolved and disabled. See [plan](plans/642-history-dom.md) and [contract](../contracts/history-dom.md); structural DOM and synthetic browser evidence do not certify installed SSO/PostgreSQL or real providers.

## History CSV delivery failures (#642)
The history DOM mount preserves the CsvDownloadResult port contract: only `started` means browser delivery initiation, not completed file persistence. Returned `unavailable`, `invalid`, `disposed`, and thrown adapter errors show a generic retryable CSV alert in the originating tab. Explicit retry clears that delivery alert; other tabs do not inherit it. Raw diagnostics are never rendered, and synchronous disposal during save cannot restore DOM or errors. This adds no session acquisition, authority, retention, deployment or provider behavior.

## Management operations composition (#637)

The additive operations-app.ts mount composes existing history and token panels using an already-authorized request port and a fresh download adapter factory per history visit. Each visit owns an epoch; detached controls and aborted/late responses cannot revive another visit. Current 401/403 disposes all children and leaves only the terminal boundary. Caller disposal remains mandatory on logout, known expiry or identity change. This does not decide SSO/CSRF/IdP contracts or activate the public entry.

### Operations trusted-session adapter (#637)
operations-session.ts composes the existing operations mount with the existing CatalogAuthorityGrant shape. Epoch isolation, per-grant DOM, capped/re-armed expiry scheduling and request/completion clock checks prevent stale work from surviving known expiry. Caller owns approved authentication and logout/identity notifications; server auth/IAM remains authoritative. No cookie/CSRF/IdP or public-entry wiring is inferred.

### Operations body deadline enforcement (#637)
The trusted operations adapter wraps response bodies with zero-prefetch streaming reads. Each read checks the current grant and clock before and after awaiting source data, including EOF; rejection cancels the reader without waiting for source cancellation before showing the safe boundary. Existing clients retain their bounded JSON/CSV parsers. This fixes the headers-before-expiry/body-after-expiry gap without buffering whole responses or changing authentication contracts.


## Late operations response disposal (#637)

If an abort-ignoring trusted request returns headers after logout, expiry, identity replacement, navigation or disposal, the operations adapter rejects it and attempts to cancel its unused body without waiting. Cancellation failures stay private; local cleanup does not guarantee remote resource reclamation or mutation rollback. Existing success, denial and streamed authority checks remain unchanged. No public entry or session acquisition is enabled. See docs/plans/637-operations-stream-teardown.md (repository-root relative).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).

## Canonical Account identity read (#637 / #639)

The canonical read composition now routes exact /management/v1/me and /management/v1/principal to fresh registered-key active-human authentication and mandatory dedicated SQL audit. This ports the existing PR769/771/775/777 Account contract, not a browser login/session approval or IAM grant. The me response contains only principalId; principal contains only id and kind. The explicit optional [audit SQL contract](../contracts/sql/current-principal-audit.sql) is NOT a default migration and is never auto-installed; missing audit storage fails closed. Caller-owned committed/autocommit SQL and schema approval remain prerequisites. No runtime activation or deployment is included. See [contract](../contracts/canonical-current-principal.md) and [plan](plans/639-canonical-current-principal.md).


## Owned Account API integration (#639)
The existing management runtime dispatches only exact /me and /principal to the canonical current-principal composition with enumerated JWT configuration, newRequestId and the one owned connection. Token and catalog routing retain the existing lifecycle. History is served by the dedicated canonical review runtime. The public shell acquires no authority. Optional audit schema is not migrated or installed. See contracts/current-principal-owned-runtime.md.

## Opt-in SSO operations HTTP checkpoint (#637)

A new caller-owned HTTP composition connects existing human bearer-authenticated token issue/revoke to canonical models list/detail and usage/audit JSON/CSV. Existing read-only review remains read-only; existing fresh authentication, IAM and durable audits are reused. No browser session acquisition, new authority, runtime activation or deployment is introduced. Migrated embedded SQL and bound loopback HTTP are local integration evidence, not installed PostgreSQL, external IdP/browser login or provider acceptance. See [plan](plans/637-sso-operations-http.md) and [contract](../contracts/sso-operations-http.md). Original PRD, administrator login, CRUD and deployment/handoff goals remain open.
## Review DOM integration compatibility (#637)

Legacy extraction paths forward canonical shared projections rather than duplicating validation or exception constructors. The browser build admits only the existing reviewed canonical shared closure, not legacy server paths. See [plan](plans/637-review-dom-main-integration.md).

## Disconnected management response cleanup (#637)

The shared Node adapter discards a response returned after client disconnect without awaiting its producer cancellation. This lets request listeners settle even when cleanup stalls; cleanup remains best-effort, not forced producer reclamation or mutation rollback. See [plan](plans/637-disconnected-response-cleanup.md) and [contract](../contracts/disconnected-management-response.md). Actual local socket tests cover cancellation and continued service, not administrator login, installed deployment or provider acceptance.

## CSP-compatible model descriptions (#637)
The public management shell serves a fixed no-store stylesheet and links it explicitly. Published multiline descriptions use a fixed class and literal text, never inline styles or HTML. CSP remains unchanged; static method/framing/query checks and exact API delegation remain in force. See [plan](plans/637-model-description-csp.md) and [contract](../contracts/model-description-csp.md). Local native-browser rendering is not company SSO, installed PostgreSQL, deployment or provider acceptance.


## Issued-token revocation handoff (#640)

The caller-owned token management composition passes only a validated credential ID from issuance to revocation review. The optional callback is presentation wiring, not authority; existing SSO/IAM and durable audit remain server-enforced. Review cannot replace in-flight mutations and never submits a POST. See [contract](../contracts/issued-token-revocation.md).


## Account response byte integrity (#639)
The caller-authorized Account client rejects malformed, oversized or mismatched identity/no-encoding Content-Length before publishing identity. It cancels declared overflow without waiting for EOF. Fetch-decoded compressed representations are not compared with their compressed wire length; all decoded bodies remain limited to 4096 bytes and fatal UTF-8. Rejection uses the existing unavailable/retry UI, never partial identity or raw diagnostics. No session, endpoint, authorization, storage or deployment change. See [plan](plans/639-account-response-integrity.md).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).


## Request-scoped usage review (#642)

Usage now accepts an exact Request ID filter and a row action that reloads authorized attempts for that request while preserving the current principal mode and applied model/time bounds. Self mode does not gain an explicit principal_id (which would require usage:ReadAll); explicit target mode retains its existing authorization. Fresh loads reset cursors; paging and current-page CSV retain request_id. JSON rows are checked against the captured exact request ID, and invalid IDs never reach transport. No complete-history, invoice-total, session or deployment claim. See [plan](plans/642-request-usage-browser.md) and [contract](../contracts/usage-request-review.md).

## Canonical history UTC input (#988, #637, #642)
The history view converts strict explicit UTC or integer draft text through a pure input helper before existing range/client validation. Transport continues to receive numeric from_ms/to_ms; no endpoint, identity, persistence, session or deployment architecture changes. Source980 integration remains partial.

## Canonical history applied query scope (#988, #637, #642)

Usage and Audit display the applied query scope separately from unapplied edits, including principal/self, model/request, UTC time bounds and page size. Only ready/empty pages expose it; pending/failure/invalid/terminal states hide it. Current-page CSV retains the same applied filters. This is not effective permissions or complete history. Clear filters retains its explicit all-filter reset behavior. See [contract](../contracts/history-applied-scope.md) and [plan](plans/988-canonical-model-drilldown.md).


## Canonical operations page-exit integration (#990, #637)

Integrate PR981 pagehide teardown into canonical PR989: dispose the complete trusted operations adapter for both persisted and nonpersisted exits, clearing Account/History/token display, pending local work, timers and download ownership. Retained controls and pageshow cannot reuse its grant. A new adapter and fresh trusted authority are required. No login acquisition, entry/runtime activation, IAM or DDL change, token revocation or mutation rollback claim. See docs/plans/990-canonical-operations-page-exit.md (repository-root relative); test/canonical-operations-page-exit.test.ts covers the public mount. Independent review/CI and parent gates remain mandatory; synthetic tests do not certify installed E2E.

## Canonical Audit-to-Usage request investigation (#994)
An authorized Audit row can open Usage for its exact request ID. Intersect destination applied Usage principal/model/time/page-size filters, clear its cursor and unapplied drafts, and require a fresh Usage read. Never copy Audit scope or infer Usage permission from Audit visibility. Canonical tab departure cancels pending CSV delivery; stale responses/controls cannot download or restore data after denial/disposal. Empty results are not proof of no provider call, bill, or complete history. Preserve pending JSON coalescing and all existing session/activation gates. See [plan](plans/994-canonical-audit-usage-investigation.md).


## Required common gateway acknowledgement (#780)

The existing common SQL audit append succeeds only after exactly one own result row with an own positive signed-bigint event_id (safe integer number or canonical decimal string). Missing, sparse, inherited, malformed or out-of-range acknowledgement fails privately with GatewayAuditUnavailable. Existing management credential denial returns no-store503 audit_unavailable before mutation; both public chat bases preserve their existing error envelopes and return503 instead of401 when required audit fails. No new host, schema, grant, retry or activation. An acknowledgement is not independent proof of transaction commit or exactly-once persistence. See [consolidation plan](plans/1006-boundary-hardening-consolidation.md).


## Owned reader scope and terminal cancellation (#1006)

Usage SQL reads copy principal/filter/limit and nested cursor coordinates before awaiting SQL so parameters and post-await validation use one owned scope. The canonical audit reader retains its existing scalar snapshot and gains the original mutation regressions. Usage and audit loading cancellation preserve exact retry scope but do not overwrite reentrant disposal or newer work after transport abort. No endpoint, permission, schema, route, accounting policy or activation changes. See [plan](plans/1006-reader-scope-consolidation.md).

### Fenced recovery accounting (#1016)

After acquiring the principal lock, refresh the injected clock before expiry/window decisions. Persist intent time before inference. If that execution is fenced and its original handoff is lost, authoritative settlement atomically writes an unknown-outcome/null-latency record through the same immutable usage ledger before releasing the hold. Actual provider, tokens and cost sources remain unknown; the evidence-backed reservation debit does not become a fabricated provider bill. Shared history JSON/CSV/detail validation supports this explicit unknown shape while existing known outcomes retain required numeric latency.

## Published015 history bridge (#1016 / THE-32)

The trusted complete bundle retains the independently published configuration015 and reservation015 bytes. Fresh installations use configuration015; an exact historical reservation015 checksum is accepted only as already-applied history. Additive016 validates that lineage and the complete original table family, then creates only the absent family in one transaction. Prior history rows, checksums/timestamps, configuration publication/audit and reservation intents/holds remain untouched; unknown history, partial/conflicting schema and missing/edited sources deny upgrade. Read committed history after uncertain acknowledgment, and retain the complete bundle and unresolved liabilities during operational rollback. This changes no gateway activation or runtime authority. See [plan](plans/1016-migration-history-bridge.md) and [ADR0010](adr/0010-preserve-published-migration015-histories.md).

The runner validates the lineage-specific source schema before016, both families after DDL before inserting016 history, and both families on an already016 reopen. It locks the required relations through each validation transaction and checks columns, builtin types, NULL/identity/default semantics, primary/unique/foreign keys and CHECK expressions. Catalog fields and a bounded expression normalizer accept equivalent constraint names, comparison direction, constant casts and enum ordering; unsupported expressions or incompatible schema deny without repair. Both015 and the published016 SQL bytes/checksums remain immutable; the loader and runner pin those artifacts, and caller-added historical alternatives are rejected before storage access. This gate does not certify arbitrary manual schema rewrites, operational deployment readiness or provider behavior.


## Bounded owned-routing audit projection (#1014)

Owned-routing audit metadata reuses the existing shared projector, parameterized INSERT, acknowledgement barrier and principal history reader. Its closed metadata records reject unknown fields before persistence; no parallel ledger or automatic failure replay is introduced. The owned core and configuration are merged; durable reservation composition and authenticated HTTP/stream integration remain separate activation prerequisites. See [plan](plans/1014-owned-audit-projection.md) and [contract](../contracts/owned-routing-audit.md).

## Source-independent reservation configuration validation (#1041 / THE-56)

A pure internal parser captures complete data-only configuration and explicit expected principal/version/currency/window/current time, rejects stale or mismatched values with fixed safe errors, and returns an immutable detached record using existing durable decimal and principal semantics. It performs no SQL, authentication, source discovery or admission and adds no defaults. Current durable serialization, mandatory audit and indefinite uncertain-hold retention remain unchanged. See [plan](plans/1041-reservation-policy-configuration.md) and [contract](../contracts/reservation-policy-configuration.md).

## Owned function execution composition (#1029 / THE-41)

A separate owned function-stream port enables the existing validated function profile at the common HTTP boundary. The owned composition selects registered direct/OpenRouter function adapters and shares managed function framing/identity checks without nesting its accounting lifecycle. Runtime approval explicitly distinguishes nonstream-function-v1 and function-stream-v1 from both text modes; full bounded request, capability and destination scope remain bound to the reservation. Tool fragments stay on response delivery; content-free completion summaries alone reach routing/accounting. Existing freshness, cancellation, mandatory persistence and no-replay fences remain authoritative. See [plan](plans/1029-owned-functions.md) and [contract](../contracts/owned-runtime-gateway.md#function-profiles-1029--the-41).

## Protected inactive source evidence (#1052 / THE-66)

HANDOFFv1 capture pins exact manifest/row/value file bytes plus snapshot/generation, reconstructs original pre-rename source-row canonical hashes, validates foreign references and strict protected-value key/object hashes, and returns only inactive metadata/references. A pure captured-HANDOFF planner compares those references with the retained current generation and emits only added, unchanged, or explicit prior-digest reconciliation metadata; it is not an approval adapter. Protected files are bounded Unix regular files with no leaf symlink and private owner/mode checks; trusted ancestors, mounts, extended ACLs and producer administration remain deployment gates.

The dedicated importer service reuses current human binding/IAM and requires WriteConfiguration plus ImportConfiguration. Namespace-serialized application017 tables retain immutable snapshots/generations/rows and transactional policy-version audit. Replay does not overwrite; dry-run exposes changed identities only as prior-digest reconciliation metadata, and apply requires that exact metadata in a new generation. Rollback marks only selected inventory evidence rolled back and retains it; no credential deletion, source rewrite or active-publication pointer exists. A dedicated reopen gate validates the additive017 checksum, schema objects, inactive CHECKs and relevant PUBLIC schema/table/column/sequence privileges before use; database-owner privilege is not an IAM boundary.

The unmounted bootstrap composes the existing SSO verifier port, exact current binding, attachment snapshot, protected file reader and store. It does not reinterpret opaque Authelia/tools/inference tokens or create identities. Authentication snapshots, filesystem checks and store commits are not one distributed transaction; final-check races, uncertain commit acknowledgement and administrator file/ancestor integrity remain explicit operational limits. Independent runtime approval, endpoint admission, automatic health, liability/reservation and settlement composition remains mandatory before inference, with no uncertain replay. No imported row can mint those authorities. See [contract](../contracts/protected-source-import.md).

## Copy saved revision to draft (#641 / THE-21)

The panel passes its bounded credential-free exact-read projection to the existing registration editor and clears selection, list and publication authority. Fresh approved-registry discovery reconciles exact provider ID/kind/origin and alias/transport/final-provider/model/slug mappings before exposing the draft. All source provider registrations, including unused ones, remain members; current references stay ephemeral. Every route resets to disabled private research. Ordinary complete create adds no lineage or publication effect; current registry, IAM and mandatory audit revalidation remain server authoritative. Epochs, disposal, denial locks and uncertain-create recovery also govern seeded creation. See [plan](plans/641-configuration-copy-draft.md).

### Caller-owned management SSO transport (#1105)

The canonical operations session owns expiry, request cancellation and private UI teardown. Its opt-in SSO request adapter composes a caller-supplied access token with a trusted same-origin fetch port under the [transport contract](../contracts/sso-management-operations-transport.md). Session acquisition and server authorization remain outside this adapter.

### Proxy-token expiry input (#1107)

The issuance panel uses the existing strict UTC-to-millisecond parser for custom finite expiry. Conversion affects the input and confirmation display only. The existing server contract receives numeric Unix milliseconds for finite expiry or literal `"never"` after an explicit confirmation, with immutable reviewed mode and a second-confirmation warning for Never.

### Request audit return navigation (#1109)

The history workspace uses the same fresh read for its existing Usage tab and the explicit return action. It retains the source review and filters, cancels departing Audit CSV delivery, and uses the existing destination authorization and disposal logic.

### Proxy credential metadata projection (#1111)

The internal readers share a validated projection over the existing credential table. Exact detail binds principal and credential IDs, and inventory uses bounded C-collated keyset pagination. The existing issue and revoke store remains responsible for mutations and their audit events.

### Whole filtered history CSV aggregation (#1113)

A dedicated canonical CSV client follows the cursor against captured filters without replacing a displayed page. The action validates matching headers, retains row bytes, and invalidates the client at the whole-action deadline or on caller cancellation.

## Signed-in history detail disclosure (#642)


The signed-in Usage and Audit detail renderers use existing validated history projections and exclude credential IDs and recorded policy versions from the DOM. Audit renders an explicit list of scalar diagnostics as text. Guidance about target identity and possible billing is derived from those same projected fields. The canonical history API and CSV serializers keep their existing projections.

## FreeLLMAPI offline migration boundary (#1040 / THE-55)

The sanitized matrix reconciler preserves metadata without resolving secrets or creating routes. A separate opt-in Google text invocation port binds credential-row-7/models-2 to the fixed official Google origin, exact gemini-2.5-flash and independently configured destination alias/credential reference. Source-enabled or unspecified scope grants no IAM, capability, health, quota or monetary authority. Existing owned execution retains those gates and mandatory attempt usage/audit/no replay. The shared direct nonstream invoker observes cancellation and its transport deadline through response-body parsing. Authority/bootstrap composition remains separate; no production wiring is supplied. See [contract](../contracts/freellmapi-migration.md); full provider/modalities/custom-origin parity remains unresolved.


## Independent management readback (#1138)

The built-in session handler delegates two bounded GET paths to a read-only projection service after fresh account/principal/IAM resolution. Health uses an optional trusted approved collector-snapshot loader and the existing explicit health-policy validator. Reservation readback uses one MVCC SELECT over the authenticated principal's durable policy/count/exposure and the existing policy validator. Separate health:Read and reservations:ReadSelf evaluations precede source access; required durable session audit and combined session/evidence-expiry socket commit guards precede release. There is no cross-principal selector, database mutation, provider probe or grant provisioning. Infra must separately supply trusted health binding, scoped grants, restricted SQL privileges and private ingress verification; held bridges/items 348/349 remain outside this composition. See [contract](../contracts/management-readback.md) and [plan](plans/1138-health-quota-readback.md).


## Offline passive evidence composition (#1142)

The #1144 opt-in extension associates immutable accepted snapshots with server-only versioned envelope/binding/public-key digests by object identity. Canonical management carries this metadata separately from public JSON and IAM policy versions into the same durable audit INSERT. Additive nullable migration 019 preserves existing rows and legacy SQL; correlated reads require schema and separately reviewed column permissions first, otherwise fail closed. No production migration/grants or operational source, HA/TLS, admission or settlement acceptance is included. See [contract](../contracts/synthetic-passive-health.md#optional-protected-correlation-1144) and [plan](plans/1144-offline-audit-correlation.md).

The synthetic reader reuses the canonical collector and reviewed binding parser. A fixed-file cancellable stream feeds bounded signature/scope validation; server-only readSnapshot preserves original evidence and caps expiry at envelope/binding validity. The existing management handler owns session/IAM, mandatory durable audit and final commit fencing. No operational bootstrap or held admission/settlement bridge is added. Exact-envelope audit correlation and real source/custodian authority remain separate held prerequisites. See [contract](../contracts/synthetic-passive-health.md).

## Validation-only owned runtime seam

The explicit owned runtime can consume a single-use prevalidated connection after complete pinned history and actual target validation, without runtime DDL. Installed migrated startup remains available. The closed supervised owned-chat launcher composes that seam with fixed loopback forwarding, pinned embedded factory and existing target lock/journal/operation-role fencing. Deploy and explicitly disabled rollback share one target/state root; optional writers, SSO and alternate credentials remain denied. No production authority is supplied; see [startup contract](../contracts/owned-validation-startup.md) and [supervision contract](../contracts/supervised-owned-chat.md).

## Staged independent credential admission (#1165)

An inactive library verifies a pinned independent signature over exact request
and trusted admission context, then commits an issuer-scoped unique nonce before
entering a protected credential operation. It reuses local signature verification
and durable transaction checks, adds no service, and installs no route/migration.
Existing authentication/policy/reservations/usage controls are still required.
Issuer authority (item346), real protected custody and production composition
remain unresolved; PR1161 stays storage-only. See the
[contract](../contracts/signed-credential-admission.md).

The #1211 model-selection UI reuses authenticated discovery and registration boundaries instead of creating a second catalog or inference path. Provider catalog metadata supplies supported direct adapter API paths to both consoles; server-side account eligibility, egress, audit and IAM checks remain authoritative. Automatic discovery never enables inference implicitly. Existing registered definitions retain their explicit IDs and cost bounds during checkbox enablement changes.

Discovery consumes a stricter eight-request subset of the existing twelve-request per-principal management runtime window, reserving four admissions for Playground independently of browser remounts/reloads. The browser caches revision-bound catalog results in memory for five minutes and paces automatic requests; its admission state is advisory and the server remains authoritative. Existing browser-storage restrictions are preserved.


## Router capacity (#1228)

Routers support up to 1,024 configured model candidates with ranking priorities 0–1,023, independent of request attempts (still 1–32), deadlines and liability admission. Save and stored reads round-trip 33 and 1,024 candidates. Existing configurations remain valid. Eligibility is evaluated before strategy selection and attempt truncation, so an eligible destination beyond position 32 can execute while attempts stay bounded. Both management surfaces support filtered bulk addition of eligible enabled models without changing account or model activation. See [plan](plans/1228-router-model-cap.md) and [contract](../contracts/self-service-models.md).

The #1228 maximum-identifier follow-up validates the expanded editable router envelope before committing under a 1 MiB Save bound; owned configuration/dry-run and routing/catalog reads use 4 MiB bounds. Jev locally enforces the Malkuth-2B 2–8 option limit (each <= 160 characters), 384 head-token and 512 rendered-token bounds, and 1200 complete-state characters, with explicit whole-pool fallback instead of sliced metadata; legacy 255-option audit/trace readback remains supported. See the updated self-service contract and verification.

The second #1228 review adds prewrite owned read/edit-envelope validation at 4 MiB and a 16 MiB aggregate preauthentication request-body reservation cap per private management listener. Boundary rejection stores no revision or publication change; reservations release on failure, and damaged duplicate model IDs preserve first-match behavior.

THE-281 Phase 2 wires the Phase 1 health policy/store into self-service runtime behind optional-table probes: missing/incompatible storage keeps legacy routing and local breaker behavior, read-only roles consume cooldowns only, writable roles record closed-set runtime outcomes with health kept outside the resolve fingerprint. Non-chat models project `healthModality`/`purpose` and stay excluded from chat publication and Jev without any legacy `allowUnclassified`/`chatOptIn` bypass; provider hard blocks always win. Layer 3 verified ranking uses bounded strict numeric-200/current-routeVersion audit history when readable and indexed. Durable health writers suppress duplicate local failure blocks; successful attempt audit carries observed `httpStatus: 200` and failed 404 audit persists enum-only diagnostics. See [plan](plans/the-281-model-health-runtime.md) and [contract](../contracts/model-health.md).
## Bounded catalogue pages (#1230)

Self-service inventory keeps the existing per-model PostgreSQL rows. Add-only discovery inserts disabled definitions under the existing router configuration lock and management audit transaction; existing model/account bindings and settings win. Account saves preserve committed custody when discovery fails and report retry status. No schema migration is introduced. Management keyset pages execute filtering and limits in SQL, with at most 100 rows plus one continuation probe. Browser controllers validate and aggregate bounded pages before publishing state. Legacy full inventory responses have a separate 16 MiB envelope; management callable-model responses use the existing 4 MiB configuration envelope. Router membership grows to 8,192 while serialized configuration bytes and 32 execution attempts remain independently bounded.

## Large catalogue review boundaries (#1230)

Maximum-width discovery uses a finite 4 MiB response envelope. Audit history preserves complete events and uses a 3 MiB event-page budget with a continuation probe inside a 4 MiB transport/client envelope; aggregate audit CSV downloads remain bounded at 8 MiB, while usage downloads retain 2 MiB. Tests cover 5,000 discovered models and three complete 8,192-candidate selection events across successive pages. Supported integer weights use a prefix-sum tree for full weighted ordering; authorization and reservation liability still cover every eligible candidate, and execution stays at at most 32 attempts. Public model listing remains complete and caller scoped.

New paged browser assets require the corresponding server. When downgrading, deploy matching assets/server and reload clients; query rejection closes access until compatible code is restored. Retain large configuration, audit and financial rows without truncation. Older validators cannot display larger selection evidence or operate larger bindings, so restoring a compatible build is the non-destructive recovery.

## Model execution eligibility projection (#1235 / THE-244)

A pure modelExecutionEligibility derivation separates source classification from live chat endpoint compatibility, future activation confirmation and model-level routing state. Registered read DTOs add execution; strict stored JSON and migrations remain unchanged. Runtime/catalog selection uses the same derivation, retaining independent account/final-provider/IAM/admission checks. Both self-contained browser mounts validate optional projections, retain old-server Phase 1 fallback and strip read fields from writes. Freshness/expiry and future non-chat storage remain unresolved; THE-245 must extend the endpoint contract before execution. See [contract](../contracts/model-execution-eligibility.md).

## Optional modality metadata isolation (#1233 / THE-243)

Optional metadata SQL uses explicit recoverable scopes, including schema/privilege probes and account-delete cleanup. The native adapter owns recovery: only successful rollback/release of that scope clears its failed-query marker. Authoritative SQL, mandatory audit, connection errors and recovery failures retain their existing abort semantics. This preserves serialized validation and transaction-consistent registry composition; it does not make arbitrary caught SQL errors recoverable.

Expected column types are checked before access. Optional statements use local 200 ms statement and 100 ms lock timeouts; scope success restores previous settings and rollback restores them on failure. Query failures suppress repeated attempts on their read/write channel for one second per service instance. Independent read/write health and fixed sanitized diagnostics cannot flap from a successful probe or the other channel. The status is local to this instance/role; an unrelated-role RLS policy can still look like empty data. Skipped cleanup, stale cache and account recreation ordering remain explicit limitations. See [contract](../contracts/self-service-models.md) and [plan](plans/1233-metadata-isolation.md).


## Retired OpenRouter execution (THE-267 / #1253)

Known OpenRouter destinations, including explicit custom origins, are unavailable before provider secrets, DNS/network or reservation. Local /v1 and /api/v1 client compatibility and unrelated approved generic providers remain. Stored accounts, flags, models, metadata, mappings, audit/usage and ordered router definitions remain readable without rewriting rows or migrations. Active catalog, discovery/final-provider lookup and hosted dispatch are retired; an old binary can restore connectivity and needs a separate guarded rollback decision. See [plan](plans/1253-retire-openrouter.md), [contract](../contracts/retired-provider-destinations.md) and [ADR 0018](adr/0018-retire-openrouter-execution.md). This supersedes older hosted-provider requirements, not local wire compatibility, and makes no production egress claim.
## Provider-neutral stream contract extraction (THE-267 slice 1, #1251)

Shared local stream data/decoders, text/function sequences and SSE projection live in provider-neutral modules. Native OpenAI, Anthropic and Google consumers and managed delivery use them directly; OpenRouter-named local modules remain aliases to the same implementation. Provider dispatch and all persisted configuration remain unchanged. This establishes a local boundary, not standalone hosted-provider removal or a zero-request guarantee. See the [plan](plans/1251-neutral-stream-primitives.md) and [contract](../contracts/provider-neutral-streams.md) for later phase gates.

## Item 1908: compatible 404 walking, compact Jev evidence and reply judgment

The self-service direct-provider adapter separates compatible non-OpenAI 404 walking from strict direct-OpenAI `model_not_found`: the compatible path parses JSON-looking bodies independent of MIME, rejects malformed/duplicate/oversized/array/scalar/forbidden-evidence bodies, and accepts unknown unique-key wrappers with `retryBlockedBy: none`, actual shape/MIME classes and unverified billing. Hard quota/payment 429 bodies inspected within the existing bounded error read veto failover before direct-chat 429 classification. Caller cancellation propagates through owned route `clientSignal` into managed failure classification; delivered content, deadlines, attempts, admission/audit/usage failures still stop. Failed attempt audit carries observed numeric status 100–599 while success remains numeric 200.

Compact self-service Jev Choice derives safe labels (trailing `-instruct` dropped, collisions disambiguated by safe vendor/suffix) and a request-local immutable label-to-candidate map, and serializes only header, legend and aligned 4-signal rows under measured 1200/384/512 bounds. Runtime builds evidence from bounded process-local last-five outcomes (numeric 200 only), target-state EMA/cooldown, optional `SELECT`-only health and audit availability checked independently of health mode. Both Jev custody clients expose descriptor-only typed `judgeReply` with fixed instruction/options/thresholds in `owned-strategy.ts`, fresh bounded signal/config resolution, actual HTTP status captured before JSON parse, and no raw reply/state text in telemetry. Attempt-level judgment and validated Jev probability/latency/status/budget telemetry project through trace and strict audit details. See [plan](plans/item-1908-jev-fallback.md).


## General-router catalog and closed providers (#1284 / THE-283)

Live provider selectability is derived from the reconciled 42-kind catalog classification (A 2, A+B 10, B-only 21, C 8, retired D 1) and plain verified free-model entries rather than `billing_tier`, `free_tier`, quotas, price evidence, suffixes or historical fixtures. Stored metadata and `THE-267` destination policy remain available for historical rows; closed/custom accounts and B-only unverified bindings are filtered before account admission, discovery, sync, ranking, runtime selection, probe, Playground, retry, fallback, reservations, decryption or network contact. Free mode and its optional SQL side store are removed from active code; old tables stay inert and `action:"free-plan"` returns `400`. Both consoles retain historical disable/delete management with unavailable labels and no custom/free/import affordances. See [plan](plans/1284-general-router-catalog.md) and [self-service contract](../contracts/self-service-models.md).

## Google account default tier (#1287 / THE-291)

The stored and live Google catalog entry and the built-in dashboard fallback now declare `standard` / `payg` with `defaultQuota: null`, and the shadcn provider palette no longer marks Google as free by default. Account creation with no explicit cap therefore persists `payg` and null quota; explicit `payg`, capped limits, and existing stored rows retain their configured behavior. Overview excludes uncapped PAYG Google accounts from free capacity and remaining-quota lists while paid/unpriced Gemini discovery, enablement and routing remain unchanged. No migration or stored-row rewrite is introduced. See [plan](plans/1287-google-default-general-tier.md).

## Cache read/write token accounting (#1297 / THE-290 PR 2)

Normalized provider usage details (`prompt_tokens_details.cached_tokens` and `cache_write_tokens`, originating in the OpenAI/Anthropic/Google usage projections and preserved through client SSE) are copied onto optional nullable `cacheReadTokens`/`cacheWriteTokens` fields in the existing `usage_records.record` JSONB by both writers and the ledger serializer. The strict reader accepts legacy rows as `null`, preserves explicit `0` and positive safe integers, rejects malformed stored cache counters, and reconstructs only the allowlisted content-free record. Cache counters never add to prompt/total tokens or enter reservation, quota or `estimate-cost.ts` billing math. A shared pure summary computes reporting coverage, hit rate and matched-row token fraction (zero denominators yield `null`), plus separate duplicate/possibly-billed attempt counts; `usage-page-summary.ts`, `usage-record-view.ts`, `shadcn/lib/provider-usage.ts`, exports and sanitized routing traces consume it under existing permission and redaction gates. No SQL migration or configuration JSONB change is introduced. See [plan](plans/1297-cache-token-accounting.md) and [contract](../contracts/cache-token-accounting.md).

## Cache-warm affinity (#1302 / THE-290 PR 3)

`src/routing/cache-affinity.ts` provides one bounded process-local LRU per runtime instance (max 4,096 entries, five-minute sliding idle TTL, true LRU eviction) with HMAC-SHA256 keys and binding fingerprints derived from a per-instance 32-byte random secret and scoped to tenant/principal/handle kind (`session` vs `google-cache`)/explicit opaque handle/candidate plus account/origin/model/provider/credential and account revisions. Only opaque digests, timestamps and minimal fingerprints are stored; no raw handles, prompts, keys, responses, errors or logs retain identifiers. Lookups before a successful attempt are non-refreshing peeks; only completed successful reuse records/refreshes the entry. Owned self-service routing activates lookup/recording only for an explicit validated body `session_id` (validated/captured once and stripped before direct compatibility checks/upstream serialization) or explicit `google_cache` reference handle; header-only `X-Session-Id` remains stripped for managed/owned calls and no prefix/body-hash heuristic is added. Optional `cacheWarm?: boolean` flows from `self-service-runtime.ts` through owned/planned/strategy candidate metadata and `JevOptionEvidence` into `planRoute`/`administratorOrder`/compact Jev ordering, breaking only equal-priority/same-`fallbackTier` ties before ASCII ID while preserving priority, tier, valid Jev winner, explicit strategy pin and IAM/health/quota/capability gates. Disabled/cooldown/quota-exhausted-or-unknown/capability-mismatched candidates suppress warm preference before ranking/shortlisting without refreshing TTL/LRU; unsuccessful exits, failures, binding changes, Google cache delete/expired-scope pruning/eviction, and TTL expiry invalidate immediately using stored principal/name per handle kind. Zero migrations and zero reservation/quota/billing/pricing/retired-`openrouter` changes are introduced. See [plan](plans/1302-cache-warm-lru.md) and [contract](../contracts/cache-warm-affinity.md).

## Client-held opt-in Playground session memory (#1306 / THE-290 PR 4)

`src/management/playground-panel.ts` keeps conversations in memory by default and writes nothing to browser storage until explicit opt-in. The scoped key (`iamrouter.playground.v2:<encoded origin>:<encoded principal>`) is owned by `createPlaygroundSession` so sign-out/401/session clear removes it even before Playground remounts; hosts pass origin and storage removal support. Stored payloads are capped at `50` conversations and `524,288` bytes, contain only validated whitelisted chat-completion `role`/`text` messages plus conversation metadata/preferences, and exclude credentials, headers, cookies, provider blobs and traces. Restore checks byte size before parsing, validates shapes and roles, and safely removes malformed or oversized payloads. Context limits continue to reject oversize conversations before any model call with zero extra summarization. See [plan](plans/1306-playground-session-memory.md) and [contract](../contracts/playground-session-memory.md).

## Stateless continuity and verified cache boundaries (#1288 / THE-290 PR 1)

`direct-chat.ts` exposes one pure pre-secret request snapshot plus candidate-specific wire preparation shared by transport dispatch and self-service candidate compatibility pre-checks, including both halves of explicit Google cache creation. `self-service-runtime.ts` verifies each candidate's transport origin/protocol and wires each candidate before routing selection, skips incompatible candidates, and freezes one canonical request per invocation so every attempt rebuilds its body without mutation. Generated bodies place static tools/instructions before conversation and dynamic fields last while preserving validated caller property order, schema order, argument strings and signatures. Provider cache directives are gated by verified transport identity and documented cache-capable model subsets. Explicit Google `CachedContent` uses a bounded process-local ownership map (TTL 60–3600 seconds, max 1024 scopes), disjoint cached-prefix/generated-tail slices (empty prefix rejects `400` before paid creation), pinned official origin create/delete requests through the existing public-endpoint transport, an owner-scoped `x-google-cache-handle` recovery header even after later `502` generation failure, and never auto-creates or auto-deletes on retries/failovers. Reported `cachedContentTokenCount` remains in the existing Google usage projection. See [contract](../contracts/continuity-prefix-cache.md) and [plan](plans/1288-continuity-prefix-cache.md).

## Durable Jev selection evidence (#1289 / THE-289 PR 1)

`self_service_jev_prices`, `self_service_jev_benchmarks` and `self_service_jev_quota` are additive tables in migration `022`. The management API updates reviewed rows under `pg_advisory_xact_lock(1284,1)` with ETag comparison and same-transaction `self_service_management_audit` entries (`jev-evidence:preview|import|clear`). Quota observations flow from `headersDistinct` parsing through a bounded process-local coalescing map into `READ COMMITTED` batches guarded by `pg_try_advisory_xact_lock_shared(1284,1)` and exact account/origin/updated-at/model-binding joins. Optional-table scopes are independent per table with bounded waits and privilege/type checks. Historical migration bytes, model/router JSON schemas and pinned guards remain unchanged; unmodified `021` binaries cannot start against `022` history because exact history and bundle digest verification stays intact.


## Jev selection evidence wiring, fail-closed vision and v2 traces (#1298 / THE-289 PR 2)

`src/routing/jev-selection-evidence.ts` provides pure closed-set buckets, task derivation (`vision`, explicit `reasoning`, trusted `code`, else `chat`), deterministic `bench -> reliability -> localLeft -> provLeft -> cost -> speed -> room -> cacheWarm -> ASCII id` ordering with unknown last, and the historical v2 renderer. Compact v3 (#1308) budgets the complete serialized JSON including `"v":3`, one `cols` header and space-delimited `rows` against the same `350/400` estimates. The transport signals dispatch at fetch handoff or native HTTPS body submission so setup failures retain counts without sent-option snapshots. `owned-strategy.ts` restricts compact self-service Choice to the lowest eligible numeric priority and best `fallbackTier`, renders only the actual selected rows, skips Choice for a singleton, and leaves reply judgment on its existing format; `plan-route.ts` and `owned-route.ts` retain fallback-tier-first account-diverse execution, winner-first placement and fallback-tier deferral grouping, apply evidence `selectionRank` only to equal-priority ties, and reject cross-priority Jev winners as invalid-response. `self-service-runtime.ts` reads fresh optional provider metadata for fail-closed vision filtering before attempts and sends, captures account `updated_at_ms` before live outbound calls, batches runtime price/benchmark/quota reads with independent per-table degradation, queries grouped local liabilities with admission window/demand semantics for selection buckets, and wires `onQuotaObservation` only on live non-Playground inference. `routing-trace.ts` validates and bounds v2 selection rows/candidate IDs/counts/caps and strips rows in `redactRoutingTraceForSelf`; `builtin-management-runtime.ts` shares one trace store between management operations and runtime. Dashboard observed-quota requests are guarded by a selection request token and current account so late responses are discarded after account switches; Models evidence confirmation is bound to its preview ETag, target, action and input snapshot; EN/KO dictionary entries and both panels expose observed quota, reviewed evidence preview/import/clear and Jev signals/tie control; see [contract](../contracts/self-service-models.md) and [plan](plans/1298-jev-selection-wiring-ui.md).

## Vision metadata enrichment and reviewed allowlist (#1309 / THE-289)

`model-catalog-response.ts` merges matching Ollama Cloud rich `models` rows into `data` rows by exact `slug`/`id`, failing closed on duplicate identifiers or conflicting input declarations and omitting `supported_in_api: false` entries; `model-modality.ts` keeps provider-declared input modalities and classifies input-only rich chat rows as provider chat with text output. `reviewed-vision-catalog.ts` is a frozen server-side table keyed by exact normalized origin, stored base path and upstream model ID with citations, review dates and fail-closed expiry; `resolveVisionSupport` keeps provider-positive evidence as `provider`, preserves reviewed provenance, blocks reviewed overrides for explicit provider non-chat/non-image/text-only declarations, and permits the exact pinned Google origin/stored `/v1` synthesized text-only default only. `self-service-runtime.ts` applies the same fresh resolver at pre-selection and before every attempt/send. No migration, `/management.js` change, billing/quota/reservation or `openrouter` behavior is changed. See [plan](plans/1309-vision-metadata-enrichment.md) and [contract](../contracts/self-service-models.md).

## Routing quality enforcement (#1308 / PR 2)

`createSelfServiceRuntime` accepts default-off `routingQualityEnforcementEnabled` plus immutable manifest injection (`reviewedRoutingQuality`, defaulting to the frozen empty `REVIEWED_ROUTING_QUALITY_CATALOG`). Priority routing adds no SQL statements for quality enforcement. With enforcement enabled, admission includes unconsumed accounts in its existing health read. If a multi-account admission read fails, the runtime retries only the current account and retains known 402 expiries for unread accounts. When durable health is available and a confident Jev judgment would trigger a semantic retry, both enforcement settings use one batched health SELECT before discarding the buffered reply (157 statements in either mode in the two-account reservation fixture). The runtime keeps the buffered success if no alternate survives current reviewed vetoes, payment rejections and health cooldowns.

When enabled, `self-service-runtime.ts` classifies the original ordered message text parts locally once, derives trusted code/reasoning/vision task selection and the same benchmark/Jev task, joins the reviewed manifest with the existing account-bound current benchmark per candidate at one timestamp (preserving duplicate query rows so conflicts fail closed), and replaces hardcoded capability eligibility with `evaluateCandidateTierAndLanguage(...).allowed && !rollingSummary.quarantined` while retaining every candidate for IAM/registration validation and feeding the capped effective tier into enforced selection rows, ranking and compact evidence. `reviewed-routing-quality.ts` validates exact canonical origin, normalized storage base path, upstream model ID, revision, unique language codes, source reference and intersected manifest/benchmark validity, failing closed on missing, invalid, duplicate/conflicting, future, expired and mismatched records. A separate bounded process-local rolling map (1,024-key insertion-order eviction) keyed by digest of route fingerprint, binding revision (account/origin/basePath/upstream plus reviewed manifest/benchmark revisions) and model ID accumulates terminal upstream attempts once via PR 1 `appendRollingAttempt`, excluding probes, local/pre-send failures, client cancellation, overall deadline and late Playground successes, while billing stays independent. `compareJevSelectionRowsWithRolling` provides the enabled total order (benchmark, descending rolling band, local/provider headroom, cost, rolling p95 bucket, room, warmth, ASCII ID), keeping compact wire buckets unchanged; `owned-route.ts` performs a pure counterfactual eligibility check for quality-only exhaustion using authorized, healthy, quota/runtime-eligible candidates with known sufficient already-fetched local balance and demand, preserves `owned-denied` audit reason `no-candidates`, exposes the actual gated final plan for semantic-retry alternate checks, and returns the internal `no-eligible-model` reason only when otherwise authorized, healthy, quota/runtime-eligible candidates failed quality. `chat-handler.ts`/`client-errors.ts` map only that reason to fixed public `403 no_eligible_model` in IAMRouter and OpenRouter response formats; IAM denials remain `403 forbidden`, limits `429`, and audit failures `503`. No durable trace option/probability schema, migration, reviewed seed rows, or PR `#1311`/durable-reservation changes are introduced. See [plan](plans/1308-routing-quality-enforcement.md) and [contract](../contracts/owned-routing-audit.md).

## Reviewed routing exclusions and seed catalog (#1320 / PR 3A core)

`model-health-policy.ts` extends `isExcludedNonChatLiveModelId` with the nine newly observed live non-chat leaks (`llama-prompt-guard-2-22m`, `llama-prompt-guard-2-86m`, `gpt-oss-safeguard-20b`, bare `nano-banana-pro-preview`, `gemini-3.5-transcribe`, `gemini-2.5-computer-use-preview-10-2025`, `deep-research-preview-04-2026`, `deep-research-max-preview-04-2026`, `gemini-robotics-er-2-preview`) plus the `mistral-code-fim-latest` Fill-In-the-Middle completion model, using `#1311` final-slash normalization and delimited exact-ID/family matching while preserving `openai/gpt-oss-20b`, `openai/gpt-oss-120b`, normal `gemini-*`/`llama-*` chat models, and `nano-banana-chat-test`-style non-exclusion controls. `reviewed-routing-exclusions.ts` is a frozen server-side exact-binding veto catalog keyed across accounts by normalized `canonicalOrigin`, `basePath`, and `upstreamModelId`, with closed reasons (`language-mismatch`, `low-quality`, `owner-excluded`, `broken-upstream`), cited revision/source, and fail-closed `verifiedAtMs <= now < expiresAtMs` expiry; duplicates and conflicts fail closed conservatively while future/expired entries are inactive. Its default catalog contains the Infra-confirmed live `allam-2-7b` binding (`https://api.groq.com`, `/openai/v1`, `language-mismatch`, revision `2026-12-31.1`, 180-day TTL); `reviewed-routing-quality.ts` checks active exclusions before any reviewed manifest or positive benchmark row and returns `excluded_record` with unknown evidence for every task including low/easy prompts, affecting only the exact origin/basePath/model binding. `deepseek-v4.1-flash` (6/6 HTTP `402`) and `nvidia/cosmos-reason2-8b` (24h durable `404`) remain health-managed rather than hardcoded exclusions. `#1321` introduced no runtime, SQL, migration or PR `#1319` file changes; runtime veto/environment activation is recorded in the following #1320 activation section. See [plan](plans/1308-reviewed-routing-seeds.md).

## Reviewed routing exclusion activation and quality switch (#1320 / PR 3A activation)

`self-service-runtime.ts` keeps the explicit reviewed-routing veto independent of `#1315` enforcement: `reviewedRoutingExclusions` defaults to `REVIEWED_ROUTING_EXCLUSIONS`, compiles at one `nowMs` per admission pass, filters matching exact canonical-origin/base-path/upstream-model bindings after account resolution before Jev shortlist/selection/reservation, refreshes eligibility after freshness and policy reads, and rechecks under the quota lock before durable attempt start, liability insert or upstream send. A pool exhausted only by active/fail-closed exclusions returns fixed HTTP `403 no_eligible_model` with no IDs leaked and audit reason `no-candidates`, while IAM denial precedence stays `403 forbidden`, quota skips keep existing behavior, and initially vetoed pools incur no reservation lookups. A reservation admitted before activation may list the binding, but a veto at attempt admission prevents liability and upstream send. `reviewed-routing-exclusions.ts` preserves a single clock in `isReviewedRoutingExcluded(input, compiled)` by recompiling mismatched snapshots at `input.nowMs`; future/expired inactivity applies only to single valid records, while duplicate/conflicting bindings fail closed even when expired/future. Both classifiers (`model-health-policy.ts`, `model-modality.ts`) scope `nano-banana`/`gemini-nano-banana` image heuristics to the final slash leaf, keeping `nano-banana/gpt-4o` and `gemini-nano-banana/gpt-4o` chat while `nano-banana-pro-preview`, `gemini-nano-banana-2.1`, and `gemini-nano-banana-3` remain image/excluded. `builtin-management-bootstrap-config.ts` parses default-off `IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED` using strict exact `"true"` (other values stay false), and both `builtin-management-runtime.ts` and `live-gateway-database-bindings.ts` accept optional boolean `routingQualityEnforcementEnabled` and pass it to `createSelfServiceRuntime`; The original PR `#1320` verification was historical; review follow-ups add locked reservation and locked attempt-start veto checks and propagate the surviving pool through selection, while no default flips, DDL, migrations, or PR 3B Jev compact-state changes are introduced. See [plan](plans/1308-reviewed-routing-seeds.md).
