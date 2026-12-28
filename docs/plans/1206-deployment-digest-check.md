# Tighten `installedMigrationDigest` validation in LXC 125 deployment startup

## Issue and problem

- Issue: `#1206`
- Problem and affected users: Operators or custom trusted bootstrap modules running the LXC 125 combined deployment service (`runLxc125GatewayService` / `startLxc125GatewayDeployment`).
- Current behavior and evidence: `isDeployment` in `src/gateway/lxc125-gateway-deployment.ts` checks only property presence (`'installedMigrationDigest' in gateway`) instead of verifying a valid 64-character lowercase hexadecimal SHA-256 digest string. A misconfigured custom bootstrap returning `{ ...ports, installedMigrationDigest: undefined }` passes `isDeployment`, and direct calls to `startLxc125GatewayDeployment` forward `ports.gateway` without checking `installedMigrationDigest`, which would cause `startPostgresDatabaseOwnedRoutingGateway` to interpret `undefined` as non-installed migration mode (`applyPostgresMigrations`).

## Scope and expected behavior

- In scope:
  - Enforce lowercase 64-hex SHA-256 string validation for `installedMigrationDigest` in `isDeployment` and `startLxc125GatewayDeployment` inside `src/gateway/lxc125-gateway-deployment.ts`, matching `createDatabaseOwnedGatewayPorts` and `startPostgresDatabaseOwnedRoutingGateway`.
  - Add focused TDD regression tests in `test/lxc125-review-regressions.test.ts` covering non-string (`undefined`, `null`, number, boolean, object, array), missing, empty/whitespace, and malformed digest values as well as valid 64-hex installed digests.
- Out of scope:
  - Informational notes from `#1206` (`validateInferenceRole` views/foreign tables inspection, `#1204` `PostgresUnavailable` retry amplification / pool-serialization coverage, and replay audit row assertions in `src/gateway/live-gateway-authorities.ts`).
  - Unrelated files including `src/gateway/self-service-models.ts` and `src/management/**`.
  - Any live deployment or changes to `llm.sanhouse.kr`.
- User-visible behavior and API or data contract: No change for valid 64-hex installed migration digests produced by `createDatabaseOwnedGatewayPorts`. Invalid, empty, or non-string `installedMigrationDigest` values fail closed before opening database connections or starting listeners.
- Permission, secret, usage, and audit effects: Fails closed before database acquisition or migration execution; prevents accidental fallback to non-installed DDL mode. No secret handling, IAM policy, or audit schema changes.

## Design

- Proposed flow and affected components:
  - Extract a module-local `installedMigrationDigestPattern` (`/^[a-f0-9]{64}$/u`) and `isInstalledMigrationDigest(value: unknown): value is string` guard in `src/gateway/lxc125-gateway-deployment.ts`.
  - Reuse the pattern in `configSchema` (`createDatabaseOwnedGatewayPorts`), enforce `isInstalledMigrationDigest(gateway.installedMigrationDigest)` in `isDeployment`, and capture + validate `installedMigrationDigest` once in `startLxc125GatewayDeployment` before calling `startPostgresDatabaseOwnedRoutingGateway`.
- Alternatives considered and reason for the choice:
  - Checking only `typeof value === 'string' && value.trim().length > 0` would still allow malformed strings past `isDeployment` until `startPostgresDatabaseOwnedRoutingGateway` rejects them. Enforcing the exact lowercase 64-hex regex `/^[a-f0-9]{64}$/u` matches `configSchema` and `startPostgresDatabaseOwnedRoutingGateway` and fails closed at the earliest boundary.
- Open decisions and dependencies: None. Informational notes from `#1206` remain deferred out of scope.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/lxc125-gateway-deployment.md` already specifies `installedMigrationDigest` as a SHA-256 bundle digest for installed-only startup; no contract rewrite is required.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add regression tests in `test/lxc125-review-regressions.test.ts` asserting `runLxc125GatewayService` (`isDeployment`) and direct `startLxc125GatewayDeployment` reject non-string (`undefined`, `null`, number, boolean, object, array), missing, empty/whitespace, and malformed `installedMigrationDigest` values before startup or database contact, while accepting valid 64-hex digests.
  - Expected RED result: tests fail because `isDeployment` accepts `{ ...ports, installedMigrationDigest: undefined }` (and other non-string/empty/malformed values) and invokes `start`, and direct `startLxc125GatewayDeployment` does not reject `undefined` before contacting the database.
- Additional success, denial, failure, and edge cases:
  - Missing property (`installedMigrationDigest` omitted), whitespace-padded valid digest, 63/65-char hex, uppercase hex, non-hex characters, object with `toString`, and valid 64-hex acceptance on both service and direct startup paths.
- Smallest implementation expected to make the tests pass:
  - Add `installedMigrationDigestPattern` + `isInstalledMigrationDigest` in `src/gateway/lxc125-gateway-deployment.ts` and enforce it in `isDeployment` and `startLxc125GatewayDeployment`.
- Refactoring and full-check commands:
  - Focused tests: `node --experimental-strip-types --test test/lxc125-review-regressions.test.ts test/lxc125-gateway-deployment.test.ts test/lxc125-empty-registry.test.ts`
  - Full checks: `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `npm run check`.

## Delivery

- Implementation steps:
  1. Write this plan (`docs/plans/1206-deployment-digest-check.md`).
  2. Add RED regression tests in `test/lxc125-review-regressions.test.ts` and observe expected failures.
  3. Implement the guard in `src/gateway/lxc125-gateway-deployment.ts` and confirm GREEN.
  4. Run all focused tests and repository checks (`npm run check`).
  5. Commit with DCO sign-off and open a non-draft PR linking `#1206`.
- Risks and rollback or recovery:
  - Low risk: `createDatabaseOwnedGatewayPorts` and `startPostgresDatabaseOwnedRoutingGateway` already enforce `/^[a-f0-9]{64}$/u`. Only misconfigured custom bootstraps passing non-64-hex or non-string digests are newly rejected at `isDeployment` / `startLxc125GatewayDeployment`. Rollback is a single-commit revert.
- Verification evidence to include in the pull request:
  - Exact RED failure output, GREEN focused test results, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `npm run check`, and observed CI status.
