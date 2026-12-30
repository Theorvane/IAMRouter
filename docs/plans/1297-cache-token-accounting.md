# Cache read/write token accounting (THE-290 PR 2)

## Issue and problem

- Issue: [#1297](https://github.com/Theorvane/IAMRouter/issues/1297), Linear `THE-290`, Orca item 2018.
- Problem and affected users: providers already report prompt-cache read and write token
  counters, and the normalized chat-usage projections preserve them as
  `prompt_tokens_details.cached_tokens` / `cache_write_tokens` (including OpenAI
  `cached_tokens`, Anthropic cache read/creation counters and Google
  `cachedContentTokenCount`). The ledger and management surfaces discard those categories,
  so operators cannot see cache reporting coverage, cache hit rate or the read-token share
  of prompt tokens.
- Current behavior and evidence: `buildUsageRecord` copies only `status`,
  `promptTokens`, `completionTokens` and `totalTokens`; `self-service-runtime.ts` rebuilds
  the same four fields; `postgres-ledger.ts` serializes only those fields; and
  `parseStoredUsageRecord` rejects or ignores any cache category. The UI, CSV export and
  routing trace expose only aggregate token counts.

## Scope and expected behavior

- In scope:
  - Add optional nullable unsigned safe-integer `cacheReadTokens` and `cacheWriteTokens`
    fields to the existing `usage_records.record` JSONB `usage` object. No SQL migration
    and no change to any migration file.
  - Thread already-normalized cache read/write counts through both usage writers
    (`shared/usage/record-usage.ts`, `gateway/self-service-runtime.ts`), the storable
    ledger copy, and reservation handoff/reader reconstruction.
  - Persist and expose per-record cache fields, reporting coverage, cache hit rate
    (`positive read attempts / attempts reporting valid reads`), and token fraction
    (`summed reads / summed prompt` on matched rows reporting both). A zero denominator
    yields unknown (`null`), never zero or an inferred saving.
  - Surface metrics in per-record details, current-page analytics/summary, shadcn provider
    usage summary, CSV/JSON exports, and sanitized scoped routing traces. Add concise
    EN/KO UI labels where new labels are introduced.
- Out of scope:
  - Billing math, cost estimates, reservation liabilities, quota calculations, model
    catalog schemas and migrations (`migrations/001..021` stay untouched).
  - PR 3 (`THE-289`) cache-warm affinity and PR 4 client-held opt-in session memory.
  - Any claim of provider-billed cache savings, TTL guarantees or live cache persistence.
- User-visible behavior and API or data contract:
  - New fields are additive and optional on read. Absent legacy fields, explicit `null`
    and invalid provider detail values map to unknown (`null`). Explicit `0` stays `0` and
    is distinct from `null`.
  - Cache tokens are reported alongside, never added to, prompt/input or total tokens.
  - Existing permission, redaction, audit and denial boundaries are unchanged; denied
    reads still expose zero usage or cache metrics.
- Permission, secret, usage, and audit effects: no new authority or endpoint. Existing
  IAM-scoped usage reads, usage audit events and routing-trace self/admin redaction remain
  authoritative. Only bounded integer counters are stored or surfaced; no raw provider
  payloads, prompts, credentials or secrets enter records, logs or UI.

## Design

- Proposed flow and affected components:
  - `src/shared/usage/record-usage.ts` extracts valid non-negative safe integers from
    normalized `providerUsage.prompt_tokens_details` (`cached_tokens` and
    `cache_write_tokens`) into `cacheReadTokens` / `cacheWriteTokens`; missing or invalid
    values become `null`.
  - `src/shared/usage/stored-row.ts` accepts legacy rows without cache fields, validates
    and normalizes present values through `buildUsageRecord`, and rejects malformed stored
    counters without treating them as zero.
  - `src/usage/postgres-ledger.ts` copies cache counters into the stored JSONB record;
    `src/gateway/self-service-runtime.ts` threads normalized cache counters from the
    completed normalized usage into its writer/handoff record.
  - A pure summary helper in `src/shared/usage/record-usage.ts` computes coverage, hit
    rate, token fraction, totals, explicit-zero presence, and possible-duplicate/possibly
    billed attempt counts. `usage-page-summary.ts`, `shadcn/lib/provider-usage.ts`,
    `usage-record-view.ts`, CSV export and sanitized routing trace consume only validated
    counters.
  - Routing trace attempts may carry optional `cacheReadTokens` / `cacheWriteTokens`;
    `sanitizeRoutingTrace` bounds and validates them, and existing self redaction remains.
- Alternatives considered and reason for the choice: inferring cache counts from raw vendor
  payloads was rejected because vendor formats differ and normalization already owns that
  mapping. A migration or new table is unnecessary because `usage_records.record` is
  JSONB and readers must tolerate older rows. Treating missing cache reporting as zero was
  rejected because it would fabricate hits/token fractions.
- Open decisions and dependencies: PR 3 cache-warm affinity and PR 4 client-held session
  memory remain separate. No durable cache ownership or savings calculation is introduced.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where
  relevant: [continuity/cache contract](../../contracts/continuity-prefix-cache.md),
  [usage continuity contract](../../contracts/cache-token-accounting.md),
  `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`,
  `docs/openrouter-compatibility.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Writer/reader round-trip test expects built records to expose unknown (`null`),
    explicit `0` and positive read/write counters, and expects legacy stored rows without
    cache fields to read back as `null`, while invalid stored values reject. This fails
    before implementation because `TokenUsage` has no cache fields and the ledger drops
    the normalized details.
  - Provider-path tests feed normalized OpenAI, Anthropic and Google usage through
    nonstream and SSE persistence and expect cache counters to persist without changing
    prompt/total counts.
- Additional success, denial, failure, and edge cases:
  - Coverage, hit rate, token fraction, zero-denominator unknown handling, mixed rows
    missing cache reporting, explicit zero vs unknown, duplicate/possibly-billed counts.
  - CSV/JSON exports and detail rendering distinguish unknown from zero.
  - Trace sanitization rejects invalid counters and keeps permission/redaction gates;
    denied usage/trace reads leak no cache data.
  - Reservation/quota/estimate-cost tests prove no liability or billing change.
- Smallest implementation expected to make the tests pass: nullable cache counters in the
  shared record model, lenient writer extraction, strict stored-row validation with legacy
  acceptance, ledger serialization, self-service threading and read-side aggregation/UI.
- Refactoring and full-check commands: focused `node --test test/cache-token-accounting.test.ts`
  plus affected suites, then `npm run typecheck`, `npm run lint`,
  `python3 scripts/check.py`, `npm run compatibility:check`, and `npm run check`.

## Delivery

- Implementation steps: write plan and failing tests, implement record/reader/ledger and
  self-service threading, add summary/UI/export/trace surfaces, update docs, run focused
  and full checks, push branch and open the pull request.
- Risks and rollback or recovery: new fields are additive JSONB values; reverting the
  writer leaves old and new rows readable because the reader treats absent fields as
  `null`. No data migration or destructive rewrite is required. Provider-reported cache
  counters remain informational and are not reconciled to invoices.
- Round 1 review hardening: legacy-compatible JSONB serialization omits unknown nullable
  cache keys and idempotent replay treats absent/null cache keys equivalently only for
  these two optional fields while keeping explicit zero and changed positives conflicting;
  the self-service writer reuses normalized attempt usage so partial/invalid statuses are
  preserved; `overview-summary.ts` computes scoped cache metrics before grouping and the
  active `UsageQuotaHeroCard` renders them with EN/KO labels while the dead overview
  fallback helper is removed; managed routing captures response usage once inside the
  accounting error boundary for both trace and ledger; aggregate sums use exact `BigInt`
  accumulation and report unsafe totals and dependent fractions as unavailable.
- Verification evidence to include in the pull request: red/green test output, changed
  files, local/full test counts, typecheck/lint/docs/compatibility results, CI links and
  remaining risks.
