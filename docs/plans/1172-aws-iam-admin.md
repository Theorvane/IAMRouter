# AWS IAM-Style Access Administration, Policy Simulator, Overview Quota/Stats, and Icon

## Issue and problem

- Issue: `#1172`
- Problem and affected users:
  - Platform administrators cannot create or modify IAM principals, groups, assumable roles, or reusable JSON policies from the management console or API without direct SQL access.
  - The current identity snapshot parser (`src/identity/postgres-snapshots.ts`) silently ignores unknown keys on statements, which would silently drop `Condition` blocks and turn conditional Allow rules into unconditional Allow rules.
  - The initial owner account enrolled via `bootstrapFirstOwner` receives no attached permissions, leaving a newly installed console unable to administer IAM or routing.
  - The internal policy simulator (`src/policy/postgres-policy-simulator.ts`) is not wired to an HTTP API or console view and does not report which policy/statement decided the outcome.
  - The Overview screen does not yet display aggregated Total Available Limit & Usage for administrators or rich personal usage/latency/model/quota statistics for regular users, and the console still uses a placeholder mark instead of the selected IAMRouter Option A icon.
- Current behavior and evidence:
  - `src/identity/postgres-snapshots.ts` parses only `{ effect, actions, resources }` and discards any unknown keys.
  - `src/policy/evaluate.ts` evaluates only `effect`, `actions`, and `resources` without `Condition`, variable interpolation, or matching statement provenance.
  - `migrations/004_iam_snapshots.sql` models `iam_roles` as permanent principal collections without groups, policy versions, inline policies, trust policies, or role sessions.
  - `src/identity/postgres-builtin-management.ts` (`bootstrapFirstOwner`) inserts only `iam_principals` and `management_credentials`.
  - `src/gateway/token-management.ts` requires `iam:Manage` even for a regular user managing their own proxy tokens.

## Scope and expected behavior

- In scope:
  1. **Security Prerequisite — Fail-Closed Policy Parser & Evaluator Upgrade**:
     - Introduce a canonical fail-closed JSON policy document module (`src/policy/policy-document.ts`) supporting both AWS-style JSON documents (`{ Version, Id?, Statement: [{ Sid?, Effect, Action, Resource, Condition? }] }`) and legacy statement arrays (`{ effect, actions, resources, sid?, condition? }`) while rejecting ANY unknown policy, statement, or condition key.
     - Upgrade `src/policy/evaluate.ts` and `src/policy/evaluate-attachments.ts` to evaluate `Condition` blocks (numeric: `NumericEquals`, `NumericNotEquals`, `NumericLessThan`, `NumericLessThanEquals`, `NumericGreaterThan`, `NumericGreaterThanEquals`; string: `StringEquals`, `StringNotEquals`, `StringLike`, `StringNotLike`; boolean: `Bool`; IP/CIDR: `IpAddress`, `NotIpAddress`), support `${iam:username}` variable interpolation, enforce `inactive -> Explicit Deny -> Allow -> Implicit Deny`, and return exact deciding statement and per-statement evaluation breakdown.
     - Unknown/missing condition context values fail closed: they prevent an `Allow` statement from matching and trigger a `Deny` statement (so missing telemetry cannot bypass a Deny guardrail).
     - Upgrade `src/identity/postgres-snapshots.ts` to fail closed on any unknown policy/statement/condition field and to load direct, group, legacy-role, and inline policies in one consistent SQL snapshot.
  2. **AWS IAM Data Model & Migration (`migrations/020_iam_management.sql`)**:
     - Add `iam_groups`, `iam_group_members`, `iam_group_policies`, `iam_policy_versions`, `iam_inline_policies`, `iam_role_sessions`, and `iam_management_audit`.
     - Extend `iam_policies` with `kind` (`managed` | `custom`), `description`, and `default_version`.
     - Extend `iam_roles` with `description`, `trust_policy`, and `max_session_seconds`.
     - Migrate existing `iam_roles`, `iam_principal_roles`, and `iam_role_policies` rows into `iam_groups`, `iam_group_members`, and `iam_group_policies` while keeping legacy role tables readable for backward-compatible tests/snapshots.
     - Seed managed policies (`AdministratorAccess`, `SelfService`, `ReadOnlyAudit`) and update `bootstrapFirstOwner` to attach `AdministratorAccess` (and `admins` group) atomically in the same transaction.
  3. **Management Backend APIs**:
     - Full CRUD & attachment endpoints under `/management/v1/iam/*`:
       - `GET /management/v1/iam/users`, `POST /management/v1/iam/users/write`
       - `GET /management/v1/iam/groups`, `POST /management/v1/iam/groups/write`
       - `GET /management/v1/iam/roles`, `POST /management/v1/iam/roles/write`, `POST /management/v1/iam/roles/assume`
       - `GET /management/v1/iam/policies`, `POST /management/v1/iam/policies/write` (create policy, create immutable version, set default version, dry-run impact preview)
       - `POST /management/v1/iam/simulate` (Policy Simulator returning `Allow` / `Explicit Deny` / `Implicit Deny` / `Inactive`, deciding policy/statement, and full per-statement breakdown)
     - Last-administrator lockout protection returning HTTP 409 whenever a mutation would leave zero active human administrators.
     - Durable PostgreSQL audit logging (`iam_management_audit` + `management_auth_audit`) on every IAM mutation, simulation, role assumption, and denial in the same transaction for mutations.
     - Support `token:ManageSelf` on `principal:<actorId>` and `arn:iamrouter::user/${iam:username}` in `src/gateway/token-management.ts` plus self-scoped token listing (`GET /management/v1/proxy-tokens`).
     - Expose `GET /management/v1/overview` returning:
       - Admin scope (`usage:ReadAll`): global aggregate KPIs (requests, success/error rate, avg/P95 latency, prompt/completion/total tokens, estimated vs billed cost), Total Available Limit & Usage across configured reservation principals (total request limit vs admitted, total budget vs exposure, remaining capacity, utilization %, explicit distinction between measured usage, configured limits, and unlimited/unconfigured), top models/routes, and recent activity.
       - Regular User scope (`usage:ReadSelf` without `usage:ReadAll`): strictly scoped to the signed-in principal's own usage, latency, tokens, personal allocated quota/limit & remaining capacity, top models/routes, and recent activity, never leaking other principals, provider account names, or upstream secrets.
  4. **Management Console UI (`/iam`, Overview, Option A Icon)**:
     - Canonical Option A SVG icon at `assets/iamrouter-icon.svg`, served at `/favicon.svg` and wired as favicon, login emblem, and console header/sidebar icon in both the built-in management console and the shadcn console.
     - Admin `/iam` section with Users, Groups, Roles, Composable JSON Policies (Visual Rule Builder <-> live-validated JSON editor, multi-policy attach/detach, versions, impact preview), and interactive Policy Simulator.
     - Regular User view hides `/iam` and admin-only sections while showing personal Overview statistics (KPIs, quota/limit bar, top models/routes, recent activity) and self-service API keys.
     - No FreeLLMAPI import UI.
