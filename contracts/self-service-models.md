# Self-service registered models and router models (#1211 / THE-224)

This contract describes the explicit self-service path in [ADR 0017](../docs/adr/0017-self-service-execution-boundary.md). It does not reinterpret static registries, owned configuration revisions or ADR 0015 `sourceAlias` routes. Those retain exact approval, independent health and settlement gates. Self-service and attested aliases must be disjoint; collisions fail closed.

## Management API for Slice 2

All paths use the existing built-in management session, fresh active-human IAM attachments, same-origin browser headers, `Accept: application/json`, `X-IAMRouter-Management: 1`, and no Bearer authorization header. Every POST additionally requires `Origin`, JSON and `X-CSRF-Token` from `/management/auth/session`. Both existing management browser surfaces can consume this API; standalone SSO Bearer management is not extended by this slice.

| Method and path | Body / response | Permission |
| --- | --- | --- |
| GET `/management/v1/registered-models` | `{object:"list",data: RegisteredModel[],accounts:[{accountId,eligible,reason?,notice?,basePath?}]}` including disabled definitions and redacted account eligibility | `routing:ReadConfiguration` |
| POST `/management/v1/registered-models/write` | `{action:"create"|"update",model:RegisteredModel}`, `{action:"set-enabled",id,enabled}`, `{action:"delete",id}`, `{action:"activate",models:RegisteredModel[]}` or `{action:"deactivate",ids}` (1–256 entries, all or nothing); returns `{id}` or `{ids}`, 201 for create, otherwise 200 | `routing:WriteConfiguration` |
| GET `/management/v1/registered-models/registry` | `{registry:{version,providers,mappings}}`; only enabled models/accounts; provider credential references omitted | `routing:ReadConfiguration` |
| POST `/management/v1/routing-configurations/read` | `{view:"approved-registry"}` also includes enabled registered choices alongside disjoint static choices | `routing:ReadConfiguration` |
| GET `/management/v1/router-models` | `{generation,routers:RouterModel[]}` | `routing:ReadConfiguration` |
| POST `/management/v1/router-models/save` | `{expectedGeneration,routers}`; replaces the entire self-service router set atomically and returns the new generation and normalized routers | Both `routing:WriteConfiguration` and `routing:PublishConfiguration` |
| POST `/management/v1/provider-accounts/discover-models` | `{accountId,basePath?,modelId?,refresh?}`; returns `{object:"list",data:[{id,chat?:false}],skipped?}`. See [catalogue discovery](#catalogue-discovery-1217) | `routing:WriteConfiguration` |
| POST `/management/v1/playground/test` | OpenAI chat JSON with `model` and `messages`; returns the live result described below | `routing:WriteConfiguration` plus actual inference IAM |
| GET `/management/v1/models` | Public authorized registered models and active router models alongside existing models | Existing management catalog authorization |

Configuration permissions use `routing-configuration:organization`. A session advertises `capabilities.selfServiceModels` and `capabilities.livePlayground` only when wired. The new registry endpoint never returns credential references, API keys or Jev tokens. Configuration mutation success, denial, invalid input, conflict and upstream failure require durable metadata-only audit. The existing provider account API remains the place to create, enable, disable, rotate or delete the encrypted provider account.

Both consoles show server-computed account eligibility and reviewed actionable English/Korean reasons, never raw server/upstream exception text. Accounts need a static key or supported keyless authentication; see [provider dialects](#provider-dialects-1217). Eligible pre-021 accounts need no re-registration. The management writer needs column-level `SELECT(event_id)` for durable audit `INSERT ... RETURNING`, and narrow metadata readers need `auth_mechanism` in addition to the existing columns. See the [diagnostic matrix and deployment prerequisites](../docs/contracts/self-service-registration-diagnostics.md).

`RegisteredModel` is `{id,accountId,upstreamModelId,providerSlug?,displayName?,basePath?,enabled?,capabilities?,maxInputTokens?,maxOutputTokens?,liabilityCeilingUsd?,timeoutMs?}`. IDs are 1–256 ASCII identifier characters. When a create, update or activation omits `basePath`, the server stores the API path of the account's provider (for example `/openai/v1` for Groq, `/v1` for custom accounts); eligible OpenAI-compatible accounts report it as `accounts[].basePath`. Definitions saved earlier keep their stored path. `basePath` contains only slash-separated alphanumeric/underscore/hyphen segments; origin comes exclusively from the existing account. Defaults are enabled, capabilities `["text"]`, 32,768 input tokens, 4,096 output tokens, USD `"1"` per-attempt liability and 30,000 ms. Bounds are input 1–262,144, output 1–32,768, timeout 500–120,000 ms and a positive exact decimal USD ceiling below 1,000 with at most eight fractional digits. Input tokens use the conservative UTF-8 byte size of messages and tool schemas as an upper bound. Tools require explicit `"tools"` capability. Model update replaces the definition; set-enabled preserves it. At most 1,024 models are registered.

`RouterModel` is `{id,displayName?,enabled?,strategy,candidates,maxAttempts?,totalTimeoutMs?,sharePrompt?}`. Strategy is `priority`, `weighted`, `latency` or `jev`; any disjoint alias is valid, including `router/priority`, `router/weighted`, `router/latency`, `router/jev`, `router/<name>` and custom client aliases. Candidates are `{modelId,priority?:0,weight?:1}` with priority 0–128 and weight 1–1,000. A candidate has no on/off state: any other field, including `enabled`, rejects the Save. Whether a model is used is set only on the model itself. Lower priority defines an earlier stage; weights and measured latency operate within each stage. There are at most 128 routers and 32 unique candidates per router. Defaults are enabled, four attempts (1–32), 60,000 ms total deadline (500–120,000), and no prompt sharing. Delete a router by excluding it from the next atomic Save, including saving `routers:[]`. Unknown model references and duplicate IDs reject the entire Save. Stale generation returns 409. Disabling/deleting a model or account excludes its destinations immediately, including saved router candidates; an empty eligible router is hidden and denied.

## Inference and IAM

Reading stored routers is separate from validating a save. A save rejects any field not listed above, including a candidate `enabled`. On read, a candidate stored with `enabled:false` is dropped from the ranking and one with `enabled:true` is read as a normal candidate; the field is never returned. A router whose stored candidates were all off is returned with `candidates:[]` and permits no call. A stored router that cannot be read at all, or whose ID appears twice, is returned as `{enabled:false,candidates:[],unreadable:true}` with default limits. It keeps its own ID when that is valid, so no other definition can take the ID over, and calls to it return 403. A row without a usable ID of its own, including the second row of a repeated ID, is shown as `router/unreadable-<n>` with `repairId:true`. That ID never equals a registered model or stored router ID, and inference ignores it. Other routers and models are unaffected. `unreadable` and `repairId` are response-only. The management screens refuse a response whose candidates still contain `enabled`, because it comes from an older server and saving it would turn switched-off entries back on. After such a response, also from a refresh or the read after a save, edits stay but no ranking can be saved until a compatible reload succeeds. Because a save replaces the whole set, it is rejected until the affected router has a candidate or is deleted; that save writes only current fields.

The management UI distinguishes saved-router navigation from configuration edits: read-only operators can choose any saved router without gaining write authority. Reload reconciles selected router/live IDs against the refreshed definitions and enabled live choices, clears prior live output, and withholds live submission for an empty choice set. The shared controller restores keyboard focus to a stable equivalent control, or to a deliberate successor after removing a control, without pulling focus back from outside the panel. These browser behaviors do not alter any server-side permission or execution contract.

Callable Playground model choices and new router candidates also require current account eligibility. A router is callable only when at least one registered candidate is enabled and account-eligible. Saved model/router definitions and existing unavailable candidates remain visible for repair; account recovery instructions appear on every self-service panel, and reload can restore repaired choices. A false `credential_configured` flag is valid only when the provider catalog explicitly permits keyless operation; otherwise the account is ineligible with `account_credential_missing`.

Reload validates replacement definitions and diagnostics before publishing any replacement eligibility state. Malformed successful responses preserve the prior validated choices, exclusions and recovery guidance rather than clearing the filter.

Input sizing includes the entire bounded chat request, including response schemas and metadata, plus a conservative wire/model-ID allowance. Candidates that cannot fit the input/output bounds or required tool capability are excluded before selection; a direct request or router with no capable candidate returns 400.

An explicitly composed self-service runtime reads DB records on each discovery/resolution and rechecks current principal, token revocation, configuration, account enablement, limits and expiry across attempts. `/v1/models` and `/api/v1/models` list registered enabled models and enabled routers with at least one permitted destination. `POST /v1/chat/completions` and `/api/v1/chat/completions` accept their IDs through the existing HTTP parser and response projection. The same owned coordinator runs priority, weighted, latency and Jev selection, 429/5xx/timeout fallback, target cooldowns, audit, attempt usage and sanitized trace. No provider key is passed through a browser or caller-supplied URL.

In a mixed installation, unavailable attested discovery withholds those attested entries while independently authorized, disjoint self-service entries remain discoverable. With no eligible self-service entries, the original attested discovery failure still propagates. Attested execution never falls through to self-service on failed approval or settlement. Jev endpoint/configuration and encrypted token are bound by a repeatable-read comparison before transmission; concurrent endpoint/token changes cause local fallback rather than sending a new token to an old endpoint.

The caller must have `llm:InvokeModel` on the requested router ID **and** each eligible registered model ID, plus `llm:UseProvider` on the account ID. Explicit Deny overrides wildcard Allow; admin status is not an inference bypass. For a direct registered model the requested ID and candidate ID are identical. Example policy statements for a proxy token's principal:

```json
[
  {"effect":"Allow","actions":["llm:InvokeModel"],"resources":["model:router/*","model:my-model-a","model:my-model-b"]},
  {"effect":"Allow","actions":["llm:UseProvider"],"resources":["provider:my-account"]}
]
```

Attach this through existing IAM management, then issue a proxy token for that principal through existing token management. A personal administrator can explicitly grant `llm:*` on `*`; this remains subject to any Deny. Granting only the router does not grant its candidate models. Existing `sourceAlias` routes still require both named/source permissions and exact attested source destinations.

After registering models, saving `router/priority` and granting the principal access:

```sh
curl https://llm.sanhouse.kr/v1/chat/completions \
  -H "Authorization: Bearer $IAMROUTER_PROXY_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"model":"router/priority","messages":[{"role":"user","content":"Hello"}]}'
```

Use `https://llm.sanhouse.kr/v1` as the external client base URL with its issued proxy token. The compatible `/api/v1` alias can additionally sit behind deployment-specific Authelia protection; an Authelia session/token is not a proxy token and does not grant inference IAM.

## Liability, limits and live test output

Before contacting an upstream, persist the administrator ceiling in `self_service_attempt_liabilities` with `billing_status:"unverified"`. Append standard content-free attempt usage, keep missing token counters explicit and provider-billed cost null. Never convert the ceiling into a billed or estimated cost. If a `reservation_principals` policy exists, use its existing atomic reservations, request/budget limits, current-policy checks and durable attempt IDs; unknown settlement retains liability while a successful assistant response can be returned. Existing settlement/reconciliation tools may later resolve those reservations using real evidence. No default monetary policy is silently created. Without a configured policy, per-model bounds, provider quotas and a process-local four-execution concurrency limit still apply.

Provider request/token quotas are admitted under a PostgreSQL advisory transaction lock across instances. Token quotas conservatively reserve input bytes plus the maximum output; sliding windows are at least as long as the configured unit/reset window. Unknown credit/neuron conversions deny rather than guessing. Failed or uncertain attempts remain conservatively counted. Quota ceiling changes do not convert previous unknown billing into verified spend.

Playground returns `{response,trace,selectedModel,selectedProvider,totalLatencyMs,billingStatus:"unverified"}`. `response` is the actual assistant completion; `trace` has sanitized strategy, planned/excluded candidates, attempt status/reason/latency and bounded Jev summary when used. When a request that reached routing fails, the status and fixed `{error,request_id}` body are unchanged and the same sanitized `trace` is added, so the console can show what was tried; `trace` is absent when no routing was recorded. Prompts/responses are returned only in this authenticated response, never operational logs, audit or trace stores. Live tests have a 12-per-minute and model discovery a separate 240-per-minute per-principal process-local limit, each bounded to 1,024 windows; neither consumes the other. Inference concurrency is four per principal per process; configured principal reservations provide durable cross-process request/budget controls. Multi-instance management rate aggregation remains a deployment concern.

Model, router and Playground request bodies are bounded to 256 KiB. A Playground request carries a whole conversation and uses the existing common chat parser; each model's registered input limit still applies before any upstream contact. Upstream discovery uses a ten-second deadline, an 8 MiB response cap and at most 4,096 IDs, strips all upstream fields except model ID and a non-chat marker, rejects credential-bearing IDs, and never follows redirects. Discovery and chat share public-HTTPS validation, all-address DNS checking, pinned IP egress and original-host TLS verification. Chat responses are capped at 1 MiB. Upstream exceptions and error bodies never appear in API errors. Fixed errors retain 400/401/403/404/409/429/503 semantics; external inference retains the existing compatible error projection.

## Migration and composition

Apply additive migration `021_self_service_models.sql` with the existing migration runner; its bytes enter the checksummed manifest. It adds only self-service tables and does not change historical migrations. Existing optional `encrypted-provider-storage.sql`, `management-provider-accounts.sql`, and `management-jev-config.sql` custody contracts remain prerequisites for their corresponding features. Apply the [grant template](sql/self-service-model-grants.sql) to the actual isolated roles; management live testing also needs the existing IAM read, encrypted-envelope read, gateway audit/sequence, usage and reservation permissions. No inference configuration write/delete privileges are required.

`startBuiltinManagementRuntime` composes the new management port from its existing PostgreSQL provider-account writer and wrapping-key file. The owned gateway accepts `selfServiceRuntime` explicitly, or `databaseBindings.selfServiceModels:true` in the DB-owned composition. This one-time service opt-in preserves existing enterprise installations and enables every later DB registration without per-model environment variables, secret references, static JSON edits or restarts. The LXC 125 restricted-role validator permits only append access to the new liability table when this flag is explicit; it still forbids configuration/key edits and deletion. Refresh installed migration/bundle digest pins when applying the additive migration. No server, stored credential or LXC instance is changed by this PR.

## Verified compatibility limits

OpenRouter accounts use the delegated adapter with one pinned final provider. The OpenRouter host cannot be reclassified as a custom direct account. A custom account denotes an administrator-approved direct OpenAI-compatible boundary.

This path supports bounded nonstream text/tool chat over existing encrypted static keys. Native Anthropic, Puter and AI Horde accounts are excluded; their existing adapters remain separate. Provider-specific OAuth/session dialects, arbitrary custom ports, image/audio capabilities, self-service streaming and self-service Responses execution are not certified. Unknown required provider fields are not silently forwarded. The existing strict client parser and adapter conformance matrix remain authoritative; this is not a claim of complete OpenRouter compatibility. Blank/whitespace Jev model configuration is omitted by the existing `/v1/decisions` serializer; explicit overrides remain trimmed and present.

The Models and Routing & Fallback screens are described in [Models and ranking](#models-and-ranking-screens-1217); the Playground is `mountPlaygroundPanel` (#1218). The text below records the original Slice 2 behavior, whose shared controller has been removed. Slice 2 used one controller in both management surfaces for discovery, explicit registration, model-bound editing and lifecycle controls, the dedicated atomic router Save API, IAM guidance, external curl example and live trace rendering. Lower candidate stage numbers execute first; moving a candidate up exchanges its stage with the preceding candidate. Weights select within a stage. A generation conflict retains the draft and requires explicit reload/reapplication; a confirmed write followed by failed or changed readback tells the operator to reload before resubmitting. These definitions never enter the legacy attested Save, and a template does not grant execution permission. Additional routing and Jev settings remain available separately. The development-only `scripts/self-service-browser-fixture.ts` maps a preauthenticated local bridge to a real HTTPS management session and real self-service runtime, with only its upstream transport redirected to a loopback synthetic provider; it is not deployment code.

When management uses distinct read and write roles, the existing configuration reader additionally needs SELECT on the two definition/configuration tables to project approved choices; the provider-account writer retains the write and live-test grants. The inference role must retain its no-inheritance/no-membership restriction; apply the template grants directly to that role rather than granting it another capability role.

The grant template now names separate runtime, management writer and management reader roles. Runtime and reader receive column-level SELECT on the account routing/custody metadata needed by `models.account` (including `credential_ref` and `credential_configured`); the reader receives no encrypted-envelope access. Existing envelope grants remain runtime-only. Replace all three role names with the actual deployment roles before applying the optional grants.

Discovery pins the administrator origin, then compares the current enabled account snapshot and decrypts its credential in the same read-only repeatable-read transaction; cancellation also bounds secret resolution. Registration rejects trailing-dot hosts, public IP literals and custom ports using the same endpoint syntax capture as egress. Local quota rejection occurs before durable attempt intent and does not create a usage attempt; its unstarted reservation slot is released with zero debit. Network fallback uses the shared failure classifier, and upstream Retry-After survives the transport bridge.

Every function-profile indicator (tools, tool choice, parallel-tool controls or tool continuation history) requires tool capability. IAM and concurrency denials append gateway audit before returning 403/429; local concurrency slots release even when database cleanup fails. Registered-model/router mutations have exactly one transactional self-service audit; the session authorization audit precedes the transaction so no duplicate post-commit audit can turn a successful mutation into 503. Non-mutation business audits map 400 to invalid, authorization/rate denial to denied and upstream failures to unavailable; management authentication audit maps rate limits to throttled.

Management model detail uses the same authorized self-service catalog as the list. Management runtime composition shares its target state, trace store and optional Jev fallback; an explicit stored Jev configuration remains authoritative. Null-body upstream statuses are represented without a Fetch constructor error, and the literal placeholder `anonymous` is excluded from secret-leak matching only for confirmed keyless accounts.

## Provider dialects (#1217)

The account's provider kind alone selects the list path, chat path, authentication header and adapter. Callers never supply them.

| Dialect | Accounts | List request | Chat request |
| --- | --- | --- | --- |
| OpenAI-compatible | OpenAI, compatible catalogue providers (including Ollama Cloud and SEA-LION) and custom | `<apiBasePath>/models`, Bearer | `<basePath>/chat/completions` |
| Google | Google AI Studio | `/v1beta/models`, `x-goog-api-key` | `/v1beta/models/<id>:generateContent` |
| Cloudflare | Workers AI, credential `<accountId>:<token>` | `/client/v4/accounts/<accountId>/ai/models/search`, Bearer token part | `/client/v4/accounts/<accountId>/ai/v1/chat/completions` |
| OpenRouter | OpenRouter | `/api/v1/models`; with `modelId`, `/api/v1/models/<id>/endpoints` | `/api/v1/chat/completions` with `provider.only` |

Google, Cloudflare and OpenRouter accounts must use the catalogue origin. An OpenRouter model requires exactly one `providerSlug` (ADR 0004, ADR 0009) and other models must omit it; otherwise the write fails with `final_provider_required`. Execution requires `llm:UseProvider` on both the account and that final provider. Device-login accounts remain `account_auth_unsupported`.

A provider limit in credits or neurons cannot be bounded by a request, so calls stay refused. The account is still listable and eligible, and carries `notice:"account_quota_unmeasurable"` until an administrator sets a request or token limit, or removes the limit.

## Catalogue discovery (#1217)

- At most six upstream list requests run at once per process. Identical requests are coalesced, and a caller that leaves does not cancel the request for others. The deadline starts when a slot is acquired.
- Successful catalogues are reused for ten minutes and failures for one minute. `refresh:true` bypasses both. The cache key contains a keyed digest of the credential and the current account definition, so rotation or editing invalidates it.
- `{data}`, `{models}`, `{result}` and bare arrays with `id` or `name` are accepted. Entries with unusable IDs are skipped and counted in `skipped`; a catalogue that echoes a credential is rejected as a whole. `chat:false` marks entries declared or named as non-chat models; they can still be registered.
- Failures return 503 with one of `discovery_timeout`, `discovery_dns_failed`, `discovery_address_blocked`, `discovery_tls_failed`, `discovery_connection_failed`, `discovery_unauthorized` (401/403), `discovery_not_found` (404), `discovery_rate_limited` (429), `discovery_server_error` (5xx), `discovery_rejected` (any other status, including redirects), `discovery_response_too_large`, `discovery_response_invalid` or `discovery_credential_unavailable`.
- Each upstream failure writes one stdout line: `{"event":"model_discovery_failed","accountId","providerKind","reason","httpStatus"?}`. It never contains a URL, key, header or upstream text. For a timeout or connection failure the consoles name the account's host and say that outbound access may need to be allowed. Every adapter contacts only the account's own host.

`activate` creates missing definitions and switches existing ones on without changing their bounds. It rejects a different account or upstream binding for the same ID. Every affected model gets its own transactional audit row.

## Models and ranking screens (#1217)

Both consoles mount `mountModelRouterPanel`. Models shows one flat semantic table with provider and account columns, search, on/off and provider filters, switches, bulk actions and manual model IDs. It shows each model's rank in every router but cannot change a router. Account problems are one summary with reasons on demand and "Retry all". Limits are per-model settings.

Row checkboxes select an action target without changing saved enablement. The header checkbox selects or clears all filter-matching models, including matches beyond the initial 50 rendered rows; it exposes native indeterminate and ARIA mixed state for a partial selection. Hidden selections remain selected and the live count distinguishes selected, matching and total rows. Visible bilingual guidance explains that select-all applies to filter matches while bulk actions apply to all selected rows, including hidden selections. Provider filtering composes with existing search and on/off filters without grouping table rows. Show all and Clear are explicit. Bulk actions retain the existing atomic 128-model request batches, serialized writes and authoritative readback. Existing model bounds are preserved and new registrations use server defaults. Ineligible accounts are never activated; skipped rows remain selected. A failed batch stops subsequent writes, reads confirmed state and retains selection for explicit recovery; no automatic write retry is introduced.

The two screens do not overlap: Models alone decides whether a model is used, and Routing & Fallback alone decides how requests are routed. Turning a model off makes every router skip it from the next request without editing any router; its place is kept and applies again when it is turned on.

Routing & Fallback edits one ranking per router. Below it, "On, not ranked in this router" always lists the other models that are on, each with an Add button that puts it last. Models are never ranked automatically. Entries whose model is off or removed, or whose account cannot be used, are left out of weight percentages and try-limit hints, as in the planner. How the list is used depends on the mode:

| Mode | Meaning of the order | Saved form |
| --- | --- | --- |
| Priority | The exact execution and fallback order | `priority` = position |
| Jev | Backup order after Jev's choice, or when Jev is unavailable | `priority` = position |
| Split by weight, Fastest | No effect; ranks and reordering are hidden | existing group, `0` for new routers |

Routers saved through the API with several groups in the last two modes show the groups and can still be reordered. Loading sorts by the order the planner uses (`priority`, then model ID). Fallback happens only after 408, 429, 5xx, timeout or network failure; 401, 403 and 404 stop the request, and the screen says so. Opening Models never turns a model on.

Saved state and drafts on these screens:

- Success is shown only when the readback matches the write: the full definition for settings; ID, account, upstream model and enabled state for switches; and also API path and final provider for a new model. Otherwise the screen says the result is unconfirmed, keeps the draft and does not retry.
- An unsaved settings draft survives every redraw and refresh, including focus and text selection while the field value is unchanged. Discarding or saving starts a new draft.
- Saving settings first reads the current record. Untouched fields, including enablement, follow it. A field changed on both sides blocks saving and shows both values until "Keep my values" or "Discard edits". A removed model is not recreated.
- This comparison narrows the time in which two administrators can overwrite each other; it is not a revision check (#1216).
- Only models that are on and whose account is eligible can be added to a router. Models that are on but cannot be added are named with the reason. Entries already in a router stay visible with the reason they are skipped.
- While settings are being saved, that form is locked. While a ranking is being saved or discarded, the whole Routing & Fallback screen is locked, because the save covers every router. A failed save unlocks the form with its edits. Rows selected, or a model ID typed, while another action runs are kept.
- A reload checks every field these screens use in every model, router, candidate, eligibility and account row, including types, limits and duplicate IDs, before publishing any of them. One bad row leaves the previous state and exclusions in place and starts no discovery. The same check covers readbacks, provider model lists and OpenRouter provider lists.
- A refresh keeps each account's earlier model list, and the selection, until the new list arrives. If provider accounts cannot be read during a Routing & Fallback refresh, the previous state stays; only a reader without permission sees account IDs instead of names.
- Each account's newest catalogue load owns its list. A refresh aborts older requests and ignores their late results; a 401 or leaving the page aborts all of them.

## Provider catalog selection (#1211)

The browser coordinator, shared quota and flat list in this section were replaced by #1217. The registration and readback rules still apply.

After review, validated saved state becomes interactive before upstream discovery. Two independent workers advance automatic account discovery; reload/disposal aborts obsolete requests. Discovery uses the server's eligible account set, while unavailable saved registrations remain visible for repair. Per-account failures use the same local English/Korean allowlist as manual registration diagnostics, including permission, custody, audit and throttling failures.

Within a browser principal session, successful catalogs are reused for up to five minutes and invalidated by account/provider/origin/auth/credential metadata changes. Explicit retry bypasses the result cache. The in-memory browser coordinator admits at most six automatic or eight total catalog requests per rolling minute; deferred accounts remain manageable and can be retried after the window advances. The runtime also caps discovery at eight per principal within its existing twelve-request discovery/Playground window, leaving four slots for interactive testing even across full-page reloads and other tabs sharing that runtime. Cache and client admission state remain in memory. The server limiter remains authoritative and actual HTTP 429 produces a distinct local rate-limit message.

Checkbox persistence verifies authoritative readback of the intended model ID, account/upstream binding and enabled state. Missing or concurrently changed records produce the accepted-write/readback-changed warning without an automatic resubmission.

Background discovery preserves the native expanded state of Advanced model management and restores its focused draft control after a render, including Edit/New actions. A management 401 immediately aborts panel and catalog lifecycles, clears session discovery coordination and removes the panel before session recovery callbacks; late responses and queued accounts cannot revive expired state.

An advanced Edit draft retains its authoritative saved baseline. Registered-model readback reconciles changed clean fields, including enablement, binding and bounds, while preserving unrelated local edits. Fields changed differently in both the draft and saved record block Update and show saved-versus-draft values until explicit reconfirmation; a missing record also blocks replacement. Update refreshes this baseline before writing and verifies the saved definition before resetting the form. A changed draft ID cannot redirect an existing-record Update to another identity.

Background model renders retain cursor/range/direction only for the same text field, unchanged value and draft generation. New/Edit/save/reload establish a new draft generation and never receive a stale selection range.

Both management consoles load available models automatically when Models opens after an account save or enable. Each enabled supported direct account uses its catalog API base path, including NVIDIA NIM `/v1`. Native, delegated, OAuth/session and parameterized-path adapters remain outside this direct discovery flow; server validation remains authoritative. Discovery is an authenticated, CSRF-protected, audited management operation requiring configuration write permission and never registers or enables a model implicitly.

Models displays one flat list with provider/account metadata on each model row. Failed discovery is distinct from an empty catalog; retry is explicit. Existing registrations remain visible even if absent upstream. Checking an existing registration changes only enabled state, preserving its ID and bounds; checking a new catalog entry creates `model/<accountId>/<upstreamModelId>` with existing bounded defaults (32768 input tokens, 4096 output tokens, USD 1 liability ceiling, 30000 ms timeout, text capability). ID conflicts or IDs longer than 256 characters reject safely and require advanced management. Explicit tools capability and different bounds remain advanced model settings. Every write requires authoritative readback before reporting success.

Router IDs, strategy, candidate order, stage weights and fallback remain in Routing & Fallback. Model enablement and advanced direct registration remain in Models. Existing IAM-filtered inference, Playground and external discovery/execution contracts are unchanged.
