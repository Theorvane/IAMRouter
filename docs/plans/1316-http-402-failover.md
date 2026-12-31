# Issue 1316: pre-delivery upstream HTTP 402 account failover

## Issue and problem

- Issue: `#1316`
- Problem and affected users: a discarded-body upstream HTTP 402 payment rejection on one self-service account stopped routing even when siblings on other accounts or the same upstream model on a healthy account were available. Playground and public chat users received a terminal provider failure after one rejected account while healthy backup accounts remained untried.
- Current behavior and evidence: `classifyRoutingFailure` treats every 4xx except 408/429 as terminal (`src/routing/failure-disposition.ts`), including a complete pre-delivery HTTP 402 with `contentDelivered=false`, `possiblyBilled=true` and `httpStatus=402` (`src/providers/direct-chat.ts`, `src/gateway/self-service-runtime.ts`). Runtime accounting records the failed attempt and retains uncertain billing, but managed routing never reaches the next candidate. On live schema 022 (`d9b654d9`) `model_health_state` and `model_health_probe_events` do not exist, so durable health cannot provide account protection and the bounded process-local soft store currently only demotes pair-scoped 404/timeout entries.

## Scope and expected behavior

- In scope:
  - Add an explicit complete pre-delivery upstream HTTP 402 failover exception after abort/content/hard-quota/incomplete-2xx vetoes and before generic 4xx. Preserve exact `httpStatus: 402`, `possiblyBilled: true`, unverified billing, prior timeout exposure and duplicate flags; count every sent attempt against quota and ceilings; invent no zero charge or zero usage.
  - Keep terminal: hard or incomplete 429, incomplete 2xx, client abort, `contentDelivered=true`, overall deadline expiry, usage/audit handoff failure, and exhausted candidates. Generic 400/401/403/404/422 remain unchanged.
  - Skip siblings on the failing `accountId` only: derive active 402-blocked accounts from active 402 rows in the existing health map at planning and admission, plus a request-local failed-account set for durable write failure or cooldown expiry within the same route. Reuse the existing bounded soft cooldown store with an account-scoped digest key for degraded/absent durable health, committing only after successful usage and attempt audit handoff. The same upstream model on a different healthy `accountId` remains eligible; never group by vendor, origin or model name; retain pair-only scope for model-specific restrictions (404 etc.); never expand the admitted plan.
- Out of scope:
  - Jev skip/timeout label fixes (Hotfix B pending Infra SQL), Playground 7,000 ms attempt and 24,000 ms total timeout changes (Hotfix C), `src/usage/durable-reservations.ts`, new migrations, background probers or UI wording changes.
- User-visible behavior and API or data contract:
  - A complete pre-delivery HTTP 402 on an account fails over to another eligible account while preserving exact observed `httpStatus=402` and unverified/possible-billing accounting; sibling candidates on that account are skipped before liability admission, and the failing account is skipped on later requests while its cooldown is active. When durable health rows exist, active 402 rows block the whole account; without durable health, the bounded soft cooldown provides the same account-scoped skip and expires cleanly. All candidates blocked ends in a finite terminal failure with zero plan expansion.
- Permission, secret, usage, and audit effects:
  - No IAM, limits, secret custody, reservation or quota relaxation. Every sent attempt continues to receive its liability row and usage handoff; pre-delivery 402 keeps `possiblyBilled: true` and any prior duplicate flag, with no inferred usage or zero charge. Audit and usage failures stop remaining candidates. Soft cooldown keys remain digests only; no raw identifiers, bodies, prompts or secrets are retained.

## Design

- Proposed flow and affected components:
  - `src/routing/failure-disposition.ts`: remove 402 from the generic non-retryable set and return `disposition: 'failover'`, `cause: 'client-error'`, `healthSignal: 'cooldown'`, `httpStatus: 402`, `billingGuarantee: 'unverified'` only for complete pre-delivery 402, after the existing abort/content/hard-quota vetoes. Existing owned-route cooldown projection consumes the signal without surface changes.
  - `src/gateway/self-service-runtime.ts`: extend the bounded soft store with account-scoped digest methods sharing the same 1,024-entry bound/sequence guards; derive active 402-blocked accounts from the health map at planning (candidate `healthy=false`) and fresh admission, plus a request-local failed-account `Set`; record a 30 s account-scoped soft observation on pre-delivery 402 only when durable health is inactive/degraded/write-failed, committed through `invoke-jev-managed-route` after usage and attempt audit succeed; clear account soft state on observed HTTP 200 and newer durable `ok`/`manual_reset`; skip blocked accounts in pre-attempt admission before liability insertion.
  - `src/routing/invoke-jev-managed-route.ts`: extend the pending `SoftCooldownObservation` with an optional `scope: 'account'` so the existing post-handoff commit callback can record the account-scoped key without changing retry/deferral or veto logic.
  - Update only the 402 policy lines in `contracts/self-service-models.md` (lines 56, 302) and `docs/acceptance.md` (line 2797), plus this plan.
