# Implementation Plan: List-First `/providers` UX with Inline Settings & First-Class Custom Provider Flow

## Issue and problem

- Issue: `#1186`
- Problem and affected users: Operators managing dozens of connected provider accounts (e.g., 34+ imported accounts on live `/management#providers`) face a cluttered `/providers` screen dominated by a 42-card native catalog grid above the accounts table and a permanent registration form below it. Editing account metadata, quota caps, custom origins, and credentials is fragmented across separate inline panels, and creating or editing custom OpenAI-compatible providers lacks a streamlined first-class workflow.
- Current behavior and evidence:
  - `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/views/ProvidersView.tsx` render all 42 `PROVIDER_CATALOG` tiles inline above the accounts table, plus a full registration form at the bottom of the page.
  - `src/gateway/builtin-management-provider-accounts.ts` and `src/gateway/postgres-builtin-provider-accounts.ts` do not yet support updating `origin` on `custom` accounts, keyless mode on `custom` accounts, `TPM` quota unit, or deleting an account and its encrypted envelope.

## Scope and expected behavior

- In scope:
  - Backend provider-account custody enhancements (`src/providers/provider-catalog.ts`, `contracts/sql/management-provider-accounts.sql`, `src/gateway/builtin-management-provider-accounts.ts`, `src/gateway/postgres-builtin-provider-accounts.ts`):
    - Add `'TPM'` to `QUOTA_UNITS` (and classify it as a token quota unit in `isTokenQuotaUnit`).
    - Enable optional keyless mode (`keylessAllowed: true`, `authMechanism: 'keyless_or_api_key'`) for `custom` OpenAI-compatible providers, and reflect keyless vs encrypted credential state accurately in redacted metadata (`credentialConfigured: false`, `credentialKeyVersion: null` when keyless without API key; encrypted `'anonymous'` sentinel still stored in `provider_credential_envelopes`).
    - Allow optional `origin` field on `update` mutations strictly for `custom` providers, enforcing `isSafePublicHttpsOrigin` (blocking loopback, RFC1918 private IPs, metadata/link-local, non-HTTPS, credentials, and single-label hosts) while rejecting any origin change on pinned catalog providers.
    - Add audited `delete` mutation to `POST /management/v1/provider-accounts/write` that removes both the `management_provider_accounts` row and its `provider_credential_envelopes` envelope atomically inside the same durable-audit transaction.
  - Clean list-first `/providers` redesign in BOTH `src/management/builtin-management-dashboard.ts` (+ `src/management/builtin-management-css.ts`) and `src/management/shadcn/views/ProvidersView.tsx`:
    - Remove the 42-card catalog wall and permanent create form from the main `/providers` surface.
    - Top toolbar: search input (provider name, kind, account ID, label, origin), compact filter pills (`All`, `Enabled`, `Disabled`, `Custom`), and two crisp CTAs: `+ Add Provider` (searchable catalog picker modal across all 42 providers) and `+ Custom Provider` (streamlined custom OpenAI-compatible provider modal).
    - Scannable list/table rows showing: Provider name & account ID/label (+ origin for custom), Type badge (`Free` / `Custom` / `Pay-as-you-go` / `Keyless`), Key status (`Encrypted · keyVersion` or `Keyless`), Quota cap summary (`1,500 RPD` or `Unlimited`, plus cooldown indicator if active), Quick Enable/Disable toggle, and inline `Settings` button plus quick `Rotate Key` and `Delete` actions.
    - Inline expandable `Settings` panel directly below the selected row (no page navigation, no form reset) supporting immediate editing of display label, enabled status, quota cap (limit, unit including `RPD`/`TPD`/`RPM`/`TPM`, reset policy, or clear to Unlimited), custom HTTPS origin (for `custom` providers only), write-only credential rotation (with Cloudflare Account ID when `requiresAccountId`, and keyless toggle when `keylessAllowed`), cooldown clearing, and two-step delete confirmation.
    - Streamlined `+ Custom Provider` modal with Display Name, auto-slugged/editable Account ID, Public HTTPS Origin (with client + server SSRF validation), write-only API Key or optional keyless toggle, and optional quota cap.
  - Full `en`/`ko` i18n key parity (`src/management/i18n/en.ts`, `src/management/i18n/ko.ts`), crisp neutral white/zinc Light mode (`#fafafa` canvas, `#ffffff` cards, `#f4f4f5` muted/hover surfaces, `#e4e4e7` borders, `#18181b` / `#71717a` ink) with purple (`#773ed5` / `#5f2fb0`) strictly reserved for highlights/accents matching Dark mode, zero light leaks in dark mode, stock shadcn geometry, strict CSP (zero inline `style=` attributes), and zero XSS sinks.
