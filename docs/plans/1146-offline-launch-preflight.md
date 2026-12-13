# Offline private launch preflight

## Issue and problem

- Issue: #1146. Infra 347 e15332 observed canonical main 8bcbc3cc (tree d68357ffe139163cfa4aea4804a0b1850fcb3e19): the historical raw 018 launcher can start against 019 without invoking its rejecting migrator.
- No existing reviewed production entrypoint was identified; PM confirmed one supported offline entrypoint is needed.

## Scope and expected behavior

- Pin an immutable local Docker image ID and complete SQL bundle digest before launch. Require exact complete target history with canonical checksum/historical015 rules. Deny missing, mismatched or failed evidence without launching.
- No migrations, history/audit deletion, provider calls, production access or activation. Raw historical launcher artifacts remain unchanged and ungated.
- No IAM, secret-storage, usage or audit behavior changes. Diagnostics exclude driver/process errors and credentials.

## Design

- A host wrapper inspects the requested immutable image ID and runs only that ID, without pull or bind mounts, on an explicitly supplied isolated network.
- An in-image entrypoint loads the existing complete SQL bundle, verifies its digest and validates already-applied history in a read-only transaction using shared canonical migration validation. A process-local bootstrap handoff passes that same read connection to start-private-management.ts; it cannot silently switch to a separately configured target.
- Pin acceptance and target/configuration custody remain operator responsibilities. The preflight is point-in-time, not a concurrent migration fence. Production bootstrap, real signer/source authority, column grants, HA/TLS, admission/settlement and all previous holds remain open.
- Contract: contracts/offline-private-launch.md; linked additions in PRD, architecture and acceptance.

## TDD plan

- First regressions: synthetic 018 bundle on 019 history never launches; complete 019 rollback composition launches and preserves history/audit.
- Reject bundle/image mismatch, missing history, connection/load/close/process failures. Verify ordering and opaque errors.
- Reuse existing loader and canonical history comparison, then run focused tests and npm run check.

## Delivery

- Record red/green evidence and isolated operator/Infra acceptance requirements in the draft PR.
- New images must contain the new entrypoint; existing 1145/1143 artifacts cannot be relabeled. No merge or deployment is included.

## Verification evidence

- Red: focused launch tests against the initial always-deny implementation yielded1 pass/2 failures:019 rollback and pinned-image launch could not succeed.
- Green: focused launch/migration/source tests passed19/19, including an actual in-image child process, same-connection handoff,018-on019 denial and retained correlated audit through deliberately disabled-correlation composition.
- `npm run check` passed:11,811 passed,34 skipped, zero failed; type checking, lint, planning/link/contract/fixture-secret scan and all six pinned OpenRouter integrity checks passed. Additional missing/invalid image and process-failure assertions passed in the focused run; all production code was included in the full gate.
- Actual Docker/native isolated acceptance remains an operator/Infra action under the contract, not a result of these synthetic checks. Shared Git emitted pre-existing AppleDouble pack-index warnings; no Git repair was performed.
