# Restore copyable external-client curl example in Playground

## Issue and problem

- Issue: `#1223` (Refs `#1211`)
- Problem and affected users: removing the legacy `src/management/self-service-panel.ts` controller in `#1220` also deleted its `guidance()` section (old lines 1536–1575), leaving operators without a copyable external-client `curl` example or scoped proxy-token / inference-IAM guidance alongside the selected router or model ID in either management console.
- Current behavior and evidence: `docs/PRD.md` and `docs/acceptance.md` still promise scoped proxy-token guidance and a copyable external chat example for the selected ID, and PR `#1220` review `6489035972` noted the missing example as an optional P3 follow-up. Neither console renders a copyable `curl` snippet in `src/management/playground-panel.ts`.

## Scope and expected behavior

- In scope:
  - Restore a compact, read-only, copyable external-client `curl` example and concise scoped proxy-token / inference-IAM guidance in the shared Playground controller (`src/management/playground-panel.ts`) so both the built-in `/management` console and the React/shadcn workspace receive it automatically.
  - Add minimal token-based CSS in `src/management/playground-css.ts` supporting light/dark/7-theme palettes and desktop/mobile widths without horizontal overflow.
  - Add minimal additive English and Korean i18n keys in `src/management/i18n/en.ts` and `src/management/i18n/ko.ts`.
  - Add TDD regression tests in `test/playground-panel.test.ts`.
- Out of scope:
  - Any backend gateway, routing, IAM, database, or deployment changes.
  - Any edits to `src/gateway/lxc125-gateway-deployment.ts`, `src/gateway/self-service-models.ts`, `src/management/model-router-panel.ts`, or `src/management/shadcn/views/SelfServicePanel.tsx`.
  - Issuing, displaying, or interpolating real proxy tokens or provider credentials.
- User-visible behavior and API or data contract:
  - In Playground settings (when `state === 'ready'` and a validated callable router or model is selected), display a read-only **External API access** section containing:
    - Concise inference-IAM and scoped proxy-token guidance (`llm:InvokeModel` on router and candidate models, `llm:UseProvider` on each account, issuing a scoped token in Proxy Tokens, and noting administrators do not bypass inference IAM).
    - A read-only `<pre>` displaying `Base URL: https://llm.sanhouse.kr/v1`, `Authorization: Bearer <proxy-token>`, and the single-line `curl` command targeting the selected router or model ID (`stream: false`).
    - Concise endpoint guidance distinguishing `/v1` for external Bearer clients from `/api/v1` (which may sit behind deployment Authelia/SSO protection, where an SSO session is not a proxy token) and noting nonstream chat scope.
    - A Copy button (when `env.copy` is provided) that copies the `curl` command, announces copy success/failure, and updates its label.
  - The example updates immediately when the selected target changes, when switching conversations, when a reload replaces an unavailable target, or when switching locale (`en`/`ko`). It is withheld whenever Playground has no validated callable target (`state !== 'ready'`).
- Permission, secret, usage, and audit effects:
  - Purely informational UI; makes no network requests, relaxes no IAM/CSRF/limit checks, and never renders or stores real tokens or credentials.
  - Preserves strict CSP (no `innerHTML`, no inline styles) and self-contained `toString()` serialization for `/management.js`.

## Design

- Proposed flow and affected components:
  - Add an `apiExample()` helper inside `mountPlaygroundPanel` in `src/management/playground-panel.ts` and render it at the end of `renderSettings()` when `state === 'ready'` and `target()` is defined.
  - Serialize the JSON request body with `JSON.stringify({ model: chosen.id, messages: [{ role: 'user', content: 'Hello' }], stream: false })` and POSIX single-quote escape (`replaceAll("'", "'\\''")`), rendering all strings strictly through `.textContent`.
  - Keep `'https://llm.sanhouse.kr/v1'` as an exact literal (`externalBase`) so existing strict URL allowlist checks on `/management.js` remain satisfied.
  - Style `.pg-api` and `.pg-api-pre` in `src/management/playground-css.ts` using only existing `--ds-*` design tokens (`--ds-line`, `--ds-surface-sunken`, `--ds-ink`) with `white-space: pre-wrap`, `overflow-wrap: anywhere`, and `overflow-x: auto`.
- Alternatives considered and reason for the choice:
  - Rendering inside the chat thread or composer was rejected because it would clutter active conversations and duplicate across empty/non-empty states; the Settings rail already owns target selection and scrolls cleanly on desktop and mobile.
  - Re-creating separate React/built-in components was rejected because both consoles already share `mountPlaygroundPanel` and `playgroundStylesheet`.
- Open decisions and dependencies:
  - None. Existing `docs/PRD.md`, `docs/acceptance.md`, and `contracts/self-service-models.md` already specify this behavior.

## TDD plan

- First behavior-focused test and expected red result:
  - Add a regression test in `test/playground-panel.test.ts` mounting Playground with routers and models (including serialized `alone(mountPlaygroundPanel)`), asserting the read-only `<pre>` shows `Base URL: https://llm.sanhouse.kr/v1`, `Authorization: Bearer <proxy-token>`, and the selected target ID in the `curl` command, updates when selection changes, copies the exact `curl` command, escapes untrusted IDs safely without DOM injection or single-quote breakout, switches cleanly between `en` and `ko`, and withholds the example when no validated target is ready. Expected red failure before implementation: missing `api-example` / `copy-api-example` controls and missing `curl` example text.
- Additional success, denial, failure, and edge cases:
  - Copy failure updates button feedback and live announcement without throwing.
  - Display names vs API IDs: the `curl` payload always uses `target.id`, not `displayName`.
  - Denied/empty/readonly/loading states omit the `curl` example.
- Smallest implementation expected to make the tests pass:
  - Add i18n keys in `src/management/i18n/en.ts` and `ko.ts`, CSS rules in `src/management/playground-css.ts`, and `apiExample()` in `src/management/playground-panel.ts`.
- Refactoring and full-check commands:
  - Focused tests: `test/playground-panel.test.ts`, `test/management-i18n.test.ts`, `test/management-design-system.test.ts`, `test/management-jev-config.test.ts`, `test/phase1-routing-console-ui.test.ts`.
  - Full checks: `npm run typecheck`, `npm run lint`, `npm run management:build`, `npm run management:workspace:build`, `python3 scripts/check.py`, `npm run compatibility:check`, `npm run check`.

## Delivery

- Implementation steps:
  1. Write this plan.
  2. Add failing TDD regression tests in `test/playground-panel.test.ts` and confirm red output.
  3. Add additive `en`/`ko` i18n keys, token-only CSS, and `apiExample()` in `src/management/playground-panel.ts`.
  4. Verify green tests, management builds, and full `npm run check`.
  5. Commit on `fix/1223-external-curl-example`, push with pinned `sjungwon03` token, and open PR targeting `main`.
- Risks and rollback or recovery:
  - Low risk: UI-only additive change with no migrations, persisted data, or backend changes. Reverting the commit cleanly removes the section.
- Verification evidence to include in the pull request:
  - Red/green test output, focused and full `npm run check` results, management build results, and observed CI status.
