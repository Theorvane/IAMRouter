# Native management workflows

## Issue and problem

- Issue: `#1167` (preserving local commit `dc99a9ec` on `feat/1167-management-workflows`).
- Problem and affected users: Operators signing in to the deployed built-in `/management` console find the current layout unclear and lack working visual workflows for model inspection with routing context, ordered fallback chain editing, owner-scoped provider accounts with write-only encrypted key entry, and durable request/usage analytics.
- Current behavior and evidence:
  - `src/management/builtin-management-dashboard.ts` currently renders a raw JSON `<textarea>` for routing creation, has no provider accounts / write-only credential workflow, does not connect model catalog entries to their published ordered fallback chains, and shows only raw usage cost/availability tiles without distinct-request outcome, latency, or per-model/per-provider breakdowns.
  - `src/gateway/builtin-management-operations.ts` strips `credentialRef` from routing read responses (`withoutCredentialReferences`), which protects secret references from the browser, but `POST /management/v1/routing-configurations/create` still required the caller to supply `credentialRef`, blocking browser-driven draft creation without exposing secret references.
  - FreeLLMAPI's sanitized workflow reference (`Infra347 e4625` / `Designer353 e4653`) informs task grouping and clarity (Models, Routing & Fallbacks, Providers & Keys, Analytics & Logs, Proxy Tokens, Account) while preserving OpenGranter's native session, strict CSP, IAM enforcement, and honest unavailable states.

## Scope and expected behavior

- In scope:
  - Keep existing direct root/standard login, remembered native cookie session (`__Host-og-management`), optional SSO login, gated bootstrap signup, existing `/management`, `/management.js`, `/management.css`, `/management/auth/*`, `/management/v1/*` paths, and bookmarked subviews (via URL hash without changing pathname or redirecting `/`). Keep public `/v1` unchanged.
  - **Shared analytics summary** (`src/management/usage-page-summary.ts` + `src/management/shadcn/views/HistoryView.tsx`): preserve `summarizeUsageOutcomes` from `dc99a9ec` and add `summarizeUsageAnalytics` computing distinct requests, per-attempt outcomes (`succeeded`, `failed`, `unknown`), measured token totals, measured latency min/avg/max (never fabricated), exact BigInt decimal cost totals, and per-model / per-provider breakdowns strictly from the currently authorized page.
  - **Server-side `credentialRef` hydration for built-in routing writes** (`src/configuration/owned-configuration-service.ts`, `src/gateway/builtin-management-operations.ts`): allow the built-in session adapter to hydrate omitted provider `credentialRef` values strictly from the trusted server-side `loadRegistry(tx)` inside the same transaction (matching exact `id`, `kind`, `origin`). Reject unmatched providers with `400`; never expose `credentialRef` to the browser; keep backward compatibility for callers that still supply exact `credentialRef`.
  - **Pluggable write-only provider accounts & encrypted credential port** (`src/gateway/builtin-management-provider-accounts.ts`, `builtin-management-operations.ts`, `builtin-management-http.ts`, `builtin-management-server.ts`, `builtin-management-runtime.ts`):
    - Add `GET /management/v1/provider-accounts` (redacted metadata list) and `POST /management/v1/provider-accounts/write` (write-only `create`, `update`, `rotate-credential`, `set-enabled`), disabled by default (`404` before auth/body read, `capabilities.providerAccounts: false`) whenever no encryption/custody port is wired.
    - Reuse existing IAM actions (`routing:ReadConfiguration` for read, `routing:WriteConfiguration` for write on `routing-configuration:organization`); no new IAM actions or roles.
    - Strictly validate request payloads and project redacted-only responses; never echo credentials, ciphertext, wrapping keys, or `credentialRef` into responses, errors, or audit logs.
    - Do not introduce a competing production crypto/storage implementation or depend on unmerged draft PR `#1161`; design the port so reviewed encrypted-envelope storage (`#1160` / `#1161`) plugs in cleanly once merged and custody is approved.
  - **Clearer built-in `/management` console** (`src/management/builtin-management-dashboard.ts`, `src/management/builtin-management-browser.ts`, `src/management/builtin-management-css.ts`):
    - Extend existing Juice CSS components only (no new visual redesign; Juice credits exhausted).
    - **Overview**: observed tokens, distinct requests & attempt outcomes, authorized models, published routing snapshot, provider token bar, recent requests with latency, and honest boundaries.
    - **Models**: searchable, filterable (input modality, output modality, supported parameter), sortable catalog showing each model's published route/fallback candidate summary, model detail with its ordered fallback chain, and one-click jump into the fallback editor.
    - **Routing & Fallbacks**: visual route & ordered fallback chain editor (load from published/saved revision or start from approved registry, add/remove approved routes, reorder candidates up/down or by integer priority, add/remove approved fallback candidates, prompt-sharing consent toggle, save new immutable revision without `credentialRef` in browser state, 2-step publish with CAS conflict and rollback warning, plus optional collapsible raw JSON fallback).
    - **Providers & Keys**: dedicated section showing registered approved destinations and owner-scoped provider accounts + write-only credential entry/rotation + enable/disable with redacted readback (or truthful unavailable boundary when the custody port is unwired).
    - **Analytics & Logs**: durable usage analytics (recorded outcomes, token availability, measured latency, exact estimated vs provider-billed costs, provider bar & breakdown table, model breakdown table, accounting flags) alongside paginated request/audit logs and current-page CSV export.
