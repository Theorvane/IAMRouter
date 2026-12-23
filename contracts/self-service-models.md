# Self-service registered models and router models (#1211 / THE-224)

This contract describes the explicit self-service path in [ADR 0017](../docs/adr/0017-self-service-execution-boundary.md). It does not reinterpret static registries, owned configuration revisions or ADR 0015 `sourceAlias` routes. Those retain exact approval, independent health and settlement gates. Self-service and attested aliases must be disjoint; collisions fail closed.

## Management API for Slice 2

All paths use the existing built-in management session, fresh active-human IAM attachments, same-origin browser headers, `Accept: application/json`, `X-IAMRouter-Management: 1`, and no Bearer authorization header. Every POST additionally requires `Origin`, JSON and `X-CSRF-Token` from `/management/auth/session`. Both existing management browser surfaces can consume this API; standalone SSO Bearer management is not extended by this slice.

| Method and path | Body / response | Permission |
| --- | --- | --- |
| GET `/management/v1/registered-models` | `{object:"list",data: RegisteredModel[]}` including disabled definitions | `routing:ReadConfiguration` |
| POST `/management/v1/registered-models/write` | `{action:"create"|"update",model:RegisteredModel}`, `{action:"set-enabled",id,enabled}`, or `{action:"delete",id}`; returns `{id}`, 201 for create, otherwise 200 | `routing:WriteConfiguration` |
| GET `/management/v1/registered-models/registry` | `{registry:{version,providers,mappings}}`; only enabled models/accounts; provider credential references omitted | `routing:ReadConfiguration` |
| POST `/management/v1/routing-configurations/read` | `{view:"approved-registry"}` also includes enabled registered choices alongside disjoint static choices | `routing:ReadConfiguration` |
| GET `/management/v1/router-models` | `{generation,routers:RouterModel[]}` | `routing:ReadConfiguration` |
| POST `/management/v1/router-models/save` | `{expectedGeneration,routers}`; replaces the entire self-service router set atomically and returns the new generation and normalized routers | Both `routing:WriteConfiguration` and `routing:PublishConfiguration` |
| POST `/management/v1/provider-accounts/discover-models` | `{accountId,basePath?:"/v1"}`; returns `{object:"list",data:[{id}]}` | `routing:WriteConfiguration` |
| POST `/management/v1/playground/test` | OpenAI chat JSON with `model` and `messages`; returns the live result described below | `routing:WriteConfiguration` plus actual inference IAM |
| GET `/management/v1/models` | Public authorized registered models and active router models alongside existing models | Existing management catalog authorization |

Configuration permissions use `routing-configuration:organization`. A session advertises `capabilities.selfServiceModels` and `capabilities.livePlayground` only when wired. The new registry endpoint never returns credential references, API keys or Jev tokens. Configuration mutation success, denial, invalid input, conflict and upstream failure require durable metadata-only audit. The existing provider account API remains the place to create, enable, disable, rotate or delete the encrypted provider account.

`RegisteredModel` is `{id,accountId,upstreamModelId,displayName?,basePath?,enabled?,capabilities?,maxInputTokens?,maxOutputTokens?,liabilityCeilingUsd?,timeoutMs?}`. IDs are 1–256 ASCII identifier characters. `basePath` defaults to `/v1` and contains only slash-separated alphanumeric/underscore/hyphen segments; origin comes exclusively from the existing account. Defaults are enabled, capabilities `["text"]`, 32,768 input tokens, 4,096 output tokens, USD `"1"` per-attempt liability and 30,000 ms. Bounds are input 1–262,144, output 1–32,768, timeout 500–120,000 ms and a positive exact decimal USD ceiling below 1,000 with at most eight fractional digits. Input tokens use the conservative UTF-8 byte size of messages and tool schemas as an upper bound. Tools require explicit `"tools"` capability. Model update replaces the definition; set-enabled preserves it. At most 1,024 models are registered.

