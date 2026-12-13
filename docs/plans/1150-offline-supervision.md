# Offline deployment supervision and lock-loss fencing

## Issue and problem

- Issue: #1150; owner-authorized item1416, Infra347 e15443/e15448 and sanitized `item347-fence-recovery/REPORT.md`.
- At canonical main `70082372`, a dedicated advisory session can die while its workload serves; a new client can acquire the lock, and raw launch bypasses participation.

## Scope and expected behavior

- One reference single-host Docker/PostgreSQL supervisor for deploy, migrate and explicitly selected 019-compatible rollback. Persist target/workload identity before creation, serialize local entrants, hold a dedicated actual-target DB session, and withdraw supervisor ingress immediately on detected loss.
- Stop the exact recorded workload, disable its unique DB LOGIN and terminate/verify its sessions before clearing operation state. Unknown cleanup leaves durable blocked state. Reacquisition alone never admits replacement.
- Trusted host, Docker daemon and DB administrators are outside the delegated operator threat model. Operator has no daemon socket, supervisor configuration/state, database capability or workload credential. Prove those denials with fresh synthetic resources.
- No production, LXC, existing service, real credential, provider or multi-host action. No schema downgrade/history deletion, application IAM/audit/usage change or automatic rollback.

## Design

- A trusted CLI inside the Docker internal network reads owner-only fixed configuration and uses the local daemon's Unix-socket API. Atomic durable per-target journal plus exclusive directory prevent local races, including after supervisor crash; crashed/unknown ownership requires administrator fencing and explicit recovery, never automatic stale-lock stealing.
- A dedicated direct PostgreSQL client acquires the fixed database advisory key before provisioning a unique per-operation LOGIN. Separate trusted administrator connection owns role/session fencing. Fixed reviewed runtime or migration base roles supply privileges; callers cannot supply SQL, commands, targets or role membership.
- Exact immutable image and bundle pins, isolated network, approved embedded factory and canonical migration loader remain required. Runtime has no host-published ports; supervisor-owned loopback ingress forwards within the isolated network. Migration uses a fixed canonical in-image script, not arbitrary shell.
- Alternatives: advisory locking alone loses ownership on disconnect; an application flag does not exclude raw launch; multi-host consensus/fencing is outside the confirmed reference topology.
- Production supervisor/DB grant approver, production factory, HA/TLS and all prior activation holds remain UNKNOWN/unresolved. Contract: `contracts/offline-supervision.md`; update PRD, architecture and acceptance with reference-only scope.

## TDD plan

- First public lifecycle regressions: lock loss during serving withdraws ingress before stop; failed workload/DB cleanup leaves blocked state; independent replacement races deny; unknown previous identity denies.
- Verify migration and explicit rollback share the same gate and preserve canonical019 history/data. Test raw launch denial under an actual nonprivileged OS identity and independent restricted DB login in fresh Docker/PostgreSQL resources.
- Run focused tests RED before implementation, then GREEN, native isolated rehearsal, `npm run check` and whitespace checks. Retain failed attempts honestly.

## Delivery

- Preserve merged #1149 branch, create fresh issue-numbered branch in the existing workspace, publish PR with plan and red/green/native evidence, watch CI/review and fix asks. No self-approval or merge.
- Recovery requires a trusted administrator to prove the recorded workload absent and its role/sessions fenced. File removal alone is not that proof. New source requires a new independently reviewed immutable release; never relabel1149.

## Verification evidence

