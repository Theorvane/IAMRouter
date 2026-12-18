# Implementation Plan: Native Free-Tier LLM Provider Catalog, Account Connection Flows, and Finalized Overview Usage & Remaining Quota UI

## Issue and problem

- Issue: `#1184`
- Problem and affected users: Administrators and workspace operators currently can register only four provider kinds (`openai`, `anthropic`, `google`, `openrouter`) in `/providers`, have no native onboarding flows or per-account quota-cap configuration for free-tier LLM providers, and lack the finalized Overview Usage & Remaining Quota UI (`iamrouter-quota-overview-final-v2.html`) showing free-tier capacity consumption and remaining quota across both the built-in management console and the shadcn/Radix workspace.
- Current behavior and evidence:
  - `src/gateway/builtin-management-provider-accounts.ts` restricts `ProviderAccountKind` to `'openai' | 'anthropic' | 'google' | 'openrouter'` and stores only `accountId`, `providerKind`, `label`, `origin`, `enabled`, and encrypted credentials with no billing tier, auth mechanism, quota unit/limit, reset policy, or cooldown metadata.
  - `src/management/overview-summary.ts` computes aggregate usage KPIs and principal reservation limits but does not aggregate per-provider token/request usage with free-tier capacity pools or quota-limited provider account remaining balances.
  - `src/management/builtin-management-dashboard.ts` and `src/management/shadcn/views/OverviewView.tsx` show a single provider usage bar without an `All usage` vs `Free only` capacity view and without a clean top-to-bottom horizontal bar-list Remaining Quota panel.
  - `src/management/shadcn/App.tsx` does not yet expose a native `ProvidersView` at `/providers`.

## Scope and expected behavior

- In scope:
  - Native provider catalog (`src/providers/provider-catalog.ts`) covering FreeLLMAPI free-tier LLM providers alongside standard providers (42 native definitions including OpenAI, Anthropic, Google AI Studio, OpenRouter, Groq, Cerebras, NVIDIA NIM, Mistral, Cohere, Cloudflare Workers AI, HuggingFace Router, Ollama Cloud, Zhipu AI, Puter, Pollinations, Kilo Gateway, OVHcloud AI Endpoints, AI Horde, LLM7, Routeway, Requesty, NavyAI, xKiro, SEA-LION, IteraCompute, onomeo, SiliconFlow, LongCat, ModelScope, UnoRouter, OrcaRouter, cheapllm.shop, LLM.kiwi, PowerTokens, BazaarLink, Aion Labs, Typhoon, Zro, ElectronHub, OpenCode Zen, Codex Account, and Custom OpenAI-compatible) with canonical HTTPS origins, API paths, auth/onboarding mechanisms (`api_key`, `oauth_token`, `oauth_device`, `account_session`, `account_id_token`, `keyless_or_api_key`), default free-tier quotas (RPD/TPD/RPM/window), and reset policies (`midnight_utc`, `midnight_pt`, `rolling_24h`, `rolling_5h`, `rolling_1h`, `rolling_1m`, `weekly_utc`, `monthly_utc`).
  - Strict origin-pinned OpenAI-compatible free-tier transport adapter (`src/providers/free-tier-openai-compat.ts`) supporting API keys, Cloudflare Account ID + API Token, OAuth/account-session tokens, keyless-optional anonymous sentinels, provider-specific headers and single-tool-call enforcement, and safe rate-limit header observation parsing.
  - Extended encrypted provider-account metadata and write actions (`contracts/sql/management-provider-accounts.sql`, `src/gateway/builtin-management-provider-accounts.ts`, `src/gateway/postgres-builtin-provider-accounts.ts`), plus read-only `GET /management/v1/providers/catalog` for native onboarding UI metadata. All secrets remain write-only in `provider_credential_envelopes` via AES-256-GCM; no FreeLLMAPI-import product UI menu is added.
  - Extended `GET /management/v1/overview` payload (`src/management/overview-summary.ts`) with IAM-scoped `providerUsage` (`All usage` + `Free only` capacity pool) and `providerQuotas` (only quota-limited free-tier, account-plan, and user-capped accounts; unlimited pay-as-you-go accounts excluded; includes live cooldown/reset countdown metadata).
  - Finalized Overview Usage & Remaining Quota UI matching `iamrouter-quota-overview-final-v2.html` in both the built-in `/management` dashboard (`src/management/builtin-management-dashboard.ts`, `src/management/builtin-management-css.ts`) and the shadcn/Radix workspace (`src/management/shadcn/components/ProviderUsageBarCard.tsx`, `src/management/shadcn/components/RemainingQuotaCard.tsx`, `src/management/shadcn/views/OverviewView.tsx`, `src/management/shadcn/views/ProvidersView.tsx`, `src/management/shadcn/App.tsx`).
  - Full `en`/`ko` i18n key parity (`src/management/i18n/en.ts`, `src/management/i18n/ko.ts`), neutral dark/light theme compliance (zero light leaks in dark mode), strict CSP (zero inline `style="..."` attributes), and zero XSS sinks.