`RouterModel` is `{id,displayName?,enabled?,strategy,candidates,maxAttempts?,totalTimeoutMs?,sharePrompt?}`. Strategy is `priority`, `weighted`, `latency` or `jev`; any disjoint alias is valid, including `router/priority`, `router/weighted`, `router/latency`, `router/jev`, `router/<name>` and custom client aliases. Candidates are `{modelId,priority?:0,weight?:1}` with priority 0–128 and weight 1–1,000. Lower priority defines an earlier stage; weights and measured latency operate within each stage. There are at most 128 routers and 32 unique candidates per router. Defaults are enabled, four attempts (1–32), 60,000 ms total deadline (500–120,000), and no prompt sharing. Delete a router by excluding it from the next atomic Save, including saving `routers:[]`. Unknown model references and duplicate IDs reject the entire Save. Stale generation returns 409. Disabling/deleting a model or account excludes its destinations immediately, including saved router candidates; an empty eligible router is hidden and denied.

## Inference and IAM

The management UI distinguishes saved-router navigation from configuration edits: read-only operators can choose any saved router without gaining write authority. Reload reconciles selected router/live IDs against the refreshed definitions and enabled live choices, clears prior live output, and withholds live submission for an empty choice set. The shared controller restores keyboard focus to a stable equivalent control, or to a deliberate successor after removing a control, without pulling focus back from outside the panel. These browser behaviors do not alter any server-side permission or execution contract.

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

Playground returns `{response,trace,selectedModel,selectedProvider,totalLatencyMs,billingStatus:"unverified"}`. `response` is the actual assistant completion; `trace` has sanitized strategy, planned/excluded candidates, attempt status/reason/latency and bounded Jev summary when used. Prompts/responses are returned only in this authenticated response, never operational logs, audit or trace stores. The Playground and model-discovery management actions share a 12-per-minute per-principal process-local limit, bounded to 1,024 windows. Inference concurrency is four per principal per process; configured principal reservations provide durable cross-process request/budget controls. Multi-instance management rate aggregation remains a deployment concern.

Model/router mutation bodies are bounded to 32 KiB/256 KiB respectively. Live prompts use the 32 KiB management bound and existing common chat parser. Upstream discovery uses a five-second deadline, a 1 MiB response cap and at most 4,096 IDs, strips all upstream fields except model ID, rejects credential-bearing IDs, and never follows redirects. Discovery and chat share public-HTTPS validation, all-address DNS checking, pinned IP egress and original-host TLS verification. Chat responses are capped at 1 MiB. Upstream exceptions and error bodies never appear in API errors. Fixed errors retain 400/401/403/404/409/429/503 semantics; external inference retains the existing compatible error projection.

## Migration and composition

Apply additive migration `021_self_service_models.sql` with the existing migration runner; its bytes enter the checksummed manifest. It adds only self-service tables and does not change historical migrations. Existing optional `encrypted-provider-storage.sql`, `management-provider-accounts.sql`, and `management-jev-config.sql` custody contracts remain prerequisites for their corresponding features. Apply the [grant template](sql/self-service-model-grants.sql) to the actual isolated roles; management live testing also needs the existing IAM read, encrypted-envelope read, gateway audit/sequence, usage and reservation permissions. No inference configuration write/delete privileges are required.

`startBuiltinManagementRuntime` composes the new management port from its existing PostgreSQL provider-account writer and wrapping-key file. The owned gateway accepts `selfServiceRuntime` explicitly, or `databaseBindings.selfServiceModels:true` in the DB-owned composition. This one-time service opt-in preserves existing enterprise installations and enables every later DB registration without per-model environment variables, secret references, static JSON edits or restarts. The LXC 125 restricted-role validator permits only append access to the new liability table when this flag is explicit; it still forbids configuration/key edits and deletion. Refresh installed migration/bundle digest pins when applying the additive migration. No server, stored credential or LXC instance is changed by this PR.

## Verified compatibility limits

Delegated OpenRouter accounts and the known OpenRouter host remain on the existing delegated adapter, which enforces final inference-provider boundaries. They cannot be reclassified as direct self-service models. Other native protocol accounts are also rejected unless their catalog protocol is explicitly OpenAI-compatible; a custom account denotes an administrator-approved direct OpenAI-compatible boundary.

This slice supports bounded nonstream OpenAI-compatible text/tool chat over existing encrypted bearer-account keys. Native Anthropic/Google/Cloudflare accounts are excluded from this path; their existing static adapters remain separate. Provider-specific OAuth/session dialects, arbitrary custom ports, image/audio capabilities, self-service streaming and self-service Responses execution are not certified. Unknown required provider fields are not silently forwarded. The existing strict client parser and adapter conformance matrix remain authoritative; this is not a claim of complete OpenRouter compatibility. Blank/whitespace Jev model configuration is omitted by the existing `/v1/decisions` serializer; explicit overrides remain trimmed and present.

