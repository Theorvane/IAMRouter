# v4 Management Console Design, Managed IAM Presets, and Bidirectional Visual/JSON Policy Builder

## Issue and problem

- Issue: `#1175`
- Problem and affected users:
  - Administrators inspecting the live management console (`llm.sanhouse.kr`) see the older cramped boxed-card layout rather than the approved v4 console design (`iamrouter-routing-console-plan-v4.html`) with sticky left sidebar navigation, crisp topbar, unified KPI strip, clean white cards, and green Allow / red Deny pills.
  - IAM administration currently ships only three managed policies (`AdministratorAccess`, `SelfService`, `ReadOnlyAudit`), uses basic comma-separated text inputs for actions/resources in the Visual Rule Builder with no structured Condition editor, offers no one-click policy templates or policy cloning, and uses single-select dropdowns for policy attachment instead of a searchable multi-select policy picker with Allow/Deny composition summaries.
  - The shadcn workspace (`src/management/shadcn/`) only offers a raw JSON editor without a bidirectional Visual Policy Builder, templates/cloning, searchable multi-policy attachment, or the v4 sidebar shell.
- Current behavior and evidence:
  - `src/policy/managed-policies.ts` defines only 3 managed policies and has no action/condition/template catalog module.
  - `src/management/builtin-management-css.ts` and `src/management/builtin-management-dashboard.ts` render the older boxed `.console-rail` + `.dash-card` layout with comma-separated `Action`/`Resource` text inputs and single-item attachment dropdowns.
  - `src/management/shadcn/App.tsx` renders a top horizontal nav bar and `src/management/shadcn/views/IamView.tsx` renders read-only Users/Groups/Roles tables plus a raw JSON textarea.

## Scope and expected behavior

- In scope:
  1. **Pre-built AWS-Style Managed Policy Presets, Templates & Policy Catalog API**:
     - Preserve `AdministratorAccess`, `SelfService`, and `ReadOnlyAudit` in `src/policy/managed-policies.ts` and add `ModelInvokeAll`, `RoutingOperator`, `ProviderKeyManager`, and `UsageAnalyticsViewer` as seeded read-only managed policies.
     - Add `src/policy/policy-catalog.ts` exporting canonical IAMRouter actions grouped by service domain (`Routes & Models`, `Providers & Keys`, `Proxy Tokens`, `IAM & Access`, `Usage & Overview`, `Audit & Logs`), resource presets, all 13 supported fail-closed condition operators from `src/policy/conditions.ts`, known condition keys, and reusable starter templates (`DenyHighCostModels`, `DailyBudgetCap`, `RateLimitGuardrail`, `InputTokenLimit`, `RestrictToCorporateIp`, `BlockUnapprovedProviders`, `JevWithoutPrompt`, `RouteInvokeScoped`).
     - Expose `GET /management/v1/iam/catalog` (authorized with `canReadIam`, registered in `builtin-management-server.ts`, `builtin-management-http.ts`, `builtin-management-operations.ts`, `iam-store.ts`) returning the catalog, templates, and managed policy summaries.
  2. **Faithful v4 Console Craft (Built-in Management Console & Shadcn Workspace)**:
     - Upgrade `src/management/builtin-management-css.ts` and `src/management/builtin-management-dashboard.ts` to the approved v4 full-height sidebar layout (`224px` sticky `#fafbfc` sidebar with Option A SVG icon, grouped navigation with icons, user footer with avatar & sign-out, sticky topbar with route/status/auth pills, responsive mobile drawer/nav, 4-column KPI strip, clean white cards with 1px `#e5e7ed` borders, underline subtabs, crisp tables, and semantic green Allow / red Deny pills) while strictly preserving zero inline styles (strict CSP), safe `textContent` DOM rendering, and all existing login/session DOM IDs.
     - Upgrade `src/management/shadcn/App.tsx`, `src/management/shadcn/styles/globals.css`, and `src/management/shadcn/views/IamView.tsx` to the v4 sidebar shell and full interactive IAM experience while keeping `useState<boolean>(false)` fail-closed admin default and canonical Option A `IamRouterIcon`.
  3. **Bidirectional Visual Policy Builder <-> JSON Editor**:
     - Segmented switch between **Visual Builder** and **JSON Editor** with real-time bidirectional synchronization.
     - Visual Builder: statement cards with green Allow / red Deny segmented pills, Sid input, Duplicate/Remove controls; grouped searchable Action picker with category select-all, clickable chips/checkboxes, and custom wildcard action input; Resource picker with quick chips (`*`, `arn:iamrouter::route/*`, `arn:iamrouter::model/*`, `arn:iamrouter::provider/*`, `arn:iamrouter::user/${iam:username}`, live routes/models when loaded) + custom resource input; structured Condition builder (operator dropdown across all 13 fail-closed operators, key picker, typed value input, Add/Remove row); Quick Rule Blocks bar.
     - JSON Editor: monospace editor preserving textarea focus and cursor position on live input, Format/Prettify button, Copy JSON button, live fail-closed schema validation feedback before saving, and instant sync back to Visual Builder when valid.
     - One-click **Start from template** creation and **Clone to Custom Policy** on any managed or custom policy.
  4. **Modern Multi-Policy Attachment, Composition & v4 Policy Simulator**:
     - Searchable multi-select policy picker on Users, Groups, and Roles detail panels showing Managed vs Custom badges, Allow/Deny statement summaries, instant Attach/Detach actions, and a side-by-side Composed Deny vs Allow summary card.
     - Policy detail view showing attached Users/Groups/Roles (clickable navigation), Clone button, immutable version history with rollback, and a quick **Test in Simulator** button pre-populating an action/resource from the policy.
     - v4 Policy Simulator with one-click scenario presets, 4-step evaluation pipeline (`Principal Status -> Explicit Deny -> Allow -> Implicit Deny`), prominent verdict banner naming the exact deciding statement, and grouped per-policy statement traces.
