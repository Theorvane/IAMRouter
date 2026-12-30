# Issue 1292 / THE-300 Lane A: Scoped guardrails and ZDR retention attestations

## Issue and problem

- Issue: `#1292` / `THE-300` (owner decisions `e26080`, 2026-12-30). Base: `origin/main` at `e8047ca704c7b32995401e908aaca5be18c0e074`.
- Problem and affected users: IAMRouter needs OpenRouter-style account guardrails with fail-closed zero-data-retention (ZDR) gating and multi-turn session affinity without inventing monetary defaults or claiming unverified provider retention. Operators and the later routing/gateway lanes need one pure, reviewable contract for scoped allow/deny lists, explicit nullable caps, UTC windows, and dated vendor evidence before persistence or runtime wiring exists.
- Current behavior and evidence: The repository has IAM policy evaluation (`src/policy/evaluate.ts`) and optional unregistered SQL contracts such as `contracts/sql/self-service-model-metadata.sql`, but no scoped guardrail model, no ZDR evidence model and no UTC cap-window helpers. Existing catalog defaults and successful calls cannot prove retention posture. Round 1 review 6554964281 identified seven contract/safety findings; all are addressed in this revision.

## Scope and expected behavior

- In scope:
  - Lane A only, in exactly six new files: `src/policy/guardrail-policy.ts`, `src/policy/retention-evidence.ts`, `contracts/sql/guardrail-policy.sql`, `contracts/guardrail-policy.md`, `docs/plans/1292-guardrail-policy.md`, `test/guardrail-policy.test.ts`. Zero edits to existing repository files.
  - Confirmed owner decision 1: single-org plus `principal`, `key`, `router` and `provider_account` scope intersection. Allowlists intersect across applicable scopes, denylists union across all applicable scopes, and deny always beats allow. Unknown/malformed policy, duplicate scope entries, conflicting distinct `org` scope IDs, `org` scope/context ID mismatch, stale `version`/`generation`, negative/NaN/Infinity/non-safe numbers, invalid currency/units, invalid thresholds and contradictory/empty lists fail closed or resolve narrowly. Zero `org` rows remain valid. Effective allowlists are nullable arrays directly (`null` unrestricted, `[]` deny-all, `[...]` restricted) with no redundant configured flags.
  - Candidate evaluation is bound to the resolved policy's `resolvedAccountId`. Unbound policies deny `account_scope_unbound`; cross-account reuse denies `account_scope_mismatch`; callers resolve per exact candidate account or supply the destination at resolution.
  - Explicit nullable caps (`dailyUsdMicros`, `monthlyUsdMicros`, `dailyTokens`, `monthlyTokens`, `requestsPerMinute`, `requestsPerDay`) with no invented monetary defaults. Exact string-to-micro-USD parsing avoids floating-point drift. `alertThresholdPercent` defaults to `80` only when a cap is configured and is validated `1..99`; `100` is always the hard stop.
  - Confirmed owner decision 2: UTC calendar day and month windows (`utcCalendarDayWindow`, `utcCalendarMonthWindow`) return half-open `[startIso, endIso)` plus stable keys, including leap-year and year-boundary cases. Pure rollover metadata retains unsettled holds across windows without dropping them. Deduplicated 80% alert notification and 100% hard-block enforcement belong to later lanes.
  - Confirmed owner decision 3: `requireZdr` strictly ORs across `org`, `principal`, `key`, `router` and request-level locks; `provider_account` applies only to destinations on that account. `DEFAULT_UNVERIFIED_PROVIDER_KINDS` lists `nvidia`, `ollama`, `zhipu`, `groq`, `google`, `mistral`, all defaulting to `unknown` with zero verified destinations until dated admin-reviewed evidence exists.
  - Retention evidence binds exact `providerKind`, strict HTTPS `origin` (host/optional port only; no path, query, fragment, userinfo or trailing slash), `path`, `operation`, `accountId`, lossless `credentialRevision` (explicit `string`/`number` kind discriminator and canonical value, preserving `7` versus `"7"` through encode/decode and SQL readback), `upstreamModelId`, `modelVersion`, `region`, `tierOrPlan`, posture/policy terms, valid HTTPS `evidenceUrl` with a real host (document path/query allowed), `contractRevision`, `reviewer`, timestamps, revocation and `generation`. Missing, malformed, mismatched, conflicting, revoked, expired, not-yet-valid or non-strict evidence denies explicitly under strict ZDR; optional ZDR returns actual posture without claiming validation that does not exist.
  - `isJevAllowedUnderZdr` denies unverified Jev Choice, judge and live preview even when `sharePrompt=false`. `isStoredCacheOperationAllowedUnderZdr` unconditionally denies `google_cache` create/reference and the `cached_content` alias under strict ZDR and permits cleanup delete only to flag `cleanup_delete_only`. Stored content is forbidden under ZDR.
  - Optional standalone SQL contract with non-deferrable primary keys, fail-closed CHECK constraints, nullable explicit cap columns with no monetary defaults, strict HTTPS regex URL checks, `credential_revision_kind` discriminator, `expires_at > verified_at`, partial unique single-org index, active-lookup index, monotonic update triggers and `REVOKE ALL ... FROM PUBLIC`. Deliberately not registered in `migrations/`. Monotonic write invariant and Lane B CAS/conflict handling are documented in the contract.
  - Confirmed owner decision 4 documented only (contract/plan): opt-in `X-Session-Id` per router, five-minute-idle equal-best-tier local tie-breaker only; valid Jev winner leads; preserve PR #1282 round-robin, deferral, cooldown and breaker. `sessionAffinityEnabled` schema defaults to `false`.