- Out of scope:
  - Multitenancy, cross-account AWS STS federation, provider-specific inference activation (remains governed by ADR 0013), and FreeLLMAPI import UI.
- User-visible behavior and API or data contract:
  - `GET /management/auth/session` includes `capabilities.iam`, `capabilities.iamWrites`, `capabilities.overview`, and `permissions` flags derived from fresh server-side IAM evaluation.
  - All new `/management/v1/iam/*`, `/management/v1/overview`, and `/management/v1/proxy-tokens` endpoints require authenticated same-origin management session, exact headers, and CSRF token on POST mutations.
  - Built-in `/management` and shadcn console reflect permissions dynamically, hiding `/iam` for non-admin principals while enforcing server-side 403 on direct calls.
- Permission, secret, usage, and audit effects:
  - Deny by default; Explicit Deny always overrides Allow even for administrators.
  - No secrets, passwords, or raw tokens ever appear in logs, audit events, simulation outputs, or Overview payloads.
  - Every IAM write and denial writes a durable audit row; failed durable audit aborts the transaction.

## Design

- Proposed flow and affected components:
  - `src/policy/policy-document.ts`: strict schema validation, canonical JSON policy normalization, visual-builder statement helpers, and condition operator validation.
  - `src/policy/evaluate.ts` & `src/policy/evaluate-attachments.ts`: condition evaluation, `${iam:username}` substitution, group/inline/role attachment resolution, detailed evaluation traces.
  - `src/identity/postgres-snapshots.ts`: single-SQL snapshot loading direct, group, legacy-role, and inline policies with fail-closed parsing.
  - `src/policy/postgres-policy-simulator.ts`: enhanced simulator supporting optional condition context, role principals (`role:<id>`), trust policy evaluation for `iam:AssumeRole`, and full statement breakdown.
  - `migrations/020_iam_management.sql` & `src/storage/postgres-migration-sources.ts`: schema upgrade, legacy role -> group migration, managed policy seeds.
  - `src/identity/postgres-builtin-management.ts`: atomic attachment of `AdministratorAccess` during `bootstrapFirstOwner`.
  - `src/management/iam-store.ts`: transactional PostgreSQL IAM store with CRUD, versioned JSON policies, inline policies, role assumption, last-admin guard, impact preview, and durable audit writes.
  - `src/management/overview-summary.ts`: strictly scoped SQL aggregation for Admin global vs User personal KPIs, latency percentiles, top models, and quota/limit utilization.
  - `src/gateway/builtin-management-server.ts`, `builtin-management-http.ts`, `builtin-management-operations.ts`, `builtin-management-runtime.ts`, `token-management.ts`: route limits, CSRF/session enforcement, IAM/Simulator/Overview/self-token wiring.
  - `assets/iamrouter-icon.svg`, `src/management/builtin-management-browser.ts`, `builtin-management-css.ts`, `builtin-management-dashboard.ts`, and `src/management/shadcn/*`: Option A icon, `/iam` UI, Overview Total Available Limit & Usage + Regular User personal stats.
