# Implementation Plan: Phase 1 Multi-Stage Fallback Routing, Encrypted DB Key Lookup, Dry-Run Planner, and v4 Routing Console

## Issue and problem

- Issue: `#1178`
- Problem and affected users: Administrators and end users operating IAMRouter in owned routing mode currently experience immediate request failure when the primary upstream provider returns HTTP 429 or 5xx (per the prior specification in `docs/acceptance.md:272`). Provider credentials stored in the AES-256-GCM PostgreSQL envelope store are not wired into owned inference credential resolution, there is no unified dry-run routing planner or per-attempt routing trace, and both management consoles expose only basic single-order routing views without multi-stage editing, strategy controls, cooldown/circuit status, or a Test / Dry-Run Playground.
- Current behavior and evidence:
  - `src/routing/invoke-jev-managed-route.ts` stops fallback whenever `failure.responseStarted` is true, and `src/providers/direct-chat.ts` / `src/providers/openrouter-chat.ts` set `responseStarted = true` on 429 and 5xx HTTP responses.
  - `src/gateway/postgres-owned-chat-handler.ts` marks `state.retryable = !contacted && ...`, and `src/usage/durable-reservations.ts` rejects fallback handoff when `record.outcome === 'unknown'`.
  - `src/storage/encrypted-provider-storage.ts` is only imported by management write custody and tests, not owned gateway credential resolution.
  - `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/views/RoutingView.tsx` lack multi-stage fallback editing, strategy controls (`priority` / `weighted` / `latency` / `jev`), cooldown/circuit indicators, and a Dry-Run Playground.

## Scope and expected behavior

- In scope (owner approval `bb31ad4d`, item 1603):
  1. **Multi-Stage Automatic Fallback on 429 / 5xx / Timeout**:
     - Pure deterministic `planRoute` planner (`src/routing/plan-route.ts`) supporting ordered stages (shared `priority`/`stage`), stage-level strategies (`priority` / `administrator-priority`, `weighted`, `latency`, `jev` / `jev-research`), `maxAttempts`, and exclusion reasons.
     - Failure-cause classification (`src/routing/failure-disposition.ts`): fail over on HTTP 429, 5xx, and network/timeout errors before client content delivery; stop immediately on non-retryable client errors (`400`, `401`, `403`, `404`, `422`), post-content delivery failures, caller cancellation, and audit/usage barriers; respect `maxAttempts` and `totalTimeoutMs` deadline budget.
     - Failure-cause-aware Cooldown & Circuit Breaker (`src/routing/target-state.ts`): honor `Retry-After` on 429 with escalating fallback backoff; trip circuit open on consecutive 5xx/timeouts; single-probe half-open recovery; EMA latency tracking; admin reset.
     - Structured Jev Choice integration building on PR #1136 (`src/routing/sanhouse-choice.ts`, `src/routing/owned-strategy.ts`) with configurable thresholds (`minProbability`, `minMargin`), timeout, optional custom question (always prefixed with the untrusted-evidence safety guard), structured non-secret decision summary, and clean fail-open fallback to the configured strategy when Jev is disabled, below threshold, timed out, or unavailable.
  2. **Just-in-Time Encrypted PostgreSQL Provider Key Lookup for Inference**:
     - Explicit opt-in resolver (`src/gateway/encrypted-provider-secret-resolver.ts`) wired into owned inference gateway ports (`createPostgresOwnedChatHandler`, `startPostgresOwnedRoutingGateway`, `runGatewayService`), preserving fail-closed behavior when custody/wrapping key is absent or invalid.
     - Decrypts just-in-time in memory, clears key/decipher buffers immediately in `finally`, and never exposes plaintext credentials in responses, traces, or audit logs.
  3. **Unified Dry-Run Planner & Per-Attempt Routing Trace**:
     - Management endpoints `POST /management/v1/routing/dry-run`, `GET /management/v1/routing/state`, `POST /management/v1/routing/state/reset`, and `GET /management/v1/routing/traces` backed by the exact same `planRoute` function used at inference time.
     - Structured non-secret per-attempt routing trace capture (`src/routing/routing-trace.ts`) recording stage, provider, model, status/error class, latency, fallback reason, and Jev decision summary (never prompts, responses, or secrets).
  4. **Console UI (Built-in Dashboard + shadcn Workspace)**:
     - v4 Routes & Fallback Chain Editor (multi-stage editor, Priority/Weighted/Latency/Jev Choice selector, candidate weight/stage/description controls, route policy limits, cooldown/circuit status badges, draft & publish workflow) and Test / Dry-Run Playground (step-by-step routing plan, excluded candidates with reasons, Jev decision probability bar summary, and trace waterfall) in both `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/`.
     - Preserves all existing IAM, account self-service, Option A icon, CSRF/same-origin, CSP, and durable audit invariants, with no FreeLLMAPI import UI.
