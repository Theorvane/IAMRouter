# Opt-in routing writer and encrypted provider account custody wiring

## Issue and problem

- Issue: `#1167` (stacked successor on `feat/1167-management-custody-wiring`, branching from PR `#1168` exact head `c7bf28ffce034a89c3847e4587fcc712a2fbeb96` with temporary integration merge of PR `#1161` exact commit `56a6b0549beafa85b1c978075f398c117133960c`).
- Dependencies: PR `#1168` (`feat/1167-management-workflows`) and PR `#1161` (`security/1160-encrypted-provider-storage`). This stacked draft PR does not approve or merge either upstream PR; both upstream branches remain untouched and `src/storage/encrypted-provider-storage.ts` + `contracts/sql/encrypted-provider-storage.sql` remain byte-identical to `56a6b0549beafa85b1c978075f398c117133960c`.
- Problem and affected users: PR `#1168` delivered the rebuilt built-in `/management` workflows and pluggable `providerAccounts` boundary, but the environment bootstrap (`createBuiltinManagementPortsFromEnv`) still had no opt-in configuration for `routingWrites` (scoped PostgreSQL writer + trusted approved registry file) or `providerAccounts` (scoped PostgreSQL writer + protected external wrapping-key custody backed by PR `#1161`'s encrypted-envelope storage).
- Current behavior and evidence:
  - `src/gateway/builtin-management-bootstrap-config.ts` currently wires only `bootstrapSignup` and `tokenWrites`.
  - `startBuiltinManagementRuntime` accepts custom `routingWrites` and `providerAccounts` ports, but no PostgreSQL-backed encrypted `providerAccounts` adapter or protected file loaders exist for the approved routing registry and external wrapping keys.

## Scope and expected behavior

- In scope:
  - **Opt-in `routingWrites` bootstrap wiring** (`src/gateway/builtin-management-routing-registry.ts`, `builtin-management-bootstrap-config.ts`, `builtin-management-runtime.ts`):
    - Disabled by default when `OPENGRANTER_MANAGEMENT_ROUTING_WRITES` is unset or empty.
    - When `OPENGRANTER_MANAGEMENT_ROUTING_WRITES=1`, requires separate scoped PostgreSQL writer credentials (`OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGUSER`, `OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PGPASSWORD`, optional `..._PGHOST`/`PGPORT`/`PGDATABASE`, pool `max: 2`) AND an absolute owner-only private approved registry file (`OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE`).
    - Rejects partial, non-`'1'`, or relative env config before opening DB connections, and fails closed before listening (closing any opened pools) on symlinked, group/world-accessible, oversize, or malformed registry files.
    - Re-reads and validates the approved registry file through `discoverApprovedConfigurationRegistry` on every routing read/create/publish so edits remain bounded to trusted approved destinations and `credentialRef` never leaves the server.
  - **Protected external wrapping-key custody** (`src/gateway/builtin-management-wrapping-key-custody.ts`):
    - Reads an absolute owner-only private JSON key file (`OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE`) with `O_NOFOLLOW`, `lstat`/`fstat` ordinary-file, `nlink === 1`, owner UID, and zero group/other mode guards (`(mode & 0o077) === 0`), bounded size (`<= 16 KiB`).
    - Validates strict schema (`version: 1`, `activeKeyId`, 1..16 hex-encoded 32-byte keys, rejecting all-zero keys).
    - Zeroes intermediate read buffers in `finally`; never persists wrapping keys in PostgreSQL or accepts inline environment key material.
  - **PostgreSQL encrypted `providerAccounts` adapter** (`src/gateway/postgres-builtin-provider-accounts.ts`, `contracts/sql/management-provider-accounts.sql`):
    - Composes a separate scoped PostgreSQL writer connection, `createDurableAuditConnection` (`synchronous_commit <> 'off'` and logged ordinary table verification), protected external wrapping-key custody, and PR `#1161`'s exact untouched `createEncryptedProviderStore`.
    - Optional offline SQL contract `contracts/sql/management-provider-accounts.sql` (requires `contracts/sql/encrypted-provider-storage.sql`); deliberately NOT registered in runtime `migrations/` (preserving migration `019` history and checksums).
    - Disabled by default when `OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS` is unset or empty; when `OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS=1`, requires separate scoped writer credentials (`OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGUSER`, `OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PGPASSWORD`, optional `..._PGHOST`/`PGPORT`/`PGDATABASE`) and `OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE`.
    - Supports redacted `list` (never reads ciphertext or wrapping keys during list) and atomic write-only `create`, `update`, `rotate-credential`, and `set-enabled` with durable `management_provider_account_audit` rows and zero secret/ciphertext/`credentialRef` leakage.
    - Startup probes `management_provider_accounts`, `management_provider_account_audit`, `provider_credential_envelopes`, and validates the wrapping-key file before listening; cleanly closes all writer pools on shutdown or startup failure.
- Out of scope:
  - Live database/host mutations, real provider calls, new IAM actions/roles/UI, inference activation, modifying PR `#1168` or PR `#1161` branches, or altering the preview snapshot.
- Permission, secret, usage, and audit effects:
  - Preserves native built-in owner auth (`__Host-og-management`), existing IAM (`routing:ReadConfiguration`/`WriteConfiguration`/`PublishConfiguration`, explicit Deny precedence), CSRF (`X-CSRF-Token`), Fetch Metadata, and durable admission + dedicated table audit.
  - Plaintext provider keys and wrapping keys never appear in SQL metadata, HTTP responses, error messages, or audit tables; ciphertext envelopes stay in `provider_credential_envelopes` under AES-256-GCM authenticated wrapping.
  - Reversible by unsetting `OPENGRANTER_MANAGEMENT_ROUTING_WRITES` / `OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS` without dropping populated tables or altering migration history.

## Design

- Proposed flow and affected components:
  - `contracts/sql/management-provider-accounts.sql` (new optional SQL contract, outside runtime migrations).
  - `src/gateway/builtin-management-routing-registry.ts` (new protected approved-registry file reader).
  - `src/gateway/builtin-management-wrapping-key-custody.ts` (new protected external wrapping-key custody loader).
  - `src/gateway/postgres-builtin-provider-accounts.ts` (new PostgreSQL + PR `#1161` encrypted-envelope adapter implementing `BuiltinManagementProviderAccountsPort`).
  - `src/gateway/builtin-management-bootstrap-config.ts`, `src/gateway/builtin-management-runtime.ts`, `src/gateway/private-management-service.ts`: opt-in config parsing, strict fail-closed validation, startup probes, and clean writer pool shutdown.
- Open operational references (required before any production activation):
  - **Approved routing registry file path & provisioning**: operator-owned `0600`/`0400` file for `OPENGRANTER_MANAGEMENT_APPROVED_REGISTRY_FILE` + separate PostgreSQL role (`OPENGRANTER_MANAGEMENT_ROUTING_WRITER_PG*`) granted only owned-configuration read/write/audit privileges.
  - **Optional SQL schema rollout**: explicit offline installation of `contracts/sql/encrypted-provider-storage.sql` (from `#1161`) and `contracts/sql/management-provider-accounts.sql` with least-privilege grants to the separate provider-account writer role (`OPENGRANTER_MANAGEMENT_PROVIDER_WRITER_PG*`), revoking `PUBLIC`.
  - **External wrapping-key custody delivery (`#1163`)**: operator-provisioned `0600`/`0400` key file mounted outside the database (`OPENGRANTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE`) with key backup/rotation ceremony.
  - **NPM allowlist coordination with Infra**: add `/management/v1/provider-accounts` and `/management/v1/provider-accounts/write` only if NPM uses an explicit per-path allowlist; `/` internal mapping and public `/v1` remain unchanged.
  - **Upstream PR approvals & merges**: independent review and merge of PR `#1161` (`security/1160-encrypted-provider-storage`) and PR `#1168` (`feat/1167-management-workflows`), plus separate authorization/admission review (`#1165`/`#1166`) before any inference decryption activation.

## TDD plan

- First failing tests (red before implementation):
  1. `test/builtin-management-custody-wiring.test.ts`:
     - Env parsing for `OPENGRANTER_MANAGEMENT_ROUTING_WRITES` and `OPENGRANTER_MANAGEMENT_PROVIDER_ACCOUNTS` is disabled by default and fails closed on partial, non-`'1'`, relative, symlink, or group/world-readable files.
     - Protected wrapping-key custody rejects symlinks, world/group permissions, bad versions, wrong key length, all-zero keys, and missing `activeKeyId`; resolves exact 32-byte keys cleanly.
     - Protected approved registry loader rejects symlinks, world/group permissions, malformed JSON, and unverified mappings; returns canonical validated registry.
     - End-to-end synthetic PostgreSQL (`PGlite`) + `startBuiltinManagementRuntime` + real loopback HTTP socket test verifying:
       - Direct owner login + remembered native session (`__Host-og-management`)
       - Routing draft creation (omitting `credentialRef`), ordered fallback reordering (`cand-b` before `cand-a`), 2-step publication, and persistence across full runtime restart/reload
       - Provider account creation with write-only secret -> real PR `#1161` AES-256-GCM ciphertext stored in `provider_credential_envelopes` (decryptable via PR `#1161` `createEncryptedProviderStore.read`, never plaintext in SQL/responses/audit!), redacted list readback, metadata update, disable/enable, write-only key rotation (including wrapping-key rotation to `wk-2`!), and persistence across full runtime restart/reload
       - Anonymous (`401`), missing/explicit-Deny IAM (`403`), missing/wrong CSRF (`403`), and audit durability failure (`synchronous_commit=off` -> `503`)
       - Unavailable dependency behavior (corrupt/missing wrapping key file or registry file fails closed cleanly without leaking secrets or corrupting stored state)
       - Runtime cleanly opens, probes, and closes all writer pools and rejects malformed `providerAccounts` config before opening connections.
- Full verification commands:
  - Focused: `node --experimental-strip-types --test test/builtin-management-custody-wiring.test.ts test/builtin-management-*.test.ts test/encrypted-provider-storage.test.ts`
  - Full repo gate: `npm run check`
  - Byte-identity verification of `src/storage/encrypted-provider-storage.ts` and `contracts/sql/encrypted-provider-storage.sql` against `56a6b0549beafa85b1c978075f398c117133960c`.

## Delivery

- Implementation steps:
  1. Branch `feat/1167-management-custody-wiring` from `c7bf28ff`, merge pinned `56a6b054` untouched.
  2. Write this plan and `contracts/sql/management-provider-accounts.sql`.
  3. Write failing tests in `test/builtin-management-custody-wiring.test.ts` (red).
  4. Implement protected approved-registry loader, protected external wrapping-key custody loader, PostgreSQL encrypted `providerAccounts` adapter, and opt-in bootstrap/runtime/launcher wiring (green).
  5. Update operator/contract docs and verify `npm run check` + byte-identity check + native Chrome regression.
  6. Push and open stacked draft PR targeting `feat/1167-management-workflows` under verified `sjungwon03` identity.
