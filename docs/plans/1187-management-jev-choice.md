# Implementation Plan: Opt-In Management Jev Choice Wiring

## Issue and problem

- Issue: `#1187`
- Problem and affected users: Operators deploying IAMRouter's private management runtime with the homeserver Jev decision API (`https://jev.sanhouse.kr/v1/decisions`) have provisioned the protected JWT file (`/custody/jev-api.jwt`, mode `0400`) and `approved-registry.json` `jev` entry, but cannot enable live Jev Choice dry-run evaluation or see accurate Jev readiness status in the management console.
- Current behavior and evidence:
  1. `discoverApprovedConfigurationRegistry` in `src/configuration/owned-configuration.ts` validates `registry.jev` via `parseApprovedRegistry` but omits `jev` from the returned `{ version, providers, mappings }` object, so `loadProtectedApprovedRegistryFile` drops `jev` before hydration, attestation, or startup validation sees it.
  2. `src/gateway/builtin-management-bootstrap-config.ts` and `src/gateway/builtin-management-runtime.ts` have no opt-in environment parser, custody file guard, or runtime port wiring for `src/routing/sanhouse-choice.ts`.
  3. `src/gateway/builtin-management-operations.ts` neither exposes `capabilities.jevChoice` in `/management/auth/session` and `/management/v1/routing/state` nor calls the opt-in Jev client during `routingDryRun`. Both `src/management/builtin-management-dashboard.ts` and the shadcn Routing/Playground views hardcode the Jev status badge as disabled.

## Scope and expected behavior

- In scope:
  - Preserve validated `jev` (`origin` and sorted `credentialRefs`) in `discoverApprovedConfigurationRegistry`, while keeping public HTTP `view: 'approved-registry'` responses and `readRegistrationRegistry` free of `credentialRefs`.
  - Add opt-in, default-disabled management Jev configuration parsing (`IAMROUTER_MANAGEMENT_JEV_ENABLED=1`, `IAMROUTER_MANAGEMENT_JEV_TOKEN_FILE`, `IAMROUTER_MANAGEMENT_JEV_ORIGIN`, optional `IAMROUTER_MANAGEMENT_JEV_CREDENTIAL_REF`) with strict ordinary-file, symlink (`O_NOFOLLOW`), hardlink (`nlink === 1`), owner-only permission (`(mode & 0o077) === 0`), bounded-size, and canonical HTTPS approved-origin guards, plus startup cross-validation against `approvedRegistry.jev` when routing writes are enabled.
  - Wire `createSanhouseTransport` (`redirect: 'error'`, bounded timeout and response size, zero token leakage) into `BuiltinManagementBootstrapPorts`, `startBuiltinManagementRuntime`, `validBuiltinManagementPorts`, `createBuiltinManagementHandler`, and `createBuiltinManagementOperations`.
  - Expose `capabilities.jevChoice` (boolean) and non-secret metadata (`origin` only; never `credentialRef`, tokens, or file paths) on `/management/auth/session` (gated by `routingRead`) and `/management/v1/routing/state`.
  - Invoke the opt-in live Jev client during `routingDryRun` for enabled Jev routes when live evaluation is requested or active without a simulated override (rejecting conflicting `liveJev: true` + `simulatedJev` with HTTP 400); enforce bounded global/per-principal concurrency and rate caps (failing open to deterministic fallback when saturated), restrict `draftRoute` `sharePrompt: true` / live custom-rubric overrides to `routing:WriteConfiguration`, forward client `request.signal` aborts, return sanitized `trace.jev` on top-level `result.jev`, and keep non-Jev dry-runs making zero external calls.
  - Update both the built-in management dashboard and shadcn Routing/Playground views to render live `capabilities.jevChoice` status badges and live Jev dry-run controls/details with full `en`/`ko` i18n parity and neutral dark/light contrast.
- Out of scope:
  - Changing live `/v1/chat/completions` inference activation or commercial-license gating for Jev (remains research-only and separate from management dry-run).
  - Adding arbitrary external host allowlists beyond the canonical approved `https://jev.sanhouse.kr` endpoint.
- User-visible behavior and API or data contract:
  - `GET /management/auth/session` adds `capabilities.jevChoice: boolean` and, when configured and `routingRead` is allowed, `jevChoice: { configured: true, origin }` (never `credentialRef`).
  - `GET /management/v1/routing/state` adds `capabilities: { jevChoice: boolean }` and `jev: { configured: boolean, origin? }` (never `credentialRef`).
  - `POST /management/v1/routing/dry-run` accepts optional `liveJev?: boolean` and `promptText?: string` (forwarded only when `route.research.sharePrompt === true`) and enriches `jev` / `trace.jev` with `mode`, `probabilities_calibrated`, and `fallbackReason`.
- Permission, secret, usage, and audit effects:
  - Existing IAM authorization and durable denial auditing on `/management/v1/routing/dry-run` and `/management/v1/routing/state` remain unchanged.
  - Jev token files are validated at startup and read on-demand into zeroed buffers; tokens and file paths never appear in API responses, traces, logs, or errors.
  - `withoutCredentialReferences` strips both `credentialRef` and `credentialRefs`, and `owned-configuration-service` omits `jev` from the public `view: 'approved-registry'` response.

## Design

