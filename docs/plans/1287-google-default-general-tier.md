# Issue #1287 / THE-291: Remove default free_tier/1500 RPD cap on Google accounts

## Issue and problem

- Issue: `#1287` / `THE-291`.
- Problem and affected users: Administrators connecting a Google AI Studio account to IAMRouter are silently registered as a `free_tier` account capped at 1,500 RPD with a Pacific-midnight reset. Paid Gemini models are already admitted, discovered, enabled, and routable, so the synthetic free-tier cap blocks production use at attempt 1,501 instead of letting the upstream account's own limits apply.
- Current behavior and evidence: `src/providers/provider-catalog.ts` defines `google` with `category: 'free_tier'`, `billingTier: 'free'`, and `defaultQuota: { unit: 'RPD', limit: 1500, rpm: 15, resetPolicy: 'midnight_pt' }`. `src/management/builtin-management-dashboard.ts` repeats the same fallback entry, and `src/management/shadcn/lib/provider-usage.ts` still marks Google as a free-default palette entry. New accounts inherit those catalog defaults through `resolveQuotaConfiguration`; `overview-summary` classifies them from the stored tier.

## Scope and expected behavior

- In scope:
  - Change the `google` catalog defaults and the matching built-in dashboard fallback catalog to `category: 'standard'`, `billingTier: 'payg'`, and `defaultQuota: null`.
  - Remove Google's hardcoded free-classification fallback in the shadcn provider-usage palette.
  - Update tests that asserted Google's old default and add regressions for Google account creation, Overview classification, runtime quota admission, and paid/unpriced Gemini model sync/enable/route behavior.
  - Add a short PRD, architecture, and acceptance note and this plan.
- Out of scope:
  - No database migration, no SQL `DROP`, no edits to `migrations/001..021`, no changes to strict JSONB schemas, and no automatic migration of stored account rows.
  - No changes to other providers' catalog defaults, discovery policy, Gemini model admission, IAM, secrets, audit, or usage accounting.
  - Existing Google accounts keep their stored tier and cap until an administrator updates them individually; no production action is taken by this change.
- User-visible behavior and API or data contract:
  - Creating a `google` account without `billingTier`, `quotaLimit`, `quotaUnit`, or `quotaResetPolicy` persists `billingTier: 'payg'`, `quotaLimit: null`, `quotaUnit: null`, and `quotaResetPolicy: null`.
  - Creating a `google` account with `billingTier: 'payg'` and no cap persists `payg` and `null` (it is no longer converted to `capped` by catalog defaults).
  - An explicit `quotaLimit` still creates a `capped` account and enforces that cap at admission, including `quotaLimit: 1500`.
  - `GET /management/v1/overview` excludes unlimited `payg` Google accounts from remaining-quota/free-pool totals and reports `isFreeTier: false` for them.
  - Google accounts remain standard selectable providers; Google discovery default-to-all, paid/unpriced Gemini model sync, manual enable, and routing remain unchanged.
- Permission, secret, usage, and audit effects:
  - No change to authentication, IAM, Deny evaluation, audit, usage accounting, or secret custody. Quota admission continues to honor explicit administrator caps.

## Design

- Proposed flow and affected components:
  - `src/providers/provider-catalog.ts`: `google` stored/live catalog entry becomes `standard` / `payg` / `defaultQuota: null`; no change to kind classification, origin, protocol, or auth mechanism.
  - `src/management/builtin-management-dashboard.ts`: matching fallback catalog entry for `google` mirrors those defaults so the console renders Unlimited and no synthetic cap before the API catalog loads.
  - `src/management/shadcn/lib/provider-usage.ts`: Google's palette `isFreeDefault` becomes `false` so the fallback usage summary does not label Google as free by default.
  - Existing account write resolution already handles `payg` with no limit and explicit capped limits, so no production writer logic changes are needed.
- Alternatives considered and reason for the choice:
  - Keeping `google` in `free_tier` while setting only `defaultQuota: null` was rejected because the catalog would still classify Google as free and show free-tier presentation.
  - Migrating stored Google account rows to `payg`/`null` was rejected because the task requires no automatic migration and existing explicitly configured free or capped rows must retain their administrator-chosen policy.
  - Touching Gemini model admission, discovery, or routing code was rejected because the audit showed those paths are already open and the only blocker is account default tier/cap.