- Out of scope:
  - IAM UI, new IAM actions/roles, external integrations, new Juice visual redesign, inference activation, quota/plan APIs, live provider health probing, competing production encryption/storage schema, and production deployment / NPM changes.
- User-visible behavior and API or data contract:
  - `GET /management/auth/session` additively reports `capabilities.providerAccounts` (`boolean`, default `false`).
  - `GET /management/v1/provider-accounts` and `POST /management/v1/provider-accounts/write` enforce the exact same built-in session cookie, Fetch Metadata, `X-OpenGranter-Management: 1`, `Accept: application/json`, CSRF (`POST`), and durable `management_auth_audit` admission checks as existing `/management/v1/*` routes.
  - Browser bookmarking uses URL hash fragments (`#overview`, `#models`, `#routing`, `#providers`, `#analytics`/`#history`, `#tokens`, `#account`) without mutating `location.pathname` or redirecting `/`.
- Permission, secret, usage, and audit effects:
  - Deny by default; explicit Deny overrides Allow; fresh credential/SSO and IAM checks run on every request.
  - Provider credentials are write-only, cleared immediately from inputs/memory on submit, cancel, navigation, `401`, sign-out, and `pagehide`, and never returned in HTTP responses or recorded in audit/error payloads.
  - Usage analytics strictly reflect the current authorized page; missing/invalid usage is never counted as zero and duplicates are never silently deduplicated.

## Design

- Proposed flow and affected components:
  - `src/management/usage-page-summary.ts` & `src/management/shadcn/views/HistoryView.tsx`: pure analytics summary helpers shared by tests and shadcn/summary layers.
  - `src/configuration/owned-configuration-service.ts`: optional `hydrateProviderCredentialsFromRegistry` flag on `createOwnedConfigurationExecutor` so built-in browser writes bind exact approved `credentialRef` values server-side inside the transaction.
  - `src/gateway/builtin-management-provider-accounts.ts` (new): strict input validation, redacted output projection, and `BuiltinManagementProviderAccountsPort` contract.
  - `src/gateway/builtin-management-operations.ts`, `builtin-management-http.ts`, `builtin-management-server.ts`, `builtin-management-runtime.ts`, `builtin-management-bootstrap-config.ts`: wire `providerAccounts` port (opt-in, fail-closed when absent) and enable server-side `credentialRef` hydration for built-in routing create.
  - `src/management/builtin-management-dashboard.ts`, `builtin-management-browser.ts`, `builtin-management-css.ts`: clearer seven-section console with functional Models, Routing & Fallbacks editor, Providers & Keys, and Analytics & Logs while keeping static assets strictly CSP-compliant, DOM-safe, and well under 1 MiB.
- Alternatives considered and reason for the choice:
  - Replacing `/management` with the React/shadcn bundle was rejected per coordinator guidance: the deployed console is the built-in `/management` shell with zero extra static paths and native session cookies; keeping shadcn aligned preserves compatibility without making a frontend swap a prerequisite.
  - Copying unmerged PR `#1161` encryption code directly onto this branch was rejected to avoid competing storage/crypto designs or depending on unmerged drafts; the pluggable port isolates custody and will compose with reviewed `#1160`/`#1161` once approved.
