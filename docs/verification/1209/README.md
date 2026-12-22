# Router preset verification (#1209 / THE-222)

All browser data is synthetic. No production provider, token, server or deployment was contacted or modified. Start `node --experimental-strip-types scripts/routing-settings-browser-fixture.ts` from the repository root and open its loopback URL. Query parameters are `surface=workspace|builtin`, `empty=1|0`, `locale=en|ko`, `theme=light|dark`, and `role=viewer` for public Models isolation checks.

## Browser matrix

The real Orca browser verified all 16 combinations below. Every page contains Jev Router, Priority Router, Weighted Router, Latency Router and the create-custom action. Empty registries show approval prerequisites and inspectable definitions without candidates. `document.documentElement.scrollWidth > innerWidth` is false in every case. Desktop is 1440×1000; mobile is 390×844 with touch emulation. See [machine-readable geometry and catalog evidence](../../../test/fixtures/routing-presets-1209/matrix.json).

| Surface / registry | English light | English dark | Korean light mobile | Korean dark mobile |
| --- | --- | --- | --- | --- |
| Workspace / empty | [PNG](../../../test/fixtures/routing-presets-1209/workspace-empty-en-light.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-empty-en-dark.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-empty-ko-light-mobile.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-empty-ko-dark-mobile.png) |
| Workspace / populated | [PNG](../../../test/fixtures/routing-presets-1209/workspace-populated-en-light.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-populated-en-dark.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-populated-ko-light-mobile.png) | [PNG](../../../test/fixtures/routing-presets-1209/workspace-populated-ko-dark-mobile.png) |
| Built-in / empty | [PNG](../../../test/fixtures/routing-presets-1209/builtin-empty-en-light.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-empty-en-dark.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-empty-ko-light-mobile.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-empty-ko-dark-mobile.png) |
| Built-in / populated | [PNG](../../../test/fixtures/routing-presets-1209/builtin-populated-en-light.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-populated-en-dark.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-populated-ko-light-mobile.png) | [PNG](../../../test/fixtures/routing-presets-1209/builtin-populated-ko-dark-mobile.png) |

## Interactive checks

- Workspace: duplicate Weighted, edit its name, stable alias and weight, then Save once. The fixture received one Save and zero Publish calls, with the exact approved source and equal-priority weighted candidates preserved. [Saved screenshot](../../../test/fixtures/routing-presets-1209/workspace-weighted-saved-en-dark.png).
- Workspace: duplicate Jev, edit criteria and the 3,000 ms timeout. Prompt sharing remains off and the timeout input maximum is 3,000 ms. [Jev draft screenshot](../../../test/fixtures/routing-presets-1209/workspace-jev-draft-en-dark.png). This verifies controls, not live Jev readiness.
- Workspace: remove all three custom drafts, including the last router, and Save once. The selected configuration has zero routes and the built-in templates remain visible.
- Built-in: duplicate Weighted into the empty selected configuration, edit the name and Save once. Exact source bindings, weighted stage and name survive the revision read. [Saved screenshot](../../../test/fixtures/routing-presets-1209/builtin-weighted-saved-en-light.png).
- Viewers: open Models and directly request the initial Routing view on both surfaces with `role=viewer`; the recorded private routing-configuration request list is empty.
- [Machine-readable interaction results](../../../test/fixtures/routing-presets-1209/flows.json) distinguish each atomic Save from a separate publication step. The fixture mocks management responses; security and transaction correctness are verified separately through the HTTP suites.

## Test and build evidence

Red results were recorded before implementation: missing preset helpers/catalogs, missing built-in Jev enable controls, an unauthorized initial routing view making private reads, and a legacy reset producing a forbidden self source reference. Green targeted UI/preset suites: 36 tests passed. Public-boundary configuration tests cover private names, deletion of the final router, selected empty-state persistence and stale CAS, alongside existing authorization, CSRF, audit rollback, source binding and runtime regressions.

Both management build commands passed with fresh output paths, and `buildManagementShadcnAssets` produced 964,578 JavaScript bytes and 67,905 stylesheet bytes. Strict TypeScript, planning/contract checks and pinned compatibility checks passed. Final npm run check passed: 12,172 tests, 12,136 passed, 36 skipped, zero failed; both strict TypeScript projects, lint, planning/contract checks and pinned OpenRouter compatibility checks passed.

## Limits and rollout

Presets are templates, not globally executable client model IDs or fabricated approvals. Runtime activation still requires approved exact source bindings, dual-ID model IAM, destination health, configured gateway composition, limits, accounting and audit. Jev additionally requires configured custody and its existing gates. Upgrade strict readers before selecting revisions with names or empty route lists. Deployment to LXC 125 remains a separate reviewed action after CI and independent approval; this work does not deploy.
