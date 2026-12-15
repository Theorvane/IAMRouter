# Custodied management019 startup

## Issue and problem

- Issue: #1162. The reviewed protected management019 structural tool is not wired into startup. Existing offline entrypoints remain unchanged and do not gain that attestation.
- Inputs: reviewed protected packet manifest `bad20ddffc664601d0cafae76c1bd0fd0443092c276a201e625c7455e3289e83`, complete canonical001–019 SQL and its exact no-inheritance contract.

## Scope and expected behavior

- Add a separate opt-in builtin management executable and fixed PostgreSQL factory. Protected JSON supplies exact target, separate custody/runtime DB connections, approved NOLOGIN DDL owner, origin and loopback port. No arbitrary factory/environment, saved receipt, optional writer, SSO, enrollment or provider path.
- Acquire the actual-target lifecycle advisory lease and hold table DDL custody locks before target/history/structure validation and readiness; retain through serving. Check reader target independently. Deny missing/mismatched authority and withdraw/close on detected loss.
- Preserve all existing default entrypoints. No actual VM122 grants, deployment, first-admin, TLS or release approval.

## Design

- Reuse the exact reviewed019 validator/expected artifact with fixed imports. A dedicated custody connection holds the shared1150 lifecycle lease and table locks; a separate bounded autocommit reader preserves durable auth audit semantics.
- Fixed loopback server composes existing browser/handler/commit guards. Live authority checks precede/finish request handling, and detected loss closes active sockets before cleanup. A restarted process reacquires and revalidates everything.
- Protected input uses the unchanged private-path predicate plus descriptor-bound size/owner/mode checks; no root0440 guard relaxation or delivery adapter.
- Superuser/control credential custody, all maintenance-path participation, durable service fencing after supervisor SIGKILL, source/dependency/image appointment, actual effective grants, first human/IAM, private TLS and explicit recovery release/restore ceremony remain operational approvals. This executable is not an automatic restored-journal recovery path.
- Recovery candidate requires separately selected management-only images and exact pins; do not rename owned/same-image evidence. If an independently reviewed prior recovery release/build is absent, record the exact dependency rather than invent acceptance.

## TDD plan

- First regression imports the missing module and requires absent config/authority and a mismatched target to deny without a listener.
- Disposable PostgreSQL17 tests: full019 narrow reader, target mismatch, absent DDL ownership/custody, lifecycle contention/loss, no-inheritance drift, DDL interference, auth/audit failure and stopped sessions. Dummy private config files exercise permitted and unsafe intake.
- Run focused tests, strict types/lint, document checker and full `npm run check`. Record red/green and limitations in the PR.

## Delivery

- Implement only the new fixed composition and its tests/contracts. Own PR checks and review fixes; no merge or target activation.
- Preserve prior assets; publish a new protected evidence successor with checksums and recovery/build blockers.

## Validation and remaining dependencies

- RED: the new public-boundary test failed at the missing module before implementation. A native serving-lifetime regression separately failed because loss had no awaitable failure result; the executable now awaits the service lifetime and reports detected authority loss as failure.
- GREEN: final focused3 tests, strict typechecks and lint/doc checks pass. The complete development `npm run check` passed11846 tests with36 environment skips/0 failures; final lifecycle/focused changes also have targeted revalidation and require exact-head CI. Lint retains repository warnings/information.
- Disposable Homebrew PostgreSQL17.12: all47 reviewed preflight cases against the imported repository module pass, plus11 fixed-composition target/authority/intake/DDL/socket-auth/loss/restart/backup-restore cases. Synthetic cluster/dump cleanup passed. A separate restored DB preserved history, credentials and audit, and rejected the stale target OID; no new target was adopted.
- Reader and SET ROLE owner require explicitly approved EXECUTE on pg_control_system() for independent binding; this does not add sequence grants. Custodian ownership/maintenance/service authority, actual effective grants, host/first-human/TLS and supported-topology acceptance remain held.
- No accepted earlier image contains this new entrypoint/validator/asset, and the default Dockerfile only ships gateway startup. A separately reviewed management build/recovery appointment is the exact remaining image dependency; no owned/same-image repin or cross-image restore claim is substituted.

## Independent lifecycle review fixes

- Exact106a89a review6345797465/item1498 found a pending listen escaping cached cleanup (P1) and reader-close rejection skipping custody.end (P2). Two extracted original-order regressions fail RED for late listener and skipped custody; original independent probes remain preserved.
- Fixed listen scheduling assigns its barrier before deferred start, checks cancellation before binding and settles/closes late listeners before connection cleanup. Reader failure still attempts custody closure after the listener is closed; cleanup uncertainty makes close/wait fail, and the supported CLI exits1 so unknown handles cannot keep it alive. No default entrypoint changed.
- GREEN: six committed focused/lifetime cases include real Node loopback late-bind/port replacement, reader-close fault/replacement and pre-start cancellation. Fifteen disposable PG17 cases additionally inject a delayed actual CLI listen/abort and a reader close rejection before actual pool closure; both exit1 and a replacement acquires the real lease and serves on the same port. Graceful CLI exit0, normal loss, prior history/audit/session and backup/restore cases remain passing. No real target or image recovery acceptance follows.
- The unsupported-major and missing-expected-artifact tests now assert recorded SQL counts outside the caught rejection, preventing their own assertions from satisfying the failure expectation.
