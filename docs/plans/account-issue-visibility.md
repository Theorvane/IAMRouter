# Account issue visibility on Models and Providers & Keys

- Item: `1885`
- Owner UX request: `2f2bc2e0`
- Branch: `feat/account-issue-visibility`

## Issue and problem

- Problem and affected users: operators who see the Models summary banner counts (attention / not-supported / off and per-reason counts) cannot tell which provider accounts are affected without opening and scanning the full Details list. On Providers & Keys, the same accounts do not show the issue that Models last found, so operators must switch back and forth to connect a key or enabled-state fix with the account row.
- Current behavior and evidence: `paintIssues()` in `src/management/model-router-panel.ts` groups only attention issues by localized title into one meta string and renders Details as flat `title. fix` text. The Providers views in `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/views/ProvidersView.tsx` only show account configuration state and never receive the Models discovery snapshot.

## Scope and expected behavior

- In scope:
  - Models summary banner reason buttons grouped by raw issue `code` from the complete `problems()` list. Each button shows the issue title, count, and the first two distinct `provider · label` account names, disambiguating duplicate display names with the account ID. Overflow is shown as `+N more` with the matching Korean overflow label in `ko.ts`.
  - Clicking a reason button opens Details filtered to that code (`aria-pressed` reflects the active code); `All affected accounts` clears the filter; the filter resets when the code is stale after refresh/recovery.
  - Details rows show the localized reason title as an `mr-chip` badge, separate fix copy, and the account ID.
  - Models emits a sanitized session-scoped snapshot of `{ accountId, code, title }` from `problems()` to the surrounding console. Providers & Keys joins the snapshot against current authorized accounts by ID, renders issue reason pills that intersect the existing search/status-tab filters, shows the exact issue title badge beside each affected account label, and displays `Last checked in Models` and `All issues` with their Korean dictionary entries.
  - Before any Models discovery snapshot exists, Providers & Keys shows `Open Models to check account issues` only when the principal can open Models; it never renders a healthy/clean claim.
- Out of scope:
  - Backend, gateway, routing, storage, discovery, workflow and deployment changes; no automatic discovery from Providers & Keys; no key-rejection inference from `credentialConfigured`.
  - Playground styling or focus-ring changes (PR #1271 files remain untouched).
  - Filtering the Models table or bulk selection from the issue banner; `Retry all` remains global and only for failed discoveries.
- User-visible behavior and API or data contract:
  - No new HTTP requests, no persistent cache, no raw payloads. The snapshot is console-local state only, replaced on Models refresh, and cleared on logout, locale change, permission change, or provider account mutation so it cannot outlive the session or authorization scope.
  - The snapshot entries contain only the authorized account ID, the sanitized reason code and the localized reason title derived through `reasonText`; no host, fix body, raw upstream message or credential material is forwarded.
- Permission, secret, usage, and audit effects: no permission, secret, usage or audit changes. Providers & Keys only joins snapshot entries to accounts already returned to the current session, and cold-start guidance is hidden when Models is not visible to the principal.

## Design

- Proposed flow and affected components:
  - `mountModelRouterPanel` gains an optional `onAccountIssues` callback. In Models mode it publishes `{ accountId, code, title }` from `problems()` after a discovery pass settles, so a loading/partial initial state cannot look like a clean check. One local `activeIssueCode` sits beside `expanded`; `paintIssues` groups all problems by raw code in one `Map`, renders wrapping reason buttons, filters only the Details list, and clears stale codes.
  - `builtin-management-dashboard.ts` owns a session-scoped `accountIssues` snapshot, forwards `onAccountIssues` through `mountSelfService` options (wired in `builtin-management-browser.ts`), resets it on reset/logout, locale change, session permission change and successful provider-account writes, and renders issue pills plus the row badge in Providers & Keys using existing dashboard classes.
  - `shadcn/App.tsx` owns the equivalent React state with stable `useCallback` handlers, clears it on logout, locale change, permission change and account mutation, passes it through `SelfServicePanel.tsx` to the Models panel and into `ProvidersView.tsx` for joined pills, filtering, row badges and cold-start hint.
  - `model-router-panel-css.ts` adds wrapping, min-width-safe, token-based styles for the reason row and pressed state using existing `--tv-*` / deck tokens; inline `tr(en, ko)` supplies all new copy.
  - `i18n/en.ts` and `i18n/ko.ts` add `providers.issueLastChecked`, `providers.issueAllIssues`, and `providers.issueOpenModelsHint` with matching English/Korean copy.
- Alternatives considered and reason for the choice: deriving Providers issues from `credentialConfigured` or starting discovery on Providers was rejected because it would infer failures and add requests outside the Models contract. Persisting snapshots was rejected to keep titles locale-scoped and avoid stale authorization data. Filtering the model table was rejected because the banner describes accounts, not model eligibility.
- Open decisions and dependencies: none required for implementation. The snapshot intentionally has no kind/severity field beyond the sanitized code/title pair.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: presentation-only management UI change; no product/architecture/contract behavior changes.

## TDD plan

- First behavior-focused test or contract case and expected red result: extend `test/model-router-panel.test.ts` around the existing 34-account summary test with same-code multi-account grouping, duplicate labels disambiguated by ID, 6 attention / 2 unsupported / 2 off headline with reason buttons, Korean labels, reason click filtering/reset/recovery, keyboard/read-only behavior, no extra discovery requests and no leaked detail. The new assertions fail before the renderer exists.
- Additional success, denial, failure, and edge cases:
  - `test/providers-list-custom-ux.test.ts`: built-in Providers joins only authorized accounts, filters via issue pills intersected with search/tab filters, resets cleanly on clear and account mutation, shows the exact row badge, cold-start hint gating, and works in Korean.
  - `test/self-service-dashboard.test.ts`: dashboard forwards `onAccountIssues`, stores/replaces snapshot, clears on logout, locale changes, session reopen/permission changes and provider writes.
  - `test/management-shadcn-ui.test.ts`: React App/SelfServicePanel/ProvidersView prop threading, stable callback, clear triggers, issue pill + search/tab intersection and cold-start hint.
  - `test/management-i18n.test.ts` parity checks cover all three new keys.
- Smallest implementation expected to make the tests pass: local reason grouping and filtered Details in the shared panel; sanitized snapshot emission; session-scoped parent state and Providers rendering; token styles and i18n entries.
- Refactoring and full-check commands: `npm run typecheck`, `npm run lint`, focused tests, `npm run management:build`, `npm run management:workspace:build`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and `npm run check`.

## Delivery

- Implementation steps:
  1. Add failing panel, dashboard, Providers and i18n tests and record red evidence.
  2. Implement Models reason grouping/filter/Details chip and CSS.
  3. Implement sanitized session snapshot forwarding and Providers joined filters/row badges in both consoles.
  4. Capture sanitized before/after screenshots across builtin/workspace, en/ko, light/dark, 1440/390 plus active reason filter/reset and Models-to-Providers row evidence under `test/fixtures/account-issues/`.
  5. Record verification in `docs/verification/account-issue-visibility.md` and open the pull request targeting `main`.
- Risks and rollback or recovery: snapshot is console-local and optional; a missing callback leaves Providers cold-start hint behavior intact. Risk is stale/foreign snapshot content, mitigated by joining to current authorized accounts and clearing on session/locale/permission/account mutation. Rollback is reverting the presentation and callback wiring only, with no schema or backend migration.
- Verification evidence to include in the pull request: red/green focused tests, full-check/build output, sanitized screenshot paths and manifest, zero mobile horizontal overflow check, and CI/PR head SHA.
