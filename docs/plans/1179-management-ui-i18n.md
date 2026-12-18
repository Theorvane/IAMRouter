# Multilingual Management UI Localization (i18n)

## Issue and problem

- Issue: `#1179`
- Problem and affected users:
  - Operators and members using the IAMRouter built-in management login screen (`/management`), the built-in management dashboard (`src/management/builtin-management-dashboard.ts`), and the shadcn React management workspace (`src/management/shadcn/`) currently see all user-facing text hardcoded in English with no locale detection, persistence, or language switcher.
  - Korean-speaking operators and teams need full Korean (`ko`) and English (`en`) localization without external CDN dependencies, page reloads, or regressions to strict CSP and XSS invariants.
- Current behavior and evidence:
  - `src/management/builtin-management-browser.ts` serves a hardcoded English HTML document and `/management.js` script without locale resolution or a language switcher.
  - `src/management/builtin-management-dashboard.ts` renders hardcoded English labels, headings, buttons, notices, empty states, and IAM policy descriptions.
  - `src/management/shadcn/` (`App.tsx`, `views/*.tsx`, `components/ProviderUsageBarCard.tsx`) renders hardcoded English UI copy without a shared localization context.

## Scope and expected behavior

- In scope:
  1. **Shared Typed i18n Architecture (`src/management/i18n/`)**:
     - Define supported locales (`en`, `ko`), `LOCALE_STORAGE_KEY` (`iamrouter.locale`), typed `en` and `ko` dictionaries with compile-time key parity (`Record<TranslationKey, string>`), `normalizeLocale`, `resolveLocale` (preference `localStorage` -> `navigator.languages`/`navigator.language` matching `ko*` -> fallback `en`), `interpolate` / `t(key, vars)`, error-code translation helper `translateErrorCode`, and `createI18n` controller that updates `document.documentElement.lang` and notifies subscribers.
     - Keep external CDN and network requests at zero; bundle dictionaries directly inside existing management assets while preserving strict CSP (`default-src 'none'`, no inline styles/scripts) and `textContent`/React text-node rendering (zero XSS sinks).
  2. **Dedicated Settings Screen for Language & Theme (Clean Header/Sidebar)**:
     - Keep the authenticated console header and sidebar clean without cluttering them with inline language or theme toggles.
     - Add a dedicated **Settings** navigation entry and screen (`/settings`) in both the built-in management dashboard and the shadcn workspace containing:
       - **Language selector**: Korean (`ko`) / English (`en`), persisted in `localStorage` (`iamrouter.locale`) and auto-detected from browser language on first visit.
       - **Theme selector**: System (`system`) / Light (`light`) / Dark (`dark`), persisted in `localStorage` (`iamrouter.theme`), honoring `prefers-color-scheme` in `system` mode and updating `document.documentElement` (`data-theme`, `data-theme-preference`, and `.dark` class) immediately without reload or state loss.
     - Keep a subtle language switcher on the unauthenticated Login screen (`/management`) while honoring the persisted/system theme across the login screen as well.
     - Implement high-contrast Light and Dark theme CSS variables across all screens (Login, Overview, Models, Routes, Providers, Analytics/Logs, Proxy Tokens, IAM, Account, Settings) under strict CSP with zero inline styles.
  3. **Full UI Coverage**:
     - Localize all user-facing strings across: Login & SSO selector & Bootstrap Owner Setup, Sidebar navigation & breadcrumbs/headers, Overview (KPIs, quota/limit, personal vs global stats, provider usage bar), Models (list, filters, detail), Routing & Fallbacks (revisions, draft editor, candidates, publish), Providers & Keys (accounts, credential rotation/creation), Analytics & Logs (usage/audit filters, summaries, CSV export), Proxy Tokens (list, issue, revoke), IAM (Users, Groups, Roles, Policies Visual Builder & JSON Editor, Policy Simulator, managed policy labels/descriptions, action categories & condition labels), Account (principal info, password change, active sessions, language preference), Boundary states, empty states, buttons, badges, and client validation/status messages.
     - Keep technical identifiers (ARN patterns, action IDs such as `llm:InvokeModel` and `route:Invoke`, HTTP status codes, JSON policy keys, cookie/header names, API routes) untranslated.
     - Keep all backend API contracts and server-side error codes unchanged, mapping known error codes to localized UI messages where helpful.