- Alternatives considered and reason for the choice:
  - Removing 402 from the 4xx set alone was rejected: the generic 4xx stop branch would remain and sibling accounts would still not be isolated.
  - Per-vendor/origin/model grouping was rejected: billing rejection is account-scoped, and grouping by a shared upstream model would wrongly block healthy accounts.
  - Requiring durable `model_health_state` was rejected: live schema 022 lacks those tables; bounded process-local memory plus the request-local set must work when durable storage is absent, read-only or fails.
- Open decisions and dependencies:
  - The soft 402 account cooldown duration is 30,000 ms, matching the existing first short healthy backoff step; no persistence or migration is added. Jev-facing 402 labels remain Hotfix B; timeout tuning remains Hotfix C.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Contract: `contracts/self-service-models.md`; acceptance: `docs/acceptance.md`; no PRD/architecture/ADR change is required for this narrow policy correction.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - New regression tests fail before implementation because a pre-delivery HTTP 402 returns terminal `stop`/`client-error` and never contacts the healthy backup account; account-scoped sibling skip, degraded-store skip, expiry/recovery, same model on another account, and all-blocked terminal behavior also fail.
- Additional success, denial, failure, and edge cases:
  - Timeout -> 402 -> healthy account success preserving 402, `possiblyBilled=true`, duplicate flag, per-attempt usage/liability accounting and no abort; within-request and cross-request same-account sibling skip; same upstream model on a different healthy `accountId` succeeds; soft and durable cooldown expiry/recovery; absent tables, read-only and failed durable writes; request-local skip after write failure and mid-route expiry; all accounts blocked terminal with zero plan expansion; terminal vetoes (hard/incomplete 429, incomplete 2xx, client abort, delivered content, deadline, usage/audit failure, exhaustion); unchanged 400/401/403/422 behavior.
- Smallest implementation expected to make the tests pass:
  - Pre-delivery 402 classification exception; account-scoped soft key methods plus active health-map 402 derivation, request-local set and admission skip; optional account scope on the existing soft observation commit.
- Refactoring and full-check commands:
  - Targeted `node --experimental-strip-types --test test/http-402-failover.test.ts test/phase1-routing-planner.test.ts test/model-health-runtime.test.ts test/jev-managed-invocation.test.ts test/self-service-ranking.test.ts`; scoped Biome on changed files; `npm run typecheck`; `npm run lint`; `find . -name "._*" -not -path "./node_modules/*" -delete && python3 scripts/check.py`; `npm run compatibility:check`; `git diff --check`; full `npm run check` with exact pass/fail/skip/cancel counts.

## Delivery

- Implementation steps:
  1. Write this plan and failing red tests (classifier and runtime regressions); run them and record failures.
  2. Implement pre-delivery 402 classification exception and account-scoped soft/health/request-local skip.
  3. Update contract/acceptance 402 lines, run targeted and full verification.
  4. Commit with required DCO and `Assisted-by` trailers, push non-force with command-pinned `GH_TOKEN`, and open a draft PR to `main` with `Closes #1316`, before/after behavior, veto checklist, rebase note for #1315 overlap and exact test counts.
- Risks and rollback or recovery:
  - Account-scoped skip may prefer a healthy backup account over a previously rejected one until its 30 s cooldown expires; expiry/recovery is verified. Soft state is process-local and disappears on restart. Rollback removes the 402 exception and account-scoped skip with no data migration; existing pair-scoped 404/timeout behavior remains unchanged.
- Verification evidence to include in the pull request:
  - Red/green test evidence, changed files, exact head SHA, scoped and full validation results with exact test counts, and remaining scope notes (no Jev label/timeout/db/reservation changes).

## Round 1 review fixes (review 6569424174)

- P2 shared classifier opt-in: `allowPaymentFailover` defaults to false in `classifyRoutingFailure`; only self-service passes `true` at both its runtime classification and through `OwnedRouteInput`/`JevManagedRouteInput` to managed classification. Non-self-service owned-gateway callers retain terminal 402 stop behavior; same-registration regression proves one send and one possibly-billed record.
- P2 unreadable health-map SELECTs: per-request `healthMapUnreadable` tracks failed planning/admission health-map reads and treats durable health as degraded for pending and post-handoff soft learning, including commit guards, so the 30 s account soft cooldown still records when the writable upsert works but SELECTs fail; faulted-SELECT, T+29,999 skip, T+30,000 expiry recovery and normal successful SELECT read tests cover it.
- P3 process-local test gaps: failed-write test now verifies the same runtime skips at T+29,999 before expiry recovery, and veto handoff faults are one-shot while reusing the original runtime so accidental soft learning is caught.
