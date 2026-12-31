# Missing Proxy-Token Target Returns HTTP 400

## Issue and problem

- Issue: `#1301` (item 1990, Part 1)
- Problem and affected users: A token administrator issuing a proxy token for a `principal_id` absent from `iam_principals` receives HTTP 503 and a misleading storage/configuration-unavailable fallback instead of an invalid-target response.
- Current behavior and evidence: `resolveMaxLifetimeMs` in `src/gateway/postgres-token-management-service.ts` treats a zero-row lookup like duplicate, malformed, wrong-principal, unknown-kind, or query-failure results and throws `TokenManagementUnavailable`. `src/gateway/token-management.ts` preserves only `InvalidTokenManagementLifetime` from `issueToken`, so any typed input error would still become 503. Both HTTP boundaries already map `InvalidTokenManagementInput` to 400 (`src/gateway/builtin-management-operations.ts` and `src/gateway/sso-management-http.ts`).

## Scope and expected behavior

- In scope: Distinguish an authorized zero-row target lookup as fixed `InvalidTokenManagementInput`, preserve that error through the coordinator after authorization and required decision audit, and add built-in and SSO regression coverage without any migration.
- Out of scope: Item 2058 selectable token TTL and explicit `"never"`/`never_expires` issuance, migration `023_proxy_token_lifetimes.sql`, decision `lifetime_mode`, UI/i18n changes, self-service never-expires policy/confirmation flow, and changes under `src/management/` or `migrations/`. The `023` TTL / `never-expires` work stays in Part 2 after PR 3A activation merges so this Part 1 remains zero-migration, independently revertible, and disjoint from the activation/management files owned by PR 3A.
- User-visible behavior and API or data contract: After authentication and IAM Allow decision audit, issuing for a missing target principal returns HTTP 400 (`invalid_request`; built-in `{error:"invalid_request"}`, SSO `{error:{code:"invalid_request"}}`), persists the allowed decision, and mints zero credentials or lifecycle events. Valid target issuance still returns 201. Default/explicit IAM Deny and inactive actors still return 403 with a denied audit and no target lookup. Duplicate rows, malformed rows, wrong-principal rows, unknown kinds, and target query faults still return HTTP 503 with zero credential mint. Human 30-day and service 90-day finite caps remain unchanged.
- Permission, secret, usage, and audit effects: Deny-by-default and explicit Deny precedence are unchanged and execute strictly before target lookup. Missing-target 400 is a post-authorization failure: required Allow decision audit still precedes lookup, and no response, audit, or error includes driver text, secrets, or credential material. No usage, provider, secret, or runtime activation change.

## Design

- Proposed flow and affected components: In `createPostgresTokenManagementService.resolveMaxLifetimeMs`, special-case `rows.length === 0` to throw `InvalidTokenManagementInput`; keep duplicate length (`!== 1`), malformed/wrong-principal/unknown-kind row validation, and query faults throwing `TokenManagementUnavailable`. In `createTokenManagementCoordinator.issue`, preserve both `InvalidTokenManagementLifetime` and `InvalidTokenManagementInput` as fresh fixed errors while still collapsing unrecognized failures to `TokenManagementUnavailable`. Existing built-in and SSO HTTP mappings already map `InvalidTokenManagementInput` to 400 and need no edit.
- Alternatives considered and reason for the choice: Adding a new HTTP error class would require wider boundary and client changes for an existing typed input contract. Returning 404 would conflict with the issue requirement for 400 and the existing invalid-target UI mapping. Accepting an absent target would violate referential authority and lifetime-cap requirements. Conflating zero rows with corrupt state is the bug being fixed.
- Open decisions and dependencies: Part 1 has no open product decision. Owner decisions for Part 2 (self-service plus admin never-expires permission, second confirmation warning, and `lifetime_mode` audit) are recorded in `#1301` comments and remain deferred. Part 2 depends on PR 3A activation merging first and owns migration 023 plus reader/writer/UI updates.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: Updated `contracts/token-management.md`, `contracts/sso-token-management.md`, and `contracts/sso-management-http.md`. `docs/PRD.md`, `docs/acceptance.md`, and `docs/architecture.md` are intentionally untouched to preserve PR 3A disjointness; no ADR needed for this reversible bug fix.

## TDD plan

- First behavior-focused test or contract case and expected red result: Update `test/proxy-token-lifetime-caps.test.ts` for missing owner -> `InvalidTokenManagementInput` while retaining unavailable rows, add built-in HTTP coverage in `test/builtin-management-dashboard-api.test.ts`, and add SSO HTTP coverage in `test/postgres-sso-management-http.test.ts`. Red against `origin/main` `0562d932`: both boundary missing-target cases returned 503 instead of 400, and the internal missing-owner case returned `TokenManagementUnavailable` instead of `InvalidTokenManagementInput` (3 failing, 74 passing focused tests).
- Additional success, denial, failure, and edge cases: Both boundaries cover default/explicit Deny before lookup with persisted denied audit, authorized missing target 400 with zero credentials/events, duplicate/malformed/wrong-principal/unknown-kind/query-fault 503 with zero mint, and valid target 201.
- Smallest implementation expected to make the tests pass: Two surgical edits in `src/gateway/postgres-token-management-service.ts` and `src/gateway/token-management.ts`.
- Refactoring and full-check commands: `node --experimental-strip-types --test test/proxy-token-lifetime-caps.test.ts test/builtin-management-dashboard-api.test.ts test/postgres-sso-management-http.test.ts`, scoped Biome, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`; full `npm run check` is delegated to PR CI in this slice.

## Delivery

- Implementation steps:
  1. Add red regression tests at internal, built-in HTTP, and SSO HTTP boundaries.
  2. Special-case zero target rows as `InvalidTokenManagementInput`.
  3. Preserve `InvalidTokenManagementInput` through `createTokenManagementCoordinator.issue` after authorization/audit.
  4. Update contracts and plan, then run focused and full verification.
- Risks and rollback or recovery: Risk is accidentally mapping duplicate/malformed/query-fault rows to 400 or allowing missing-target handling before Deny/audit. Tests cover both. Rollback reverts only the two source edits and corresponding tests/contracts; zero migration, schema, data, or secret changes, so no cleanup or backfill is needed. Reverting restores the previous 503 behavior for missing targets.
- Verification evidence to include in the pull request: Red: 3 of 77 focused tests failed for expected missing-target 503/`TokenManagementUnavailable` behavior. Green: focused files 77/77 and targeted rerun 8/8; scoped Biome, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `git diff --check` pass. Full `npm run check` is delegated to PR CI per coordinator instruction because local concurrent full runs overloaded the host; PR stays draft with `Part of #1301`; no approvals, merges, live DB/network access, migrations, DDL, or deploys.