- Out of scope:
  - Changes to policy evaluation semantics, gateway routing behavior, provider credential custody, or FreeLLMAPI import UI (explicitly excluded).
  - Database schema migrations (existing `migrations/020_iam_management.sql` already supports managed policies, versions, groups, roles, and inline policies).
- User-visible behavior and API or data contract:
  - New read-only endpoint `GET /management/v1/iam/catalog` returns `{ actions, actionCategories, resourcePresets, conditionOperators, conditionKeys, templates, managedPolicies }` for authenticated sessions with `iam:Read` (or `iam:Write`/`iam:Manage`); returns 401 unauthenticated and 403 + durable denial audit for unauthorized principals.
  - Existing `/management/v1/iam/*` endpoints and contracts remain fully backward-compatible; `ensureManagedPoliciesInTx` and `bootstrapFirstOwner` seed all 7 managed policies idempotently via `ON CONFLICT DO NOTHING`.
- Permission, secret, usage, and audit effects:
  - All existing fail-closed policy parser, Condition evaluation, Explicit Deny, delegated `iam:Write` privilege-escalation prevention, last-admin 409 lockout guard, CSRF/same-origin, and durable audit invariants remain unchanged and enforced.
  - `GET /management/v1/iam/catalog` contains only static schema metadata and never exposes secrets, credentials, or principal data.

## Design

- Proposed flow and affected components:
  - `src/policy/managed-policies.ts`: add `ModelInvokeAll`, `RoutingOperator`, `ProviderKeyManager`, `UsageAnalyticsViewer` alongside `AdministratorAccess`, `SelfService`, `ReadOnlyAudit`; validate every document through `parsePolicyDocument`.
  - `src/policy/policy-catalog.ts`: canonical action registry grouped into 6 categories, resource presets, all 13 condition operators, condition keys, and 8 validated starter templates (`DenyHighCostModels`, `DailyBudgetCap`, `RateLimitGuardrail`, `InputTokenLimit`, `RestrictToCorporateIp`, `BlockUnapprovedProviders`, `JevWithoutPrompt`, `RouteInvokeScoped`).
  - `src/management/iam-store.ts`: add `getCatalog(actor, requestId)` enforcing `canReadIam` + durable denial audit, and keep `ensureManagedPoliciesInTx` seeding all `MANAGED_POLICIES`.
  - `src/gateway/builtin-management-server.ts`, `src/gateway/builtin-management-http.ts`, `src/gateway/builtin-management-operations.ts`: register `GET /management/v1/iam/catalog` under route limits and authenticated session dispatch.
  - `src/management/builtin-management-css.ts` & `src/management/builtin-management-dashboard.ts`: v4 visual design system + full interactive `/iam` Visual/JSON Builder, presets/templates/clone, searchable multi-policy picker, Allow/Deny composition card, and v4 Simulator.
  - `src/management/shadcn/App.tsx`, `src/management/shadcn/styles/globals.css`, `src/management/shadcn/views/IamView.tsx`: v4 sidebar shell and full React Visual/JSON Builder, presets/templates/clone, searchable multi-policy attachment, and v4 Simulator.
- Alternatives considered and reason for the choice:
  - *Keeping static metadata only in frontend code without an API*: rejected because exposing `GET /management/v1/iam/catalog` gives both consoles and API integrators a single authoritative registry of valid actions, condition operators, and starter templates while the built-in dashboard retains an embedded fallback for offline/unit DOM harnesses.
  - *Using inline styles or innerHTML for v4 styling*: rejected because `/management` enforces `style-src 'self'` strict CSP and `textContent`-only rendering; all v4 visual fidelity is implemented via CSS classes in `builtin-management-css.ts` and safe DOM creation.
