# Item 1960: Global and per-account Free-plan storage foundation

> **Superseded by [`1284-general-router-catalog.md`](1284-general-router-catalog.md) / THE-283 (owner decisions `e25020` and `e25141`).** The Free-plan preference store, optional SQL contract, `freePlan` readback, `action:"free-plan"` save path, and the PR 2 `includeFreePlan`/management UI work described below (including Round 2 Finding 5 / `includeFreePlan`) are retired. The optional SQL tables are not dropped or edited by migrations; the code ignores them and rejects `action:"free-plan"` with `400` without mutation. Historical rows and non-Free catalog/model behavior remain governed by issue #1284. The parser protections from this plan that remain in force are `THE-250` raw-zero/underflow handling, strict `freeEvidence`, and conflicting-duplicate rejection; the unused `priceClass` classification/merger/accessor is removed.

## Issue and problem

- Issue: item `1960`, owner `e24815`; Track 2 PR 1 on base `6b081bf583f34c6451f4dd4a731fff8922d52837`.
- Problem and affected users: operators need an explicit, auditable global default and per-account override for Free-plan eligibility, backed by observed model price evidence, before later runtime and UI enforcement. Today there is no product-level storage contract, management readback, or save path for those controls, so a UI or runtime cannot safely consume them.
- Current behavior and evidence: `/management/v1/router-models` returns only `generation` and `routers`; router saves accept only `{expectedGeneration,routers}`; model catalogue parsing exposes only `freeEvidence` and does not normalize explicit `paid` evidence or resolve duplicate paid conflicts. Existing provider-account `billing_tier` values are `'free'`, `'account'`, `'payg'`, and `'capped'`, and the current grant template (`contracts/sql/self-service-model-grants.sql:9-12`) grants account metadata columns without `billing_tier`.

## Scope and expected behavior

- In scope:
  1. Add the optional, unregistered SQL contract `contracts/sql/self-service-free-plan.sql` with a seeded singleton state row `(1,false,0,0)`, per-account overrides with cascading account FK, and observed model price rows keyed by `(account_id, upstream_model_id)`, plus least-privilege runtime/reader/management writer grant documentation including the `billing_tier` grant gap.
  2. Add `src/gateway/free-plan-store.ts` with pure effective-resolution and eligibility helpers, fail-closed state probing (`ready`, `unprovisioned`, `select-only`, `unavailable`), CAS saves for the global default and per-account overrides (`enabled:null` deletes the override), atomic revision bumps and audit callbacks, and duplicate-resolving price persistence.
  3. Extend `src/providers/model-catalog-response.ts` to expose normalized `priceClass` (`free`, `paid`, `unknown`) before discovery filtering, with explicit paid/nonzero evidence winning duplicate conflicts and absent price remaining `unknown` (never inferred from model names).
  4. Add `freePlan: {status,revision,defaultOn,overrides:[{accountId,enabled}]}` to `GET /management/v1/router-models` and a strict `action:"free-plan"` branch inside `saveRouters` before normal router parsing, reusing existing CSRF and Write/Publish authorization. Mixed/extra/invalid fields return 400, stale CAS returns 409, and unprovisioned/select-only/unavailable saves return 503. Free-plan saves never modify router rows and return fresh `freePlan` readback.
  5. Add PGlite/synthetic tests in `test/free-plan.test.ts` and this plan.
- Out of scope:
  - No changes to `src/gateway/self-service-runtime.ts`, `src/gateway/builtin-management-http.ts`, `src/routing/*`, `src/management/*`, `contracts/self-service-models.md`, `docs/acceptance.md`, or `test/self-service-models.test.ts`; zero file overlap with active Track 1 item 1957.
  - No runtime filtering or UI toggle yet; PR 2 adds runtime enforcement and UI after Track 1 merges.
  - No migration 001..021 edits, no secrets, no live paid provider calls, no production schema application.
- User-visible behavior and API or data contract:
  - `GET /management/v1/router-models` keeps existing `generation` and `routers` fields unchanged and adds a top-level `freePlan` snapshot. On a database without the optional tables, the snapshot is `{status:"unprovisioned",revision:0,defaultOn:false,overrides:[]}`.
  - `POST /management/v1/router-models/save` accepts either `{action:"free-plan",expectedRevision,defaultOn:boolean}` or `{action:"free-plan",expectedRevision,accountId,enabled:boolean|null}` (strict XOR); it returns `{freePlan}` with the fresh snapshot and never rewrites router configuration or generation.
  - Eligibility truth table: account tiers `free` and `account` are allowed; `payg` and `capped` are excluded even when a quota is configured; missing/corrupt tiers are `unavailable`. Model price classes `free` and `unknown` (including absent historical rows) are allowed for eligible accounts; explicit `paid` is excluded. Model names or liability ceilings never imply free status.
  - Price capture: absent price evidence is `unknown`; explicitly zero pricing is `free`; any explicit paid/nonzero pricing component is `paid`, including underflowed nonzero JSON numbers; duplicate conflicts resolve `paid` over `unknown` over `free`.
