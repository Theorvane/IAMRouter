# Tenant-scoped cache-warm affinity contract

Issue `#1302` (`THE-290` PR 3). Plan: [1302-cache-warm-lru](../docs/plans/1302-cache-warm-lru.md).

## Store bounds and privacy

`src/routing/cache-affinity.ts` owns a process-local bounded LRU store per runtime instance. Maximum entries are `4096` with true least-recently-accessed eviction, the idle TTL is `300000` ms (5 minutes) with injectable `now`, and every hit refreshes the sliding expiry; expired entries are treated as cold and removed. Keys and binding fingerprints are HMAC-SHA256 digests using a per-instance 32-byte `crypto.randomBytes` secret (an injected test secret is test-only). The handle key binds tenant, principal and explicit opaque handle plus candidate identity; the fingerprint binds origin, account, model, provider kind, credential revision and account revision. The store retains only opaque hex digests, timestamps and the minimal routing fingerprint — never raw session IDs, cache handles, API keys, prompt text, response content, errors or logs. A binding mismatch invalidates the entry immediately; `invalidate` removes all entries for a tenant/principal/handle and `clear` removes all entries.

## Eligibility and tie-breaking

Warm lookup and recording activate only when the request carries an explicit validated opaque handle: the existing validated body `session_id` (at most 256 Unicode code points, captured once) or an explicit validated `google_cache`/`cached_content` reference handle. Header-only `X-Session-Id` remains stripped for managed/owned requests as in `#470`; no prefix, body-hash or implicit traffic heuristic is introduced. Missing handles perform zero LRU reads/writes and leave `cacheWarm` undefined.

On owned self-service routes an explicit validated body `session_id` is consumed locally as the handle and stripped before compatibility prechecks and direct upstream serialization; delegated/native-managed rejection semantics from [session-identifiers](session-identifiers.md) otherwise remain unchanged. The handle never supplies principal/credential/request/route identity and is never forwarded, audited, traced or returned.

Optional `cacheWarm?: boolean` is exposed on owned/planned/strategy candidates and `JevOptionEvidence` for `THE-289`/Issue `#1298`. It is a same-tier/equal-priority tie-break only: candidate ordering remains priority/stage, then `fallbackTier`, then `cacheWarm`, then ASCII ID. It never overrides a valid Jev winner, explicit strategy pin, IAM/Deny, health, quota, reservation or capability gates.

## Suppression, invalidation and boundaries

Warm preference is suppressed/omitted for disabled, capability-mismatched (including missing `tools`, vision or context bounds), quota-ineligible/quota-shortage, unhealthy/cooldown or compatibility-skipped candidates. Entries are invalidated on upstream failure (4xx/5xx/network/timeout), cooldown/quota skip, model/account/origin/provider/credential/account revision change, explicit Google cache delete/expiry and TTL expiry. A successful attempt records the winning candidate and replaces any prior warm target for the same handle; a failed/denied request removes it.

Zero database migrations (`migrations/001..022` untouched), zero reservation/quota/billing/pricing changes and zero retired `openrouter` changes. Router-policy persistence (`guardrail-policy` `sessionAffinityEnabled`) and client-held session memory (PR 4) remain later work; the explicit request handle is the runtime opt-in. Process-local state fails closed on restart and never crosses runtime instances.
