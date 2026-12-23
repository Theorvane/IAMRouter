# Model activation and per-router ranking

## Issue and problem

- Issue: [#1217](https://github.com/Theorvane/IAMRouter/issues/1217) (Linear THE-228). Related: #1211, #1216.
- Problem and affected users: an administrator cannot see how to rank activated models per router, and the Models page shows repeated account errors instead of models.
- Current behavior and evidence (build `f6d01ab0`):
  - `admitManagement` counts discovery in the live-test window (eight per minute), and the browser admits six automatic calls, so most of about 34 accounts are deferred.
  - `PublicEndpointUnavailable` carries no reason. Timeout, DNS, TLS, blocked address and oversized responses all become `discovery_endpoint_unavailable`, and nothing is logged.
  - Unauthenticated probes of the public list endpoints on 2026-12-23 showed valid catalogues that the parser rejects: Requesty is 1,317,642 bytes against a 1,048,576-byte cap, Typhoon returns a bare array, and UnoRouter contains `claude-opus-5[1m]`, which discarded the whole list. OpenRouter was 983,037 bytes.
  - Ollama Cloud (`account_session`) and SEA-LION (`oauth_token`) hold static bearer keys but are refused by label. OpenRouter, Google and Cloudflare Workers AI are refused by protocol.
  - The planner orders by stage and then by model ID. The list order shown by the router editor is therefore not the execution order when stages are equal.
- The live connection failures themselves came from a deployment egress rule and are fixed outside this repository. Address validation and pinning are unchanged; the guard only gained failure reasons, a per-call response limit and the Google key header.

## Scope and expected behavior

- In scope: discovery admission, concurrency, caching, parsing and diagnostics; self-service listing and nonstream execution for OpenRouter, Google, Cloudflare Workers AI and static-bearer providers; bulk activation; the Models and Routing & Fallback screens in both consoles.
- Out of scope: the Playground, streaming and Responses for self-service models, Puter and AI Horde execution, OAuth device accounts (Codex, OpenCode), native Anthropic, model revision comparison (#1216), and the failover classification in `docs/routing.md`.
- User-visible behavior and contract: see [the self-service contract](../../contracts/self-service-models.md).
- Permission, secret, usage and audit effects: no permission is widened. OpenRouter models additionally require `llm:UseProvider` on the pinned final provider. Discovery logs contain only account ID, provider kind, reason code and HTTP status.

## Design

- Each account maps to one dialect: `openai`, `google`, `cloudflare` or `openrouter`. The dialect alone chooses path, authentication header and adapter. Callers never supply a path beyond the existing bounded `basePath`.
- OpenRouter keeps ADR 0004 and ADR 0009: a registered model names exactly one final provider slug, sent as `provider.only`, and model, transport account and final provider must all be allowed.
- Discovery has its own admission window, at most six upstream requests at once, request coalescing, a ten-minute success cache and a one-minute failure cache. The cache key includes a keyed digest of the credential, so rotation invalidates it. "Retry" bypasses the cache.
- Rank is stored as the existing candidate `priority`. The editor sorts by the real execution order on load and writes `priority = position` for priority and Jev routers. Weighted and latency routers keep their stage, because distinct stages would silently turn them into strict priority. Their list order is stored but documented as unused for selection.
- Owner decision: Models alone sets whether a model is used; Routing & Fallback alone sets how requests are routed. A router entry therefore has no on/off state, Models cannot add to routers, and activated models are listed under each ranking but never ranked automatically, because that would change live traffic and cost.
- Stored routers are read with their own rules, not the save schema. An entry stored as off counts as not ranked. An unreadable router is closed and shown for repair instead of being hidden, because hiding it would free its ID and let the next save delete it silently.
- A new self-contained panel serves both consoles for Models and Routing. `mountSelfServicePanel` stays because the Playground still runs on it. The Playground rebuild (#1218) replaces that use and edits the same file, so the unused Models and Routing modes are removed after both changes land.

Alternatives considered: executing by array index (rejected, it changes saved API routers whose stages differ from array order); a second ranking table (rejected, it duplicates the atomic router document); automatic use of every OpenRouter provider (rejected, the destination could not be authorized before sending).

Open decisions: whether HTTP 401 and 404 from a first choice should fall back. They stop today for every route kind. The interface states which failures fall back.

## TDD plan

- First red tests: 34 accounts discovered in one minute without affecting live tests; each failure class has its own code; Requesty-size, bare-array and odd-ID catalogues load.
- Review regressions: the draft, conflict, readback, exclusion, late-response and selection guarantees of #1213, #1214 and #1215 are tested against the new panel. Each test fails when its fix is reverted.
- Stored-row regressions: old candidate switches (some off, all off) and damaged rows go through a real database and `/v1/chat/completions`, then through a repairing save.
- Then: dialect paths and headers, denied final provider, credential split, models that are off, order in every strategy, bulk activation atomicity, and the browser flows.
- Full check: `npm run check`, with the test suite run in parallel shards locally.

## Delivery

- Steps: discovery and dialects, activation, shared panel, documentation, browser verification.
- Risks and rollback: model definitions that use `providerSlug` or an upstream ID starting with `@` are not readable by older builds. Remove them before rolling back. Saved routers keep the form older builds read. No migration or grant change is needed.
- Evidence: the ranking, activation and dialect tests fail on `f6d01ab0` and pass here; see the [verification record](../verification/1217-model-ranking.md) for the browser journey and screenshots.