- Out of scope:
  - Phase 2 OpenAI-compatible arbitrary base URL adapters and per-account provider RPM/TPM/RPD/TPD quota windows.
  - Phase 3 IAM schema migration / AssumeRole changes beyond existing PR #1173/#1177.
  - FreeLLMAPI import UI.
- User-visible behavior and API or data contract:
  - Owned inference automatically fails over across stages/candidates on retryable 429/5xx/timeout before content delivery, stopping on 400/401/403/404/422 or post-content errors.
  - Backward-compatible extension of `schemaVersion: 1` owned routing configurations (`strategy` supports `administrator-priority`, `priority`, `weighted`, `latency`, `jev-research`, `jev`; optional candidate `weight`; optional route `policy` (`maxAttempts`, `totalTimeoutMs`, `firstTokenTimeoutMs`); optional `research.question`, `research.timeoutMs`, `research.onUndecided`).
  - New management endpoints registered in `builtin-management-server.ts`, `builtin-management-http.ts`, and `builtin-management-operations.ts` with strict IAM evaluation, same-origin/CSRF enforcement, and durable audit.
- Permission, secret, usage, and audit effects:
  - Deny by default and explicit Deny precedence remain enforced before strategy selection, Jev calls, reservation, and upstream contact.
  - Denied candidates are never passed to Jev or returned with upstream internals to unprivileged callers.
  - Possible duplicate billing is flagged (`possiblyBilled: true`, `possibleDuplicate: true`) when a fallback follows an uncertain/possibly-billed attempt, and reservations retain liability until reconciliation.
  - Encrypted provider keys are only decrypted just-in-time behind explicit opt-in custody configuration; decipher and wrapping key buffers are zeroed immediately.

## Design

- Proposed flow and affected components:
  - `src/routing/failure-disposition.ts` (new): classifies upstream status/category/contentDelivered into `'failover'` vs `'stop'`, failure cause, and cooldown/circuit signal.
  - `src/routing/target-state.ts` (new): in-memory + snapshot-capable failure-cause-aware cooldown, circuit breaker, half-open single probe, and latency EMA tracker.
  - `src/routing/plan-route.ts` (new): pure deterministic multi-stage planner implementing `priority`, `weighted`, `latency`, and `jev` stage ordering plus exclusion reasons and `maxAttempts` trimming.
  - `src/routing/routing-trace.ts` (new): non-secret per-attempt trace types, redaction/validation helpers, and bounded in-memory ring buffer store for console inspection.
  - `src/routing/sanhouse-choice.ts`, `src/routing/owned-strategy.ts`, `src/routing/invoke-jev-managed-route.ts`, `src/routing/owned-route.ts`: wire `contentDelivered`, `httpStatus`, multi-stage planner, cooldown/circuit updates, deadline budget, Jev structured decision summary, and trace emission.
  - `src/providers/direct-chat.ts`, `src/providers/openrouter-chat.ts`, `src/streaming/*`: set `contentDelivered` accurately (`false` for HTTP 429/5xx/4xx errors before content delivery; `true` once content starts or mid-stream failure occurs) while preserving `responseStarted` and `upstreamStatus`.
  - `src/usage/durable-reservations.ts`: permit fallback handoff when `record.outcome` is `'failed'` or `'unknown'` (never `'succeeded'`) while keeping funds held.
  - `src/gateway/encrypted-provider-secret-resolver.ts` (new) + `src/gateway/postgres-owned-chat-handler.ts` + `src/gateway/postgres-gateway-runtime.ts`: explicit opt-in JIT encrypted DB secret resolver, multi-stage fallback execution, cooldown/circuit integration, and trace recording.
  - `src/configuration/owned-configuration.ts`, `src/management/owned-configuration-client.ts`: backward-compatible multi-stage strategy, weight, route policy, and Jev config schema support.
  - `src/gateway/builtin-management-server.ts`, `src/gateway/builtin-management-http.ts`, `src/gateway/builtin-management-operations.ts`: add `POST /management/v1/routing/dry-run`, `GET /management/v1/routing/state`, `POST /management/v1/routing/state/reset`, and `GET /management/v1/routing/traces`.
  - `src/management/builtin-management-dashboard.ts`, `src/management/builtin-management-css.ts`, `src/management/shadcn/views/RoutingView.tsx`, `src/management/shadcn/views/PlaygroundView.tsx` (new), `src/management/shadcn/App.tsx`: v4 Routes & Fallback Chain Editor and Test / Dry-Run Playground in both consoles.
