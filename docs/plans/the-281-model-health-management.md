# THE-281 Phase 3 Model Health Management Plan

## Issue and problem

- Issue: Linear `THE-281` Phase 3 / item `1877` (management HTTP endpoints and Models/Routing UI), follow-up to merged Phase 1 (`2549828` lineage) and Phase 2 (`d133e351`, PR #1272), based on `origin/main` at `92b4adde6094831ebf1c15b53275f4fb44080667` (including PR #1270 and PR #1273).
- Problem and affected users: Administrators can see self-service models and configure routers, but the management console cannot inspect durable model health, reset a cooldown, toggle manual chat opt-in for eligible unclassified/non-chat exceptions, or run an explicit billing-risk-confirmed single-model probe. Router configuration also lacks the Phase 2 `purpose` field and purpose-filtered candidate selection.
- Current behavior and evidence:
  - `GET /management/v1/registered-models` (full and paged) projects revisions, modality, execution eligibility and `purpose`, but no health state or health-storage availability.
  - `src/gateway/self-service-models.ts` has no manual reset or manual chat-opt-in mutation; `chatOptIn` is only derived during model writes.
  - `src/gateway/self-service-runtime.ts` has a Phase 1 prober module but no single-target runtime probe path through the owned route executor.
  - `src/management/model-router-panel.ts` does not accept or round-trip router `purpose`, has no health badges/reset/opt-in/probe controls, and its candidate picker is not purpose-filtered.

## Scope and expected behavior

- In scope:
  - `GET /management/v1/registered-models` (full and paged) includes per-model `health: { status, cooldownUntilMs, lastCheckedAtMs, reasonCode, httpStatus }` and top-level `healthStorage: 'available' | 'missing' | 'unavailable'` so storage availability is distinct from `unverified`.
  - `POST /management/v1/registered-models/reset-health` (strict `{ id, expectedRevision }`), `POST /management/v1/registered-models/chat-opt-in` (strict `{ id, expectedRevision, enabled: boolean }`), and `POST /management/v1/registered-models/probe` (strict `{ id, expectedRevision, confirmBillingRisk: true }`, literal boolean true). Socket limits are 4096 bytes and 125000 ms deadline for probe.
  - Session/CSRF/origin enforcement, `authorizeProviderAccounts` list/write, no URLs/prompts/secrets/bulk operations and no fallback to Playground; audit every outcome with 400 invalid before dispatch, 403 denied, 409 stale revision, 429 throttle, 503 unavailable.
  - Model store health projection scoped to full list or page; reset-health and chat-opt-in mutations lock the model row, compare the revision, mutate with an audit event in one transaction, and return a clear conflict. Reset-health on an absent health row is a safe no-op and never enables the model. Chat-opt-in never clears a cooldown or changes enablement.
  - Probe preflight checks `model_health_state` SELECT/INSERT/UPDATE, `model_health_probe_events` INSERT and the identity sequence USAGE; probe state and history are written atomically in a transaction.
  - Single runtime prober: `maxBatchSize: 1`, one in-flight probe per account, 2s per-account interval, `admitManagement` 12/min/principal. Capture per-run context before queue waits and revalidate registered direct alias, revision, enablement, public origin and principal after the wait.
  - Probe execution uses the internal `resolveRoute`/`invokeOwned` scope only, sends fixed ping with `max_tokens: 1`, bypasses only the target model's health cooldown, has no fallback, preserves model/provider IAM, pinned secrets, quota/limits, reservation, usage and audit, captures the real upstream outcome rather than the outer gateway response, propagates local denials separately from the prober network catch, supports `AbortSignal`, suppresses duplicate runtime learning, records `source: 'probe'` with `recordHistory: true`, and returns only sanitized closed-set outcomes.
  - Background scheduler stays disabled by default; no cadence or budget is invented.
  - Shared `model-router-panel.ts` for both built-in and workspace consoles: Models owns health badges (all seven statuses), cooldown expiry, health-storage notice, reset cooldown, manual chat opt-in for eligible exceptions, and "Check model health" with a confirmation dialog whose default focus is Cancel, double-submit disabled, focus restored, and models refreshed after the result. Routing owns strategy and a `purpose` selector that round-trips the Phase 2 router field (default `chat`), an explicit localized router purpose badge (for example "Chat router") beside the router alias and on/off badge, strict purpose-filtered selectable models (a default chat router offers only chat-compatible models in active picker controls, with an explicit filtered-out count), an explicit `Show unclassified / other` toggle only when eligible exceptions exist, a non-destructive warning count and view/remove affordance for invalid saved legacy rows that never blocks saving valid edits, and unchanged tied-priority preservation. Models proactively marks non-chat rows with the capability badge, disabled enable/add controls and an inline explanation before any click instead of relying on reactive errors, and keeps eligible unclassified/unknown rows clearly distinguished by `chatOptIn`. PR #1273 clickable issue pills, affected account names, focus restore and snapshot behavior stay intact.
  - Owner UX addendum `2c4b5a31` folded into the same shared panel: localized router purpose badge on tabs/card header next to alias and on/off state; strict chat-only selectable list in Routing for `chat` routers with filtered count and eligible-only exception toggle; legacy incompatible saved row warning with safe view/remove without auto-delete or save blocking; proactive non-chat row guard on Models; EN/KO and both console build coverage plus sanitized screenshots.
- Out of scope:
  - `src/management/playground-css.ts`, `test/focus-ring.test.ts`, `.github/workflows/*`, `deploy/*`, migrations, live keys, live `llm.sanhouse.kr`, background probe scheduling defaults, new provider adapters or complete OpenRouter compatibility claims.
- User-visible behavior and API or data contract:
  - GET list adds `healthStorage` at top level and `health` on each projected model; absent/incompatible storage still returns the projection with unverified defaults and the distinct storage status.
  - Mutations return `{ id, health }` for reset-health, `{ id, revision, chatOptIn }` for chat-opt-in and `{ id, health, outcome }` (sanitized closed fields only) for probe.
  - UI copy is inline `tr(en, ko)` in the serialized mount and CSS uses `--tv-*` / `--ds-*` tokens with mobile-safe wrapping.
- Permission, secret, usage, and audit effects:
  - Every new route is authenticated, same-origin, CSRF-protected for POST and authorized via `authorizeProviderAccounts` write; list remains list-authorized. Audits record allowed/denied/invalid/conflict/not_found/throttled/unavailable outcomes.
  - Probes reuse existing encrypted credential resolution, endpoint pinning and public-origin validation; no URL or prompt is accepted from callers. No raw upstream bodies, prompts, keys, tokens or request URLs enter logs, health rows, probe events or responses. Usage and reservations stay on the normal owned path.

## Design

- Proposed flow and affected components:
  - `src/gateway/self-service-models.ts`: add typed health projection helpers and an exported optional-table storage inspector (state shape/PK/RLS/privileges; probe additionally checks events columns/RLS/INSERT and identity sequence USAGE). Project scoped health maps in full and paged listing (`healthStorage` in the paged/full envelope). Add `resetModelHealth` and `setModelChatOptIn` transactions with row lock, revision CAS, audit inside the transaction, guarded update stamp, and no health-store side effects for chat-opt-in. Export a direct model lookup helper used by probe revalidation.
  - `src/gateway/self-service-runtime.ts`: create one runtime prober with the specified caps; register a per-run context entry before awaiting `runBatch` (the transport closure captures the authenticated principal, expected revision, signal and request ID), shift it inside the prober transport and remove leftovers in `finally`. Validate target/principal/model/account/origin initially and again inside transport after queue wait. Invoke the existing owned route executor with a probe-scoped capture: no health-map filtering or runtime health writes, fresh local target store, fixed ping `max_tokens: 1`, normal reservation/usage/audit, and capture of actual upstream status/timeout/network/retry-after/bounded 400 message. Convert local denials to captured `SelfServiceError`s that are rethrown after `runBatch`, never recorded as health errors; cancellation returns cancelled without false health. Record probe outcomes via transactional `recordHealthResult` with `source: 'probe'` and `recordHistory: true`.
  - `src/gateway/builtin-management-server.ts`: add the three POST routes with 4096-byte body limit and probe deadline 125000 ms.
  - `src/gateway/builtin-management-http.ts`: add `registered-models-reset-health`, `registered-models-chat-opt-in`, `registered-models-probe` domains and explicit branches before Playground (no fallthrough), strict body validation, admission, service calls, storage/error mapping, 403 handling and audit coverage; include `healthStorage` in model list envelopes.
  - `src/management/model-router-panel.ts` and `model-router-panel-css.ts`: add DTO validation for health, `healthStorage`, `chatOptIn`, model `purpose` and router `purpose`; health badge/expiry/storage notice; reset/chat-opt-in controls; modal confirmation dialog with Cancel default focus, Escape/cancel restore, double-submit guard, result refresh; router purpose selector and purpose-filtered picker with eligible exception toggle; preserve legacy rows and tied priorities; styling tokens and wrapping.
  - `scripts/self-service-browser-fixture.ts`: install the optional `contracts/sql/model-health.sql` schema and add synthetic health/capability fixture endpoints or seeded rows used for screenshots; never use real hosts, keys or tokens.
- Alternatives considered and reason for the choice:
  - Passing probe context through the prober's public target schema was rejected; per-run closures keep the Phase 1 prober target contract primitive and immutable while preserving single-prober rate limiting.
  - Creating a new prober per call was rejected because it would lose shared per-account interval/concurrency state.
  - Adding a separate probe transport path outside `invokeOwned` was rejected because it would risk divergent IAM, secret pinning, limits, reservation, usage and audit behavior.
  - Rendering reset/probe controls on Routing was rejected; enablement and health actions stay on Models, strategy stays on Routing.
- Open decisions and dependencies:
  - Background probe cadence and budget remain unresolved and disabled by default; owner approval is required before enabling the scheduler.
  - Production browser/CI screenshots use synthetic fixture data only; no live provider or deployment verification is implied.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/model-health.md`, `contracts/self-service-models.md`, `docs/acceptance.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result: add `test/model-health-management.test.ts` covering socket/handler strict body, origin/CSRF/session, IAM denial, stale revision, storage missing/incompatible/privilege failures, reset no-op/never-enable and chat-opt-in no-cooldown-clear, probe single usage/audit/limits/IAM/pinned transport, cancellation, concurrent probes, rebind/queue-wait revalidation, exact wire shape and no secret/URL/prompt leaks; extend UI tests for health statuses, confirmation dialog focus/cancel/default/double-submit/refresh, chat-opt-in and reset, purpose round-trip/picker/exceptions/legacy rows/ties, and PR #1273 preservation. Run against the base commit before implementation and record failures.
- Additional success, denial, failure, and edge cases:
  - Storage availability distinct from unverified on full and paged list; scoped map queries; reset absent row no-op; chat-opt-in preserving cooldown/status/enablement; probe missing state/events/sequence privileges; atomic state+history rollback; concurrent probes one per account with 2s spacing; socket 125000ms deadline route; no Playground fallthrough; malformed/extra fields 400; read-only role 503; probe local denial vs upstream network error; no runtime-source health writes from probe; abort after upstream 200; no raw error/secret leakage; Korean/English copy and 360px/390px wrapping.
  - Update `test/account-self-service.test.ts`, `test/model-health-prober.test.ts`, `test/model-router-panel.test.ts`, `test/management-shadcn-ui.test.ts`, `test/builtin-management-http.test.ts`, `test/self-service-dashboard.test.ts` for shared-console wiring and safe bundle content.
- Smallest implementation expected to make the tests pass: the files in the stated write set only; no migrations, workflows or deploy changes.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/{model-health-management,account-self-service,model-health-prober,model-router-panel,management-shadcn-ui,builtin-management-http,self-service-dashboard,self-service-models,model-health-runtime}.test.ts`
  - `npm run typecheck`, `npm run lint`, Biome on changed TypeScript files, `npm run management:build`, `npm run management:workspace:build`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and full `npm run check` when feasible.

## Delivery

- Implementation steps:
  1. Write this plan and failing tests; record red failures.
  2. Implement model store projection/mutations and runtime single-target probe.
  3. Implement socket/handler endpoints and strict audit/error mapping.
  4. Implement shared Models/Routing UI, CSS and fixture synthetic health state.
  5. Update contracts, acceptance and verification docs; run checks.
  6. Capture sanitized screenshots across builtin/workspace × models/routing × en/ko × light/dark × 1440x900/360x800, push branch and open non-draft PR targeting `main`.
- Risks and rollback or recovery:
  - Optional health storage remains fail-safe: absent/incompatible storage never breaks model listing or routing, and management health writes fail closed with 503. Manual reset/chat-opt-in are additive; rolling back the code leaves stored model/health data valid with no migration rollback. Probe spend risk is bounded by single target, explicit confirmation literal and 12/min/principal admission; scheduler stays disabled.
- Verification evidence to include in the pull request:
  - Red/green focused test receipts, full check results, build outputs, sanitized screenshot paths and matrix, zero-overflow/accessibility observations, PR head SHA and CI state.