- Alternatives considered and reason for the choice:
  - *Dropping `iam_principal_roles` / `iam_role_policies` immediately*: rejected because existing gateway and SSO tests exercise those tables directly; migrating their rows to `iam_groups` while retaining read compatibility preserves every existing integration test while enabling AWS-style assumable roles.
  - *Storing unvalidated JSON and ignoring unknown keys*: rejected because it creates a privilege-escalation hazard whenever a policy uses `Condition` or a typoed field; fail-closed validation runs at both write time and read/evaluation time.
- Open decisions and dependencies:
  - Full removal of legacy action aliases (`llm:InvokeModel`, `iam:Manage`) is deferred to a later cleanup once all gateway callers migrate; both legacy and canonical AWS-style action/resource formats are evaluated consistently.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Updates `CONTEXT.md` with Group, Inline policy, Managed policy, Policy version, and Assumable role definitions.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Write unit tests in `test/iam-policy-engine.test.ts` verifying:
    1. Unknown fields on policy documents, statements, or conditions are rejected fail-closed.
    2. Numeric, String, Bool, and IP/CIDR `Condition` operators evaluate accurately, and missing context values deny Allow and match Deny.
    3. Explicit Deny overrides Allow across direct, group, inline, and role attachments and returns the exact deciding statement trace.
    4. `${iam:username}` variable substitution scopes resources to the active principal only.
  - Confirm tests fail before upgrading `src/policy/` and `src/identity/postgres-snapshots.ts`.
- Additional success, denial, failure, and edge cases:
  - Migration 020 upgrade test from populated 001..019 storage verifying `iam_roles` -> `iam_groups` migration and managed policy seeding.
  - `bootstrapFirstOwner` test verifying initial administrator receives `AdministratorAccess` and passes `iam:Write` / `iam:Read` / `*` checks immediately.
  - IAM HTTP API tests covering Users, Groups, Roles, Policies (versioning, set-default, dry-run impact), Policy Simulator, AssumeRole (trust policy allow/deny, expiry), last-admin 409 guard, CSRF/auth/403 enforcement, and durable audit rollback on `synchronous_commit=off`.
  - Overview API & UI tests verifying Admin global aggregate limit/usage vs Regular User strictly personal KPIs, latency, top models, and quota bar with zero cross-user leakage.
  - Icon asset & UI tests verifying `assets/iamrouter-icon.svg`, favicon serving, login/header emblem, `/iam` admin visibility, and `/iam` hidden from regular users.
- Smallest implementation expected to make the tests pass:
  - Implement in strict dependency order: Policy parser/evaluator -> Migration 020 & bootstrap -> IAM store & Overview summary -> HTTP routes & token self-service -> Icon & UI.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build`
  - `npm run management:workspace:build`

## Delivery

- Implementation steps:
  1. Open issue `#1172`, create `feat/1172-aws-iam-admin` branch, record plan.
  2. Implement fail-closed policy parser, condition evaluator, trace reporting, and snapshot hardening (TDD).
  3. Add migration `020_iam_management.sql`, update migration manifest/tests, seed managed policies, and wire `bootstrapFirstOwner` admin attachment (TDD).
  4. Implement `src/management/iam-store.ts`, `src/management/overview-summary.ts`, enhanced `postgres-policy-simulator.ts`, `token:ManageSelf`, and HTTP wiring (TDD).
  5. Create `assets/iamrouter-icon.svg` and wire icon, `/iam` console, and Overview quota/personal stats into built-in management console and shadcn console (TDD).
  6. Run full `npm run check` and management builds, verify zero regressions, push PR, and verify all CI checks green.
- Risks and rollback or recovery:
  - Risk: Migration `020` affects pinned-019 tests. Mitigation: `management-019-preflight.ts` remains pinned to the 001..019 slice, and tests asserting latest migration version are updated cleanly to `020`.
  - Risk: Locking out the last administrator via IAM writes. Mitigation: atomic transaction check rejects any mutation leaving zero active human principals with `iam:Write` (HTTP 409).
  - Risk: Overview endpoint leaking other users' metrics to regular users. Mitigation: server derives scope exclusively from `usage:ReadAll` vs `usage:ReadSelf` evaluation on the authenticated session principal and filters SQL by `principal_id = $1` for regular users.
- Verification evidence to include in the pull request:
  - Red/green test output for new policy engine, migration 020, IAM API/simulator, Overview API, and UI/icon test suites.
  - Full `npm run check`, `npm run management:build`, `npm run management:workspace:build`, and shadcn asset build results.
  - All 6/6 GitHub Actions CI checks green on the PR head SHA.