- Out of scope:
  - Changes to Overview quota summary layout or gateway inference activation policy.
  - External OAuth redirect callbacks or arbitrary caller-supplied runtime URLs.
- User-visible behavior and API or data contract:
  - `POST /management/v1/provider-accounts/write`: backward-compatible for all existing `create`, `update`, `rotate-credential`, `set-enabled`, and `set-cooldown` payloads; adds optional `origin` on `update`, `keyless: true` support on `custom`, `TPM` quota unit, and `{ action: 'delete', accountId }`.
  - Redacted responses never expose secrets, wrapping keys, or `credentialRef`.
- Permission, secret, usage, and audit effects:
  - All provider-account writes remain gated by `routing:WriteConfiguration`, same-origin headers, and CSRF token verification, with durable audit rows in `management_provider_account_audit` (including `'delete'` and denied/invalid outcomes).
  - Secret inputs clear immediately on submit and are never rendered into DOM, logs, or audit payloads.

## Design

- Proposed flow and affected components:
  1. `src/providers/provider-catalog.ts`: add `'TPM'` to `QUOTA_UNITS` & `isTokenQuotaUnit`, enable `keylessAllowed: true` & `authMechanism: 'keyless_or_api_key'` on `custom`.
  2. `contracts/sql/management-provider-accounts.sql`: allow `'TPM'` in `quota_unit` check and `'delete'` in audit `operation` check.
  3. `src/gateway/builtin-management-provider-accounts.ts` & `src/gateway/postgres-builtin-provider-accounts.ts`: add optional `origin` validation on `update` (SSRF-checked for `custom`, pinned for catalog kinds), `delete` action with atomic envelope deletion + durable audit, and accurate keyless redaction metadata (`credentialConfigured: false`, `credentialKeyVersion: null` for anonymous keyless entries).
  4. `src/management/i18n/en.ts` & `src/management/i18n/ko.ts`: add all new list-first toolbar, filter pill, inline settings, custom provider modal, catalog picker modal, and delete confirmation strings with strict key & placeholder parity.
  5. `src/management/builtin-management-dashboard.ts` & `src/management/builtin-management-css.ts`: list-first `/providers` table, quick switch toggle, inline expandable settings row, accessible modal dialogs for `+ Add Provider` catalog picker and `+ Custom Provider`, and neutral dark/light CSS with zero light leaks or inline styles.
  6. `src/management/shadcn/views/ProvidersView.tsx`: matching Radix/shadcn list-first table, `Switch` quick toggle, inline expandable settings row, and Radix `Dialog` modals for `+ Add Provider` and `+ Custom Provider`.
- Alternatives considered and reason for the choice:
  - Navigating to a dedicated `/providers/:id` subpage was rejected because operators with 34+ accounts lose their filter/search and scroll context when tweaking multiple accounts; an inline expandable row panel keeps list context intact with zero page navigation.
  - Keeping all 42 catalog cards collapsed in an accordion on the main page was rejected in favor of a dedicated `+ Add Provider` searchable modal and a separate `+ Custom Provider` direct CTA so the primary `/providers` surface stays laser-focused on managing registered accounts.
