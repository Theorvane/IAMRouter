# Stateless cross-model continuity, prefix cache stability, and opt-in Google caching (THE-290 PR 1)

## Issue and problem

- Issue: [#1288](https://github.com/Theorvane/IAMRouter/issues/1288), Linear `THE-290`, Orca item 2018.
- Problem and affected users: a self-service router can select a destination that cannot
  carry the caller's signed/provider-specific history or request controls. The request then
  fails late, or an OpenAI-compatible destination receives provider-only cache fields that
  are not part of its wire contract. Serialized request bodies also depend on incidental
  generated field order, reducing stable prompt-cache prefixes. Google's explicit
  `CachedContent` API is not available as a bounded, strictly opt-in operation.
- Current behavior and evidence: `self-service-runtime.ts` filters only size, modality and
  tool capability before strategy selection; `direct-chat.ts` validates dialect
  compatibility inside each attempt. It maps every non-Google self-service account to the
  OpenAI adapter, so `prompt_cache_key`, `prompt_cache_options` and cache breakpoints can be
  forwarded to unverified OpenAI-compatible hosts. Google requests have no explicit
  `cachedContent` lifecycle and native request bodies do not put static tools/instructions
  before dynamic fields.

## Scope and expected behavior

- In scope:
  - Pre-check direct adapter compatibility for every eligible self-service candidate before
    routing selection and dispatch, using the same validator as the transport. Candidates
    that cannot preserve the request are skipped; if no candidate can preserve required
    semantics or signatures, reject cleanly with HTTP 400 before secrets or contact.
  - Freeze one canonical original request per invocation and build a fresh immutable
    request body for each attempt. Failover never mutates the caller's object and never
    appends partial Model A output to Model B's request.
  - Deterministic generated field order with static `tools`/instructions before
    conversation and dynamic fields last for OpenAI, Anthropic and Google bodies. Preserve
    caller array order, property order, JSON Schema property order, exact OpenAI tool
    argument strings and signatures; never globally sort caller JSON.
  - Gate provider cache directives by verified transport: `prompt_cache_key`,
    `prompt_cache_options` and prompt-cache breakpoints only on verified OpenAI transports
    (`api.openai.com` protocol `openai`, or the fixed managed OpenAI transport); Anthropic
    `cache_control` only on verified Anthropic transports; Google explicit cache options
    only on verified `generativelanguage.googleapis.com` protocol `google` transports.
  - Strictly opt-in Google explicit `CachedContent` API via `google_cache` on chat requests
    (mode `create` or `reference`) and explicit runtime delete. Defaults create zero caches.
    Bounds: pinned official origin `https://generativelanguage.googleapis.com`; TTL minimum
    `60` seconds, default `600` seconds, maximum `3600` seconds (one hour); at most `1024`
    process-local ownership entries; rejected/mismatched/expired handles fail closed without
    revealing whether another principal owns them.
  - Parse reported `cachedContentTokenCount` as the existing cached-token usage detail.
- Out of scope (separate follow-up PRs): PR 2 cache-token ledger storage; PR 3 `THE-289`
  cache-warm affinity (5 minute idle, same-tier ties only); PR 4 client-held opt-in session
  memory; durable Google cache ownership storage across process restarts or replicas;
  streaming explicit cache create/delete; automatic cache creation, renewal or cleanup on
  retries/failovers.
- User-visible behavior and API or data contract:
  - Existing request fields and defaults keep their behavior. `google_cache` is optional:
    `{mode:"create", ttl_seconds?, display_name?}` creates one cache for the request's
    static prefix then continues with the final message; `{mode:"reference", name}` reuses
    an owned explicit handle. `create` returns `google_cache:{name, expires_at_ms}` in the
    completion (only when explicitly requested). Cache directives on incompatible
    destinations are never forwarded; if no destination supports them the request fails
    safely (`400` in self-service) before secrets or upstream contact.
- Permission, secret, usage, and audit effects: existing authenticated principal, model
  and provider IAM, Deny precedence, quotas/reservations, audit and usage handoff remain
  authoritative before create/reference/delete. Cache handles are scoped to principal,
  provider account and upstream model. No prompts, keys, handles or cache options enter
  operational logs, audit events, or error text. Explicit create/delete failures are
  sanitized; create is charged as possibly billed if provider contact started; retries and
  failovers never create or delete a billed cache.

## Design

- Proposed flow and affected components:
  - `direct-chat.ts` extracts its pure pre-secret validation into a shared snapshot used by
    both the transport and an exported compatibility check. Self-service runtime builds the
    same registration descriptor (including verified `origin` and `providerKind`) for every
    candidate, pre-checks all candidates against the frozen canonical request, and removes
    incompatible ones before strategy selection. The per-attempt transport still validates
    independently and rebuilds a fresh body.
  - `chat-parameters.ts`/`google-cached-content.ts` capture and freeze `google_cache`
    options with exact owned keys, bounded TTL and handle syntax; no accessor is re-read.
  - `direct-chat.ts` emits static-first deterministic bodies for OpenAI, Anthropic and
    Google, preserving caller order and signatures (no sorting). OpenAI/Anthropic cache
    fields require verified transports; Google explicit cache bodies carry a pinned
    `cachedContent` handle.
  - `self-service-runtime.ts` owns the bounded process-local cache ownership map and calls
    the official Google `cachedContents` create/delete endpoints through the existing
    pinned HTTPS transport (fixed origin and official path only), reusing encrypted secret
    resolution and fresh-attempt checks. Create happens at most once per request inside the
    selected attempt after authorization/reservation; failover never creates or deletes a
    cache. Reference mode verifies principal/account/model/expiry before dispatch.
  - `google-client-functions.ts` provides the Google cache create body and deterministic
    continuation translation; `google-chat-usage.ts` already parses
    `cachedContentTokenCount` and stays the single usage projection.
- Alternatives considered and reason for the choice: server-side DB session/cache tables
  are deferred (owner decision: client-held opt-in first, zero migrations in PR 1). Raw
  unverified Google handles cannot enforce principal isolation, so only handles created by
  this runtime instance are accepted; unknown/expired handles fail closed and bounded TTL
  prevents indefinite orphans. Process-local ownership fails closed on restart/replica
  mismatch instead of risking cross-tenant reference.
- Open decisions and dependencies: durable cache metadata and cross-replica ownership are
  deferred; PR 2/3/4 remain separate as listed in scope.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where
  relevant: [contract](../contracts/continuity-prefix-cache.md), `docs/PRD.md`,
  `docs/architecture.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Self-service failover test with a signed/tool history request and an incompatible first
    candidate: currently the first candidate is selected/dispatched and fails; after the
    fix it is skipped before dispatch and the canonical request bytes are identical across
    attempts with no partial Model A output.
  - Cache gating test: `prompt_cache_key`/`prompt_cache_options` on a Groq/Cerebras account
    currently forwards; after the fix it is rejected/skipped and never sent.
  - Byte-stability test: reordered optional fields and tools must not alter static prefix;
    key order in schema/arguments is preserved.
  - Google cache tests: default request issues zero `cachedContents` calls; create enforces
    TTL bounds/origin; reference/delete reject cross-principal/account/model; non-Google
    request with `google_cache` returns 400; failover creates at most once and deletes zero.
- Additional success, denial, failure, and edge cases: malformed `google_cache`, expired
  handle, Google 404/410 cleanup, missing account credential, provider failure before/after
  create, exact tool argument strings/signatures retained only on compatible Google paths,
  unverified OpenAI-compatible hosts never receiving OpenAI/Anthropic cache fields.
- Smallest implementation expected to make the tests pass: shared pure request snapshot +
  compatibility precheck, verified transport gating, fixed field ordering, bounded Google
  cache option snapshot/registry/pinned create-reference-delete path.
- Refactoring and full-check commands: focused `node --test` files, then
  `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`,
  `npm run compatibility:check`, and `npm run check`.

## Delivery

- Implementation steps: plan/doc, red tests, shared validators and ordering, runtime
  precheck/canonical request, Google explicit cache lifecycle, docs/contracts, full checks,
  push branch and open pull request against `main`.
- Risks and rollback or recovery: explicit cache handles are process-local and fail closed
  after restart; TTL is capped at one hour so abandoned caches expire; no DB migration or
  stored row changes means reverting the code removes the feature without data recovery.
- Round 2 review hardening: cached Google function declarations/history metadata is retained in
  owned cache scopes and carried into create/reference preparation so reasoning effort rejects
  before paid creation and on reuse while preserving thinkingBudget 0 for text-only tails;
  nested prompt-cache part/breakpoint property order is preserved; browser CORS exposure and
  reverse-proxy error-header forwarding are documented.
- Round 1 review hardening: candidate pre-check now runs candidate-specific wire preparation
  (including both explicit Google cache halves); cached prefixes and generated tails are
  disjoint with empty-prefix rejection before paid creation; successful create exposes an
  owner-scoped `x-google-cache-handle` recovery header independent of generation outcome;
  OpenAI/Anthropic cache gates enforce the documented cache-capable model subset; validated
  pass-through message/tool property order is preserved; contract documents local UUID
  correlation for ID-less Google calls; offline tests cover partial-output stream failover,
  404/410 delete, expiry and restarted scope closure.
- Verification evidence to include in the pull request: red/green test output, changed
  files, focused/full test counts, typecheck/lint/docs/compatibility checks, CI links, and
  remaining risks (no live paid provider calls; no durable cache ownership).
