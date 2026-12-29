# Bound Playground requests with a structured timeout

## Issue and problem

- Issue: #1279, item 1938, live request `7ea0d398`.
- Problem and affected users: an operator using the Playground can receive a bare proxy HTTP 504 HTML page with no request ID, no trace and no explanation after an upstream provider stalls before sending headers.
- Current behavior and evidence: on request `7ea0d398`, attempts 1 and 2 (`gemma-3-12b-it`, `gemma-3-4b-it`) failed over after quick non-usage 404 responses, then attempt 3 (`minimax-m3.1-flash`) stalled for 17,670 ms without headers. The proxy closed the socket at its 20-second read timeout and returned a bare HTML 504. The failed attempt carried no abort/timeout diagnostic, and the Playground UI showed only a generic HTTP 504 message. A single stalled provider attempt could consume the whole proxy window.

## Scope and expected behavior

- In scope: one Playground-only 16-second absolute deadline from ingress, a 7-second per-attempt cap on top of the configured model timeout and remaining budget, distinct detection of caller abort versus route/Playground deadline versus per-attempt timeout, a 17-second fallback response guard, structured HTTP 504 JSON `{ error: { code: "playground_timeout", message }, request_id, trace }` for internally expired failed Playground calls, enum-only failed-attempt abort/timeout diagnostics, and EN/KO Playground guidance for structured `playground_timeout` versus bare proxy HTTP 504.
- Out of scope: the public `/v1/chat/completions` deadline, model-health probe deadlines, the 125-second management socket timer, secrets, live deployments, npm configuration, Jev token estimation/thresholds, other changes to provider fallback policy, and changes to billing guarantees.
- User-visible behavior and API or data contract: a Playground request has at most 16 seconds of internal work; each attempt is bounded by `min(7000, modelTimeoutMs, remaining)`. A completed HTTP 200 stays a 200 even if the deadline is reached while finalizing it. A failed call whose internal deadline expired becomes structured HTTP 504 JSON with the fixed code `playground_timeout`, the request ID and the sanitized trace when available. Authentication, validation, limit, credential and usage/audit accounting errors keep their existing responses. A caller disconnect stays distinct from the internal deadline. Failed attempts may carry only the allowlisted enum pairs `diagnosticReason: "aborted" | "timeout"` and `retryBlockedBy: "client-abort" | "deadline" | "attempt-limit" | "none"`, without body metadata, invented HTTP status or inferred no-billing. Existing 404 diagnostic validation stays strict.
- Permission, secret, usage, and audit effects: no IAM, limit, secret-custody or audit relaxation. Already admitted attempt usage and liability are still reconciled and recorded once. Audits still run once for the request. No prompt, response body, credential or secret is added to errors, traces or audit events.

## Design

- The management HTTP ingress records one absolute 16-second Playground deadline and passes it to `runtime.playground`; direct runtime calls default to the same ingress budget. The runtime owns an internal deadline signal and keeps the caller signal separate.
- `resolve`, route admission, before-attempt admission, liability insertion and dispatch checks observe the earlier of the route expiry and Playground expiry. `loadResearchJevClient` is also bounded with `waitForStreamOperation`.
- Each attempt uses `min(7000, modelTimeoutMs, remaining)` for both its runtime signal and the direct-chat invoker timeout. The failure path records which signal won before failover decisions: caller abort, internal deadline, or per-attempt timeout. Billing and content-delivery flags from the adapter are preserved.
- `invokeManagedRoute` checks the deadline before retries and leaves first admission to the runtime and stops cleanly when runtime admission reports `deadline`. `DirectProviderFailure` carries the abort cause so classification can distinguish timeout/deadline from provider errors and keep content/billing vetoes.
- Failed attempts project the narrow abort/timeout enum pairs through trace attempts and audit events. `AUDIT_ATTEMPT_DIAGNOSTIC_REASONS` and `AUDIT_ATTEMPT_RETRY_BLOCKED_BY` are validated separately from the existing strict HTTP 404 diagnostic rules.
- `runtime.playground` maps an internally expired failed call to structured HTTP 504 JSON unless it is a preserved auth/accounting error or the caller disconnected first. It never rewrites a 200. The HTTP handler guards the full operation at 17 seconds. Only an authorized session can receive a sanitized snapshot of completed attempts. The underlying handler keeps its admission slot through cleanup and mandatory audits.
- The Playground panel recognizes `error.code === "playground_timeout"` with a dedicated timeout explanation showing the request ID and partial trace guidance. A bare HTTP 504 without that code gets separate proxy-timeout guidance that does not invent a request ID, does not offer blind retry advice and hides the Retry action while directing the operator to Usage and Audit.

