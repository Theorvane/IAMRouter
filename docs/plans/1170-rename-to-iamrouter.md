# Implementation Plan: Rename OpenGranter to IAMRouter

## Issue and problem

- Issue: `#1170`
- Problem and affected users: The project and GitHub repository have been renamed from OpenGranter to IAMRouter (`https://github.com/Theorvane/IAMRouter`), while package metadata, UI branding, runtime configuration, headers, systemd/container packaging, CI workflows, scripts, contracts, and documentation still reference `OpenGranter`, `opengranter`, and `OPENGRANTER`.
- Current behavior and evidence: `git grep -i opengranter` reports references across `package.json`, `package-lock.json`, `src/`, `scripts/`, `test/`, `deploy/systemd/opengranter.service`, `.github/workflows/`, `assets/`, `contracts/`, `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `CONTEXT.md`, and `docs/`.

## Scope and expected behavior

- In scope:
  - Rename package metadata (`package.json`, `package-lock.json`) to `iamrouter`.
  - Rename user-visible management UI branding, HTML titles, wordmarks, preview pages, CSV download filenames, and copy from `OpenGranter` to `IAMRouter`.
  - Rename source identifiers, error format (`'iamrouter'`), OpenRouter error metadata (`iamrouter_code`), model discovery `owned_by` (`'iamrouter'`), metadata link origin (`https://metadata.iamrouter.invalid`), Docker supervision label (`org.iamrouter.operation`), signed credential admission domain/JWT type (`iamrouter-credential-admission-v1` / `iamrouter-credential-admission+jwt`), codex auth lock filename (`.iamrouter-auth.lock`), and advisory bootstrap lock key (`iamrouter_builtin_first_owner_bootstrap`).
  - Introduce `IAMROUTER_*` as primary runtime and test environment variables across gateway, management, SSO bootstrap, offline launch/supervision, and scripts, while preserving backward-compatible fallback to `OPENGRANTER_*` where appropriate.
  - Accept `x-iamrouter-management: 1` as the primary management browser header while preserving backward-compatible acceptance of `x-opengranter-management: 1` (failing closed if either header is present with any value other than `'1'`).
  - Rename `deploy/systemd/opengranter.service` to `deploy/systemd/iamrouter.service`, `assets/opengranter-overview.svg` to `assets/iamrouter-overview.svg`, and update CI workflows (`.github/workflows/check.yml`, `.github/workflows/container.yml`), scripts, contracts, and active documentation (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `CONTEXT.md`, `docs/*`).
- Out of scope:
  - Renaming existing PostgreSQL migration SQL filenames, table names, column names, or schema migration checksums (kept intact so existing databases do not break).
  - Rewriting historical completed issue plans under `docs/plans/` (kept as historical records; active docs, guides, ADRs, contracts, and this plan reflect IAMRouter).
  - Changing management session cookie names (`__Host-og-management`, `__Host-og-sso-login`) or internal CSS class prefixes (`.og-*`), avoiding unnecessary session invalidation or styling churn.
  - Modifying SHA256-pinned verbatim reference files (`src/providers/bounded-pcm16-wave.ts` and `test/fixtures/freellmapi/provider-matrix.sanitized.json.txt`).
- User-visible behavior and API or data contract:
  - Management UI displays `IAMRouter` in titles, headers, wordmarks, boundary notices, and downloaded CSV filenames (`iamrouter-usage-page.csv`, `iamrouter-audit-page.csv`).
  - Gateway `/v1/models`, `/api/v1/models`, and management model catalogs emit `owned_by: "iamrouter"`.
  - Gateway `/v1/audit` and `/v1/usage` CSV downloads emit `iamrouter-audit.csv` and `iamrouter-usage.csv`.
  - Gateway `/api/v1/*` error responses emit `error.metadata.iamrouter_code`.
  - Runtime environment variables support `IAMROUTER_*` as primary and fall back to `OPENGRANTER_*` when the primary variable is unset (`undefined`).
  - Built-in management endpoints accept `x-iamrouter-management: 1` (primary) and `x-opengranter-management: 1` (backward-compatible fallback).
- Permission, secret, usage, and audit effects:
  - Default-deny IAM policy evaluation, explicit-Deny override, secret isolation, fail-closed startup validation, and durable audit/usage accounting remain unchanged.
  - Empty-string values on primary `IAMROUTER_*` security flags or paths do not fall back to legacy `OPENGRANTER_*` values (fail-closed precedence).
  - Strict offline owned launch rejects conflicting dual-prefix keys (`IAMROUTER_*` and `OPENGRANTER_*` both set for the same setting) and unknown keys under either prefix.

## Design