- Permission, secret, usage, and audit effects:
  - Reads use existing `GET /management/v1/router-models` read authorization; saves reuse existing router-save CSRF, Write and Publish authorization. No new endpoints or authorization bypasses are added.
  - Free-plan saves append transactionally durable `self_service_management_audit` rows (`free-plan:global` or `free-plan:override` with account resource ID); failed audit rolls back the revision bump. No prompts, responses, credentials, or secrets are stored or logged.
  - New tables are outside migrations and revoke PUBLIC access; runtime/reader are SELECT-only, management writer has scoped DML plus existing audit grants. The grant comments explicitly document the `billing_tier` column SELECT gap.

## Design

- Proposed flow and affected components:
  - `contracts/sql/self-service-free-plan.sql`: optional reference DDL applied by operators, matching existing cascading provider-account FK types. It remains unregistered so migration checksums are unchanged.
  - `src/gateway/free-plan-store.ts`: probes `to_regclass`, catalog schema/columns/FKs/RLS/privileges to classify storage state; reads the singleton and overrides; saves under `SELECT ... FOR UPDATE` on the singleton row with strict revision CAS and atomic audit callback; persists deduplicated observed price rows with paid-wins conflict handling and conservative paid retention across later weaker observations.
  - `src/providers/model-catalog-response.ts`: pure `classifyModelPriceClass` runs during `parseModelCatalog` before discovery filtering; duplicate entries merge price classes before `selectDiscoveryCandidates`. `priceClass` is enumerable for `free`/`paid` and readable but non-enumerable for `unknown`, preserving existing discovery JSON and deep-equality compatibility while exposing the normalized value.
  - `src/gateway/self-service-models.ts`: `listRouters` includes `freePlan` for the management GET path; internal router transactions pass `includeFreePlan=false`. `saveRouters` dispatches the strict free-plan union before normal router parsing and maps store errors to 400/404/409/503.
- Alternatives considered and reason for the choice:
  - Registering new runtime migrations was rejected to preserve the existing 001..021 history digest and rollback safety; the optional side store matches discovery policy, metadata, embeddings, and model-health precedents.
  - Reusing `billingTier` as the global/per-account toggle was rejected; explicit state and overrides require their own revisioned CAS store and audit.
  - Treating unknown/missing price or model-name suffixes as free was rejected; only explicit provider evidence may classify free/paid, and corrupt or missing account tiers fail closed.
  - Rewriting router state as a side effect of toggling Free plan was rejected; saves are isolated from `self_service_router_configuration`.
- Open decisions and dependencies:
  - Runtime filtering/execution enforcement and management UI controls are deferred to PR 2 after Track 1 merges.
  - Operator provisioning of the optional SQL contract and grants (including adding `billing_tier` to existing account SELECT grants) is an operational prerequisite before saves can succeed in production.
  - Actual account-tier reads/resolution in runtime are deferred to PR 2; PR 1 provides the pure eligibility helpers and fail-closed contract.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/self-service-models.md` (unchanged in this disjoint PR; PR 2 updates contract/acceptance with UI/runtime), `contracts/sql/self-service-model-grants.sql` (referenced for `billing_tier` gap), `docs/plans/1239-discovery-policy.md`, `docs/plans/1233-metadata-isolation.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/free-plan.test.ts` first covering legacy unprovisioned read/save rejection and missing `freePlan`/`action:"free-plan"` support; run it before implementation and record failures showing `readFreePlan`/store module absence, missing GET `freePlan`, and normal router parsing rejecting the action.
- Additional success, denial, failure, and edge cases:
  - Provisioned DB global ON/OFF, override true/false/null(delete), effective resolution, stale CAS 409, strict XOR/extra/invalid 400, missing/corrupt account tiers fail closed, SELECT-only role reads with `status:"select-only"` and rejects saves cleanly, corrupt/unreadable schema returns `unavailable` and saves return 503.
  - Price classification for zero/free, missing/unknown, explicit paid component, underflowed nonzero hidden rounding, name-suffix non-inference, duplicate paid-wins both directions, and persisted batch duplicate paid-wins.
  - Eligibility truth table across `free`/`account`/`payg`/`capped`/undefined/corrupt tiers and `free`/`unknown`/absent/`paid`/corrupt price classes.
  - Authenticated loopback management GET exposes `freePlan` without breaking existing `generation`/`routers`, and POST free-plan save returns fresh readback while router generation/routers remain byte-for-byte unchanged and audit rows are written.
- Smallest implementation expected to make the tests pass:
  - SQL contract, pure/normalized price classification plus duplicate merge, store probe/read/CAS-save/persist functions, then minimal `listRouters`/`saveRouters` dispatch using existing auth and audit plumbing.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/free-plan.test.ts test/discovery-policy.test.ts test/provider-quota-overview.test.ts test/self-service-models.test.ts test/builtin-management-http.test.ts`
  - `npx biome check` on changed TS files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and changed-file verification against `origin/main`.

