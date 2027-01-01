## Default-off guardrail egress (#1322 / THE-300 Lane C2)

- Without the port or with `enabled: false`, existing native validation, Jev decisions, health and payment failover, buffered responses, indefinite credential revocation and embedding isolation continue without guardrail storage reads. Neither contract SQL file is registered.
- With the port, verify that IAM and all matching guardrails precede ranking. A request lock or applicable policy lock rejects unverified targets, including credential revisions with otherwise identical destinations. Account-only locks stay local on fallback. No eligible destination returns 403. An unavailable required store returns 503. Check chat, owned streams, Playground and embeddings before any provider secret or send.
- Under strict ZDR, verify no unverified Choice load, judge, token read, live preview or fetch, even with prompt sharing off. Verified local candidates retain priority fallback. Reject `google_cache`, `cached_content` and explicit cache controls. No prompt, credential, endpoint, session value or cache handle appears in an error, diagnostic or alert.
- At 80/100, emit only once after commit. At 100/100, admit and signal `hard_stop`. At 101/100, return 429 without an attempt hold or alert. Rollback permits a later crossing. A replay cannot dispatch again or release another request's hold. Unknown usage remains outstanding.
- Reject impossible sent-option snapshots at append and stored read, including pre-send failures with null index and eight eligible candidates out of two. Preserve post-handoff timeout snapshots and legacy rows without options.
- Lane D will expose the management operations in Routing. Lane E will apply the optional five-minute idle tie-break. Today only the scoped session digest reaches an opted-in planner. See [the plan](plans/1322-guardrail-egress.md) and [contract](../contracts/guardrail-egress.md).

## Atomic self-service model revision CAS (#1216)

- `GET /management/v1/registered-models` (unpaged and paged) projects a deterministic read-only `revision` on each registered model without altering stored `definition` JSONB, migrations, or PostgreSQL grants. Every mutation (`create`, `update`, `set-enabled`, `activate`, `deactivate`, `synchronizeModels`) stamps `updated_at_ms` from the durable transactional audit identity sequence (`>= 10^15`) so concurrent edits, same-millisecond ABA transitions, and delete/bulk-remove + recreate incarnations under the same ID never reuse an earlier revision.
- `POST /management/v1/registered-models/write` (`action: "update"`) atomically compares a supplied `expectedRevision` against the stored row inside the PostgreSQL transaction lock and guarded `UPDATE ... WHERE` predicate. Stale revisions (including concurrent enable/disable changes or pre-delete revisions) leave the newer row untouched, record a durable `conflict` audit event, and return HTTP `409` with `{ error: "conflict", reason: "model_revision_conflict", current? }`. `current` is included only when the caller also holds `routing:ReadConfiguration`; write-only or read-denied callers receive a minimal audited 409 without leaking saved configuration. Malformed revisions return `400`, concurrent deletion returns `404`, and existing auth, CSRF, IAM, and restricted-role boundaries remain enforced.
- Both management consoles (built-in and shadcn, EN/KO, desktop/mobile) send `expectedRevision` when saving model settings, reconcile the authoritative saved model on `409`, retain unsaved draft edits, recompute external differences against the pre-conflict baseline across refreshes (dropping reverted warnings while keeping explicit review), block saving until `Keep my values` or `Discard edits`, and succeed on re-save against the refreshed revision. See [contract](../contracts/self-service-models.md) and [plan](plans/1216-model-revision-cas.md).

## Account discovery policy (#1239 / THE-250)

- Official OpenAI/Google/Mistral list every valid compatible candidate without added pricing/curated caps. Other kinds use deterministic reviewed selection; missing/mixed price and name-only free claims stay unknown.
- Every automatic account/Models caller filters future disabled registrations; Show all changes presentation with zero writes. Explicit Models edge activation stays authorized and modality-gated. Existing bindings, flags and ordered router candidates remain unchanged by filtering.
- Both shared-console EN/KO surfaces preserve saved legacy rows, show policy health and read back explicit overrides. Unauthorized/failed writes never claim success; audit failure rolls back writes.
- Absent, malformed, denied or locked optional storage falls back visibly without poisoning primary operations. Old/current account deletion prevents stale override inheritance. Exact b1d389c2/b7dbba81 fixtures preserve 3357/2218/34 and all 2218 ordered candidates with/without the table. See [contract](../contracts/discovery-policy.md) and [plan](plans/1239-discovery-policy.md).

## Jev skip diagnostics and neutral skip UI (#1317)

- Verify two admitted candidates narrowing to one priority/tier, a literal singleton, and tool continuation with multiple and single candidates perform zero Jev loader/credential/DNS/transport calls yet persist matching `owned-selection` trace/audit outcome and `jevFallbackReason` (`single-candidate` / `tool-continuation`) with no latency, thresholds, HTTP status, shortlist or failure stage; tool continuation retains precedence for one candidate and deterministic fallback ordering is unchanged.
- Verify EN/KO Playground renders neutral skip strings for new skip decisions and historical traces whose persisted skip reason was mislabeled `jev-error`, suppresses generic "Jev unavailable / no choice" copy for intentional skips, and keeps real Jev failure copy and unknown-diagnostic redaction.
- Verify full-fit and capped compact selections persist `jevCandidateCount` after priority/tier narrowing and `shortlistCount` 0–8 from actual picked options (including full fits); every failure boundary (`config-read`, `client-missing`, `endpoint`, `state`, `shortlist`, `target-resolution`, `credential-snapshot`, `credential-read`, `request-setup`, `transport`, `response`/redirect with early headers status, `abort`, `timeout`, `unknown`) is recorded through allowlisted stage codes only, with early validated `jevHttpStatus` captured at native headers before redirect/body rejection and redirects never followed; completed observations survive outer cancellation.
- Verify both stored-details validation and append projection accept the closed enum/count/status ranges and reject malformed, negative, out-of-range, non-integer, unknown-stage, secret-bearing metadata, and failure stages on strategy selections, intentional skips, below-threshold, disabled or circuit-open fallback; verify a late selected choice after the outer 3000 ms deadline cannot change routing and preserves only bounded diagnostics, deadline-caused aborts normalize outcome/reason/stage to timeout while caller cancellation remains distinct abort, and lazy request-state tool continuation precedes singleton skip with zero credentials or HTTP; existing PR #1315 default-off routing-quality parity and PR #1318 402 failover remain unchanged; zero migrations, reservation-file edits, threshold changes or network/custody/health/retry policy changes are included. See [plan](plans/1317-jev-skip-diagnostics.md) and [contract](../contracts/owned-routing-audit.md).

## Opt-in embedding vertical (#1237 / THE-245)

- Default-off `/v1/embeddings` and `GET /v1/embeddings/models` return 404 with no authentication, optional SQL, secret or transport access through those paths. Opt-in requires registered fixed-origin OpenAI accounts, Models activation, Routing membership, IAM and a current durable budget policy.
- When enabled, `GET /v1/embeddings/models` authenticates the existing proxy credential, rechecks current identity/policy authority, requires model `llm:InvokeModel` on `model:embedding/default`, direct provider `llm:UseProvider` on each exact `provider:<accountId>`, current configuration and an enabled routed registered OpenAI binding, and returns only fixed safe `{id:"embedding/default",object:"model",created:0,owned_by:"iamrouter"}` metadata (empty `data` with zero authorized bindings). It exposes zero account IDs, credentials, DNS/upstream hosts, provider contacts or usage events, resolves no secrets and reserves no liability.
- Listing commits the required `models-listed` audit with the returned count and fails closed 503 on authority, configuration or audit faults; every success and error response on `GET /v1/embeddings/models`, including Node HTTP fallback, carries `Cache-Control: no-store`. `embedding/default` is reserved unconditionally against chat aliases so public `GET /v1/models` stays strictly chat-only, runtime chat resolution/listing reject collisions and chat routing refuses the alias without consulting Jev or inference, while the separate embedding catalog stays untouched.
- Success returns complete indexed finite 1536-dimensional float vectors for text-embedding-3-small. Wrong model/dimensions, token arrays, base64, streaming, overrides, oversized inputs and malformed provider output fail closed. Missing usage is explicit and billed cost is never invented.
- Compatible fallback can advance only before possible contact; contacted HTTP failures, socket errors, timeout/cancellation and partial response never replay. Attempts, quotas/liability, reservations, usage and audit remain mandatory; no input/vector/secret is persisted in operational metadata.
- Activation does not change route membership; routing saves do not change activation or chat configuration. Session/CSRF and write/publish IAM protect both actions. Old clients cannot enable embeddings through chat writes, and no embedding target appears in chat catalogs or Playground.
- Exact b7dbba81 reads/edits/resaves 3357 saved models, 2218 enabled, 34 accounts and all 2218 ordered router/custom-1 candidates with isolated embedding state present; that embedding state is untouched. Older 755c53a6 remains blocked above 1024.
- See [contract](../contracts/opt-in-embeddings.md) and [verification](verification/1237-opt-in-embeddings.md). No image/video/audio/rerank/moderation or production activation is accepted by this slice.

## Saved-model limit and bulk removal (#1225)

- A create or activation above 1,024 saved models changes nothing and returns 409 `model_limit_reached`. The page shows the limit, the saved count, and how many selected models were and were not turned on, in English and Korean. With a server that reports its limit, a selection that does not fit cannot be sent.
- Results of bulk and single model actions appear inside the visible bar. After a partial failure only confirmed models leave the selection, and a retry handles the rest. A failed OpenRouter provider lookup is not reported as a missing provider.
- Bulk removal asks first, states that custom limits and settings are lost, and names every router that uses a selected model. `remove` and `delete` of a ranked model return 409 `model_in_router` and change nothing. Without `routing:WriteConfiguration` removal returns 403. If the audit row cannot be written, nothing is removed.
- A removed model that its provider lists is offered again and starts with the default bounds.
- The number of queries of `GET /management/v1/models` and `GET /v1/models` does not depend on the number of models. A denied model stays hidden, and an alias that the approved catalog takes over still closes the listing.

# Acceptance and Verification Scenarios

## General-router catalog, Free mode removal, and closed providers (#1284 / THE-283)

- `#1281` Free mode is absent from active source: no `free-plan` store/contract, no `freePlan` field on `GET /management/v1/router-models`, and an authorized old `POST /management/v1/router-models/save` `{action:"free-plan",...}` returns `400` without router/audit mutation or optional-table reads/writes. Works with and without legacy optional tables left in place; no SQL `DROP`, migration `001..021` edits, or strict JSONB schema changes.
- Stored provider metadata preserves all 42 kinds for historical redaction/display/cleanup; live catalog exposes only A/A+B general providers (12 with the reviewed catalog empty) and no custom, B-only unverified, C, or D tile. Reviewed B-only catalog data is plain entries with revision/date, exact provider/upstream ID/supported modality/pinned origin/path; unverified B-only models cannot register, re-enable, rank or execute, and zero verified pairs yields no actionable tile. A populated verified pair surfaces its reviewed path through account eligibility, discovery, sync and shared-panel activation/manual payloads even when different from the provider default; creates, updates and new-model activation with wrong paths or omitted paths that fall back to the provider default stay `400`, while activating a synced B-only definition rejects an explicit conflicting path with `400`/no mutation and retains its saved verified path when omitted. Reviewed B-only eligibility filters before the 500-entry discovery cap in both recommendation and sync so verified pairs are not displaced by 500 unverified free-evidence siblings. `billing_tier`, `free_tier`, quotas, suffixes, price 0, pricing tables, bare IDs, fixtures and THE-250 `freeEvidence` never grant B-only membership.
- All existing/new `custom`, C, and D accounts are closed server-side: creation denied with existing audit before custody; historical rows readable and permit only disable and user-requested delete (reject updates, rotation, enable, origin rebinding, cooldown writes). Runtime/discovery/sync/registry/Playground/probe/direct alias/retry/fallback/reservation/decryption exclude them before credentials, DNS, network or contact; historical enabled flags stay inert. Disable/deactivate, unrank and delete/remove cleanup keep existing reference/audit checks; canonical stored origin is enforced for every active provider including OpenAI-compatible kinds; embedding stays pinned exact `openai` at `https://api.openai.com`.
- Both consoles (EN/KO) have no Custom creation shortcut/modal, no custom catalog entry/fallback, no billing-derived Free badge, no Paid/Free toggle and no FreeLLMAPI import/migration menu. Active providers remain unbadged; historical closed rows show `Unavailable` with disable/delete history actions; active account settings stay pinned-origin; Providers/Models/Routing authority remains separated.
- Focused red/green coverage spans `test/free-tier-provider-catalog.test.ts`, `test/retired-provider-destinations.test.ts`, `test/retired-provider-settings.test.ts`, `test/discovery-policy.test.ts`, `test/discovery-policy-rollback.test.ts`, `test/self-service-discovery.test.ts`, `test/self-service-models.test.ts`, `test/nonchat-stale-metadata.test.ts`, `test/embedding-vertical.test.ts`, `test/builtin-management-http.test.ts`, `test/provider-quota-overview.test.ts`, `test/providers-list-custom-ux.test.ts`, `test/builtin-management-dashboard-ui.test.ts`, `test/management-shadcn-ui.test.ts`, `test/model-router-panel.test.ts`, and `test/management-i18n.test.ts`. Full `npm run check` and compatibility checks pass. See [plan](plans/1284-general-router-catalog.md), [self-service contract](../contracts/self-service-models.md), [discovery contract](../contracts/discovery-policy.md), and [retired destinations](../contracts/retired-provider-destinations.md).
- Rollout prerequisite: inspect stranded `custom`/C accounts and routes and drain old binaries before rollout because rollback to older binaries can reopen `custom` execution. Signed `freellmapi.co` catalog sourcing/review remains an explicit follow-up; no production schema/deployment/approval/merge is included.

## Google account default tier (#1287 / THE-291)

- Creating a Google AI Studio account without an explicit cap persists `standard` / `payg` with null quota unit, limit, and reset policy; creating with `billingTier: "payg"` stays uncapped, while an explicit `quotaLimit: 1500` persists as `capped` and still blocks admission after 1,500 prior requests without upstream contact.
- Default and explicit PAYG Google accounts after 1,500 prior liabilities still admit attempt 1,501, do not appear in Overview remaining-quota or free-capacity pools, and are reported with `isFreeTier: false`. Paid/unpriced Gemini models still sync, enable, and route through the native Google adapter. Overview classifies usage and quota counts by the same resolved contributing account before provider grouping, labels a combined bucket Free only when all contributing usage is free regardless of account ID order, retains matched disabled-account history without exposing disabled accounts as active capacity, treats unmatched account identities as non-free with no charge to another account, and retains legacy free accounts' 1,500 RPD capacity.
- Existing stored Google accounts are not auto-migrated and keep their saved tier/cap until an administrator updates them individually. Focused red/green coverage spans `test/free-tier-provider-catalog.test.ts`, `test/provider-quota-overview.test.ts`, `test/self-service-models.test.ts`, `test/builtin-management-dashboard-ui.test.ts`, and `test/management-shadcn-ui.test.ts`; see [plan](plans/1287-google-default-general-tier.md).

## Accessible model selection (#1222)

Both management surfaces present one semantic model table with caption, scoped column headers and provider/account metadata. Row selection does not change enablement. Select-all affects only filter-matching rows, exposes native mixed state, and includes matches beyond the initial 50 rendered rows. Hidden selections remain counted; Clear removes them. Keyboard Space operates the native checkbox and focus survives catalog completion and filtering.

Bulk activation/deactivation uses existing 128-model batches and permissions. Existing bounds survive, ineligible rows are skipped and remain selected, and partial failures retain confirmed state plus explicit recovery. Read-only controls cannot write; a 401 cancels the panel. Shared React buttons default to non-submit actions while explicit submit and Radix Slot composition remain intact; shared table headers default to column scope and the Radix checkbox distinguishes its mixed indicator.

## Model activation and per-router ranking (#1217)

- Given 34 accounts, opening Models loads every eligible catalogue in one minute with at most six upstream requests at once, and all twelve live tests remain available.
- Each discovery failure class has its own reason and one log line without credentials, URLs or upstream text. Reloading reuses results; retry and credential rotation do not.
- OpenRouter, Google and Cloudflare models list and execute through their own path and header. An OpenRouter model without one final provider is rejected, and a Deny on that provider removes only that model.
- Bulk activation changes all requested models or none, audits each one and preserves existing bounds.
- Two routers that rank the same models differently contact upstreams in their own saved order through `/v1/chat/completions`, including after the first choice fails. A model that is off is never contacted; its place in each saved ranking is unchanged and applies again when it is turned on. A router entry with an `enabled` field is rejected.
- Models shows one entry per model, and each account problem once. Search, filters, switches, bulk actions and manual IDs work in both consoles, in English and Korean, at desktop and mobile widths.
- Models has no control that changes a router, and Routing & Fallback has no control that turns a model on or off. A newly activated model is visible under every router's ranking without opening a section, is not used until it is added and saved, and can then be ordered.
- A stored router with the removed candidate switch, or one that cannot be read, does not affect other routers or models. Entries stored as off never receive a request, an unreadable router denies every call, and an administrator can open, repair and save either one. New writes with the removed field are still rejected. An ID generated to repair a row never hides a registered model, a router or a catalog alias. The console refuses rankings from an older server that still contain the switch, and saves nothing.
- Rankings can be changed by drag, touch, arrow keys and buttons. Modes that ignore order show no rank. A conflict keeps the edits, and an unverified write is never reported as saved.

## Self-service models and router models (#1211)

- The Playground chat (#1218) sends the whole conversation through `POST /management/v1/playground/test` to the chosen active router or activated model. Failed and stopped answers are left out, while the questions that led to them stay in. Each answer names the serving model and account, latency and reported tokens, says when usage is missing, and lists attempts in order with a reason for every failure or skip. A failed request keeps the question and shows its attempts without upstream error bodies. Retry is withheld for a bare proxy 504.
- For all self-service chat invocations (#1279), stop after one send and record one usage row if a 200 completion with usage times out before the body ends, a 429 quota response times out, or a transient 429 closes prematurely. Public `POST /v1/chat/completions` returns 502 `upstream_failed` in each case. Verify that a pre-header stall and a complete transient 429 still reach an eligible backup and return 200.
- For Playground only (#1279, updated by #1957), verify a 24-second ingress budget, at most seven seconds per provider attempt within model and remaining route limits, and a 25-second response guard. After two fast 404s, a stalled attempt can yield to an eligible backup. Expiry stops further sends and returns HTTP 504 with `playground_timeout`, request ID and any available sanitized attempts. Verify one usage and audit record per admitted attempt, distinct caller cancellation, preserved completed results and EN/KO guidance for both structured and bare 504 responses.
- For self-service priority/Jev routing (#1957 / owner decision e24815), verify saved priority is within-account order within each fallback tier and distinct accounts round-robin immediately: with saved `0..3` all on one account and `4`/`5` on two other accounts, both the compact 5-row Jev shortlist and execution attempts 1..3 hit three distinct accounts in order without account or candidate IDs on the Jev wire. Verify invalid bases are skipped before counting, a valid Jev winner stays first and seeds its account occurrence at 1, weighted/latency/strict routes and tie stability are unchanged, and in-request deferral reorders only pending rows in the same tier after a started retryable timeout or two consecutive proven no-usage 404s (including verified-nonbillable model-missing), resets on other sent outcomes for that account, and never fires on hard vetoes or changes planned traces. Verify the bounded soft cooldown stores only digest keys (1,024 max, insertion refresh, oldest eviction, lazy TTL), records 300s for proven no-usage 404 and 30s for retryable timeout only while durable health is inactive with started retryable non-veto attempts and only after usage handoff and attempt audit succeed without a deadline/abort recheck failure, adds `+8` tier only on self-service priority/Jev routes, clears on valid 200/newer-equal DB ok or manual_reset/durable takeover, survives failed durable writes locally, never overrides DB or target-breaker blocks, and does not learn from 429/deadline/abort/partial responses/probes.
- Stop aborts the browser and upstream request and warns that the provider may still charge. Retry resends the last question; Clear and Delete need a second click. Leaving the page, switching conversation or signing out stops a running request, so a late answer never lands elsewhere.
- Playground targets appear only after the model, account-eligibility, router and IAM-filtered callable lists have all been read and validated. A failed or malformed list on first load shows the unavailable state with a retry; on a later refresh the last validated choices stay, with an error and a retry. An excluded model never reappears because a list could not be read.
- An unsent message and its text attachments belong to the conversation they were added to. A file that finishes reading after a switch stays with that conversation, and is discarded if the conversation is gone. Files still being read count toward the limits of five files and 200,000 bytes, and sending waits for them.
- Playground loading, disabled, read-only, denied, unavailable, no activated model, account problem and IAM-blocked states each explain the next step. The no-model state links to Models; links to pages the principal cannot open are omitted. Conversations and system prompts never enter browser storage unless the user explicitly opts in to browser-local memory; default-off runs perform zero storage writes, stored memory is scoped by principal and origin with no shared global key, restored messages are validated/discarded safely, and opt-out, delete/clear, sign-out or 401 removes the stored key immediately.
- Reload removes newly ineligible models and routers without eligible candidates from Playground, selects a named eligible replacement or withholds the message box, and exposes account recovery on Models, Routing and Playground. Saved definitions and unavailable existing candidates remain repairable, while adding ineligible candidates is withheld. Contradictory credential metadata for a provider that forbids keyless mode rejects under restricted PostgreSQL roles; genuine supported keyless accounts remain eligible.
- After a known account exclusion, malformed replacement diagnostics (including an invalid array, invalid row or partially valid array) preserve the prior empty callable choices, disabled submission and recovery guidance. A failed refresh never clears the last validated eligibility filter.

- Under documented split-role grants, actual audit append, model registration, registry reads, router Save, live Playground and proxy-token chat succeed; missing audit-returning privilege fails closed. Eligible accounts created before migration 021 remain usable. Both consoles exclude native/OAuth/unsupported-origin accounts from registration and show actionable English/Korean allowlisted reasons for account, discovery, missing-capability and storage failures without rendering private server text. See the [diagnostic matrix](contracts/self-service-registration-diagnostics.md).

- Read-only configuration operators can select and inspect every saved router in either console while editing and mutation controls remain disabled. Playground replaces a saved model/router that is no longer callable, names both the old and new target, and offers no message box when no choices remain. Keyboard focus remains on the equivalent control after rerender or moves to a deliberate successor after candidate/router removal; asynchronous completion does not steal focus from outside the panel.

- Create an encrypted provider account and register at least two model aliases through authenticated, CSRF-protected, IAM-checked management APIs. Enabled records immediately appear in approved choices, management discovery and external discovery without restarts or per-model manifests. Empty DB discovery is empty and invocation safely denies.
- Atomically save priority, weighted, latency, Jev and custom router IDs across the registered models. Generation conflicts, duplicate IDs, unknown model references and legacy/static alias collisions reject without partial state. Revocation, deletion and account/model disabling remove eligible destinations immediately.
- Synthetic upstream HTTP verifies actual assistant responses, stage priority, weighted choice, observed latency, eligible Jev selection and fallback on 429, 5xx, timeout and Jev errors. Caller IAM applies to router, candidate model and provider; explicit Deny and revoked proxy credentials prevent dispatch.
- Discovery rejects private/mixed DNS, unsafe HTTPS targets, redirects, timeout, oversized/invalid JSON and credential-bearing IDs. Live Playground returns sanitized selected model/provider, attempt reasons/status/latency and assistant response; CSRF, missing auth, body size and management rate limits remain enforced.
- Record administrator ceilings as unverified liability before contact; retain missing counters and null billed cost, reuse configured principal budgets/reservations and preserve provider quota admission across instances. Existing attested/sourceAlias settlement requirements remain unchanged.
- Disposable PostgreSQL verifies migration checksums/history, CRUD, atomic Save rollback, restricted runtime append/read grants and denial of configuration edits/history deletion. Jev wire regressions verify absent/blank/whitespace model omission and explicit override preservation.
- Both management surfaces offer explicit discovery-to-registration (never automatic import), model bounds and lifecycle controls, independent built-in/custom router candidate stages/weights, generation-checked Save with authoritative readback, and live inference in the Playground. Conflicts retain drafts; an accepted write with unavailable readback warns against resubmission. External API guidance includes the selected model/router ID and required inference IAM. Verify save/reload, actual fallback and missing/invalid/valid Bearer access with the disposable local fixture. Nonstream compatible text/tools remain the certified self-service scope. See the [contract](../contracts/self-service-models.md) and [UI plan](plans/1211-model-router-ui.md).

## Router presets and custom routers (#1209)

- Both surfaces list all four immutable presets with descriptions, type, strategy, prerequisites, inspection and duplicate actions even when no models are approved. Approval and Jev connection settings remain reachable.
- Duplication uses only one explicit approved model group, produces unique independent model IDs, leaves prompt sharing off and maps Weighted to one equal-weight stage. Jev keeps bounded Choice and priority fallback.
- Custom names, stable IDs, source binding, strategy, Jev settings and fallback chains survive one atomic Save; names never alter IAM. Custom routers can be deleted, including the final router, without removing preset definitions or reactivating defaults.
- Existing saved routes, viewer isolation, CSRF, CAS, audit rollback, exact source bindings, dual-ID IAM, health, usage and deny-only startup remain covered by existing public-boundary suites. Verify en/ko, light/dark and 390x844 without horizontal overflow.

## LXC 125 trusted deployment composition (#1202)

- Explicit empty destination and provider-reference lists start the factory, installed
  runtime, combined deployment and service in deny-only mode (#1207). Authenticated
  discovery and management share an empty catalog on an unpublished registry; UI and
  API remain reachable, with unchanged authentication and browser-origin controls.
- Either empty scope blocks an otherwise approved published route before provider
  dispatch. No placeholder models, approvals, status, reservations or usage are created.
- Empty health startup and polling perform no source reads and cancel/close cleanly.
  Missing fields, malformed nonempty entries, missing encrypted binding/Jev schema
  and excess inference privileges continue to reject startup.

- Validate explicit caller inventory, binding/provider references, source TTLs,
  migration digest and distinct loopback ports before listener startup.
- Compose actual PostgreSQL authorities and encrypted bindings; authenticated named
  sourceAlias text, stream and tool requests retain current IAM and real reservations.
- Management and inference receive the exact same runtime catalog; missing/expired
  approval, IAM drift, stale status and closed authority withhold invocation.
- The effective inference role cannot approve snapshots, mint status/billing evidence,
  modify credentials/Jev or erase usage, reservations, resolution pins or audit.
- Exact column UPDATE privileges are enforced on ordinary and partitioned tables;
  excess table/column UPDATE and effective database TEMP withhold startup. Neither
  inference nor approval writers can read unused assumed-role session hashes.
- Invalid direct installed listeners open no DB connection. The combined service
  requires explicit loopback host/port before bootstrap import and rejects returned
  legacy/custody override keys before runtime startup.
- Installed startup validates existing history without applying migrations. Invalid
  binding or management startup failure closes inference, collector and connection.
- Rollback closes only the new listeners, preserving the independent FreeLLMAPI
  listener, encrypted records, saved Jev and all durable accounting.
- Disposable verification does not authorize deployment or certify production source
  provenance, native login authentication, multi-connection MVCC or live providers.
- Infra records the exact manifest, native effective-role verification, reviewed ingress
  map and tested rollback from the [contract](../contracts/lxc125-gateway-deployment.md).

## Live gateway authorities (#1201)

- Exact approved principal identity and runtime entries survive unchanged; current
  policy/body/version drift, inactive identity, explicit model/provider Deny, missing
  approval, denial, future/expired approval and TTL withhold authority.
- Shared catalog retains named/source IAM, original source candidate health and exact
  provider/model/origin scope; drift cannot expose an eligible model.
- Health begins missing; only exact destination/policy and original fresh operational
  observations become healthy. Stale/future/missing/degraded/outage evidence withholds.
  Abort/close clears evidence and ignores late results without owning the DB connection.
- Independent settlement must be final, approved, provider-billed, fresh and exactly
  bound to the durable attempt/request/alias/candidate/providers. Estimates, unresolved
  liability, denial, drift and expiry never release liability.
- Failed mandatory audit withholds authority and rolls back pins. Identical settlement
  retries are idempotent; changed evidence and receipt/attempt reuse fail across durable
  unique pins. Expiry during audit also withholds authority.
- Concurrent identical settlement retries restart complete validation after invisible
  pin conflicts or serialization failure, with three attempts maximum; visible replay
  is denied and audited. Pre-attempt billing observations are rejected.
- In-transaction audit expiry rolls back allowed events/pins and records denial;
  post-commit expiry records delivery denial without rewriting history. Invalid audit
  principal references never reach storage; all construction errors expose the same
  sanitized authority error. Resolution JSONB must be an object.
- Evidence: `test/live-gateway-authorities.test.ts` and existing automatic-health,
  postgres-owned-gateway and durable-reservations suites. Actual writer provenance,
  native restricted-role acceptance and deployment composition remain #1202. See
  [contract](../contracts/live-gateway-authorities.md).

## Database-owned gateway composition (#1200)

- Explicit process mode selects the DB composition; alternate secret/Jev/legacy ports
  and conflicting custody environment configuration are rejected. Invalid structural
  config, including invalid Jev timeouts, never opens the DB. Missing/tampered binding data prevents listening and
  closes the owned connection.
- Only approved provider references resolve; disabled accounts and binding/Jev refs
  withhold. Startup does not write encrypted records or saved site Jev configuration.
- Fresh DB Jev reads observe endpoint changes, disabled/tokenless state and deletion.
  Old clients cannot decrypt a new endpoint's token; errors and cancellation withhold.
  Tampered Jev credential references never access other envelopes. Jev reads and
  writes erase resolver-owned wrapping buffers on success and failure.
- Existing sourceAlias IAM, exact destination health TTL, mandatory audit and durable
  reservations continue to apply. No operational authority or deployment readiness
  follows from synthetic tests. See [contract](../contracts/live-gateway-database-bindings.md).

## Named routing settings (#1195 / THE-215)

- Reading current settings before first selection returns deterministic independent approved default chains, or an explicit empty state, without revisions, publication changes, credentials or inference calls.
- Save requires both existing Write and Publish permissions before body access. Built-in sessions also enforce CSRF. Valid Save appends and selects once; stale tokens return 409 without orphan revisions. Invalid input and mandatory-audit failure preserve the previous selection.
- Different approved route aliases appear as distinct stable IDs on both discovery bases and execute different configured chains. Model Deny removes an alias from discovery and denies inference without upstream contact. Duplicate aliases fail closed.
- New source-bound IDs need no separate registry entry but require actual-caller IAM on both IDs. Exact source account/destination approvals and source health apply to Jev and every fallback stage. Self references, chains, cycles, collisions, missing sources and source revocation fail closed. A synthetic HTTP Save creates and edits an ID that the already running gateway immediately discovers and executes without a restart.
- The management Models catalog can bind the shared runtime catalog, applies fresh role policy and releases only public model metadata. Model access alone grants no private configuration access.
- Explicit legacy composition keeps disjoint existing model IDs and their established execution behavior alongside owned aliases. Alias collisions never shadow an existing chain. Existing installations do not infer this composition from saved settings.
- Configured Jev Choice sees eligible metadata and bounded consent-aware state. Missing or failing configured loaders use priority fallback by default and never call the old endpoint or resolve its credential. Existing research gates remain enforced.
- Evidence: routing-settings-defaults, routing-settings-client, owned-configuration, builtin-management-dashboard-api, postgres-owned-gateway and owned-jev-gateway tests. The settings UI uses the existing IAMRouter design system under owner direction. Structured Jev/Custom controls, editable presets, named IDs and authorized Models links are covered by UI tests and [synthetic browser verification](verification/1195/README.md).

## Staged independently signed credential admission (#1165)

- Dummy signed request/context succeeds only after durable one-use commit;
  replay across instances/concurrent delivery permits one protected callback.
- Missing/invalid signature/profile, complete binding mismatch, expiry,
  missing durable storage, uncertain commit and cancellation deny before
  credential/provider access. Downstream failure does not refund consumption.
- This inactive library and optional SQL are not installed runtime authority.
  Item346 issuer approval, Backend composition, real custody and native database
  acceptance remain pending. See [contract](../contracts/signed-credential-admission.md).

## Custodied management-only executable (#1162)

- Separate opt-in startup rejects missing/malformed protected config, unsafe dummy input, unavailable DDL custody, busy lifecycle lease, incorrect actual custody/reader target, unsupported major and missing/changed019 structure before readiness.
- Full001–019 disposable PostgreSQL17 with narrow reader and explicitly approved target-function capability starts only under retained locks/lease. ALTER/inheritance DDL blocks while mandatory audit INSERT remains possible. Existing real socket login/IAM/session controls apply; lock-session loss withdraws sockets, restart rejects old cookies and history/audit survive.
- Disposable dump/restore into a separate DB preserves history/credentials/audit and rejects the stale OID binding. This is not cross-image or actual-target restore acceptance. Distinct recovery image/source/build/factory/config appointment and all real VM122/grant/first-human/TLS/service/custody approvals remain held; existing defaults do not change.

## Single-host offline supervision (#1150)

- #1152: reject missing/malformed/noncanonical/overlong HTTPS management origins before admission; propagate the exact approved value into the admitted container and built-in environment factory. Exercise certificate-verified synthetic HTTPS bootstrap and wrong-Host denial through the supervised path, then retain lock-loss withdrawal, independent fencing and blocked cleanup checks. No synthetic result authorizes production TLS, deployment, SSO, writers or provider calls.

- Real synthetic CLI deploy/migrate/rollback processes must share the durable target gate and dedicated DB lock. Terminate the lock backend while serving: withdraw readiness, stop the exact pinned/labeled workload and prove its unique role/sessions fenced before replacement. Busy entrants, lost ownership, malformed/stale state and failed cleanup must deny.
- Prove delegated UID denial for daemon/configuration/state and DB capability denials for history/DDL/role bypass. Raw privileged launch remains outside that delegated threat model; an application flag is insufficient. Explicit019 rollback and canonical no-op migration preserve complete history and correlated audit. Keep production/multi-host blocked pending named supervisor/DB authority, fresh release pins and independent acceptance. See [contract](../contracts/offline-supervision.md) and [plan](plans/1150-offline-supervision.md).

## Offline private launch preflight (#1146)

- #1148: the actual launch connection under a restricted role passes with only the specified one-column SELECT grants on all ten owned/protected tables and separate history version/checksum grants; missing any required grant denies before start. Existing history/schema checks and019 rollback remain unchanged. Native PostgreSQL must show matching AccessShareLock coverage/lifetime and conflicting-DDL blocking during validation, denied non-granted payload columns, residual column/count visibility, and successful DDL after validation commits. History DML is not serialized by these locks.
- Deployment acceptance additionally requires a shared database fence across preflight/service lifetime, every migration step and maintenance path, denial while busy, and verified process/lock-loss recovery before release. Application preflight does not enforce that fence. Direct raw launch is unsupported; packaging/admission enforcement and the production grant/role approval owner remain unresolved. Cooperative advisory-lock tests alone do not satisfy deployment acceptance; see the [contract](../contracts/offline-private-launch.md).

- An018 bundle on019 history denies before launch; complete019 rollback composition passes while preserving schema/history/correlated audit and allowing deliberately uncorrelated new audit.
- Missing/wrong image or bundle evidence, missing/incomplete/newer/changed history and load/connection/query/transaction/preflight process failures deny. Runtime process failures report failure without retry/fallback. The actual in-image sequence hands the validated connection to the raw launcher and starts only after preflight.
- Operator/Infra must separately execute the [isolated acceptance contract](../contracts/offline-private-launch.md), retaining exact identities, listener absence and row comparisons. Synthetic tests do not approve Docker artifacts, production bootstrap or deployment. Historical raw artifacts and all prior holds remain.

## Offline NVIDIA GLM request preview (#1140)

Synthetic cases require the exact dotted API model, fixed HTTPS origin, explicit nonstream mode and bounded plain history/token output. Supported sampling fields retain their values; aliases, routing overrides, richer modalities, reasoning controls, accessors and exceeded bounds reject. Returned requests are detached and frozen. Separate reviewed proposal checks reject unknown region/model labels, stale original observations and unapproved source identity; absent account/served-model attestation remains an explicitly unrepresented blocker. No synthetic pass constitutes production readiness. See [contract](../contracts/nvidia-glm-offline.md).

## Unified built-in management dashboard (#1135 / THE-183)

- With a valid built-in session, usage, audit, model detail and routing read return the caller's data only under the existing IAM actions; explicit Deny wins and signing in grants nothing. Unauthenticated requests return `401` with no domain read or decision row.
- New POSTs without or with a wrong `X-CSRF-Token`, cross-site Fetch Metadata, query strings outside usage/audit, oversize queries or bodies, and noncanonical model-detail segments are denied at the socket or handler.
- Each domain request appends the admission row and its dedicated decision row with one request ID; `synchronous_commit=off` or audit failure returns `503` and releases no data. `credentialRef` never appears in routing responses.
- Without writer ports the write routes return `404` and `capabilities` report `false`; with them, token issue/revoke and routing create/publish succeed under `iam:Manage`/routing grants, with `409` on a stale publication.
- The browser assets stay at the three static paths, under 1 MiB, with no `innerHTML`, inline styles, inline handlers or external URLs. Fake-DOM tests prove per-card `403`/`503`, global `401` reset, honest not-available states, SVG-geometry-only provider bars and the one-time token clearing on view change. Issuance responses that arrive (or finish decoding) after a view change, `pagehide` clearing or sign-out never reveal the token. The served browser script exports usage and audit CSV through the real session handler.
- The native Chrome regression signs in and verifies the six-section dashboard with zero CSP violations, console errors and page exceptions. Exact runtime and writer grants on native PostgreSQL and the reverse-proxy allowlist delta remain operator acceptance steps.

See [plan](plans/1135-unified-management-dashboard.md) and [contract](../contracts/builtin-management-auth.md).

## Deduplicated Overview with one usage hero (#1194)

- Both the built-in console and the shadcn workspace render Overview as: a 4-KPI strip (active providers, 24h requests, free quota remaining, routing and Jev Choice) with numbers and pills only; one token-usage and free-quota hero card with an `All usage` / `Free only` toggle and an integrated quota-limited provider list filtered by `All` / `Near limit ≥80%` / `Exhausted · cooldown`; and two pulse cards (active routes and fallback chains; recent quota alerts and failed requests). Token usage is rendered once.
- `GET /management/v1/overview` adds `kpis.window24h` from the same IAM-scoped, 2,000-record bounded read. Self scope counts only `principal_id = actor.id`. `truncated` reports when the bound ends inside the window.
- Self-scoped members never trigger a provider-account read, never see per-provider quota rows or other principals' identifiers, and keep their configured request quota and budget in the 24h KPI. The routes card always states `Publication ≠ activation`.
- Fake-DOM and SSR tests prove zero inline `style` attributes, no inline scripts, class-only SVG bars, neutral light/dark tokens, and full `en`/`ko` key parity for `overview.v2.*`.
- Near-limit filters and alerts use 80% used even when the legacy server status reports warning at 75%. Exhausted and cooldown states retain precedence.
- A failed published-revision read shows unavailable in the routing KPI and routes pulse; it never remains loading after the request settles.
- Entering Overview from Models lazily reads publication for routing readers without write permission; unavailable routing capability issues no routing request and settles to unavailable. Repeated navigation does not duplicate in-flight reads.
- After routing Save, Overview reloads the saved revision's routes, hides stale routes while pending, and shows unavailable on a failed read with Refresh recovery; a new revision is never paired with the previous route list.
- Superseded publication, settings, and revision reads cannot overwrite newer routing state after Refresh or Save, for either success or failure responses. Session resets still reject old responses. See [plan](plans/1198-routing-read-sequence-guard.md) and deterministic fake-DOM race cases.
- Usage charts stay within their SVG track under extreme skew; all positive providers and folded others remain represented in the legend even if no drawable width remains.

See [plan](plans/1194-overview-single-usage-hero.md).

## Private built-in management authentication (#1128 / THE-170)

- On disposable native PostgreSQL, prove runtime startup and cross-connection committed audit with only audit INSERT on appended columns, SELECT(event_id), sequence/schema USAGE and required credential/identity reads. Prove SQLSTATE 42501 for credential INSERT/UPDATE/DELETE/TRUNCATE, audit UPDATE/DELETE/TRUNCATE and audit payload/table-wide SELECT. Removing SELECT(event_id) must fail the append without a committed row. The startup probe must not require audit payload SELECT.

- Require the native browser's exact API Fetch Metadata token `Sec-Fetch-Dest: empty`; deny absent/blank/combined/wrong values and raw duplicates. Where native Chromium/OpenSSL are available, explicitly run the disposable loopback TLS browser regression for bootstrap, login, session and logout using unchanged browser assets and synthetic isolated accounts. Do not infer real private-ingress or native PostgreSQL acceptance from that fixture.

- With no issuer or Keycloak configured/running, the separate private launcher selects built-in; invalid mode fails before startup. Explicit OIDC selects the existing **Bearer API**, never built-in fallback. Existing public/proxy and standalone SSO startup regressions pass unchanged.
- In an isolated migrated store, enroll only an existing active synthetic human; reject service, inactive, missing and duplicate enrollment. Required audit failure leaves no credential. No default credentials or signup endpoint exists.
- Verify versioned salted scrypt, exact password bytes, bounded inputs/work/concurrency, unknown/wrong-password denial, bounded account/global throttling and recovery. No password, hash, raw cookie, CSRF or private payload appears in audit/errors.
- Through HTTP, verify fixed configured authority, provenance, CSRF, one-use bootstrap, fresh session rotation, logout, idle/absolute expiry, restart invalidation, capacity, credential change and principal disablement. Wrong/null/cross-origin provenance and noncanonical socket targets deny without reaching private authority.
- Without re-login, change model/provider IAM and add explicit Deny; the next catalog read must reflect it. Missing/inconsistent policy snapshots and required durable audit failures return safe unavailability. Logout audit failure still destroys local authority.
- Verify migration-before-startup and no runtime DDL/enrollment; close connection/listener on startup failure. Rollback stops the separate process and invalidates sessions while preserving credentials/audit. Synthetic socket tests do not establish actual private HTTPS browser readiness.

See [contract](../contracts/builtin-management-auth.md) and [plan](plans/1128-builtin-management-auth.md). No real provisioning, secrets, exposure, provider call, deployment, cutover or merge is included.

## Offline ElectronHub WAV and public PCM16 utility (#1094 / THE-105)

Verify three exact native speech bodies with explicit WAV/voice and no invented output rate/channel fields. Through public utility/codec boundaries test complete RIFF/chunk order/duplicate/padding/fmt/alignment/rate/channel/overflow bounds, canonical byte preservation, UTF8 versus UTF16/input-wire/response-encoded-projection caps, unsupported formats/default aliases, immutable/forged contexts and zero contact. Preserve all16 audio/all68 credential rows and Cloudflare4/5/6 gaps. Mathematical byte-format evidence establishes no quality, current provider validity, monetary usage, IAM/approval/health/audit/accounting/cancellation or full runtime parity; see [contract](../contracts/electronhub-wav-speech.md). Supplied-view extent comes from intrinsic typed-array slots, and size limits are enforced before copying, without invoking caller getters; shadowed, subclass, proxy, shared and detached inputs are tested. The projection budget is preflighted before base64 materialization.

## Offline Mistral/Typhoon WAV facets (#1090 / THE-103)

Verify six exact native entities with actual offline FormData parseback and original binary bytes: Mistral file/model/optional caller language-temperature versus Typhoon file/model only. Deny incompatible intent, malformed WAV, injected filename/boundary/MIME, whole-entity/file/metadata overflows, forged contexts and malformed/duplicate/partial native responses; observe unknown usage without cost estimates. Preserve all15 transcription source rows and68 inactive credential namespaces, explicitly leaving Cloudflare35/36/37 unsupported. This is no runtime IAM, health, approval, audit/accounting, cancellation, provider validity or full transcription acceptance; see [contract](../contracts/mistral-typhoon-wav-transcription.md).

## Offline JamAI source text and mock format (#1088 / THE-102)

Verify four exact source models/NULL key scopes and all68 inactive credential rows without resolving credentials. Test source history/stop serialization, complete wire and UTF8/JSON/duplicate/model/choice/finish/usage bounds, context forgery and zero fetch. Invoke the isolated source-format function ONLY with generated disposable mocks; test component isolation, controls/separators/byte caps and failure diagnostics without printing values. Public captures contain header names only. No runtime IAM, approval, health, accounting, cancellation or provider validity is certified; see [contract](../contracts/freellmapi-jamai-text-format.md).

## Inactive Gemini 3.5 proposal (#1046 / THE-63)

Synthetic offline cases verify fixed explicit model/origin, plain system/history conversion, supported thinking levels and rejection of sampling, final model turns, aliases and unsupported controls. No preview grants runtime authority or proves token count, whole-cost bounds, effective version or live response compatibility. Historical inventory remains unchanged/inactive; THE60/THE61 and full parity gaps remain open. See [contract](../contracts/gemini35-offline-candidate.md).

## Non-routable Cloudflare source chat (#1096 / THE-106)

Verify all 18 exact native wire proposals and supported block concatenation while all 41 cross-modal model rows, 68 credential identities and ZERO Cloudflare credential rows remain explicit. Target must contain UNKNOWN account/routable:false/public template/header names only, never a concrete path/account/token or admitted endpoint. Deny caller overrides, richer intent, source leading reasoning, malformed model/choice/finish/UTF8/decoded duplicate JSON/usage/byte bounds, forged contexts and any contact. Source NULL/empty/column-absent semantics stay distinct. These observations establish no real account, IAM/approval/health/quota/audit/accounting/cancellation, model validity or full parity; see [contract](../contracts/cloudflare-nonroutable-chat.md).
## Zhipu explicit console proposals (#1098 / THE-107)

Verify six exact model/console bodies with mandatory explicit console and no domestic default/key inference. Both fixed public targets must retain credential-console UNKNOWN/routable:false, and identical wire digests must not conflate distinct console fingerprints. Deny key/host/route overrides, richer/vision/partial history, unsafe byte/Unicode/model/finish/usage/duplicate responses and any contact or error-driven console switch. Preserve all three source model scopes, ambiguous credential55 relationship and 68 inactive identities. This extends the source-specific proposal facet beyond1054's existing domestic example, not actual admission/health/region/IAM/accounting/cancellation or full runtime parity; see [contract](../contracts/zhipu-console-text.md).

Rime's offline `source-rime-wav-speech-v1` facet serializes both static model proposals with explicit native speaker/English/WAV intent. It rejects default/alias voice remapping, incompatible intent and byte/unit bounds; validates supplied finalized PCM16 WAV and preserves original bytes under complete response/encoded/projection caps. ZERO catalog rows, credential-row-38 relationship UNKNOWN, all68 inactive identities and absent runtime authority remain explicit. See [contract](../contracts/rime-wav-speech.md); not full Rime/STT/runtime parity or provider quality/validity proof.

## Offline Puter driver proposals (#1092 / THE-104)

Verify all41 static wire bodies while source catalog remains empty and68 credential rows stay inactive. Test full history/stop intent and wire bounds, unsupported modes, root/result ambiguity, fallback substitution, mixed content, missing finish/usage versus zero, malformed UTF8/duplicate/depth/node/capture-context and zero transport. This is no authenticated catalog, key assignment, IAM/approval/health/quota, invoker/audit/accounting/cancellation or provider validity certification; see [contract](../contracts/puter-driver-text.md).

## Installed owned gateway acceptance (#1037 / THE-53)

The supported gateway executable accepts explicit IAMROUTER_ROUTING_MODE=owned and a separate createOwnedGatewayPorts factory using the reviewed versioned approval/health, binding-key, secret and settlement interfaces. Legacy remains the default; invalid modes/bootstrap fail startup and missing/invalid/stale request evidence fails closed without legacy fallback. Both compatible chat bases retain full model/transport/final-provider IAM, Default Deny, real reservations, durable audit/accounting and no uncertain replay. Production-only local artifact verification uses installed disposable PostgreSQL, synthetic loopback providers, authenticated success, denial/evidence failure and clean shutdown; this does not certify production provisioning, container/platform digests, live providers, all client cases or complete OpenRouter compatibility. See [plan](plans/1037-installed-owned-gateway.md), [service guide](guides/service.md#explicit-owned-routing) and [contract](../contracts/gateway-service.md).


## Bounded authenticated owned text streams (#1023 / THE-36)

- Real loopback HTTP on both bases delivers approved text SSE through current IAM, persisted publication, health, real reservations and existing adapters. A nonstream-only approval cannot admit a stream.
- Verify model/transport/final-provider Default and explicit Deny before secrets/contact; singleton OpenRouter provider bounds and one managed usage identity per attempt. Proven unbilled pre-contact timeout may select another admitted slot; response-started/malformed failure never does.
- Cancel before intent and after delivered data; abort provider consumption, reject late completion, retain unknown usage and liability. Missing token usage never becomes zero.
- Fail usage handoff, outcome audit or active completion after deltas: no final usage or DONE, sanitized error and no replay. Revoke credentials/publication/runtime/health during a stream: retain known usage but withhold terminal success.
- Tools/function streams and operational/live acceptance remain THE-20 follow-up. Embedded, installed PostgreSQL, hosted and independent-review evidence remain separate. See [plan](plans/1023-owned-text-stream.md) and [contract](../contracts/owned-runtime-gateway.md).

## Bounded authenticated owned nonstream gateway (#1021 / THE-33)

- Real loopback HTTP and pinned OpenAI SDK calls on both bases use actual persisted publication, issued proxy credentials/current IAM, approved runtime/health evidence, exact adapter destinations and durable aggregate admission/intent/handoff. Model list/detail/count/user shapes remain authorized and no-store with zero reservations even when actual quota is exhausted. Unsupported streams/tools/images/richer controls and caller authority fail before admission/contact.
- Current or revoked credentials, model/transport/final-provider implicit/explicit Deny, missing/unknown/mismatched/expired/future authority, wrong origins/models, missing output bounds, failed health/configuration and delayed-secret revocation cannot create provider contact. Opaque references, immutable bounded request/key capture and existing request identity cannot grant replay. Actual issued `-`/`_` credential IDs and exact Unicode principal references remain unchanged.
- Competing HTTP admissions hold the complete candidate liability set. Exact request/managed/N slots survive ordering and shared OpenRouter credentials; its upstream body contains one verified provider slug. Proven unbilled pre-contact timeout alone may permit another admitted slot. Uncertain network/response-started failure and client cancellation retain unknown usage/liability and never retry a late response. Observed safe status/retry hints retain both-base error conventions without body/credential leakage.
- Admission/intent failure prevents even provider secret resolution. Handoff/outcome-audit/completion failure withholds success. Successful completion requires current owner/lease/policy and a committed successful record, with time refreshed after ledger reads; expiry/revocation cannot turn cleanup into200. Already-started accounting/recovery/authoritative settlement remains possible and started liability is never released by TTL.
- Run embedded and separately installed PostgreSQL cases, then Node22 full check and fresh hosted/independent gates. Attribute author/installed/hosted/reviewer evidence separately and retain all RED/failed setup runs. This first profile is not full THE-20 tool/stream, operational/live-provider or complete OpenRouter acceptance. See [contract](../contracts/owned-runtime-gateway.md), [plan](plans/1021-authenticated-owned-text.md), `test/postgres-owned-gateway.test.ts`, `test/owned-gateway-dispatch.test.ts` and reservation/core regression suites.

## Automatic health evidence (#1019)

Verify missing/insufficient/stale passive samples, explicit ratio and capacity, immutable registry/policy/event capture, future/out-of-order/duplicate rejection and strict content-free records. Status-only and combined modes must enforce required sources without renewing cached timestamps; malformed/failing readers, timeout and cancellation invalidate evidence, cap backoff and fence late completions without overlapping an uncooperative reader. Exercise automatic polling, duplicate-loop refusal, closure and clock rollback. These local library tests do not establish installed provider health, gateway wiring, IAM, capability, budget or operational acceptance. See [contract](../contracts/automatic-routing-health.md) and [plan](plans/1019-automatic-health.md).

## Durable reservation admission and recovery (#1016)

- Public reservation boundaries reject missing/stale policies or liability attestations, complete-set budget excess, model/transport/final-provider Default or explicit Deny, identity conflicts and duplicate execution. Identical request replay returns state without another execution token.
- Concurrent requests compete atomically for the same request allowance and monetary exposure. Independent installed PostgreSQL pools must admit exactly one of sixteen requests when only one liability fits; distinguish this opt-in installed test from embedded PGlite tests.
- Disk restart recovers durable attempt intent, expiry fences old execution, and uncertain exposure survives a new UTC window. Only never-entered slots release automatically; request quota is never refunded. No automatic inference replay or TTL write-off.
- Existing immutable usage and control audit commit together; required failure rolls back both. Duplicate handoff/settlement is idempotent, conflicting evidence preserves the original, missing/partial usage remains unknown, fallback requires explicit retryable-before-response evidence and possible duplicate costs are retained.
- Authoritative settlement may establish zero, but missing evidence never does. Truthful liability above the attested ceiling blocks admission without clamping the recorded debit. No live providers, Jev, production caps, activation or deployment are part of verification. See [plan](plans/1016-durable-reservations.md).

## Owned-configuration API and persistence (#641 / THE-17)

- Approved-registry discovery (#1026 / THE-40): `read` with `{ view: 'approved-registry' }` returns deterministic direct/OpenRouter registrations and verified model/final-provider choices, including empty arrays before first registration. Reference IDs only; no secret resolution, external discovery, provisioning or routing changes. Fresh IAM Default/explicit Deny and wrong action/resource reject before registry loading; expired/revoked signed sessions reject. Malformed/secret-bearing registry and required audit failure withhold all discovery data with fixed errors. Successful reads commit content/reference-free audit with registry version; stale discovered choices fail current write attestation. See [plan](plans/1026-approved-configuration-discovery.md) and the discovery cases in `test/owned-configuration.test.ts`.

- Verify authenticated admin create/read/import/publication, fresh IAM and inactive/revoked identity, implicit/explicit Deny and action/resource mismatch. Authorization must precede body access; neither admin status nor OpenRouter transport permission grants another right.
- Reject duplicate IDs/destinations, raw key fields, unsafe priorities, unknown strategy settings and unapproved host/reference/model/final-provider/slug mappings. Disabled/private research defaults and separate consent metadata cause no external calls.
- Concurrent stale publication and ABA fail without overwrite; revalidated rollback increments generation. Audit/database failures roll back writes and pointer updates with fixed private errors. Caller mutation across awaits cannot change the authorized operation.
- Explicit legacy import preserves existing catalog/discovery/policy snapshots and publication, captures source/version provenance, and rejects stale/unsupported/ambiguous conversion. Additive migration preserves historical checksums/data; operational rollback retains history.
- `test/owned-configuration.test.ts` provides public service/Fetch fixture acceptance; it does not certify UI, installed PostgreSQL, live providers, reservations or production gateway activation. See [plan](plans/641-owned-route-configuration.md) and [contract](contracts/owned-route-configuration.md).

## Opt-in owned provider routing (#7 / THE-10)

The new core chooses lower administrator priority then stable ID, excludes denied/inactive/capability/health/quota-ineligible destinations before reservation or strategy, and requires both OpenRouter transport and final-provider permission. Reservation failure, required audit/usage failure, or upstream response start blocks unsafe execution/replay. OpenRouter uses one verified provider slug per attempt; direct-to-OpenRouter fallback has distinct attempt records. Disabled or production-gated Jev makes zero calls; malformed, uncertain, invalid or timed-out research answers use deterministic fallback. Prompt sharing is explicit and separate. These are fixture-based core cases, not gateway, durable reservation or production readiness certification. See [contract](contracts/owned-provider-routing.md) and [plan](plans/7-owned-provider-routing.md).

## Reviewed model response marker removal (#543)

- Independently verify v4 provenance, exactly seven complete optional type/format shapes without nullable:true, and the complete previous v3 digest after restoring those markers. Current structure matching v2 must not allow stale v2/v3 pins.
- Retain detection of marker restoration/changed literals/null-type removal, malformed/rehashed invalid maps, annotations/extensions, stale-before-fetch, simultaneous drift and content-free/no-write CLI failures.
- Verify captured source equality for the other five selections and byte-identical other pins; refresh only paired model-response version/provenance/validator. Run all six offline/live comparisons and the full gate.
- No runtime metadata/API/IAM/audit/usage/dependency/storage change or full compatibility certification follows. Full #116 and Jev #7 remain open. See [plan](plans/543-model-response-drift.md) and [contract](../contracts/model-response-schema.md#reviewed-version4-checkpoint-543).

## Both-base nonstream fingerprint parity (#542)

- Reproduce actual official SDK /v1 text and two-request function/result validation failures before production changes. Require null for unknown fingerprints on both bases, preserving exact reported string/null values, history correlation and separate per-attempt usage.
- Verify ordinary/refusal/filter outputs, frozen originals and opaque values; preserve service tiers, complete numeric usage/categories and incomplete usage omission. Native Anthropic/Gemini keep their existing explicit unknown-null mapping.
- Unknown and supplied metadata cannot bypass implicit/explicit Deny, limits, required ledger/outcome audit or malformed-native private possibly-billed failures. No metadata enters operational records.
- This changes legacy field presence only for normalized nonstream completions; error formats, streams, source pins, dependencies and storage remain unchanged. Full #116 and Jev #7 remain open. See [plan](plans/542-legacy-fingerprints.md) and [contract](../contracts/compatible-completion-fingerprints.md#both-base-unknown-fingerprint-projection-542).

## Legacy compatible numeric usage (#540)

- Reproduce the actual AI SDK /v1 sparse-Google parse error and require successful text output after correction. Both bases omit incomplete usage; SDK zero defaults remain separate from partial/null ledger totals.
- Raw managed/delegated and native cases preserve missing/partial/invalid classifications and exact known counters, complete/zero/independent totals, admitted token details, frozen inputs and text/refusal/function response metadata.
- Actual OpenAI/OpenRouter SDK sockets accept absent sparse usage when other required metadata is supplied. Legacy fingerprint omission remains a separate limitation; opaque responses, error formats and streams keep their existing contracts.
- Both-base auth/implicit/model/provider Deny, limits and required ledger/outcome audit failures cannot be bypassed by response projection. No invented totals/costs, dependency/pin/schema changes or full #116 certification. Jev #7 remains open. See [plan](plans/540-legacy-usage.md) and [contract](../contracts/compatible-completion-usage.md#both-base-numeric-usage-omission-540).

## OpenRouter AI SDK client conformance (#538)

- Actual provider 3.1.0/AI SDK 7.0.153 sockets cover both bases and delegated OpenRouter/managed OpenAI/Anthropic/Gemini for complete-counter nonstream text, streamed text and correlated client function/result continuation.
- Reproduce named tool-result rejection before the production fix. Verify exact matching, multi-call out-of-order results, own single capture, immutable normalized output and private pre-route rejection of mismatched/nonstring names; retain all existing orphan/duplicate/missing-result gates.
- Test proxy authentication, implicit/model/provider Deny, limits, selection/persistence failure, fresh continuation Deny and audited abort. Preflight denial grants no tool execution or provider credential access. Persistence failures emit errors and no actual final usage/DONE even if the SDK synthesizes a finish-step.
- Missing/partial counters stay unknown in the ledger despite SDK zero defaults or sparse legacy-schema rejection. No accounting, endpoint, source-pin or authority expansion. Full #116 and Jev #7 remain open. See [plan](plans/538-ai-sdk-workflows.md), [contract](../contracts/ai-sdk-client-workflows.md) and [reproduction](ai-sdk-conformance.md).

## Reported Anthropic response tiers (#536)

- Raw HTTP and actual OpenAI/OpenRouter SDK sockets cover both bases and nonstream/text/refusal/function responses, preserving exact standard/priority/batch/future/empty strings, explicit null and omission from controlled native JSON/SSE.
- Stream initial/update/final reports obey latest-supplied precedence: absent reports retain state and null replaces it. Never emit tiers in content deltas; required audit/usage failure and cancellation withhold pending final metadata and terminal success.
- Malformed selected tier values fail privately before/after output, preserve failed possibly-billed accounting and never leak upstream payloads. Auth/implicit/model/provider Deny, limits and selection failure still prevent secret/upstream access.
- Tier-only native usage retains metadata while the ledger reports missing counters. Shared text/function SSE encoding preserves tier-only final frames for absent/incomplete counts without adding usage. Existing cache accounting, request tiers and provider subsets remain green.
- Do not infer prices, SLA, capacity or served tiers from request preferences. No live inference, pin/dependency/migration/event/ledger changes or full #116 certification. Jev #7 remains open. See [plan](plans/536-anthropic-served-tiers.md) and [contract](../contracts/service-tier-requests.md#reported-anthropic-response-tiers-536).

## Direct Anthropic request tiers (#534)

- Raw HTTP/internal invoker and actual OpenAI/OpenRouter SDK sockets cover auto/default/null/omission across both bases and nonstream/text/refusal/function streaming, with controlled native JSON/SSE. Verify exact auto/standard_only output, approved model and output cap, and no inserted speed/region fields.
- Preserve primitive capture before credentials and mutation safety; test unsupported/native public literals and private getters, auth/implicit/model/provider Deny, limits, selection/audit/usage failure, missing usage, opened failure and audited stream cancellation.
- Other Anthropic recognized tiers reject before secrets, and prior OpenAI/delegated/Gemini subsets remain green. Request tiers must not appear as fabricated served metadata or operational data; preserve explicit unknown usage and possible billing.
- No pin/dependency/migration/event/accounting changes or live capacity/price/capability certification. Native served-tier projection is covered separately in #536 above; full #116 remains open. See [plan](plans/534-anthropic-service-tiers.md) and [contract](../contracts/service-tier-requests.md#direct-anthropic-capacity-mapping-534).

## Delegated root12h cache options (#532)

- Preserve exact explicit root12h on both bases for delegated nonstream/text/refusal/function streams, including independent30m text boundaries, approved provider scope and both actual SDK transports.
- Verify pre-credential root/mode/TTL capture, mutation isolation, auth/implicit/model/provider Deny, limits, selection/audit/usage failure, missing usage and possible-billing failures. Existing malformed input, null/omission,30m and cancellation regressions remain green.
- A red probe must show that accepting shared12h without a native guard would wrongly admit managed OpenAI; the final common transport must reject OpenAI/Anthropic/Gemini root12h before secrets/upstream across nonstream/text/function streams. Retain safe unsupported outcomes and existing permitted native defaults.
- Keep API-specific official source differences and SDK extension semantics explicit; no live cache/billing/retention or complete #116 claim. Source pins and dependency/migration/event/accounting schemas are unchanged. See [plan](plans/532-delegated-cache-ttl.md) and [contract](../contracts/prompt-cache-options.md#delegated-request-ttl12h-532).

## Text breakpoint TTL (#530)

- Raw/internal tests retain 30m/12h and mixed boundary lifetimes across five history roles, exact text/order/empty blocks, both bases/routes and nonstream/text/refusal/function streaming. Omission/null/undefined adds no TTL or root default; root options remain independent.
- Verify own-TTL single capture before credential mutation, private getter/value/prototype rejection, auth/implicit/model/provider Deny, limits, selection/audit/usage failures, missing usage and possible-billing accounting. Native Anthropic/Gemini still reject marked histories before secrets/upstream calls with the established safe unsupported response.
- Installed OpenAI SDK sockets preserve TTL. Installed OpenRouter1.4.18 sockets explicitly verify its serializer drops TTL; this measured client limitation remains a compatibility gate, not a server capability claim. No operational content leakage or synthetic echoes, source-pin changes or live inference. See [plan](plans/530-breakpoint-ttl.md) and [contract](../contracts/prompt-cache-breakpoints.md#optional-text-breakpoint-ttl-530).

## User model source conformance (#528)

- Independent fixtures verify all four raw query objects, exact bearer declaration, identities and the selected list-root/array/item chain. Detect valid security removal/change as drift and reject missing/malformed explicit security privately without inheriting document security.
- Parameter structure, selected definitions and response-reference changes fail; editorial annotations, unrelated references and unselected metadata do not widen the selection. Reject corrupt/stale/noncanonical pins and malformed selected source with content-free errors.
- Offline output contains six integrity results. Controlled live fixtures use exactly one fixed-host credential-free fetch, cover sixth-only/shared/all-six drift, reject invalid sixth pins before fetch, suppress partial output for invalid sixth source and preserve all pin bytes. The five prior pins remain unchanged by this issue.
- Runtime IAM/audit/usage/secrets/limits, supported query subset and SDK metadata provisioning constraints retain their contracts; this structural guard does not certify all account preferences or full compatibility. See [plan](plans/528-user-model-schema.md) and [contract](../contracts/user-model-schema.md).

## Reviewed official source drift (#526)

- Independently assert optional breakpoint TTL:string|null, retained required mode, offset integer/null without nullable:false and all seven restored response nullable:true markers with retained explicit types.
- Reconstruct complete previous request32/query4/response2 digests and preserve earlier historical digest checks. Old versions reject even with correct rehashed projections.
- Controlled CLI probes detect each reviewed structural delta, reject stale pins before download, preserve safe diagnostics/no-write behavior and retain all five results. Fresh live comparison and full offline/local gates must pass; runtime support and a separate user-operation source guard remain open. See [plan](plans/526-reviewed-source-drift.md).

## Proxy user model collection (#524)

- Raw and installed OpenRouter SDK sockets cover both route kinds, text/default/all/any output matching, supported sorting, paging and fixed user-path continuation with fresh IAM and mandatory private audit.
- The SDK's explicit bearer identifies the principal; different callers see different authorized aliases, and a query cannot select another principal. Invalid/auth/catalog/hidden-metadata/audit failures stay private and no-store before protected ports.
- Capture rows/count/continuation before audit; retain existing sanitized models-listed history. Preserve regular/count/singular lookup and legacy OpenAI reads; reserve compatible user collection IDs and reject encoded alternate retrieval spellings.
- Actual SDK all-output discovery with a basic row still fails its rich-model response validation; document this measured metadata provisioning gap and the separate upstream preference/privacy/region/source-conformance limits. See [plan](plans/524-user-model-discovery.md) and [contract](../contracts/user-model-discovery.md).

## OpenAI SDK model retrieval (#522)

- Actual OpenAI7.23.0 sockets retrieve bare exact rich/basic listing rows on both bases and route kinds, including single-parameter slash/variant/Unicode IDs and fresh policy changes.
- Model/provider/implicit Deny and disabled/unpublished targets share private404 after required count0 audit; valid reads require count1. Full hidden-catalog validation, auth/query order, audit failures and mutation safety remain covered without inference/secret/limit/accounting access.
- Invalid encoding, length, decoded components or queries reject privately after authentication; unsupported methods remain404/no-store. Literal nested paths are not retrieval parameters. Preserve the compatible count route/reserved-ID restriction, OpenRouter's wrapped rich-only get and all five structural pins.
- Audit projection/history stay content-free; the Node cache boundary covers normal/error/fallback responses on the new paths. See [plan](plans/522-openai-model-retrieval.md) and [contract](../contracts/openai-model-retrieval.md).

## Private model discovery caching (#518)

- Both route kinds and both listing bases return no-store on full/filtered/paged/empty results; policy changes take effect on continuations and conditional request headers do not yield304 or skip audit.
- Recognized listing/count/single-model paths retain no-store on invalid queries, unsupported methods, missing/inactive/unavailable authentication, malformed hidden catalog and required-audit errors. Preserve fixed private errors, attribution and denied-port ordering.
- Actual Node sockets enforce no-store even for custom normal/fallback responses with conflicting public cache headers. Unrecognized neighbors and unrelated endpoint cache behavior remain unchanged. Installed OpenRouter/OpenAI SDKs decode responses and expose the expected HTTP headers.
- Header compliance and deletion of previously stored copies are outside the gateway guarantee. See [plan](plans/518-discovery-no-store.md) and [contract](../contracts/model-discovery-cache.md).

## Policy evaluation

- An active principal with no matching policy cannot invoke a model.
- A direct Deny overrides an Allow inherited through a role.
- Allows from multiple roles combine, while any matching Deny takes precedence.
- Inactive principals and revoked credentials are rejected regardless of policies.
- Administrators are evaluated against an explicit system policy.
- The policy simulator and live gateway reach the same decision for the same input.
- A directly attached policy and policies inherited through assigned roles contribute to one decision. A matching Deny from either source overrides every Allow.
- If an assigned role or attached policy cannot be resolved uniquely, authorization fails closed without using a partial Allow.
- A decision records the IDs and versions of resolved policies for later audit attribution; the decision result does not expose policy statements.
- A PostgreSQL identity reader loads a principal, direct policy attachments, assigned roles, and inherited versioned policies through one parameterized SQL statement. The attachment authenticator receives a complete snapshot and preserves direct Deny precedence over a role Allow.
- A missing principal yields no identity. An inactive principal is denied; malformed policy JSON, missing role or policy references, duplicate records, and database failure produce a safe unavailable result without granting a partial Allow. Extra stored JSONB properties never enter the returned snapshot.

## Gateway and credentials

- A trusted issuance call returns a new opaque proxy token once, persists only its digest and nonsecret principal/expiry metadata, and atomically records the actor and request ID in a credential event. Invalid identity or expiry input creates no credential.
- Malformed, unknown, wrong-secret, expired, and revoked tokens yield no authenticated identity. A revoked token stops working on the next verification. Repeated revocation leaves one revocation event.
- If credential storage or a required lifecycle audit write fails, issuance and revocation return a safe error and leave no unaudited credential change. The raw token never appears in database rows, lifecycle events, or errors.
- The credential verifier connects to the existing attachment authenticator so an issued token resolves its service principal and stops resolving after revocation. A trusted management boundary must check `iam:Manage` before exposing issuance or revocation.
- A trusted token-management coordinator evaluates the authenticated actor's resolved policies for `iam:Manage` on the token owner's `principal:<id>` before issuance or revocation. Default Deny, explicit Deny, an inactive actor, and missing actor attribution stop before mutation.
- Revocation derives the target principal from the stored credential owner. A credential owned by another principal cannot be revoked through a policy that grants management only for the caller's nominated target. Unknown credentials and owner-lookup failures do not call the revoke primitive.
- A required nonsecret decision audit succeeds before token mutation; its failure stops the mutation. The existing atomic credential lifecycle event records successful issue or revoke without the token body or digest. The coordinator remains internal until actor authentication and the HTTP management contract are implemented.
- A PostgreSQL model catalog reader supplies bounded published aliases and one active versioned route per alias through the existing gateway ports. It returns managed and delegated ordered candidates, accepts a managed route with all Jev settings absent after migration 006, rejects partial Jev settings and malformed or inconsistent snapshots without partial results, and returns no route for a disabled or unknown alias. The schema prevents a model from pointing at another alias's route. The reader strips unexpected stored fields and exposes no credential value. Publication writes and multi-route selection remain separate work.
- `GET /v1/models` lists only enabled published aliases with at least one model and final-provider IAM-allowed candidate, across managed and delegated routes. It returns the OpenAI list shape with alias IDs and no upstream identifiers, writes an attributed count event, and fails closed on catalog or required audit-write failure.
- The same proxy token can invoke an allowed delegated route and an allowed managed route without revealing either upstream credential.
- The OpenRouter adapter sends one registered model and only the supplied authorized provider slugs to the fixed endpoint; configuration, secret, HTTP, redirect, timeout, and malformed-response failures expose safe metadata. The delegated gateway filters model and final-provider IAM permissions, requires verified slug mappings, checks limits, and records selection and outcome audit before returning. Component tests include a socket request through the adapter; the concrete mapping store and deployment acceptance remain separate work.
- A socket-level request to the current managed text-chat boundary authenticates a proxy token, rejects unsupported fields before external calls, and returns a safe request ID with the direct adapter's completion. This is a component test with fake infrastructure ports, not a deployment acceptance test.
- A gateway request receives permissions from its authenticated principal's direct and role policy attachments. A direct Deny overrides an inherited Allow; revoked or inactive identities and unresolved attachments stop before route resolution. A missing or mismatched snapshot returns a safe service error. Only nonsecret credential and policy IDs/versions are available for later audit attribution.
- Identity-store and route-store failures return safe service errors and write nonsecret audit events; their exception messages do not appear in responses.
- A delegated route calls OpenRouter; a managed route calls the registered direct provider selected by IAMRouter. Audit and usage records identify the route kind and actual upstream.
- Given approved OpenAI, Anthropic, and Gemini direct routes, the managed-route rule selects a permitted destination using the configured order or price/latency/throughput preference and records why it was selected.
- A managed route without Jev selects the first IAM-eligible candidate in administrator order after the limit check, records an ordered decision, and calls no Jev or Jev secret port. Denied providers, limit failures, malformed Jev settings, and required audit failures cannot reach direct inference. Classified pre-response failures may fall back only to remaining authorized managed candidates with distinct attempt accounting.
- With Jev-assisted managed selection, the decision request contains only already eligible direct candidates; a denied or invented candidate ID cannot be invoked. A Jev failure or low-confidence choice follows the configured same-kind failure policy and is auditable.
- The Jev request excludes prompt text unless the route explicitly enables that disclosure; its credential and response body never enter operational logs or ordinary audit events.
- The Jev-managed invocation boundary checks IAM and limits before resolving its credential, writes a nonsecret start event before contacting Jev, and writes its decision before direct inference. A required audit failure before either external call prevents that call.
- When a direct provider may have processed a request but the outcome audit write fails, the result flags possible billing and does not replay the provider call automatically.
- A model Allow with a provider Deny cannot reach that provider in either mode. If another provider is allowed, it may serve the request; otherwise the request is denied before any upstream call.
- A delegated request sends only the principal's eligible providers in a server-generated OpenRouter `provider.only` restriction. Caller overrides and OpenRouter fallback models cannot widen the authorized model/provider pairs.
- If an eligible candidate fails, fallback can use another previously authorized candidate of the same route kind. It never silently moves between OpenRouter and direct-provider routes.
- If an eligible managed or owned candidate reports a retryable upstream failure (HTTP 429, 5xx, or network/timeout error) before any response content is delivered to the caller, the coordinator automatically fails over across the remaining authorized candidates and ordered stages without asking Jev again, respecting `maxAttempts` and the total deadline budget (owner approval `bb31ad4d`, #1178). Non-retryable client errors (400, 401, 403, 404, 422), post-content delivery failures, caller aborts, unclassified adapter errors, and failed audit or usage writes stop fallback immediately, except for the narrow verified direct-OpenAI pre-execution `model_not_found` HTTP 404 path (#1249 / THE-263) below. Possible duplicate billing is surfaced when a failed attempt may have incurred cost. It records every attempt, failure classification, and the final provider.
- When a Jev route's IAM-, modality-, capability-, health-, and runtime-filtered eligible candidate pool exceeds the Malkuth-2B 2–8 options (each <= 160 characters) or 1200 serialized wire-state characters / 384 head-token / 512 rendered-token bounds (#1249 / THE-263), IAMRouter deterministically shortlists the longest complete-candidate prefix in administrator order (`priority` ascending, `chatFallbackTier`, then stable ASCII ID ascending), records strictly validated bounded `shortlist` counts/reason without prompts, credentials, or unbounded IDs, and keeps the full eligible pool intact in local fallback order; legacy 255-option audit/trace readback remains supported. Automatic HTTP 404 failover occurs only for pinned `https://api.openai.com` direct-OpenAI calls (both non-streaming and pre-SSE streaming with zero emitted bytes) whose <=16 KiB UTF-8 JSON body has strictly unique object keys at every depth, no `usage` property, `error.type === 'invalid_request_error'`, and `error.code === 'model_not_found'` (under the documented operational nonbilling assumption rather than a vendor billing guarantee); duplicate keys, body-read errors/stalls, ambiguous 404s, and all non-OpenAI-direct origins (including NVIDIA NIM, Anthropic, Google Gemini, OpenRouter, and OpenAI-compatible gateways) preserve HTTP 404 and stop with `possiblyBilled: true`, except that the non-OpenAI `e23045` path may additionally retry exact non-usage/non-content canonical 404 shapes (`empty`, `Not Found`, `404 page not found`, `{\"detail\":\"Not Found\"}`, `{\"message\":\"Not Found\"}`, `{\"code\":404,\"message\":\"Not Found\"}`, `{\"error\":\"Not Found\"}`) while keeping `possiblyBilled: true` and `billingGuarantee: 'unverified'`.
- Failure-cause-aware cooldown and circuit-breaker state respects `Retry-After` on 429 and trips open after consecutive 5xx/timeout failures, skipping unhealthy candidates until cooldown expires and recovering through a single half-open probe or explicit administrator reset.
- Stage-level owned routing supports Priority (ordered), Weighted, Latency (measured EMA), and Jev Choice strategies strictly inside IAM-authorized eligible candidates, falling back cleanly to the configured ordered candidate when Jev is disabled, below threshold, timed out, or unavailable without leaking Jev credentials.
- Opt-in just-in-time encrypted PostgreSQL provider credential resolution (`createEncryptedProviderStore`) decrypts credentials only in memory behind explicit custody/wrapping-key configuration, clears decipher and wrapping-key buffers immediately, fails closed when custody is absent or tampered, and never leaks secrets in responses, routing traces, or audit logs.
- `POST /management/v1/routing/dry-run` evaluates the exact same pure routing planner used at live inference time without contacting upstream providers, returning stage ordering, candidate exclusions with reasons, Jev decision/fallback summary, and cooldown skips; structured non-secret per-attempt routing traces are available through the API alongside the v4 multi-stage route editor; the Playground page itself no longer contains a dry-run form or trace list (#1218). See [plan](plans/1178-phase1-routing-improvements.md).
- Direct invoker construction rejects duplicate and malformed registrations with a fixed nonsecret configuration error before external contact. Only known registration fields are copied; later array or object mutation cannot change an existing invoker. Valid OpenAI, Anthropic, and Gemini registrations retain their adapter behavior.
- Direct OpenAI, Anthropic, and Gemini adapters use their fixed official hosts, translate the supported text-chat request and response fields, report usage only when upstream counts are present, and classify 429, server errors, and timeouts without exposing upstream error bodies. Unsupported features are rejected before invocation.
- A policy Deny on any possible model, provider, or destination prevents an unreviewed fallback from reaching that destination. Unsupported routing overrides are rejected before any upstream call.
- A disabled route or unavailable registered credential fails closed; no silent switch to another route kind occurs.
- Unknown models, provider timeouts, provider 429/5xx responses, and redirects produce defined errors.
- Provider keys and user credentials do not appear in logs, audit events, or errors. Prompts and responses appear only in the protected content-audit store when enabled, never in operational logs or errors.
- After key rotation, old references are retired according to policy and the new calling path is verified.

## Usage and audit

- A PostgreSQL audit adapter appends gateway and managed/delegated route metadata events with request ID, occurrence time, and only allowlisted details. Attributed events retain nonsecret principal, credential, and policy-version identifiers; anonymous authentication failures have no invented identity.
- A PostgreSQL audit reader returns at most 100 nonsecret events for one bound principal, ordered by event ID. An opaque cursor continues the same principal's history without gaps when events share a timestamp. Malformed cursors, mixed-principal or anonymous rows, malformed details, and storage failures reject the whole page with a safe error; unexpected JSONB fields do not appear in results.
- `GET /v1/audit` accepts an omitted or explicit `principal_id`, bounded `limit`, and descending event-ID `cursor`. Both self and specified-principal reads require `audit:Read` on the target `principal:<id>`. Default or explicit Deny stops before storage. Malformed queries and storage pages produce no partial data; successful, denied, and unavailable reads create attributed nonsecret events. Required audit-write failure prevents a successful response. Anonymous and organization-wide audit search remain separate decisions.
- The adapter never serializes the original event object. Extra prompt, response, token, provider-key, and upstream-error fields do not enter SQL rows. Unknown kinds and malformed nested details fail before SQL, while database errors expose only fixed safe errors.
- The append adapter alone does not establish tamper resistance, reader authorization, retention, or exactly-once delivery after an ambiguous write. Those remain release gates.
- Successful calls, policy denials, and provider failures each have a request ID and audit event.
- Every post-authentication request, routing, decision, and attempt audit event includes the same principal ID, credential ID, and policy IDs/versions. Missing attribution fails before route lookup. Authentication failures include only a request ID; no raw token, policy statements, provider key, or content appears in ordinary audit events.
- Missing provider token counts are shown as unknown.
- A per-attempt usage record distinguishes reported, partial, missing, and invalid provider token counts; missing values are `null`, never zero. It keeps distinct attempt IDs for a possibly billed retry and never copies prompts, responses, proxy tokens, or provider keys.
- After each managed or delegated upstream attempt, the gateway hands off one normalized record with a stable attempt ID. A denied call or a known preflight failure before upstream contact creates none. A possibly billed managed fallback has a distinct second attempt marked for possible duplicate billing. A failed handoff stops fallback, records a nonsecret failure event where possible, returns a safe service error, and never replays inference.
- A delegated OpenRouter call with several authorized final-provider candidates leaves its selected candidate and actual provider unknown until verified upstream attribution is available; it does not claim that the first allowed candidate was used.
- Estimated cost and upstream-reported cost are separate; a delegated route retains OpenRouter generation identifiers for reconciliation when available.
- Reprocessing the same request ID does not create a duplicate usage-ledger row.
- A PostgreSQL usage-ledger append creates one row per attempt ID. Identical retries, including after an ambiguous committed write, leave one row; conflicting retries preserve the original and raise a safe conflict. Only allowlisted metadata is stored, and database failures expose no driver details.
- `GET /v1/usage` returns at most 100 records for one principal in stable descending keyset order. An omitted `principal_id` requires `usage:ReadSelf` on the authenticated principal; an explicit `principal_id` requires `usage:ReadAll` on that target, including self. Default or explicit Deny stops before storage. A forged cursor cannot widen the SQL principal filter; malformed and mixed-principal rows produce no partial response. Successful, denied, and unavailable reads have attributed nonsecret audit events, and a required audit-write failure prevents a successful response.
- Ordinary users cannot inspect other principals' usage or audit records.
- Administrative changes record actor and nonsecret identifiers of the prior and new configuration.
- Disabled content auditing stores no request or response body. When enabled, only authorized auditors can read retained bodies.

## Compatible IAM model counts (#506)

Verify raw/installed OpenRouter SDK default text, explicit standalone all output-modality filter, absent/unknown output metadata and zero counts on managed/delegated catalogs; combined text,image output filters are rejected before catalog reads. Count aliases once across candidates, with complete model/provider/implicit Deny, fresh state per request and required no-store output. Unsupported paths/methods remain 404; malformed/duplicate/unsupported queries reject after authentication before catalog/body access. Hidden malformed catalog data and required catalog/audit failure suppress all counts privately. Audit mutation cannot change a captured total. models-counted retains only visible count/attribution in migrated PostgreSQL and principal-scoped history; invalid negative/nonfinite/unsafe values and storage faults fail safely. Existing listing defaults, queries, source pins and no inference/secret/limit/usage behavior remain covered. See [plan](plans/506-model-count.md) and [contract](../contracts/model-count.md).

## Count schema structural conformance (#508)

Verify independently specified query/envelope/nested-count shapes and exact provenance against the new fourth pin. Detect operation, parameter serialization/type/default/bounds/nullability, required lists, references, nested count and literal/extension changes while ignoring editorial and unselected data. Malformed/missing/duplicate/inherited parameters, response/definition containers, excessive depth and invalid/rehashed pin envelopes fail privately. Offline CLI reports four integrity results; controlled live tests verify count-only/simultaneous drift, all pins before fetch, one fixed credential-free download, atomic failure output and unchanged bytes. Existing runtime count/discovery and previous pins remain covered. See [plan](plans/508-model-count-schema.md) and [contract](../contracts/model-count-schema.md).

## Reviewed source drift (#509)

The request v32 and model-response v2 pins must match reviewed official structures without broad normalization changes. Assert exact new optional fields, both deferred-tool booleans, seven retained nullable type arrays, stale-version rejection and reconstructed prior projection digests. Controlled CLI probes must report only the changed subset, download once without credentials, reject stale pins before download and preserve all pin bytes. New target bodies remain explicitly unselected; no runtime field support or complete compatibility is inferred. See [plan](plans/509-reviewed-schema-drift.md) and [contracts](../contracts/openrouter-schema-drift.md).

## Single model structural source conformance (#515)

Verify independent path/parameter/root/ModelResponse/Model shapes and provenance, structural type/required/reference/serialization/extension changes, malformed/missing/duplicate/inherited selections, stale/rehashed pins and private failures. Preserve annotation normalization and literal data. Controlled CLI probes must validate five pins before one fixed credential-free download, report single-only/shared/metadata-only/all-five drift correctly, suppress all success output on invalid fifth source and preserve every pin byte. Existing four pins and runtime lookup/IAM/audit remain covered. See [plan](plans/515-single-model-schema.md) and [contract](../contracts/single-model-schema.md).

## Compatible single model discovery (#514)

Verify raw and installed OpenRouter SDK exact rich model reads on both route kinds, explicit variants/Unicode/segment limits, metadata identity and no canonical/alias-target redirects. Verify current model/provider/implicit Deny, identical private404s, hidden malformed catalog, required metadata/audit/auth faults, no body or protected-port calls, strict query/encoding/path rejection and no-store responses. Audit-time mutation must not change captured output; each request reloads current state. Persist/project only model-read count0/1 and empty model-read-unavailable details with principal isolation and safe append failures. Existing discovery/count/range contracts and four pins stay covered. See [plan](plans/514-single-model-discovery.md) and [contract](../contracts/single-model-discovery.md).

## Exact discovery price ranges (#512)

Verify raw and installed SDK four-field filters, inclusive/one-sided/zero bounds, exact per-million conversion, high precision/underflow/huge exponents, ignored discounts/overrides and missing-price exclusion. Use an independent bounded integer oracle. Verify combined filters/sorting, original spelling in relative continuations, fresh catalog/model/provider IAM, hidden malformed data, auth-before-query/catalog, private required failures and immutable audit-time snapshots. Count/legacy queries reject price bounds. Query v4 exact shapes, stale/maps/structural drift and historical projection digests must pass; all other pins remain unchanged. See [plan](plans/512-model-price-ranges.md) and [contract](../contracts/model-price-ranges.md).

## Harness connection

The PostgreSQL migration runner applies versions `001` through `008` in order, records their checksums, and skips unchanged history on a second run. It refuses edited, missing, duplicate, skipped, and out-of-order versions before applying new SQL. A failing migration leaves neither its schema changes nor its history row, and driver errors expose no SQL text. Deployment connection provisioning and concurrent migrator coordination remain separate release work.

`contracts/policy_cases.json` fixes policy-evaluator inputs and expected decisions. `contracts/attachment_cases.json` fixes principal and role policy resolution, including failure paths. `contracts/route_cases.json` fixes candidate authorization and model-specific provider bounds; these three contracts run against pure TypeScript functions. `contracts/gateway_cases.json` fixes expected HTTP behavior and still needs service-level tests against fake upstreams. `scripts/check.py` validates the original fixture structure and planning documents.

## PostgreSQL gateway integration

- Applying all migrations and issuing an opaque token allows an authorized principal to list stored aliases, invoke an ordered managed route, and inspect attributed audit and usage metadata through the composed HTTP handler. Prompts, responses, and raw tokens remain absent from metadata history.
- Generated credential IDs beginning with `-` or `_` remain valid audit attribution. Stored explicit/default Deny and token revocation stop inference.
- Unavailable IAM and required audit storage return safe service errors before inference. A usage handoff failure after inference returns unavailable without replaying the provider call.

- A real local HTTP socket served by the PostgreSQL factory authenticates an issued token, lists stored aliases, invokes a registered direct adapter, and returns persisted attributed usage/audit metadata. Revocation returns 401 before any second upstream call. The factory leaves listening and connection lifecycle to its caller, and tests close both resources.

## PostgreSQL driver connection

- Pool queries bind values separately from SQL. Migration transactions execute BEGIN, callback queries, and COMMIT on one dedicated client, release it, and reject escaped transaction handles.
- Application failures roll back and preserve their original error. Driver acquisition/query/begin/commit/rollback and shutdown failures expose fixed safe availability errors. Failed rollback, checked-out connection loss, and uncertain commit discard the connection; no retry occurs. Even a query failure caught by the callback prevents successful commit.
- Idle pool failures notify with a safe error; a failing notification cannot crash the listener. Shutdown is idempotent, drains active clients, and rejects new queries and transactions.
- An isolated real PostgreSQL database applies all eight migrations, skips unchanged history on the second run, binds hostile-looking literal values, and leaves no schema changes after a rolled-back transaction. CI supplies that database; local integration skips unless its explicit test database URL is set.

## Persisted direct providers

- Enabled OpenAI, Anthropic, and Google registrations load from PostgreSQL in stable provider-ID order. Disabled rows are excluded. Returned snapshots contain only provider ID, kind, secret reference, and configured output limit; extra database fields and subsequent row mutations do not leak into them.
- Unsupported kinds, invalid/duplicate IDs, malformed secret references, missing Anthropic limits, invalid numeric limits, non-row data, and SQL failures reject the entire snapshot with a fixed safe error. No partial configuration is returned.
- A direct invoker built from the snapshot contacts only its fixed registered provider host and resolves the matching secret reference. Disabled and unknown providers reach neither the secret resolver nor the transport. Database constraints reject invalid Anthropic registrations, and PostgreSQL bigint limits decode without precision loss within the supported safe-integer range.
- Configuration loading remains an explicit trusted operation; live reload, registration writes, and HTTP management are not provided by this reader.

## Usage history filters

- Authorized self or specified-principal usage reads accept an exact `model` alias and inclusive `from_ms`/exclusive `to_ms` occurrence-time bounds. Equal-timestamp keyset pagination returns only matching records without gaps when clients repeat the filters.
- A principal predicate always applies alongside all filter values. Hostile-looking aliases are bound as SQL literals; foreign-principal and other-model records remain excluded.
- Default/explicit Deny still prevents storage access. Unknown/repeated parameters, malformed model aliases, noncanonical or unsafe timestamps, and reversed/empty two-bound ranges return 400 before storage.
- Storage adapters reject malformed filter inputs before SQL and reject out-of-filter results. The HTTP boundary also rejects out-of-filter pages with a safe unavailable error and required audit. Successful filtered reads still require successful audit writes.

## Persisted direct gateway composition

- The async Node factory loads stored enabled registrations and returns an unbound server without retrieving provider secrets. An authenticated, authorized socket chat uses that stored secret reference and fixed provider host, then persists attributed content-free usage and audit history.
- Explicit model Deny and credential revocation stop requests before any additional secret lookup or provider call. Tokens, keys, prompts, and responses remain absent from history metadata.
- Unavailable or malformed registration storage rejects construction safely without secret lookup or transport. Empty registration snapshots still permit construction for delegated-only configurations.
- Callers supply connection, migrations, limits, secret resolution, transport options, and optional delegated/Jev ports, and own listening/shutdown. Configuration changes require rebuilding this snapshot; no live reload or process startup is provided.

## Audit occurrence-time filters

- Authorized audit readers can restrict attributed metadata by inclusive `from_ms` and exclusive `to_ms`. Boundary events and equal-time pagination remain correct under the existing descending event-ID order.
- Principal and cursor predicates remain bound alongside the range. Other principals' events never enter results, and default/explicit Deny prevents storage access.
- Noncanonical, unsafe, repeated, or reversed/empty two-bound time inputs return 400 before storage. Invalid direct reader range inputs reject before SQL.
- SQL and injected reader pages containing out-of-range records fail as a whole with safe errors and required unavailable-read audit. Successful filtered reads still require successful audit writes.

## Usage CSV page export

- An authorized `format=csv` read uses the same principal, model/time filters, bounded page, and IAM actions as JSON. The file contains only allowlisted metadata and keeps unknown usage/cost distinct from zero and estimated cost distinct from billed cost.
- Pagination is explicit through `X-Has-More` and optional `X-Next-Cursor`; an empty page has headers only. JSON stays the default, and invalid/repeated format values return 400 before storage.
- Commas, quotes, and multiline text remain inside quoted cells. Formula-looking text receives a documented apostrophe prefix; unmodified machine-readable identifiers remain available through JSON.
- Default/explicit Deny blocks storage. Storage failure, mixed-principal rows, and required audit failure return safe JSON errors rather than partial CSV. Successful downloads have a fixed filename and no-store cache policy.

## Audit CSV page export

- An authorized `format=csv` request exports only the same target-principal, occurrence-time range, event-ID page as JSON. It uses `audit:Read` with no administrator bypass.
- CSV columns contain projected attributed metadata; extra content/key/token fields are removed, and policy versions/details remain quoted JSON cells. Usage export regression tests preserve its existing shared encoding behavior.
- Continuation uses `X-Has-More` and optional `X-Next-Cursor`. Empty pages have headers only, attachment filenames are fixed, and responses use no-store caching.
- Default/explicit Deny blocks storage. Invalid/repeated formats return 400. Storage failure, wrong principal/time/order, and required audit failure return safe JSON errors rather than partial CSV.

## PostgreSQL token-management composition

- An authorized internal issuance persists an IAM grant, returns a verifiable opaque token, and records one atomic issued lifecycle event. Owner-scoped revocation persists its grant and makes the token unusable with a revoked lifecycle event.
- Default Deny, explicit Deny, inactive actors, and unknown credential owners persist denied decisions without credential changes. A denied revocation leaves an existing token active.
- Required decision-storage failure prevents issuance and revocation with a fixed availability error. A mutation failure after a stored grant leaves the grant without a successful lifecycle event; a grant does not certify completion.
- Decision storage binds values as SQL parameters, rejects malformed metadata or clocks before SQL, and projects only known fields. Tokens, digests, prompts/responses, and extra policy-statement fields never enter decision columns or driver errors.
- The factory remains internal: callers must supply authenticated actor context and resolved policy versions. No public management authentication or decision-history HTTP contract is settled by this slice.

## Migration-gated startup

- A fresh database applies the complete trusted migration source set before the first direct-registration read. The factory returns an unbound server; a real socket still rejects an unauthenticated model-list request with an anonymous audit record.
- Sequential reconstruction verifies history and skips unchanged migrations while loading a fresh registration snapshot.
- Edited/missing historical sources and invalid migration sets prevent configuration reads and server construction. Failed SQL rolls back that migration's schema/history together, retains earlier committed migrations, and never retrieves a provider key or calls a provider.
- Registration-storage failure after migration success returns a safe error while leaving migration history and the caller-owned connection intact.
- Trusted deployment code supplies the complete sources and serializes migration runs. Listening, shutdown, process configuration, and concurrent migration coordination remain deployment responsibilities.

## Bundled migration loading

- Default loading returns every shipped manifest version in order, retaining each SQL file's original UTF-8 text for checksum verification. A trusted alternate directory preserves comments and line endings and ignores non-SQL notes.
- Missing final files, unexpected/duplicate-version SQL, SQL symlinks/directories, whitespace-only SQL, and unavailable locations return a fixed safe error without filesystem paths or causes.
- Bundled server construction migrates an empty schema before its first registration read. Sequential restart verifies and skips unchanged history; construction never retrieves secrets or calls providers.
- Source-loading failure prevents any database or clock activity and returns no server. Caller owns the database, listening, shutdown, bundle integrity, and serialized migration execution.

## Owned gateway runtime

- Explicit valid bind configuration and the complete bundled schema produce a listening HTTP server. An unauthenticated model-list call returns 401 and persists its anonymous audit record; startup does not retrieve provider keys or call providers.
- Invalid bind input or source-loading failure opens no database connection. Connection-opening, migration, and occupied-port failures expose fixed safe errors; closure is attempted for every returned connection on failed startup.
- Shutdown stops accepting HTTP and waits for an active request's audit write before closing the database. Repeated/concurrent closes share one promise and close the connection once.
- Database-close failure returns a fixed safe shared rejection without automatic retry or nested driver causes. Failed startup cleanup leaves the public error safe and does not certify resource release.
- Deployment owns trusted infrastructure configuration, TLS, serialized migrations, process signals, and any shutdown deadline. Existing HTTP permissions and request contracts remain unchanged.

## Audit model-alias filters

- Authorized JSON and CSV reads accept an exact `model` alias together with principal, occurrence-time range, limit, and cursor. Both formats enforce target-principal `audit:Read`, including self, and required read auditing.
- SQL pages exclude other principals, other aliases, and events without a known alias; descending event-ID pagination and continuation remain stable within the combined filters. Hostile-looking values are literal bound parameters, never SQL or wildcard expressions.
- Empty/blank, overlength, control-containing, or repeated model filters reject before storage. Unknown aliases produce empty authorized pages.
- An out-of-model row, including lookahead, or an alias stripped during known-event projection rejects the entire SQL/HTTP page. JSON and CSV requests receive safe JSON availability errors without content or secrets.
- Model filtering does not grant audit access or require inference permissions. Content auditing and token-management decision history remain separate contracts.

## Complete usage pagination boundaries

- SQL and injected HTTP pages follow strictly descending occurrence time then UTF-8 attempt-ID order, including equal-time punctuation and non-BMP Unicode values.
- Malformed internal cursor objects fail before SQL. All SQL rows including lookahead must precede the cursor and previous row; duplicate IDs and repeated cursor attempts fail even if timestamps differ.
- Invalid injected JSON/CSV pages return safe JSON errors without partial history, continuation, or successful read audit. Required unavailable-read audit and existing principal/model/time permission checks remain in force.
- Clients restart pagination at rollout/revert of the deterministic tie order; opaque encoding remains unchanged. Query-index performance needs deployment measurement under non-C database locales.

## Current actor policies for token management

- The internal PostgreSQL token-management service accepts an actor ID from prior trusted authentication and reloads the principal, direct policies, and role policies for every issue/revoke operation. Caller-supplied actor state or policy fields cannot affect decisions.
- A persisted role grant permits issuance and revocation on its target principal. Persisted direct Deny overrides an inherited Allow. Policy version, attachment removal, and active-state changes affect the next operation without rebuilding the service.
- Missing/inactive actors and active actors without grants produce required denied decisions without credential mutation. Missing/inactive actors have empty evaluated policy versions; inactive revocation does not resolve an owner.
- Revocation evaluates only the immutable stored credential owner; caller-nominated targets cannot widen authority. Unknown credentials deny without mutation.
- Malformed/incomplete or unavailable actor snapshots fail with a fixed availability error and no policy decision or mutation. Required decision-write failure also prevents mutation, leaving an existing token active.
- Invalid actor/operation IDs or nonnegative-safe-integer expiry reject before database reads. Decision audits contain only resolved policy IDs/versions and nonsecret operation metadata.
- Authentication and public management endpoints remain separate work. The consistent actor snapshot is read once per operation; concurrent changes after that read are not revalidated or locked across decision and mutation.

## Persisted verified OpenRouter provider mappings

- A PostgreSQL resolver returns only an enabled, explicitly verified slug for the exact inference-provider ID and upstream model ID. Missing, disabled, unverified, and wrong-model mappings do not resolve.
- Duplicate active verified mappings for the same model/slug under different IAM provider IDs are rejected by the schema. Disabled/unverified staging mappings do not grant eligibility.
- Invalid inputs reject before SQL. Out-of-scope, duplicate, malformed, and falsely activated rows or driver failures return a fixed safe error without partial mappings.
- Delegated IAM filtering precedes persisted lookup: denied providers are never looked up or sent upstream. Missing mappings stop before inference; successful requests send only authorized resolved slugs.
- Migration `009` ships in the complete manifest and applies idempotently. Administrator verification, audited configuration writes, and deployment adapter wiring remain separate work.

## Persisted dual-route gateway composition

- A dual-route PostgreSQL handler and unbound Node server use stored direct registrations and verified OpenRouter provider mappings without caller-supplied invokers. Construction retrieves no secret and performs no upstream call.
- The same proxy token reaches allowed managed and delegated aliases through one socket; both persist normalized per-attempt usage and attributed content-free audit.
- Delegated requests resolve only their stored secret reference and forward only IAM-allowed, enabled/verified provider slugs. Denied providers, missing mappings, limits, revocation, and required pre-call audit failure stop external contact.
- Missing secrets prevent transport. OpenRouter upstream failure exposes only the existing safe gateway response and never switches to a direct provider.
- Empty direct registrations permit delegated-only construction; malformed or unavailable registration storage rejects construction safely.
- Existing factories remain available. Migrations, listening, DB lifecycle, secret/limit implementations, and deployment runtime selection remain caller responsibilities.

## Persisted policy simulation

- An internal simulator loads one current PostgreSQL principal/direct/role policy snapshot for an exact action/resource and returns only effect, reason, and evaluated policy IDs/versions.
- Direct and inherited grants combine; explicit Deny wins, absent matching Allow defaults deny, and inactive principals deny with no evaluated policy versions. Missing principals return no result.
- Policy, version, attachment, and active-state changes affect the next simulation. Extra caller policy/state fields cannot override stored data; statements and unexpected stored fields are not returned.
- Invalid bounded inputs reject before SQL. Malformed/incomplete/unavailable snapshots fail safely without partial grants or driver details.
- Simulation and the live PostgreSQL gateway agree on model/provider IAM for the same persisted state. Simulation produces no inference, credential mutation, usage record, or decision audit; it does not certify catalog/credential/limit readiness.
- This remains a trusted internal diagnostic. Public authentication, reader scope, simulation-access audit, and hypothetical-policy editing remain open.

## Owned dual-route runtime

- `startPostgresDualRouteGateway` loads the complete trusted migration bundle before opening DB, applies/verifies schema before registration loading, and listens only after persisted dual composition succeeds.
- One owned socket supports allowed managed and OpenRouter-delegated routes without manually supplied invocation/mapping ports, with existing sanitized audit and per-attempt usage.
- Both runtime wrappers reject invalid bind/source configuration before DB opening, expose fixed safe startup errors, and clean up after migration/configuration/listen failures without secret/upstream activity.
- Shutdown returns one shared promise, waits for active HTTP work before DB close, and attempts DB cleanup exactly once; shutdown errors remain fixed and are not retried automatically.
- Existing direct/custom runtime behavior remains available. Network defaults, CLI/env parsing, signals, TLS, shutdown deadlines, migration serialization, secret/limit implementation, and live reload remain deployment responsibilities.

## Evaluated route candidate snapshots

- Authorization returns immutable copies of known candidate fields and an immutable ordered candidate array/result. Source objects/arrays remain mutable; extra runtime fields are stripped.
- Later source configuration mutation during async selection, limits, mapping, audit, or fallback cannot change evaluated candidate/provider/model IDs or invocation/audit attribution.
- Existing default/explicit Deny, route-kind isolation, order, and no-candidate behavior remain unchanged. New source values apply only on a new authorization call.
- This does not add live reload or cross-operation DB locking; returned readonly snapshots must not be mutated by consumers.

## Chat UTF-8 validation

- Malformed bytes and incomplete trailing UTF-8 return `400 invalid_request`, record a metadata-only denial, and perform no route/limit/secret/usage/inference work.
- Decoding errors cancel unread input; a cancellation error does not expose content or change the response. Audit failure returns `503 audit_unavailable`.
- Valid multibyte characters split across chunks and literal U+FFFD reach inference unchanged.

## Direct usage availability

- Through each direct adapter and the chat gateway, prompt-only, completion-only, and total-only reporting remain partial with supplied values preserved, including zero.
- Invalid supplied counters and unsafe derived totals produce sanitized null markers and invalid ledger availability; raw invalid strings/objects do not enter responses or records.
- Complete valid counters remain reported; absent counters remain missing. These accounting states do not turn a successful text completion into a provider failure.

## Delegated usage availability

- OpenRouter completions preserve partial and zero recognized counts through the gateway and ledger; all missing counts remain missing.
- Invalid supplied counters and unsafe derived sums are sanitized to null and recorded as invalid without exposing raw values.
- Complete valid counters and a safely derived missing total remain reported. Provider bounds, IAM denial, missing mappings, and upstream/secret failures retain their existing behavior.

## Direct timeout validation

- Each direct provider rejects zero, negative, fractional, overflow, non-finite, and nonnumeric supplied durations before secret lookup and fetch, using sanitized non-retryable, non-billable failure metadata.
- Default, minimum, and maximum valid durations accept normal provider completions. Source configuration mutation during secret lookup does not alter the captured duration.
- A managed gateway attempt with invalid timeout records a failed non-billable audit, performs no fallback or provider work, and creates no billable usage record.

## OpenRouter timeout capture

- Supplied and default delegated timeouts remain valid for the current attempt when source configuration changes during credential lookup.
- A subsequent call rejects the now-invalid source configuration before another credential lookup or fetch, with safe non-billable configuration metadata.
- Existing bounds, valid completions, credential failures, and upstream failures remain unchanged.

## Provider usage containers

- Across all four adapters and the chat gateway, string/array/number/boolean containers yield sanitized invalid usage and successful completion outcomes without exposing raw values.
- Absent/null/empty/unrecognized-only containers remain missing. Existing partial, valid, and invalid recognized-counter behavior is preserved.
- No malformed usage data or unrelated object fields enter normal audit events or usage records.

## Chat media type validation

- Unsupported JSON prefix lookalikes, suffix variants, comma-joined declarations, missing types, and unrelated types return invalid_request with metadata denial and no downstream work.
- Normal, uppercase, parameterized, and whitespace-trimmed application/json requests remain accepted.
- Authentication still precedes media validation; denial-audit failure retains audit_unavailable without exposing input.

## SSO management foundation (separate public factories implemented)

- OIDC-authenticated human management callers still pass existing iam:Manage policy checks; authentication does not grant management authority. Service-account management authentication is excluded from the first slice.
- New human-owner finite proxy tokens cannot exceed 30 days; new service-owner finite tokens cannot exceed 90 days. Explicit `"never"` is also selectable for both `iam:Manage` and self-scoped `token:ManageSelf` (explicit Deny still wins) and remains valid until manual revocation.
- Administrator-pre-registered issuer/subject bindings and API-specific SSO JWT access tokens are confirmed. Binding reader scenarios are implemented under #486; JWT verification is implemented under #488 and public HTTP authentication under #492. Internal lifetime caps are covered separately below.

## Internal proxy-token lifetime caps

- For both persisted owner kinds, exact maximum future finite expiry succeeds and one millisecond beyond fails without credential or lifecycle writes; caller kind/cap fields cannot widen it. Explicit literal `"never"` succeeds for both owner kinds while still validating the target-kind lookup and captured clock.
- Admin `iam:Manage` and self-scoped `token:ManageSelf` may both issue finite and never-expires tokens; explicit Deny takes precedence and no credential is minted. Both Allow and Deny issuance decision rows record `lifetime_mode` (`finite` or `never`); revoke rows and historical rows keep null with no mandatory free-text reason.
- Missing/null/string/boolean/ambiguous expiry values fail before SQL; zero is rejected as an expired finite lifetime rather than a permanent sentinel. Missing target rows map to invalid input (400); malformed/wrong-principal/duplicate/unknown-kind/non-array owner rows and owner-query rejections (including `InvalidTokenManagementInput` errors) remain unavailable (503) with no credential or lifecycle writes.
- Policy Deny and decision-audit failure stop before target-kind lookup. Missing/malformed/duplicate/unavailable owner data fails safely after authorized decision persistence.
- Cap validation and credential creation use one issuance timestamp. Previously issued long-lived credentials remain revocable.
- These scenarios concern the trusted internal service; the SSO binding reader is delivered under #486, while JWT verification and public management HTTP are implemented separately under #488/#492.

## Token-management operation snapshots

- Original service issue/revoke fields survive caller updates during actor lookup and reach storage/audit unchanged.
- Coordinator targets, expiry, credential IDs, actor identity, active state, statements, and evaluated versions survive source updates during owner lookup and decision audit.
- Inactive/default/explicit Deny remains effective; extra actor fields are omitted, snapshots/events are immutable, and audit failure prevents mutation.
- Original caller objects remain mutable; later operations inspect current values. Existing success/denial/failure contracts remain unchanged.

## Gateway principal snapshots

- Source updates during managed/delegated route or model-catalog lookup preserve initial Allow/default/explicit Deny.
- Limit checks and all request attribution retain authenticated identity and versions; subsequent requests may observe source updates.
- Malformed snapshot and required failure-audit errors stop downstream work with existing safe errors.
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

## Completion-token alias

- Both chat paths and four adapters accept alias-only and equal paired positive safe-integer maxima; invalid or conflicting pairs fail before route/credential/transport work.
- Direct configured caps and omission defaults remain effective; input changes during credential lookup cannot change the maximum.
- IAM denial, limits, required audit failures and upstream failures preserve safe errors and usage accounting. The alias adds no access or budget reservation.
- Explicitly document the local conflict restriction and native reasoning-model capability gap. See [contract](../contracts/client-output-limits.md).

## Client temperature sampling

- Both client paths and four adapters preserve valid bounds/fractions, omit defaults, and retain combined stop/output settings and configured direct caps.
- Malformed values reject with required audit before routes. Source mutation during credential lookup cannot change outgoing temperature.
- Direct Anthropic temperature above one fails without secret lookup/transport and with safe non-billable failed-attempt audit without a usage ledger entry. Model-specific upstream restrictions remain documented.
- IAM, request limits, required audit failure and upstream failure retain existing safe responses and usage semantics. See [contract](../contracts/client-temperature.md).

## Client top_p sampling

- Both chat paths and four real adapters preserve valid zero/one/fractional top_p and omit it when absent; malformed values reject before route/credential/transport work with required denial audit.
- Mutation during credential resolution cannot change the outgoing primitive. Combining stop and output maxima retains all native settings and configured direct caps.
- IAM denial, limits, required audit failures and upstream rejection retain safe errors and usage accounting. Model-specific limitations remain documented. See [contract](../contracts/client-top-p.md).

## Single-choice SDK requests

- Both paths and four adapters accept omitted/numeric n=1, reject malformed or unsupported counts before credentials/transport, and preserve captured count plus all native settings.
- Actual pinned OpenAI SDK discovers authorized models and consumes one normalized text choice through local managed/delegated gateway sockets.
- SDK-denied/failed calls preserve authentication, IAM, limits, required audit, safe request IDs and existing usage accounting without content/key exposure. No live upstream call occurs.
- Streaming, tools, broader response conformance and named external-tool workflows remain release gaps. See [contract](../contracts/client-single-choice.md).

## Typed compatible errors

- Every compatible local error reason includes the documented fixed error_type and preserves status, message, local reason and request ID. Legacy /v1 shape remains identical.
- Node internal fallback uses server without exception content; errors, audits and histories do not acquire raw upstream data, prompts or keys.
- Query text and numeric envelope selection do not expand endpoint eligibility. History reasons are validated through the serializer without adding history aliases.
- Unknown provider causes remain unmapped and do not invent retryability. See [contract](../contracts/openrouter-error-schema.md).

## Official request schema drift

- Offline validation rejects corrupted pins and records fixed official provenance. Explicit network checks compare selected request constraints with bounded time/bytes and no credentials or redirects.
- Type, required-field and request-reference changes fail; editorial/unrelated changes do not. Transport/malformed/oversized/time failures do not expose source content.
- Version-4 selection detects structural and required-list changes to function-tool request controls, tool definitions, assistant tool calls and tool-result messages; missing/malformed selections reject safely and editorial changes remain ignored.
- Version-5 selection detects structural and required-list changes to four official streaming response definitions. Missing/malformed/rehashed maps fail safely; editorial and unrelated schemas are ignored.
- Other referenced schemas, full request/response instance validation and streaming/tool/client gates remain open. See [contract](../contracts/openrouter-schema-drift.md).

## Streaming SSE framing preparation

- A bounded parser yields complete data events with CR/LF/CRLF, split UTF-8, comments, multiline data and blank-line dispatch; incomplete EOF data is discarded.
- Invalid UTF-8, oversized lines/events and transport failures produce fixed diagnostics without upstream content. Early iteration cancellation closes the source; successful EOF releases its lock.
- Gateway `stream:true` requests remain rejected until provider chunk validation, HTTP delivery, usage and audit lifecycle are implemented. See [contract](../contracts/streaming-sse-framing.md).

## OpenRouter text-stream chunk validation

- A pure decoder identifies single-choice text deltas, supported finish reasons, OpenRouter's content-free usage chunk, an empty-choice usage compatibility variant, `[DONE]` and a top-level error even as the first payload.
- Wrong model, malformed identity, multiple choices, unsupported tool/rich deltas and ambiguous usage frames reject with a fixed message. Upstream error details never appear in returned error markers.
- Usage counters retain known, missing and invalid markers for later accounting. Stream ordering, native provider mappings, client SSE, IAM, limits, audit and usage persistence remain separate gates. See [contract](../contracts/openrouter-stream-chunks.md).

## Nullable optional chat controls

Both chat paths and four adapters normalize optional null token/sampling controls to omission. Null+numeric aliases preserve the numeric maximum and configured caps; mutation cannot add fields after capture. IAM/limits/audit denials prevent transport and upstream failures retain safe accounting. See [plan](plans/140-nullable-chat-controls.md) and [output contract](../contracts/client-output-limits.md).

## Upstream single-choice responses

- Valid native singleton responses normalize unchanged; OpenAI/OpenRouter index is 0 and optional Gemini index is either omitted or 0.
- Extra/sparse/empty/malformed alternatives and wrong indices fail safely without content disclosure or silent truncation.
- Failed response validation retains possibly-billed failed-attempt usage and audit through managed/delegated paths; IAM, limits and required audit still prevent unauthorized transport.
- Anthropic multi-text-block messages remain supported. See [contract](../contracts/upstream-single-choice.md).

## User text content parts

Four-provider HTTP/SDK cases verify user text-array concatenation through both paths, string parity and combined controls. Malformed/mixed/non-user arrays reject before routes with safe audit; IAM/limits/audit denial and failed-attempt usage remain intact. See [plan](plans/144-user-text-parts.md) and [contract](../contracts/client-user-text-parts.md).

## Developer instruction prefix

Both chat paths and four adapters accept the developer instruction prefix, preserve ordering/native text and snapshot before secret lookup. Malformed or late instructions reject without credential/transport activity; IAM/limits/audit denials and upstream failures retain safe records. SDK cases verify the same public path. See [plan](plans/142-developer-messages.md) and [contract](../contracts/client-developer-messages.md).

## Instruction and assistant-history text parts

- Both client prefixes and the actual SDK deliver exact text arrays on system/developer/user/assistant as literal concatenated strings through four adapters; string parity and capture during credential awaits hold.
- Empty/sparse/malformed/mixed/refusal arrays, unknown keys/roles and late instruction arrays reject before routing or secret resolution.
- Implicit/explicit IAM Deny, limits and required audit prevent invocation; transport failures retain safe usage accounting. No content or credentials appear in metadata audit, usage or errors.
- Native block/cache semantics, multimodal and tool/stream workflows remain open. See [contract](../contracts/client-user-text-parts.md).

## Non-streaming refusal outcomes

- Through both client prefixes, direct OpenAI and delegated OpenRouter return HTTP 200 with preserved null/string content, optional string/null refusal and content_filter where supplied. The actual SDK reads the same fields.
- A valid refusal/filter response retains provider usage with one upstream invocation and no fallback. IAM implicit/explicit Deny, limits and required audit still block invocation.
- Malformed refusal types, missing content and null content without nonempty refusal/filter signal produce safe 502 failures with possible billing recorded. Response/refusal text and credentials do not enter metadata audit, usage or errors.
- Native Anthropic/Gemini refusal mappings, streaming and tool lifecycles remain incomplete. See [contract](../contracts/refusal-outcomes.md).

## Native Anthropic refusals

- Both prefixes and actual SDK receive content=null, refusal=null and finish_reason=content_filter for explicit empty/text-only refusal content. A configured fallback is not invoked after delivery.
- Provider usage/missing/invalid accounting and normal text mappings remain effective; empty non-refusals and malformed/mixed/tool/thinking refusal content fail safely with possible billing.
- IAM implicit/explicit Deny, limits and required audit block invocation. No incomplete text, stop_details or keys enter metadata audit, usage or errors. See [contract](../contracts/anthropic-refusals.md).

## Gemini SAFETY completions

- Both prefixes and actual SDK receive null-content/content_filter for documented empty SAFETY blocks. Usage is preserved or marked missing/invalid; a configured fallback is not invoked after delivery.
- Multi-candidates, bad indexes, populated/malformed content, contradictory prompt block/candidates and empty no-signal responses fail safely with possible billing. Other native reasons remain deferred.
- IAM implicit/explicit Deny, limits and required audit prevent upstream calls. No feedback/content/keys enter metadata audit, usage or errors. See [contract](../contracts/gemini-safety.md).

## Frequency and presence penalties

- Both prefixes and SDK preserve independent/combined negative/zero/positive values, null/omission defaults and native field mapping. Google penalty-only calls create only requested generation settings.
- Malformed HTTP values reject before routes; native invalid/nonfinite values and unsupported Anthropic controls reject before secrets. Scalar capture prevents secret-await mutations from changing native payloads.
- IAM, limits and required audit block invocation; provider failures preserve safe usage and metadata. Model-dependent support and capability selection remain pending. See [contract](../contracts/client-penalties.md).

## Portable response formats

- Both prefixes and actual SDK map text/JSON on supported adapters with omission parity and immutable capture during credentials; combined controls remain intact.
- Malformed/null/extra-key/unsupported formats reject before routing; native invalid formats reject before secrets. Anthropic JSON fails before secret/transport, with possiblyBilled=false and no fabricated usage row.
- IAM/limits/required audit continue to block invocation. Upstream failures retain safe usage accounting and no content/key exposure.
- Model-dependent native generation, local schema enforcement, native schema mappings and capability-aware selection remain incomplete. See [contract](../contracts/client-response-formats.md).

### Supported-format schema drift

- The selected official projection includes all eleven declared request fields plus the exact text/json_object format definitions; changing a selected field or either supported definition must fail comparison even if request references are unchanged.
- Annotation-only or unrelated-definition changes do not produce drift. Missing/malformed selected definitions and rehashed malformed definition maps fail safely; stale version-1 pins reject.
- Offline checks never download a source or rewrite pins; explicit live comparison retains the fixed official host and bounded credential-free transport. Other referenced definitions and full instance/response/tool/stream conformance remain open.

### Combined format and penalty controls

- Given supported OpenAI/OpenRouter/Gemini routes, when an SDK sends text/json_object response format with frequency and presence penalties through either client base path, then all supplied controls reach the native payload and normal usage accounting remains effective.
- Credential resolution must not permit caller mutations to replace any validated format or penalty.
- Direct Anthropic text format with null/omitted penalties succeeds; JSON format or supplied non-null penalties fail before credentials with no provider usage record.

### Nullable top-k control

- Both compatible bases and SDK serialization preserve null/omission defaults and exact zero/positive safe integers across supported native mappings, retaining output-token, temperature, top_p, stop and text-format controls.
- Invalid client inputs reject before routing; direct OpenAI controls and out-of-int32 Gemini values reject before credentials/transport with no fabricated usage record.
- Native credential-await mutation cannot replace captured values. Gemini settings-only requests create generationConfig without other defaults. IAM implicit/explicit denial, limits and required audit still prevent provider calls; upstream failures preserve safe accounting.

### Nullable client seed

- Both base paths and actual SDK requests preserve omitted/null defaults and exact negative/zero/positive safe integer seeds on supported destinations, including existing output-format/sampling/token controls.
- Malformed or unsafe integers reject before routing. Native adapters repeat validation, retain pre-await values and prevent unsupported Anthropic or out-of-int32 Gemini calls before credentials.
- Gemini seed-only requests create generationConfig without other injected settings. IAM implicit/explicit denial, limits and required audit still prevent secrets and upstream usage; transport failures retain safe accounting.

### Seed/top-k official schema drift

- The exact thirteen-field source projection detects integer, nullability and structural-constraint changes to seed/top_k, and missing/malformed selected fields fail safely.
- Recomputed integrity hashes do not permit stale, extra or malformed selected-field maps. Annotation-only changes remain ignored.
- Explicit live comparison preserves bounded credential-free fixed-host fetching and never rewrites the pin. Runtime model support, native provider schemas and full instance/response/tool/stream/client conformance remain separate requirements.

### Optional message names

- Both compatible bases and actual SDK requests preserve optional names on system/developer/user/assistant text messages for OpenAI/OpenRouter, including text-array normalization and exact empty/space/Unicode values.
- Null/non-string names, unknown message keys and late instructions reject before routing. Direct Anthropic/Gemini supplied names reject before credentials/transport with no provider usage row.
- Credential-await mutation cannot replace captured name/content. Caller names cannot grant privileges, select a principal or alter limit/audit/usage attribution; metadata/errors never expose names or message text.
- Existing IAM denial, limits, required audit and safe failed-provider accounting remain effective.

### Referenced message-name drift

- Detect name type/nullability/bounds/literal-default and required-status changes in each selected text-role definition with unchanged request references.
- Reject missing/malformed names, message containers, required lists and stale/rehashed malformed message maps with fixed diagnostics.
- Ignore annotations and unrelated message fields; retain thirteen request fields and two selected format definitions.
- Preserve credential-free bounded fixed-host retrieval, runtime IAM/usage/audit semantics and the explicit limits of structural subset coverage. See [plan](plans/168-message-name-schema.md).

### Non-streaming system fingerprints

- Preserve supplied string/null fingerprints on both client prefixes and normal/refusal/filter responses. Unavailable fingerprints project to null on /api/v1 for official SDK validation; /v1 preserves omission under the [projection contract](../contracts/compatible-completion-fingerprints.md).
- Reject malformed upstream types safely after the response with failed-attempt accounting and no fingerprint/content leakage.
- Deny IAM, limit and audit failures before transport; do not synthesize native Anthropic/Gemini fingerprints.
- Full response/stream conformance and deterministic behavior remain open. See [plan](plans/170-system-fingerprint.md).

### Unsupported upstream invocation responses

- Preserve validated non-streaming function tool_calls with matching tool_calls finish reason through both OpenAI/OpenRouter paths and actual SDK bases; reject malformed/mismatched calls and non-null legacy function_call safely.
- Preserve ordinary text/refusal/filter outcomes with omitted/null/empty modern fields and omitted/null legacy fields.
- Keep possibly-billed failure accounting and prevent function names/arguments/content in errors or metadata; IAM, limits and audit denials never call upstream.
- Full tool workflows remain open under #116. See [plan](plans/172-unsupported-tool-output.md).

### Upstream finish reason validation

- Preserve stop/length/content_filter/explicit null across both OpenAI/OpenRouter bases and SDK paths.
- Reject error, invocation/unknown, malformed and missing reasons safely with possibly-billed failure accounting and no reason/body leakage.
- Preserve ordinary/refusal/filter message validation and IAM/limit/audit denial gates before upstream transport.
- Streaming/tools, full response schema and precise retry categories remain open. See [plan](plans/174-upstream-finish-reasons.md).

### Direct native stop reasons

- Anthropic end_turn/stop_sequence/max_tokens and Gemini STOP/MAX_TOKENS retain stop/length semantics on both compatible paths and SDK bases.
- Existing bounded Anthropic refusal and Gemini SAFETY outcomes retain content_filter.
- Reject unsupported/malformed/missing native reasons, including tool, paused-turn, recitation and invalid-function outcomes, even when text is present; record possibly billed failures without exposing reason/body.
- IAM/limit/audit denial gates remain ahead of transport; full native blocked/tool/stream mappings remain open. See [plan](plans/176-native-stop-reasons.md).

### Nullable logit bias

- Preserve omitted/null and exact finite map values, including empty/Unicode keys and empty maps, across both HTTP prefixes and installed SDK bases.
- Reject malformed HTTP maps before routing and native malformed/unsupported maps before secrets; only direct OpenAI and delegated OpenRouter forward non-null maps.
- Capture maps before credential awaits. IAM, limits, required audit, principal attribution and safe failed-attempt usage remain effective without key/value leakage.
- Version-7 selected structural source-drift coverage is implemented under the [drift contract](../contracts/openrouter-schema-drift.md). Per-model native support and tool/stream/client completeness remain open. See [plan](plans/178-client-logit-bias.md).

## Function-tool request and response subset

- Both chat paths and the installed OpenAI SDK carry validated function-tool declarations, choice and parallel-call flags to OpenAI/OpenRouter with exact nested schema snapshots.
- Malformed controls and OpenRouter server tools reject before HTTP routing; native malformed controls and direct Anthropic/Gemini supported controls reject before credential lookup.
- Both compatible bases and actual OpenAI SDK preserve valid non-streaming function call IDs, names, argument strings and tool_calls finish reason; string/null/omitted content normalizes safely.
- Malformed, duplicate, mismatched and legacy calls fail with possibly-billed usage and no sensitive metadata. Ordinary text/refusal/filter outcomes stay unchanged.
- IAM deny, explicit deny, limits and required audit prevent transport. Text-only tool-result history is covered separately; streaming and native Anthropic/Gemini mappings remain open. See [request plan](plans/180-function-tool-requests.md), [response plan](plans/182-function-tool-responses.md) and [response contract](../contracts/function-tool-responses.md).

## Function-tool history subset

- Both chat bases and the installed OpenAI SDK complete a non-streaming function declaration, assistant call, tool result and second model response on direct OpenAI and delegated OpenRouter.
- Multiple call IDs preserve exact arguments and match one result each in either order; text-part tool results normalize to strings, omitted assistant call content becomes null, and an empty call array preserves ordinary text history.
- Orphan, duplicate, interrupted and unresolved call groups reject before routing; valid history on direct Anthropic/Gemini rejects before credentials.
- Continuation requests retain IAM, limits, required audit and usage accounting without tool payloads in metadata or errors. Streaming, server tools, rich content and native tool translation remain open. See [plan](plans/184-function-tool-history.md) and [contract](../contracts/function-tool-history.md).

## Internal OpenRouter text-stream sequence

- Decoded text deltas with stable response ID and client model alias, one terminal finish reason, one final usage frame and `[DONE]` produce a complete immutable summary with normalized usage and no retained response text.
- The empty-choice usage variant may omit a repeated finish reason; when present it must match. Missing and invalid usage counters remain explicit.
- Identity changes, out-of-order or duplicate terminal/usage/done events and incomplete EOF fail with one fixed safe error marked possibly billed. The first invalid event permanently invalidates the sequence.
- First-event and midstream upstream error events produce a distinct safe possibly billed failure. Neither result contains upstream error details or response content.
- This is an internal validator only. The [delegated HTTP composition](../contracts/delegated-http-stream.md) integrates transport, IAM/limits and usage/audit for public delegated text streams. See [plan](plans/192-openrouter-stream-sequence.md) and [contract](../contracts/openrouter-stream-sequence.md).

## Internal OpenRouter byte-stream consumption

- Fragmented upstream SSE bytes are framed and decoded under a captured authorized model scope; each validated text delta reaches an awaited callback in order. Terminal usage and `[DONE]` produce a complete immutable summary.
- `[DONE]` and first/midstream upstream errors stop reading and cancel the remaining source. Upstream errors return a distinct safe possibly-billed outcome.
- Malformed framing/chunks/order, interrupted transport, incomplete EOF and callback rejection fail with a fixed possibly-billed error, release the reader, and omit sensitive causes and response content.
- The internal consumer does not call a provider, send client SSE, persist usage/audit or enable `stream:true`. See [plan](plans/196-openrouter-stream-consumer.md) and [contract](../contracts/openrouter-stream-consumer.md).

## Internal OpenRouter stream HTTP response validation

- HTTP 200 with an SSE media type and body enters the bounded stream consumer; a complete terminal/usage/done sequence returns normalized usage and delivers only validated text deltas.
- HTTP 429, 5xx and other statuses receive existing safe delegated failure categories without reading upstream bodies. Wrong/missing media type or body, upstream SSE error, invalid/truncated stream and callback failure remain possibly billed upstream failures.
- Rejected unread response bodies are cancelled, and errors never include response content, callback causes or credentials. Non-streaming behavior remains unchanged.
- The delegated invoker and [HTTP composition](../contracts/delegated-http-stream.md) supply provider invocation, client SSE and usage/audit persistence; direct-provider streaming remains open. See [plan](plans/198-openrouter-stream-response.md) and [contract](../contracts/openrouter-stream-response.md).

## Delegated OpenRouter attempt scope snapshot

- The delegated adapter copies and validates the selected upstream model and exact authorized provider slug set before credential resolution.
- Mutating model or provider slugs, including array elements or replacement, during the credential await cannot change the outgoing HTTP scope or the accepted response model.
- Invalid initial attempts stop before secret/network access; existing safe failure, IAM, limits, audit and usage behavior remains in force. The delegated streaming invoker reuses the same scope boundary. See [plan](plans/200-openrouter-attempt-snapshot.md) and [contract](../contracts/openrouter-attempt-snapshot.md).

## Internal delegated OpenRouter text-stream invocation

- A fixed-endpoint `stream:true` POST uses the captured authorized model/provider set, server-held key, redirect rejection, bounded timeout and shared text/sampling request snapshots. The response reaches the bounded SSE validator; validated deltas arrive in order and final usage is returned only after terminal/usage/`[DONE]`.
- Invalid scope, tool controls, request shape, timeout and missing credential fail before HTTP. Mutating model/provider inputs during credential resolution does not change the outgoing scope.
- HTTP errors, malformed/incomplete SSE, redirect/transport failures and pre-/post-header timeouts remain fixed safe possibly-billed failures. A partial response cannot be replayed.
- The [delegated HTTP composition](../contracts/delegated-http-stream.md) supports client stream:true through gateway IAM, limits, required audit, usage persistence and bounded SSE delivery. Direct-provider/tool/rich stream mappings remain open. See [plan](plans/202-openrouter-stream-invoker.md) and [contract](../contracts/openrouter-stream-invoker.md).

## Internal OpenRouter client text SSE encoding

- A decoded authorized text delta yields one `chat.completion.chunk` SSE data frame with the client model alias, supported role/content and exact finish reason; embedded newlines cannot create a second frame.
- Complete valid final usage yields the documented usage shape, including the repeated finish reason or accepted empty-choice variant. Missing or invalid counters yield no usage frame and remain visible to later accounting without invented values. `[DONE]` emits the exact terminal marker.
- Upstream error and unsupported events fail with a fixed local error. The encoder does not open a public stream or bypass IAM, limits, usage or audit integration. See [plan](plans/204-openrouter-client-sse.md) and [contract](../contracts/openrouter-client-sse.md).

## Controlled delegated text-stream composition

- Model/final-provider IAM, verified provider mapping, limits and required selection audit run before any scoped upstream stream or client delta frame. Deltas use the authorized client model alias and awaited output callback.
- A complete validated attempt records usage and a success audit before the composition returns final usage and `[DONE]` frames. Missing/invalid usage is retained in accounting without fabricated client counters.
- Denial, upstream/output failure, invalid trusted outcome and required usage/audit failure return no terminal success frames. Possibly billed failures use the existing failed-attempt record and audit path. The [HTTP composition](../contracts/delegated-http-stream.md) implements public delegated text streams, bounded delivery and interruption audit; direct-provider streams remain open. See [plan](plans/206-delegated-text-stream.md) and [contract](../contracts/delegated-text-stream.md).

## HTTP client disconnection

- A client disconnect before response creation aborts the Fetch Request signal. Interrupted uploads and disconnects during progressive response delivery do the same; downstream loss cancels the active response body.
- A normally completed response does not abort the signal. The bridge removes lifecycle listeners and never writes a JSON fallback to a destroyed socket or after streaming headers.
- This socket boundary does not enable chat streaming or replace required usage and interruption audit. See [contract](../contracts/http-client-disconnection.md).

## Internal OpenRouter stream cancellation

- Already aborted and credential-await cancellation prevent HTTP and billable attempt creation. A pending fetch or stalled body abort is safe, possibly billed once dispatched, and never retried.
- Cancellation after headers keeps response-started metadata, stops buffered delta delivery and cleans up reader locks/listeners. Caller reasons and provider content remain outside error, audit and usage metadata.
- The delegated composition records a dispatched cancellation as one failed attempt with unknown usage and emits no terminal success frames. Omitted signals and timeouts retain existing behavior. See [contract](../contracts/openrouter-stream-cancellation.md).

## Delegated client HTTP text streaming

- Both bases and the pinned SDK receive incremental delegated text frames only after authentication, model/provider IAM, verified mapping, limits and selection audit. Slow body consumers bound pending output to one frame.
- Pre-frame denials/failures retain safe JSON statuses. Started upstream, usage or required audit failures emit one sanitized SSE error, EOF and no DONE. Final usage/DONE follow successful required handoffs.
- Request/body cancellation stops pending writes and upstream work. Interrupted delivery emits metadata-only audit. Cancellation after accounting preserves one successful attempt without replay/duplicate accounting.
- Managed/tool streaming and unknown stream options reject before inference; non-streaming behavior remains covered. See [contract](../contracts/delegated-http-stream.md).

## Delegated stream usage options

- Both bases and the pinned SDK accept null/empty/true/false options on delegated streams. False retains final usage, required handoffs and all denial/limit/interruption controls; missing usage remains unknown.
- Malformed, unknown-field and non-null nonstream options reject before routing/secrets. Native requests retain frozen values across credential awaits.
- Source drift detects the request reference and nested option type/deprecation changes. See [contract](../contracts/stream-usage-options.md).

## Delegated stream fingerprints

- Both bases and SDK streamed text/terminal/final usage frames preserve exact string/null metadata and omission; source usage metadata may differ from prior text/terminal metadata.
- Malformed first/later values produce safe JSON/SSE failures with failed-attempt accounting and no DONE; IAM/limits and required audit/ledger controls remain enforced.
- Fingerprint framing text cannot inject SSE, and fingerprint values never appear in operational audit, ledger metadata or errors. Missing token usage still produces no fabricated usage frame. See [contract](../contracts/stream-fingerprints.md).

## Official SDK socket conformance

- The exact pinned official OpenRouter TypeScript SDK is exercised against actual local sockets on both bases, with deterministic fake upstream responses through the real delegated invoker.
- Streamed request controls, text/usage/termination, unknown usage and safe denial/failure cases retain security/accounting; upstream request contents and secrets never enter operational metadata.
- Actual SDK nonstream/discovery schema gaps are documented explicitly without fabricated metadata or complete-compatibility claims. See [plan](plans/224-official-sdk.md) and [contract](../contracts/official-openrouter-sdk.md).

## Compatible midstream error chunks

- /api/v1 started upstream/ledger/audit failures include delivered chunk identity and one index-zero content-free finish_reason:error choice. Numeric safe error/request_id remain; EOF and no DONE follow.
- Pre-frame invalid deltas retain JSON/status; invalid later deltas cannot replace delivered identity. Legacy /v1 has no added chunk fields.
- Callback metadata is frozen and contains only id/created/model. Actual SDK failures retain safe error messages, failed-attempt accounting and interruption audit. See [contract](../contracts/midstream-error-chunks.md).

## Unknown compatible completion fingerprint

- Omitted/undefined native fingerprints become null on /api/v1 normalized nonstream completions and deserialize in the pinned official SDK. Supplied exact strings/null survive; /v1 and native omission remain unchanged.
- Managed/delegated success returns clone rather than mutate response objects; opaque payloads, SSE and errors are unchanged. Native malformed failures, IAM/limits and required audit/ledger failures retain safe accounting. See [contract](../contracts/compatible-completion-fingerprints.md).

## Delegated streaming refusal outcomes

- Both chat bases and SDK streaming preserve exact refusal string/null/omission, content coexistence and content_filter termination, with successful usage persistence before final frames.
- Malformed first/later refusal values and substantive refusal in usage-only chunks fail safely with possible-billing accounting and no DONE.
- IAM/limits and required audit/ledger failure gates still apply; refusal text and framing tokens stay out of operational metadata/errors and cannot inject SSE. Missing usage stays unknown. See [contract](../contracts/stream-refusals.md).

## Logit-bias schema drift

- Source object/null, additionalProperties numeric type/format and key/count/value constraints cause drift; missing/malformed fields fail safely. Editorial annotations/unrelated source fields are ignored while literal defaults remain data.
- Version 7 requires an exact eighteen-field map and valid provenance/integrity. Rehashed missing/extra/malformed maps and stale versions reject. Runtime IAM/limits/audit/usage behavior is unchanged. See [plan](plans/220-logit-bias-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Streaming native finish reason scenarios

Delegated text streaming preserves exact optional native_finish_reason string/null on choices through both HTTP bases, including the actual repeated-finish usage event. Final metadata never falls back to earlier deltas, and empty-choice usage supplies none. Incomplete usage remains unknown to clients; malformed metadata fails safely even with incomplete usage. Canonical reasons, IAM, limits, required usage/audit gates and operational secrecy remain unchanged. Ordinary and terminal chunks, safe first/later failures, denial paths and actual OpenAI SDK retention are covered by [contract](../contracts/stream-native-finish-reason.md) and [plan](plans/266-stream-native-reason.md). Current official ChatStreamChoice and the pinned OpenRouter SDK omit this extension; SDK stripping and source coverage remain explicit gaps. Managed/tool streaming, full instance conformance and release gate #116 remain open.

## Delegated verbosity scenarios

Both chat bases accept optional nullable verbosity with low/medium/high/xhigh/max for delegated nonstream and text streaming. Capture and forward supplied values exactly without defaults; null is a local omission allowance. Invalid values reject before routing, and native Google Gemini rejects supplied non-null values before credentials; direct OpenAI supports low/medium/high and Anthropic maps all five levels to effort. Existing IAM, limits, required accounting/audit, fixed destination scope and operational secrecy remain unchanged. Public HTTP, immutable request, tool-history and SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/268-client-verbosity.md). Current official ChatRequest and pinned OpenRouter SDK omit this documented field; SDK stripping, native capability mappings and source drift selection remain explicit gaps. No complete compatibility claim; release gate #116 remains open.

## Direct OpenAI verbosity scenarios

Registered direct OpenAI nonstream chat forwards optional low/medium/high verbosity at top level on both HTTP bases. Null/omission inject no field/default; xhigh/max on direct OpenAI and non-null Gemini values reject before credentials; Anthropic maps all five levels to effort. Exact capture, sampling/output/tool controls, IAM, limits, required ledger/audit and safe possibly-billed failures remain effective. HTTP and actual SDK cases are covered by [contract](../contracts/client-verbosity.md) and [plan](plans/270-openai-verbosity.md). Model capability differences, Google mapping, native thinking/rich responses, managed streaming and OpenRouter source/SDK gaps remain explicit. Depends on PR #269; release gate #116 remains open.

## Direct Anthropic verbosity scenarios

Registered direct Anthropic nonstream chat maps optional low/medium/high/xhigh/max verbosity to output_config.effort through both HTTP bases. Null/omission inject no output_config/default; no beta header or thinking configuration is added. Preserve native output caps, sampling/instruction translation, immutable capture and IAM/limits/required ledger/audit controls. Model support differs; existing non-text/thinking blocks still fail safely with possibly-billed accounting. Tests cover HTTP, actual compatible SDK sockets and that response limitation. See [contract](../contracts/client-verbosity.md) and [plan](plans/272-anthropic-verbosity.md). Depends on #271/#269; Google/native stream/thinking response/source/SDK compatibility and release gate #116 remain open.

## Delegated reasoning effort scenarios

Both chat bases accept optional nullable reasoning_effort with max/xhigh/high/medium/low/minimal/none for delegated nonstream and text streaming. Capture and forward exact supplied values without defaults; approved model/provider scope, IAM, limits, output controls and required accounting/audit stay unchanged. Invalid values reject before routing, while direct Anthropic and unsupported Gemini values reject before credentials; direct OpenAI and the bounded Gemini subset map native fields. Actual SDK mapping and public-boundary cases are covered by [contract](../contracts/client-reasoning-effort.md) and [plan](plans/274-reasoning-effort.md). Fresh official OpenAPI and pinned SDK include max, unlike the shorter parameter overview. The current schema pin tracks reasoning_effort. Structured reasoning, other native mappings and richer request/history/response remain explicit gaps; request forwarding alone does not certify full reasoning compatibility. The direct OpenAI extension depends on PR #275; release gate #116 remains open.

## Direct OpenAI reasoning effort

Direct OpenAI forwards optional none/minimal/low/medium/high/xhigh/max as native reasoning_effort on nonstream requests through both bases. Null/omission inject no field or default; capture occurs once before credentials. Anthropic and unsupported Gemini non-null values reject before secrets, and managed streaming remains unsupported. IAM, Deny, limits, required audit/ledger and safe possibly-billed errors retain existing behavior. Model support/defaults differ; forwarding does not certify native reasoning response/history/usage capabilities or structured reasoning. See [plan](plans/278-openai-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Direct Gemini thinking levels

Direct Gemini maps optional minimal/low/medium/high to generationConfig.thinkingConfig.thinkingLevel without changing maxOutputTokens or other native settings. Null/omission add no thinking config/default; none/xhigh/max reject before credentials. No budget or nearest-level alias is invented. Models support different levels and Gemini 2.5 requires separate budgets; upstream capability rejection remains safely accounted. Returned thought:true or malformed thought flags fail safely instead of merging thinking into visible text; absent/false flags retain ordinary text behavior. IAM, Deny, limits, required audit/ledger and billing uncertainty remain shared. Thinking signatures/history/token details and managed streams remain gaps. Anthropic reasoning-effort mapping and its interaction with verbosity remain unresolved. See [plan](plans/280-gemini-reasoning-effort.md) and [contract](../contracts/client-reasoning-effort.md).

## Trusted OpenRouter discovery metadata

- Complete administrator snapshots persist and deserialize through the exact official SDK socket client; empty IAM-filtered lists have count zero. Legacy/missing metadata behavior stays explicit.
- Alias and provider explicit Deny, disabled entries and both route kinds retain filtering; no secret/limit/inference/usage ports run. Filtered counts do not leak hidden aliases.
- Partial/unknown/malformed snapshots, including disabled or denied entries, fail safely before a partial listing. Required audit failure suppresses metadata; mutation during audit cannot alter client output. SQL reads and route resolution reject invalid stored snapshots.
- Metadata prices/capabilities are informational, never billing/routing authority. Source refresh, broader query filters and complete external-client conformance remain open; bounded paging is covered below. See [contract](../contracts/model-discovery-metadata.md).

## Compatible model-list paging

- Actual official SDK iteration handles explicit/default/null-offset requests, exact multiples with a terminal empty request and a 501-model no-argument response. No-query full listing and legacy query rejection remain covered.
- Denied/disabled/provider-denied aliases never consume offsets or leak counts/links; both route kinds retain explicit Deny. Complete invalid out-of-page configuration and required audit failure suppress successful responses.
- Malformed/duplicate/unknown/unsafe query values reject before catalog reads with safe audit; anonymous requests reject before query/catalog access. Relative links never use the incoming host.
- Every SDK page reevaluates current IAM; newly denied metadata disappears. Cross-request snapshot stability and broader filters remain open. See [contract](../contracts/model-list-paging.md).

## Official SDK function-tool lifecycle

- Actual SDK sockets on both bases and both supported route kinds serialize function declarations, named choice and parallel controls, deserialize exact call IDs/names/arguments, and send returned calls with complete text-only results to obtain a final text response.
- Each inference request authenticates/checks limits and records separately attributed usage. Fresh authentication, explicit model/provider Deny, limits and required selection audit prevent a second dispatch; orphan results reject before route lookup.
- Malformed upstream calls fail with safe possibly-billed accounting. Required outcome-audit failure suppresses success after upstream usage persistence. Operational metadata excludes credentials, prompts, tool arguments/results and response content. See [contract](../contracts/official-sdk-tools.md).

## Referenced finish-reason schema drift

- Changing enum membership, nullability/type, constraints, unknown-value extension or literal defaults causes drift even when ChatStreamChoice.finish_reason keeps the same reference. Editorial annotations and unrelated definitions remain ignored.
- Missing/malformed source definitions and rehashed invalid selected maps fail safely. Version 8 retains eighteen request fields and exactly seven selected definitions, rejects versions 1..7 and preserves prior projections/provenance. No runtime reason is newly accepted. See [plan](plans/236-finish-reason-schema.md).

## Delegated streaming reasoning deltas

- Both bases and official SDK sockets preserve reasoning string/null/omission, Unicode/framing text, content/refusal coexistence and complete/unknown usage with include_usage:false. Final usage never replays reasoning.
- Malformed first/later reasoning fails safely with possible-billing accounting and no terminal success; substantive reasoning on a final usage-only event rejects instead of disappearing. reasoning_details stays unsupported.
- Authentication/IAM/limits and required audit/usage failure gates remain effective. Reasoning text stays out of operational metadata, errors and completed summaries. See [contract](../contracts/stream-reasoning.md).

The independent SSE encoder rejects substantive or malformed reasoning on injected usage events before missing-token early returns, preserves absent/null/empty markers without transcript replay, and projects the same once-captured delta value it validated. See [review correction](plans/238-stream-reasoning.md).

## Non-streaming assistant reasoning content

- Both supported route kinds/prefixes preserve omitted/null/empty/Unicode reasoning on already-valid text/refusal/filter/tool responses. Empty length-terminated text remains valid; nonempty scalar reasoning with stop/length permits null/missing content, normalized to null. Empty/null scalar reasoning and detail metadata alone do not grant success; validated nonempty detail payloads follow the detail-only allowance below. Malformed content still rejects.
- Malformed values fail safely after dispatch with failed possible-billing accounting and no content in errors/metadata. Fresh authentication, explicit model/provider Deny, limits and required selection/outcome audit/usage failures retain delivery gates. Missing usage stays unknown.
- Actual official SDK sockets receive omitted/null/string reasoning on both bases and supported route kinds. No native/request/structured reasoning support is claimed. See [contract](../contracts/nonstream-reasoning.md).

## Nonstream response source drift

Required-field, fingerprint nullability, choice references and assistant content/reasoning/refusal/tool-call structure changes cause drift even when references remain unchanged. Editorial annotations remain ignored and literal defaults remain data. Missing/malformed paths or selected definitions, rehashed incomplete/extra/malformed maps and stale versions 1..8 reject safely. Version 9 preserves prior projections and source provenance. See [plan](plans/242-response-schema.md).

## Chat usage source drift

Token counter type/required/bounds, inline cached/reasoning details, nullable cost/format, cost/server-tool references and counters cause drift. Annotation-only and unrelated native usage changes remain ignored; literal default keys remain data. Missing/malformed source definitions and rehashed absent/incomplete/extra/malformed maps fail safely. Version 10 rejects versions 1..9 and preserves every prior projection. See [plan](plans/244-usage-schema.md).

## Compatible nonstream usage availability

Actual official SDK sockets accept missing/partial/invalid normalized usage on /api/v1 with usage omitted and exact text preserved. Complete/zero counters survive; /v1 sparse counters and ledger missing/partial/invalid states remain. Managed/delegated and native normalization, immutable projection, authentication/model-provider Deny/limits and required ledger/outcome-audit failures retain public-boundary security and privacy behavior. See [plan](plans/246-compatible-usage.md).

## Nonstream service tier metadata

Both public chat bases and pinned SDK sockets preserve exact service-tier string/null/omission in text/refusal/filter/tool outcomes. Malformed values fail safely with failed-attempt/possibly-billed accounting. Denials, required ledger/outcome-audit failures and metadata privacy remain shared. Scalars are captured once; native unrelated fields stay omitted and client tier controls reject before dispatch. See [plan](plans/248-service-tier.md).

## Delegated stream service tier metadata

Both bases and actual official SDK sockets preserve exact streamed tier string/null/omission with safe JSON framing and independent final usage metadata. Missing usage emits no invented frame. Malformed first/later values fail safely with possible-billing accounting and no DONE; denial/limit/required ledger/audit gates remain. Callback identity and operational metadata contain no tier. See [plan](plans/250-stream-service-tier.md).

## Delegated min-p sampling subset

Both prefixes and actual OpenRouter/OpenAI SDKs preserve min_p zero/fractions/one on delegated nonstream and text-stream requests; null/omission retains defaults. Malformed HTTP/native/nonfinite values reject before routes/secrets, unsupported direct mappings fail before transport, and single-read/credential-await capture remains immutable. Denial/limits/required ledger/audit and safe transport accounting remain shared. Source pin does not yet select min_p. See [plan](plans/252-min-p.md).

## Min-p request source drift

Changes to min_p type/nullability/format, future bounds and literal defaults cause drift. Annotation-only changes are ignored. Missing/malformed sources, rehashed missing/extra/malformed field maps and stale versions 1..10 reject safely; all prior selections remain unchanged. See [plan](plans/254-min-p-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated top-a sampling subset

Both prefixes and actual OpenRouter/OpenAI SDKs preserve top_a zero/fractions/one on delegated nonstream and text-stream requests; null/omission retains defaults. Malformed HTTP/native/nonfinite values reject before routes/secrets, unsupported direct mappings fail before transport, and single-read/credential-await capture remains immutable. Denial/limits/required ledger/audit and safe transport accounting remain shared. Source pin does not yet select top_a. See [plan](plans/256-top-a.md).

## Top-a request source drift

Changes to top_a type/nullability/format, future bounds and literal defaults cause drift. Annotation-only changes are ignored. Missing/malformed sources, rehashed missing/extra/malformed field maps and stale versions 1..11 reject safely; all prior selections remain unchanged. See [plan](plans/258-top-a-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated repetition-penalty sampling subset

Both prefixes and actual OpenRouter/OpenAI SDKs preserve repetition_penalty zero/fractions/one/two on delegated nonstream and text-stream requests; null/omission retains defaults. Malformed HTTP/native/nonfinite values reject before routes/secrets, unsupported direct mappings fail before transport, and single-read/credential-await capture remains immutable. Denial/limits/required ledger/audit and safe transport accounting remain shared. Source pin does not yet select repetition_penalty. See [plan](plans/260-repetition-penalty.md).

## Repetition penalty request source drift

Repetition penalty type/nullability/format, future constraints and literal defaults cause drift. Annotation-only changes are ignored. Missing/malformed sources, rehashed invalid exact fields and versions 1..12 reject; all prior selections remain unchanged. See [plan](plans/262-repetition-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Nonstream native finish reasons

Both HTTP bases retain absent/null/empty/Unicode raw native reasons across text/refusal/filter/tool outcomes. Malformed values fail safely after dispatch with possibly-billed accounting. Security and required audit/ledger gates, single capture and canonical reason rejection remain covered; native mappings do not synthesize metadata. See [plan](plans/264-native-finish-reason.md) and [contract](../contracts/native-finish-reason.md).

## Reasoning-effort structural drift

The offline gate accepts the reviewed version-14 pin and rejects stale versions 1..13 or rehashed invalid field maps. Enum/type/nullability/default/required/extension changes produce drift; annotations remain ignored and literal defaults remain data. See [plan](plans/276-reasoning-effort-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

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

## Bounded JSON-schema response formats

- Both compatible bases and actual OpenAI/OpenRouter SDK sockets forward required name, optional schema/description and omitted/null/boolean strict exactly on direct OpenAI/delegated OpenRouter. Existing delegated streaming retains schema payload and one final usage event; managed streaming remains unsupported.
- Nested schemas are frozen before asynchronous credentials; cycles, accessors, sparse arrays, unsupported objects, malformed envelopes, invalid names and depth/node budget violations reject before dispatch. Extra controls reject before routing. No schema reference URL is fetched.
- Unsupported direct Anthropic/Gemini reject before secrets without provider usage. Authentication, explicit Deny, limits and required audit/ledger failures retain safe delivery gates; upstream failures retain per-attempt accounting without schema text/key exposure.
- No local output conformance, repair, capability-aware routing or complete schema traversal is claimed. See [contract](../contracts/client-response-formats.md).

## Referenced JSON-schema format drift

- With unchanged response_format parent references, changes inside ChatFormatJsonSchemaConfig or ChatJsonSchemaConfig cause drift, including wrapper enum/reference, name bounds, required lists, description type, schema object/additionalProperties and strict nullability/default.
- Annotation-only/unrelated format changes remain ignored. Annotation-like properties and literal default data remain structural. Missing/malformed source definitions and rehashed invalid exact maps reject safely; versions 1..15 reject.
- Version 16 preserves every prior selected structure and source digest. Offline checks never fetch/rewrite the pin; explicit live checks retain fixed-host credential-free bounds. This is structural coverage, with prose-only name restrictions and full instance/output conformance remaining distinct gaps. See [contract](../contracts/openrouter-schema-drift.md).

## Optional JSON-schema config schema

- Both bases preserve a named config with schema omitted or supplied empty object as distinct payloads, with strict omission/null/boolean and optional description intact. Official OpenAI/OpenRouter SDK sockets cover nonstream and existing delegated streaming.
- Caller mutation during secret awaits cannot add an omitted schema to the captured payload. Supplied null/boolean/array/non-JSON or explicit own undefined remains invalid before credentials; extra/name guards remain unchanged.
- Schema omission retains authentication, IAM/Deny, limits, required audit/ledger and safe possibly-billed upstream failure handling. Unsupported native Anthropic/Gemini fail before credentials without fabricated usage. No output enforcement or provider/model acceptance is promised. See [plan](plans/300-optional-config-schema.md) and [contract](../contracts/client-response-formats.md).

## Detail-only nonstream reasoning

- Both supported route kinds/prefixes accept stop/length with null/omitted content and validated nonempty summary/text/encrypted data, normalizing omitted content to null. Exact immutable details, finish reason, client alias and missing/complete usage remain preserved.
- Empty/null payloads and signature/identity/format/index-only metadata never grant success. Malformed content/detail/tool/finish semantics reject safely after dispatch with possibly-billed accounting. Inherited detail fields cannot grant unprojected success.
- Both actual SDKs cover both socket bases. Once-captured detail getters remain immutable; authentication/model-provider Deny/limits and required audit/usage failures retain their delivery gates. No opaque payload decryption, signature verification, token inference or operational detail exposure occurs. See [contract](../contracts/nonstream-reasoning-details.md) and [plan](plans/302-detail-only-reasoning.md).

## Scalar assistant reasoning history

- Both bases preserve omitted/null/empty/Unicode scalar reasoning on delegated assistant text/text-parts history. Ordinary missing/null assistant content normalizes to null independently of substantive reasoning. Complete function-call/result histories retain the scalar without changing pending-ID rules or executing tools.
- Malformed values, reasoning on non-assistant roles and incomplete tool groups reject before routes/credentials. Direct OpenAI/Anthropic/Gemini reject all supplied scalar markers before credentials; native mapping remains open.
- Once-captured getters and secret-await mutation cases preserve immutable values. Actual OpenRouter SDK sockets continue history over both nonstream/text-stream bases with one final usage event. Authentication, independent model/provider Deny, limits, required audit/ledger and failed-attempt accounting retain their gates without operational text/key disclosure. See [contract](../contracts/client-reasoning-history.md).

## Delegated assistant reasoning details history

Delegated OpenRouter accepts assistant reasoning_details history with validated summary/text/encrypted arrays on both chat bases, including existing ordinary text streams and nonstream complete function groups. Preserve omission, empty arrays, opaque payloads/signatures, nullable metadata and item order in immutable snapshots before asynchronous routing. Ordinary null/missing assistant content is accepted independently of scalar or detailed payloads under the delegated no-text history contract. Malformed/non-assistant fields and incomplete tool results reject before routing; all direct providers reject supplied details before credentials. Authentication, complete destination IAM/Deny, limits, required persistence and safe failure accounting remain shared; history never enters operational records/errors. No decryption, authenticity, token inference, server tools, tool streams or native mapping is enabled. Actual SDK sockets replay returned details through both bases; full #116 certification stays open. See [plan](plans/306-assistant-reasoning-details-history.md) and [contract](../contracts/client-reasoning-details-history.md).

## Message history source drift acceptance

Pin/projector version 17 explicitly selects ChatMessages and complete system/developer/user definitions in addition to all previous structures and already-selected assistant/tool schemas. Unchanged-parent role/union/discriminator/content/required/configuration-reference changes cause drift; editorial and unselected rich/configuration changes stay ignored. Missing/malformed source containers, rehashed invalid exact maps and older versions reject. The credential-free fixed-host refresh preserves prior selections and documents unrelated full-source changes. No runtime support, IAM, secret, usage or audit behavior changes; rich/configuration recursion and full external-client certification remain open. See [plan](plans/308-message-history-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated reasoning summary acceptance

Both chat bases accept an optional reasoning object with optional summary auto/concise/detailed/null for delegated OpenRouter nonstream and existing ordinary text streams. Preserve omission, empty object and null summary without defaults. Immutable single captures precede routing/credentials; malformed/unknown keys and values reject early. Top-level reasoning_effort and nested effort follow the bounded alias rules below; legacy inclusion, budget, exclusion and activation follow their documented subsets below. All direct providers reject supplied configurations, including {}, before secrets. Shared authentication, full destination IAM/Deny, limits, required audit/usage, safe possible-billing outcomes and operational privacy remain intact; stream final success still requires persistence. Actual SDK sockets cover both bases/modes and effort coexistence. Forwarding does not guarantee summaries, authenticate history, infer costs or enable native/tool streams. Pin v18 now selects the reasoning request field and summary enum; broader controls and complete #116 certification remain open. See [plan](plans/310-reasoning-summary.md) and [contract](../contracts/client-reasoning-summary.md).

## Reasoning summary source drift acceptance

Pin/projector v18 selects ChatRequest.reasoning and ChatReasoningSummaryVerbosityEnum, preserving all prior structures. Unchanged-parent summary enum/reference/null/default/constraint/extension and inline required/effort changes cause drift; annotations remain ignored while literal data remains structural. Malformed/missing source containers, invalid rehashed exact maps and older versions reject. The explicit fixed-host refresh preserves the prior source digest; offline checks do not fetch or rewrite pins. Runtime scope, destination IAM, credential access, audit and accounting are unchanged. Broader nested controls, native mapping and full instance/external-client certification remain open. See [plan](plans/312-reasoning-summary-schema.md) and [contract](../contracts/openrouter-schema-drift.md).

## Delegated nested effort acceptance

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

For #395, successful managed Anthropic native text streams finish with alias-projected chunks and cumulative aggregate usage on /v1 and /api/v1. Actual OpenAI and OpenRouter SDKs consume the controlled native stream. Authentication, model/provider Deny, limit and absent-capability cases prevent credential lookup. Stored direct/dual registrations generate the adapter and replace runtime overrides. Newly attached stored provider Deny applies before another key lookup. Required usage/outcome-audit failures and partial native errors withhold successful DONE; SDK disconnect cancels the native body and records billed uncertainty. Native functions, reasoning/server tools and live certification remain open.

## Managed Gemini public text streaming

Add bounded native Gemini text SSE validation, an explicit registered Google streaming transport and generated managed text dispatch through both API bases and persisted direct/dual composition. Preserve exact approved version scope, stable response identity, native output caps, authentication, model/provider Deny, limits, required usage/audit and cancellable backpressure.

See [plan](plans/398-gemini-managed-stream.md) and [contract](../contracts/gemini-managed-stream.md). Exact native version identity and final reported Google totals are required; functions/thoughts/signatures/server tools and full #116 remain open. Pin v19 is unchanged.

For #398, Google native SSE text streams succeed through both API bases and actual OpenAI/OpenRouter SDKs, with stored direct/dual registration, capped native generationConfig, ignored runtime overrides and fresh stored provider Deny before another secret lookup. HTTP/frame/sequence/error failures, callback and actual SDK cancellation, authentication/model/provider/limit gates, required usage/audit failure and content-free operational metadata remain covered. Missing native totalTokenCount remains partial in the ledger and has no fabricated client usage frame; a supplied total including hidden thinking is preserved. Unsupported functions/thought/signature/grounding content and advanced finish/block categories remain explicit gaps.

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

For #414, Pinned installed-client validation npm run compatibility:opencode -- /Users/jungwon/.opencode/bin/opencode passes fifty probes: ten delegated/OpenAI cases, thirty-six managed OpenAI/Anthropic/Google cases including follow-up Deny, and four Google signature probes across both bases. Forty-six ordinary/Deny/cancel probes, two intentionally bounded default-signature loss probes and two configured signed successes are separately verified. Configured Google probes execute read, preserve exact signature replay and render final completion. Default probes verify unsigned native replay and failed possibly-billed missing accounting before deliberate five-second termination; they do not certify default signed success or a final client error. The default CI socket/process suite passes sixty-three cases, including thirty-seven added regressions. This is fixture conformance, not live-provider certification.

## Gemini informational cached and reasoning usage

For #416, supported managed Google nonstream text/safety/function completions and text/function streams preserve supplied cachedContentTokenCount as prompt_tokens_details.cached_tokens and thoughtsTokenCount as completion_tokens_details.reasoning_tokens on both chat bases. Accept nonnegative safe integers including zero; native absent/null/invalid categories remain omitted independently. Ignore native modality/tool/cost fields and OpenAI-shaped groups. Capture immutable allowlisted snapshots.

Preserve native aggregate availability and reported totals without derivation, sum/subset inference, cached subtraction or thought addition. Details alone cannot manufacture usage. Compatible nonstream /api/v1 omits incomplete usage; legacy sparse usage remains available. Final streams take details only from terminal usage or its allowed replacement tail, never earlier snapshots or merged groups, and emit final usage/DONE only after required ledger/audit persistence. Existing IAM, limits, registered hosts, cancellation and per-attempt aggregate accounting remain shared; categories are client-only and stay out of operational records.

No thinking/default/eligibility, cached-content request, native thought-body, category ledger, SDK or schema pin change. Anthropic/modality/server-tool categories, detailed billing, full #116, live-provider certification and unresolved #7 remain open. See [plan](plans/416-gemini-token-details.md) and [contract](../contracts/gemini-token-details.md). Source: [Gemini UsageMetadata](https://ai.google.dev/api/generate-content#UsageMetadata).

## Anthropic cache-aware native usage

For #418, managed Anthropic nonstream text/refusal/functions and text/function SSE include reported disjoint cache_creation_input_tokens and cache_read_input_tokens in native prompt normalization once, then derive prompt+output total within safe integer bounds. Expose valid cache reads/writes as optional prompt_tokens_details.cached_tokens/cache_write_tokens without adding projected categories again. New per-attempt aggregate ledger records receive the corrected totals; category fields stay client-only and establish no billed-cost authority.

Both cache fields wholly absent retain the historical bounded input/output-only mapping, which does not certify complete cache reporting. If initial/nonstream cache reporting is present, missing/null components leave prompt/total unavailable; malformed/overflow counts or sums make prompt invalid. Known cache details alone cannot manufacture input or total usage. Stream input/cache counters preserve prior values across omitted/null deltas and replace supplied nonnull cumulative updates, never sum event snapshots. Final output comes from the latest message_delta, without initial-estimate fallback.

Shared authentication, complete model/provider IAM/Deny, limits, fixed hosts, cancellation, privacy and required usage/audit before final usage/DONE remain enforced. Historical records, pricing, cache requests/defaults, thinking/models, schema/SDK pins, live-provider certification, full #116 and unresolved #7 remain outside this bounded fix. See [plan](plans/418-anthropic-cache-usage.md) and [contract](../contracts/anthropic-cache-usage.md). Sources: [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) and [official accumulator](https://raw.githubusercontent.com/anthropics/anthropic-sdk-typescript/main/src/lib/MessageStream.ts).

## Nonstream token log probabilities (#420)

On both client bases, managed OpenAI/delegated OpenRouter accept nullable nonstream logprobs/top_logprobs controls, retain false/zero and require true with top_logprobs 0..20. Preserve valid absent/null/content/refusal token probability groups and exact alternatives/bytes in text/refusal/function completions and installed SDKs. Immutable capture and documented local shape/bounds reject malformed controls before route work and malformed opened responses with safe possibly-billed accounting. Native Anthropic controls reject before credentials; #424 extends supported streaming paths and #426 adds nonstream Gemini normalization. Authentication, complete model/provider Deny, limits, audit/usage handoff failures and operational content privacy stay effective. Missing usage cannot be fabricated from probabilities. Remaining native probability mappings and full instance/client validation remain #116 gaps. See [contract](../contracts/nonstream-logprobs.md).

## Chat probability structural drift (#422)

Version 20 selects exactly nullable logprobs/top_logprobs and whole ChatTokenLogprobs/ChatTokenLogprob, retaining all prior targets. Detect nested content/refusal/bytes/alternatives/required/default/extension changes under unchanged choice references. Ignore annotations while preserving annotation-named properties and literal data. Missing/malformed selected source containers, stale versions and rehashed invalid exact maps fail safely. Fresh source/projection digests and all earlier selections must be verified. The guard itself introduces no runtime/native/stream enablement or source-fabricated numeric/dependency bounds. See [contract](../contracts/logprob-schema.md).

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

- Offline compatibility checking verifies both chat and discovery pins without network. Live checking validates both before one fixed-host credential-free download; unchanged source reports both successes and drift identifies the selected subset with a nonzero exit. Invalid/unavailable data exposes fixed content-free errors and never changes either pin.
- Structural parameter schema/identity/location/required/serialization/extension changes detect drift or reject unsupported source shapes; missing/duplicate/malformed selections and stale/rehashed invalid exact maps reject safely. Parameter order, editorial annotations and unrelated queries/endpoints are ignored. Literal defaults and annotation-named properties remain selected.
- Pin actual source shapes: nullable integer offset with minimum0/default0; integer limit minimum1/maximum1000/default500; integer context minimum1; plain strings for both filters. No prose-derived text default/enum or local syntax bounds are invented. Shared fetch redirect/time/body/privacy tests and controlled CLI checks remain green. Preserve the version-30 chat pin and runtime discovery/IAM/audit behavior.
- Full instances/responses, inherited/ref targets, newly required unsupported queries, metadata/provider guarantees and complete #116 remain open. See [plan](plans/458-model-query-schema.md) and [contract](../contracts/model-query-schema.md).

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

- Given installed OpenCode 1.18.5 and isolated explicit text/image model metadata, attaching the synthetic PNG passes its image decoder and serializes omitted-detail inline content on both bases.
- Given any of delegated OpenRouter or managed OpenAI/Anthropic/Gemini, a successful image probe records at least one exact image request and renders the fixed final text; a fixed CLI title suppresses auxiliary title generation and every captured request must retain exactly one image.
- Given a streamed read call, OpenCode reads only fixture.txt, returns the correlated result, retains the PNG in native/delegated continuation and completes with fresh IAM/limits and successful usage.
- Given initial model/provider Deny, the client reports 403 and exit 1; limits, secrets, upstream and usage remain absent. Given fresh follow-up Deny, read completes but continuation inference and terminal success are prevented.
- Given bounded child termination during an image stream, native transport is cancelled and the attempt records failed possibly-billed missing usage without a terminal successful completion claim.
- Given changed payload, unexpected fields or dropped content, image assertions cannot certify preservation. Operational audit/usage contain no fixture image bytes, file paths, prompts/responses, tool results or credentials.
- Default CI verifies socket/config/assertion cases; the explicit installed-client gate adds 48 image probes to the existing fifty. No live inference, automatic discovery, signed-image combinations or complete #116 certification is inferred; #7 remains unresolved.

- A bounded header-only X-Session-Id request succeeds natively without a session_id body field; explicit native body identifiers still reject before secrets, including with an invalid unselected header. Selected overlong headers reject before route lookup. Delegated body/header precedence and captured values survive asynchronous mutation. Header-only native success, auth/IAM/limit denial, missing usage, upstream failure and required persistence failures preserve their existing controls.

## Authorized output modality lists (#472)

GET /api/v1/models accepts one comma-separated output_modalities value limited to `text` or standalone `all`. `text` selects any matching captured published output after enabled model AND final-provider IAM; missing/empty metadata cannot establish a match. `all` is a standalone sentinel imposing no modality condition; omitted filters preserve the complete current authorized chat-scoped list without an implicit text default. Reject empty/duplicate/unknown/non-text/case/whitespace items, mixed `all`, and repeated query keys before catalog reads. Duplicate rejection and finite vocabulary bounds are explicit local restrictions.

Retain conjunction with other fields, search/order/paging, full-list behavior above500, and fixed relative continuation links preserving validated list order. Each page reevaluates current catalog/IAM. Whole-catalog validation, required private audit, metadata capture, safe dependency errors and no inference/secret/limit/usage calls remain enforced. Installed OpenRouter1.4.18/OpenAI7.23.0 socket tests cover text/all, pagination and fresh Deny. All three source pins remain byte-identical; metadata freshness, broader discovery queries, full #116 and unresolved #7 remain open. See [plan](plans/472-model-output-filters.md) and [contract](../contracts/model-output-filters.md).

## All-member input and parameter filters (#474)

GET /api/v1/models accepts one comma string containing one to four distinct exact input modalities (text/image/audio/file) and one comma string containing one to64 distinct lower_snake_case parameter identifiers, each1..128 characters. Require every requested input and parameter in captured published metadata after enabled model AND final-provider IAM. Missing/empty metadata cannot establish capability. Output lists still match any; different fields combine conjunctively. Parameter all and unknown valid tokens remain exact identifiers, never ignored/wildcarded. Input all, duplicates, blanks, unknown input values, case/whitespace variants, excessive bounds and repeated keys reject before catalog reads.

Complete credential-free official pair queries in both orders matched singleton intersections and contained every requested member. This supports the bounded AND contract empirically; the plain-string source schema does not encode it. Local64 capacity, uniqueness/vocabulary and exact unknown-parameter behavior are explicit restrictions. Preserve omitted-filter behavior, all other search/order/paging semantics, complete filter-only lists, fixed relative continuations retaining ordered scalar lists, fresh page IAM, whole-catalog validation, required private audit and no inference/secret/limit/usage calls. Installed SDK sockets and public boundaries cover success, Deny and failure. All three pins remain unchanged; metadata freshness, selected-provider capability, other query fields, full #116 and unresolved #7 remain open. See [plan](plans/474-model-capability-lists.md) and [contract](../contracts/model-capability-lists.md).

## Administrator-published descriptive metadata (#476)

Complete model snapshots may include own optional description strings of 0..8192 UTF-16 units and expiration_date/knowledge_cutoff strings of 0..256 units or null. Preserve exact whitespace, empty strings, explicit date null and omission; reject supplied undefined, wrong scalar types and excessive bounds safely. Dates remain opaque informational strings: they do not automatically disable aliases, change approved routes or expand search/order. Required metadata fields remain required.

Public and installed OpenRouter 1.4.18/OpenAI 7.23.0 socket tests cover exact strings/null/omission, UTF-16 boundaries, invalid scalars, current IAM/Deny, paging, legacy/basic rows and required failures. Getter capture, inherited omission and audit mutation retain immutable output. PostgreSQL fake route/list reads and migrated PGlite JSONB round trips cover safe malformed rejection, unchanged past-expiration routing, no backfill and the existing storage cap. Descriptive values never enter operational errors/events or establish capability, billing or routing authority. See [plan](plans/476-model-descriptive-metadata.md) and [contract](../contracts/model-descriptive-metadata.md).

## Informational model identifiers (#478)

Public and installed OpenRouter 1.4.18/OpenAI 7.23.0 sockets preserve known/future/empty/blank strings, Hugging Face/instruction null and omission while rejecting tokenizer null and invalid/oversized own values safely. Verify exact UTF-16 boundaries, model/provider/implicit Deny, fresh paging policy, authentication order, hidden malformed entries, required failures and unchanged basic/legacy/search/capability behavior. Root/nested getters are captured once, inherited getters are never read, thrown getters stay private and audit mutation cannot change output. PostgreSQL list/route snapshots remain frozen and preserve approved routes; migrated JSONB tests retain no-backfill behavior and the existing 64 KiB cap. See [plan](plans/478-model-identifier-metadata.md) and [contract](../contracts/model-identifier-metadata.md).

## Reasoning and alias discovery metadata (#480)

Public and actual pinned SDK sockets preserve mandatory true/false, optional booleans, nullable/omitted/open effort values, empty/duplicate/null-member arrays, exact alias text and SDK camelCase mappings. UTF-16/count limits, malformed/unknown/incomplete objects, array holes, inherited required fields, hidden entries and thrown getters reject privately. Verify authentication order, implicit/model/provider Deny, required dependency failures, legacy/basic shapes, unchanged search/capability behavior and fresh page IAM. Root/nested/item getter capture and audit mutation preserve output; PostgreSQL list/route snapshots are deeply frozen, retain approved routes, and migrated JSONB preserves values, no-backfill behavior and the existing cap. See [plan](plans/480-model-capability-metadata.md) and [contract](../contracts/model-capability-metadata.md).

Effort snapshots capture the validated length and bounded own indices once; inherited fillers cannot satisfy array holes and supplied iterators are not executed. These extra boundary regressions preserve exact effort ordering/null/duplicates.

## Informational model benchmarks (#482)

Public and installed OpenRouter 1.4.18/OpenAI 7.23.0 sockets preserve exact finite scores/rates, nullable indices, signed safe-integer ranks, blank/Unicode labels, empty arrays, duplicate rows and order with raw/camelCase mappings. Validate 64-row/256-UTF-16 boundaries; reject incomplete/unknown/nonfinite/oversized shapes, own undefined/null objects, fractional/unsafe ranks and holes even with inherited fillers. Verify authentication before catalog, implicit/model/provider Deny, fresh page IAM, required failures, unchanged legacy/basic/search/capability/order and private operational data.

Root/nested/row/index getters and array length are captured once; inherited optional fields are omitted, supplied iterators are never invoked, thrown getters stay private and audit mutation cannot alter output. PostgreSQL list/route snapshots remain deeply frozen and retain approved routes. Migrated JSONB round trips preserve nullable indices/duplicates and no-backfill behavior; independently valid maximum rows/labels that exceed the existing aggregate 64 KiB cap are rejected without replacing the previous snapshot. See [plan](plans/482-model-benchmark-metadata.md) and [contract](../contracts/model-benchmark-metadata.md).

## Informational model pricing adjustments (#484)

Public and actual OpenRouter1.4.18/OpenAI7.23.0 sockets preserve finite signed/fractional/extreme discounts/conditions, exact decimal spelling, all override fields, empty/duplicate rows, blank/future/duplicate day labels, omission and SDK field mappings. Verify 64-row/day, 128-unit price and 256-UTF-16 day boundaries; reject supplied empty day arrays, null/undefined/nonfinite/malformed/unknown fields, holes and inherited required base prices privately, including disabled/denied catalog entries. Authentication precedes catalog; model/provider/implicit Deny, fresh page policy, required failures, private events/errors and basic/legacy/query/order behavior remain unchanged.

Root/price/condition/row/day/index getters and array lengths are read once; inherited optional getters stay unread, custom iterators never execute, inherited hole fillers reject, and audit mutation cannot alter output. Non-enumerable own required prices remain captured rather than omitted. PostgreSQL list/route snapshots remain deeply frozen, retain approved routes and fixed failures. Migrated JSONB preserves spelling/duplicates and no-backfill behavior; oversized aggregate snapshots reject without replacing the previous row. See [plan](plans/484-model-pricing-adjustments.md) and [contract](../contracts/model-pricing-adjustments.md).

## Pre-registered SSO identity binding cases (#486)

Verify migrated uniqueness/FK/restricted deletion, exact issuer/subject case/Unicode/whitespace matching, cross-issuer separation and multiple bindings for one principal without automatic creation. Current missing/inactive/service identities yield no human; next-call mapping/kind/active changes take effect. Public reader tests cover own field/getter capture, source mutation across SQL awaits, frozen parameterization, ignored forged caller state, malformed/duplicate/mismatched results and fixed claim-free errors before SQL for invalid input. No JWT verification, policy grant, audit append or HTTP management flow is certified. See [plan](plans/486-sso-identity-bindings.md) and [contract](../contracts/sso-identity-bindings.md).

## Internal SSO token-management cases (#488)

Verified bound active humans can issue/revoke through persisted current IAM and required audit; unverified/unbound/inactive/service identities cannot reach management SQL or nominate actor/owner/policies. Verify fixed private input/authentication/dependency errors, required own getter capture, input/claim mutation across awaits, current binding/policy/attachment state, implicit/explicit Deny, audit/dependency failures, stored owner scope, exact human/service finite lifetime caps, explicit literal `"never"`, `lifetime_mode` audit on Allow and Deny issuance decisions, and unchanged atomic credential lifecycle behavior. Decisions/lifecycle events contain no raw access token or issuer/subject claims. Invalid input fails before verifier/SQL and failed auth appends no management decision. Use runtime-generated synthetic signed JWTs through the actual configured verifier and migrated PostgreSQL. Cover wrong signature/algorithm/key/type, missing or malformed mandatory claims, exact issuer/audience, one-hour temporal bounds/60-second skew, required auth_time and safe clock/configuration failures. Injected fixtures cover dependency faults. No public HTTP authentication is certified. See [plan](plans/488-sso-token-management.md) and [contract](../contracts/sso-token-management.md).

## Reusable SSO human authentication cases (#490)

Runtime-signed valid tokens resolve only to current exact pre-registered active human principals. Invalid token syntax/size/Unicode stops before verification/SQL; verifier rejection, binding absence and inactive/service state deny privately. Verifier throws/malformed identities and failed/malformed/ambiguous binding results expose fixed availability errors without claims or causes. Capture ports/getters once and preserve immutable reader parameters across awaits; next-call binding changes take effect. Authentication performs only binding SQL and no policy/mutation/audit/usage work. Existing gateway error imports and all SSO issue/revoke behavior remain compatible. See [plan](plans/490-sso-human-authentication.md) and [contract](../contracts/sso-human-authentication.md).

## Public SSO proxy-token management HTTP (#492)

POST /management/v1/proxy-tokens accepts exact {principalId, expiresAt} (nonnegative safe integer epoch milliseconds or literal `"never"`) and returns 201 {credentialId, token}; POST /management/v1/proxy-tokens/revoke accepts exact {credentialId} and returns 200 {revoked}. Combined/ambiguous expiry values reject 400. Separate configured/injected Fetch and unbound Node factories authenticate an API-specific RFC 9068 Bearer against the current pre-registered active-human binding before bounded UTF-8 JSON/body/query validation. Derive actor IDs internally and reload current direct/role IAM afterward. No administrator bypass, caller actor/cap fields or authentication cache is added.

All responses, including routing and Node fallback, use no-store and fixed safe errors. Authentication denial/failure must append anonymous management-auth-denied/management-auth-unavailable metadata to gateway_audit_events with only server ID, timestamp and issue/revoke operation; failure returns 503. Preserve current IAM/Deny, required decision audit recording `lifetime_mode` and atomic credential lifecycle events. After Allow/audit, past/equal-now or over human30/service90-day finite expiry has a safe typed lifetime error mapped to 400; explicit `"never"` skips only finite expiry comparison while retaining owner-kind lookup and clock validation; broken clock/owner/database remain 503. Unknown revoke denies; already-revoked tokens still require current owner IAM before revoked:false.

Migration `023` adds explicit never-expires lifetime storage and decision `lifetime_mode`; no proxy client API, provider/route, limits, usage or source-pin changes occur. Factories do not activate owned runtimes. Concurrent changes between reads are not revalidated. Request IDs only correlate; lost issuance responses can leave valid unseen tokens, so no automatic retries/deduplication are provided. Audited binding provisioning, deployment ingress configuration, key refresh/replay/introspection, full #116 and unresolved #7 remain open. See [plan](plans/492-sso-management-http.md), [plan](plans/1301-proxy-token-lifetimes.md) and [contract](../contracts/sso-management-http.md).

- Given missing/rejected SSO and an unread malformed body, record one anonymous operation event and return 401 before body or current IAM; verification/binding failure records unavailable and returns 503. Required anonymous audit failure takes precedence. No token, claims/body or false identity is reflected.
- Given valid SSO and forged actor/cap/request ID fields, invalid UTF-8, a body over 16 KiB or failed body stream, reject 400 without IAM/mutation. Server IDs replace caller correlation headers; invalid server IDs fail safely. Pre-dispatch cancellation prevents mutation.
- Given a current allowed actor, exact human/service expiry caps succeed; one millisecond over, past or equal-now fail 400 after persisted Allow with no lifecycle mutation. Explicit/default Deny and audit failures retain precedence. Missing/malformed owner and broken issuance clock remain 503.
- Given successful issuance/revocation, persist one atomic lifecycle event and return only selected success fields. A second revoke returns false after fresh IAM/audit; unknown owners and later Deny return 403. Failed credential/audit writes never claim success and preserve transaction rollback.
- Given real signed tokens and migrated DB through Fetch/Node sockets, observe next-request binding/activity/kind and policy changes. Node pre-handler failures also return fixed 503/no-store, while proxy bridge defaults remain unchanged.

## Owned SSO management runtime (#494)

- Given trusted host, port, PostgreSQL connection and RFC 9068 configuration, startup applies bundled migrations and serves only the existing issue/revoke management routes on a separate socket. A valid signed token bound to an active human can issue and revoke through current IAM and atomic audit; a later policy Deny takes effect on the next request.
- Missing SSO authentication returns a fixed 401/no-store after one anonymous management authentication audit, before any credential mutation. An inference path on the management listener returns 404/no-store.
- Invalid host/port stops before connection opening. Invalid registered-key configuration, migration and occupied bind fail safely and close an opened connection. Repeated close calls share one promise; active authentication audit completes before the connection closes. Existing inference runtimes do not start this listener. See [plan](plans/494-sso-management-runtime.md) and [contract](../contracts/sso-management-runtime.md).

## Schema CLI checks on supported Node 22.14 (#496)

The existing 17 offline and controlled-download CLI cases pass without global warning suppression on Node 22.14. Each conformance child disables only the experimental runtime warning and retains exact exit-code/stdout/stderr, private-error, request-bound and unchanged-pin checks. Production CLI commands and all three pins retain their behavior. Plain `npm run check` requires no `NODE_NO_WARNINGS` workaround. See [plan](plans/496-schema-cli-warnings.md).

## Benchmark model discovery sorting (#498)

Verify all four sort modes on managed/delegated catalogs and installed OpenRouter/OpenAI SDK sockets: selected index mapping, best ELO across arenas, missing/null/empty metadata, stable ties, zero/negative/extreme finite scores and unchanged omitted ordering. Combined filters and relative continuation fields retain order before pagination; pages reevaluate fresh model/provider IAM. Authentication precedes query/catalog work; malformed syntax and legacy queries reject early. Hidden/disabled malformed scores and required dependency/audit failure withhold the whole response privately. Audit-time score/catalog mutation cannot alter captured order/data, and scores/query values never enter operational events. No inference/secret/limit/usage calls occur. See [plan](plans/498-model-benchmark-sort.md) and [contract](../contracts/model-benchmark-order.md).

## Exact model price sorting (#500)

Verify ascending/descending base means, precise fractions, equivalent spellings, stable/missing ties, free prices, ignored discounts/overrides/optional components, maximum-length carry chains, huge finite sums and extreme underflow/exponent gaps. Compare deterministic bounded cases with an independent integer-unit oracle. Public and installed SDK sockets retain exact order, combined filters, continuation fields, model/provider/implicit Deny and fresh page policy; malformed/legacy queries reject before catalog reads after authentication. Hidden malformed prices and required catalog/audit faults fail privately. Audit-time source mutation cannot change captured order or original price text, and no price/query data reaches operational events or inference/secret/limit/usage ports. Existing benchmark/newest/context sorts remain green. See [plan](plans/500-model-price-sort.md) and [contract](../contracts/model-price-order.md).

## Benchmark discovery range filtering (#502)

Verify every index with lower/upper/equal bounds, all six together, inclusive edges, known zero versus absent/null, valid negative metadata, fractional/scientific/extreme finite numbers, maximum-length input and documented numeric underflow. Raw and installed OpenRouter/OpenAI SDK requests compose filters, sort and canonical fixed relative pages on managed/delegated catalogs. Invalid syntax/duplicates/reversed pairs and legacy queries reject after authentication before reads. Model/final-provider/implicit Deny and fresh continuation policy withhold inaccessible counts. Hidden malformed scores, catalog/audit failures and audit-time source mutation preserve private failure and immutable output. Query pin v3 retains reviewed historical projection digests, checks six numeric/null shapes and offset nullable marker drift, and rejects stale versions and malformed/missing/duplicate/inherited targets. See [plan](plans/502-model-benchmark-ranges.md) and [contract](../contracts/model-benchmark-ranges.md).

## Root-relative model detail metadata (#504)

Raw HTTP and installed OpenRouter/OpenAI SDKs preserve exact relative path/query/fragment strings on managed/delegated discovery and current-policy pages. Check the length boundary and absolute HTTPS regression; reject authority paths, backslashes, raw whitespace/control characters, document-relative text, unsupported schemes, credentials and malformed values even in disabled/out-of-page metadata. Model/provider/implicit Deny, authentication ordering and required catalog/audit failures remain private. One-time getter capture and audit-time mutation retain original strings without using caller host headers. Fake SQL and migrated JSONB exercise list/route capture, unchanged candidates and safe invalid storage. Listing touches no inference/route/secret/limit/usage ports and emits no link values in operational events/errors. See [plan](plans/504-relative-model-links.md) and [contract](../contracts/model-details-links.md).

## AI SDK nonstream parallel tools (#546)

- On both chat bases and all four route adapters, actual pinned generateText executes two client functions with distinct arguments and completes a two-request final answer. Reverse execution completion preserves exact native call IDs/arguments/result pairing.
- Every continuation authenticates and evaluates fresh model/provider policy before limits and upstream credentials. Provider Deny after local execution prevents a second upstream call and leaves only the first successful usage attempt.
- Auth/implicit/model/provider Deny, limits and selection audit failure deliver no executable calls. Required outcome audit/usage failure after upstream execution also withholds the initial JSON tool response; no client function runs. Persisted successful usage before an outcome-audit fault is retained rather than rewritten as no upstream work.
- Separate request IDs and original per-attempt totals remain in the server ledger. For controlled 2/3/reported 7 counters, pinned AI SDK summaries recompute5 per step while raw HTTP and ledger retain 7. This difference neither changes server accounting nor establishes billed cost.
- Operational records/errors exclude tool inputs, outputs, prompt/response text and tokens. No source pins, dependency versions, production code or persistence schemas change. Signed Gemini/richer workflows and complete compatibility remain unclaimed under #116; unresolved Jev #7 is unchanged.

See [plan](plans/546-ai-sdk-nonstream-tools.md), [contract](../contracts/ai-sdk-client-workflows.md#nonstream-parallel-continuations-546) and [reproduction](ai-sdk-conformance.md#nonstream-parallel-tool-reproduction-546).

## Nonstream upstream Retry-After (#548)

- Both bases/four adapters preserve a canonical valid delta-seconds Retry-After from upstream 429/503 on their existing 502 upstream_failed response. Zero/leading zeros/max-safe values pass; missing/invalid/date/comma/repeated/unsafe/oversized/private values are omitted. Other statuses/success and unrelated provider headers never receive forwarding authority.
- Failed-attempt usage and required outcome audit must both complete before the hinted response settles. Failure of either handoff returns its existing503 without a hint. Existing missing/possibly-billed records remain intact.
- Authentication, implicit/explicit model/provider Deny, limits and selection-audit failures prevent upstream credential access and emit no hint. Fresh retries retain normal controls. Managed fallback success clears earlier hints; an unhinted terminal failure has no stale hint, while a hinted terminal attempt uses only its own value and retains duplicate-accounting flags.
- Malformed/unrelated custom failure metadata and serializer inputs cannot inject header text. Audit/ledger/public JSON exclude hints, upstream error text and credentials.
- Actual pinned OpenAI/OpenRouter/AI SDK sockets receive the canonical header on all routes/bases with no automatic retries. Streaming, precise status/cause parity, HTTP dates, live provider/SDK backoff guarantees, full #116 and unresolved #7 remain outside scope.

See [plan](plans/548-upstream-retry-hints.md) and [error contract](../contracts/openrouter-error-schema.md#bounded-nonstream-retry-after-548).

## Actual AI SDK inline PNG inputs (#550)

- Actual pinned generateText/streamText sends application-owned PNG bytes between text parts through both chat bases and delegated OpenRouter/direct OpenAI/Anthropic/Gemini. Exact captured native/compatible history preserves MIME, bytes and order without wire rewriting.
- The synthetic probes permit no media URL downloads and limit provider fetch to the configured local endpoint. They certify inline bytes only; no default remote-URL behavior, pixel validation or live vision capability is inferred.
- Auth/implicit/model/provider Deny, limits and selection audit failure prevent provider calls/secret lookup. Required usage/outcome audit failure withholds the initial nonstream completion or actual final stream usage/DONE. Client finish events remain insufficient persistence evidence.
- Cancellation after streamed content interrupts the upstream and preserves failed possibly-billed accounting. Input image bytes, prompt text and credentials stay outside operational records/errors; explicit complete aggregate counters remain unchanged and do not establish billed cost.
- No production source, pins, dependencies or storage change. Existing image MIME/size/count/detail contracts remain; their complete actual-client matrix, image+tool loops, richer/signed-Google/live workflows, full #116 and unresolved Jev #7 remain open.

See [plan](plans/550-ai-sdk-inline-images.md), [contract](../contracts/ai-sdk-client-workflows.md#inline-png-workflows-550) and [reproduction](ai-sdk-conformance.md#inline-png-reproduction-550).

## Actual AI SDK structured objects (#552)

- Actual pinned Output.object sends exact schema/name/description/strict through both bases on managed OpenAI/delegated nonstream and streams. Native Anthropic/Gemini schema requests still fail before credentials with no provider work or fabricated usage.
- Valid objects parse; malformed JSON/wrong property types throw a client-local content-bearing NoObjectGeneratedError after successful server completion/usage. Default Zod strips extra fields while server text remains exact. A strict request or parsed object does not certify server JSON-schema enforcement.
- Auth/implicit/model/provider Deny, limits and selection audit prevent unauthorized upstream work. Required nonstream persistence failure withholds output. Streaming persistence failure emits errors and withholds actual final server usage/DONE, even though the client may resolve an object from previously delivered text.
- Schema/content/credentials stay outside operational audit/ledger/public gateway errors. Outcome-audit failure may follow a successful usage record; usage-write failure does not establish no provider work. Client summaries/parsed objects do not replace server accounting or establish billed cost.
- No production source, pins, dependency or storage changes. Other Output/partial object modes, native conversions, server validation/repair, live capabilities, full #116 and unresolved Jev #7 remain open.

See [plan](plans/552-ai-sdk-structured-output.md), [contract](../contracts/ai-sdk-client-workflows.md#structured-object-workflows-552) and [reproduction](ai-sdk-conformance.md#structured-object-reproduction-552).

## Compatible upstream transient statuses (#554)

- Across all four nonstream adapters, observed upstream 429/503 retains that exact status on /api/v1 with matching numeric error.code. /v1 still returns502/symbolic upstream_failed. Fixed messages, safe unmapped metadata, request IDs and bounded Retry-After remain; missing/invalid hints do not suppress a valid status.
- Capture/project only known failure metadata with responseStarted===true and matching rate-limit429/server-error503. Missing/wrong-type/out-of-allowlist/mismatched values, unclassified errors and contradictory no-response state remain generic 502 without raw diagnostic forwarding.
- Required usage and outcome audit complete before the hinted/status response settles. Admission/local/persistence failure retains existing status/reason, no unauthorized provider work and no inherited hints. Missing/possible-billing records remain conservative and private.
- Managed fallback success clears earlier status/hints; a later generic failure remains502 and later valid terminal 429/503 uses only its own values. Existing duplicate-accounting flags and retry eligibility stay unchanged.
- Actual pinned OpenAI/OpenRouter/AI SDK sockets receive compatible429/503 and legacy502 with unchanged safe Retry-After, while retries are disabled. Audit/ledger/error JSON exclude raw metadata and credentials. No streaming, provider error_type parsing, date/402 handling, schema pins, dependency or storage changes; full #116 and unresolved #7 remain open.

See [plan](plans/554-upstream-statuses.md) and [contract](../contracts/openrouter-error-schema.md#compatible-observed-upstream-statuses-554).

## AI SDK inline-image tool continuations (#556)

- Actual pinned generateText/streamText on both bases and all four adapters complete a two-request function/result loop with one inline PNG between two text parts. Exact native capture preserves MIME/bytes/order and tool ID/name/argument/result correlation on each request.
- Nonstream parallel tools finish in reverse order; streaming runs one application-owned function. Every continuation authenticates and checks current model/final-provider IAM and limits. Fresh auth/implicit/model/provider denial or exhausted limits blocks a second secret/upstream access while preserving first-attempt accounting and completed client side effects.
- Required usage/outcome-audit failure on either request withholds nonstream completion or actual final stream usage/DONE and emits safe errors. First-request failure prevents local tool execution in these probes; second-request failure can follow completed tools/provider work. Client content/finish events do not acknowledge successful persistence.
- Distinct per-request ledger identities and exact reported/normalized counters remain private. SDK recomputed totals do not establish billed cost. Inline image, prompt, function payloads and credentials stay outside operational records/errors. Empty-only media-download plans and bounded local endpoint fetches remain required in the probes.
- No production, dependency, source-pin or storage changes. Signed Gemini, broader media/tool/live/version/endpoint coverage, full #116 and unresolved #7 remain open.

See [plan](plans/556-ai-sdk-image-tools.md), [contract](../contracts/ai-sdk-client-workflows.md#inline-image-tool-continuations-556) and [reproduction](ai-sdk-conformance.md#inline-image-tool-reproduction-556).

## Pre-stream transient status and hints (#558)

- Both bases/all four adapters/text-function streams handle observed upstream429/503 as JSON before client streaming starts: compatible status/error.code stays429/503; legacy stays502/symbolic upstream_failed. A bounded canonical Retry-After preserves leading-zero normalization and zero independently of status validity.
- Missing/malformed/private/date/repeated/unsafe/oversized hints, other statuses and invalid200 streams do not escape as advisory metadata. Known constructors/coordinators retain allowlists; unclassified exception properties cannot grant authority. Rejected bodies are cancelled best-effort without raw content/header forwarding.
- Auth/implicit/model/provider/limit/selection failures prevent upstream work. Required usage/outcome-audit failures retain their own safe503 without upstream metadata; delayed handoffs prevent the JSON response from settling early. Preserve missing/possibly-billed accounting and operational content/credential privacy.
- After a delta starts HTTP200, supplied upstream429/503/hints do not alter the generic safe SSE failure. Interruption-audit failure retains audit-unavailable semantics. Failed streams withhold final usage/DONE; delivered content is not a persistence acknowledgment.
- Existing managed fallback success clears earlier hints; generic terminal failure cannot inherit them and a hinted terminal failure uses its own value. Possible-duplicate flags and eligibility remain unchanged; observed HTTP responses do not gain fallback eligibility.
- Actual pinned OpenAI/OpenRouter/AI SDK clients on both bases/all four routes/text-function modes receive the expected JSON status/header with retries disabled and one provider attempt. No new retry/sleep, exact provider cause/date/402 parity, pin/dependency/storage change or complete #116 claim; Jev #7 stays unresolved.

See [plan](plans/558-prestream-errors.md) and [contract](../contracts/openrouter-error-schema.md#pre-stream-observed-status-and-retry-hints-558).

## Observed upstream timeout status boundaries (#560)

- Both bases/all four adapters/nonstream and text/function pre-stream boundaries exercise actual HTTP408/504: /api/v1 preserves status/numeric error.code, legacy keeps502/symbolic upstream_failed, fixed messages/unmapped metadata/request IDs remain.
- Known observed metadata requires responseStarted:true and existing matching classification (other/upstream408, server-error504). Missing/wrong-type/mismatched/unclassified/no-response metadata and actual transport TimeoutError retain502 without inferring a provider cause or zero billing.
- No retry hint is captured for408/504. Constructors and route revalidation reject contradictory hints for validated408/504 on either base, including legacy502; prior429/503 behavior is retained.
- Auth/implicit/model/provider/limit/selection denials prevent upstream/secret work. Failed/delayed required usage and outcome audit retain safe errors or prevent early completion. Preserve missing/possibly-billed records and operational prompt/credential/metadata privacy.
- After streaming starts, both new codes still produce generic safe SSE errors under HTTP200, without hint/status overrides or final usage/DONE; interruption-audit failure retains its own error. Managed fallback success/generic/final-timeout outcomes cannot inherit earlier metadata; duplicate flags/eligibility remain.
- Actual pinned OpenAI/OpenRouter/AI SDK clients receive JSON statuses without retry hints with retries disabled and one attempt across both bases/all adapters/three modes. No automatic policy/live-provider guarantee, source-pin/dependency/storage change or full #116 claim; Jev #7 stays unresolved.

See [plan](plans/560-timeout-statuses.md) and [contract](../contracts/openrouter-error-schema.md#observed-upstream-timeout-statuses-560).

## Gateway service entrypoint (#564)

- Validate configuration before import; reject missing factories or required connection/secret/limit ports with fixed diagnostics.
- Start the persisted dual-route socket with unchanged authentication; signal-triggered draining closes the database. Override executable-owned listener/clock/IDs after bootstrap.
- Signals during bootstrap/startup stop subsequent work where possible; late runtimes close once. Repeated signals do not reset the deadline. Hung startup/close exits nonzero at deadline with no raw errors.
- No permissive quota default, SSO listener or production-readiness claim. See [plan](plans/564-service-entrypoint.md) and [contract](../contracts/gateway-service.md).

## Optional container packaging (#566)

The existing gateway executable has an optional non-root Node22 image with locked production dependencies, bundled migrations, root-owned application files and direct SIGTERM ownership. Bootstrap, database, secrets and real limits remain explicit deployment ports; no authorization, usage, audit or HTTP contract changes. A context allowlist excludes local configuration and development files. The [container guide](guides/container.md) describes explicit bridge binding, read-only mounts and external shutdown grace. The Container workflow must validate actual image build, missing-bootstrap denial, runtime files/dependencies, disposable PostgreSQL startup, unauthenticated401 and clean SIGTERM exit on a read-only filesystem. This is packaging, not complete operational readiness: production credentials, load, readiness, SSO and backup/recovery acceptance remain outstanding. See [plan](plans/566-container-packaging.md).

## Optional Linux service supervision (#570)

An opt-in hardened systemd unit launches the existing gateway directly as a dedicated non-root account with a required deployment-owned environment file/bootstrap, loopback defaults, read-only system paths and no automatic restart/replay. The default40-second supervisor stop grace exceeds the application30-second deadline. Static unit verification is not running-host or production acceptance; secret/limit/database integrations, host permissions, readiness, recovery and SSO lifecycle remain explicit operator work. No HTTP, IAM, usage or audit behavior changes. See the [systemd guide](guides/systemd.md) and [plan](plans/570-systemd-service.md).

## Bounded Gemini schema transport (#572)

Both chat bases and actual OpenAI SDK sockets accept the documented explicit non-strict object schema; native text streams share the same exact captured configuration. Mutation during credential resolution cannot change schema bytes. Unsupported keywords/types/strict values/tool composition reject before secret lookup. IAM/limits deny before dispatch and required usage/outcome-audit failures withhold success; operational records exclude schema contents. No live provider, output-schema enforcement or complete compatibility is certified. See [plan](plans/572-gemini-response-schema.md).

## Gemini numeric schema transport (#576)

The bounded non-strict object-root subset additionally transports finite minimum/maximum on explicit number/integer nodes without rounding fractional bounds. Ordered/equal/one-sided bounds retain captured JSON values; malformed/inappropriate/reversed bounds reject before secrets. Both bases, installed SDK sockets, native text streams, immutable capture, IAM/limits/persistence and privacy are covered by regressions. This does not enforce generated outputs, certify satisfiability/live-model compatibility or complete #116/#7. See [plan](plans/576-gemini-numeric-schema.md) and [contract](../contracts/client-response-formats.md).

## Bounded Gemini array lengths (#578)

The strict:false object-root Gemini subset additionally transports minItems/maxItems only on explicitly typed arrays with an items schema. Lengths must be nonnegative safe integers; pairs must be ordered, with equality and one-sided bounds allowed. Nested lengths and captured values are preserved on nonstream/text streams. Wrong-type, negative, fractional, unsafe, nonfinite and reversed bounds reject before credentials. This is not generated-output enforcement or satisfiability certification. All existing IAM/limits/persistence/privacy and tool/strict/root restrictions remain; #116/#7 stay open. See [plan](plans/578-gemini-array-lengths.md).

## Bounded Gemini additional property schemas (#580)

The strict:false object-root subset additionally transports schema-valued additionalProperties on explicit object nodes, recursively applying the same type/keyword and depth<=16 restrictions as properties/items. Boolean values retain existing behavior. Typed nested object/array/scalar schemas are captured and forwarded unchanged in nonstream and native text streams; untyped, malformed, unsupported or excessive-depth schemas fail before credentials. This supersedes the earlier boolean-only limitation, not unsupported union/reference/strict/tool behavior. No generated-output enforcement, satisfiability or live-model certification follows. IAM, limits, audit/usage and privacy boundaries remain covered; #116/#7 remain open. See [plan](plans/580-gemini-property-schemas.md).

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

## Canonical HTTP-date retry hints (#620)

On both chat bases/all four registered adapters, upstream429/503 before client delivery accepts exact canonical IMF-fixdate and returns only nonnegative ceiling-rounded capture-time seconds after required usage/outcome audit. Cover nonstream/text/function streams, past/future/fractional clock boundaries, valid leap day, weekday/calendar/clock rejection, unchanged numeric hints, one provider attempt and private missing/possibly-billed accounting. Untrusted upstream Date does not set the clock; malformed/obsolete/repeated dates remain rejected. Existing persistence failures, unrelated statuses, post-frame failures and authorization gates cannot inherit hints. This bounded acceptance does not certify full RFC9110, live provider or full #116 behavior. See [plan](plans/620-http-date-retry.md).

## Asctime retry hints (#622)

On both bases/all four registered adapters/nonstream/text/function pre-stream paths, observed429/503 asctime hints deliver canonical seconds after required usage/outcome audit. Deterministic tests cover future/fractional/exact/past, both day forms, earliest/latest years and leap dates, invalid clocks/weekdays/calendars/case/spacing/duplicates and one-attempt private missing/possibly-billed accounting. Actual pinned OpenAI/OpenRouter/AI SDK sockets disable retries and assert normalized headers. Numeric and IMF-fixdate plus persistence/status/post-frame/authorization boundaries remain regression gates. Supersedes only earlier asctime rejections; RFC850/full RFC/live deployments remain unverified. See [plan](plans/622-asctime-retry.md).

## Bounded RFC850 retry hints (#624)

Both bases/all four adapters/nonstream/text/function pre-stream upstream429/503 paths normalize exact RFC850 hints. Cover rounding, past/exact/future, century rollover, leap calendar, exactly50 years and one-second-over with resolved-year weekday, bounded clocks, malformed spacing/case/duplicate/timezone/calendar/size rejection, numeric/IMF/asctime regressions and unchanged required persistence/status/post-frame/privacy boundaries. Pinned OpenAI/OpenRouter/AI SDK sockets receive seconds with retries disabled. No live/operational or full #116 certification. Supersedes only previous RFC850 rejection. See [plan](plans/624-rfc850-retry.md).

## Bounded Gemini escaped definition pointers (#626)

Explicit strict:false Gemini schema transport accepts ASCII slash/tilde after the initial letter/underscore in root-$defs keys (decoded length1..64), with exact RFC6901 ~1/~0 escapes in a single local pointer token. Resolution decodes once; literal a~1b and a/b stay distinct. Captured schemas transport unchanged through both bases, actual OpenAI SDK sockets and native text streams. Named anchors and escaped pointers share canonical cycle identity. All unused definitions, depth16/shared20,000 visits/128 definitions, IAM/limits/accounting/privacy and existing strict/tool/Anthropic exclusions remain enforced. Raw pointer path separators, malformed escapes, URI decoding, fetching and nested definitions remain unsupported. No generated-output validation, equivalence, live-provider or operational certification. This supersedes only prior slash/tilde-key and escaped-token exclusions; full #116 and unresolved #7 remain open. See [plan](plans/626-escaped-definition-pointers.md).

## Bounded Gemini numeric-leading definition names (#628)

Explicit strict:false Gemini schema transport additionally permits ASCII digits as the initial character of root-$defs keys and their single local pointer token. Names retain decoded length1..64 and existing subsequent character/escaping bounds. Object member names remain literal: 0 and 00 are distinct, never integer-normalized. Captured schemas pass unchanged through both chat bases, actual OpenAI SDK sockets and native text streams. Anchors still start with a letter/underscore. Canonical mixed cycles, unused definitions, depth16/shared20,000 visits/128 definitions, pre-secret strict/tool/Anthropic rejection, IAM/limits/accounting/privacy remain enforced. No URI decoding, fetching, arbitrary paths, output enforcement, live-provider or operational certification. This supersedes only the earlier initial-digit definition-name exclusion; full #116 and unresolved #7 remain open. See [plan](plans/628-numeric-definition-names.md).

## Exact Gemini identifier regression coverage (#631)

Existing bounded identifier validation rejects trailing LF, CR, CRLF and Unicode line/paragraph separators in root/definition/alias anchors, unused definition keys and local pointer/anchor references, including matching malformed pairs. Public validator, both chat bases and native stream preparation reject before credentials or transport; valid exact64-character controls preserve immutable HTTP schema transport. Investigation #630 found no production defect; this is regression coverage only, not a runtime fix or new feature. Full #116/#7 and local Docker/bridge/systemd/live-provider certification remain open. See [plan](plans/631-schema-identifier-boundaries.md).

## Codex operator OAuth first slice (#635)

The operator command adds isolated official-CLI device login, status and logout only. It does not register a subscription-backed inference provider, change OpenRouter/OpenAI-compatible APIs, or bypass IAM, limits, audit or usage. Success does not establish model entitlement or live acceptance. A separate app-server/Responses adapter and authenticated streaming/tool-call E2E remain pending. See the [operator guide](guides/codex-oauth.md), [contract](../contracts/codex-oauth.md), and [plan](plans/635-codex-device-oauth.md).

## Management boundary presentation sub-slice (#639)

The pure boundary renderer distinguishes loading, absent session, expired session, denial and unavailability with a main landmark and status/alert text. It accepts no protected data and renders no active links, forms or scripts. Unknown input displays unavailability without reflection. These renderer tests do not establish trusted session state, authentication, browser login/logout or installed UI acceptance. Session integration and protected navigation remain gated by the [product inventory](product-traceability.md) and [sub-slice plan](plans/639-management-boundary-view.md).

## Management boundary DOM replacement (#639)

The unused mount adapter builds fixed detached main/heading/status nodes with textContent and synchronously replaces all children of the caller-owned root. Structural fixture tests cover stale subtree removal, repeated state changes, five accessible states and unknown inputs without coercion/reflection. This is not a browser test, session detector, authorization revocation or memory/resource cleanup. Callers must own the root and dispose external listeners/resources. No session or endpoint integration is installed. See [plan](plans/639-management-boundary-mount.md).

## SSO catalog durable metadata audit (#641)

- Persist human/policy attribution or explicit anonymous authentication failures without tokens, content or synthetic credentials.
- Required audit storage failure returns HTTP 503 without releasing catalog data.
- Migration replay and populated upgrade preserve historical checksums. Local signed-JWT/loopback/PGlite checks are not company-IdP/browser or installed PostgreSQL acceptance.
- See [contract](../contracts/sso-catalog-audit.md).

## SSO catalog request framing (#641)

- Both list and encoded-detail GET requests reject any Transfer-Encoding and nonzero/noncanonical Content-Length with fixed 400/no-store before discovery service work. No model metadata or bearer token is echoed.
- Requests with absent body framing or exact Content-Length: 0 preserve existing authenticated outcomes. Verify through Fetch and real local Node sockets; this is not installed browser or company-IdP acceptance.

## Durable PostgreSQL SSO catalog HTTP composition (#641)

- Signed access-token list/detail through the composed Node boundary persist human and exact policy versions before response completion; fresh Deny and binding revocation take effect on the next call.
- Anonymous denial is durably recorded; missing audit storage suppresses both authenticated and anonymous responses with 503. A deferred insert blocks metadata release.
- Extra caller audit callbacks cannot replace durable append. No provider calls, synthetic credentials, automatic socket binding or session mounting occur. Local PGlite/loopback is not installed/browser/provider acceptance.

## Owned SSO catalog runtime (#641)

- Real local loopback listener with migrated PGlite and a registered signed test issuer serves catalog list and encoded-alias detail, with or without optional browser assets.
- Verify durable human/policy attribution, anonymous denial, next-request Deny/revoked binding, required-audit outage, unchanged token authentication and unrelated/inference path isolation.
- Verify one connection and idempotent close. Local test issuer/PGlite sockets are not browser login, installed PostgreSQL, company IdP or provider acceptance.

## Exact audit principal references (#642)

- Test exact Korean/supplementary principals, distinct composed/decomposed IDs, blank/C0/DEL/C1/overlength rejection and unchanged non-principal identifier restrictions.
- Exercise actual loopback HTTP with PGlite-backed audit insert/read for scoped JSON and CSV keyset pages; fresh target Deny prevents reads and failed mandatory audit suppresses records.
- No installed PostgreSQL, native browser/IdP, SSO audit route, runtime activation or full #637 completion is certified. See [contract](../contracts/audit-principal-references.md).

## Management transport privacy (#639)

The shared Node HTTP bridge forces no-store and nosniff on exact /management and slash descendants, including handler errors and custom fallback responses. This preserves existing status/body/authentication/audit behavior and activates no routes or session. See [contract](../contracts/management-http-privacy.md) and [plan](plans/639-management-http-privacy.md). Loopback socket evidence is not native-browser, company SSO or installed ingress acceptance.

- Assert management 200/201, 401/403/404/503 and unexpected 500 fallback responses carry no-store and nosniff over a real Node socket, overriding unsafe child headers without changing body/status/request IDs or Bearer challenge.
- Assert /management-public and query-only management strings retain unrelated cache policy; existing discovery and proxy error-format regressions remain green.

## Management transport fallback containment (#639)

- Real loopback HTTP with an isolated process verifies throwing factories, invalid fallback status/header, partially errored streams and consumed bodies produce fixed 500 responses with no custom fallback metadata or private error text. Repeat requests demonstrate process survival.
- Management no-store/nosniff and compatible discovery no-store/error shape survive fallback failure. Existing valid custom responses remain supported. These are transport checks, not browser SSO, installed PostgreSQL or provider acceptance.

## Management response metadata isolation (#639)

- Actual loopback HTTP invalid status/header and consumed body cases yield fixed errors without failed-response cookies, redirects, encodings, framing or private headers. Repeated requests demonstrate survival.
- Valid responses retain intended status, headers and body. These checks do not certify browser sign-in or installed acceptance.


## Credential representation validation (#766)

Both public credential mutation routes reject unsupported/empty/chained Content-Encoding with fixed 400/no-store before body access, current IAM or mutation. Missing/identity coding preserves success. Human authentication and mandatory anonymous auth-audit failures precede content-coding validation; no private header/body/dependency data is reflected. Public Fetch and loopback Node regression tests do not certify browser SSO, installed runtime or live provider acceptance. See [plan](plans/766-credential-content-coding.md) and [contract](../contracts/sso-management-http.md).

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

## Browser usage pending-request scope (#642)

- While a JSON usage request is pending, mutate caller principal/model/time/limit/cursor filters. Release a valid original-scope page and require ready; release a page matching only mutated scope and require unavailable. Increasing the caller limit must not release oversized original pages.
- Read each allowlisted accessor once before query construction and bind response validation to the same captured values. Preserve existing identity invalidation, no-store, bounded body and private errors. This is not a server authorization or session decision. See [client contract](../contracts/management-usage-client.md).

## Usage review lifecycle (#642)

Read-only SSO usage lifecycle copies filters, follows only current opaque continuation and replaces pages. Loading, identity change, expiry and teardown clear old rows; stale completions cannot publish. Unknown costs and duplicate markers are preserved. Caller owns trusted authorization, expiry and rendering; no session/runtime activation. See [plan](plans/642-usage-review-session.md) and [contract](../contracts/management-usage-session.md).

## Exact failed usage page recovery (#642)

Explicit usage lifecycle retry repeats the failed first page or continuation with the original copied principal/model/time/limit and exact opaque cursor. Loading hides old rows; no previous rows are retained. Success, new search, invalid query, denial, logout/expiry, replacement authority and disposal remove retry authority. A pending retry cannot publish after identity teardown. This is an unactivated UI-independent lifecycle, not browser/session/runtime acceptance. See [contract](../contracts/management-usage-session.md).

## Audit page completeness (#856)

- Missing first/middle/last/all event positions and SQL lookahead fail the whole audit page. JSON and CSV public reads return503 without partial evidence; mandatory failure audit is awaited.
- Dense valid/empty pages preserve continuation and redaction; explicit Deny prevents reads and failed audit remains private.
- Local loopback HTTP uses controlled authentication, not company IdP/browser login or installed PostgreSQL/provider certification. See [contract](../contracts/audit-page-completeness.md).

## Reviewed shared browser source acceptance (#853)

- Build a management entry importing a shared file only when that exact canonical TypeScript source is explicitly granted. Missing transitive grants must fail; granting a shared source must not permit it as an entry.
- Reject source-tree and symlink escapes, non-TypeScript files, bare packages and Node imports, including imports from explicitly granted sources. Preserve default management-only builds and non-overwriting publication.
- Exercise repeated CLI --public-source arguments with and without --output; reject missing values, unknown options and duplicate outputs using the fixed redacted error and no module output.
- Compile the selected FE snapshot with the exact reviewed shared closure and verify signed-out navigation in a real browser. Report build, public navigation, private API/session and installed acceptance separately. This does not approve the source selection or a deployment. See [plan](plans/853-reviewed-browser-sources.md) and [contract](../contracts/management-browser-build.md).

## CSV browser page progress (#642)

The authorized usage CSV page transport rejects equal or regressing continuation keys against the exact serialized request cursor before exposing a page. This prevents stalled browser pagination without parsing CSV rows, granting authority, or activating sessions. See the [contract](../contracts/management-usage-export.md) and [plan](plans/642-csv-client-progress.md). Native browser and installed acceptance remain separate.

## Browser audit metadata transport (#642)

An already-authorized browser request port reads one filtered, paginated signed-SSO audit JSON page with existing metadata redaction, immutable scope and bounded cancellation. It does not render a screen, establish identity or activate sessions. See [contract](../contracts/management-audit-client.md) and [plan](plans/642-browser-audit-history.md). Native browser and installed acceptance remain separate.

## Browser audit CSV transport (#642)

Require public-port RED/GREEN, exact serialized filters and bigint progress, header-only empty output, malformed headers/media/UTF-8/length failures, immutable filter accessors, cancellation/deadline and signed-SSO Fetch over migrated embedded SQL with redaction, foreign denial before history SQL and failed durable audit withholding CSV. Existing JSON behavior must regress cleanly. Native browser UI, canonical artifact integration, real IdP, installed PostgreSQL and deployment remain separate gates. See [plan](plans/642-browser-audit-export.md).

## Audit review screen state (#642)

An opt-in DOM-free coordinator now joins existing authorized audit JSON and CSV clients for immutable filter searches, exact next/back navigation, loading/empty/safe failures, explicit current-page export and terminal identity teardown. New searches reset pagination; stale requests cannot republish rows or export CSV. A fresh 401/403 removes rows and blocks port reuse. Server IAM and mandatory durable access audit remain authoritative. See [contract](../contracts/management-audit-review.md) and [plan](plans/642-audit-review-state.md). No browser entry, DOM, session, canonical-build integration or deployment activation is included; native browser acceptance remains outstanding.

## Usage review coordinator (#642)

Exercise createUsageReview through existing authorized clients: loading/ready/empty, once-read filters and cursor reset, exact opaque next/back, failed-next retry, explicit current-page JSON/CSV filter parity, bounded cancellation, stale JSON/export suppression, overlapping exports, terminal 401/403 and disposal, observer failure and synchronous teardown. Confirm frozen exact cost comparisons and original decimals, missing usage rather than zeros, and independent duplicate/billing markers. Signed-SSO Fetch over migrated PGlite must isolate self rows, withhold rows on required-audit failure, recover only via retry, persist each successful/denied access, and honor a fresh Deny. See [contract](../contracts/management-usage-review.md) and [plan](plans/642-usage-review-state.md). This does not certify installed PostgreSQL, native browser/IdP, canonical browser artifact, deployment or paid-provider acceptance.

## Confirmed token revocation panel (#640)

The additive [token revocation panel](../contracts/token-revocation-panel.md) requires an already-authorized request port, explicit credential-ID review and confirmation before the existing SSO revoke POST. It renders safe success/no-revocation/uncertain outcomes without secret input or automatic mutation replay. Fresh 401/403 terminally clears the mounted identity; dispose on all identity changes. This is a reusable native DOM component, not completed application navigation, session, live deployment or browser acceptance. See [plan](plans/640-token-revocation-panel.md).

## Confirmed token issuance component (#640)
- Review/cancel must not issue. Confirm sends one exact request, duplicates/stale callbacks cannot repeat it. Server permission and lifetime denial remain authoritative.
- Successful 201 displays validated credential ID and bearer token only in the current panel; clear/dispose wipes those owned text nodes and cannot redisplay via old callbacks. Clearing is not revocation.
- 401/403 clear and lock; invalid input is rejected; private/malformed/oversized/server/network failures never disclose raw bodies or claim rollback and never automatically retry.
- Component/controlled SSO handler tests are not installed session/IdP/PostgreSQL, native-browser or provider E2E evidence.

## Shared token-management lifecycle (#640)

With both token operations mounted, review/cancel performs no mutation; explicit confirmation uses the existing SSO HTTP contracts. Fresh 401/403 from either operation clears sibling owned credential nodes (even detached references), aborts pending work and suppresses late results/stale callbacks. Idempotent disposal clears both. Network/audit uncertainty is not fabricated as access denial; independently mounted instances remain isolated. See [contract](../contracts/token-management-panel.md) and [plan](plans/640-token-management-panel.md).

### Dedicated history review APIs (#642)

- On the owned canonical read-only listener, a signed API JWT with an active binding and scoped IAM can read Usage and Audit JSON and CSV with no-store headers and attributed mandatory durable audit.
- Cookie-only, invalid proxy credential, removed binding and fresh Deny cannot read; failed mandatory audit withholds data/errors. History method/framing and unknown/prefix paths keep existing 400/404 semantics.
- The SSO management listener returns 404 for both history paths with or without its optional public shell. Its catalog and token boundaries remain available. The review listener rejects token writes and awaits in-flight required audit before closing SQL.

## Canonical usage artifact integration (#642)

- Build actual usage-client and usage-review with the canonical management builder; execute the resulting self-contained ES modules against controlled JSON/CSV responses.
- Preserve exact 1e-18 cost delta, original decimal strings, unknown usage and independent duplicate flags; strip private fields and reject malformed usage.
- Show coordinator loading/ready and explicit export; fresh 403 clears data and terminally blocks the stale request port.
- Reject shared entry points, unreviewed shared/server modules, external dependencies and shared symlink escapes. Server compatibility exports retain function/error class identity.
- This is built-module integration evidence, not native browser login, company IdP, installed PostgreSQL or live provider acceptance.

## Canonical audit artifact integration (#642)

- Build actual audit-client and audit-review using the fixed shared audit closure, without server runtime imports. Preserve server parser/projector/error identities.
- Execute the compiled coordinator against signed-SSO JSON/CSV over real loopback HTTP and migrated local SQL: bounded descending pages, previous/next, explicit export, empty search, durable access events and fresh Deny clearing remain effective.
- Preserve exact bigint IDs and allowlisted metadata; reject invalid queries before transport and malformed pages without partial data. Retain loading/ready/empty/unavailable/denied states.
- Reject direct shared entries, arbitrary shared/server dependencies and allowlisted symlink escapes through direct and linked checkout roots.
- This does not certify native-browser login, company IdP, installed PostgreSQL or live provider behavior. See [contract](../contracts/shared-audit-browser-contracts.md) and [plan](plans/642-shared-audit-browser-contracts.md).

## Shared history identity boundary (#642)

One opt-in history workspace composes the canonical usage/audit review clients for a caller-owned authorized request port. Fresh 401/403 in either JSON or explicit CSV operation clears both histories, aborts sibling work and terminally blocks port reuse. Independent filters/cursors and ordinary local failures remain separate. Caller disposal on known identity teardown is mandatory. See [contract](../contracts/management-history-workspace.md) and [plan](plans/642-history-workspace.md). Canonical artifact execution against the owned loopback HTTP/migrated fixture runtime does not complete DOM navigation, browser login, approved sessions or installed acceptance.

## Explicit history CSV file saves (#642)

- Explicit usage/audit save dispatches one fixed page filename and preserves exact UTF-8 server bytes, formula hardening and missing values. Never fetch/merge more pages or infer completion.
- Invalid kind/non-string/UTF-8 overflow allocates no object URL. Browser-port failures expose safe states, remove anchors/revoke pending URLs best-effort, never raw CSV/errors or automatic retries.
- Dispose on identity invalidation, including reentrant creation/append, cancels cleanup, revokes pending URLs and terminally blocks retained save methods. Previously downloaded external files cannot be erased.
- Canonical module over actual loopback SSO/current IAM/migrated PGlite exports must preserve bytes through real Blob URLs; native browser download/installed acceptance remains a separate gate. See [contract](../contracts/management-csv-download.md).

## Management mutation body cleanup (#640)

- Issuance and revocation return no-store 400 invalid_request for oversized bodies even when producer cancellation never settles; authentication runs first and no mutation is dispatched. Verify abort, rejecting cleanup and unchanged valid/denied/failed-audit paths. This is stream-boundary evidence, not browser or installed deployment acceptance.

## Management socket rejection acceptance (#640)

On real loopback Node sockets, oversized and invalid UTF-8 issue/revoke uploads left open receive 400/no-store with the existing safe error/request ID, Connection: close, and no mutation. Normal authenticated issue/revoke still succeed exactly once. Peer disconnect before body completion must not mutate. These socket tests do not certify browser sessions, real SSO, installed PostgreSQL or provider acceptance.

## Rejected response producer disposal (#640)

The Node HTTP adapter initiates best-effort cancellation of discarded normal/custom fallback bodies before emitting its safe fallback. Invalid metadata cannot leave an untouched private response producer running. Cancellation rejection, synchronous failure, or an unsettled promise cannot delay or replace the fallback. Valid streams remain unchanged. Locked/consumed streams may refuse cleanup; this is not forced resource reclamation, a total request deadline, or mutation rollback. See [plan](plans/640-node-response-disposal.md).

## Scoped history screen integration (#642)

The opt-in history DOM mount now connects trusted SSO usage/audit request ports to native tab/filter, paging, retry and one-page CSV controls. It distinguishes exact estimated/reported/unknown costs and possible duplicates, projects only audit metadata, and clears both histories/download leases on fresh denial or caller teardown. Public session acquisition and entry activation remain unresolved and disabled. See [plan](plans/642-history-dom.md) and [contract](../contracts/history-dom.md); structural DOM and synthetic browser evidence do not certify installed SSO/PostgreSQL or real providers.

## History CSV delivery failures (#642)
The history DOM mount preserves the CsvDownloadResult port contract: only `started` means browser delivery initiation, not completed file persistence. Returned `unavailable`, `invalid`, `disposed`, and thrown adapter errors show a generic retryable CSV alert in the originating tab. Explicit retry clears that delivery alert; other tabs do not inherit it. Raw diagnostics are never rendered, and synchronous disposal during save cannot restore DOM or errors. This adds no session acquisition, authority, retention, deployment or provider behavior.

## Operations navigation (#637)

- History loads via the existing scoped client; Proxy tokens navigation alone issues no mutation. Confirmation uses the existing token client.
- Navigation disposes downloads, clears retained one-time bearer display nodes and aborts pending local work. The UI warns that a mutation may still complete and clearing is not revocation.
- Current history or token 401/403 removes all controls; retained handlers cannot restart work. Late aborted denial cannot erase the new visit.
- Download factory failures remain generic and allow token navigation; reentrant disposal cannot revive DOM or expose cleanup diagnostics.
- Canonical browser build succeeds. Synthetic browser navigation is not installed SSO or persistence acceptance.

### Trusted-session operations lifecycle (#637)
- With no grant or an invalid/expired grant: locked generic UI and no request. Valid trusted authority starts the existing history GET, never automatic token mutation.
- Expiry removes retained issued-token text; missed timers cannot permit mutations or publish late responses. Logout/replacement abort pending work, release downloads and isolate old responses/timers.
- 401/403 terminates the current non-aborted grant; aborted previous-screen denial cannot erase a current visit. Scheduling/clock failure and throwing cleanup remain generic and fail closed. Early timers re-arm; long waits are capped; dispose is terminal.
- Evidence: test/management-operations-session.test.ts plus canonical browser bundle. Synthetic evidence is not deployed SSO, persistence, actual token revocation or provider acceptance.

### Streamed operations response expiry regression (#637)
- Receive issuance status 201 before the grant deadline; deliver bytes or EOF after expiry without firing the timer. Require expired boundary, no issued-secret publication and cancellation of an open source.
- Require successful streamed issuance before expiry; logout, identity replacement and screen navigation cancel a pending body without stale publication. Source failures show only generic uncertain-outcome guidance, never source diagnostics.

## Late operations response disposal (#637)

If an abort-ignoring trusted request returns headers after logout, expiry, identity replacement, navigation or disposal, the operations adapter rejects it and attempts to cancel its unused body without waiting. Cancellation failures stay private; local cleanup does not guarantee remote resource reclamation or mutation rollback. Existing success, denial and streamed authority checks remain unchanged. No public entry or session acquisition is enabled. See docs/plans/637-operations-stream-teardown.md (repository-root relative).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).

## Canonical Account identity read (#637 / #639)

The canonical read composition now routes exact /management/v1/me and /management/v1/principal to fresh registered-key active-human authentication and mandatory dedicated SQL audit. This ports the existing PR769/771/775/777 Account contract, not a browser login/session approval or IAM grant. The me response contains only principalId; principal contains only id and kind. The explicit optional [audit SQL contract](../contracts/sql/current-principal-audit.sql) is NOT a default migration and is never auto-installed; missing audit storage fails closed. Caller-owned committed/autocommit SQL and schema approval remain prerequisites. No runtime activation or deployment is included. See [contract](../contracts/canonical-current-principal.md) and [plan](plans/639-canonical-current-principal.md).

Bounded local acceptance: signed registered-key JWT + explicitly prepared embedded PostgreSQL + actual Node loopback HTTP verify exact Account payload, revocation, no model permission grant, mandatory pending audit, missing audit with no auto-install, malformed acknowledgement suppression, anonymous rejection, and zero-private-work malformed/unknown requests. These tests are not browser sign-in or installed/deployed acceptance.

## Owned management Account API (#639)
Local loopback HTTP with signed test JWT and migrated embedded PostgreSQL must cover exact Account projections, fresh binding revocation, no implicit model permission, mandatory audit completion, missing-table no-install suppression, malformed acknowledgements, anonymous authentication failure, exact route/method/query handling, public-shell no-authority and idempotent resource closure. Existing management runtime and browser artifact tests remain required. No live IdP, installed PostgreSQL, browser login or deployment certification is implied.

## Opt-in SSO operations HTTP checkpoint (#637)

A new caller-owned HTTP composition connects existing human bearer-authenticated token issue/revoke to canonical models list/detail and usage/audit JSON/CSV. Existing read-only review remains read-only; existing fresh authentication, IAM and durable audits are reused. No browser session acquisition, new authority, runtime activation or deployment is introduced. Migrated embedded SQL and bound loopback HTTP are local integration evidence, not installed PostgreSQL, external IdP/browser login or provider acceptance. See [plan](plans/637-sso-operations-http.md) and [contract](../contracts/sso-operations-http.md). Original PRD, administrator login, CRUD and deployment/handoff goals remain open.
## Review DOM canonical integration (#637)

Legacy audit/usage extraction exports must preserve canonical shared function and error-constructor identity. Existing review DOM and browser build tests continue to pass with the canonical exact shared source closure. No authenticated deployment acceptance is implied. See [plan](plans/637-review-dom-main-integration.md).

## Disconnected management response cleanup (#637)

The shared Node adapter discards a response returned after client disconnect without awaiting its producer cancellation. This lets request listeners settle even when cleanup stalls; cleanup remains best-effort, not forced producer reclamation or mutation rollback. See [plan](plans/637-disconnected-response-cleanup.md) and [contract](../contracts/disconnected-management-response.md). Actual local socket tests cover cancellation and continued service, not administrator login, installed deployment or provider acceptance.

## CSP-compatible model descriptions (#637)
The public management shell serves a fixed no-store stylesheet and links it explicitly. Published multiline descriptions use a fixed class and literal text, never inline styles or HTML. CSP remains unchanged; static method/framing/query checks and exact API delegation remain in force. See [plan](plans/637-model-description-csp.md) and [contract](../contracts/model-description-csp.md). Local native-browser rendering is not company SSO, installed PostgreSQL, deployment or provider acceptance.

## Issued-token revocation handoff (#640)

After a successful authorized issuance, activate Review issued token revocation: both live and retained bearer display nodes clear, exact credential ID appears in a separate confirmation, and no request is sent. Cancel sends nothing; only Confirm revocation sends one existing POST. Pending mutation refuses replacement; stale callbacks, disposal and fresh 401/403 cannot revive credentials or submit again. Verify persisted revocation/event and rejected credential through owned HTTP; Deny/audit outage must leave credential unrevoked and must not report success. Local embedded evidence is not installed SSO acceptance.

## Account response byte integrity (#639)
The caller-authorized Account client rejects malformed, oversized or mismatched identity/no-encoding Content-Length before publishing identity. It cancels declared overflow without waiting for EOF. Fetch-decoded compressed representations are not compared with their compressed wire length; all decoded bodies remain limited to 4096 bytes and fatal UTF-8. Rejection uses the existing unavailable/retry UI, never partial identity or raw diagnostics. No session, endpoint, authorization, storage or deployment change. See [plan](plans/639-account-response-integrity.md).

## Request-scoped usage API (#642)

Existing principal-scoped management and proxy usage histories accept an optional exact request_id filter, intersected with model/time/keyset filters for JSON and CSV. Canonical parameterized SQL and full-page/lookahead validation preserve isolation; fresh IAM and mandatory audit remain required. No new authority, session acquisition, schema or deployment activation. Browser drilldown integration and installed/live acceptance remain separate. See [plan](plans/642-usage-request-filter.md) and [contract](../contracts/usage-request-filter.md).

## Request-scoped usage review (#642)

Usage now accepts an exact Request ID filter and a row action that reloads authorized attempts for that request while preserving the current principal mode and applied model/time bounds. Self mode does not gain an explicit principal_id (which would require usage:ReadAll); explicit target mode retains its existing authorization. Fresh loads reset cursors; paging and current-page CSV retain request_id. JSON rows are checked against the captured exact request ID, and invalid IDs never reach transport. No complete-history, invoice-total, session or deployment claim. See [plan](plans/642-request-usage-browser.md) and [contract](../contracts/usage-request-review.md).
### Request-filter and usage framing integration (#642)
- Request-scoped Usage JSON/CSV rejects framed GETs before any identity/usage SQL or service audit; absent/zero-length reads preserve exact principal/request intersection, keyset/lookahead and awaited audit. Audit failure withholds both formats. Preserve both original request-filter and framing regressions during main integration. Synthetic signed-token/PGlite and loopback results are not installed acceptance. See [plan](plans/642-usage-get-framing.md).

## Canonical row model drilldown (#988)

The canonical Usage history now provides View usage for this model per authorized row. It reloads the existing protected endpoint with the exact model, preserving applied principal/request/time bounds, never substituting row principal in self mode. A fresh load resets cursors and pending CSV; paging/CSV retain model scope. Model draft follows the action, while unrelated edits are not applied. Audit filters are independent; detached controls, denial and disposal cannot revive reads. Loading, empty and error states remove old rows. This is not a complete-history aggregation, session acquisition or installed/live acceptance. See [plan](plans/988-canonical-model-drilldown.md).

## Canonical current-page cost coverage (#982)

The ready canonical Usage history page shows exact estimated and reported totals separately per currency, cost coverage, reported/partial/missing/invalid usage counts, possibly billed and duplicate counts. Missing amounts remain Unknown; explicit zero is retained. Duplicate rows remain included and flagged. The summary is current-page only, not an invoice, reconciliation or all-pages total; no extra request, authority or accounting write is introduced. Loading, empty/error, audit navigation, denial and disposal remove the summary with the current rows. See [plan](plans/982-canonical-page-cost-summary.md).

## Canonical history explicit reset (#984)

- Explicit Clear filters recovers invalid drafts, removes applied filters and paging cursors only on active tab, and starts existing scoped JSON read. Inactive tab unchanged.
- Pending read/CSV is aborted; late old data cannot render/download; CSV delivery errors clear. Detached controls after reset/denial/disposal cannot read or acquire authority.
- Focused mounted DOM and loopback synthetic-SSO/native-browser evidence are not installed login/PostgreSQL/provider or deployment acceptance.

## History filter reset (#986)
Clear filters in the canonical history mount recovers invalid drafts, clears only the active tab's drafts/applied filters and CSV delivery alert, cancels in-flight reads/exports, resets cursors and issues one fresh first-page authorized request; the other tab keeps its filters and initial Account scope. Detached controls after navigation, denial or disposal cannot re-dispatch, and 401/403 during the reset clears both histories and releases the download lease once. Focused suites cover fixture DOM plus bundled-workspace loopback HTTP with migrated embedded SQL; this is not native-browser IdP login, installed PostgreSQL or live-provider acceptance. See [plan](plans/986-canonical-history-reset.md) and [contract](../contracts/history-dom.md).

## Canonical history keyboard submission (#988)
For Usage and Audit, submit the named History filters form with Enter or Apply filters: exactly one authorized read, exact principal/model/request/time scope, and no filter disclosure in the document URL. Invalid timestamps stay local. Old forms after rerender, denial or disposal are inert. Existing model drilldown, page summary and reset remain available. No installed/SSO acceptance is implied by fixture tests.


## Canonical history page size (#988)
- Usage and audit independently reject zero, values above 100, decimals, nonnumeric or noncanonical integers without a request. Blank retains the server default.
- Limits 1 and 100 reach JSON/CSV unchanged; refresh, cursor navigation and exact model drilldown preserve the applied principal/model/limit intersection. Clearing one tab removes its limit and leaves the sibling unchanged. Covered by test/history-page-size.test.ts; not installed-login or deployment acceptance.

### Canonical unapplied history drafts (#988)
For each history tab, edit principal/model/page size without submitting, switch away/back, refresh and export CSV: the exact draft remains visible, no typing request occurs, and reads/CSV retain applied scope. An accessible status distinguishes edits from applied filters. Pending completion preserves edits, detached listeners cannot overwrite them, invalid submission stays local, and denial/disposal erases private inputs. Explicit Clear filters keeps existing canonical semantics.

## Canonical UTC history presentation (#988, #642)

Both Usage and Audit list/detail show exact ISO UTC with millisecond precision; details retain raw Unix milliseconds. Epoch zero and out-of-Date-range safe timestamps remain visible. Failed refresh and fresh Deny remove old rows/timestamps; retry restores current authorized data, disposal clears the view. Source-derived public-mount regressions: test/history-readable-time.test.ts. API/CSV, filters and authorization unchanged. This is source-level evidence, not installed login/deployment/provider acceptance.

## Canonical UTC history input (#988, #637, #642)
On both history tabs apply explicit UTC bounds and verify exact millisecond queries intersect principal/model/request scope. Equivalent numeric text clears the unapplied notice; changed drafts remain private and do not affect CSV. Returning from the other tab retains draft text and applied range. Ambiguous timestamps, normalized invalid dates, unsafe numbers and reversed ranges issue no request; numeric epoch compatibility, denial and disposal remain intact. Public-mount tests are not installed IdP/PostgreSQL/provider acceptance.

## Canonical filter focus continuity (#988)
Asynchronous same-tab history renders preserve focus and selection only for the currently focused filter draft. External focus and tab changes never trigger restoration. Denial and disposal clear private filters without refocusing them. UTC draft text, applied request/CSV scope and authorization remain unchanged. Source980 is only partially integrated. See test/history-filter-focus.test.ts and the #988 plan.

## Canonical history applied query scope (#988, #637, #642)

Usage and Audit display the applied query scope separately from unapplied edits, including principal/self, model/request, UTC time bounds and page size. Only ready/empty pages expose it; pending/failure/invalid/terminal states hide it. Current-page CSV retains the same applied filters. This is not effective permissions or complete history. Clear filters retains its explicit all-filter reset behavior. See [contract](../contracts/history-applied-scope.md) and [plan](plans/988-canonical-model-drilldown.md).

## Canonical history tab CSV cancellation (#988)
- In either Usage or Audit, start a current-page CSV download and select the other tab before completion. The export signal is aborted; a late successful body saves no file.
- A late403 from that aborted CSV cannot clear the fresh destination. Returning reads with current authority. Existing pending JSON coalescing remains unchanged. Evidence: test/history-tab-cancellation.test.ts; installed browser download acceptance remains separate.


### Canonical history discard edits (#637, #642, #988)
- On either tab, edit principal/model/request/time/page-size without applying, then Discard filter edits: restore submitted values and remove the unapplied notice without another HTTP read. Clear filters remains a separate scope-changing action.
- From a second authorized page, discard preserves visible records and the current opaque cursor used by CSV. The other tab's draft is unchanged.
- Discard during pending JSON or CSV does not abort or restart it. Successful completion still renders/saves once. Denial/disposal retires detached discard actions and leaves no editable private inputs.
- Automated mount tests are not native-browser download or installed SSO/PostgreSQL/provider acceptance.


## Canonical operations page-exit integration (#990, #637)

Integrate PR981 pagehide teardown into canonical PR989: dispose the complete trusted operations adapter for both persisted and nonpersisted exits, clearing Account/History/token display, pending local work, timers and download ownership. Retained controls and pageshow cannot reuse its grant. A new adapter and fresh trusted authority are required. No login acquisition, entry/runtime activation, IAM or DDL change, token revocation or mutation rollback claim. See docs/plans/990-canonical-operations-page-exit.md (repository-root relative); test/canonical-operations-page-exit.test.ts covers the public mount. Independent review/CI and parent gates remain mandatory; synthetic tests do not certify installed E2E.


## Canonical model discovery integration (#992, #637, #641)

Port existing PR952 name/description list discovery and PR964 exact published modality/parameter selectors into the canonical catalog. Filtering is local to the current authorized publication; fresh details/refresh retain existing IAM/audit. Preserve canonical detail projection, unknown/empty distinction, safe text and retired-control invalidation. No session/runtime/DDL/entry activation or installed acceptance. See [contract](../contracts/canonical-model-discovery.md) and [plan](plans/992-canonical-model-discovery.md). Source PRs are not wholly superseded.

## Canonical Audit-to-Usage request investigation (#994)
An authorized Audit row can open Usage for its exact request ID. Intersect destination applied Usage principal/model/time/page-size filters, clear its cursor and unapplied drafts, and require a fresh Usage read. Never copy Audit scope or infer Usage permission from Audit visibility. Canonical tab departure cancels pending CSV delivery; stale responses/controls cannot download or restore data after denial/disposal. Empty results are not proof of no provider call, bill, or complete history. Preserve pending JSON coalescing and all existing session/activation gates. See [plan](plans/994-canonical-audit-usage-investigation.md).


## Required common gateway acknowledgement (#780)

The existing common SQL audit append succeeds only after exactly one own result row with an own positive signed-bigint event_id (safe integer number or canonical decimal string). Missing, sparse, inherited, malformed or out-of-range acknowledgement fails privately with GatewayAuditUnavailable. Existing management credential denial returns no-store503 audit_unavailable before mutation; both public chat bases preserve their existing error envelopes and return503 instead of401 when required audit fails. No new host, schema, grant, retry or activation. An acknowledgement is not independent proof of transaction commit or exactly-once persistence. See [consolidation plan](plans/1006-boundary-hardening-consolidation.md).


## Owned reader scope and terminal cancellation (#1006)

Usage SQL reads copy principal/filter/limit and nested cursor coordinates before awaiting SQL so parameters and post-await validation use one owned scope. The canonical audit reader retains its existing scalar snapshot and gains the original mutation regressions. Usage and audit loading cancellation preserve exact retry scope but do not overwrite reentrant disposal or newer work after transport abort. No endpoint, permission, schema, route, accounting policy or activation changes. See [plan](plans/1006-reader-scope-consolidation.md).

### Independent reservation review regressions (#1016)

A clock advanced during principal-lock contention must deny expired admission/start. Recovered post-intent/pre-handoff crashes can settle only after execution fencing and authoritative evidence, writing existing-ledger unknown outcome/null latency and missing provider/count/cost fields first. Active execution cannot be recovered this way. Injected recovery audit failure must roll back the usage append, handoff marker and debit together. Known-outcome/null-latency and unknown-outcome/invented-provider/count/cost combinations reject; JSON/CSV/detail views preserve unknowns rather than zero or success.

## Migration015 preservation and016 bridge (#1016 / THE-32)

- Test fresh, populated014, configuration015 and reservation015 through the complete trusted source loader and migration runner. Keep the exact prior schema_migrations rows/checksums/timestamps and retained IAM/usage/audit, publication and reservation policy/intent/hold data; both table families must exist after016.
- Reopen storage and repeat migration without writes. Unknown/tampered015 checksums, edited or missing original bundle files, partial/conflicting table families and bridge SQL failure deny upgrade without overwriting data/history. Simulate a lost016 commit acknowledgment and resolve it by history readback without rerunning the bridge; shorter bundles reject upgraded history.
- Run the shared public cases on disk-backed PGlite and, separately, installed PostgreSQL17 using explicit IAMROUTER_MIGRATION_TEST_SOCKET on a local fixture. Installed cases create/drop only unique owned temporary schemas and reopen connections; embedded disk reopen and installed process/deployment restart acceptance remain distinct. See [plan](plans/1016-migration-history-bridge.md) and `test/postgres-migration-bridge.test.ts`.

### Live unknown usage handoff (#1016)

After a matching intent, persist the existing unknown/null-latency/null-actual-provider record idempotently without relaxing principal/credential/policy/model/candidate or original final-provider IAM binding. Reject retryable fallback, conflicting replacement and invented known metadata; retain the full uncertain hold across completion and window rollover. Inject required audit failure after usage append and verify usage/marker rollback with the intent/hold preserved. No new destination, billing authority or execution permission follows from unknown actual provider.


## Bounded owned-routing audit projection (#1014)

- Genuine owned core metadata crosses the public durable append boundary and returns only to an explicitly authorized target-principal audit reader. Default/explicit Deny prevents storage reads; malformed/unknown fields never reach SQL. SQL and acknowledgement failures stop the preselection core before recommendation or inference. Existing projections remain compatible; recovery uses existing request-correlated history without automatic retry or exactly-once claims. See [plan](plans/1014-owned-audit-projection.md) and [contract](../contracts/owned-routing-audit.md).

### Required owned-storage schema compatibility (#1016 / THE-32)

Through the public migration runner, both immutable015 histories deny016 for removed required columns, wrong types/NULL rules, missing keys/FKs/CHECKs/identity and conflicting defaults, preserving prior history/data and leaving the missing family absent. Post-DDL incompatibility rolls back the whole bridge before016 history insertion; corruption on already016 reopen also denies without editing history. Equivalent constraint names, comparison direction, constant casts and enum ordering remain compatible on embedded and installed PostgreSQL. The published016 checksum is pinned, arbitrary historical authority is rejected before storage access, and the real PostgreSQL driver integration loads canonical sources while retaining binding/rollback/shutdown assertions.

## Owned configuration viewer (#641 / THE-21)

- Revision navigation lists only bounded numeric revision/creation metadata, newest ID first, through authenticated read/IAM/audit. Validate 1–50 page bounds, exact cursor grammar/size/anchor, empty pages, gaps, new higher IDs and independently denied/revoked continuations. Withhold metadata on SQL/audit failures; never read or expose credentials, configuration bodies, principal/model content or raw errors in list results.
- The UI loads/replaces pages through the actual API, inspects selected entries through exact reads and obtains fresh publication CAS metadata before confirmation. List-only data grants no publication authority. Loading, empty, stale/error, denied/revoked and disposed states remain accessible and invalidate detached controls/late responses. Verify native keyboard navigation and real 360/390/1280/1440 rendering. See [navigation plan](plans/641-configuration-revision-navigation.md).

- An explicitly authenticated management caller can read publication metadata and a known saved revision; approved-registry discovery and bounded revision metadata listing use the existing authenticated read operation. Show provider/model/final-provider destinations, ascending integer priorities with stable ID ties, disabled research-only Jev and legacy import provenance, without credential references or raw diagnostic bodies.
- Review and confirm a saved revision before publishing or rolling back with expected publication revision/generation. Current IAM and mandatory audit govern every server operation. Conflicts and uncertain outcomes require fresh publication reads; no automatic mutation retry occurs.
- Permission denial, revoked sessions and identity teardown clear private data and block detached controls/stale completions. Validation, unavailable API/audit and missing revisions have accessible fixed errors. Native keyboard controls and concrete fixture screenshots are required.
- First registration/new revision creation explicitly reads the approved registry through the authenticated request port, exposes only approved aliases/destinations, permits candidate omission and safe integer priorities, and preserves stable candidate IDs on priority edits/removals. Reject empty/invalid choices and malformed/secret-bearing responses without raw diagnostic display. References never render or persist outside ephemeral operation state.
- Saving appends a complete immutable revision, accepts only exact 201 revision acknowledgement and does not publish. Omitted routes are absent from the new revision. Known-revision read and existing explicit publish confirmation obtain fresh CAS metadata; stale publication rejects without overwrite. Failed or uncertain saves clear choices/draft and cannot automatically retry; denial/revocation/disposal clears private registration state and invalidates detached controls/late completions.
- Jev remains disabled/research-only with separate explicit private-by-default prompt-sharing consent. Invalid priorities survive consent changes and produce labeled focused errors; native keyboard controls and concrete fixture rendering cover registration, saved state, denied discovery and unconfirmed save.
- Label import creation, in-place revision mutation, registry provisioning, live discovery and runtime readiness as pending. Copying an exactly read revision into a new draft is specified below. Saved or published state conveys no activation, health, budget or production Jev authority. See [viewer plan](plans/641-owned-configuration-viewer.md), [registration plan](plans/641-first-registration.md) and [contract](contracts/owned-configuration-viewer.md).

## Authenticated owned function calls and streams (#1029 / THE-41)

Real authenticated local HTTP on both bases must preserve declarations, call/result correlation and function streams after separate exact-mode runtime approval. Text and opposite-mode capabilities deny before admission; current model/transport/final-provider IAM and DefaultDeny, real quota denial, private audit/usage and singleton OpenRouter bounds remain required. Verify safe pre-contact fallback, no replay after malformed/started output, mid-stream cancellation, fail-closed runtime expiry and final usage/DONE withheld on mandatory failures, plus pinned SDK stream delivery. Arguments remain opaque and tools execute on the client. Fixture results do not certify live providers, deployment/provisioning or every external-client tool workflow. See [plan](plans/1029-owned-functions.md).

## Explicit reservation policy configuration (#1041 / THE-56)

Accept only complete explicit representable fields, exact expected principal/version/currency/window and expiry strictly after the supplied valid clock. Preserve exact Unicode principal references and decimal strings, including restrictive blocked/zero settings; reject malformed/missing/extra/accessor inputs and stale or mismatched context without leaking supplied data. Verify parsed synthetic settings through real PostgreSQL admission, blocked/version/budget denial, expiry fencing and cross-window unknown-liability retention with missing settlement evidence. No public API, provisioning writes, production caps, grants, bootstrap changes or TTL write-off are introduced. See [plan](plans/1041-reservation-policy-configuration.md) and [contract](../contracts/reservation-policy-configuration.md).

## Offline owned AI SDK baseline (#1032 / THE-46)

The pinned actual AI SDK consumer must cross both authenticated owned HTTP bases for separately approved text/function nonstream and stream profiles using local direct OpenAI and singleton OpenRouter responses. Function execution remains client-side; its continuation requires fresh authentication/IAM and a new real admission/usage record. Verify before-contact authentication, Default Deny, destination Deny, capability, expiry and quota failures; mandatory audit failure and malformed/expired response paths must fail without replay. Cancellation must abort upstream and retain unknown usage and liability. Check operational records exclude synthetic content and credentials. These offline fixtures certify only the pinned consumer subset; other clients, providers, installed/distributed/live acceptance and full #116 remain separate. See [plan](plans/1032-owned-ai-sdk.md).

## Protected inactive source provisioning (#1052 / THE-66)

- The offline operator (#1124) requires explicit reviewed connection, approved token and
  literal-boolean reference verifiers and a valid configuration-identifier namespace checked
  before any database access; missing ports and changed full `001..019` migration history
  fail closed. History is checked in a read-only preflight and re-verified inside the
  serialized mutating transaction, so a change after preflight cannot mutate. Both trusted
  015 checksums remain accepted. Synthetic executable errors remain private. Verify dry-run,
  exact apply/replay, rollback and missing permission denial through the unchanged
  bootstrap. SIGINT/SIGTERM while stdin is blocked returns metadata-only unavailable after
  cleanup, and a repeated signal cannot bypass cleanup; original stdin byte chunks are
  cleared and invalid UTF-8 fails closed. Cleanup failure after a committed apply reports
  unavailable and exact replay reconciles. See the
  [operator contract](../contracts/protected-import-operator.md).

- Capture actual HANDOFFv1 framing without schema coercion: exact manifest/row/value byte pins, snapshot/generation, original canonical row digest before credentialRef rename, exact protected object-value hashes/strict source-key grammar, counts and foreign references. Reject missing/orphan/mismatched refs, duplicates, altered bytes and enabled requests; retain null versus empty and source disabled/custom/model-family/profile/fallback/settings identities. Use invented2801-row/68-key/63-platform/six-custom/314-value fixtures only in Git.
- Reuse exact active-human binding and existing WriteConfiguration plus ImportConfiguration IAM before file/credential reads, with explicit Deny/default denial and fresh revalidation. Missing or revoked identity, inaccessible file/secret reference, cancellation and mandatory audit failure cannot import. Operational records contain policy versions/counts/digest only, never source values or credentials.
- On embedded and real local PostgreSQL, verify fresh/016 upgrade and reopen without historical checksum/data changes, serialized apply/replay, changed-row conflict and explicit generation reconciliation, scoped rollback retaining immutable evidence, mandatory audit transaction rollback, no PUBLIC grants, SQL-level inactive constraints, and unchanged IAM/publication/secrets. No source/provider egress, actual source-value reads, live identity/trust/format migration or production readiness follows from fixtures. See [plan](plans/1052-protected-inactive-import.md).

## Isolated admitted public-endpoint adapter increment (1053)

- A caller object, deserialized admission, forged handle, stale publication/generation, changed full request, expired reservation or mismatched owner/model/key/provider tuple cannot resolve credentials or contact a provider.
- A trusted private started-admission identity can exercise the source-derived direct plain-text facet through fake DNS/HTTPS ports with exact request/model/alias binding. Mixed/private DNS, redirects, malformed credentials and cancellation deny safely; pinned TLS name/address/path do not change after DNS.
- Each consumed attempt is single-use across failures. Missing usage stays unknown; per-attempt usage/outcome audit and reconciliation failures withhold success, preserving contact uncertainty.
- These offline cases add no active registry kind or gateway bridge. All68 source rows stay inactive; family/protocol/modality/lifecycle/credential-health gaps remain explicit in the [backlog](freellmapi-parity-backlog.md). No live acceptance or full parity is implied.

## Offline Moondream input subsets (#1086 / THE-101)

The two exact historical source models use separately tagged text-only and one-inline-image DATA proposals with explicit native output/reasoning selectors. Synthetic tests must preserve all68 credential namespaces, reject malformed/remote URL/base64/role/history/wire/model/usage frames with zero fetch, and keep imageValidationEvidence not-validated even for canonical non-PNG bytes. No PNG/pixel/rendering/quality/provider-acceptance/cost or actual vision capability proof follows; public API/discovery/admission/IAM/invocation/accounting and full OpenRouter/provider/runtime parity are unchanged. See [plan](plans/1086-moondream-inputs.md) and [contract](../contracts/source-moondream-input.md).

## Source-pinned embedding protocol increment (1057)

- Exact37-row source evidence retains both source-ID namespaces, every family/model/dimension/alias/flag/NULL key and withheld endpoint/default distinction. Source-disabled rows stay preserved/request-capture denied independently of credential health/retirement; enabled flags grant nothing.
- Synthetic common/NVIDIA/JamAI/Cohere request/response protocols preserve exact fixed vector spaces and caps; wrong/missing model, duplicate/out-of-range indexes, mismatched counts/width, nonfinite vectors and unsupported overrides reject without raw diagnostics. Native request-bound model evidence differs from response-observed model validation.
- Missing/partial usage and token measurement remain unknown, zero is retained, total/billed_units observations never invent input tokens or billed money. No network, admission, accounting or held bridge is implemented; future invocation must enforce full IAM/approval/health/reservation/audit/cancellation/no-replay before acceptance. See [contract](../contracts/source-embedding-protocol.md).

## Parallel REST/MCP source fixture codecs (#1071)

Explicit source REST/MCP proposals preserve media27/credential4 independent flags/NULLbinding and exact request framing, with synthetic session identity DATA only. Malformed intent/RPC/SSE/depth/bytes/URLs deny without network or raw errors; bounded earlier SSE frames cannot evade validation, native rank/excerpt observations stay separate from unknown usage. See [contract](../contracts/source-parallel-search-protocol.md): no real streaming, invoker, grants or held Backend integration, and eight model framing candidates do not complete nine credentials or full THE55.


## Historical Cohere text protocol (#1064 / THE-90)

Preserve all26 Cohere source records and source flags/key NULLs/scopes/priorities; exercise exact17 historical chat identities through strict pure native nonstream text framing. Deny unsupported caller fields/URLs/tools/streams/vision, malformed identity/finish/usage and exceeded input/wire/response/projection/text/token caps. Verify immutable original contexts, absent/partial/zero usage distinctions and no billed-money or tokenizer inference. This adds no invoker/admission/network or complete family parity. See [contract](../contracts/source-cohere-text-protocol.md) and [plan](plans/1064-source-cohere-text.md).

## Keenable explicit source search modes (#1070)

A pure offline codec preserves media52/NULLkey/flags and explicit anonymous or authenticated source framing, exact alias/intent, complete byte bounds, native fallback/rank and unfetched authority-validated results. Malformed/unsupported/forged inputs deny with opaque errors and unknown usage; metadata never activates same-platform credential13 or bypasses full IAM/approval/health/reservation/audit safeguards. See [contract](../contracts/source-keenable-search-protocol.md); no runtime integration or live validity is established, and full THE55 remains active.

## Source Linkup result/answer protocol (#1068 / THE-92)

Preserve enabled media26 versus disabled credential52 as independent source facts, NULL binding and full57-row search accounting. Exercise both exact wire modes, selected answer/collection absent-null-empty-text observations, raw answer preservation, source nontext filtering/entity/rank semantics and unsupported caller-intent denial. Verify independent body/wire/query/response/field/answer/URL/projection caps, explicit authority/encoding controls, immutable source/private captures and zero fetch. Parser data never enables a route or key; unknown final-provider/usage and held integration remain blockers to live execution. See [contract](../contracts/source-linkup-search-protocol.md) and [plan](plans/1068-linkup-search-protocol.md).

## Source-bound Speechify audio envelopes (#1062 / THE-89)

All three preserved Speechify models and four explicit format envelopes must roundtrip independent synthetic fixtures. Reject absent defaults, unsupported fields/aliases/voices/formats, malformed UTF-8/base64, high-bit magic aliases, mismatched/truncated/oversized containers and forged contexts. Verify separate full-input/wire/text/response/decoded/projection bounds, immutable exact request-bound model/voice metadata, unknown usage and byte-identical merged evidence dependency. No runtime invocation, approval or complete media/family parity is implied. See [contract](../contracts/speechify-audio-protocol.md) and [plan](plans/1062-speechify-audio-protocol.md).

## Offline Google inline audio subset (#1082 / THE-99)

The six exact historical REST audio source identities require explicit voice/rate/profile and strict single-candidate/audio-only framing. Synthetic tests must verify bounded canonical inline PCM-to-WAV and supplied WAV byte preservation, no guessed rate, malformed/ambiguous intent and resource denials, duplicate raw JSON, absent-versus-zero usage and zero fetch. These pure codecs do not establish native Live/current model validity, sound quality, billing, invocation, authority, public API/discovery or full OpenRouter/provider/runtime parity. See [plan](plans/1082-google-inline-audio.md) and [contract](../contracts/source-google-inline-audio.md).

## HALX/AISense choice/noul source codec (#1075)

Four exact proposed source rows53–56 preserve all9decision identities/NULLkeys/flags, source wire transforms and complete original JSON intent within explicit bounds. Raw duplicate decoded names, malformed/oversize/deep JSON and native model/answer/type/range/extra mismatches deny; confidence/usage absence stays distinct from zero, with no fabricated calibration or money. See [contract](../contracts/source-decision-choice-noul.md): judgment DATA never authenticates IAM/admission, and score/extraction/richer protocols plus actual invocation/accounting/held bridge remain unsupported, not completed parity.

## Source search JSON protocol increment (1060)

- Exact57-row source evidence and both namespaces preserve all flags/NULL/empty/metadata distinctions, separate8-model/9-credential search accounting and unsupported source gaps without granting routes or selecting credentials.
- Source Tavily/Exa/Firecrawl framing retains whole request/profile/wire limits and client alias/native engine identity. Unsupported answers/defaults/URLs/headers deny; Unicode-safe entity normalization and separate raw/projection byte and character caps preserve bounded results with explicit score provenance and unknown usage.
- Returned links are unfetched untrusted data, never followed/probed/resolved/executed. Pure parsers do not implement held invoker/IAM/approval/health/intent/accounting/cancellation/no-replay guarantees. Remaining search/media/decision/provider work and fullTHE55 parity stay open. See [contract](../contracts/source-search-json-protocol.md).

## Copy saved revision to draft (#641 / THE-21)

- Given an exact authorized revision read, copying discovers fresh approvals and preserves all provider registrations, arbitrary route/candidate IDs, aliases, candidate subsets, priorities and direct/OpenRouter destinations without adding newly approved mappings.
- Given unchanged provider ID/kind/origin with rotated references, ordinary create uses only current approved references; missing providers (including unused registrations), changed identities or any unmatched alias/transport/final-provider/model/slug block the entire copy. No candidate is dropped or substituted.
- Given copied prompt-sharing consent, the draft resets to disabled research with consent false; explicit re-consent records only local consent and leaves Jev disabled.
- Given a copied route whose ID equals a different approved alias, adding that alias allocates an unused `route-N` ID without renaming copied routes. Consent/removal affect only the intended route and saving succeeds with unique route IDs, including when `route-1` is already occupied.
- Given denial, expiry, validation/audit unavailability, disposal or stale controls/completions, no private draft is restored or mutation retried. Unconfirmed create clears choices and requires saved-history inspection.
- Given successful ordinary immutable create, source revision appears nowhere in submitted configuration/provenance or the saved display; publication requires a fresh exact read and its separate authorized review/CAS. Listing or create acknowledgement alone cannot enable copy.
- Verify native controls, focus, wrapping and secret-free rendering using synthetic fixtures only. No live provider, deployment or runtime-readiness acceptance is implied. See [plan](plans/641-configuration-copy-draft.md).

## Offline owned OpenCode baseline (#1035 / THE-51)

With exact installed OpenCode 1.18.5, isolated configuration/environment and bounded processes, verify both owned chat bases through published direct OpenAI and singleton OpenRouter fixtures. Configured model listing must be measured separately from authenticated HTTP discovery: the client lists the explicit alias without contacting GET models, while a harness GET validates its exact visible alias without reservations. Actual synthetic text streaming must render the fixture and successful stop after persisted usage; Default Deny and explicit model/transport/final-provider Deny must return403 with no secret/upstream/usage. Required completion-audit failure must produce a client error without successful stop, retain usage and unresolved liability, and never retry inference. Keep operational content/credentials private. This opt-in gate does not expand production capability or certify owned tools/images/signed Gemini, automatic discovery, interactive cancellation/retries, other versions, installed PostgreSQL, distributed/live acceptance or complete #116; ordinary hosted CI skips installed-client cases. See [reproduction](opencode-conformance.md#authenticated-owned-gateway-baseline-1035--the-51) and [plan](plans/1035-owned-opencode.md).

### Approved management SSO transport (#1105)

- Given a valid caller-supplied management grant, requests to its approved endpoints carry its bearer with same-origin mode, omitted cookies, no caching and redirects rejected. Absolute URLs, unsupported paths and caller authorization headers are rejected without calling the request port.
- Replacement, denial, expiry and session disposal abort request delivery, clear the browser session's private state and release the bearer. Existing approved request-port callers retain their behavior.

### Explicit UTC proxy-token expiry (#1107)

The English-only DOM issuance panel accepts explicit UTC and existing integer values for custom finite expiry, rejects invalid dates before sending requests, and shows UTC when representable alongside the exact milliseconds. Presets 1d/7d default/30d/90d select a fixed reviewed UTC instant; unselected-by-default Never requires an explicit second confirmation warning ("Valid until manually revoked") and shows Never in review and result. This panel does not read inventory. The reviewed target/mode snapshot is immutable and cleared on edits; confirmation sends once through the existing issuance path.

### Selectable proxy-token lifetimes (#1301)

- Given exact `{principalId, expiresAt}`, safe nonnegative integer epoch milliseconds and literal `"never"` are accepted; missing/null, numeric strings, other spellings, booleans, zero-as-permanent sentinel, and extra fields reject. Raw JSON bodies with repeated decoded property names (finite then never, never then finite, duplicate principalId/expiresAt, and unicode-escaped duplicate keys) reject 400 before dispatch on both SSO and built-in issue routes. 201 remains exactly `{credentialId, token}`, and dashboard malformed successes (non-201 or extra/missing keys) are uncertain without reveal or auto-retry.
- Given admin `iam:Manage` or self-scoped `token:ManageSelf` (without explicit admin Deny), never-expires issuance succeeds and remains valid far beyond finite caps; explicit Deny still records denied and mints nothing. Both Allow and Deny issuance decision rows record `lifetime_mode` (`finite` or `never`); revoke rows and historical rows remain null.
- Given fresh migration or 022-to-023 upgrade, historical finite rows retain expiry and `never_expires = false`/null lifetime_mode; explicit indefinite rows require `never_expires = true` with null `expires_at_ms`; contradictory booleans/null expiries, omitted expiry implying permanence, and invalid finite expiries fail check constraints.
- Given indefinite rows, GET /management/v1/proxy-tokens/list returns `expiresAt: null` (never 0), revoked wins, finite expiry <= now is expired, otherwise active; malformed/non-array/contradictory rows fail 503. Metadata history/detail and credential verifier/store accept only explicit indefinite state, reject contradictions, and retain clock/digest/owner/policy/revocation/active checks.
- Given indefinite tokens, immediate and repeated ID-only revocation works; owned chat and self-service runtime accept the credential past finite expiry and reject it after revocation. Built-in dashboard provides full EN/KO localized presets, exact custom UTC/Unix-ms parsing and review milliseconds, immutable reviewed target/mode snapshot, explicit Never confirmation warning, localized Never inventory display, distinct active/revoked badges, and inventory refresh after both issuance and revocation; malformed issuance success (for example HTTP 200 with extra properties, or wrong keys/status) is treated as uncertain delivery without token reveal or automatic retry. The separate English-only DOM issuance panel (`token-issue-panel.ts`) supports presets, custom UTC/Unix-ms, unselected-by-default Never with warning, immutable review and one-time reveal/clear/handoff but has no EN/KO localization or inventory read; shadcn `TokensView.tsx` localizes presets/custom/Never review, warning and result display and clears reviewed snapshots on edits, but has no inventory read/detail or automatic inventory refresh yet, while both issue and revoke mutations retain single-flight one-time secret semantics.
- Rollout disables new indefinite issuance and reconciles or revokes indefinite rows before downgrading readers; historical migration bytes and finite credentials remain untouched. See [plan](plans/1301-proxy-token-lifetimes.md).

### Return from request audit (#1109)

From a paginated Usage view with unsaved edits, open the related audit and return. The fresh Usage request uses the prior applied filters and exact cursor, displays the unsaved edits, and prevents late Audit downloads. Terminal authorization failures still clear history.

### Scoped proxy credential metadata (#1111)

Exact detail returns no result for missing and other-principal IDs. Inventory preserves stable ordering through timestamp ties, excludes foreign rows, and returns only bounded pages. Both paths reject malformed results privately and report revocation before expiry without selecting secrets or writing lifecycle events.

### Bounded whole filtered history CSV (#1113)

Both history exports start at the first page of the captured scope, keep one header, and preserve multiline CSV values. Denial, changed headers, invalid continuation, cancellation, deadline, and limits do not return partial CSV.

## Audit current-page metadata CSV (#784)

Apply Audit filters and download metadata for the current page. Verify a fresh read with the exact applied query, six columns of projected metadata, and no delivery on denial. Check the bundled controller and the canonical mounted History action. The existing server CSV action remains available.

## Model lookup recovery (#784)

For both catalog mounts, fail a model detail request with a temporary error and retry from the error view. Verify the same model URL is requested once, the list is not fetched, and controls held from earlier renders issue no requests.

## Local native Usage acceptance (#642)

Run `CHROMIUM_PATH=/path/to/chromium npm run management:usage:browser` with a local browser executable. The runner uses a temporary profile, loopback requests and signed synthetic credentials kept in server memory. It exercises canonical History with migrated PGlite and checks self scope, Unknown metadata, filters, opaque paging, downloaded CSV bytes, fresh IAM denial, expired credentials, audit failure and late-result teardown. See the [plan](plans/642-canonical-usage-browser.md).

## Canonical workspace artifact (#643)

Run `npm run --silent management:workspace:build -- --output /absolute/new/workspace.js` locally. Verify repeat builds produce identical bytes and SHA-256 receipts, existing paths are preserved, and the owned canonical listener serves the pinned module. The public module begins signed out. Trusted session mounting and installed acceptance are separate.

## Signed-in history detail disclosure (#642)

- Usage details retain exact attempt and billing metadata, including historical price versions. Both detail panels omit credential IDs and recorded policy versions.
- Audit details render individually labeled scalar diagnostics. Zero and false remain explicit, absent values read Unknown, and nested metadata stays out of the panel. Usage identifies one recorded attempt. The panels explain a recorded upstream target, and Audit explains a possible charge only when the event marks it as possibly billed.
- Expanding details uses the authorized page already loaded in the workspace. Existing export, refresh, denial, and identity teardown behavior continues to apply.

## FreeLLMAPI inactive preservation and Google text slice (#1040 / THE-55)

- Reconcile exactly 68 opaque credential refs (including the source ID gap), 63 platforms, 67 source-enabled, six custom identities, 691 chat/37 embedding/57 media and 691 fallback/profile entries; all destinations remain inactive. Keep 129 unbound models and unknown model IDs. Reject missing/duplicate/dangling metadata and injected credential/readiness/header-value fields with constant safe errors.
- Preserve empty endpoint scope, withheld nonempty scope, genuine database null and absent column distinctly. Static constructor/literal hosts are not destination approval; source aliases and effective auth schemes remain unknown except reviewed contracts.
- Offline Google string-text tests use pinned source-derived synthetic requests/responses, exact models-2/gemini-2.5-flash, an explicit separate destination alias, fixed official origin, isolated credential reference and bounded output. Reject other candidate/model/alias/origin, tools/images/streams/reasoning/richer controls before secrets.
- Preserve missing/partial usage and safe errors; pre-cancel before secrets, deadline/cancel during response body, and response-started failures never replay. Existing owned composition must deny missing/explicitly denied IAM, failed capability/health/quota/reservation/audit, and require per-attempt usage.
- Passing [offline cases](../test/freellmapi-google-text.test.ts) and [inventory cases](../test/freellmapi-migration.test.ts) establish neither full parity nor operational/live acceptance. All source credentials remain protected and untouched; no executable live budget, activation or bootstrap is established. See [contract](../contracts/freellmapi-migration.md).

## Source GET search protocols (#1066 / THE-91)

Exact SerpSearch/Brave rows and general/news shapes must preserve canonical percentencoding, full input/URL/response/field/projection bounds, native versus generated-rank provenance, scalar-safe entity clipping and unknown usage. Reject defaults/unsupported answers/routing overrides, malformed native/error/UTF8/URL data and forged/mutated contexts with no fetch/DNS/secret work. Full57-row evidence and8model/9credential axes remain inert; limited pure codec coverage is not invoker/authority/health/full search parity. See [contract](../contracts/source-search-get-protocol.md) and [plan](plans/1066-search-get-codecs.md).

## Isolated NVIDIA single-function codec (1055)

- Explicit tight bounds and proposed versioned profile capture complete tools/history/choice without conferring admission or defaulting liability. Caller parallel=true, unsupported schemas/richer modes and malformed or ambiguous history deny before any future transport.
- Synthetic source-derived wire uses exact upstream model and serial tools without stripping accepted schema restrictions. Responses require one exact declared/choice-matching call, bounded schema-valid arguments and fresh correlated IDs; absent usage remains unknown and explicit zero survives.
- No tools execute and no secret/DNS/network/authority ports exist. Future postcontact parser/accounting failure must remain uncertain without replay or success acknowledgment. Backend safety hold and absent integration remain release constraints, not satisfied by codec tests. See [contract](../contracts/nvidia-single-function.md).

## Kokoro queued and supplied-WAV codecs (#1073)

Source media19/NULLkey and same-platform credential42 remain independent/inactive. Exact voice/request framing, incomplete queued state and strict unfetched artifact metadata precede separately supplied bounded PCM16 WAV observations; malformed Unicode authority/path, cross-request data handles and RIFF/fmt/size/chunk failures deny without calls, secret forwarding or raw errors. See [contract](../contracts/source-kokoro-media-protocol.md): narrowed structural facet is not playback/quality/upstream-byte proof, measured usage or actual admission/accounting integration, and broader THE55 remains active.

## Six-model multipart transcription source codec (#1078)

Six exact Groq/Cohere/OVH NULL-key source rows retain inactive/unknown authority and independent platform credentials. Concrete multipart bytes parse back offline with source field order/original binary and native newline behavior; complete entity overhead/file/input/profile/boundary/filename/MIME/PCM caps deny malformed or unsupported intent without calls. See [contract](../contracts/source-multipart-transcription.md): request-bound versus returned model identity, finite metadata/unknown usage and absent/null/empty versus unsupported richer segments stay explicit; no actual invoker/accounting/held integration or full transcription/THE55 parity is established.

## Offline ElectronHub inline PNG subset (#1080 / THE-98)

The pure two-model codec preserves exact proposals and all9 image rows, serializes no invented PNG selection field, validates bounded noninterlaced RGB/RGBA PNG rasters, and rejects malformed or unsupported bytes with constant errors and zero fetch. Independent synthetic FFmpeg raster hashes establish only container/raster behavior. Usage, quality, provider validity and authority remain unknown; no public API, discovery, transport, admission/accounting or OpenRouter compatibility expansion is established. See [plan](plans/1080-electronhub-inline-png.md) and [contract](../contracts/source-electronhub-inline-png.md).

## Offline AI Horde text subset (#1084 / THE-100)

The pure source codec must preserve31 original models/30 literal identities plus the unresolved inactive row, exact68 credential namespaces and NULL key assignments. Explicit bounded text history, output minimum16 without flooring/defaulting, stop-array intent and strict supplied model/choice/finish/JSON/usage parsing must pass synthetic zero-fetch tests. This blocking historical proxy framing is not native streaming, anonymous permission, billed/free usage, worker identity, actual admission/invocation or complete OpenRouter/provider/runtime parity. See [plan](plans/1084-aihorde-text.md) and [contract](../contracts/source-aihorde-text.md).


## Independent management readback (#1138)

- Exercise authenticated normal management and bounded loopback GET paths with synthetic explicit grants, default/explicit Deny, foreign destination/principal scope, revoked accounts and mandatory audit failure. Existing usage/configuration permissions alone must deny, and denial must precede source access.
- Missing, malformed, mismatched, expired, stale, future or insufficient health evidence returns unavailable. Fresh explicit unhealthy evidence remains unhealthy. Evidence that expires before socket commit cannot release a successful read.
- Reservation readback preserves exact decimal budget/exposure, zero limits, blocked state and admitted requests without refunds. Unresolved old-window liability remains included; settled old-window debit is excluded. Missing/expired policy or incompatible historical currency/window layout returns unavailable, and no foreign-principal state is projected.
- These synthetic checks establish no production grants, health-loader provenance, deployed SQL privileges, private ingress or operational cutover acceptance. UI cards and held bridges/items 348/349 remain unchanged. See [contract](../contracts/management-readback.md) and [plan](plans/1138-health-quota-readback.md).


## Bounded offline passive evidence (#1142)

- #1144: exact accepted envelope, pinned binding and public-key digests appear only in the same protected access-audit row, with unchanged request/principal/IAM policy versions. Public output remains redacted; clones/caller hashes cannot forge identity association. Replacement changes the next correlation without changing a prior response.
- Migration 019 preserves NULL old rows and legacy INSERT behavior; missing schema, failed durable write and expiry after committed audit withhold correlated readback. Run the isolated rollout contract against disposable PostgreSQL as well as embedded fixtures. Separately review schema/role rollout ordering and retain operational source-authority, HA/TLS and admission/settlement holds. See [plan](plans/1144-offline-audit-correlation.md).

- Signed synthetic success and unhealthy evidence preserve original timestamps; source/scope drift, tamper, malformed/missing references and stale/future/expired evidence withhold. Repeated well-formed references are permitted without an independence claim.
- Pending source timeout and caller abort reach the actual transport signal and withhold late completion. The fixed-file adapter rejects oversized, missing, symlink and aborted reads.
- Canonical management tests require session and exact IAM before source access, redacted no-store responses, protected durable audit success and failure, and evidence/envelope expiry commit fencing. Staggered samples must cap commit at the earliest contributing expiry, including when older-sample removal changes minimum count or failure ratio before the newest expires.
- These isolated checks confer no real source authority, deployed restricted privileges, grant, registry, provider invocation, admission, settlement or operational acceptance. See [contract](../contracts/synthetic-passive-health.md).

## Validation-only owned startup

A pinned complete migration bundle and matching actual PostgreSQL system identifier/database OID permit a single-use connection-bound handoff into the owned listener without migration DDL. Missing, altered or extra history, wrong target, missing read privileges, and forged/reused/abandoned handoffs deny; startup failures close the connection. Installed migrated startup remains unchanged. See [contract](../contracts/owned-validation-startup.md) and [plan](plans/1153-owned-validation-startup.md). This seam does not enable inference cutover.

Supervised owned-chat acceptance additionally denies unpinned/mixed workloads, optional writers/SSO/alternate credentials and wrong factory bytes before import. Disposable native HTTP verifies mandatory audit failure and unauthenticated admission denial, runtime DDL/history/audit-mutation denials, serving lock-loss ingress withdrawal, exact workload/role/session fences before replacement, blocked cleanup and explicit feature-disabled503 rollback retaining all019 history and correlated audit. Operational authority remains separate; see [contract](../contracts/supervised-owned-chat.md) and [plan](plans/1156-supervised-owned-chat.md).

## Native management workflows (#1167)

- Verify the deployed built-in `/management` console preserves direct root login, remembered native cookie sessions, existing paths, hash bookmarks without redirecting `/`, strict CSP, and zero unsafe DOM sinks.
- Verify model catalog filtering/sorting, model detail ordered fallback chain display, visual routing/fallback chain editing (add route, reorder candidates, remove-last-candidate guard, server-side `credentialRef` hydration from trusted `loadRegistry`, save new immutable revision, 2-step publish with CAS conflict handling, reload persistence).
- Verify opt-in pluggable provider account routes fail closed (`404`) when unwired, and when wired enforce anonymous denial (`401`), existing IAM (`routing:ReadConfiguration`/`WriteConfiguration`, explicit Deny precedence), CSRF (`403`), audit durability (`503`), write-only encrypted persistence, immediate browser secret clearing, and strictly redacted readback with zero credential leakage in responses or audit records.
- Verify durable usage analytics count distinct requests and per-attempt outcomes separately, report measured latency min/avg/max and model/provider breakdowns without fabricating zeros on empty or missing-usage pages, and keep existing shadcn/summary compatibility. Real production encrypted key custody, routing writer bootstrap provisioning, NPM path allowlist coordination, and Juice visual redesign remain separate dependencies; see [plan](plans/1167-management-workflows.md) and [contract](../contracts/builtin-management-auth.md).
- Verify opt-in custody wiring (`feat/1167-management-custody-wiring`): `IAMROUTER_MANAGEMENT_ROUTING_WRITES` and `IAMROUTER_MANAGEMENT_PROVIDER_ACCOUNTS` stay disabled by default and fail closed on missing/partial/symlinked/group-world-accessible/malformed configs or missing optional tables before listening; when wired on synthetic PostgreSQL with PR `#1161` `createEncryptedProviderStore` (`56a6b054`) and external wrapping-key custody, verify ordered fallback persistence and encrypted write-only key creation/rotation across runtime restart, explicit Deny/anonymous/CSRF/durability (`503`) denials, zero secret/key leakage in SQL/responses/audit, and reversible flag disablement preserving populated ciphertext; see [plan](plans/1167-management-custody-wiring.md).

## Isolated encrypted provider storage (#1160)

- Dummy PostgreSQL schema installation, encrypted round trip, randomization, missing reference, substituted row, tampered metadata, missing/wrong keys and SQL failure reject safely where applicable; dummy rollback removes the optional table.
- Wrapping keys and plaintext never enter SQL. No runtime migration registration or inference composition is enabled. Production key custody and independent request authorization remain activation holds.
- See [contract](../contracts/encrypted-provider-storage.md) and [plan](plans/1160-encrypted-provider-storage.md).

## Automatic provider model catalogs (#1211)

- Existing saved model controls remain usable while another provider catalog is slow; independent catalogs complete with bounded concurrency, and disposed/reloaded panels abort obsolete discovery.
- Expanded advanced model editing, draft values and usable keyboard focus survive background discovery completion and Edit/New actions. On a management 401, all active discovery signals abort immediately, queued accounts stop and late responses leave the expired panel empty.
- Edit a saved enabled model, change its name, disable it in the flat list and Update: it remains disabled and retains the name edit. Merge clean saved binding/bound changes, preserve local edits, and require explicit review of divergent fields before Update. Missing records and redirected draft identities cannot silently replace saved definitions.
- Preserve a selected substring, backward selection and middle caret through successful/failed background discovery only for the same unchanged draft field. Edit/New/save/reload discard stale selection context.
- Stale/missing or rebound checkbox-write readback never announces success or retries a write automatically.
- Repeated navigation reuses revision-bound catalogs; automatic admission defers excess accounts while preserving interactive Playground capacity. The server limits discovery to eight within the unchanged twelve-request principal window, preserving four Playground admissions across page reloads; throttling and allowlisted custody/endpoint diagnostics remain distinct. Ineligible existing registrations remain available for repair without becoming callable candidates.

- After saving or enabling a supported direct account, opening Models automatically discovers its catalog, including NVIDIA NIM. No routine upstream ID or runtime-bound entry is needed to enable a discovered model.
- Check and uncheck catalog models, reload, and verify persisted enablement; preserve explicit existing IDs and bounds and registrations missing from current upstream discovery.
- Distinguish failed discovery, unsupported adapters and empty catalogs; retry without losing registrations or enabling anything implicitly. Read-only sessions perform no discovery POST or model write.
- Enabled models are selectable as routing candidates and authorized Playground choices. Save a router in Routing & Fallback, then verify its authorized Playground and external Bearer `/v1/models` and `/v1/chat/completions` behavior, including controlled upstream failure and fallback. Report deployed-provider verification separately.


## Router capacity (#1228)

Routers support up to 1,024 configured model candidates with ranking priorities 0–1,023, independent of request attempts (still 1–32), deadlines and liability admission. Save and stored reads round-trip 33 and 1,024 candidates. Existing configurations remain valid. Eligibility is evaluated before strategy selection and attempt truncation, so an eligible destination beyond position 32 can execute while attempts stay bounded. Both management surfaces support filtered bulk addition of eligible enabled models without changing account or model activation. See [plan](plans/1228-router-model-cap.md) and [contract](../contracts/self-service-models.md).

The #1228 maximum-identifier follow-up validates the expanded editable router envelope before committing under a 1 MiB Save bound; owned configuration/dry-run and routing/catalog reads use 4 MiB bounds. Jev locally enforces the Malkuth-2B 2–8 option limit (each <= 160 characters), 384 head-token and 512 rendered-token bounds, and 1200 complete-state characters, with explicit whole-pool fallback instead of sliced metadata; legacy 255-option audit/trace readback remains supported. See the updated self-service contract and verification.

The second #1228 review adds prewrite owned read/edit-envelope validation at 4 MiB and a 16 MiB aggregate preauthentication request-body reservation cap per private management listener. Boundary rejection stores no revision or publication change; reservations release on failure, and damaged duplicate model IDs preserve first-match behavior.

## Model health runtime and purpose separation (THE-281 Phase 2)

- `gliner2-pii` and `starcoder2-15b` remain visible as legacy heuristic `unknown` with fine `other`/`completion` labels, never auto-sync into chat, and are excluded from chat discovery, public catalogs and the 2–8 Jev shortlist; legacy `allowUnclassified`/`chatOptIn` confirmation cannot bypass the strict chat gate; provider evidence always wins.
- `RouterModel` purpose is strict with chat default, preserving stored non-chat purpose when an old editor omits it; router saves validate additions and purpose changes per router, preserve removable legacy mismatches that runtime skips, use generation CAS, and keep non-chat purposes config-only while permitting matching saved disabled references. Unknown/non-chat writes are rejected with 400 `model_modality_unsupported`, and the legacy `/management/v1/registered-models/chat-opt-in` route is closed and cannot opt a model into chat.
- With optional model-health SQL absent or incompatible, legacy routing remains; a read-only role consumes cooldown rows without writing; a writable store records runtime successes/failure cooldowns with closed reason codes, skips cooling candidates, rechecks before liability, keeps health out of the resolve fingerprint for same-request fallback, and never learns predispatch/local/cancelled/malformed-200 outcomes. Long-to-short transitions reset the short streak.
- Layer 3 ranking queries bounded audit history once per multi-candidate call only when readable and indexed, requiring numeric `httpStatus: 200`, current `routeVersion`, and candidate membership or unique delegated upstream identity; ambiguous, stale and unmarked rows are ignored. Explicit priority wins; verified history breaks equal-priority ties. Successful attempt audit carries observed `httpStatus: 200`; failed 404 audit carries enum-only `diagnosticReason`, `bodyShape`, `contentTypeClass` and `retryBlockedBy`, with zero raw body, secret or prompt persistence. Canonical non-usage/non-content 404 shapes retry on the non-OpenAI `e23045` path with `possiblyBilled: true` and unverified billing. See [plan](plans/the-281-model-health-runtime.md).

## Optional modality metadata failure isolation (#1233 / THE-243)

Native PostgreSQL through `adaptPostgresPool` must reproduce an optional query error and then preserve normal model create, activate, enable/disable, settings update and router save behavior. Cover wrong account/model column types, permission combinations, lock and statement timeouts, bounded retries, restored caller timeout settings, failed refresh, truthful read/write health and sanitized deduplicated logs. Provider-declared non-chat still denies admission using existing classification evidence. Account deletion must remove the account and credential when optional cleanup is skipped or fails; mandatory account/model audit failure still rolls back the authoritative write.

Verify the unchanged migration sources and strict JSON contracts against exact b7dbba81389f5eb7be7eb8f03440d3acd161f8bf on an isolated synthetic 3357-model, 2218-enabled, 34-account fixture. Baseline reads, settings edits, enable/disable and router resave must retain every ordered candidate in router/custom-1. This does not certify a live export; 755c53a6 is not a compatible rollback for this router. See [plan](plans/1233-metadata-isolation.md).
## Thousands-scale catalogue access (#1230)

- At 2,000 and 5,000 models, discovery is complete or explicitly fails; it never silently truncates. Over 8,192 upstream rows is rejected.
- Successful account discovery persists new chat models disabled and leaves router assignment unchanged. Refresh preserves existing settings and enablement, including records absent from the latest response. A failed refresh deletes nothing.
- Saved inventory and each router accept up to 8,192 entries, independently of the existing 32-attempt limit and serialized router write budget. Existing 1,024-entry records and provider accounts remain readable.
- Management pages return at most 100 definitions with a keyset continuation and bounded search, account and enabled filters. Long multibyte names cannot prevent page retrieval or removal. Legacy full-list clients retain their response shape and a finite 16 MiB envelope.
- Both consoles and Playground consume every page and reject repeated cursors or aggregate overflow. Public `/v1/models` stays unpaged, includes every caller-eligible entry, and hides explicit provider Deny entries. At 5,000 maximum-width model IDs, verify complete output and its measured byte size.
- No destructive migration or automated downgrade reduction is allowed. Demonstrate old-version read/validation behavior with representative data before declaring rollback safe.

## Large catalogue review boundaries (#1230)

Maximum-width discovery uses a finite 4 MiB response envelope. Audit history preserves complete events and uses a 3 MiB event-page budget with a continuation probe inside a 4 MiB transport/client envelope; aggregate audit CSV downloads remain bounded at 8 MiB, while usage downloads retain 2 MiB. Tests cover 5,000 discovered models and three complete 8,192-candidate selection events across successive pages. Supported integer weights use a prefix-sum tree for full weighted ordering; authorization and reservation liability still cover every eligible candidate, and execution stays at at most 32 attempts. Public model listing remains complete and caller scoped.

New paged browser assets require the corresponding server. When downgrading, deploy matching assets/server and reload clients; query rejection closes access until compatible code is restored. Retain large configuration, audit and financial rows without truncation. Older validators cannot display larger selection evidence or operate larger bindings, so restoring a compatible build is the non-destructive recovery.

The React audit workspace exposes Previous/Next for byte-limited history, complete event details and authorized current-page CSV export. Filter changes reset the cursor; refresh retries the current page. Controller invalidation suppresses stale reads/downloads, and a fresh denial clears evidence. Monetary admission indexes resolved models once with first-match semantics while retaining every authorized candidate binding and reservation slot, even when only one attempt is configured.

## Capability, activation and routing distinction (#1235 / THE-244)

Exercise declared chat, multimodal-input chat, declared image/embedding, unknown and heuristic non-chat through projected reads and actual Models/Routing/Playground in both consoles, desktop/mobile and EN/KO. Distinguish saved activation totals from chat-compatible totals, require unknown confirmation, deny provider non-chat even with confirmation, preserve disabled/legacy rows and router membership on refresh, reject malformed execution DTOs, and keep current IAM-filtered API catalog/count/Playground consistent. Routing edits must not change model activation; Models toggles must not change router membership. Verify exact b7dbba81 synthetic 3357/2218/34 configuration and all 2218 ordered router/custom-1 candidates without new stored keys or migrations. See [contract](../contracts/model-execution-eligibility.md) and [plan](plans/1235-capability-eligibility.md).

## Truthful routing failure details (#1245 / THE-255)

With a synthetic 2,218-candidate Jev router, a first HTTP 404, and explicit budgets 1/2/32, verify local candidate-limit fallback with zero Jev calls and exactly one provider contact. A 503 reaches a healthy backup only when the configured plan permits it; pre-dispatch skips retain ordinal zero and authorization still precedes selection. In both EN and KO, Playground explains the known Jev reason, identifies a terminal provider stop, labels plan exclusions as not tried, and collapses more than eight listed attempt-limit exclusions behind an expand control. Expanding retains supplied rows; unknown diagnostics never display raw error text. No routing, accounting, saved-budget or production behavior change is implied. See [plan](plans/1245-routing-diagnostics.md) and [verification](verification/1245-routing-diagnostics.md).

Feed actual synthetic owned-route traces into the EN/KO panel: a retryable HTTP 503 finishing at 1,001 ms under a 1,000 ms routing timeout and maxAttempts=2 must explain deadline exhaustion after one contact, not terminal provider failure. An explicit deadline reason works without timing fields; a reason-less trace requires compatible retryable/no-content/timing evidence. The exact 1,000 ms boundary also stops for deadline. Retryable failures reaching budgets one or two explain attempt-budget exhaustion; pre-dispatch skips do not count toward contacts. A possibly-billed NVIDIA 404 remains a terminal provider error even after the deadline or at the attempt cap. Absent budget/content evidence must not invent a budget cause; elapsed total duration alone cannot relabel a recorded failover disposition as a deadline stop.


## Retired OpenRouter execution (THE-267 / #1253)

Known OpenRouter destinations, including explicit custom origins, are unavailable before provider secrets, DNS/network or reservation. Local /v1 and /api/v1 client compatibility and unrelated approved generic providers remain. Stored accounts, flags, models, metadata, mappings, audit/usage and ordered router definitions remain readable without rewriting rows or migrations. Active catalog, discovery/final-provider lookup and hosted dispatch are retired; an old binary can restore connectivity and needs a separate guarded rollback decision. See [plan](plans/1253-retire-openrouter.md), [contract](../contracts/retired-provider-destinations.md) and [ADR 0018](adr/0018-retire-openrouter-execution.md). This supersedes older hosted-provider requirements, not local wire compatibility, and makes no production egress claim.
## Provider-neutral streaming boundary (THE-267 slice 1, #1251)

An isolated regression process refuses OpenRouter/delegated module loading and provider fetch while executing native OpenAI/Anthropic/Google consumer/invoker and managed delivery suites. Neutral-boundary tests preserve exact SSE fields, unknown usage, signature assembly, terminal ordering and legacy function/error-constructor identity. Existing direct/delegated and both-base client conformance remains required. Provider preset removal, saved-route changes, custom destination policy and the full zero-request matrix are excluded from this slice. See [plan](plans/1251-neutral-stream-primitives.md) and [contract](../contracts/provider-neutral-streams.md).
# THE-270 browser-local appearance

- Both authenticated management consoles offer seven independent palette choices in personal Settings: Theorvane (default), Catppuccin, Tokyo Night, Nord, GitHub, Gruvbox and Solarized. System/light/dark mode remains independent and retains its existing local preference key. THE-275 makes sign-in a read-only consumer of saved, validated appearance: it has no palette/mode controls and records no new theme preferences.
- Reload restores validated browser-local choices before stylesheet paint using a same-origin script under the current CSP. Invalid/unavailable storage defaults safely; preferences never become server/account/authentication state. Switching in authenticated personal Settings preserves the current console view and session state.
- The exact official 2.4.0 release package is anonymously installable with lockfile integrity verification in local, CI and Docker contexts, without registry credentials or workflow trust changes.
- All 14 variants retain accessible semantic text/status/focus pairs and responsive keyboard access. The 16-entry Handoff manifest (15 files and one source module) remains byte-identical. Models/Routing responsibilities, authentication controls and the THE-267 OpenRouter retirement invariant remain unchanged.


## Model health management endpoints and purpose-aware UI (THE-281 Phase 3 / item 1877)

- `GET /management/v1/registered-models` (full and paged) projects `healthStorage` distinct from `unverified` and per-model `health:{status,cooldownUntilMs,lastCheckedAtMs,reasonCode,httpStatus}` for all seven statuses; absent, incompatible or unreadable health storage degrades to unverified projections with `missing`/`unavailable` storage status.
- `POST /management/v1/registered-models/reset-health` and `/probe` enforce session/CSRF/origin, write IAM and strict 4096-byte bodies (probe literal `confirmBillingRisk:true`, 125000 ms deadline), reject extra/URL/prompt/bulk fields before dispatch with 400, return 403 denied, 409 stale revision, 429 throttle and 503 unavailable, never fall through to Playground, and audit every outcome. The legacy `/chat-opt-in` route is closed and cannot bypass strict chat classification. Reset locks/CAS/audits in one transaction, is a no-op on absent rows and never enables a model. Probe preflights state SELECT/INSERT/UPDATE, events INSERT and sequence USAGE, writes state plus history atomically, uses one runtime prober (`maxBatchSize:1`, per-account serialization, 2s spacing, 12/min/principal management admission), captures per-run authenticated context before queue waits, revalidates direct alias/revision/enablement/public origin/principal after waiting, runs internal owned scope only with fixed ping `max_tokens:1`, no fallback, target-only cooldown bypass, preserved model/provider IAM/pinned secrets/limits/reservation/usage/audit, real-upstream outcome capture, separate local denial propagation, abort support and duplicate runtime-learning suppression; the scheduler remains disabled by default.
- Shared built-in/workspace Models shows only Chat (LLM) and the isolated Embeddings modality tabs, with all seven health statuses, expiry, storage notice, reset and billing-risk confirmation dialog (Cancel default focus, focus restore, double-submit block, refresh after result) while preserving PR #1273 issue pills, affected account names, keyboard focus and snapshots; legacy unknown/non-chat rows stay cleanup-only without manual chat opt-in or unclassified confirmation. Routing keeps strict chat-only selectable candidates with filtered count and legacy incompatible warning/review/removal that still saves valid edits, and preserves tied priorities. Both consoles, EN/KO and mobile wrapping are verified with sanitized screenshots. See [plan](plans/the-281-model-health-management.md) and [verification](verification/the-281-model-health-management.md).

## Item 1908: fallback walking, compact Jev evidence and reply judgment

- Unknown-wrapper non-OpenAI HTTP 404 (including unexpected `type`/`status`/`request_id`/`path`/`timestamp`/`error_code` fields and non-JSON MIME) walks to the backup HTTP 200 with `possiblyBilled: true`, `billingGuarantee: unverified`, `diagnosticReason: non-openai-no-usage-404` and actual `json_object`/JSON diagnostic classes; backup usage carries `possibleDuplicate: true`.
- Every negative 404 case (usage/tokens including zero, billing/quota/payment/receipt/amount/debit, generated output/content/assistant/completion markers, contradictory success/status, choices/candidates, stream data, duplicate keys at any depth, malformed JSON, arrays/scalars, overdepth, incomplete/read-fault/oversized bodies, non-canonical prose) still stops; strict direct-OpenAI `model_not_found` remains `possiblyBilled: false` and `verified-nonbillable`.
- Explicit hard quota/payment 429 stops without contacting backup; transient 429/408/5xx/network/timeout before delivery fails over; client abort propagated into managed classification, delivered bytes/SSE, expired deadline and exhausted candidates stop. A complete pre-delivery upstream HTTP 402 on one `accountId` fails over to another eligible account preserving exact `httpStatus: 402`, `possiblyBilled: true` and unverified billing, prior timeout exposure, duplicate flags and sent-attempt accounting without inventing zero usage or charge while skipping sibling candidates on that same `accountId` for the remainder of the route and during active cooldown via the request-local failed-account set, active 402 health rows, and the bounded account-scoped soft cooldown when durable health is absent or degraded; the same upstream model on a different healthy account remains eligible, model-specific restrictions such as 404 remain pair-scoped, and all 402-blocked candidates stop cleanly with zero plan expansion.
- Complete empty/whitespace 2xx and proven no-output service-error wrappers without usage set typed `nonAnswer` failover with `delivered: false` and observed actual status; malformed opaque JSON stops; failed 200 never marks model health healthy and persists failed numeric `httpStatus` 200; failed 404 persists `httpStatus: 404` with enum diagnostics; succeeded audit remains strictly numeric 200.
- A 2,751-candidate compact Jev route selects a longest fitting 2–8 prefix (8 options within 384/512 and 1200 chars), uses concise distinct labels, maps both selected choice and sorted scores back through an immutable request-local label map (raw IDs rejected), and reports `budgetCap`/`firstRejectedCount`; labels unavailable/skipped if fewer than two fit.
- Jev provides only fixed ordered descriptors (`apology`, `temporary`, `unavailable`, `retry`, `later`, `negation`, `service`, `error`) and a same-header/one-current-row `usage=n` plus `reply=` state; unknown substantive text or echo is skipped. With default `allowSemanticNonAnswerRetry=false`, confident `service_error_only` preserves the 200 and records attempt telemetry; with explicit true it fails over as unverified `nonAnswer` with `possiblyBilled`, failed usage and subsequent `possibleDuplicate`; answered/uncertain/invalid/truncated/disabled/timeout/422/transport errors preserve the completion and failed judgment is `unknown`, never `"no"`. Abort/deadline always stop.
- Missing or `SELECT`-only `model_health` degrades gracefully without writes/DDL; audit evidence is checked independently of health mode; actual Jev HTTP status including success 200 is captured before JSON parse and projected in trace/audit.

## Cache read/write token accounting (#1297 / THE-290 PR 2)

- Verify both usage writers, reservation handoff and the PostgreSQL ledger persist normalized OpenAI/Anthropic/Google cache read/write counters for nonstream and SSE paths, with legacy rows missing fields reading as `null`, explicit `0` remaining `0`, positive safe integers exact, and malformed stored counters rejected. Cache tokens never add to prompt/input/total tokens and never change reservation, quota or billing estimate math.
- Verify current-page analytics, per-record details, provider usage summaries, JSON/CSV exports and sanitized scoped traces expose cache read/write tokens, reporting coverage, hit rate and matched-row token fraction. Zero denominators return unknown (`null`), rows missing cache reporting are excluded from the token fraction, and possible duplicates/possibly-billed attempts stay separate without inferred savings.
- Verify existing authentication, IAM, audit and self-redaction gates remain unchanged: denied usage/trace reads leak no usage or cache metrics, and PR 3 `THE-289` cache-warm affinity and PR 4 client-held opt-in session memory remain separate follow-ups.

## Cache-warm affinity (#1302 / THE-290 PR 3)

- Verify the process-local `cacheWarm` store caps at 4,096 entries with true LRU eviction, expires after five idle minutes with sliding refresh on hit, uses an independent 32-byte random HMAC-SHA256 secret per instance, and binds tenant/principal/handle/account/origin/model/provider/credential/account revision so identical handle strings never hit across tenants, principals, accounts, origins or models. Inspect opaque keys/fingerprints only: raw session IDs, cache handles and prompt content never appear in store keys/entries, errors, logs, traces, usage or audit records.
- Verify explicit validated body `session_id` and explicit `google_cache` reference handles activate warm lookup/recording on owned self-service routes as distinct handle kinds (`session` vs `google-cache`) while absent/header-only handles perform zero LRU writes and leave `cacheWarm` undefined; explicit body `session_id` is stripped before compatibility checks/upstream serialization and never echoed.
- Verify optional `cacheWarm?: boolean` on candidate/Jev metadata and evidence breaks only equal-priority/same-tiers ties before ASCII ID ordering, while higher router priority, better `fallbackTier`, a valid Jev selected winner and explicit strategy pin remain authoritative.
- Verify disabled, cooldown, quota-shortage/unavailable/unknown-quota, capability-mismatched (for example missing tools/context bounds) and compatibility-skipped candidates suppress warm preference before ranking/shortlisting without refreshing its TTL/LRU and fall back immediately; upstream 4xx/5xx/network/timeout failures, unsuccessful exits (concurrency denial, deadline expiry, thrown errors, pre-invocation failures), credential/account/model/origin fingerprint changes, explicit Google cache delete, expired Google scope pruning/eviction and idle expiry invalidate the warm entry immediately, and only completed successful reuse refreshes the sliding TTL.
- Verify zero database migrations (`001`–`022` unchanged), zero reservation/quota/billing/pricing changes and zero retired `openrouter` changes; PR 4 client-held opt-in session memory and router-policy persistence remain separate.

## Client-held opt-in Playground session memory (#1306 / THE-290 PR 4)

- Verify both hosts show a localized warning without chat content after sign-out or 401 if browser erasure fails, even without a mounted Playground.

- Verify swallowed removals fall back to an empty record or show an erasure warning. Conflicting deletes preserve the newer record and offer reload and retry. Labeled API keys exclude chats and eligibility notices update on model changes.

- Verify revoked or replaced sessions cannot restore saved chats through late replies, cleanup or settings changes. A failed deletion rewrite leaves no deleted text. Invalid identities and failed writes leave memory off. Credential-like text excludes the whole chat with a notice while live requests and remounted drafts remain intact.

- Verify default-off Playground performs zero browser-storage writes through target/model selection, sampling, system prompt and sends; opt-in persists and restores validated conversations on reload, including system prompts and targets.
- Verify turning opt-in off, Clear/Delete, explicit saved-chat deletion, sign-out, 401/session clear and malformed payload cleanup immediately remove the scoped key, while stored memory never crosses principals or origins and never contains API keys, tokens, cookies, auth headers or provider blobs.
- Verify restored messages pass chat-completion `role`/`text` validation, malformed roles and oversized payloads are discarded without crashing Playground, stored entry count/bytes stay within `50` conversations/`524,288` bytes, cross-model switches replay only `role`/`content` messages, and oversize context returns the clear error with zero extra model calls or hidden summarization.
- Verify zero migrations (`001`–`022` untouched), zero billing/quota/reservation changes, zero retired `openrouter` changes, EN/KO key parity and `/management.js` strictly `< 1,048,576` bytes after formatting.

## Stateless cross-model continuity, prefix cache stability and opt-in Google caching (#1288 / THE-290 PR 1)

- Verify a self-service router with signed Google `thoughtSignature` history skips an incompatible OpenAI-compatible candidate before dispatch and routes only the compatible Google destination; when no destination can preserve signatures/reasoning, the request returns `400 invalid_request` with zero secrets or upstream contacts.
- Verify A→B failover sends identical canonical messages/tools/schema/controls across attempts (differing only in destination model), preserves validated pass-through message/tool property order, tool argument strings/key order and never appends partial Model A output to Model B; partial-output stream failover stops once Model A emits content and never calls Model B.
- Verify generated OpenAI/Anthropic/Google bodies are byte-stable across repeated identical requests and use static tools/instructions before conversation with dynamic fields last; caller array/property/schema order and signatures are preserved without global sorting.
- Verify OpenAI `prompt_cache_key`, `prompt_cache_options` and prompt-cache breakpoints are forwarded only on verified `api.openai.com`/`openai` transports with documented cache-capable models (`gpt-4o`/`gpt-4.1`/`gpt-5`/`o1`/`o3`/`o4`); Anthropic `cache_control` only on verified Anthropic with Claude 3+ models; unsupported models on the same official transport, plus Groq/Cerebras and other unverified compatible self-service hosts, receive none and fail `400` when no compatible destination remains.
- Verify `google_cache` defaults off with zero `cachedContents` calls; candidate pre-check runs wired preparation for both create and continuation halves; explicit create enforces `60`–`3600` second TTL (default `600`), pinned official origin, bounded 1024 scopes, rejects an empty static prefix (`400`) before paid creation, keeps cached prefix and generated tail disjoint, returns `google_cache:{name,expires_at_ms}` and `x-google-cache-handle`, emits native `cachedContent` on generate, and parses reported `cachedContentTokenCount` as `prompt_tokens_details.cached_tokens`.
- Verify cached Google function declarations/history metadata blocks `reasoning_effort` before paid creation and on owned reuse while text-only tails retain `thinkingBudget: 0`, including signed tool groups in the cached prefix.
- Verify reference/delete reject unknown, expired, cross-principal, cross-account and mismatched-model handles without leaking ownership; non-Google or OpenAI-compatible routes return `400` for `google_cache`; successful create followed by generation failure exposes only the dedicated owner-scoped header (never error body) and allows owner cleanup while denying other principals; explicit delete treats Google `404`/`410` as already removed and redacts provider failures; retries/failovers create at most one cache and delete zero caches; expired and restarted process-local scopes fail closed. ID-less Google tool calls use local UUID client correlation while native replay omits the synthetic ID. PR 2 ledger storage, PR 3 `THE-289` cache-warm affinity and PR 4 client-held opt-in session memory remain separate.

## Durable Jev selection evidence (#1289 / THE-289 PR 1)

- Fresh and `021`-upgrade migration tests verify additive tables, exact CHECK constraints, checksum history and digest mismatch rejection; historical `001`–`021` bytes remain unchanged.
- Role/grant tests verify reader/runtime/management/LXC separation, quota-only writes under explicit self-service enablement, LXC excess-grant rejection and missing-table/grant degradation.
- Account delete and origin-change invalidation remove present evidence rows under the admission lock; credential rotation removes only quota rows; permission failures roll back the account mutation and audit.
- Management endpoints require fresh session, same-origin cookie/management headers, CSRF on POST including preview, and read/write `routing-configuration:organization` IAM. Duplicate/unknown query keys return `400`, stale ETags return `409`, missing evidence tables return `200` degraded reads or `503` writes, and audit failure rolls back writes.
- Reviewed imports reject future/expired/TTL-exceeding timestamps, older source times and changed content at equal timestamps; exact repeats are idempotent. Quota parser/coalescer tests cover malformed/duplicate/joined headers, per-unit reset formats, `remaining <= limit`, 1024-entry capacity, 128-key batches, expiry, contention, mismatch and callback error isolation.


## Jev selection evidence wiring, fail-closed vision and management panels (#1298 / THE-289 PR 2)

- Verify live inference captures account versions before outbound calls, records parsed quota headers through the optional store only on live non-Playground `2xx`/`429`, cuts off stale account-version writes, and never persists raw headers or prompts; Playground, discovery and probes write zero quota observations.
- Verify optional price/benchmark/quota evidence reads are batched per exact binding, expire outside freshness, and degrade one table independently to `unk` without blocking inference; grouped local liabilities match admission window/demand semantics and provider quota remains advisory while locked admission preserves existing quota skip and denial status.
- Verify image requests reject heuristic, unknown, missing or non-provider vision candidates on the first attempt and fallback, revalidate fresh metadata before each attempt and send, never contact a stale/non-vision candidate when metadata changes mid-request, and return the existing unsupported `400` response when zero candidates remain.
- Verify equal-priority Jev Choice only considers the lowest numeric priority and best fallback tier, never crosses priority stages, rejects cross-priority winners, orders tied candidates by `bench`, `reliability`, `localLeft`, `provLeft`, `cost`, `speed`, `room`, `cacheWarm` and ASCII ID with unknown last, preserves fallback-tier-first account round-robin diversity, verified HTTP 200 ranking, soft-cooldown sinking, fallback-tier deferral grouping and complete fallback, and skips Choice for singletons without promoting later stages.
- Verify compact Jev admits 0/1/8/16/40/126 and larger candidate sets deterministically with exact `291/372` token fixture and inclusive `350/400` caps, `cacheWarm` absent/cold/warm buckets and optional `JevOptionEvidence.cacheWarm` slot, while reply judgment stays on its existing wire.
- Verify sanitized trace v2 keeps at most eight closed-set rows plus candidate IDs/counts/caps/choice/margin/fallback and drops malformed buckets or mismatched IDs; self-redacted traces, Playground responses and trace reads without `routing:ReadConfiguration` strip rows while labeling coverage process-local, and management runtime/operations share one trace store.
- Verify EN/KO Providers `Observed quota` stays separate from configured limits and discards late responses after account selection changes, Models `Reviewed rates and benchmarks` shows capability/source/expiry and explicit preview then import/clear with confirmation bound to the preview ETag/inputs/target/action and blocked after edits or stale ETags, Routing `Signals sent to Jev` is collapsible, explicit same-priority control changes only intended priorities without auto-renumbering, and singleton explanation is visible.
- Verify no SQL migration `001..022`, hosted OpenRouter reactivation, live provider/Jev call or production deployment is included; `management.js` remains strictly below 1,048,576 bytes after Biome formatting.

## Vision metadata enrichment and reviewed allowlist (#1309 / THE-289)

- Verify Ollama Cloud dual-envelope discovery merges `gemma4:31b`'s rich `["text","image"]` into its `data` row as provider chat, keeps `beam` text-only, omits `clef-2:35b-a3b` with `supported_in_api:false`, ignores missing or malformed rich rows, and fails closed on duplicate rich identifiers and conflicting input declarations without cross-model matching or changing OpenAI/Mistral/Groq/Google single-envelope parsing.
- Verify the reviewed vision catalog is immutable, schema-valid, uniquely keyed, cited with official HTTPS provider docs, dated, and expires fail-closed at `now >= expiresAt`; binding matches only exact normalized origin, stored base path, upstream model ID and correct origin/provider context with no prefix or wildcard matching.
- Verify provider-positive vision remains `provider` source; reviewed matches remain `reviewed` and never mutate stored classification metadata; explicit provider text-only, audio/video-only, non-chat and contrary-output declarations deny reviewed overrides (including NVIDIA `qwen/qwen4-35b-a3b` style metadata); Google's exact live origin/stored `/v1` synthesized text-only default resolves through a reviewed entry, only after discovery records omission. Explicit text-only inputs, legacy rows without omission evidence, wrong origin/base path or provider/dialect fail closed, including when rediscovery occurs during fallback or DNS resolution.
- Verify image requests resolve the reviewed allowlist both before selection and before each attempt/send: Google `gemini-3.8-flash` and NVIDIA `nvidia/nemotron-3.5-super-vl-120b-a12b` succeed, `gemini-2.5-flash` has no reviewed match, an allowlisted NVIDIA model with fresh provider text-only metadata is rejected with zero contacts, expiry changes to `400`, and a mid-request metadata change removes a reviewed fallback before send.
- Verify zero SQL migration `001..022`, billing/quota/reservation and retired `openrouter` changes, zero browser-server coupling, and `/management.js` remains strictly below 1,048,576 bytes. See [plan](../docs/plans/1309-vision-metadata-enrichment.md) and [contract](../contracts/self-service-models.md).

## Routing quality enforcement (#1308 / PR 2)

- An active 402 account cooldown excludes siblings from quality-only exhaustion and from available semantic retry alternatives. Preserve a buffered 200 when only such siblings remain.

- Verify `routingQualityEnforcementEnabled` defaults off: omitted or false with an empty reviewed manifest preserves prior task derivation, ranking, capability eligibility, sends, results and normalized SQL statements.
- Verify enabled enforcement with an empty manifest denies every candidate before reservation, Jev selection or provider send, returns HTTP `403` fixed code `no_eligible_model` in both `/v1` and `/api/v1` client formats with no model identifiers or criteria, writes one `owned-denied` audit with unchanged reason `no-candidates`, and consumes zero usage.
- Verify immutable `REVIEWED_ROUTING_QUALITY_CATALOG` is empty and manifest validation rejects missing, malformed, duplicate/conflicting, future, expired and normalized-field mismatched records, joins account-bound current benchmark by task with intersected validity, and rejects missing/wrong-task/future/expired benchmarks.
- Verify quoted and coordinated output targets require every named language, unresolved language names deny, and formats or styles alone add no languages. Verify enabled prompt classification extracts unambiguous output-language directives into required languages and enforces the agreed floor: low tier is allowed only for anchored simple greetings, single-arithmetic easy prompts (for example `2+2`), and easy quoted translations (for example `Translate cat to French` with verified source and target coverage), including a low verified-`ko` standalone greeting; ordinary standard chat including a three-turn English history requires verified mid; explicit coding verbs/algorithm requests and explicit reasoning directives require their matching high task (`code`/`reasoning`) benchmark; coding, reasoning, vision/complex, mixed-script, and non-greeting or explicit Korean-output prompts require verified high tier with complete required languages; rejects unverified/changed/conflicting/stale seeds and wrong-task benchmarks, and keeps paid Google Gemini routes eligible.
- Verify duplicate or conflicting benchmark rows preserved at the query boundary fail closed under enforcement rather than silently taking one, enforced selection rows use the capped effective tier for ranking and compact evidence, and known exhausted local quota is not reported as quality-only `no_eligible_model` while locked admission and 429 handling remain preserved.
- Verify Korean React timeout keeps `allam-2-7b` out of bounded Jev options, reservation attempts and provider sends, runs only a verified high retry-safe alternate, and denies cleanly with zero sends when the pool is empty; invalid or timed-out Jev choices cannot restore excluded IDs, and semantic retry skips reply judgment when the actual gated plan has no remaining eligible alternate. Skipped slots and known insufficient local balances cannot trigger judgment or turn a sole usable 200 into a failed attempt.
- Verify rolling quarantine boundaries `0/4` allowed, `0/5` quarantined, `1/5` allowed and `1/6` quarantined, five-minute expiry, benchmark/reviewed revision isolation, 21st-attempt eviction, success-only percentiles, and exclusion of health probes, local/pre-send failures, client cancellation, overall deadline and Playground successes at or beyond the elapsed attempt budget or overall deadline from rolling counts while billing, 429, breaker, soft-cooldown and failed-audit semantics remain preserved.
- Verify a later-account winner appearing only through new rolling evidence enters the bounded compact Jev options, leads deterministic fallback, is credited to its account in usage/trace, and respects `maxAttempts`; compare normalized SQL statements for one and 125 candidates with zero added statements per request.
- Verify the six tightened musical C/C# requests remain documented high false-positive regressions alongside mid controls, no durable `selectionOptions`/raw-probability vector trace schema or forbidden PR `#1311`/durable-reservation files are changed, and the existing 0.70/0.20 Jev thresholds stay unchanged.

## Reviewed routing exclusion veto activation and quality switch (#1320 / PR 3A activation)

- Verify `IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED` defaults off: omitted, empty, `false`, `"1"`, `"TRUE"`, whitespace, or other invalid values disable enforcement while exact `"true"` enables `#1315` enforcement; both `builtin-management-runtime.ts` and `live-gateway-database-bindings.ts` accept/reject non-boolean config and pass the default-off option into `createSelfServiceRuntime`.
- Verify the default `REVIEWED_ROUTING_EXCLUSIONS` veto blocks `allam-2-7b` on `https://api.groq.com` + `/openai/v1` even with `routingQualityEnforcementEnabled` omitted or false across deterministic fallback and Jev selection, with zero reservation lookups, liability inserts, or upstream sends for the vetoed binding, while unseeded healthy models on other bindings run and the same model ID on another origin or base path succeeds; explicit `reviewedRoutingExclusions: []` disables only that injected fixture.
- Verify when the only binding is vetoed from the outset the response is fixed HTTP `403 no_eligible_model` with no model IDs/criteria leakage, zero sends/reservation/liability, and unchanged `owned-denied` audit reason `no-candidates`; IAM-only denials remain `403 forbidden`.
- Activate the veto as the policy read returns. Only surviving bindings appear in reservation attempts and Jev options. Activation at reservation insert or quota lock skips the binding without liability or send. If every attempt skips solely for veto, Playground returns the same audited 403 without a trace or model IDs.
- With quality enforcement off, retain the buffered 200 and successful usage if the only backup becomes vetoed or payment-cooled during judgment, or if a previous 402 already cooled its account.
- Verify admission rechecks reviewed exclusions with one `nowMs` clock per pass across `verifiedAtMs` and `expiresAtMs` boundaries, including after planning and immediately before liability insert/upstream send, and `isReviewedRoutingExcluded(input, compiled)` honors input `nowMs` instead of a stale compiled clock including `verifiedAtMs - 1`; duplicate/conflicting records fail closed even when expired/future.
- Verify `nano-banana`/`gemini-nano-banana` image heuristics match only the final slash leaf: `nano-banana/gpt-4o` and `gemini-nano-banana/gpt-4o` classify chat without metadata while `nano-banana-pro-preview`, `nano-banana-2`, `gemini-nano-banana-2.1`, and `gemini-nano-banana-3` remain excluded/image under both classifiers.
- Verify no DDL, migrations, Jev threshold changes (`0.70/0.20`), live DB/network, deploy, approval, or merge is included; the original PR `#1320` verification is historical and review follow-ups added locked reservation and locked attempt-start veto checks with survivor propagation through selection and zero DDL or migration changes.

## Jev v3 compact state, selectionOptions audit and offline calibration (#1308 / PR 3B)

- Verify compact self-service Jev sends JSON with `"v":3`, a single `cols` header, aligned space-delimited `rows` and request facts (`task`, bounded lowercase `languages`, `needsImage`, `tools`, closed `contextDemand`/`outputDemand`) and bounded short-ID options (`id`, `taskTier`, `speed`, `reliability`, `estimatedCost`, `vision`, `localRemaining`, `providerRemaining`, `room`, `warmth`) using only closed enums and explicit `unk` unknowns; no raw prompts, secrets, endpoints, provider blobs, exact balances or candidate identifiers appear in the sent state, and zero SQL statements are added per request.
- Verify `vision` is `verified` only from provider-positive declarations or exact reviewed catalog matches, `no` for explicit provider/non-chat denial, and `unk` otherwise; model names alone never produce verified vision, paid and free Google/Gemini candidates remain included when authorized, and stale/missing quota or low-headroom buckets stay explicit.
- Verify serialized JSON budgeting stops before exceeding `2..8` options, `1200` state chars or compact `350/400` token caps, retains deterministic selection-rank/account round-robin diversity and short-ID index mapping, and returns deterministic fallback with zero transport calls when fewer than two whole options fit.
- Verify code-side enforcement keeps IAM, health, veto/exclusions, modality, language, limits, price restrictions and locked reservation/start rechecks authoritative; Jev threshold constants remain `0.70/0.20`; offline calibration covers Korean greeting/coding, mixed, vision, paid/free Google, missing/stale quota, low headroom, outages and shuffled option orders with disjoint held-out families, no excluded IDs in mapped shortlists and no private content in v2/v3 states and documents the recommendation to keep thresholds pending owner review of live/held-out evidence.
- Verify optional `selectionOptions` audit JSON on `owned-selection` is version 3 with aligned 2–8 unique short option IDs and closed-enum snapshots plus `selectedIndex` (`null` or in range); append projection and stored read reject extra/accessor/non-dense fields, duplicate/misaligned IDs, invalid enums/indices, skip-reason fabrications (`single-candidate`, `tool-continuation`, `disabled`, `circuit-open`), `shortlistCount` mismatch and `jevCandidateCount` below sent options; the strategy must be Jev, IDs must start at A in consecutive order and any nested shortlist count must agree. Setup failures and pre-dispatch timeouts omit snapshots. Errors and timeouts after handoff keep `selectedIndex: null`; legacy rows and PR `#1319` diagnostics remain preserved with no DDL or probability vectors.
- Verify process-local v2 selection trace reads remain accepted while new compact traces use version 3 with request facts, aligned options/optionIds/candidateIds and selectedIndex, and self-scoped trace reads strip rows/options/`selectionOptions` while retaining counts and `coverage: process-local`.
