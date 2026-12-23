# Self-service registration repair

## Issue and problem

Refs #1211 and THE-224. Deployed users receive generic unavailable messages during self-service model registration. Both management surfaces share the same panel and discard backend error details.

## Scope and expected behavior

Reproduce the owner journey with disposable PostgreSQL and documented split roles. Correct proven defects and expose only bounded, actionable error codes in English and Korean. Preserve IAM, CSRF, SSRF, encrypted custody, accounting and independent attested-route authority. Native protocols and delegated OpenRouter remain outside this direct JSON path.

## Design

Trace management HTTP, storage, registry and runtime boundaries; keep endpoint restrictions explicit and provider account eligibility aligned with the server. Do not forward raw exception or upstream response text. Existing provider accounts must work without re-registration when eligible. No new domain decisions or ADR are expected; live infra evidence remains an external dependency.

## TDD plan

First extend the PostgreSQL role test to execute actual registration, registry and router operations using the grant template; expect permission failures if grants are incomplete. Add public-boundary errors and UI regression cases before implementation. Verify success, denial, malformed requests and unavailable storage without leaking secrets. Run npm run check, the installed PostgreSQL self-service suite and all three management builds.

## Delivery

Record message origins, condition/status matrix, red/green evidence and exact deployment prerequisites. Open a review PR referencing the original issue and Linear ticket; do not merge or modify LXC 125. Rollback is the prior application build and explicit revocation of any additive grants after disabling the feature.

## Findings and verification

The original SQL grant template lacks `SELECT(event_id)` for audit `INSERT ... RETURNING`; a real PostgreSQL regression failed with permission denied and passed after the narrow grant. The registration selector offered unsupported accounts, protocol metadata admitted unsupported Codex OAuth dialects (including an API-key metadata override), and the controller discarded all error bodies. Backend eligibility now drives registration choices; reviewed reason codes explain account/discovery/audit failures in both locales without exposing exception text. Audit failure remains HTTP 503 with no success confirmation. No endpoint restrictions were relaxed and no new migration is needed.

Red evidence: `test/self-service-models.test.ts` targeted tests failed for actual management audit under published role grants, missing account/discovery reason codes, unsupported OAuth admission, and missing audit recovery reason. `test/self-service-panel.test.ts` failed for generic storage errors and offering ineligible accounts. All pass after the repair.

The installed PostgreSQL suite covers the complete Providers & Keys to proxy-token/live Playground journey with separate reader, writer and inference roles, plus pre-021 account reuse, unavailable custody, malformed discovery, private DNS denial, quotas, budgets, revocation and rollback. Three builds cover the serialized built-in dashboard, legacy workspace bundle and shadcn workspace assets. The [diagnostic contract](../contracts/self-service-registration-diagnostics.md) records message provenance, statuses and deployment prerequisites. Live LXC configuration/provider validity remains an infra verification dependency; this work does not modify it.

## Independent review follow-up

P2 requires callable Playground models and new router candidates to use current account eligibility, while keeping saved definitions and existing candidates visible for repair. Reload must reconcile selection and show account recovery instructions across both shared-controller surfaces. P3 requires contradictory credential-configured metadata to fail closed when the catalog forbids keyless operation, while supported keyless accounts remain eligible. Write focused controller and PostgreSQL regressions first, then run the full checks, restricted-role suite and management builds; record the final head and evidence in PR #1214 and THE-224.

The focused red run reproduced both findings (three unavailable live options retained, and missing expected rejection of contradictory OpenAI metadata). The green installed PostgreSQL/controller run passed; it additionally verifies repair-definition visibility, selection replacement, partly eligible routers, supported keyless preservation and narrow-reader access. Recovery is covered in English and Korean. All three management builds pass; final aggregate and hosted CI results are recorded in the PR.

A focused re-review of d754a7f8 found that malformed successful replacement diagnostics can clear the prior eligibility filter before validation completes. Add a regression starting with a known account exclusion followed by malformed diagnostics, then stage replacement accounts, problems and eligible IDs locally and publish only after complete reload validation. Preserve the prior validated choices, disabled submission and recovery guidance on failure.

The malformed-reload regression failed with two excluded options reappearing, then passed after staging replacement account lists, recovery problems and eligibility IDs locally. All 22 shared controller/dashboard/request tests pass, including malformed arrays, malformed rows and partially valid replacements; failed validation retains the prior exclusion and recovery text.
