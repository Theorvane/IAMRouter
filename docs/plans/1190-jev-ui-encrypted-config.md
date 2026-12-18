# Implementation Plan: Direct UI and Encrypted PostgreSQL Configuration for Jev Choice Routing

## Issue and problem

- Issue: `#1190`
- Problem and affected users: Operators configuring Jev Choice routing currently have to edit host environment variables (`IAMROUTER_MANAGEMENT_JEV_*`) and mounted token files (`/custody/jev-api.jwt`) and restart the management service to change the Jev endpoint URL, API token, decision model override, timeout, prompt-sharing default, or enable state.
- Current behavior and evidence:
  1. `src/gateway/builtin-management-jev-custody.ts` and `src/gateway/builtin-management-bootstrap-config.ts` support only environment/file-backed Jev configuration pinned to a single hardcoded origin (`https://jev.sanhouse.kr`), with no DB-backed override, no model override, and no hot-reload.
  2. `src/gateway/builtin-management-http.ts`, `src/gateway/builtin-management-server.ts`, and `src/gateway/builtin-management-operations.ts` expose no management API for reading, updating, deleting, or testing Jev Choice routing configuration.
  3. Both `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/views/RoutingView.tsx` render Jev status as read-only without direct configuration controls, test-connection feedback, or a quick navigation link from Playground.

## Scope and expected behavior

- In scope:
  - Idempotent offline SQL contract `contracts/sql/management-jev-config.sql` (outside runtime `migrations/`, requiring `contracts/sql/encrypted-provider-storage.sql`) defining `management_jev_config` and `management_jev_config_audit` with `REVOKE ALL ... FROM PUBLIC`, plus exact operator grant SQL documentation for pre-existing PostgreSQL databases.
  - AES-256-GCM encrypted Jev Bearer token storage reusing `createEncryptedProviderStore` (`provider_credential_envelopes`) and the existing external wrapping-key custody mechanism (`wrappingKeyFile`), plus an in-memory encrypted store fallback for tests and non-PG development.
  - Public HTTPS endpoint normalization and SSRF validation (`normalizeJevEndpointUrl` + egress DNS resolution check via `isPublicProviderAddress`), blocking non-HTTPS schemes, URL credentials, query/fragment, loopback/private/link-local/metadata/CGNAT IPs, localhost/internal/single-label hostnames, and normalizing `<origin>` or `<origin>/v1/decisions` cleanly to canonical `<origin>/v1/decisions`.
  - Live hot-reload with seamless environment/file fallback: DB row takes precedence immediately without restart (`source: "database"`); deleting the DB row (or starting without one) falls back to env/file (`source: "environment"`) or unconfigured (`source: "unconfigured"`).
  - Optional `model` override forwarded in Jev `/v1/decisions` requests when set and omitted when blank; bounded `timeoutMs` (`500..30000` ms) and `defaultSharePrompt` (default `false`).
  - Management HTTP APIs:
    - `GET /management/v1/routing/jev` (`routing:ReadConfiguration`): returns redacted metadata only (`enabled`, `endpointUrl`, `origin`, `model`, `timeoutMs`, `defaultSharePrompt`, `tokenConfigured`, `tokenUpdatedAt`, `updatedAt`, `source`, `writable`, `envFallbackAvailable`).
    - `PUT /management/v1/routing/jev` (`routing:WriteConfiguration`, CSRF-protected): validates SSRF/bounds, encrypts new tokens, preserves existing encrypted token when blank, supports explicit `clearToken`, and writes durable audit rows.
    - `DELETE /management/v1/routing/jev` (`routing:WriteConfiguration`, CSRF-protected): removes DB config and encrypted envelope atomically with durable audit, restoring env/file fallback.
    - `POST /management/v1/routing/jev/test` (`routing:WriteConfiguration`, CSRF-protected): concurrency/rate-capped, SSRF-validated (static + DNS), `redirect: "error"`, 64 KiB response cap; executes a live test call to `/v1/decisions` and returns `{ ok, latencyMs, status, modelUsed, error }` with zero token leakage.
  - Built-in dashboard (`src/management/builtin-management-dashboard.ts`) and shadcn React workspace (`src/management/shadcn/views/RoutingView.tsx`, `PlaygroundView.tsx`, `App.tsx`) Jev Choice configuration card, Playground quick link, strict CSP compliance (zero inline styles/scripts, zero literal external URLs in `/management.js`), neutral white/zinc light & zinc dark theme with purple accent only, and 100% `en`/`ko` i18n key parity.