- Proposed flow and affected components:
  - `src/configuration/owned-configuration.ts`, `src/configuration/owned-configuration-service.ts`, `src/management/owned-configuration-client.ts`: preserve `jev` in `discoverApprovedConfigurationRegistry`, omit `jev` from the public `view: 'approved-registry'` response, and tolerate optional `jev` in `readRegistrationRegistry` without retaining `credentialRefs`.
  - `src/gateway/builtin-management-jev-custody.ts`: strict origin validation, owner-only token file custody guard, and `ManagementJevChoicePort` client wrapping `createSanhouseTransport`, `createJevStrategy`, and `decodeSanhouseResearchDecision`.
  - `src/gateway/builtin-management-bootstrap-config.ts`, `src/gateway/builtin-management-runtime.ts`, `src/gateway/private-management-service.ts`, `src/gateway/builtin-management-http.ts`: env parsing, port validation, startup custody and registry cross-validation, and port forwarding.
  - `src/routing/routing-trace.ts`, `src/routing/sanhouse-choice.ts`, `src/routing/dry-run.ts`, `src/gateway/builtin-management-operations.ts`: enriched `JevDecisionSummary`, shared `resolveDryRunJevPool` helper, async live Jev execution in `routingDryRun`, and capability/status projection.
  - `src/management/builtin-management-browser.ts`, `src/management/builtin-management-dashboard.ts`, `src/management/shadcn/App.tsx`, `src/management/shadcn/views/RoutingView.tsx`, `src/management/shadcn/views/PlaygroundView.tsx`, `src/management/i18n/en.ts`, `src/management/i18n/ko.ts`: dynamic Jev status badges, live dry-run mode option, trace metadata rendering, and full `en`/`ko` parity.
- Alternatives considered and reason for the choice:
  - Making `executeRoutingDryRun` async was rejected to keep existing synchronous planner callers and tests simple; exporting `resolveDryRunJevPool` and passing an optional pre-evaluated `jevDecision` into `executeRoutingDryRun` reuses the exact same IAM/stage planning logic cleanly.
- Open decisions and dependencies:
  - None for this opt-in management dry-run integration; live production inference authorization remains governed by existing research-only scope boundaries.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Existing research-only Jev scope in `docs/PRD.md`, `docs/architecture.md`, and `docs/adr/0009-iamrouter-owned-routing-core.md` remains unchanged.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Create `test/management-jev-choice.test.ts` testing:
    1. `discoverApprovedConfigurationRegistry` preserves `jev` (`origin`, sorted `credentialRefs`) while `loadProtectedApprovedRegistryFile` retains `jev` and public `view: 'approved-registry'` omits `credentialRefs`.
    2. `parseJevChoiceConfig` defaults to disabled and fails closed on invalid flags, missing/relative token paths, symlinks, hardlinks, group/world-readable files, empty/control-char tokens, and non-HTTPS/private/unapproved origins; `startBuiltinManagementRuntime` fails closed when `approvedRegistry.jev` mismatches or omits `jev`.
    3. `/management/auth/session` and `/management/v1/routing/state` expose `capabilities.jevChoice` and non-secret metadata without leaking tokens or paths.
    4. Live `routingDryRun` calls the configured Sanhouse Jev client for enabled Jev routes (reporting `probabilities_calibrated`, chosen candidate, latency, and mode), falls back cleanly on timeout, HTTP/network error, and low-confidence (with `fallbackReason` and zero secret leakage), and makes zero external calls on non-Jev or single-candidate dry-runs.
    5. Built-in dashboard and shadcn Routing/Playground UI render dynamic active vs disabled Jev badges in both `en` and `ko`.
  - Run `node --experimental-strip-types --test test/management-jev-choice.test.ts` to record the initial red failures.
- Additional success, denial, failure, and edge cases:
  - Prompt sharing stays off unless `route.research.sharePrompt === true`.
  - Unauthenticated or unauthorized callers are still rejected with 401/403 before Jev is called.
  - Redirect responses (`302`) from Jev upstream fail closed via `redirect: 'error'` and fall back cleanly.
- Smallest implementation expected to make the tests pass:
  - Apply the scoped changes listed under Design across configuration, custody/bootstrap/runtime, dry-run/operations, and management UI/i18n.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build -- --output <tmp>`
  - `npm run management:workspace:build -- --output <tmp>`

## Delivery

- Implementation steps:
  1. Write failing TDD suite in `test/management-jev-choice.test.ts` and record red failures.
  2. Fix `discoverApprovedConfigurationRegistry` and public registry projection.
  3. Add Jev custody guard, env parser, runtime startup validation, and port wiring.
  4. Wire `capabilities.jevChoice`, `/management/v1/routing/state` metadata, and live Jev dry-run execution + trace sanitization.
  5. Update built-in dashboard, browser shell, shadcn views, and `en`/`ko` i18n dictionaries.
  6. Run full `npm run check` and both management browser/workspace builds; fix any issues.
- Risks and rollback or recovery:
  - Feature is strictly opt-in and disabled by default (`IAMROUTER_MANAGEMENT_JEV_ENABLED` unset); unsetting the env var immediately reverts runtime behavior to disabled without migrations or data changes.
  - If Jev upstream experiences downtime or latency spikes, dry-run fails open to the route's deterministic fallback strategy within `route.research.timeoutMs` (<= 3000 ms).
- Verification evidence to include in the pull request:
  - Initial TDD red run output and post-implementation green output.
  - Full `npm run check`, `npm run management:build`, and `npm run management:workspace:build` results.
  - Exact environment variables required for deployment on LXC 125.