## TDD plan

- First behavior-focused tests and expected red results:
  - `test/postgres-gateway-audit.test.ts`: new abort/timeout diagnostic pairs are rejected by current projection.
  - `test/jev-managed-invocation.test.ts`: deadline checks and timeout/aborted diagnostics are absent in current managed routing.
  - `test/playground-api.test.ts`: current runtime turns a stalled pre-header attempt into an unmarked failure and leaves the request open past Playground budget; no structured 504 mapping exists.
  - `test/playground-panel.test.ts`: current EN/KO panel renders structured and bare 504 with the generic unexpected error and retry guidance.
- Additional success, denial, failure, and edge cases: stalled pre-header attempt with capped timeout, `404 -> 404 -> stall -> success` within budget, expiry before admission with zero post-deadline sends, client disconnect versus internal deadline, completed 200 not converted to timeout, usage/audit recorded once, response guard during dispatch and final audit, structured 504 JSON versus bare HTML 504 in EN and KO, preserved auth/accounting errors.
- Smallest implementation expected to make the tests pass: add the deadline plumbing and per-attempt cap, abort-cause diagnostics, structured 504 mapping and fallback guard, enum allowlist, and EN/KO panel copy.
- Refactoring and full-check commands: targeted Node tests, Biome on changed files, `npm run typecheck`, `npm run lint`, management builds, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and `npm run check`.

## Round 1 review (#1280)

Reproduce an interrupted 2xx completion, an incomplete 429 body and both orders of deadline and caller cancellation before changing the runtime. Preserve response-start evidence for both managed routing and durable reservation handoff. Verify a single send and usage row for each interrupted response, while a pre-header timeout and a complete transient 429 can still reach a backup. Record the first cancellation cause for the response, trace and audit while any later disconnect still prevents replay.

## Round 2 review (#1280)

The retry veto applies to all self-service chat invocations, including Playground and public `POST /v1/chat/completions`. After 2xx headers, an interrupted or timed-out body may conceal billable output. An incomplete 429 body may conceal a hard quota error. In both cases stop after one send and retain one accounting record. Public chat returns 502 `upstream_failed`. A pre-header stall or a complete transient 429 can still reach an eligible backup within the configured limits. Only Playground uses the 16-second deadline, seven-second attempt cap, 17-second response guard and structured 504 response.

Test public chat with a delayed completion containing usage, a delayed `insufficient_quota` error, a prematurely closed transient 429, a complete transient 429 and a pre-header stall.

## Delivery

- Implementation steps: write plan, add failing tests and record red, implement deadline/guard/diagnostics/UI, run targeted and full checks, push and open a non-draft PR targeting `main` referencing request `7ea0d398`.
- Risks and rollback or recovery: a too-aggressive budget can fail slow-but-valid Playground requests; the 16-second deadline and 7-second attempt cap were explicitly chosen with proxy headroom. Reverting the pull request restores previous behavior without migrations or stored-data changes.
- Verification evidence to include in the pull request: red and green test receipts, changed-file list, targeted test command, typecheck/lint/build/planning/compatibility checks, commit trailers, and CI state.