- Proposed flow and affected components:
  - Add `src/gateway/env-alias.ts` with `readEnvAlias(env, suffix)` implementing primary `IAMROUTER_<suffix>` with fallback to `OPENGRANTER_<suffix>` only when the primary key is `undefined`.
  - Wire `readEnvAlias` across `src/gateway/gateway-service.ts`, `src/gateway/management-service.ts`, `src/gateway/private-management-service.ts`, `src/gateway/builtin-management-bootstrap-config.ts`, `src/gateway/sso-operator-bootstrap.ts`, `src/gateway/offline-owned-launch.ts`, and operational/test scripts (`scripts/codex-auth.ts`, `scripts/forward-supervised-*.ts`, `scripts/migrate-offline-management.ts`, `scripts/start-offline-private-management.ts`, `scripts/probe-protected-migration-stage.ts`, `test/helpers/migration-test-database.ts`).
  - Update `src/gateway/builtin-management-http.ts` to validate `x-iamrouter-management` (primary) with backward-compatible fallback to `x-opengranter-management` and fail-closed rejection of invalid header values.
  - Rename product strings, wire metadata (`owned_by: 'iamrouter'`, `iamrouter_code`), systemd unit (`deploy/systemd/iamrouter.service`), container CI tags/names (`iamrouter:test`, `iamrouter-smoke`), assets (`assets/iamrouter-overview.svg`), contracts, and docs.
- Alternatives considered and reason for the choice:
  - Hard-cutting all `OPENGRANTER_*` env vars without fallback was rejected because existing deployments using legacy `gateway.env` or container environment files would fail on upgrade.
  - Renaming SQL migrations or tables was rejected because PostgreSQL migration checksums and existing deployments depend on immutable migration history.
- Open decisions and dependencies:
  - None for this rename; future removal of legacy `OPENGRANTER_*` and `x-opengranter-management` fallbacks can be scheduled in a separate breaking release issue.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `CONTEXT.md`, `docs/naming.md`, `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`, `contracts/*.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/iamrouter-rename-compatibility.test.ts` verifying `IAMROUTER_*` primary parsing, `OPENGRANTER_*` fallback, empty-string fail-closed precedence, `x-iamrouter-management` + `x-opengranter-management` header validation, `iamrouter_code` error metadata, `owned_by: 'iamrouter'`, and `deploy/systemd/iamrouter.service`. Expected red result: missing `IAMROUTER_*` support, `opengranter_code` metadata, `x-iamrouter-management` rejected with 403, and missing `deploy/systemd/iamrouter.service`.
- Additional success, denial, failure, and edge cases:
  - Primary empty string (`IAMROUTER_BOOTSTRAP_MODULE=''`) fails closed even when `OPENGRANTER_BOOTSTRAP_MODULE` is set.
  - Primary disabled flag (`IAMROUTER_MANAGEMENT_TOKEN_WRITES=''`) stays disabled even when `OPENGRANTER_MANAGEMENT_TOKEN_WRITES='1'`.
  - Management HTTP rejects `x-iamrouter-management: 0` even if `x-opengranter-management: 1` is also sent, and rejects when both are absent.
  - Offline owned environment parser accepts `IAMROUTER_*`, accepts legacy `OPENGRANTER_*`, rejects mixed dual-prefix conflicts, and rejects unknown `IAMROUTER_*` / `OPENGRANTER_*` keys.
- Smallest implementation expected to make the tests pass:
  - Implement `src/gateway/env-alias.ts`, update runtime/UI/script/CI/packaging/docs/contract files, and update existing tests for primary `IAMROUTER` naming.
- Refactoring and full-check commands:
  - Run `npm run check`, `npm run management:build`, and `npm run management:workspace:build` and verify all checks and GitHub Actions workflows pass.

## Delivery

- Implementation steps:
  1. Write plan (`docs/plans/1170-rename-to-iamrouter.md`) and failing test (`test/iamrouter-rename-compatibility.test.ts`); confirm red failure.
  2. Implement `src/gateway/env-alias.ts` and update all `src/` runtime, gateway, identity, and management UI modules.
  3. Update `package.json`, `package-lock.json`, `deploy/systemd/iamrouter.service`, `.github/workflows/`, `scripts/`, `assets/`, `contracts/`, active docs, and existing tests.
  4. Run full verification suite (`npm run check` and UI builds) and verify zero stray unintentional `opengranter` references.
  5. Commit with authorized trailers, push branch, open PR on `Theorvane/IAMRouter`, and watch CI until green.
- Risks and rollback or recovery:
  - Risk: external consumers checking `owned_by === 'opengranter'`, `error.metadata.opengranter_code`, Docker label `org.opengranter.operation`, or systemd unit name `opengranter.service` must update to `iamrouter`. Documented prominently in PR compatibility and infra migration notes.
  - Rollback: standard Git revert of the PR commit; PostgreSQL schema and migrations are untouched.
- Verification evidence to include in the pull request:
  - Red test output for `test/iamrouter-rename-compatibility.test.ts`, green `npm run check` output, UI build verification, and green CI status on `Checks` and `Container`.