- Open decisions and dependencies:
  - **Routing writer & approved registry loader**: live routing writes require a separate writer DB role and trusted `loadRegistry` in deployment bootstrap (not enabled by default env bootstrap).
  - **Encrypted provider storage & custody (`#1160` / `#1161`, `#1165` / `#1166`)**: real production encrypted credential persistence requires merging reviewed `#1161`, wiring a protected external wrapping-key resolver and reviewed custody/admission policy, and injecting an adapter implementing `BuiltinManagementProviderAccountsPort`.
  - **NPM allowlist coordination with Infra**: public `/` internally maps to `/management` and `/v1` stays unchanged; if reverse proxy enforces an explicit per-path allowlist, `/management/v1/provider-accounts` and `/management/v1/provider-accounts/write` must be coordinated with Infra before enabling `providerAccounts` in production.
  - **Juice visual redesign**: deferred until Juice credits are replenished.
- Links: [builtin-management contract](../../contracts/builtin-management-auth.md), [operator guide](../guides/builtin-management.md), [acceptance](../acceptance.md), [architecture](../architecture.md), [PRD](../PRD.md).

## TDD plan

- First behavior-focused tests (red before implementation):
  1. Built-in `POST /management/v1/routing-configurations/create` accepts an approved configuration whose providers omit `credentialRef`, hydrates exact `credentialRef` from trusted `loadRegistry(tx)` server-side, persists a new revision that reloads cleanly, and rejects unapproved provider origins/kinds with `400`.
  2. `GET /management/v1/provider-accounts` and `POST /management/v1/provider-accounts/write` fail closed (`404`) when unwired; when wired with a synthetic encrypted test adapter, enforce `401` anonymous denial, `403` missing/explicit-Deny IAM and CSRF checks, persist encrypted credentials across reload, return strictly redacted metadata with zero secret leakage in responses/audit/errors, and support update/enable-disable/key rotation.
  3. `summarizeUsageAnalytics` computes exact outcomes, token availability, measured latency min/avg/max, and per-model/per-provider breakdowns on mixed, repeated-request, missing-usage, and empty pages without fabricating zeros.
  4. Built-in dashboard UI tests verify model sorting/filtering + model-detail fallback chain display + jump to editor, visual routing & ordered fallback editing (add route, reorder up/down, remove candidate guard, save without `credentialRef`, 2-step publish, reload persistence), provider account create/edit/toggle/rotate with write-only secret clearing on submit/navigation/`pagehide`, and truthful analytics empty/denied/unavailable/populated states.
- Refactoring and full-check commands:
  - Focused: `node --experimental-strip-types --test test/builtin-management-*.test.ts test/management-history-cost-summary.test.ts test/management-shadcn-ui.test.ts`
  - Full repo gate: `npm run check`
  - Native browser end-to-end verification (if Chromium is available): `scripts/check-builtin-management-browser.ts`

## Delivery

- Implementation steps:
  1. Update this plan (`docs/plans/1167-management-workflows.md`).
  2. Write red tests and implement server-side `credentialRef` hydration + pluggable `BuiltinManagementProviderAccountsPort` HTTP/operations/server/runtime wiring.
  3. Write red tests and extend `src/management/usage-page-summary.ts` with `summarizeUsageAnalytics`.
  4. Write red tests and rebuild built-in console workflows (`builtin-management-dashboard.ts`, `builtin-management-browser.ts`, `builtin-management-css.ts`).
  5. Update contract/guide docs (`contracts/builtin-management-auth.md`, `docs/guides/builtin-management.md`, `docs/acceptance.md`) and verify all tests + `npm run check` + end-to-end browser verification.
  6. Push `feat/1167-management-workflows` and open/own PR under verified `sjungwon03` identity.
- Risks and rollback or recovery:
  - Rollback reverts to the previous built-in management build; zero database migrations are added, so schema history (`019`) is untouched.
  - Because `providerAccounts` and `routingWrites` remain opt-in and fail closed when unwired, existing read-only deployments retain identical security posture.
- Verification evidence to include in the pull request:
  - Red/green test runs for every slice, full `npm run check` output, end-to-end persistence/redaction/anonymous-denial verification, and explicit remaining dependency checklist for PM/Infra.
