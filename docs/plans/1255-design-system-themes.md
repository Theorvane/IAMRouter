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

## Authentication and installation gate

Observed on 2026-12-27:

1. Command-scoped credential obtained from the existing `sjungwon03` keyring entry resolves `GET /user` to `sjungwon03`. The globally active AI account is not used for normal GitHub operations.
2. Package versions REST API returns HTTP 403: `You need at least read:packages scope to get a package's versions.`
3. Authenticated npm metadata returns HTTP 403: `The token provided does not match expected scopes.` Anonymous metadata returns HTTP 401.
4. A clean temporary npm consumer with an environment-placeholder npmrc and the same command-scoped credential fails `npm install @theorvane/design-system@2.4.0 --ignore-scripts --package-lock=false` with E403. No lockfile was created. The token was held only in process environment/memory, not written to npmrc or passed as an argument.
5. Source package metadata declares 2.4.0 and the required exports. The tagged README describes publication as prepared, but the later [Publish package run 52097637297](https://github.com/Theorvane/design-system/actions/runs/52097637297) for the exact source SHA reports a successful `Publish to GitHub Packages` step, with the dry-run step skipped. That is observed publication-workflow evidence; consumer registry metadata, tarball integrity and shipped export files remain **unverified** because authentication is denied.
6. Docker Engine is available. Current Dockerfile installs production dependencies with plain `npm ci --omit=dev --ignore-scripts`; current container workflow grants only `contents: read`; current Checks workflow has no explicit package registry setup or `packages: read`.

Required before dependency/lockfile changes:

- Obtain an already permitted owner-managed personal credential with `read:packages` and package access; do not create tokens, change organization/package settings, use a company/AI credential, or infer access from source visibility.
- Read actual 2.4.0 registry metadata, validate exports and dist integrity, then clean-install the registry package into an isolated consumer. Do not replace it with Git source, a local tarball, vendored presets or another registry.
- Verify consumer repository Actions access with actual `GITHUB_TOKEN` in trusted push and pull-request jobs. Explicit `packages: read` is necessary configuration, not proof of cross-repository access.
- Verify an untrusted-fork pull request separately. Do not supply a personal secret to fork code or use `pull_request_target` to checkout/build its head. If fork read access is unavailable, report the CI design blocker; do not silently skip a required gate or weaken trust.
- Mount npm credentials only for the dependency installation RUN through BuildKit secrets. Use no ARG/ENV token, copied npmrc or credential-bearing cache. A process-environment secret and tmpfs npm cache are candidates; verify their absence in final files, exported layers/history and caches, and verify rebuild behavior without a secret. Do not claim this lifecycle tested until an authenticated package build succeeds.

## Design

- **Attribute migration:** source `applyTheme` writes `data-theme=<palette>` and `data-theme-mode=light|dark`, toggling `.dark`. IAMRouter currently writes `data-theme=light|dark`; merely adding the helper would break existing CSS selectors and automatic-mode fallback. Migrate all mode selectors and fallback generation together, with legacy compatibility tests.
- **Shared state:** retain `iamrouter.theme` as the system/light/dark preference for compatibility; use a separate palette storage key. Validate palette values against installed package `THEMES`; use Theorvane for unknown/missing values. Read/write failure must remain harmless. SSR controller construction must avoid browser globals and request-shared mutations.
- **Both consoles:** connect the same validated palette/mode state to React preferences and the serialized built-in dashboard/browser script. Do not interpolate an imported helper's function text if it captures module imports; a generated self-contained browser bundle or explicitly serialized package metadata/helper closure must be tested for CSP and runtime correctness.
- **Sign-in:** place labeled native selects for palette and mode in a compact appearance section outside auth forms, with English/Korean labels. Native controls provide keyboard access without adding Radix complexity. Keep the signed-in console header/sidebar clean; put full appearance controls in Settings.
- **First paint:** serve a small same-origin blocking initializer before stylesheets for browser-local choices, using existing self-only script policy. Validate the new static path under the same request checks. Do not use inline code, inline styles or a CSP relaxation. With storage unavailable or JavaScript disabled, retain system-aware Theorvane CSS fallback.
- **CSS:** map existing console aliases to package semantic variables and remove duplicate declarations that would override named presets. Keep brand raw colors and approved Handoff assets unchanged. Status foreground/soft-surface pairs remain semantic and independently tested. Flatten all CSS imports into served assets, preserving zero external URLs.
- **Runtime dependency:** built-in management CSS/browser output is currently assembled by server-side TypeScript, not exclusively the React build pipeline. Determine whether package CSS/metadata is read at runtime or generated at build time before choosing dependency placement. `devDependencies` plus `npm ci --omit=dev` would fail if server imports the package. Check ESM exports, copied asset files and runtime imports in the final image.

## TDD plan

- First red: palette changes preserve mode and mode changes preserve palette through the public controller/DOM boundary; unknown palette, invalid mode, SSR construction and denied storage produce safe defaults.
- Browser tests: real `/management` sign-in plus both consoles, 7x2 palette/mode matrix, no console/CSP violations, storage failure and malformed values, persisted reload, system-mode transitions, and first-paint attributes under delayed main bundle.
- Keyboard/responsive: labeled selects and Settings controls at 390px/1440px, native keyboard selection, visible focus and selection indicators, no horizontal overflow, no form submit or input loss when changing appearance.
- Contrast: actual computed body/muted/accent/status pairs >=4.5:1, controls/focus/selection >=3:1; preserve semantic meanings independently of brand. Capture both modes especially Theorvane/Catppuccin/Tokyo Night.
- Brand: compare the full tracked asset manifest and hashes. The requested count is 16, but this starting checkout has **15** files under `assets/brand` and 15 hardcoded hashes in `test/brand-icons.test.ts`; do not fabricate a missing asset or claim 16 verified. Resolve the count with the owner before final acceptance.
- Required validation: `npm run check`, relevant browser fixtures, hosted Checks/Container, authenticated clean install and Docker image/runtime/secret-lifecycle checks. Baseline tests are not adoption verification.

### Baseline evidence

- Existing dependency `npm ci --ignore-scripts` succeeds in the isolated local clone; 152 packages installed, zero audit findings. This does not exercise the unavailable design-system dependency.
- Existing management i18n/theme, brand-icons and Signal Magenta tests: 20 passed, zero failed. These cover the current default, existing persistence/UI and tracked brand hashes, not the proposed 14 variants.
- Existing Dockerfile builds as `iamrouter:the270-baseline`; a read-only runtime probe verifies non-root execution and imports `pg`, `jose`, `zod`, with no design-system, TypeScript or npmrc in the runtime. No authenticated BuildKit secret was supplied, so this is not secret-lifecycle evidence for adoption.
- `python3 scripts/check.py` passes planning links/contracts/fixture secret scan for this documentation-only draft.

## Delivery

- This draft contains the preflight evidence and implementation design only. Dependency, lockfile, workflow, Docker and production-code changes are held at the failed authentication gate.
- Resume with red/green evidence after authenticated published-artifact and safe CI/fork access are proven. Record exact registry integrity and independent reviewer SHA.
- Open a separate draft PR, link THE-270 and this plan, request independent `sjungwon03-ai` COMMENT review through PM at the exact pushed SHA, and own follow-up changes until ready. Do not approve or merge.
- Rollback: remove the eventual theme adoption without changing stored auth state, routing behavior or brand assets; existing `iamrouter.theme` retains its original meaning.
