# Issue 1284 / THE-283: General-router catalog, Free mode removal, and closed provider admission

## Issue and problem

- Issue: `#1284` / `THE-283` (owner decisions `e25020` and `e25141`).
- Problem and affected users: IAMRouter still exposes per-account Free-plan state from `#1281` and treats every historical provider kind as selectable. Operators can create arbitrary `custom` endpoints or closed providers, and saved `custom`/closed rows remain executable. The product should be a plain general router over the reconciled provider catalog, with Free mode removed and closed providers denied server-side while historical rows stay readable and cleanable.
- Current behavior and evidence: `#1281` added `src/gateway/free-plan-store.ts`, `contracts/sql/self-service-free-plan.sql`, `GET /management/v1/router-models` `freePlan`, and `POST /management/v1/router-models/save` `action:"free-plan"`. `src/providers/provider-catalog.ts` exposes all stored kinds as selectable `PROVIDER_CATALOG`. `builtin-management-provider-accounts.ts`, `postgres-builtin-provider-accounts.ts`, `self-service-models.ts`, and `self-service-runtime.ts` admit `custom` and closed stored kinds or treat non-canonical origins as executable. Both consoles still offer Customer create/Free badge affordances.

## Scope and expected behavior

- In scope:
  - Remove `#1281` Free mode: delete the store and optional SQL contract from active source, remove `freePlan` reads/overrides/action/imports/calls, keep `action:'free-plan'` rejected with `400` and no mutation/readback. No SQL `DROP`, no edits to migrations `001..021`, no changes to strict stored JSONB schemas.
  - Preserve `THE-250` raw-zero/underflow protection, strict `freeEvidence`, and conflicting-duplicate rejection in discovery parsing; remove unused `#1281` `priceClass`/merger/accessor.
  - Separate stored and live catalog metadata. Keep the full stored `PROVIDER_ACCOUNT_KINDS` enum and `getStoredProviderCatalogEntry` for historical display, redaction, disable, and delete. Restrict `PROVIDER_CATALOG` and `getProviderCatalogEntry` to A/A+B general providers plus B-only providers with at least one verified supported catalog pair. Record the 42-provider classification (A 2, A+B 10, B 21, C 8, D 1) as plain reviewed catalog data; no live catalog fetch or customer import is added. Without verified signed-catalog pairs, B-only has no actionable tile and no registration/execution.
  - Close all `custom` and C/D provider kinds for new registration and execution, including existing rows. Allow historical rows to be read, disabled, and user-deleted only. Deny enabling, rotation, origin rebinding, updates, cooldown writes, model registration/rebind/activation/chat opt-in, new ranking, and execution before credentials, DNS, network, reservation, or decryption.
  - Limit B-only model bindings to exact verified provider + upstream ID + supported chat modality + pinned origin/path across manual create/update, all-policy discovery sync, `activate` batch writes, legacy stored rows, and runtime selection. Unverified rows remain stored/visible where appropriate and can be disabled/removed; they cannot be enabled or executed.
  - Keep canonical origin checks for every active provider, including OpenAI-compatible accounts. Keep legacy OpenRouter (`THE-267`) protection unchanged in `destination-policy.ts` and do not broaden it to generic transport kinds. Keep `embedding-configuration.ts` pinned to exact `openai` at `https://api.openai.com`.
  - Update both management consoles (EN/KO): remove custom creation shortcuts, stale fallback entries, and billing-derived Free badges; show historical unavailable rows with Unavailable, disable, and delete actions; keep Providers (account authority), Models (model authority), and Routing (membership/strategy) separated and leave no import/migration menu or Paid/Free toggle.
  - Update `contracts/discovery-policy.md`, `contracts/self-service-models.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`, and related PRD/architecture notes.
- Out of scope:
  - Bundling or fetching the live signed `freellmapi.co` roster; no new transport, no provider-specific protocol work, no FreeLLMAPI migration/import UI, no production schema/deployment change, no approval/merge/deploy.
  - No changes to migrations `001..021`, no SQL `DROP`, no silent deletion or rewriting of stored account/model/router rows, and no new HTTP route.
- User-visible behavior and API or data contract:
  - Authorized old `POST /management/v1/router-models/save` with `action:'free-plan'` returns 400; no router row, audit mutation, or free-plan state is read/written. `GET /management/v1/router-models` returns `{generation,routers}` only.
  - `GET /management/v1/providers/catalog` returns only selectable active entries. With the reviewed catalog empty, this is A/A+B (12 entries); no custom, B-only, C, or D entry is selectable. Historical account rows remain in `GET /management/v1/provider-accounts` with redacted stored metadata.
  - Account writer create rejects closed/custom/B-unverified kinds with 400 and existing audit; existing closed rows accept only `set-enabled:false` and `delete`, rejecting update/rotate/enable/cooldown with 400 and audit. Non-activating model metadata edits for historical rows remain governed by existing retired-row behavior; disabling, unranking (router save removal), and deleting remain available with existing `model_in_router` checks.
  - Runtime and discovery reject closed/custom accounts before credential reads, DNS, network, probe, Playground, direct alias, retry, fallback, reservations, or arena/ranking; B-only unverified candidate bindings are filtered equivalently.
