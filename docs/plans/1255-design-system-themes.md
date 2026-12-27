# THE-270: design-system 2.4.0 and seven theme families

## Issue and problem

- Issue: [#1255](https://github.com/Theorvane/IAMRouter/issues/1255), THE-270, Orca item 1826.
- IAMRouter has separate built-in and React consoles, with real sign-in served by the built-in browser handler. Both use an existing system/light/dark preference. Adoption must preserve authentication, routing and the THE-267 OpenRouter retirement invariant.
- Verified starting point: public repository ID `1390378840`, `main` at `e13d0d5e6d952ef3f9d877e31ad8ded8ec55063e`. Source tag `Theorvane/design-system@v2.4.0` resolves to `88ae4753f86fd79d76e7835eca4fe26ce85e358b`.

## Scope and expected behavior

- Pin exactly `@theorvane/design-system@2.4.0` only after registry/installability gates pass. Consume package tokens, calm-flat styling, opt-in `themes/all.css`, and `THEMES`/`applyTheme`.
- Offer Theorvane (default), Catppuccin, Tokyo Night, Nord, GitHub, Gruvbox and Solarized separately from system/light/dark mode. Theme changes preserve the current form, session, view and unsaved inputs.
- Store only presentation choices in browser-local storage; do not introduce cookies, account settings, API fields or authentication coupling.
- Preserve Magenta/Pink default, brand geometry and asset bytes, status semantics, Models/Routing responsibilities and existing CSP. No live access, DB/egress change, deployment, approval or merge.

## Original registry preflight (historical)

Observed on 2026-12-27:

1. Command-scoped credential obtained from the existing `sjungwon03` keyring entry resolves `GET /user` to `sjungwon03`. The globally active AI account is not used for normal GitHub operations.
2. Package versions REST API returns HTTP 403: `You need at least read:packages scope to get a package's versions.`
3. Authenticated npm metadata returns HTTP 403: `The token provided does not match expected scopes.` Anonymous metadata returns HTTP 401.
4. A clean temporary npm consumer with an environment-placeholder npmrc and the same command-scoped credential fails `npm install @theorvane/design-system@2.4.0 --ignore-scripts --package-lock=false` with E403. No lockfile was created. The token was held only in process environment/memory, not written to npmrc or passed as an argument.
5. Source package metadata declares 2.4.0 and the required exports. The tagged README describes publication as prepared, but the later [Publish package run 52097637297](https://github.com/Theorvane/design-system/actions/runs/52097637297) for the exact source SHA reports a successful `Publish to GitHub Packages` step, with the dry-run step skipped. That is observed publication-workflow evidence; consumer registry metadata, tarball integrity and shipped export files remain **unverified** because authentication is denied.
6. Docker Engine is available. Current Dockerfile installs production dependencies with plain `npm ci --omit=dev --ignore-scripts`; current container workflow grants only `contents: read`; current Checks workflow has no explicit package registry setup or `packages: read`.

## Approved delivery path

Owner decision `e22430` replaces the registry-only gate with the official public v2.4.0 GitHub Release asset. Anonymous retrieval independently matches 38,130 bytes, SHA-256 `2845b12ca2e7b3063df462808ec61bbe9a14a0b6205d68cbd191525dd0482917` and SRI `sha512-l/Dv2XoL7cguyM+qWllIKfUo2oVzvyEEq27MApD4f/sdi475vwCD1IfwD3VWogcZBPudRu2XHuAuXCTQgyb60A==`. All 20 export targets exist in the archive. The exact official release URL is pinned in package.json and the lockfile; no source build, alternate registry or unofficial artifact substitutes for it.

An empty-cache clean consumer install with GitHub/npm credential variables unset succeeds. Existing CI uses anonymous npm ci unchanged, so push and pull_request (including untrusted forks) need no package permission, repository package access, personal secret or npmrc. Existing Docker npm ci also succeeds without credentials or BuildKit secrets, eliminating secret lifecycle exposure rather than passing credentials through layers/cache. Hosted execution remains an independent exact-head gate.

## Design

- **Attribute migration:** source `applyTheme` writes `data-theme=<palette>` and `data-theme-mode=light|dark`, toggling `.dark`. IAMRouter currently writes `data-theme=light|dark`; merely adding the helper would break existing CSS selectors and automatic-mode fallback. Keep existing mode selectors intact through an explicit compatibility adapter: package helper data-theme writes map to data-palette, while data-theme-mode and the established data-theme mode are synchronized. Only named-palette CSS selectors are mapped to data-palette during server-side flattening; package colors remain unmodified.
- **Shared state:** retain `iamrouter.theme` as the system/light/dark preference for compatibility; use a separate palette storage key. Validate palette values against installed package `THEMES`; use Theorvane for unknown/missing values. Read/write failure must remain harmless. SSR controller construction must avoid browser globals and request-shared mutations.
- **Both consoles:** connect the same validated palette/mode state to React preferences and the serialized built-in dashboard/browser script. Do not interpolate an imported helper's function text if it captures module imports; a generated self-contained browser bundle or explicitly serialized package metadata/helper closure must be tested for CSP and runtime correctness.
- **Sign-in:** place labeled native selects for palette and mode in a compact appearance section outside auth forms, with English/Korean labels. Native controls provide keyboard access without adding Radix complexity. Keep the signed-in console header/sidebar clean; put full appearance controls in Settings.
- **First paint:** serve a small same-origin blocking initializer before stylesheets for browser-local choices, using existing self-only script policy. Validate the new static path under the same request checks. Do not use inline code, inline styles or a CSP relaxation. With storage unavailable or JavaScript disabled, retain system-aware Theorvane CSS fallback.
- **CSS:** map existing console aliases to package semantic variables and remove duplicate declarations that would override named presets. Keep brand raw colors and approved Handoff assets unchanged. Status foreground/soft-surface pairs remain semantic and independently tested. Flatten all CSS imports into served assets, preserving zero external URLs.
- **Runtime dependency:** built-in management CSS/browser output is currently assembled by server-side TypeScript, not exclusively the React build pipeline. Package CSS/metadata is read at server runtime, so the exact release asset is a production dependency. `devDependencies` plus `npm ci --omit=dev` would fail if server imports the package. Check ESM exports, copied asset files and runtime imports in the final image.

## TDD plan

- First red: palette changes preserve mode and mode changes preserve palette through the public controller/DOM boundary; unknown palette, invalid mode, SSR construction and denied storage produce safe defaults.
- Browser tests: real `/management` sign-in plus both consoles, 7x2 palette/mode matrix, no console/CSP violations, storage failure and malformed values, persisted reload, system-mode transitions, and first-paint attributes under delayed main bundle.
- Keyboard/responsive: labeled selects and Settings controls at 390px/1440px, native keyboard selection, visible focus and selection indicators, no horizontal overflow, no form submit or input loss when changing appearance.
- Contrast: actual computed body/muted/accent/status pairs >=4.5:1, controls/focus/selection >=3:1; preserve semantic meanings independently of brand. Capture both modes especially Theorvane/Catppuccin/Tokyo Night.
- Brand: owner confirmed the 16-entry manifest means 15 actual Handoff files plus the source-module hash. Verify all 16 entries in the existing manifest byte-for-byte; no brand asset or source-module change is needed.
- Required validation: `npm run check`, relevant browser fixtures, hosted Checks/Container, anonymous clean install and Docker image/runtime/no-secret checks. Baseline tests are not adoption verification.

### Pre-adoption baseline evidence (historical)

- Existing dependency `npm ci --ignore-scripts` succeeds in the isolated local clone; 152 packages installed, zero audit findings. This does not exercise the unavailable design-system dependency.
- Existing management i18n/theme, brand-icons and Signal Magenta tests: 20 passed, zero failed. These cover the current default, existing persistence/UI and tracked brand hashes, not the proposed 14 variants.
- Existing Dockerfile builds as `iamrouter:the270-baseline`; a read-only runtime probe verifies non-root execution and imports `pg`, `jose`, `zod`, with no design-system, TypeScript or npmrc in the runtime. No authenticated BuildKit secret was supplied, so this is not secret-lifecycle evidence for adoption.
- `python3 scripts/check.py` passes planning links/contracts/fixture secret scan for this documentation-only draft.

## Delivery

- This implementation uses the approved anonymous release asset. Both consoles and sign-in have independent palette/mode selection; presentation choices remain browser-local. Current CSP, authentication and inference routing are unchanged.
- Red evidence: palette controller tests fail before implementation because getPalette is absent; socket prepaint-route test fails with 403 before its exact GET-only allowlist entry is added. Green evidence and screenshots are recorded in test/fixtures/themes-1255/README.md. Record the exact implementation SHA for independent COMMENT review.
- Keep the existing draft PR 1256, link THE-270 and this plan, request independent `sjungwon03-ai` COMMENT review through PM at the exact pushed SHA, and own follow-up changes until ready. Do not approve or merge.
- Rollback: remove the eventual theme adoption without changing stored auth state, routing behavior or brand assets; existing `iamrouter.theme` retains its original meaning.