- Alternatives considered and reason for the choice:
  - Extending `schemaVersion: 1` with optional strict-validated fields instead of bumping `schema_version = 2` in `owned_configuration_revisions`: avoids breaking existing SQL `CHECK (schema_version = 1)` constraints and existing revision fixtures while maintaining strict Zod validation and full v4 multi-stage expressiveness.
  - Keeping `provider_credential_envelopes` as an opt-in SQL contract (`contracts/sql/encrypted-provider-storage.sql`) rather than forcing it into default migrations: preserves fail-closed startup tests when custody schema is deliberately absent.
- Open decisions and dependencies:
  - Durable PostgreSQL persistence of cooldown/circuit state across multi-instance restarts and live-call `/routing/test` execution remain Phase 2 items; Phase 1 provides the clean pluggable state & trace interfaces with full single-instance runtime and dry-run parity.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - [Acceptance criteria](../acceptance.md)
  - [Architecture](../architecture.md)
  - [Encrypted provider storage contract](../../contracts/encrypted-provider-storage.md)

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Unit tests in `test/phase1-routing-planner.test.ts` verifying failure classification (429/5xx/timeout failover vs 400/401/403/404/422 & post-content stop), cooldown/circuit breaker transitions and `Retry-After`, multi-stage `planRoute` strategies (`priority`, `weighted`, `latency`, `jev`), and `invokeOwnedRoute` multi-stage failover + trace capture. Expected red result: new modules and failover behavior do not exist yet.
- Additional success, denial, failure, and edge cases:
  - `test/phase1-encrypted-inference-secrets.test.ts`: opt-in encrypted PostgreSQL provider credential lookup during owned inference, fail-closed when wrapping key/table/custody is absent or tampered, decipher buffer zeroization, and zero secret leakage in responses, traces, and audit events.
  - `test/phase1-routing-dry-run-api.test.ts`: management API tests for `POST /management/v1/routing/dry-run`, `GET /management/v1/routing/state`, `POST /management/v1/routing/state/reset`, and `GET /management/v1/routing/traces`, verifying planner parity with live inference, IAM/CSRF enforcement, Jev fail-open fallback, and zero upstream provider calls.
  - UI tests in `test/builtin-management-workflows-ui.test.ts` and `test/management-shadcn-ui.test.ts` covering the v4 Routes & Fallback Chain Editor and Test / Dry-Run Playground in both consoles.
- Smallest implementation expected to make the tests pass:
  - Implement pure routing core (`failure-disposition.ts`, `target-state.ts`, `plan-route.ts`, `routing-trace.ts`), integrate into `invokeManagedRoute`/`invokeOwnedRoute`/`postgres-owned-chat-handler.ts`/`durable-reservations.ts`, add opt-in encrypted resolver, wire management HTTP dry-run/state/trace endpoints, and implement the v4 UI components.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build`
  - `npm run management:workspace:build`

## Delivery

- Implementation steps:
  1. Record issue `#1178`, write plan, and update `docs/acceptance.md`, `docs/architecture.md`, and `contracts/encrypted-provider-storage.md`.
  2. Write failing TDD tests for failure classification, cooldown/circuit breaker, multi-stage planner, Jev Choice fallback, and `invokeOwnedRoute` execution; implement core routing modules and pass tests.
  3. Wire failure disposition, reservation handoff, trace capture, and opt-in encrypted DB provider key lookup into `postgres-owned-chat-handler.ts` and gateway runtime; add integration and security tests.
  4. Extend `owned-configuration.ts`, `builtin-management-server.ts`, `builtin-management-http.ts`, and `builtin-management-operations.ts` with dry-run, state, reset, and trace endpoints; verify parity and security invariants.
  5. Wire v4 Routes & Fallback Chain Editor and Test / Dry-Run Playground into both `builtin-management-dashboard.ts` and `src/management/shadcn/`; verify UI tests and both builds.
  6. Run full `npm run check`, `npm run management:build`, and `npm run management:workspace:build`; open PR and monitor until all 6/6 CI checks pass.
- Risks and rollback or recovery:
  - Fallback after a 5xx or timeout may incur duplicate upstream billing; mitigated by explicit `possiblyBilled` and `possibleDuplicate` flags on usage records, bounded `maxAttempts`, and `totalTimeoutMs` deadline budget.
  - Enabling encrypted PostgreSQL lookup expands the gateway decryption boundary; kept strictly opt-in behind explicit custody configuration and fail-closed when unconfigured.
- Verification evidence to include in the pull request:
  - Red/green test output for all new Phase 1 unit, integration, security, and UI test suites.
  - Full `npm run check`, `npm run management:build`, and `npm run management:workspace:build` outputs.
  - 6/6 green GitHub Actions CI checks on the PR head SHA.
