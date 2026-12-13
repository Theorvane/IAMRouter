# Offline preflight privilege and deployment fence

## Issue and problem

- Issue: #1148; follow-up to merged #1147 at canonical main ae091772, PM item1409 and Infra item347 e15397.
- Native acceptance found that existing ACCESS SHARE schema locks need additional privileges and that validation commits before serving. Full-table SELECT was sufficient but exposes protected rows; it was not established as necessary.

## Scope and expected behavior

- Document verified narrower column grants on the actual launch connection, separate history permissions, residual visibility and concurrency limits.
- Require a deployment-owned shared fence across preflight/service lifetime and migration; exclude direct raw launches from support.
- Replace only the explicit ACCESS SHARE statements in both existing validators with zero-row SELECTs over their fixed table identifiers, retaining equivalent transaction-held locks with column SELECT privileges. Preserve canonical schema/history checks, independently committed migrations, fail-closed identities,019 rollback and historical artifacts. No new lease API, production access/grants/migration/rollout, provider calls or merge.
- No API, IAM, audit, secret or usage behavior changes. Production approval owner and packaging enforcement remain unresolved.

## Design

- Preserve AccessShareLock coverage and lifetime using `SELECT FROM <fixed-table> LIMIT 0`; validate candidate one-column SELECT grants using disposable PostgreSQL17 and the actual `launchOfflinePrivateManagement` boundary. Existing catalog validation remains unchanged.
- Require operator serialization before connection/preflight through confirmed process stop, with the same resource fence used by every migrator and schema/history-changing maintenance path. Application preflight does not enforce this fence.
- Alternatives: full-table SELECT is broader; a privileged SECURITY DEFINER lock helper adds authority/code; replacing locks with metadata reads alone weakens DDL protection; a new advisory lease API changes lifecycle contracts. None is introduced.
- Coordinator confirmed the narrow direction and then explicitly approved the equivalent-lock change on2026-12-13 after correction of an initial role-probe error. Exact production role/grant approval owner is UNKNOWN; no named owner is inferred.
- Update `contracts/offline-private-launch.md`, PRD, architecture and acceptance; retain earlier plans and reports as historical evidence.

## TDD plan

- First regression: actual launch boundary succeeds with only history/one-column grants under a restricted role; existing explicit LOCK TABLE must fail for insufficient table privilege. Run and retain RED before changing validators, then GREEN after the minimal replacement.
- Native verification: missing history/column privilege denies before start; exact columns allow canonical019 preflight; non-granted columns and writes deny; existing locks block conflicting DDL only until validation commits; history DML remains unfenced.
- Demonstrate a cooperative external PostgreSQL advisory fence in both directions, including busy denial and release, without claiming integration into the application or a deployment supervisor.
- Run document/link/contract checks and whitespace checks; record native commands/results and limitations.

## Delivery

- Publish a focused draft PR with this plan, native evidence, applicable checks and unresolved operational holds. PM coordinates independent review.
- Reverting the validator SQL requires the previous full-table lock privileges and must not trigger an automatic privilege escalation. Do not alter history, migrations, historical images or protected resources.

## Verification evidence

- RED: the new public launch-boundary regression failed with `Offline launch unavailable` on existing explicit LOCK statements. Native PostgreSQL17.12 separately logged permission denial on `LOCK TABLE owned_configuration_revisions IN ACCESS SHARE MODE` under direct LOGIN `launch_reader` after column/history grants. No production source was changed before RED.
- GREEN: the same regression passed after replacing only the two validators' explicit lock statements with zero-column, zero-row SELECTs. Its eleven revocation cases cover all ten table grants and history grants; every denial leaves the start callback uncalled.
- Native PostgreSQL17.12 (Homebrew, aarch64), Node22.23.2, private Unix socket and `listen_addresses=''`: the actual launch function opened the standard PostgreSQL adapter as LOGIN `launch_reader`, with no superuser/create-role/create-db/replication/bypass privileges, no table SELECT on the ten schema tables and pool max1. The start callback received the same connection object. All ten candidate column grants plus separate history version/checksum grants passed; each missing column and missing history checksum denied.
- Native `pg_locks` observed all ten schema AccessShareLocks plus history AccessShareLock simultaneously, paused before the validation transaction ended. Ten separate `ALTER TABLE ... ADD COLUMN` attempts timed out with SQLSTATE55P03. A no-op history UPDATE succeeded and was rolled back, proving the lock is not a history-write fence. After validation committed, DDL succeeded, proving it is not a serving-lifetime fence.
- Non-granted payload/configuration columns, full multi-column table reads, history application time and DELETEs denied. Granted namespace/revision values and row count were readable, so residual disclosure is explicit. Complete019 history and a preexisting synthetic correlated management audit row remained unchanged.
- Two independent external PostgreSQL sessions demonstrated a cooperative fixed-key advisory mutex: busy acquisition denied in each direction, explicit release admitted the other participant, and session close released the lock. This is a primitive demonstration, not an integrated deployment supervisor, loss-recovery proof or application enforcement.
- Retained unsuccessful probes: an initial psql transaction rolled back SET ROLE and misleadingly ran a later lock as the administrator; direct restricted LOGIN disproved that result. The first launch harness also used a fixture role lacking LOGIN. Both were corrected externally and their failed logs retained. Neither is passing evidence. Prior Infra347 table-grant/native Docker evidence remains unchanged and historical; no new Docker image, production factory or packaging control is certified here.
- `npm run check` passed:11,812 passed,34 skipped,0 failures; type checking, lint, planning/link/contract/fixture-secret checks and all six pinned OpenRouter integrity checks passed. The complete019 SQL bundle digest remains `4adae3fd2315663a561dce950d096bd23bd2af027611c9a5bdeff6eb1c2e3b4f`.
- Disposable PostgreSQL was stopped after verification; no TCP listener, protected database connection or provider call was used. No migration SQL, historical report/image or CLAUDE.md symlink was modified. Preexisting shared AppleDouble pack-index warnings were retained without Git repair.