- Out of scope:
  - Backend API payload schema changes, server-side response translation, or new external localization services/CDNs.
  - Translating repository documentation, commit messages, or server audit logs (all remain English per repository rules).
- User-visible behavior and API or data contract:
  - No API route or JSON schema changes.
  - Client-side `localStorage` stores only non-secret UI preferences (`iamrouter.locale` set to `'en'` or `'ko'` and `iamrouter.theme` set to `'system'`, `'light'`, or `'dark'`); no tokens, CSRF values, or credentials are ever stored in web storage.
  - `<html lang="...">`, `data-theme`, `data-theme-preference`, and `.dark` reflect the active locale and resolved theme.
- Permission, secret, usage, and audit effects:
  - No changes to authentication, authorization, secret handling, usage accounting, or durable audit behavior.
  - Strict CSP and `textContent`-only rendering remain enforced across `/management`, `/management.js`, `/management.css`, and shadcn assets.

## Design

- Proposed flow and affected components:
  - `src/management/i18n/types.ts`, `src/management/i18n/en.ts`, `src/management/i18n/ko.ts`, `src/management/i18n/core.ts`, `src/management/i18n/index.ts`: shared typed i18n module usable in Node, `esbuild` browser bundles, and React (`tsconfig.ui.json`).
  - `src/management/theme/index.ts`: shared System/Light/Dark theme controller persisting `iamrouter.theme`, listening to `prefers-color-scheme`, and updating `data-theme`, `data-theme-preference`, and `.dark`.
  - `src/management/builtin-management-browser.ts` & `src/management/builtin-management-css.ts`: embed the compiled `en`/`ko` dictionaries into `/management.js`, add the subtle unauthenticated login language toggle, resolve/persist locale (`iamrouter.locale`) and theme (`iamrouter.theme`), add high-contrast `:root[data-theme="dark"]` CSS variables, localize login/signup/SSO/footer DOM elements safely via `textContent` and attributes without losing form inputs, and pass `i18n` and `theme` adapters into `mountManagementDashboard(env)`.
  - `src/management/builtin-management-dashboard.ts`: accept optional `env.i18n` and `env.theme`, add self-contained translation helpers `tr`/`trErr` so `mountManagementDashboard.toString()` remains fully self-contained with zero module-scope references and zero unsafe DOM sinks, keep the console header and sidebar clean, add the dedicated Settings screen (`/settings`) with Language and Theme controls, and localize all 9 sections and IAM Visual/JSON builder + Simulator.
  - `src/management/shadcn/lib/preferences.tsx` & `src/management/shadcn/views/SettingsView.tsx`: React context provider (`PreferencesProvider`), `useI18n()` / `useTheme()` hooks backed by `src/management/i18n/` and `src/management/theme/`, and the dedicated Settings screen (`/settings`).
  - `src/management/shadcn/styles/globals.css`, `src/management/shadcn/App.tsx`, `src/management/shadcn/components/ProviderUsageBarCard.tsx`, `src/management/shadcn/views/*.tsx`: integrate `PreferencesProvider`, dark-mode OKLCH variables, `/settings` navigation entry, and localized strings across every view while keeping header and sidebar clean.
  - `test/builtin-management-launcher.test.ts`, `test/management-shadcn-ui.test.ts`, `test/account-self-service.test.ts`: refine web-storage assertions to allow non-secret `iamrouter.locale`/`iamrouter.theme` storage while continuing to forbid `sessionStorage`, unsafe HTML/eval sinks, and any secret/token/CSRF storage.
  - `test/management-i18n.test.ts`: comprehensive automated test suite covering dictionary parity, placeholder parity, static key usage and XSS-sink scans, locale/theme resolution and persistence, `document.documentElement` synchronization, DOM rendering/switching in `en` and `ko` without losing form state, React SSR verification, and review regression coverage.
- Alternatives considered and reason for the choice:
  - *Third-party i18n library (e.g. `i18next`)*: rejected because `scripts/build-management-browser.ts` forbids external npm dependencies in browser builds and `/management.js` ships as a strict self-contained asset under 1 MiB. A zero-dependency typed module gives strict compile-time key checking, tiny bundle size, and exact CSP compliance.
  - *Separate dictionaries for built-in console and shadcn workspace*: rejected because it duplicates translations and invites drift. Sharing `src/management/i18n/` guarantees consistent terminology and single-point key/placeholder parity verification.