Slice 2 uses `mountSelfServicePanel` in both management surfaces for discovery, explicit registration, model-bound editing and lifecycle controls, the dedicated atomic router Save API, IAM guidance, external curl example and live trace rendering. Lower candidate stage numbers execute first; moving a candidate up exchanges its stage with the preceding candidate. Weights select within a stage. A generation conflict retains the draft and requires explicit reload/reapplication; a confirmed write followed by failed or changed readback tells the operator to reload before resubmitting. These definitions never enter the legacy attested Save, and a template does not grant execution permission. Additional routing and Jev settings remain available separately. The development-only `scripts/self-service-browser-fixture.ts` maps a preauthenticated local bridge to a real HTTPS management session and real self-service runtime, with only its upstream transport redirected to a loopback synthetic provider; it is not deployment code.

When management uses distinct read and write roles, the existing configuration reader additionally needs SELECT on the two definition/configuration tables to project approved choices; the provider-account writer retains the write and live-test grants. The inference role must retain its no-inheritance/no-membership restriction; apply the template grants directly to that role rather than granting it another capability role.

The grant template now names separate runtime, management writer and management reader roles. Runtime and reader receive column-level SELECT on the account routing/custody metadata needed by `models.account` (including `credential_ref` and `credential_configured`); the reader receives no encrypted-envelope access. Existing envelope grants remain runtime-only. Replace all three role names with the actual deployment roles before applying the optional grants.

Discovery pins the administrator origin, then compares the current enabled account snapshot and decrypts its credential in the same read-only repeatable-read transaction; cancellation also bounds secret resolution. Registration rejects trailing-dot hosts, public IP literals and custom ports using the same endpoint syntax capture as egress. Local quota rejection occurs before durable attempt intent and does not create a usage attempt; its unstarted reservation slot is released with zero debit. Network fallback uses the shared failure classifier, and upstream Retry-After survives the transport bridge.

Every function-profile indicator (tools, tool choice, parallel-tool controls or tool continuation history) requires tool capability. IAM and concurrency denials append gateway audit before returning 403/429; local concurrency slots release even when database cleanup fails. Registered-model/router mutations have exactly one transactional self-service audit; the session authorization audit precedes the transaction so no duplicate post-commit audit can turn a successful mutation into 503. Non-mutation business audits map 400 to invalid, authorization/rate denial to denied and upstream failures to unavailable; management authentication audit maps rate limits to throttled.

Management model detail uses the same authorized self-service catalog as the list. Management runtime composition shares its target state, trace store and optional Jev fallback; an explicit stored Jev configuration remains authoritative. Null-body upstream statuses are represented without a Fetch constructor error, and the literal placeholder `anonymous` is excluded from secret-leak matching only for confirmed keyless accounts.

## Provider catalog selection (#1211)

Both management consoles load available models automatically when Models opens after an account save or enable. Each enabled supported direct account uses its catalog API base path, including NVIDIA NIM `/v1`. Native, delegated, OAuth/session and parameterized-path adapters remain outside this direct discovery flow; server validation remains authoritative. Discovery is an authenticated, CSRF-protected, audited management operation requiring configuration write permission and never registers or enables a model implicitly.

Models displays one flat list with provider/account metadata on each model row. Failed discovery is distinct from an empty catalog; retry is explicit. Existing registrations remain visible even if absent upstream. Checking an existing registration changes only enabled state, preserving its ID and bounds; checking a new catalog entry creates `model/<accountId>/<upstreamModelId>` with existing bounded defaults (32768 input tokens, 4096 output tokens, USD 1 liability ceiling, 30000 ms timeout, text capability). ID conflicts or IDs longer than 256 characters reject safely and require advanced management. Explicit tools capability and different bounds remain advanced model settings. Every write requires authoritative readback before reporting success.

Router IDs, strategy, candidate order, stage weights and fallback remain in Routing & Fallback. Model enablement and advanced direct registration remain in Models. Existing IAM-filtered inference, Playground and external discovery/execution contracts are unchanged.
