# Fix Jev large-catalogue fallback, HTTP 404 failover stop, and attempt-limit wording

## Issue and problem

- Issue: `THE-255` ([Linear THE-255](https://linear.app/theorvane/issue/THE-255/fix-routercustom-1-jev-fallback-and-premature-max-attempts-error-req)); baseline `e31b29f0da850d0d5ddd3c6e6d9e70b32f5e6888` (docs-only PR #1244 ahead of live `0883b1136d5202c65893889048b8773468943aa2`).
- Problem and affected users: Live requests to large multi-provider Jev routers such as `router/custom-1` (2,218 candidates, `strategy=jev`, `maxAttempts=32`) fail after a single upstream attempt and show a wall of misleading excluded-candidate rows in Playground.
- Current behavior and evidence (from live forensics for `req 3b046cc4-664f-46e5-9e75-0b9567e80444`):
  1. `src/routing/owned-strategy.ts` aborts Jev selection locally in 11 ms with zero network calls (`outcome='error'`, `fallbackReason='candidate-limit'`) whenever the eligible pool exceeds `MAX_JEV_OPTIONS = 255` (2,124 eligible candidates in `router/custom-1`), and `Playground` only renders the generic `playground.jevNoChoice` label in English and Korean without surfacing the bounded `fallbackReason`.
  2. `src/routing/failure-disposition.ts` classifies upstream HTTP `404` as a non-retryable `client-error` (`disposition: 'stop'`), halting multi-candidate failover on the very first candidate (`model/freellmapi-10-nvidia/bigcode/starcoder2-15b`, saved at priority 0 because `self-service-models.ts` lists models in `ORDER BY model_id` and `model-router-panel.ts` assigns `priority: index` for ranked strategies) before candidates #2..#32 are tried.
  3. `planRoute` marks candidates beyond `maxAttempts=32` as `excluded` with `reason: 'attempt-limit'`, and `src/management/playground-panel.ts` renders up to 128 individual excluded rows labeled `"The router’s attempt limit was reached"` (and its Korean equivalent under `playground.skip.attemptLimit`), misleading operators into believing those unattempted models were tried.

## Scope and expected behavior

- In scope:
  1. Classify per-candidate upstream HTTP `404` (before content delivery and without caller abort) in `src/routing/failure-disposition.ts` as `disposition: 'failover'`, `cause: 'not-found'`, `healthSignal: 'circuit-failure'` so multi-candidate routes fail over to subsequent authorized candidates while keeping request-level 4xx (`400`, `401`, `402`, `403`, `405`, `406`, `409`, `410`, `413`, `415`, `422`), post-content failures, and caller aborts as `stop`, and preserving conservative `possiblyBilled` / `possibleDuplicate` accounting. Ensure `src/gateway/postgres-owned-chat-handler.ts` does not remap retryable HTTP `404` to `timeout`.
  2. Build a deterministic, provider-diverse Jev shortlist inside `src/routing/owned-strategy.ts` when eligible candidates exceed `MAX_JEV_OPTIONS` (255) or `MAX_JEV_WIRE_STATE_CHARS` (32,768), keeping complete unmodified candidate metadata within both bounds, failing closed with `state-limit` only if fewer than 2 complete candidates fit, and preserving the entire eligible fallback pool (shortlisted and non-shortlisted) in fallback order behind any Jev choice or fallback. Preserve strict `RangeError` rejection in `serializeJevDecisionWireBody` for oversized raw object state.
  3. Propagate exact bounded `fallbackReason` values from Jev selection (`self-service-runtime.ts`, `owned-strategy.ts`) and surface closed-set localized EN/KO Jev fallback reasons in `src/management/playground-panel.ts` without ever rendering arbitrary untrusted strings.
  4. Replace the misleading `attempt-limit` exclusion copy in EN/KO with accurate planning-time wording including `maxAttempts` when present, and collapse runs of 3+ consecutive identical excluded or skipped rows in `src/management/playground-panel.ts` into a compact expandable `<details>` summary row while keeping all actual HTTP attempts and distinct failure reasons individually visible.
  5. Update `contracts/self-service-models.md` and UI copy describing Jev's bounded shortlist behavior.
- Out of scope:
  - Production/LXC 125 changes, including adding `jev.sanhouse.kr` to `/opt/infra/iamrouter-1700-egress-distinct-20261223/nginx.conf` (documented as a separate infra/owner approval item).
  - SQL migrations or adding keys to `z.strictObject` persisted JSONB schemas.
  - Changing saved candidate order or `maxAttempts` on live `router/custom-1`.
- Permission, secret, usage, and audit effects:
  - IAM (`llm:InvokeModel`, `llm:UseProvider`), Default Deny, reservation ceilings, and secret custody remain unchanged; Jev only ever receives already-authorized eligible candidates.
  - `possiblyBilled` stays conservative (`true`) on upstream HTTP `404`, so failover attempts record `possibleDuplicate: true` in usage accounting.
  - Playground maps `jev.fallbackReason` through a strict closed-set allowlist; raw errors, prompts, tokens, and upstream bodies never appear in traces or UI.

## Design

- Proposed flow and affected components:
  - `src/routing/failure-disposition.ts`: remove `404` from `NON_RETRYABLE_CLIENT_STATUSES`, add `'not-found'` to `FailureCause`, return `{ disposition: 'failover', cause: 'not-found', healthSignal: 'circuit-failure', httpStatus: 404 }` when `!clientAborted && !contentDelivered`.
  - `src/gateway/postgres-owned-chat-handler.ts`: preserve `category = 'other'` for retryable `not-found` / `network` failures instead of collapsing unknown retryable causes to `'timeout'`.
  - `src/routing/owned-strategy.ts`: add deterministic `selectJevShortlist` using `administratorOrder` (`priority` asc, `id` asc) and round-robin across `providerId` buckets in priority-first provider order, tracking exact JSON length against `MAX_JEV_WIRE_STATE_CHARS` and `MAX_JEV_OPTIONS`, re-sorting the chosen shortlist in `administratorOrder`. Emit explicit `fallbackReason` on `timeout`, `aborted`, `jev-error`, and invalid decoded choice.
  - `src/gateway/self-service-runtime.ts`: emit accurate `fallbackReason` (`tool-continuation`, `disabled`, `jev-not-configured`, `jev-token-missing`, `timeout`, `jev-error`) instead of overwriting all fallbacks with `jev-error`.
  - `src/management/playground-panel.ts`, `src/management/playground-css.ts`, `src/management/model-router-panel.ts`, `src/management/builtin-management-dashboard.ts`, `src/management/i18n/{en,ko}.ts`: type `maxAttempts`, `excluded[].upstreamModelId`, and `jev.fallbackReason`; add self-contained `jevSummary` allowlist helper and consecutive excluded/skipped grouping (`>= 3` consecutive rows -> expandable `<details>`); update `attemptLimit` copy and Jev shortlist help copy. Keep all runtime helpers inside `.toString()`-serialized functions and adhere to strict CSP (no `innerHTML` or inline `style`).
- Alternatives considered and reason for the choice:
  - Pure prefix slicing (`candidates.slice(0, 255)`) was rejected because a 2,124-candidate multi-account router like `router/custom-1` (~149 bytes/candidate) exceeds `MAX_JEV_WIRE_STATE_CHARS` at ~217 candidates and would also expose only the first 2 accounts to Jev while hiding all remaining accounts. Deterministic priority-ordered provider round-robin bounded by both `MAX_JEV_OPTIONS` and `MAX_JEV_WIRE_STATE_CHARS` guarantees multi-account diversity and stays strictly within the wire budget.
  - Marking HTTP `404` as `possiblyBilled: false` was rejected as unnecessary and less conservative; keeping `possiblyBilled: true` preserves existing usage/duplicate-accounting invariants while enabling failover.
- Open decisions and dependencies:
  - `jev.sanhouse.kr` egress allowlisting on LXC 125 (`/opt/infra/iamrouter-1700-egress-distinct-20261223/nginx.conf`) is a separate infrastructure change requiring owner approval.

## TDD plan

- First behavior-focused tests and expected red results:
  1. `test/phase1-routing-planner.test.ts`: HTTP `404` classifies as `failover` (`not-found`, `circuit-failure`) before content delivery and `stop` after content delivery or caller abort; `invokeOwnedRoute` fails over from a 404 candidate #0 to candidate #1 (including a 2,218-candidate, `maxAttempts=32` scenario) while `400` still stops immediately.
  2. `test/sanhouse-strategy.test.ts`: >255 candidates (256, 1,024, 2,218 across multiple providers, plus long-metadata candidates) deterministically shortlist to `<= MAX_JEV_OPTIONS` and `<= MAX_JEV_WIRE_STATE_CHARS`, include cross-provider diversity, keep complete candidate objects, and fail closed with `state-limit` when fewer than 2 complete candidates fit.
  3. `test/playground-panel.test.ts`: Playground displays closed-set localized EN/KO Jev `fallbackReason` labels (and ignores unknown raw reasons), shows accurate `attempt-limit` copy with `maxAttempts`, and collapses consecutive identical `attempt-limit` excluded rows (e.g. 128 rows) into a single expandable summary row while keeping actual HTTP attempts individually visible.
  4. `test/self-service-models.test.ts`: end-to-end HTTP 404 multi-candidate failover in the shared execution pipeline (`router/priority` and `router/jev` with >255 candidates).
- Smallest implementation expected to pass:
  - Changes scoped strictly to `failure-disposition.ts`, `postgres-owned-chat-handler.ts`, `owned-strategy.ts`, `self-service-runtime.ts`, `playground-panel.ts`, `playground-css.ts`, `model-router-panel.ts`, `builtin-management-dashboard.ts`, `i18n/{en,ko}.ts`, and `contracts/self-service-models.md`.
- Full check command: `npm run check`.

## Delivery

- Implementation steps:
  1. Add failing regression tests (red phase) and record failure output.
  2. Implement HTTP 404 failover, Jev deterministic shortlist + `fallbackReason` propagation, and Playground trace wording/summarization (green phase).
  3. Update contract/UI docs and run `npm run format` and `npm run check`.
  4. Commit with authorized trailers, push `fix/the-255-jev-fallback-max-attempts`, and open PR against `main`.
- Risks and rollback or recovery:
  - 100% rollback-compatible with `0883b1136d5202c65893889048b8773468943aa2`: zero SQL migrations, zero persisted JSONB schema changes, and strictly in-memory trace/UI improvements.
- Verification evidence to include in the pull request:
  - Exact red/green test runs, full `npm run check` counts (typecheck, biome lint, tests, planning/docs checker, OpenRouter schema compatibility), and separation of code fixes vs live config/infra blockers.