- Open decisions and dependencies:
  - None.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Preserves all invariants in `docs/PRD.md`, `docs/acceptance.md`, and `docs/openrouter-compatibility.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/management-i18n.test.ts` testing:
    1. Key parity between `en` and `ko` dictionaries, non-empty values, and identical `{{placeholder}}` variable sets for every key.
    2. Locale normalization (`ko`, `ko-KR`, `ko_KR`, `en-US`, unknown) and resolution precedence (`localStorage` `iamrouter.locale` -> `navigator.languages`/`navigator.language` -> `'en'`).
    3. `createI18n` persistence to storage, `documentElement.lang` synchronization, subscriber notifications, interpolation, and known error-code translation.
    4. Built-in dashboard DOM rendering in both `en` and `ko`, live language switching preserving active view/form input/session state, and 0 unsafe DOM sinks.
    5. Served `/management` HTML and `/management.js` login screen localization and switching without losing typed form values.
    6. React shadcn workspace SSR/static rendering and `buildManagementShadcnAssets` verification with zero external URLs.
  - Run `node --experimental-strip-types --test test/management-i18n.test.ts` to record red failures before wiring UI localization.
- Additional success, denial, failure, and edge cases:
  - Storage throwing `SecurityError` (private browsing) degrades gracefully without breaking rendering.
  - Missing `navigator` or `documentElement` in minimal test harnesses falls back cleanly to `'en'`.
  - Unknown error codes fall back cleanly without leaking raw stack traces.
  - Existing tests (`test/builtin-management-dashboard-ui.test.ts`, `test/builtin-management-workflows-ui.test.ts`, `test/iam-policy-catalog-and-ui.test.ts`, `test/iam-ui-overview-icon.test.ts`, `test/management-shadcn-ui.test.ts`, `test/builtin-management-launcher.test.ts`) remain green.
- Smallest implementation expected to make the tests pass:
  - Step 1: Implement `src/management/i18n/` (`types.ts`, `en.ts`, `ko.ts`, `core.ts`, `index.ts`) and `src/management/theme/index.ts`.
  - Step 2: Wire login screen + CSS dark mode + built-in dashboard localization and Settings screen.
  - Step 3: Wire shadcn React `PreferencesProvider`, `SettingsView`, dark theme tokens, and all views/components.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build` (with reviewed entry)
  - `npm run management:workspace:build` (with temp `--output`)

## Delivery

- Implementation steps:
  1. Create issue `#1179`, branch `feat/1179-management-ui-i18n`, and record this plan.
  2. Audit all UI strings across Login, Built-in Dashboard, and shadcn Workspace and implement `src/management/i18n/`.
  3. Add `test/management-i18n.test.ts` and confirm failing red state for unwired UI integration.
  4. Implement Login + Built-in Dashboard localization and language switcher UI.
  5. Implement shadcn Workspace localization and language switcher UI.
  6. Run `npm run check`, `npm run management:build`, and `npm run management:workspace:build`.
  7. Open pull request on `Theorvane/IAMRouter` as `sjungwon03` and verify all 6/6 CI checks pass.
- Risks and rollback or recovery:
  - Risk: Translating English default strings could break existing test assertions expecting specific English phrases. Mitigation: default locale without Korean browser/storage preference is always `'en'`, and `en` dictionary values match existing expected English phrasing where tests assert exact strings.
  - Risk: Serializing the i18n dictionary into `/management.js` could trigger forbidden-word regexes in `test/builtin-management-launcher.test.ts` or exceed the 1 MiB asset budget. Mitigation: avoid forbidden keywords in dictionary content, verify asset byte size stays well under 1 MiB, and keep `mountManagementDashboard.toString()` self-contained.
- Verification evidence to include in the pull request:
  - Red/green test output for `test/management-i18n.test.ts`.
  - Clean `npm run check`, `npm run management:build`, and `npm run management:workspace:build` results.
  - PR head SHA with all 6/6 GitHub Actions checks green.