- Open decisions and dependencies:
  - None; all backend tables, APIs, and v4 visual specifications are already approved.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Builds directly on `docs/plans/1172-aws-iam-admin.md` and preserves all invariants in `docs/PRD.md`, `docs/acceptance.md`, and `docs/openrouter-compatibility.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Write `test/iam-policy-catalog-and-ui.test.ts` testing:
    1. All 7 managed policies (`AdministratorAccess`, `SelfService`, `ReadOnlyAudit`, `ModelInvokeAll`, `RoutingOperator`, `ProviderKeyManager`, `UsageAnalyticsViewer`) and all 8 policy templates parse cleanly through fail-closed `parsePolicyDocument`, and `DenyHighCostModels` explicitly denies high-cost models while allowing standard models.
    2. `GET /management/v1/iam/catalog` returns 200 with grouped actions, 13 condition operators, resource presets, and templates for admins, 403 + durable audit for regular users, and 401 unauthenticated.
    3. Built-in dashboard DOM tests covering: Visual <-> JSON bidirectional sync (adding/toggling actions, resources, conditions, and duplicating statements updates JSON; editing valid JSON syncs back to Visual Builder; invalid JSON keeps textarea mounted without focus loss and shows validation error; Format/Prettify formats JSON), one-click Template creation and Managed Policy Cloning, searchable multi-policy attachment picker on Users/Groups/Roles with Allow/Deny summaries, Policy detail attached entities + "Test in Simulator", and v4 4-step Simulator breakdown.
  - Run the test file first to confirm expected red failures before implementation.
- Additional success, denial, failure, and edge cases:
  - Update `test/iam-migration-and-bootstrap.test.ts` to assert all 7 seeded managed policies on first-owner bootstrap.
  - Verify existing tests (`test/iam-management-api.test.ts`, `test/iam-policy-engine.test.ts`, `test/iam-ui-overview-icon.test.ts`, `test/builtin-management-dashboard-ui.test.ts`, `test/builtin-management-workflows-ui.test.ts`) remain green with zero regressions.
  - Verify `IamView.tsx` builds cleanly with TypeScript strict mode (`tsconfig.ui.json`) and Vite/esbuild workspace build.
- Smallest implementation expected to make the tests pass:
  - Step 1: Implement `src/policy/managed-policies.ts`, `src/policy/policy-catalog.ts`, and `GET /management/v1/iam/catalog` wiring.
  - Step 2: Implement v4 CSS and built-in dashboard shell + `/iam` Visual/JSON Builder, searchable picker, presets/clone, and v4 Simulator.
  - Step 3: Upgrade shadcn `App.tsx`, `globals.css`, and `IamView.tsx` to match v4 shell and interactive `/iam` UX.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build`
  - `npm run management:workspace:build`

## Delivery

- Implementation steps:
  1. Open issue `#1175`, branch `feat/1175-v4-iam-policy-builder`, and commit plan.
  2. Write failing tests in `test/iam-policy-catalog-and-ui.test.ts` (red phase).
  3. Implement managed presets, policy catalog, and `GET /management/v1/iam/catalog` endpoint.
  4. Rebuild built-in management console CSS & dashboard to faithful v4 design and interactive `/iam` UX.
  5. Upgrade shadcn workspace shell and `IamView.tsx` to v4 design and full bidirectional Visual/JSON builder & multi-policy UX.
  6. Run `npm run check`, `npm run management:build`, and `npm run management:workspace:build`.
  7. Run headless Chrome desktop (1440x900) & mobile (390x844) visual verification with 0 console errors and capture verification screenshots outside the repo.
  8. Open PR via `sjungwon03` and monitor until all 6/6 CI checks are green.
- Risks and rollback or recovery:
  - Risk: Updating `builtin-management-css.ts` and `builtin-management-dashboard.ts` could break existing DOM selector assertions in `test/builtin-management-dashboard-ui.test.ts`, `test/builtin-management-workflows-ui.test.ts`, or `test/iam-ui-overview-icon.test.ts`. Mitigation: keep all existing `data-view`, `data-iam-tab`, element IDs, ARIA labels, and button text contracts intact and run the full test suite after every milestone.
  - Risk: Strict CSP rejects inline styles or unsafe DOM patterns. Mitigation: zero inline `style` attributes, `textContent`-only DOM construction, and headless Chrome verification against the real CSP-enforcing HTTP server confirming 0 CSP/console errors.
- Verification evidence to include in the pull request:
  - Red/green test output for `test/iam-policy-catalog-and-ui.test.ts` and updated `test/iam-migration-and-bootstrap.test.ts`.
  - Clean `npm run check`, `npm run management:build`, and `npm run management:workspace:build` outputs.
  - Headless Chrome desktop/mobile verification (0 JS/console/CSP errors) and 6/6 GitHub Actions CI green on PR head SHA.
