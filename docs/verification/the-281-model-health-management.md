# THE-281 Phase 3 model health management verification

## Boundary and fixture

Verified locally on 2026-12-29 against branch `feat/the-281-phase3-model-health-management` based on `origin/main` `92b4adde6094831ebf1c15b53275f4fb44080667` (including PR #1270, PR #1272 and PR #1273). No production host, database, live key or `llm.sanhouse.kr` was contacted. `scripts/self-service-browser-fixture.ts` was updated only for synthetic fixture state:

- it installs the optional `contracts/sql/model-health.sql` schema in disposable PGlite;
- `POST /fixture/phase3` creates synthetic local-provider models with provider-classified capabilities, all seven health statuses (including a future cooldown expiry), a heuristic chat-opt-in exception, two provider-declared non-chat legacy models, and two synthetic routers (a chat router with legacy incompatible saved candidates and an embeddings router);
- the fixture removes unrelated synthetic accounts and empties the synthetic upstream catalogue for deterministic Phase 3 captures;
- every screenshot uses synthetic fixture identities, labels and origins (`provider.example.com`: concrete synthetic paths only), with no bearer tokens, CSRF values, real keys or real hostnames.

## Screenshot matrix

All captures are viewport PNGs rendered with headless Chromium at `1440x900` or `360x800` (`deviceScaleFactor: 1`), under `test/fixtures/the-281-p3/`. The manifest is `test/fixtures/the-281-p3/manifest.json`.

Core matrix (`32` files):

`{builtin,workspace}-{models,routing}-{en,ko}-{light,dark}-{1440,360}.png`

Representative links:

- [Built-in Models en light 1440](../../test/fixtures/the-281-p3/builtin-models-en-light-1440.png)
- [Workspace Models en light 1440](../../test/fixtures/the-281-p3/workspace-models-en-light-1440.png)
- [Built-in Routing en light 1440](../../test/fixtures/the-281-p3/builtin-routing-en-light-1440.png)
- [Workspace Routing en light 1440](../../test/fixtures/the-281-p3/workspace-routing-en-light-1440.png)
- [Built-in Models ko dark 360](../../test/fixtures/the-281-p3/builtin-models-ko-dark-360.png)
- [Workspace Routing ko dark 360](../../test/fixtures/the-281-p3/workspace-routing-ko-dark-360.png)

Owner UX addendum `2c4b5a31` and interaction evidence (`13` files):

- [Built-in probe dialog 1440](../../test/fixtures/the-281-p3/builtin-models-en-light-1440-probe-dialog.png)
- [Workspace probe dialog 1440](../../test/fixtures/the-281-p3/workspace-models-en-light-1440-probe-dialog.png)
- [Built-in legacy incompatible review 1440](../../test/fixtures/the-281-p3/builtin-routing-en-light-1440-incompatible.png)
- [Workspace legacy incompatible review 1440](../../test/fixtures/the-281-p3/workspace-routing-en-light-1440-incompatible.png)
- [Built-in purpose-filtered picker 1440](../../test/fixtures/the-281-p3/builtin-routing-en-light-1440-picker.png)
- [Workspace purpose-filtered picker 1440](../../test/fixtures/the-281-p3/workspace-routing-en-light-1440-picker.png)
- [Built-in health statuses lower rows 1440](../../test/fixtures/the-281-p3/builtin-models-en-light-1440-health-statuses.png)
- [Workspace health statuses lower rows 1440](../../test/fixtures/the-281-p3/workspace-models-en-light-1440-health-statuses.png)
- [Built-in unclassified and chat opt-in 1440](../../test/fixtures/the-281-p3/builtin-models-en-light-1440-unclassified.png)
- [Workspace unclassified and chat opt-in 1440](../../test/fixtures/the-281-p3/workspace-models-en-light-1440-unclassified.png)
- [Built-in proactive non-chat guard 1440](../../test/fixtures/the-281-p3/builtin-models-en-light-1440-image-guard.png)
- [Workspace proactive non-chat guard 1440](../../test/fixtures/the-281-p3/workspace-models-en-light-1440-image-guard.png)
- [Built-in Korean mobile probe dialog 360](../../test/fixtures/the-281-p3/builtin-models-ko-dark-360-probe-dialog.png)

## Browser and interaction observations

| Flow | Observed result |
| --- | --- |
| Models health badges and expiry | All seven closed-set status labels localize (`OK`, `Not Found`, `Unauthorized`, `Rate Limited`, `Non-Chat`, `Error`, `Unverified` and their Korean equivalents); cooldown expiry and capability metadata are visible; missing storage renders a distinct notice instead of claiming unverified. |
| Probe confirmation dialog | Clicking `Check model health` opens a role=dialog confirmation with billing/quota (max_tokens 1) risk text, default focus on the localized Cancel button (verified from the live active element), no request before confirmation, disabled double-submit `Checking…` state, exact `{id,expectedRevision,confirmBillingRisk:true}` wire, and refresh of Models after the result. Cancelling and completing both restored focus to the originating probe button. |
| Routing purpose badge and selector | The router header shows the localized purpose badge (for example `Chat router` and its Korean equivalent), the selector round-trips `purpose`, and the on/off badge and alias remain visible without enablement controls. |
| Purpose-filtered picker | A chat router lists only chat-compatible enabled models as addable choices, displays `1 non-chat excluded` (and its localized Korean equivalent), and exposes `Show unclassified / other` only with an eligible chat-opt-in exception. Provider-declared non-chat models never enter active choices. |
| Legacy incompatible saved rows | The chat router with two incompatible saved image rows shows `2 saved models are incompatible with this Chat router and are skipped at runtime. They stay saved until you remove them.` plus `Review incompatible (2)`. Review shows individual `Remove` controls, two-step `Remove all incompatible`, and no silent deletion on load. Adding a valid model and saving still works while a legacy row remains. |
| Proactive non-chat Models guard | Provider-declared non-chat rows show the capability badge, `Not routable yet`, an inline explanation that chat execution is unavailable, disabled switch with title tooltip, disabled selection for unsaved rows with tooltip, and a disabled manual-add button with an inline explanation once a hard-blocked model ID is entered. |
| PR #1273 preservation | Existing clickable issue-summary pills, affected account names, focus restore and sanitized `onAccountIssues` snapshot behavior remain intact in all captured Models screens and automated panel/dashboard tests. |
| Mobile and overflow | Every capture reported `innerWidth === documentElement.scrollWidth === body.scrollWidth` for 1440 or 360 widths; zero horizontal overflow. Long router/model/account labels wrap normally. |
| Sanitization | Every capture's text scan reported no `synthetic-provider-secret`, `Bearer `, `sk-`, `llm.sanhouse.kr`, or synthetic passwords; only synthetic fixture hosts and IDs appear. |

## Automated test receipts

- Focused command: `node --experimental-strip-types --test test/{model-health-management,account-self-service,model-health-prober,model-router-panel,management-shadcn-ui,builtin-management-http,self-service-dashboard}.test.ts` — `176` tests, `176` passed, `0` failed, `0` skipped (log summary: `1..166`, `pass 166`, `fail 0`).
- New `test/model-health-management.test.ts` covers full/paged health projection and storage availability, reset-health/chat-opt-in strict payloads, CAS and transactional audit, reset no-op/never-enable and chat-opt-in no-cooldown-clear, probe CSRF/origin/strict confirmation/audit, single usage/liability, real upstream outcome capture and no raw-text leaks, storage preflight privileges and atomic history rollback, per-account serialization with queue-wait rebind revalidation, cancellation, throttle and bounded socket routes.
- Extended `test/model-router-panel.test.ts` covers all seven health statuses/expiry/reset/chat opt-in, missing storage distinction, proactive non-chat guards, probe confirmation keyboard/cancel/double-submit/refresh, purpose round-trip and picker filtering, excluded count, eligible exception toggle, legacy incompatible warning/review/removal, tied-priority preservation and localized purpose labels, in EN/KO and the serialized shared panel used by both consoles.
- Extended `test/management-shadcn-ui.test.ts` and `test/account-self-service.test.ts` assert both built-in and workspace bundles include the Phase 3 endpoints/controls, confirmation copy, purpose selector, proactive guard copy and preserved `onAccountIssues` wiring. Extended `test/builtin-management-http.test.ts` asserts unwired health routes fail closed with 404 and no Playground fallthrough; `test/model-health-prober.test.ts` covers the single-target prober configuration; `test/self-service-dashboard.test.ts` covers Models-only account issue callback wiring.
- Regression coverage from `test/self-service-models.test.ts` and `test/model-health-runtime.test.ts` also passed with the new projections (`208` tests, `206` passed, `2` skipped (PostgreSQL-only grant cases), `0` failed).
- `npm run typecheck` passed (both main and UI TypeScript projects).
- Biome check on changed TypeScript files passed with only pre-existing advisory warnings/infos and no errors.
- `npm run management:build -- src/management/workspace-entry.ts --output <temp>` and `npm run management:workspace:build -- --output <temp>` both produced self-contained artifacts.
- `npm run compatibility:check` passed all six pinned OpenRouter schema integrity checks.
- `git diff --check` passed; `python3 scripts/check.py` passed after adding this verification record.
- Full `npm run check` passed: `12,878` tests, `12,832` passed, `0` failed, `46` skipped, plus type checks, lint, planning/link/contract/fixture-secret checks and all six pinned compatibility checks. An initial full-suite run found the serialized built-in management bundle exceeded the 1 MiB cap by 37 bytes after the shared panel additions; trimming serialized comments brought it under the cap (`1,048,284` bytes, 292 bytes margin) and the final full run passed.

## Remaining risks

- The fixture and screenshots certify sanitized rendering and responsive layout only; production browser/SSO, real provider discovery and live provider probing are not exercised.
- Optional model-health storage remains an operational prerequisite; without `contracts/sql/model-health.sql` and its least-privilege grants, Models shows the distinct storage notice and health mutations/probes return 503.
- Background probing cadence and budget remain disabled by default and require separate owner approval.
- Local results are not a substitute for required CI and review.


## Round 1 review remediation (PR #1274)

Review `6534061107` passed the 382/382 offline test run, both builds and all 45 PNG dimension checks; four remaining findings were fixed with red-to-green regressions:

- **Usage and outcome-audit failures after a synthetic completion**: `test/model-health-management.test.ts` now fails both post-response paths (`INSERT INTO usage_records` failure and succeeded-attempt `gateway_audit_events` failure), proving the probe returns HTTP 503 rather than 200, writes no `model_health_state` or probe history row, and sends exactly one upstream request. The runtime propagates accounting/reconciliation/audit result failures as 503 before consuming `capture.upstream`, accepting captured outcomes only for completed invocations and genuine provider failures.
- **Malformed HTTP 200 with an active cooldown**: a new regression seeds a long `not_found` cooldown, returns malformed completion JSON with HTTP 200, and asserts HTTP 503, no probe history, and the existing status/cooldown/reason/source are untouched. The probe capture no longer copies observed HTTP 200 when completion validation fails.
- **Local quota exhaustion vs upstream HTTP 429**: a new regression exhausts an RPD quota and asserts HTTP 429, zero upstream contacts, no health write, self-service audit outcome `denied` and management audit outcome `throttled`; after removing the quota it returns upstream HTTP 429 and asserts a recorded `rate_limited`/`http_429` probe state and history row.
- **Probe controls for disabled or chat-ineligible rows**: `test/model-router-panel.test.ts` covers disabled chat and provider-declared non-chat rows in EN and KO, asserting disabled probe buttons with localized tooltip/inline explanations; enabled chat rows remain probeable. All 45 sanitized screenshots were recaptured with the updated panel and the image-guard captures now show the disabled probe control (45 captures plus manifest).
- Final R1 focused command: `node --experimental-strip-types --test test/{model-health-management,account-self-service,model-health-prober,model-router-panel,management-shadcn-ui,builtin-management-http,self-service-dashboard,model-health-runtime,self-service-models}.test.ts` — `389` tests, `387` passed, `0` failed, `2` skipped (PostgreSQL-only grant cases).
- Final R1 validation: `npm run typecheck`, `npm run lint`, Biome on changed TS files, `management:build`, `management:workspace:build`, `python3 scripts/check.py`, `npm run compatibility:check` and `git diff --check` passed. Screenshot manifest still reports zero overflow and zero leaks (45 captures).
