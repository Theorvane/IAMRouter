# Jev skip labeling and bounded diagnostics (#1317)

## Issue and problem

- Issue: `#1317` (`https://github.com/Theorvane/IAMRouter/issues/1317`)
- Problem and affected users: operators inspecting Playground or persisted `owned-selection` audit rows for Jev routes see `selection: deterministic-fallback`, `jevFallbackReason: jev-error`, no latency or thresholds, and an unavailable/no-choice message even when IAMRouter intentionally skipped a Jev call.
- Current behavior and evidence: self-service selection in `src/gateway/self-service-runtime.ts` spreads the `jev-error` fallback object onto the intentional `single-candidate` and `tool-continuation` skips before any Jev loader or network work. Live requests `9629bc36` and `5696580a` had 114 admitted candidates per request (two admitted candidates is the synthetic regression fixture), 1–2 ms selection, `jevFallbackReason: jev-error`, no thresholds/latency/status, and still showed the misleading error copy.

## Scope and expected behavior

- In scope:
  - Build independent skip decisions with matching `outcome` and `fallbackReason` (`single-candidate` or `tool-continuation`), keeping tool continuation precedence even for one candidate, with zero loader, DNS, token or transport calls.
  - Playground trace rendering prioritizes skip outcomes, suppresses generic "Jev unavailable / no choice" text for intentional skips (including historical traces whose persisted reason is still `jev-error`), and shows neutral English/Korean skip messages.
  - Optional bounded non-secret `owned-selection` audit and trace fields: `jevCandidateCount`, `shortlistCount`, `jevFailureStage`, plus early validated `jevHttpStatus` captured at native response headers before redirect/body rejection. Redirects remain rejected and are never followed.
  - Request-local failure stage tracking at config/client/endpoint/state/shortlist/DNS/credential/request/transport/response/abort/timeout/unknown boundaries using only closed enum values; never parse error messages and never retain prompts, tokens, URLs, secrets, PII or raw error text.
  - Preserve only bounded diagnostic observations when outer cancellation wins; the outer deadline remains authoritative for routing and never promotes a late choice, and the 3000 ms outer deadline normalizes outcome/reason/stage to timeout while caller cancellation stays distinct.
  - Enforce the failure-only `jevFailureStage` contract at both append projection and stored validation (no stage on strategy selection, intentional skips, below-threshold, disabled or circuit-open outcomes), and keep lazy request-state tool-continuation precedence before the singleton return without loading credentials or HTTP.
- Out of scope: migrations or DDL, network/custody/health/retry policy changes, `src/usage/durable-reservations.ts`, Jev 0.70/0.20 thresholds, PR #1315 default-off routing-quality flag, forcing a Jev call or widening eligibility.
- User-visible behavior and API or data contract: intentional skips show neutral skip copy in EN/KO instead of error/no-choice messages; persisted/trace rows gain optional bounded diagnostic fields documented in `contracts/owned-routing-audit.md`.
- Permission, secret, usage, and audit effects: no new permissions, secret access, usage accounting, or content storage. New fields are non-secret enums/counts/HTTP status validated on both stored-details validation and append projection; older strict readers require upgrade before rows with new optional keys are written.

## Design

- Proposed flow and affected components:
  - Self-service skips return fresh decision objects (`outcome` + `fallbackReason` matching) without latency/threshold errors.
  - Add closed `JevFailureStage` enum and optional `jevCandidateCount`, `shortlistCount`, `jevFailureStage` to `JevDecisionSummary`, trace sanitization, owned-route events, audit event type and both `src/shared/audit/event-projection.ts` validators/projectors.
  - Thread optional stage reporters through native/fetch Jev transports and the live/self-service config loaders, marking boundaries before lossy catches; capture native response status at headers before redirect/non-2xx/body handling.
  - Preserve an abort-aware Jev result that resolves during outer cancellation before falling back to the cancellation decision.
- Alternatives considered and reason for the choice: duplicate `jevSkipReason` was rejected because both skip values are already allowed `fallbackReason` enum members and outcome is already persisted in trace; parsing error text was rejected for secret/PII safety; migrations were rejected because optional JSONB keys require zero DDL.
- Open decisions and dependencies: mixed-version deployments should deploy compatible audit readers before writing rows containing new optional keys; no live deployment or production validation is included.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/owned-routing-audit.md`, `docs/acceptance.md`, `docs/PRD.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result: new `test/jev-skip-diagnostics.test.ts` reproduces 2-admitted-to-1/singleton/tool-continuation skips, asserting zero loader/transport calls and matching trace/audit reason; fails because current skips spread `jev-error`. UI skip copy, new diagnostic fields and stage boundaries also fail before implementation.
- Additional success, denial, failure, and edge cases: full-fit and capped shortlist counts, narrowed candidate count, every failure stage (config-read, client-missing, endpoint, DNS/target-resolution, credential-snapshot, credential-read, request-setup, transport, redirect with early HTTP status, 401, abort, timeout, unknown), outer cancellation preservation, malformed/out-of-range/unknown-stage/secret-bearing metadata rejection through both validators, PR #1315 default-off parity and PR #1318 402 failover unaffected.
- Smallest implementation expected to make the tests pass: independent skip objects, UI outcome priority with neutral i18n keys, bounded fields + validators, transport/loader stage marks and early native status callback.
- Refactoring and full-check commands: targeted `node --experimental-strip-types --test`, scoped Biome, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, full `npm run check`.

## Delivery

- Implementation steps: write red tests; implement skip decisions and UI; add enum/fields/validators/propagation/stage markers; update contracts/docs; run verification.
- Risks and rollback or recovery: older strict audit readers reject unknown `owned-selection` detail keys on affected pages; non-destructive recovery is restoring a compatible reader. Rollback restores prior behavior without schema changes.
- Verification evidence to include in the pull request: red/green evidence, targeted and full test counts, typecheck/lint/planning/compatibility results, head SHA, changed files.