- Out of scope:
  - Automatic live inference activation or bypassing IAM authorization / approved-destination registration.
  - Third-party OAuth client secrets, live external OAuth redirects to untrusted hosts, or a "FreeLLMAPI import" product menu.
  - Replacing existing principal-level durable reservation enforcement.
- User-visible behavior and API or data contract:
  - `GET /management/v1/providers/catalog`: returns authenticated read-only native provider definitions (no secrets).
  - `GET /management/v1/provider-accounts` & `POST /management/v1/provider-accounts/write`: backward-compatible with existing payloads; adds optional `authMechanism`, `billingTier`, `quotaUnit`, `quotaLimit`, `quotaResetPolicy`, `cooldownUntilMs`, `keyless`, and `set-cooldown` / `clear-cooldown` actions while strictly redacting all credentials and `credentialRef`.
  - `GET /management/v1/overview`: preserves all existing `kpis`, `quota`, `topModels`, and `recentActivity` fields and adds `providerUsage` and `providerQuotas`.
- Permission, secret, usage, and audit effects:
  - Deny by default; explicit Deny overrides Allow.
  - Provider account reads/writes require `routing:ReadConfiguration` / `routing:WriteConfiguration` with CSRF, same-origin, and durable audit in `management_provider_account_audit`.
  - Overview `providerUsage` obeys existing `usage:ReadAll` (admin) vs `usage:ReadSelf` (strictly `principal_id = actor.id`) isolation; `providerQuotas` is gated on `usage:ReadAll` or `routing:ReadConfiguration` so unprivileged principals never see organization provider account identifiers.
  - All provider credentials (API keys, OAuth/account-session tokens, Cloudflare Account ID + token) are stored write-only encrypted via `createEncryptedProviderStore` (AES-256-GCM) and never returned in responses, logs, or audit events.

## Design

- Proposed flow and affected components:
  1. `src/providers/provider-catalog.ts`: pure catalog, reset window calculation (`midnight_pt`, `midnight_utc`, rolling windows), and quota status evaluator (`ok` / `warn` / `out`).
  2. `src/providers/free-tier-openai-compat.ts`: pure/pinned OpenAI-compatible adapter for cataloged free-tier providers with auth framing, single-tool-call enforcement, and rate-limit header parser.
  3. `contracts/sql/management-provider-accounts.sql`, `src/gateway/builtin-management-provider-accounts.ts`, `src/gateway/postgres-builtin-provider-accounts.ts`, `src/gateway/builtin-management-operations.ts`, `src/gateway/builtin-management-http.ts`, `src/gateway/builtin-management-server.ts`: expanded catalog kinds, onboarding & quota columns, `GET /management/v1/providers/catalog`, and strict redaction.
  4. `src/management/overview-summary.ts`: aggregates `providerUsage` (All usage + Free capacity pool) and `providerQuotas` (quota-limited accounts only, combining DB usage, account caps, and live cooldowns).
  5. `src/management/builtin-management-dashboard.ts`, `src/management/builtin-management-css.ts`: finalized Overview stacked bar (`All usage` / `Free only`) + Remaining Quota v5 bar-list rows + native `/providers` catalog picker, onboarding flows, and quota cap editor.
  6. `src/management/shadcn/components/ProviderUsageBarCard.tsx`, `src/management/shadcn/components/RemainingQuotaCard.tsx`, `src/management/shadcn/views/OverviewView.tsx`, `src/management/shadcn/views/ProvidersView.tsx`, `src/management/shadcn/App.tsx`, `src/management/shadcn/lib/provider-usage.ts`: matching Radix/shadcn implementation with strict CSP SVG bars (zero `style="..."`).
  7. `src/management/i18n/en.ts`, `src/management/i18n/ko.ts`: full key and placeholder parity.