## Delivery

- Implementation steps:
  1. Write this plan and the initial failing `test/free-plan.test.ts` cases.
  2. Add the optional SQL contract and normalized catalogue price capture.
  3. Add the free-plan store with state probing, eligibility helpers, CAS saves, audit hook, and price persistence.
  4. Integrate GET snapshot and strict save action without touching routers or out-of-scope files.
  5. Run targeted/full verification, commit with required trailers, push non-force, and open a non-draft English PR referencing item `1960` and owner `e24815`.
- Risks and rollback or recovery:
  - Until the optional tables are provisioned, reads report `unprovisioned` with controls disabled and all saves fail closed with 503; no existing router or model behavior changes.
  - Corrupt or incompatible tables report `unavailable` and saves fail 503; operators repair or drop the optional tables to recover, with no migration-history impact.
  - Runtime enforcement is intentionally absent until PR 2, so toggles are inert for routing until then; this is deliberate and documented for reviewers.
- Verification evidence to include in the pull request: red/green test output, targeted and full check results, changed-file list including the Round 2 parser exception, head SHA, PR URL, and remaining risks (PR 2 runtime/UI pending, production SQL provisioning/grants pending).

## Round 2 review follow-up (6542392565)

- Test signed numeric overflow in scalar and component prices and both duplicate orders. Classify overflow as paid through a shared price classifier.
- Test zero prices with unrelated underflowing metadata and underflowing prices with zero metadata. The catalogue receives parsed objects without raw tokens, so the one additional file, `src/providers/discovery-policy.ts`, must retain rounded field names during JSON parsing. Keep existing discovery filtering semantics.
- Recreate each required primary key as deferrable and test matching deferrable unique constraints alongside immediate primary keys. Require immediate conflict targets before reporting readiness. Expect unavailable reads and HTTP 503 on saves.

## Round 1 review follow-up (6542265458)

- Price classification (`src/providers/model-catalog-response.ts`): now preserves hidden rounded-nonzero markers on their owning object (for example scalar `"price":1e-400` and `"pricing":{"prompt":1e-400,"currency":"USD"}` both classify `paid`), accepts explicit all-zero input/output pricing as `free`, ignores price metadata such as `currency`, and merges duplicate paid-then-free and free-then-paid conflicts as `paid`. Tests cover each returned finding plus subnormal decimal strings.
- Consistent state read (`src/gateway/free-plan-store.ts`): singleton state and overrides are loaded in one statement (`jsonb_agg`) so revision and overrides come from one MVCC snapshot. Tests simulate a concurrent override commit between the former two statements and verify the snapshot stays consistent.
- Required keys (`src/gateway/free-plan-store.ts`): storage probing now verifies the singleton `id` primary key, override `account_id` primary key, and model-price `(account_id, upstream_model_id)` primary key before reporting `ready`; missing keys report `unavailable` and reject saves with 503. Tests drop each key individually.
- Persistence count (`src/gateway/free-plan-store.ts`): `persistModelPrices` counts rows returned by `RETURNING`, so a paid-protection skip reports `persisted: 0` while retaining the original paid observation. Test covers paid at t=1 followed by free at t=2.
- Deferred call-site restriction (`src/gateway/self-service-models.ts`): the management GET call site lives in `src/gateway/builtin-management-http.ts`, which is outside this PR's strict 6-file scope and is actively edited by Track 1 item 1957. Per coordinator direction, this PR keeps the default freePlan loading behavior and adds no call-stack or wrapper hack. PR 2, immediately after Track 1 merges, will change `listRouters` to default `includeFreePlan: false` for runtime reads and pass `includeFreePlan: true` explicitly only from the management GET `/management/v1/router-models` handler, coordinated with the Track 1 integration.