- Out of scope:
  - Introducing a separate secret broker or changing live commercial-license/inference activation boundaries for `/v1/chat/completions`.
  - Modifying historical runtime migration files or checksums in `migrations/`.
- User-visible behavior and API or data contract:
  - Operators with `routing:ReadConfiguration` can inspect redacted Jev configuration and active source (`database`, `environment`, `unconfigured`).
  - Operators with `routing:WriteConfiguration` can save encrypted Jev configuration, rotate or clear the Bearer token, test connectivity with inline status/latency feedback, and reset DB overrides back to environment fallback.
  - `/management/auth/session`, `/management/v1/routing/state`, and live `/management/v1/routing/dry-run` reflect DB configuration changes immediately without restart.
- Permission, secret, usage, and audit effects:
  - Deny by default; explicit `Deny` overrides `Allow`. `GET` requires `routing:ReadConfiguration`; `PUT`, `DELETE`, and `POST /test` require `routing:WriteConfiguration` plus same-origin CSRF protection.
  - Plaintext Bearer tokens are never stored in `management_jev_config`, never written to logs or audit tables, and never returned in HTTP responses or traces; internal `credentialRef` values are never exposed over HTTP.
  - All read, write, delete, test, and denial events append durable audit records to `management_jev_config_audit` (falling back to domain denial audit when DB custody storage is not wired).

## Design

- Proposed flow and affected components:
  - `contracts/sql/management-jev-config.sql`: idempotent DDL for `management_jev_config` and `management_jev_config_audit`.
  - `src/gateway/builtin-management-jev-config.ts`: endpoint normalizer + SSRF validator, strict Zod write/test schemas, redacted config types, `ManagementJevConfigStorePort`, and AES-256-GCM in-memory fallback store.
  - `src/gateway/postgres-builtin-jev-config.ts`: PostgreSQL adapter composing `createEncryptedProviderStore`, `createProtectedWrappingKeyResolver`, and `createDurableAuditConnection`.
  - `src/routing/owned-strategy.ts` and `src/routing/sanhouse-choice.ts`: optional `model` forwarding in `JevChoiceRequest`, validated public-HTTPS Jev transport with DNS SSRF check, `redirect: 'error'`, and 64 KiB bounded JSON decoding, plus `timeoutMs` up to `30000` ms.
  - `src/gateway/builtin-management-jev-custody.ts`, `src/gateway/builtin-management-runtime.ts`, `src/gateway/private-management-service.ts`, `src/gateway/builtin-management-bootstrap-config.ts`: optional `jevConfig` port validation and auto-wiring from existing `providerAccounts` writer + wrapping key when `management_jev_config` tables are installed.
  - `src/gateway/builtin-management-server.ts`, `src/gateway/builtin-management-http.ts`, `src/gateway/builtin-management-operations.ts`: multi-method (`GET`/`PUT`/`DELETE`) routing for `/management/v1/routing/jev`, `POST /management/v1/routing/jev/test`, live hot-reload resolution across session/state/dry-run, and concurrency/rate caps on test connection.
  - `src/management/builtin-management-browser.ts`, `src/management/builtin-management-dashboard.ts`, `src/management/builtin-management-css.ts`, `src/management/shadcn/App.tsx`, `src/management/shadcn/views/RoutingView.tsx`, `src/management/shadcn/views/PlaygroundView.tsx`, `src/management/i18n/en.ts`, `src/management/i18n/ko.ts`: full UI configuration panels, Playground quick link, and localized labels.
  - `docs/guides/builtin-management.md`: deployment notes and exact SQL/GRANT instructions for pre-existing PostgreSQL databases.
- Alternatives considered and reason for the choice:
  - Reusing `provider_credential_envelopes` and `providerWriter` + `wrappingKeyFile` instead of introducing a separate wrapping key or standalone broker avoids duplicate custody machinery and enables zero-extra-env rollout once `contracts/sql/management-jev-config.sql` is applied and granted.
  - Keeping `contracts/sql/management-jev-config.sql` outside runtime `migrations/` matches `encrypted-provider-storage.sql` and `management-provider-accounts.sql`, keeping migration checksums unchanged and ensuring zero startup breakage on databases before offline SQL rollout.
