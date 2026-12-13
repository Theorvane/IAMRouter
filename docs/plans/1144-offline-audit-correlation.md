# Offline passive evidence audit correlation

## Issue and problem

- Issue: #1144. Main `97619f7d` and #1143 provide authenticated synthetic snapshots but only request/principal/policy-version durable access audit.
- Infra item 347 e15255 confirms exact-envelope correlation is absent; its native evidence does not certify this change.
- Supplied sanitized REPORT SHA-256: `106b318dc10f69f371aa177440269d3c1f7e62f2eeccaab6718649a9cfa04022`.

## Scope and expected behavior

- Bind only non-secret digests derived from the same accepted verified envelope to the existing management access audit INSERT.
- Preserve current IAM, original freshness, envelope/binding expiry, final response fence, public redaction and all existing operational holds.
- No payload, signature, credential or caller-supplied hash storage. No activation, provider calls, production migration or grants.

## Design

- A private object-identity association joins accepted server snapshots to immutable correlation metadata; public JSON cannot supply that association.
- Correlation describes a fixed versioned envelope encoding, binding SHA-256 and pinned public-key SPKI SHA-256. It authenticates synthetic fixture bytes, not actual provider facts.
- Add nullable `evidence_correlation` in migration 019, leaving prior migrations and `policy_versions` untouched. Main ends at 018 and no open PR exists at numbering review. Recheck before publication.
- Coordinator explicitly approved additive nullable migration, legacy SQL without correlation and atomic fail-closed correlated writes. Missing migration must fail only the correlated path.
- Rollout: separately review migration and role requirements, apply schema before enabling correlated composition; rollback by disabling that composition, retain column/data. No production rollout is authorized.
- Contract: `contracts/synthetic-passive-health.md`; PRD, architecture and acceptance will describe the opt-in extension. Authority, source custody, HA/TLS, admission and settlement remain held.

## TDD plan

- Extend canonical synthetic management integration to assert stored exact digest/key/binding correlation, no public leakage, and NULL legacy rows; expected red: missing audit column/metadata.
- Cover replacement between requests, denial before source access, expiry, audit failure and absent-migration correlated failure with unchanged legacy writes.
- Use disposable PGlite and PostgreSQL where available, no remote production data.
- Run focused tests, strict typechecks/lint and `npm run check`.

## Delivery

- Implement snapshot association, server-only propagation, additive schema and conditional atomic INSERT.
- Publish a narrow draft PR linking this plan and recording red/green evidence, checks and blockers.
- Retain all operational holds; independent review is arranged by PM. PostgreSQL verification gaps must be reported explicitly.

## Verification evidence

- RED: canonical management regression failed with SQL 42703, missing `evidence_correlation` column. Snapshot immutability regression then failed `false !== true` before freezing the accepted snapshot.
- GREEN: 23 focused tests passed with zero skipped using an isolated loopback PostgreSQL 17 container for the optional native contract and disposable PGlite/files for canonical management. No existing database was used.
- Native contract verifies legacy writes before migration, failure without schema and no partial audit row, old rows remaining NULL after migration, correlated and legacy writes after migration, unchanged policy versions, rejected malformed metadata, and synchronous-commit-off failure without insertion.
- Canonical composition verifies exact digest/key/binding correlation, replacement, identity-copy rejection, public redaction, current authorization before source, absent-schema failure with no downgrade, audit failure, original expiry and expiry after committed audit. This is synthetic composition evidence; native source authority, deployed roles and HA/TLS are not accepted.
- Final `npm run check` exited 0: 11,841 tests, 11,807 passed, 34 skipped and zero failures; both strict TypeScript projects, lint, planning/link/contract/fixture checks and all six pinned OpenRouter schema checks passed.
- First full check: 11,841 tests, 11,805 passed, 34 skipped, two failures in stale latest-migration expectations (018 vs 019). Update those expectations and their extra-history rejection case without relaxing the complete-history gate. Current protected-import contract/docs now name 001..019. An 018-only artifact cannot reopen 019 history; rollback needs a 019-capable artifact with composition disabled, not history deletion.