- RED: the initial rejecting lifecycle stub failed all five lifecycle cases. The incomplete idle-journal regression subsequently failed with missing expected rejection, and cancellation of an indefinite daemon wait timed out at500ms. Each passed after its focused implementation.
- GREEN: lifecycle/configuration/durable-state/daemon boundary tests pass. Native acceptance uses actual CLI children, independently competing migration/rollback entrants, an intentionally delayed synthetic shutdown, actual PostgreSQL lock-backend termination and a delegated UID10001. Readiness withdrawal precedes cleanup; the prior unique role/sessions disappear, raw launch lacks runtime DB grants, and failed cleanup authority retains `blocked` state and denies replacement.
- Explicit019-compatible feature-disabled rollback and canonical no-op migration preserve all19 migration rows and the existing synthetic correlated audit row exactly. This is listener/lifecycle acceptance, not a new authenticated login/session, provider or production-factory certification.
- Native execution checks every copied source member and the installed pg/zod versions against the current lock, seals the synthetic image archive, and removes only its exact test containers/network/volume/image. Evidence and retained failed attempts: `/Users/jungwon/.orca/artifacts/item1416-1150-supervision/`.
- Earlier host-side attempts found this Docker backend does not publish ports on internal networks; the reference now runs the controller inside that network with no workload host ports. A BuildKit attempt treated a raw image ID as a registry name and failed resolution; final assembly uses only already-local immutable sources without registry lookup. An initial fixture lacked required management startup reads; granting only the separate synthetic runtime reads fixed the fixture without broadening preflight grants. These failed attempts are retained, not passing acceptance.
- `npm run check` passed:11,823 passed,35 skipped, zero failures, including type checking, lint, planning/link/contract/fixture-secret scan and all six pinned OpenRouter integrity checks. After the final evidence-only native-test updates, type checking, lint, document checks and the opt-in native test passed again. Existing lint warnings and shared AppleDouble Git pack-index warnings were retained without unrelated repair.
- The sealed native image is Docker daemon/OCI manifest ID `sha256:bcc717f1e2be166c3a692a04807f67cf73f6686b46bc17b504bc3c58789a6298`;1139 copied files were verified with source-membership SHA256 `7a66fa054bfaf26e7662d1971b4a1eea688bc014ff2c84dd201eebeb7d75500d`. Node22.24.0, pg8.23.0 and zod4.6.6 were observed, with pg/zod matching the lock. The SQL digest is unchanged at `4adae3fd2315663a561dce950d096bd23bd2af027611c9a5bdeff6eb1c2e3b4f`. The647ms withdrawal observation includes a deliberately raced entrant and is not a deadline guarantee.
- Exact reviewable head is reported in the PR. Production supervisor/DB grant authority and multi-host acceptance remain unresolved.

## Review-preparation hardening

- A new RED regression showed an awaited fencing-phase journal write could postpone actual shutdown after readiness withdrawal. Persist that phase alongside fencing and await its success before release; a stalled filesystem may keep the gate blocked but cannot postpone the first workload stop attempt.
- A separate RED regression showed an absent journal was treated as first startup even though it could represent lost state over a prior workload. Missing state now denies. Initial enrollment is an administrator-owned quiescence assertion, not automatic executor initialization; the fresh native fixture seeds a versioned idle journal only after creating its new database. Concrete execution also requires the journal's actual system/database binding to match fixed config.
- These tighten the approved deny-on-unknown-ownership scope. Production enrollment authority remains UNKNOWN; no new production grant or automatic recovery is introduced. Final-head native pins and current full-gate evidence are recorded in the PR and retained report.
- GREEN after hardening:13 focused cases passed (native test separately opt-in), and fresh native acceptance passed again with source-membership SHA256 `23dd414fe67f23c7b5fd0f0ca95b061276b29d3f5300f9f4298c4e55a82058ee` and synthetic Docker identity `sha256:66a8eb3c7c5988fbc5e612c943e37ae62688e38278bd5cad4ecf3cffe8a9a6b8`. The first hardened native attempt timed out during fresh PostgreSQL initialization while two full gates overlapped; it is retained, and the same test passed unchanged after the superseded gate was stopped. The final complete gate runs against the hardened code; earlier counts/pins above are explicitly prior evidence.

## Independent P2 follow-up

- Review on `fd1719c6`, [discussion](https://github.com/Theorvane/OpenGranter/pull/1151#discussion_r4904723539), identified the same ordering problem at the running-phase write: the workload already exists while that persistence may stall. A bounded regression failed for both running persistence and publication stalls (six existing cases passed, two new cases failed).
- The loss callback now withdraws ingress and independently initiates both fences without waiting for the outstanding path. These early attempts are not release evidence. Final cleanup waits for initialization/serialized persistence to settle, awaits early fencing and repeats both boundaries before recording idle/releasing the gate. No new journal write is started by the callback, preserving serialization and denial under unknown state.
- A further bounded RED case proved sequential final cleanup could postpone DB fencing behind uncertain workload stop. Both final fences now start independently; finalization prevents launching a late untracked early attempt. Sixteen focused cases pass, including prompt workload/DB fencing during each stall, no phase-write overlap, independent cleanup and no early release. Fresh native/full gates and exact new head are retained in the PR/report. No target, production authority or topology changes.