- Out of scope:
  - No runtime or gateway wiring, no migration registration, no live database/LXC mutation, no management/API/console UI, no alert delivery, no affinity implementation, no approval/merge/deploy, and no edits to `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, existing contracts or existing source/tests in Lane A.
- User-visible behavior and API or data contract:
  - Lane A is a pure library and optional SQL contract; no HTTP route or runtime behavior changes. Later lanes consume `evaluateGuardrailPolicy`, `evaluateCandidateDestination`, UTC window helpers, `evaluateRetentionEligibility`, `encodeCredentialRevision`/`decodeCredentialRevision`, Jev/cache helpers and the SQL contract.
  - The [guardrail contract](../contracts/guardrail-policy.md) records the four decisions, exact fail-closed reason codes, the six-provider table, the #1292 Lane A-E sequence and product boundaries.
- Permission, secret, usage, and audit effects:
  - No implementation changes to IAM, secrets, usage or audit in Lane A. Outputs contain no prompt text, response bodies, provider keys or tokens; unknown input/scope/destination fields are rejected and sanitized exclusions contain only validated destination identifiers plus reason codes. SQL metadata contains no secrets or content.

## Design

- Proposed flow and affected components:
  - `src/policy/guardrail-policy.ts`: validation and normalization of scopes/context/destination; single-org alignment; account-bound resolution (`resolvedAccountId`) and candidate binding checks; allowlist intersection and denylist union; min cap intersection and conditional 80% alert default; UTC day/month windows and unsettled-hold rollover metadata; matched scope versions/generations; sanitized exclusion summary; `evaluateCandidateDestination`; fail-closed structured results.
  - `src/policy/retention-evidence.ts`: explicit posture/policy enums; strict origin and evidence URL validation; lossless credential revision encode/decode helpers and exact identity matching; `DEFAULT_UNVERIFIED_PROVIDER_KINDS` and `DEFAULT_RETENTION_POSTURES`; strict timestamp parsing; max-generation active-evidence selection with conflict/revocation/expiry/mismatch/policy checks; optional-ZDR posture surfacing; exact Jev binding helper; stored-cache allow/deny decision with cleanup flag; stored-content helper.
  - `contracts/sql/guardrail-policy.sql`: optional standalone `guardrail_policy_scope` and `provider_retention_attestation` tables, constraint checks, single-org partial unique index, active-lookup partial index, monotonic update triggers and `REVOKE ALL`; not wired into migrations.
  - `contracts/guardrail-policy.md` and this plan: decisions, fail-closed rules, provider table, monotonic CAS contract, #1292 dependency sequence and boundaries.
- Alternatives considered and reason for the choice:
  - Inventing default USD/token caps or a default verified-ZDR provider list was rejected; owner required explicit nullable caps and all six providers `unknown` until dated evidence is reviewed.
  - Coupling retention posture to catalog metadata, discovery or successful upstream calls was rejected; those do not prove ZDR and would overclaim retention.
  - Registering the new SQL tables in `migrations/` was rejected for Lane A; an optional standalone contract preserves migration history and avoids live DB changes.
  - Treating `sharePrompt=false` as a ZDR waiver, allowing `google_cache` create/reference with verified evidence, or collapsing numeric/string credential revisions into one text identity was rejected; each would weaken strict fail-closed semantics.
  - Implementing affinity or routing behavior in Lane A was rejected; affinity is contract-only here and belongs to later lanes with PR #1282 semantics preserved.
- Open decisions and dependencies (exact #1292 sequence):
  1. Lane A (`guardrail-policy`): active now (independent foundation).
  2. Lane B (`guardrail-budgets`): after Lane A.
  3. Lane C (`guardrail-egress`): after A, B, PR #1290, PR #1291, Option A PRs 1-2.
  4. Lane D (`routing-guardrails`): after C + Option A PR 2.
  5. Lane E (`cache-warm-affinity` / THE-289 PR 3): after C + THE-290 PR 2 cache-token ledger (client memory reserved for PR 4).
  6. Later provider-preferences override PR: after C/E.
  - Vendor evidence sourcing, review workflow, revision/revocation operations and retention of superseded attestations are later-lane operational decisions; no live vendor verification is asserted by Lane A.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: [contract](../contracts/guardrail-policy.md), [SQL contract](../contracts/sql/guardrail-policy.sql). Lane A intentionally does not edit product-wide PRD/architecture/acceptance files under the six-file boundary; later integration lanes must update them when runtime behavior changes.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Added `test/guardrail-policy.test.ts` before implementation. Initial focused run failed with `ERR_MODULE_NOT_FOUND` before `src/policy/guardrail-policy.ts` existed. Round 1 review regressions were then added first and confirmed red before fixes: 4 failing tests covered account binding (`account_scope_unbound`/`account_scope_mismatch`), single-org conflict rejection, strict origin/evidence URL validation, and SQL single-org/credential-kind/monotonic-trigger behavior.
- Additional success, denial, failure, and edge cases:
  - All five scope kinds with intersection/union and deny-beats-allow contradictions; empty allowlists; nullable allowlist states; trimmed exact case-safe matching; unknown keys, invalid numbers/IDs/timestamps/thresholds, duplicates, conflicting org scopes and mismatch context; exact decimal micro-USD parsing and float-drift avoidance; nullable caps and conditional alert default; UTC day/month rollover, leap years, Dec-Jan and unsettled hold retention; `requireZdr` OR and account lock scope; account-bound candidate evaluation positive/cross-account/unbound; affinity default/opt-in; six-provider unknown defaults; exact verified-ZDR success; strict HTTPS origin/evidence URL boundaries; every binding mismatch including `7` versus `"7"` credential revisions plus encode/decode readback; malformed/empty/conflicting/revoked/expired/not-yet-valid/non-strict evidence; `requireZdr=false` posture truthfulness; Jev Choice/judge/live preview with `sharePrompt=false`; stored cache create/reference/delete and alias; SQL text invariants plus PGlite execution, single-org uniqueness, lossless revision constraints, URL regex constraints, monotonic triggers and index; determinism and no prompt/credential leakage.
- Smallest implementation expected to make the tests pass:
  - Pure guardrail validation/resolution/evaluation and window helpers with account binding and single-org checks; pure retention validation/gating, URL checks and credential revision helpers; standalone SQL contract with constraints/index/triggers; contract and plan documentation.
- Refactoring and full-check commands:
  - `node --experimental-strip-types --test test/guardrail-policy.test.ts` (repository uses Node 22 experimental type stripping; no `tsx` or `registerHooks` dependency), focused `npx biome check` on the six files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and one full `npm run check` when feasible.

## Delivery

- Implementation steps:
  1. Record this plan and the contract before implementation; keep exactly six new files with zero edits to existing files.
  2. Add the failing behavior/contract test suite first (red captured above).
  3. Implement pure guardrail policy and window helpers, then pure retention/ZDR/Jev/cache helpers, then the standalone SQL contract.
  4. Update contract and plan with owner decisions, fail-closed codes, provider table, #1292 Lane A-E sequence and boundaries.
  5. Run focused checks, typecheck, lint, planning/contract checker, compatibility check and diff hygiene; commit with DCO and `Assisted-by: DeepSeek V4.1 Flash`; push `feat/1292-guardrail-policy`; keep draft PR #1294 referencing `Closes #1292` / `THE-300`.