- Alternatives considered and reason for the choice:
  - Using inline `style="width: ...%"` for bar segments was rejected because IAMRouter enforces `style-src 'self'` strict CSP; SVG `<rect>` segments with `viewBox="0 0 1000 H"` and Tailwind/CSS classes deliver pixel-accurate proportional widths with zero inline styles.
  - Exposing an external "FreeLLMAPI import" wizard was rejected per owner approval; all free-tier providers are first-class native IAMRouter provider definitions inside `/providers`.
- Open decisions and dependencies:
  - Live interactive OAuth redirect callbacks (requiring organization-registered OAuth client apps and callback URLs) remain out of scope; native guided OAuth/device-flow/account-session token onboarding stores tokens write-only in the existing AES-256-GCM envelope store.
  - Production inference activation for encrypted provider envelopes remains governed by independent opt-in authorization (`contracts/encrypted-provider-storage.md`).
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - `contracts/sql/management-provider-accounts.sql`
  - `contracts/encrypted-provider-storage.md`

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - `test/free-tier-provider-catalog.test.ts`: verifies native provider catalog completeness, HTTPS origin invariants, Pacific/UTC midnight and rolling reset calculations, quota status thresholds (`ok` / `warn` / `out`), and `createOpenAiCompatibleProviderAdapter` auth framing (API key, Cloudflare `accountId:token`, keyless anonymous sentinel, NVIDIA `forceSingleToolCall`, SSRF/origin rejection, and 429 `Retry-After` + rate-limit header parsing). Expected red: modules do not exist yet.
- Additional success, denial, failure, and edge cases:
  - `test/provider-quota-overview.test.ts`: PGlite integration tests for expanded `management_provider_accounts` (free-tier defaults, user-capped PAYG, keyless anonymous, Cloudflare accountId+token, cooldown tracking, encrypted envelope round-trip, secret redaction, CSRF/IAM denial), `GET /management/v1/providers/catalog`, and `GET /management/v1/overview` (`All usage` vs `Free only` capacity pool, excluding unlimited PAYG from `providerQuotas`, user-scoped isolation for non-admin principals).
  - UI/DOM, i18n parity, strict CSP (zero `style="..."`), and dark-mode CSS guard tests across both built-in dashboard and shadcn workspace (SSR + DOM tests).
- Smallest implementation expected to make the tests pass:
  - Implement catalog + adapter -> provider custody + overview summary -> built-in UI + CSS -> shadcn UI + i18n -> verify all existing and new tests.
- Refactoring and full-check commands:
  - `npm run format`
  - `npm run check`
  - `npm run management:build`
  - `npm run management:workspace:build`

## Delivery

- Implementation steps:
  1. Write failing catalog and free-tier adapter tests (red), then implement `src/providers/provider-catalog.ts` and `src/providers/free-tier-openai-compat.ts` (green).
  2. Write failing provider-account quota/onboarding and overview API tests (red), then update SQL contract, provider-account port, HTTP routes, and `overview-summary.ts` (green).
  3. Update built-in dashboard Overview & Providers views + dark/light CSS with DOM and CSS guard tests.
  4. Update shadcn workspace Overview (`ProviderUsageBarCard`, `RemainingQuotaCard`), add `ProvidersView`, update preview fixtures and `en`/`ko` dictionaries, and add SSR/UI/i18n tests.
  5. Run full `npm run check`, `npm run management:build`, and `npm run management:workspace:build`; open PR and verify 6/6 CI checks green.
- Risks and rollback or recovery:
  - Expanding `management_provider_accounts` columns could affect existing test harnesses if backward compatibility is broken; keeping all new columns nullable or defaulted and keeping `create`/`update` payloads backward-compatible prevents regressions.
  - Adding new CSS rules to `builtin-management-css.ts` could trigger the dark-theme leak guard in `test/management-design-system.test.ts`; every surface rule uses semantic CSS tokens or an explicit `:root[data-theme="dark"]` override.
- Verification evidence to include in the pull request:
  - Red/green test output for new unit, API, integration, i18n, dark-mode, and UI/DOM tests.
  - Clean `npm run check`, `npm run management:build`, and `npm run management:workspace:build` outputs.
  - 6/6 green GitHub Actions CI checks on the PR head SHA.
