# Offline protected inactive import operator

Run `npm run --silent protected-import -- /absolute/reviewed/operator-adapter.mjs` with Node.js
22.14 or newer. Ship a reviewed checkout with its lockfile, dependencies, `src/`, the
entry point `scripts/protected-import.ts` and complete exact `migrations/` bundle.
Install with `npm ci --ignore-scripts`. This is local source packaging, not a global
binary or approved deployment. No push until PM release; independent review and CI
remain required before publication.

## Minimal operator inputs

The absolute adapter argument is trusted executable code, never selected by request
data. Independently review it and protect it and its directories against replacement.
This change approves no adapter, issuer, key, connection target, human or reference.
The module exports `openOperator()` returning `{ ports, close }`. `close()` releases
the connection; the adapter must release resources itself if setup fails. Ports are:

- `connection`: existing `MigrationConnection` targeting an explicitly approved isolated
  database/schema. No implicit connection strings or environment defaults.
- `namespace` and `configuration`: a valid configuration identifier, existing protected
  handoff paths plus independently verified exact manifest digest, snapshot ID and positive
  generation. Ports are validated and captured once before any database access; an invalid
  namespace fails before migration reads or preflight. Absolute paths,
  private file/directory modes, ownership, bounded reads and no final symlinks remain
  enforced by the existing file loader.
- `verifyAccessToken`: explicitly approved token verifier returning verified issuer/subject
  or undefined. For JWT use the existing RFC9068 local-JWKS verifier with independently
  approved issuer, audience and public keys. Never decode-and-trust claims or accept a
  nominated principal. Existing persisted exact SSO human binding, active status and both
  `routing:WriteConfiguration` and `routing:ImportConfiguration` remain mandatory.
- `verifyCredentialReference(reference, signal)`: explicitly approved reference-only
  existence/access verifier for already provisioned references. Only literal boolean
  `true` succeeds. Fetch no raw credentials, install/delete no secrets, contact no provider
  and log no references or tokens. No allow-all implementation is bundled.
- `now`: trusted millisecond clock. Adapters must cooperate with cancellation and keep
  protected values, tokens and driver exceptions out of logs.

Provide one JSON object on stdin followed by EOF. Never put tokens in shell history,
argv or Git. Fields retain the existing bootstrap contract: `accessToken`, `requestId`,
`operation` (`dry-run`, `apply`, `rollback`), exact mutation `confirmation`
(`snapshotId`, `generation`, `manifestDigest`) and optional exact `reconciliation`
records from dry-run for a changed generation. JSON cannot select trust, actor, policies,
database, paths or adapter. Stdin is capped at 1 MiB and must be valid UTF-8; invalid
bytes fail closed before parsing. The original received stdin byte chunks and the joined
buffer are cleared before cleanup; JavaScript strings cannot reliably be erased. Use
protected-process controls.

Output is metadata-only `ProtectedImportResult` JSON. Status 200 exits 0; failures exit 1.
Setup/parse/cleanup errors return only `{"status":503,"outcome":"unavailable"}`.
Node retains its normal experimental warning. Cleanup failure can follow a committed
operation: reconcile by exact replay, never assume rollback. SIGINT/SIGTERM request
cancellation: the first signal interrupts a blocked stdin read, and signal handlers stay
attached until `close()` and buffer clearing finish, so a repeated signal cannot bypass
cleanup. Cancellation is checked before `openOperator()` and before parsing. Adapter setup,
verifiers and cleanup must cooperate with cancellation; a hung adapter is not forcibly
terminated. Dry-run writes required audit/namespace metadata
but no inventory snapshot. The executable creates no IAM, secrets, routes or listeners.

## Isolated database, complete migration bundle, backup and rollback

The trusted bundle is the complete ordered `001..019` set returned by
`loadPostgresMigrationSources()`, including `018_builtin_management.sql`. Application
017 remains the protected import schema and its reopen gate stays explicit.

1. Create a new disposable synthetic cluster/database on this machine with a private Unix
   socket and TCP disabled. Reuse no existing database, accounts, held artifacts or private
   handoff. Synthetic actors/references are test fixtures only; the executable provisions none.
2. Independently review the exact complete migration bundle, resolved search path and
   ownership. Before schema work capture a private custom-format `pg_dump` and migration
   history; restore-test into a second fresh disposable database. Keep backups out of Git/logs.
3. In a separately authorized maintenance step use the existing source loader and migration
   runner. Fresh fixtures apply 001..019; isolated 016 or 017 fixtures apply the remaining
   versions through that runner. Preserve both accepted 015 histories, the 016 bridge, all
   checksums and rows.
   Never rewrite history. Application `017_protected_source_inventory.sql` is independent
   of deployment-owned `347_import`.
4. Verify complete ordered exact `001..019` history and the existing 017 schema/constraint/
   key/FK/PUBLIC-access reopen gate. The executable first checks history in a
   `SET TRANSACTION READ ONLY` preflight transaction, then re-verifies the same exact history
   inside every bootstrap transaction, including the serialized mutating store transaction
   that also runs the 017 gate, so history changed after preflight fails closed before any
   mutation. Missing/extra/changed history/schema fails closed. No DDL or history repair runs
   in this executable. The re-check is a plain read and takes no history row locks, so
   migrations must not run concurrently with operator use.
5. With new synthetic protected files and explicitly configured synthetic verifiers, verify
   dry-run, exact apply/replay, changed-pin rejection, permission denial and rollback.
   Confirm inactive rows, retained audit/history and unchanged IAM/secret/route state.
6. Application rollback uses `rollback` with the same exact confirmation and current
   permissions. It marks the snapshot rolled-back while retaining rows/audit; repeated
   rollback is idempotent and reapply conflicts. It does not undo DDL or delete secrets.
   For schema recovery stop consumers, restore the verified pre-migration backup to a
   fresh isolated database, validate it, then obtain separate switch approval. Never drop
   017 or delete history in place as recovery.

See [tests](../test/protected-import-operator.test.ts) and
[plan](../docs/plans/1124-offline-import-operator.md). Deployment-specific adapter approval,
real identity/secret integration and production readiness remain outside this candidate.
