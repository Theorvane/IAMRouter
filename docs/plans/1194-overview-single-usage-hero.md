# Implementation Plan: Deduplicated Overview With a Single Usage and Free-Quota Hero Card

## Issue and problem

- Issue: `#1194`
- Problem and affected users: Operators and members see token usage twice on Overview. The top of the page shows a request/token KPI block and a "Token Usage by Provider" stacked bar, and the lower part shows the same token usage again next to the free-tier remaining quota list (plan [#1184](1184-freellmapi-providers-quota-overview.md)). Both the built-in `/management` console and the shadcn workspace have this duplication.
- Current behavior and evidence: `renderOverview()` in `src/management/builtin-management-dashboard.ts` stacks a request-quota card, four token/request KPIs, top models and activity tables, the usage bar card, the remaining-quota card, a recent-usage table, and a models snapshot. `src/management/shadcn/views/OverviewView.tsx` stacks the overview KPI card, four stat cards (with token usage again), `ProviderUsageBarCard`, `RemainingQuotaCard`, a usage/quota card with a third token summary, and a models table.

## Scope and expected behavior

- In scope (owner-approved mockup `iamrouter-overview-redesign-mockup.html`):
  1. **Row 1: compact 4-KPI strip.** It shows numbers and status pills only, with no chart.
     - Active providers: enabled / total provider accounts, a status pill, and a quota-limited vs unlimited split. The data comes from `GET /management/v1/provider-accounts` and is shown to administrators only. Self-scoped users get a "managed by administrator" state and no fetch.
     - 24h requests: request count, success-rate pill, average latency, and fallback attempts (attempts beyond the first per request ID) from the new `kpis.window24h`. It is marked "partial" when the 2,000-record read bound truncates the window. When a reservation request quota or budget is configured, it also shows a compact `Request quota used / limit · remaining left` line (and one budget line per currency), so members keep their self-service quota without a separate quota card.
     - Free quota remaining: remaining % of the free capacity pool, a remaining-amount pill, and used / total capacity with its unit.
     - Routing and Jev Choice: `Live` (Jev configured and at least one published Jev route), `Configured` (published routes without live Jev), or `Off` (no published configuration), plus the active-route count and the Jev origin when configured.
  2. **Row 2: unified hero card.** The title is "Token usage and free quota" and the header has the segmented toggle "All usage / Free only".
     - All usage: a stacked bar of the top four providers plus an "others" bucket, the total token summary, and a legend.
     - Free only: used free capacity drawn against the total free capacity, with remaining capacity shown as the empty track, a legend, and a remaining-capacity legend item.
     - A divider, then the integrated **Quota-limited providers** bar list with the filter pills `All (n)` / `Near limit ≥80% (n)` / `Exhausted · cooldown (n)`. Each row shows the name, reset schedule, progress bar (used share), used / cap, remaining %, and a status pill. Rows are sorted by lowest remaining first.
  3. **Row 3: two-column operational pulse.**
     - Active routes and fallback status: up to three published routes with alias, strategy, candidate chain, and a status pill. It links to Routing (shown only when the Routing view is allowed). A meta line keeps `Published rev N · Publication ≠ activation`, so a `Live` KPI never implies runtime activation.
     - Recent events and alerts: quota alerts (exhausted, cooldown, ≥80%) from `providerQuotas`, then failed recent requests from `recentActivity`. It links to History and shows an empty state when there are no events.
- Removed from Overview: the duplicated top token KPI block, the request-quota tile card (its figures move into the 24h KPI), the top-models and recent-activity tables, the recent-usage table, the models snapshot, the capability-boundary badge card, and the remaining-quota sort control. History, Models, Routing, and Settings still provide the detail views. The capability-boundary badges have no other surface yet; per-card not-available states remain honest.
- Out of scope: new persistence, new audit reads on Overview, changes to provider-account or routing APIs, and live provider health.
- API contract: `GET /management/v1/overview` keeps every existing field and adds `kpis.window24h = { requests, attempts, succeeded, failed, successRatePct, avgLatencyMs, fallbackAttempts, truncated }`. It is computed from the same IAM-scoped bounded record read (`LIMIT 2000`). `truncated` is true when the read hit the bound and the oldest returned record is still inside the 24-hour window.
- Permission, secret, usage, and audit effects: No new permission paths. `window24h` uses the records the caller can already read: global for administrators, `principal_id = actor.id` for self scope. `providerQuotas` stays admin-only (unchanged). The provider-account KPI is fetched only when the session reports the `providerAccounts` capability and the user is an administrator. Self-scoped events never include principal identifiers. No secrets, tokens, or prompt bodies are rendered.

## Design

- Shared pure helpers (`src/management/overview-dashboard-model.ts`) are used by both UIs so filters and summaries stay identical: `classifyQuotaRow`, `filterQuotaRows`, `countQuotaFilters`, `summarizeFreePool`, `buildUsageSegments`, `summarizeRoutes`, `buildRecentEvents`, `summarizeProviderAccounts`, and `resolveRoutingState`.
- Built-in console: `renderOverview()` is rewritten into the three rows above with new `ov2-*` CSS classes in `builtin-management-css.ts`. These use scoped light tokens (`#fafafa`/`#ffffff`/`#f4f4f5`/`#e4e4e7`, purple `#773ed5` accents) and dark overrides (`#09090b`/`#131316`/`#18181b`/`#27272a`, purple `#8b5cf6`) inside the dark-theme section, so the system-dark fallback covers them. Bars are SVG geometry with class-based fills, so there are no inline styles. `mountManagementDashboard` is serialized with `Function.prototype.toString()` and cannot import, so it inlines helpers equivalent to the shared model. The shared fixtures in `test/overview-redesign-ui.test.ts` and `test/overview-dashboard-model.test.ts` pin both to the same counts and classifications. The dashboard loads provider accounts on Overview only for admin sessions with the `providerAccounts` capability.
- shadcn: `OverviewView.tsx` is rebuilt from a new `OverviewKpiStrip`, a new `UsageQuotaHeroCard` (replacing the deleted `ProviderUsageBarCard` and `RemainingQuotaCard`), and a new `OverviewPulseCards`. It reads routing with `readOwnedConfiguration` (publication, then published revision) and passes `isAdmin`, `providerAccountsEnabled`, Jev state, and Routing visibility from `App.tsx`. Chart series, meter tracks, and highlights use new semantic tokens in `ds/tokens.css` (`chart-1..5`, `meter-track`, `highlight`, `highlight-soft`, `highlight-ink`) with the mockup's light and dark values. The design-system hex-colour guard now also covers `components/`.
- Alternatives considered: deriving 24h requests from the 100-row usage page in the browser. It was rejected because it undercounts silently. Labeling the all-time KPIs as "24h" was rejected as dishonest.
- Open decisions: none. A real fallback-event audit feed for the events card remains a later option and is not implied here.

## TDD plan

- First red tests:
  - `test/overview-redesign-ui.test.ts` (built-in fake DOM): exactly one `[data-ov2="hero"]`, no `data-overview-umode` outside the hero, no legacy `dash-quota-grid`/`Top models` blocks, four `data-ov2-kpi` entries, quota filter pills `all/near/exhausted` with correct rows, the All/Free toggle switching the summary, a self-scope session that never requests provider accounts and shows no quota rows or principal IDs, zero `style` attributes, and Korean labels after a locale switch.
  - The same file's shadcn SSR cases: `OverviewKpiStrip`, `UsageQuotaHeroCard`, and `OverviewPulseCards` render in en/ko with no `style=`, and the hero renders the filter pills and both modes.
  - `test/provider-quota-overview.test.ts`: `kpis.window24h` counts only in-window scoped records, computes fallback attempts, and sets `truncated` at the bound.
  - Model unit tests for the filter classification (≥80% near, exhausted/cooldown).
  - i18n parity is covered by the existing `management-i18n.test.ts`, plus an assertion that every new `overview.v2.*` key exists in both locales.
- Update existing tests that asserted the removed sort control, the old `free` quota filter, or the old card titles.
- Full check commands: `npm run check`, `npm run management:build`, and `npm run management:workspace:build`.

## Delivery

- Steps: plan, red tests, server `window24h`, shared model, built-in renderer and CSS, shadcn components, i18n, test updates, full checks, PR.
- Risks: Removing Overview tables could surprise users who used them as shortcuts. History and Models still provide them, and the pulse cards link there. The 2,000-record bound can make the 24h count partial; this is surfaced through `truncated`.
- Verification evidence: red/green test output, `npm run check`, both builds, and CI on the PR.

## PR #1196 review follow-up

- Preserve the existing owner-approved behavior; no new domain or architecture decision is required.
- Classify near-limit quotas at 80% used independently of the legacy server warning at 75%; retain exhausted and cooldown precedence. Cover actual server evaluator output, filters, and alerts.
- Treat either publication-read or published-revision-read failure as unavailable in both built-in routing surfaces; retain workspace unavailable rendering.
- Keep cumulative chart allocation within the 1,000-unit track and retain every positive provider and the others bucket in legend metadata even when drawable width is zero. Skip zero-width SVG rectangles.
- Regression evidence: the inherited regression tests against original head 20a3b9b4 produced 11 passes and 6 expected failures; restoring the fixes produced 17 passes and no failures. Both commands used node --experimental-strip-types --test test/overview-dashboard-model.test.ts test/overview-redesign-ui.test.ts.
- Expanded verification: 64 focused tests passed across model, built-in fake DOM, workspace SSR, window24h, quota UI, dashboard, icons, design system, and i18n suites. Both management build commands passed. No live browser or provider calls were used for this follow-up.
- Boundary follow-up: display rounding must not classify 79.9% as near-limit. A server-evaluated model case and both surface fixtures failed first (one model failure and two UI failures); classification now uses the unrounded ratio while retaining rounded display values.

## PR #1196 integration with PR #1197

- Merge `origin/main` at `33eed440823d1f153db493e9b60d76e04cf467f0` without rewriting the reviewed Overview commits or changing product behavior.
- Resolve the two built-in dashboard loading conflicts by retaining the admin-only Overview provider-account reads and the authorized Models settings reads. Keep the settings loader responsible for Routing and editable Models initial state, avoiding a competing publication read.
- Preserve the automatically merged structured routing settings, source-bound model IDs, dual-model IAM, Jev fallback/cancellation, legacy fields, localized labels, and workspace editor links.
- Reuse the existing Overview and routing/settings regression suites for merge verification; no new behavior or domain decision is introduced. Run the complete check, both management CLI builds with explicit artifact destinations, and the shadcn asset build before pushing. Fresh CI and independent approval are required on the merge head.
- Verification: 37 focused Overview and routing/settings tests passed. The full `npm run check` passed type checking and linting, then reported 12,037 tests passed, 36 skipped, zero assertion failures, and two cancelled after existing 15-second gateway deadlines during overlapping local runs; its exit status was 1. Both cancelled post-response expiry/malformed cases passed unchanged in an isolated two-case rerun. The duplicate broad run was stopped to reduce contention; its timed-out SDK case passed in the complete run.
- The planning/contract checker and pinned OpenRouter compatibility checks passed separately. Both management CLI builds passed with explicit new artifact paths; the shadcn build passed with 957,848 JavaScript bytes and 67,905 stylesheet bytes. Conflict-marker, unmerged-index, and whitespace checks passed. No live provider calls or product behavior changes were introduced.

## Round 3 routing state follow-up

- Reproduce Models-to-Overview navigation with read-only routing permission (successful and failed reads) and with routing configuration unavailable. Verify lazy publication loading, no duplicate reads, and settled unavailable rendering.
- Reproduce Save-to-Overview navigation with a newly published revision and changed routes, including a failed revision read. Reload the saved published configuration so revision and route metadata cannot disagree; retain loading/error states and refresh recovery.
- Write and run these failing public-dashboard regressions before implementation. Then run focused Overview/settings tests, type checking, lint, document and compatibility checks, and management builds. Preserve existing permission and publication-versus-activation boundaries.
- Red evidence: `node --experimental-strip-types --test test/overview-redesign-ui.test.ts test/routing-settings-dashboard.test.ts` reported six expected failures (four Models-to-Overview cases and two Save-to-Overview cases), with nine existing cases passing.
- Green evidence: 55 focused Overview/model/quota/window/settings/dashboard tests passed, including edited route IDs, pending revision reads, failed reads, and Refresh recovery. Final type checking and linting passed. The complete `npm run check` passed: 12,044 tests passed, 36 skipped, zero failed or cancelled; document and pinned compatibility checks passed.
- Both management CLI builds and the shadcn asset build passed (957,848 JavaScript bytes and 67,905 stylesheet bytes). No live provider calls or new routing permissions were introduced. Fresh CI and independent review remain required for the new head.