- Open decisions and dependencies:
  - Production PostgreSQL databases (such as `llm.sanhouse.kr`) must apply `contracts/sql/management-jev-config.sql` and grant least-privilege access on `management_jev_config`, `management_jev_config_audit`, and `management_jev_config_audit_event_id_seq` to the provider writer role (`IAMROUTER_MANAGEMENT_PROVIDER_WRITER_PGUSER`) to activate DB persistence.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Builds directly on `docs/plans/1187-management-jev-choice.md`, `contracts/sql/encrypted-provider-storage.sql`, and `docs/guides/builtin-management.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Create `test/management-jev-config.test.ts` covering:
    1. AES-256-GCM DB encryption in PGlite (ciphertext in `provider_credential_envelopes`, zero plaintext in DB rows or audit), blank-token preservation, rotation, and explicit `clearToken`.
    2. Endpoint normalization (`origin` vs `origin/v1/decisions`) and SSRF rejection (HTTP, credentials, query/fragment, loopback, RFC1918 private, link-local/IMDS, IPv6 loopback/ULA/link-local/IPv4-mapped, single-label/localhost/internal, and DNS-rebinding non-public IPs).
    3. IAM gating (`routing:ReadConfiguration` for GET, `routing:WriteConfiguration` for PUT/DELETE/POST test, explicit Deny override), CSRF protection, and durable audit records.
    4. Live hot-reload (DB override takes immediate effect in session, routing state, and live dry-run without restart; DELETE restores env/file fallback cleanly with `source: "environment"` or `"unconfigured"`).
    5. Model override forwarding to `/v1/decisions` when set and omission when blank.
    6. `POST /management/v1/routing/jev/test` (success with latency/modelUsed, upstream error sanitization with zero token leakage, redirect error blocking, 64 KiB cap, timeout handling, concurrency/rate caps).
    7. Built-in dashboard and shadcn UI controls (enable, URL, token, model, timeout, defaultSharePrompt, source badge, Save, Test Connection, Reset to Environment, Playground quick link), strict CSP (zero inline styles/scripts, zero literal external URLs in `/management.js`), neutral light/dark theme tokens, and 100% `en`/`ko` i18n parity.
  - Run `node --experimental-strip-types --test test/management-jev-config.test.ts` to record the initial red failures before implementing production code.
- Additional success, denial, failure, and edge cases:
  - Contradictory `clearToken: true` + non-empty `token` rejected with HTTP 400.
  - Out-of-bounds `timeoutMs` (`499`, `30001`, non-integer) rejected with HTTP 400.
  - Unauthenticated requests rejected with HTTP 401; missing CSRF rejected with HTTP 403.
  - Existing `test/management-jev-choice.test.ts` and `test/sanhouse-strategy.test.ts` remain green.
- Smallest implementation expected to make the tests pass:
  - Implement SQL contract, Jev config store + PostgreSQL adapter, validated Jev transport with model override, HTTP/server/operations wiring, and built-in + shadcn UI panels with i18n.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build -- --output <tmp>`
  - `npm run management:workspace:build -- --output <tmp>`

## Delivery

- Implementation steps:
  1. Write plan and idempotent SQL contract `contracts/sql/management-jev-config.sql`.
  2. Write comprehensive failing TDD suite `test/management-jev-config.test.ts` and confirm red failures.
  3. Implement `builtin-management-jev-config.ts`, `postgres-builtin-jev-config.ts`, and `sanhouse-choice.ts` / `owned-strategy.ts` enhancements.
  4. Wire multi-method HTTP server, handler, operations, runtime bootstrap, and hot-reload.
  5. Implement built-in dashboard, shadcn `RoutingView` / `PlaygroundView` / `App`, CSS, and `en`/`ko` i18n.
  6. Update `docs/guides/builtin-management.md` with operator rollout SQL/GRANT instructions.
  7. Run full verification (`npm run check`, `npm run management:build`, `npm run management:workspace:build`) and verify 6/6 CI checks green.
- Risks and rollback or recovery:
  - Rollback is zero-downtime: operators can invoke `DELETE /management/v1/routing/jev` (or remove the row in `management_jev_config`) to immediately revert to environment/file fallback without restarting or dropping schema.
  - Pre-existing PostgreSQL databases without `management_jev_config` continue starting cleanly in read-only/env-fallback mode until Infra runs `contracts/sql/management-jev-config.sql` and grants privileges.
- Verification evidence to include in the pull request:
  - Initial TDD red run output and green test run output.
  - Full `npm run check`, `npm run management:build`, and `npm run management:workspace:build` outputs.
  - Exact SQL/GRANT commands for Infra Engineer on `llm.sanhouse.kr`.