- Open decisions and dependencies:
  - None; all backend custody, SSRF, IAM, CSP, and design system invariants are already settled in the repository.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - `contracts/sql/management-provider-accounts.sql`
  - `contracts/encrypted-provider-storage.md`
  - `docs/plans/1184-freellmapi-providers-quota-overview.md`

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Backend integration & unit tests in `test/provider-quota-overview.test.ts` and `test/free-tier-provider-catalog.test.ts`: test custom provider creation with `keyless: true`, updating `custom` provider `origin` (valid public HTTPS succeeds; loopback/private IP rejected with 400), rejecting `origin` override on pinned catalog provider (`groq`) with 400, setting `TPM` quota unit, and `delete` action (200, removes row + envelope, records durable audit, 404 on repeat, 403 for unauthorized member). Expected red: `TPM`, `custom` keyless, `update.origin`, and `delete` are rejected by current schema/adapter.
- Additional success, denial, failure, and edge cases:
  - UI/DOM & SSR tests in `test/overview-quota-ui.test.ts` and `test/builtin-management-workflows-ui.test.ts`:
    - Verify zero 42-card catalog wall on initial `/providers` render (both built-in and shadcn).
    - Verify search across name/kind/accountId/origin and filter pills (`All`, `Enabled`, `Disabled`, `Custom`).
    - Verify quick enable/disable toggle (`set-enabled`), inline `Settings` panel editing label/enabled/quota/custom origin/key rotation (including Cloudflare Account ID) without losing context, and two-step `Delete` confirmation.
    - Verify `+ Custom Provider` modal: auto-slugging Account ID from Display Name, client-side SSRF/private-IP/non-HTTPS rejection, keyless toggle, encrypted API key submission (and immediate secret clearing), and optional quota cap.
    - Verify `+ Add Provider` modal: search filter + all 42 catalog entries rendered without truncation + selecting a provider opens its prefilled connect form.
    - Verify `en`/`ko` i18n key parity, zero inline `style=` attributes, and dark-mode CSS guards.
- Smallest implementation expected to make the tests pass:
  - Backend catalog/SQL/port updates -> green backend tests -> i18n + built-in dashboard/CSS + shadcn `ProvidersView` -> green UI/i18n/design-system tests.
- Refactoring and full-check commands:
  - `npm run format`
  - `npm run check`
  - `npm run management:build`
  - `npm run management:workspace:build`

## Delivery

- Implementation steps:
  1. Add failing backend tests for custom keyless, custom origin update/SSRF, catalog origin pinning on update, `TPM` quota unit, and `delete` action (red), then implement backend changes (green).
  2. Add/update UI, SSR, and i18n tests for the list-first `/providers` redesign, inline settings, custom provider modal, and catalog picker modal (red).
  3. Implement `en`/`ko` i18n dictionaries, built-in dashboard + CSS redesign, and shadcn `ProvidersView` redesign (green).
  4. Run `npm run format`, `npm run check`, `npm run management:build`, and `npm run management:workspace:build`.
  5. Open PR on `Theorvane/IAMRouter` and verify all 6/6 CI checks are green.
- Risks and rollback or recovery:
  - Existing production databases created from the earlier SQL contract may need `ALTER TABLE` to relax `quota_unit` / audit `operation` check constraints if adding `TPM` or `delete`; `contracts/sql/management-provider-accounts.sql` is the offline contract source of truth and remains backward-compatible with all existing rows.
  - New built-in CSS classes must not leak light surfaces in dark mode; every surface rule uses semantic tokens or explicit `:root[data-theme="dark"]` overrides verified by `test/management-design-system.test.ts`.
- Verification evidence to include in the pull request:
  - Red/green test output for backend custody/SSRF/delete tests and built-in/shadcn UI/SSR/i18n tests.
  - Clean `npm run check`, `npm run management:build`, and `npm run management:workspace:build` outputs.
  - 6/6 green CI checks on the PR head SHA.