- Permission, secret, usage, and audit effects:
  - Existing session/CSRF/IAM checks, audit tables, and status codes remain. Rejected closed-row writes use existing audit outcomes; no new route or privilege bypass. Secrets are never logged and closed-row rejections occur before credential wrapping/decryption.
  - No free-plan SQL table reads/writes occur; an old optional table present in a database is ignored and left untouched.

## Design

- Proposed flow and affected components:
  - `src/providers/provider-catalog.ts`: keep the complete stored entry table and enum; add plain reviewed free-model catalog data (empty pending signed feed) and classification/helpers; filter active `PROVIDER_CATALOG`/`getProviderCatalogEntry`; retain `getStoredProviderCatalogEntry` over all stored kinds. `self-service-dialect.ts` and `free-tier-openai-compat.ts` continue to derive dialect/adapter support from the live catalog entry, so closed kinds get no fallback dialect or adapter.
  - `src/gateway/builtin-management-provider-accounts.ts` and `postgres-builtin-provider-accounts.ts`: create admission uses live catalog; redaction uses stored metadata; locked existing-row checks reject closed rows before encryption/changes except disable/delete.
  - `src/gateway/self-service-models.ts`: remove Free mode code; `requireAccount` checks live kind and canonical origin for all dialects; B-only exact pair/path checks at model write/activate/sync/chat-opt-in/ranking; runtime `resolve` filters closed/custom/disallowed B-only before listing/selection; existing `fresh()` revalidation keeps retries/fallbacks closed. Both HTTP callers of `synchronizeModels` keep using the same boundary; no route added.
  - `src/gateway/self-service-runtime.ts`: rely on filtered account/model resolution plus explicit filtered account reads in probe/Playground/discovery; no credential/DNS/network/reservation/decryption path for closed rows.
  - `src/management/builtin-management-dashboard.ts`, `src/management/shadcn/views/ProvidersView.tsx`, `src/management/provider-account-helpers.ts`, `src/management/model-router-panel.ts`, `src/management/i18n/{en,ko}.ts`: remove custom/free UI, add unavailable state and disable/delete history actions, keep serialized panel `.toString()`-safe.
  - Parsers: restore pre-`#1281` `model-catalog-response.ts` shape (no `priceClass`) while keeping the per-field rounded-zero protection in `discovery-policy.ts` used by `hasExplicitFreePrice`.
- Alternatives considered and reason for the choice:
  - Broadening `destination-policy.ts` to deny all unknown kinds was rejected because independent approved transports use generic kind values and must remain unaffected.
  - Inferring free membership from billing tier, quotas, model suffix, price 0, pricing tables, or historical fixtures was rejected; only verified reviewed catalog pairs may admit B-only models.
  - Registering new migrations or dropping the optional Free-plan SQL tables was rejected; removing code paths leaves operator-provisioned tables inert and preserves migration history.
  - Rewriting or deleting stored custom/closed rows was rejected; historical rows stay readable and explicitly cleanable.
