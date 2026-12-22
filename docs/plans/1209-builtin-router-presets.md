# Implementation Plan: Built-in Router Presets

## Issue and problem

- Issue: #1209; Linear THE-222.
- The owner rejected a source-alias-first screen. Administrators expect a visible router catalog and independent custom routers.

## Scope and expected behavior

- Always show Jev, Priority, Weighted and Latency router presets, including an empty approved registry. Display prerequisites honestly; never manufacture approved candidates.
- Create and duplicate source-bound custom routers, edit their names, stable model IDs, mode, strategy, Jev controls and fallback chains, and delete them with one atomic Save.
- Preserve both management surfaces, localization, themes, viewer isolation, exact source approvals, dual-ID IAM, health, CAS, CSRF and durable audit.
- No production deployment, credentials or new public inference semantics.

## Design

- Presets are immutable UI definitions, not implicit gateway routes. Instantiating a preset creates an ordinary source-bound route using existing approved choices and validation. No new endpoint or publication operation.
- Optional route names are descriptive metadata. Aliases remain stable client model IDs. Existing nameless routes display their alias.
- Empty configurations are valid deny-only selections so the last custom router can be removed. Candidate-bearing routes still require exact approved bindings.
- Source binding remains explicit and user-facing copy calls it an approved model group. Presets do not aggregate unrelated source authority.
- See ADR 0016 and the routing settings contract. The owner has already resolved the product direction; no additional unresolved product option is made a requirement.

## TDD plan

- First red: catalog helpers and both surfaces lack four presets and duplication; name round trips and deleting the last route fail validation.
- Cover empty/populated registry, preset strategy mapping, independent copies, invalid sources, alias collisions, viewer isolation and atomic Save through existing HTTP boundaries.
- Run focused suites, then npm run check and management builds. Exercise synthetic browser fixtures in en/ko, light/dark and 390x844; store PNGs under test/fixtures and link verification documentation.

## Delivery

1. Record the plan and failing tests before production edits.
2. Implement shared preset definitions and custom creation, then integrate both design-system surfaces.
3. Update contract and product documentation, verify, and open an issue-linked PR.
4. Report exact head, checks and screenshots; CI and independent approval precede any deployment.

Risks: empty selection intentionally removes owned routes; legacy composition remains explicit. Rollback uses an earlier immutable revision under existing authorization. Preset readiness is configuration readiness, never an assurance of live health or caller permission.

## Verification

### Independent review follow-up

Address review 6456082076 additively: prune unused providers at Save, expose disabled read-only built-in editors, normalize built-in names/model bindings, scope weighted reset behavior to active Jev settings, preserve unavailable source options and surface rebind/validation errors, guard initial publication reads, distinguish loading from denied states, reject raw control characters, and preserve source selection/header names/empty-registry actions. Add focused regressions before implementation, then repeat full checks, builds and affected browser states; no deployment or credential changes.

Follow-up evidence: the initial 10 focused assertions failed for the expected review behaviors; 45 focused routing/UI/client tests and 10 i18n/SSR tests now pass. Final `npm run check`: 12,181 tests, 12,145 passed, 36 skipped, zero failed, with typecheck/lint/docs/compatibility green. Workspace, explicit built-in and shadcn builds passed (965,042 JavaScript bytes, 67,905 stylesheet bytes for shadcn). The 16-case browser matrix, interactive flows and 19 additional review assertions passed; refreshed screenshots and fixture scenarios are linked in verification.

- Red: the new catalog assertions failed on both surfaces, preset exports were absent, built-in Jev enable controls were absent, and resetting a legacy alias retained a forbidden self source reference. Additional viewer probes reproduced private configuration reads when an unauthorized Routing view was requested directly; both corresponding regressions failed before the initial-view gates were added.
- Green focused command: `node --experimental-strip-types --test test/router-presets.test.ts test/routing-settings-dashboard.test.ts test/routing-settings-screen.test.ts test/builtin-management-workflows-ui.test.ts test/routing-settings-client.test.ts` — 36 passed.
- HTTP tests cover name persistence and removing the final router without reactivating defaults, plus stale CAS and the existing authorization, source approval, CSRF, immutable storage, audit rollback and runtime cases.
- Real browser: all 16 locale/theme/state/surface combinations passed, including 390×844 mobile with zero document overflow. Interactive duplication, naming, model IDs, weighted stages, bounded Jev criteria/timeout/privacy and deleting the final router passed. Each save operation issued one Save and zero separate Publish requests. Models and direct initial Routing viewer entry points made zero private configuration requests on both surfaces.
- Both management builds passed with fresh output paths. `buildManagementShadcnAssets` returned 964,578 JavaScript bytes and 67,905 stylesheet bytes. See [verification and screenshots](../verification/1209/README.md).

- Final npm run check passed: 12,172 tests, 12,136 passed, 36 skipped, zero failed; both strict TypeScript projects, lint, planning/contract checks and pinned OpenRouter compatibility checks passed.