- Risks and rollback or recovery:
  - Lane A adds no runtime enforcement and no migration; until later lanes integrate it, guardrails and ZDR remain contracts only and all six providers remain unverified by default.
  - The SQL contract is standalone; provisioning it does not activate enforcement, and failing to apply it affects only later-lane storage. Rollback is deleting the six new files/branch without database or deployment change.
  - Strict validation may reject previously unvalidated edge-case evidence or policy shapes; fail-closed behavior is intentional and later management workflows must surface safe validation reasons without secret values.
  - Affinity is documented only; no traffic behavior changes in Lane A, and later implementation must preserve valid Jev winner priority and PR #1282 RR/deferral/cooldown/breaker semantics.
- Verification evidence to include in the pull request: red/green focused test output, focused Biome result, typecheck/lint/planning-check/compatibility/`git diff --check` results, full `npm run check` summary, changed-file list against `origin/main` confirming exactly six new files, exact head SHA and draft PR URL.

## Verification record

- Initial red: `node --experimental-strip-types --test test/guardrail-policy.test.ts` failed with `ERR_MODULE_NOT_FOUND` before `src/policy/guardrail-policy.ts` existed (0 pass, 1 fail).
- Initial green (focused): 20 tests passed with 0 failures, including PGlite execution of the SQL contract.
- Round 1 review 6554964281 red: after adding the review regressions before fixes, focused run had 25 tests with 21 pass and 4 fail (account binding, single-org consistency, strict origin/evidence URLs, SQL constraints/triggers). After implementing the fixes and credential revision round-trip tests, the focused suite passes 26/26.
- Initial verification: scoped Biome check, `npm run typecheck`, `npm run lint` (existing warnings/infos only), `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check` all passed. Full `npm run check` in the initial round hit two existing load-sensitive timing failures plus 26 parent-cancelled subtests; isolated reruns of those existing suites passed. Round 1 focused verification results are recorded in the review-fix PR update.
- Round 1 fixes recorded in PR #1294 draft update: account binding fail-closed; single-org TS/SQL enforcement; lossless credential revision kind/value encoding and crossed-binding tests after SQL readback; strict HTTPS origin and evidence URL validation in TS and SQL; monotonic update triggers plus documented Lane B CAS conflict handling; exact #1292 Lane A-E dependency sequence; simplified nullable allowlist state.
- Round 2 review 6555095481 red: added the focused host/port/IP regression test first and confirmed it failed (27 tests: 26 pass, 1 fail) before host-policy changes. After aligning TS and SQL qualified-DNS host, port `1..65535` and IP-literal rejection, focused suite passes 27/27 with PGlite constraints covering bare hosts, invalid ports, IPv4/IPv6 literals and qualified document URLs with paths/queries. Scoped Biome, typecheck, lint, `scripts/check.py`, compatibility and `git diff --check` results are recorded in the draft PR #1294 Round 2 update.
- Changed files against `origin/main`: exactly the six new files listed above, zero modifications to existing files. Draft PR `feat/1292-guardrail-policy` references `Closes #1292` / `THE-300`.