- Open decisions and dependencies:
  - The signed `freellmapi.co` feed is not available in Git; the reviewed catalog ships with no verified pairs. Sourcing, reviewing, and committing signed catalog entries (recorded revision/date, exact provider/upstream ID/supported modality/pinned origin/path) is the follow-up before any B-only tile or model becomes actionable.
  - Production rollout must inspect stranded `custom`/C accounts and routes and drain old binaries before rollout, because rollback to an older binary can reopen `custom` execution.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/discovery-policy.md`, `contracts/self-service-models.md`, `contracts/retired-provider-destinations.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`, `docs/PRD.md`, `docs/architecture.md`, ADR 0018.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add focused red assertions for `action:'free-plan'` -> 400/no `freePlan`, closed/custom creation/execution rejection, stored-vs-live catalog separation, B-only unverified gating, filtered runtime contact, updated console unavailable UI, and B-only no-tile state. Before implementation these fail because `free-plan` still succeeds/readback exists, `custom` is selectable and executable, and B-only/closed rows appear as active.
- Additional success, denial, failure, and edge cases:
  - Preserve success/denial/failure paths for active providers (including canonical-origin mismatch, rotation, enable/disable, discovery sync, model activate/update/rank, runtime invoke, embeddings pinned openai), legacy disable/delete cleanup, closed-row audit failure rollback, mixed routes excluding closed/unverified candidates, zero forbidden probes/DNS/secret reads, no-profile-without-table and optional-table-present Free-plan absence, and both EN/KO console states.
  - Discovery parser regressions: raw zero vs underflowed positive, unrelated metadata underflow, conflicting duplicate free/paid/unknown, scalar/object explicit free evidence, no `priceClass` leakage.
- Smallest implementation expected to make the tests pass:
  - Catalog classification/filtering and reviewed catalog placeholder, then account/model/runtime gates, remove Free-plan store/action/reads while keeping parser protections, then console/i18n/doc updates.
- Refactoring and full-check commands:
  - Focused suites listed in issue #1284: `node --experimental-strip-types --test test/free-tier-provider-catalog.test.ts test/retired-provider-destinations.test.ts test/retired-provider-settings.test.ts test/discovery-policy.test.ts test/discovery-policy-rollback.test.ts test/self-service-discovery.test.ts test/self-service-models.test.ts test/nonchat-stale-metadata.test.ts test/embedding-vertical.test.ts test/builtin-management-http.test.ts test/provider-quota-overview.test.ts test/providers-list-custom-ux.test.ts test/builtin-management-dashboard-ui.test.ts test/management-shadcn-ui.test.ts test/model-router-panel.test.ts test/management-i18n.test.ts`
  - `npm run typecheck`, `npm run lint`, `npm test`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`.

## Delivery

- Implementation steps:
  1. Write this plan and mark `docs/plans/item-1960-free-plan-toggle.md` superseded; add failing focused tests.
  2. Remove `#1281` store/source/SQL contract/tests while relocating parser and route-absence regressions; restore strict discovery parsing without `priceClass`.
  3. Implement catalog classification/active-vs-stored separation and reviewed free catalog data.
  4. Enforce closed/custom/B-only admission across provider accounts, model writes/sync/ranking, runtime, discovery, probe, Playground, and embeddings boundary.
  5. Update both consoles, i18n, contracts/PRD/architecture/acceptance/compatibility docs.
  6. Run focused and full checks; commit on `feat/1284-general-router-catalog`; push and open PR referencing `Fixes #1284` and `THE-283` with rollout/signed-feed notes; report CI links and exact head SHA.
- Risks and rollback or recovery:
  - `custom`/C execution closes immediately for all existing rows; operators must inspect stranded accounts/routes and drain old binaries before rollout because rolling back to an older binary can restore `custom` execution.
  - B-only providers have no verified pairs in this change, so no B-only tile or model registration/execution is available until the signed catalog is reviewed and committed.
  - Historical rows and optional Free-plan tables are preserved untouched; removing the code leaves old tables inert and no migrations are modified.
- Verification evidence to include in the pull request: red/green focused test outputs, full `npm run check` and compatibility results, changed-file diff against `origin/main`, exact head SHA, PR URL, CI status, and remaining risks/follow-ups.

## Verification record

- Red: the new catalog-separation test failed because `getProviderCatalogEntry('puter')` still returned a selectable entry and `PROVIDER_CATALOG` still contained the unclosed catalog; the old Free-plan action tests also referenced the removed store/readback.
- Green (focused): catalog, discovery/free-evidence, closed-account, retirement, embedding, HTTP route-absence, console UI/i18n, provider quota, and self-service suites passed.
- Full check: `npm run check` -> typecheck, lint, 13,083 tests (13,037 pass, 0 fail, 46 skipped), planning/contract checks, and all six pinned OpenRouter schema checks passed.
- Management build: `npm run management:workspace:build` produced the `sso-workspace-v1` artifact with the updated Providers/Models consoles.
- Round 3 review remediation: replaced the Node 22.15-only `registerHooks` test loader with `node:module` `register` using a `data:` hook for Node 22.14 compatibility (`d6f44ccb2`); surfaced the verified reviewed B-only `basePath` through account eligibility, discovery recommendations/entries, sync registrations, and shared-panel activation/manual payloads while preserving wrong-path and omitted-path `400` rejections. Focused populated-catalog and panel tests passed (`123` tests); touched self-service/discovery/health/retirement/HTTP suites passed (`271` pass, `0` fail, `3` skipped); typecheck, lint, planning/contract checks, and all six pinned compatibility checks passed.
- PR #1285 review 6547180592 P3 follow-up: activating an existing synced B-only definition now rejects an explicit conflicting `basePath` with `400` and no mutation while retaining the saved verified path when `basePath` is omitted; reviewed B-only eligibility filters before the 500-entry cap in both recommendation and sync. Added populated-catalog regressions using the actual synced ID and the 501-entry (500 lexically earlier unverified free-evidence siblings plus one reviewed Kilo pair) case. Focused populated-catalog tests passed (`5` tests); validation results are recorded in the follow-up pull request.