- Open decisions and dependencies:
  - Existing stored Google accounts with the historical `free`/1,500 RPD cap remain unchanged; operators must update each account explicitly with `billingTier: 'payg'` and `quotaLimit: null` (or another chosen cap).
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md` (no contract or ADR change required).

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Update `test/free-tier-provider-catalog.test.ts` to assert `google` is `standard`, `payg`, and `defaultQuota === null`; it fails against the old `free_tier`/`free`/1500 entry.
  - Update `test/provider-quota-overview.test.ts` to assert new Google account creation persists `payg`/`null`, explicit `billingTier: 'payg'` remains uncapped, explicit `quotaLimit: 1500` creates a `capped` account, Overview excludes uncapped Google accounts from quotas/free pool and marks provider usage `isFreeTier: false`; fails before catalog/fallback updates.
  - Add a runtime regression in `test/self-service-models.test.ts` that seeds 1,500 prior liabilities, then verifies default and `payg` Google accounts still admit the 1,501st attempt, paid/unpriced Gemini models sync/enable/route, and an explicit 1,500 RPD Google cap still skips the candidate with quota reason and zero upstream contact; fails before the catalog default change.
- Additional success, denial, failure, and edge cases:
  - Round 3: reproduce a missing explicit contributor whose model ID matches an idle free account in both ID orders. Only use an account-matching candidate when the explicit ID is absent. Exercise the SQL limit with 255 and 256 disabled accounts before an enabled account. Read enabled capacity separately from referenced historical tiers under the existing routing permission check.
  - Explicit cap success/denial (1,500 prior attempts allowed for uncapped; explicit 1,500 cap rejected on the next attempt with zero upstream contact).
  - Stored historical accounts are not rewritten.
  - Free-only catalog listing no longer contains Google.
- Smallest implementation expected to make the tests pass:
  - Change the three Google default entries (catalog, dashboard fallback, provider-usage palette) and update/add focused tests, then add the documentation note.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/free-tier-provider-catalog.test.ts test/provider-quota-overview.test.ts test/builtin-management-dashboard-ui.test.ts test/management-shadcn-ui.test.ts test/self-service-models.test.ts`
  - `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run check`

## Delivery

- Implementation steps:
  1. Write this plan and failing focused tests.
  2. Update the Google catalog/fallback defaults and provider-usage classification.
  3. Update docs and verification record.
  4. Run focused and full checks, commit with DCO/Assisted-by trailers on `fix/1287-google-default-general-tier`, push, and open the PR referencing `Fixes #1287` and `THE-291`.
- Risks and rollback or recovery:
  - Existing stored Google accounts keep their old cap until explicitly updated; document the per-account update (`billingTier: 'payg'`, `quotaLimit: null`). Rollback is a code revert; stored account rows are not modified.
  - Removing the Google free default changes free-capacity pool totals in Overview for newly created accounts; existing free accounts still contribute as stored.
- Verification evidence to include in the pull request: red/green focused test outputs, typecheck/lint/planning/full-check results, changed-file summary, exact head SHA, PR URL, CI status, and the stored-account non-migration note.

## Verification record

- Red: `test/free-tier-provider-catalog.test.ts` failed because `google.category` was `free_tier` instead of `standard`; `test/provider-quota-overview.test.ts` failed because `google` still exposed the 1,500 RPD default quota; the new `test/self-service-models.test.ts` case failed because a default Google account persisted `free`/`RPD`/`1500`/`midnight_pt` instead of `payg` with null quota.
- Green (focused): `node --experimental-strip-types --test test/free-tier-provider-catalog.test.ts test/provider-quota-overview.test.ts test/builtin-management-dashboard-ui.test.ts test/management-shadcn-ui.test.ts test/self-service-ranking.test.ts test/self-service-discovery.test.ts` -> 74 tests, 74 pass, 0 fail. The focused Google runtime case passed 1/1.
- Static and document checks: `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, and `git diff --check` passed.
- Full check: `npm run check` -> typecheck, lint, 13,093 tests (13,047 pass, 0 fail, 46 skipped), planning/contract checks, and all six pinned OpenRouter schema checks passed.
- Round 1 review remediation: Overview now classifies each usage row by its contributing account before aggregating provider buckets and labels a combined bucket Free only when all contributing usage is known to be free. The added regression in `test/provider-quota-overview.test.ts` failed red (`free !== payg`) for PAYG `google-b` traffic with an idle legacy `google-z` free/1,500 RPD account, and now passes for both ID orders, mixed free+PAYG traffic, and free-only traffic while retaining the legacy account's 1,500 RPD capacity. The PR head's CI shard 1 failure was diagnosed as an unrelated flake in `test/model-health-runtime.test.ts` (`delayed failure handoff respects the newest soft cooldown observation`, `cancelledByParent` on `audit timeout then 404 at +0ms`); the file passed locally (44 tests, 0 fail).
- Round 2 review remediation: the permitted-account lookup now includes disabled rows so historical usage keeps its exact contributor tier, while disabled accounts are excluded from active quota capacity; unmatched/unknown account identities are non-free and are never assigned to another account of the same kind. Quota counting and tier classification now share one resolved contributing-account identity, so native self-service records with distinct model and account IDs count correctly when `selectedCandidateId` is the model ID and `actualInferenceProviderId` is the account ID. Regression tests failed red (`used 0 !== 1` for distinct free model IDs) and now pass for both ID orders, disabled PAYG history with idle legacy `google-z`/`google-0`, unmatched unknown accounts, distinct free-only and mixed traffic, and excluded disabled free capacity; local focused suites passed (`provider-quota-overview`/`free-tier-provider-catalog`/`overview-window24h` 12/12, full `self-service-models` 201 pass/0 fail/2 skipped, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`).
