# Account issue visibility verification (item 1885)

## Boundary and fixture

Verified locally on 2026-12-28 KST against branch `feat/account-issue-visibility` from `origin/main` (`b5085a7c96b5d6ebd6537f6250a78761fdcad640`, including PR #1270). No production host, database, credential or provider was contacted or modified. `scripts/self-service-browser-fixture.ts` was left unchanged at the base revision and used for every capture.

The fixture binds loopback only (`127.0.0.1`), applies the repository migrations to disposable PGlite, creates synthetic encrypted accounts, and serves the real built-in and workspace consoles with their CSP. For deterministic issue coverage the capture driver prepared the same synthetic state for the before and after runs through the fixture's management API:

- new custom accounts `team-shared-1` and `team-shared-2` share the label `Shared Team` at `https://expired.example.com` (duplicate labels disambiguated by account ID);
- new custom account `slow-team` uses `Slow Team` at `https://timeout.example.com`;
- `mistral-main` and `workers-main` were disabled to produce off accounts;
- existing fixture accounts supplied one unsupported account (`claude`), one expired-key account (`old-key`), and one additional timeout account (`slow-provider`).

The resulting Models banner contained 5 attention accounts, 1 unsupported account and 2 off accounts, with grouped reasons for key rejection (3), timeout (2), off (2), and unsupported (1). All identities, labels, origins and credentials in the captures are synthetic fixture values; no bearer tokens, real account IDs, real keys or secrets appear in any screenshot or document.

## Screenshot matrix

All captures are viewport PNGs rendered with headless Chromium at `1440x900` or `390x844` (`deviceScaleFactor: 1`), in `en`/`ko`, light/dark themes, built-in/workspace surfaces, before `origin/main` and after the change.

Main matrix (`32` files) — Models view:

`test/fixtures/account-issues/{before,after}-{builtin,workspace}-{en,ko}-{light,dark}-{1440,390}.png`

Representative links:

- [Before workspace Models en light 1440](../../test/fixtures/account-issues/before-workspace-en-light-1440.png)
- [After workspace Models en light 1440](../../test/fixtures/account-issues/after-workspace-en-light-1440.png)
- [Before built-in Models en light 1440](../../test/fixtures/account-issues/before-builtin-en-light-1440.png)
- [After built-in Models en light 1440](../../test/fixtures/account-issues/after-builtin-en-light-1440.png)
- [After workspace Models ko dark 390](../../test/fixtures/account-issues/after-workspace-ko-dark-390.png)
- [After built-in Models ko dark 390](../../test/fixtures/account-issues/after-builtin-ko-dark-390.png)

Active reason filter and reset (`8` files) — after Models `Key rejected` / rejected-key reason selected via `aria-pressed`, opening Details filtered to that code, then `All affected accounts` reset:

- [After workspace en light 1440 filtered](../../test/fixtures/account-issues/after-workspace-en-light-1440-issues-filtered.png)
- [After workspace en light 1440 reset](../../test/fixtures/account-issues/after-workspace-en-light-1440-issues-reset.png)
- [After built-in en light 1440 filtered](../../test/fixtures/account-issues/after-builtin-en-light-1440-issues-filtered.png)
- [After built-in en light 1440 reset](../../test/fixtures/account-issues/after-builtin-en-light-1440-issues-reset.png)
- [After workspace ko dark 390 filtered](../../test/fixtures/account-issues/after-workspace-ko-dark-390-issues-filtered.png)
- [After workspace ko dark 390 reset](../../test/fixtures/account-issues/after-workspace-ko-dark-390-issues-reset.png)
- [After built-in ko dark 390 filtered](../../test/fixtures/account-issues/after-builtin-ko-dark-390-issues-filtered.png)
- [After built-in ko dark 390 reset](../../test/fixtures/account-issues/after-builtin-ko-dark-390-issues-reset.png)

Models to Providers & Keys same-session row evidence (`8` files) — navigated from the Models view inside the same authenticated console session without reloading the account fixture:

- [After workspace en light 1440 Providers](../../test/fixtures/account-issues/after-workspace-en-light-1440-providers.png)
- [After built-in en light 1440 Providers](../../test/fixtures/account-issues/after-builtin-en-light-1440-providers.png)
- [After workspace ko dark 390 Providers](../../test/fixtures/account-issues/after-workspace-ko-dark-390-providers.png)
- [After built-in ko dark 390 Providers](../../test/fixtures/account-issues/after-builtin-ko-dark-390-providers.png)
- [Before workspace en light 1440 Providers](../../test/fixtures/account-issues/before-workspace-en-light-1440-providers.png)
- [Before built-in en light 1440 Providers](../../test/fixtures/account-issues/before-builtin-en-light-1440-providers.png)
- [Before workspace ko dark 390 Providers](../../test/fixtures/account-issues/before-workspace-ko-dark-390-providers.png)
- [Before built-in ko dark 390 Providers](../../test/fixtures/account-issues/before-builtin-ko-dark-390-providers.png)

## Browser observations

| Flow | Observed result |
| --- | --- |
| Models summary before | Banner showed only the headline counts and non-interactive `Key rejected 3 · Cannot reach provider: timed out 2` meta text; duplicate accounts and individual affected names were not visible without opening Details. |
| Models summary after | Banner kept the existing headline (`5 accounts need attention · 1 not supported · 2 off`) and Details/Retry all controls, and added wrapping reason buttons with count, first two distinct account names, ID disambiguation for the duplicate `Shared Team` accounts, and `+1 more` / Korean overflow label. |
| Reason filter | Clicking a reason set `aria-pressed="true"`, opened Details, and filtered only the Details list to that raw issue code. The Models table and selection state were not filtered. Each Details row showed an issue title chip, separate fix copy, and the account ID. |
| Reset and recovery | `All affected accounts` restored the full Details list and `aria-pressed="true"`; a recovery/refresh clears a stale active reason. `Retry all` remained global for failed discoveries and issued no extra discovery from reason clicks. |
| Providers before | Provider rows had no issue reasons and no Models-checked metadata or cold-start hint. |
| Providers after same session | Navigating from Models to Providers in the same session showed `Last checked in Models`, `All issues` plus reason pills, and the exact issue title badge beside each affected account label. Unknown or no-longer-authorized snapshot IDs were ignored. |
| Providers filters | Issue pills intersected the existing search box and status tabs, and reset cleanly when the issue filter was cleared, accounts changed, the locale changed, or the session reset. |
| Korean locale | Korean screenshots and tests rendered matching localized banner, Details, filter, reset, hint, and Providers copy while preserving account names, IDs and issue titles from the emitted snapshot. |
| Cold start and restriction | Automated tests verify the hint appears only when Models is open to the principal and that an empty/cold Providers view never claims accounts are healthy. |
| Mobile layout | All 48 captures reported `innerWidth === documentElement.scrollWidth === body.scrollWidth` for their viewport (`1440` or `390`); zero horizontal overflow. |

## Red/green and automated checks

- Initial red evidence: after writing the tests first, the focused command `node --experimental-strip-types --test test/model-router-panel.test.ts test/providers-list-custom-ux.test.ts test/self-service-dashboard.test.ts test/management-shadcn-ui.test.ts` failed 9 new tests for the expected missing behavior (reason grouping/filtering, owner count scenarios in both locales, sanitized settled snapshot, built-in Providers issue lifecycle, shadcn SSR states, and session snapshot clearing).
- Green evidence: the focused suite including `test/management-i18n.test.ts` passed all 133 tests across those five files after implementation.
- Additional validation: `npm run typecheck`, `npm run lint`, Biome on changed files, `npm run management:build -- src/management/workspace-entry.ts --output <tmp>`, `npm run management:workspace:build -- --output <tmp>`, `python3 scripts/check.py`, `npm run compatibility:check`, and `git diff --check` passed.
- Full `npm run check` passed after the final fix: 12,844 tests, 12,798 passed, 0 failed, 46 skipped, plus strict type checks, lint, planning/link/contract/fixture-secret checks and all six compatibility checks. Any remaining risk is limited to presentation and session-local snapshot propagation, with no backend, gateway, routing, storage, workflow or deployment changes.

## Remaining risks

- The local fixture certifies sanitized rendering and responsive layout only; it does not certify production SSO, real provider discovery, deployment headers, or live inference.
- The Providers snapshot is intentionally in-memory and session-scoped; a full page reload or logout starts cold and shows the Models hint instead of stale issue badges. Limited issues appear only after the user opens Models again.
