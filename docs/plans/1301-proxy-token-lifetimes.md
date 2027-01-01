# Implementation Plan: Selectable proxy-token lifetimes and explicit never-expires

## Issue and problem

- Issue: `#1301` (item `2058`, owner decisions `e26666`; bundles item `1990` missing-principal repair already referenced by this branch's parent work)
- Problem and affected users: operators and self-service principals can only issue proxy tokens with a mandatory finite expiry bounded by owner kind. The owner requested selectable TTLs including an explicit `Never expires` option while retaining manual revocation. A missing persisted target principal also previously surfaced as misleading `503` rather than `400`; the branch parent already maps zero owner rows to invalid input. This change adds `never` to the public contract, storage and readers.
- Current behavior and evidence: `contracts/proxy-token-lifetimes.md`, `contracts/token-management.md`, `contracts/sso-management-http.md`, `contracts/proxy-credential-metadata.md`, `contracts/token-issuance-panel.md`, migrations `002`/`008`, `src/gateway/{proxy-tokens,postgres-proxy-credentials,postgres-proxy-credential-metadata,postgres-token-management-service,postgres-token-management,token-management,builtin-management-operations,postgres-owned-chat-handler,self-service-runtime,sso-management-http,postgres-sso-token-management-service}.ts`, `src/audit/postgres-token-management.ts`, and the built-in/dashboard/React/shared issuance panels currently accept only finite numeric expiry and reject `null`. `GET /management/v1/proxy-tokens/list` coerces `Number(null)` to `0`.

## Scope and expected behavior

- In scope:
  - Public-compatible exact request `{principalId, expiresAt}` accepts safe nonnegative integer epoch milliseconds or the literal string `"never"`; rejects absent/null, numeric strings, `0` as a permanence sentinel, extra fields, and ambiguous spellings. Response remains `201 {credentialId, token}` (exactly two keys).
  - Authorize `never` issuance for both `iam:Manage` on the target and self-service `token:ManageSelf` on the actor's own principal, preserving explicit Deny precedence, default Deny, and mandatory Allow/Deny decision audit recording `lifetime_mode`.
  - Preset UI choices `1d / 7d (default) / 30d (human cap) / 90d (service cap) / custom finite UTC / Never` (unselected by default), an explicit second-confirmation warning for Never ("Valid until manually revoked" with the equivalent localized Korean warning), immutable reviewed target/mode snapshot cleared on edits, localized Never display, distinct active/revoked badges, and inventory refresh after issue/revoke.
  - New migration `023_proxy_token_lifetimes.sql` with explicit `never_expires` boolean coupled by check constraint to nullable `expires_at_ms`, plus nullable constrained `lifetime_mode` on `token_management_decisions`.
  - All credential readers and verifiers accept explicit indefinite state and reject missing/malformed/contradictory persisted rows. Manual revoke remains ID-only and works without an expiry predicate.
- Out of scope: one-year finite preset or raised finite caps (existing 30-day human / 90-day service caps remain), mandatory free-text reason, automatic expiry cleanup/GC, new routes/headers/body budgets, retroactive change of existing credentials, SSO live deployment or network access.
- User-visible behavior and API or data contract: `expiresAt: "never"` creates a token valid until revoked; `GET /management/v1/proxy-tokens/list` returns `expiresAt: null` only for explicit `never_expires = true` rows. Finite rows keep numeric expiry. Revoked wins, then finite expiry `<= now`, otherwise active. UI displays localized Never instead of coercing `null` to epoch zero and shows the warning at confirmation/review.
- Permission, secret, usage, and audit effects: `iam:Manage` and self `token:ManageSelf` (with no explicit admin Deny for self fallback, unchanged) may issue both finite and never tokens. Both Allow and Deny issuance decision rows persist `lifetime_mode` (`finite` or `never`); revoke rows and historical rows keep null. No free-text reason. No new secret exposure; issued tokens remain one-time in page memory.

## Design

- Proposed flow and affected components:
  - Migration `023` drops `expires_at_ms NOT NULL` on `proxy_credentials`, retains the finite `CHECK (expires_at_ms > created_at_ms)`, adds `never_expires boolean NOT NULL DEFAULT false`, and adds `CHECK (never_expires = (expires_at_ms IS NULL))`. `token_management_decisions` gains nullable `lifetime_mode CHECK (lifetime_mode IN ('finite','never'))`. Migration manifest in `src/storage/postgres-migration-sources.ts` registers it after `022`.
  - Coordinator accepts `expiresAt: number | 'never'`, captures mode, audits `lifetime_mode` on allow/deny, and never excludes self-service never issuance. The owner-kind lookup still runs for never and returns missing target as `InvalidTokenManagementInput` (400); malformed/duplicate/unknown rows, query rejection including `InvalidTokenManagementInput` from the query, or non-array rows remain `503`. Clock/cap validation remains one captured creation timestamp; never skips only the finite expiry comparison while still validating clock and owner.
  - Credential primitive/store model explicit `expiresAt: number | null` plus `neverExpires: boolean`; `insertIssued` writes both columns in the atomic CTE. `findById` requires boolean `never_expires` consistent with null/non-null expiry. Verification validates clocks/digest/revocation always and skips only `now >= expiresAt` for explicit indefinite state.
  - Metadata readers and list endpoint select `never_expires`, validate consistency, and project `expiresAt: null` only for explicit indefinite state. Owned chat and self-service runtime expiry guards skip comparison only for `neverExpires === true && expiresAt === null`, still validating current clock and all auth/owner/policy/revocation/active checks.
  - SSO and built-in HTTP boundaries parse `"never"` or safe integer, snapshot values before awaits, reject repeated decoded JSON property names (including unicode escapes) from raw bounded bodies before dispatch, and keep 201 exact two keys. Built-in dashboard (serialized helpers only) adds a self-contained strict UTC ISO/Unix-ms custom parser, requires exactly HTTP 201 with exactly `credentialId`/`token` (malformed success is uncertain without reveal or retry), and automatically refreshes inventory after issue and revoke. `token-issue-panel.ts` remains an English-only DOM panel; shadcn `TokensView.tsx` localizes presets/custom/Never review, warning and result display but has no inventory read yet. All surfaces keep immutable reviewed snapshots and one-time secret clear semantics.
- Alternatives considered and reason for the choice: using nullable `expires_at_ms = null` alone was rejected because omitted SQL expiry could imply permanence; the explicit boolean with equivalence check prevents that. A free-text reason was excluded by owner decision; recording structured `lifetime_mode` on both outcomes suffices. Treating `0` as `"never"` was rejected to avoid ambiguity and preserve existing expired-lifetime behavior. Inferring owner kind in UI was rejected; presets show both 30d/90d and server remains authoritative.
- Open decisions and dependencies: none remaining for #1301; rollout order is a deployment dependency documented below.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `contracts/proxy-token-lifetimes.md`, `token-management.md`, `token-management-snapshots.md`, `sso-management-foundation.md`, `sso-management-http.md`, `sso-token-management.md`, `proxy-credential-metadata.md`, `token-issuance-panel.md`, `builtin-management-auth.md`; `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, `docs/guides/builtin-management.md`, `docs/openrouter-compatibility.md`. Preserves opaque durable revocation in `docs/adr/0006-opaque-proxy-tokens.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result: add tests for `expiresAt: "never"` issuance/verification and metadata/list null projection; before implementation they fail on missing migration columns/unsupported expiry/`Number(null) -> 0`. Also cover `#1326` non-array rows and query rejection with `InvalidTokenManagementInput` staying unavailable.
- Additional success, denial, failure, and edge cases:
  - Fresh and `022 -> 023` upgrade migrations; historical finite rows remain valid; contradictory `never_expires`/`expires_at_ms` rows rejected.
  - `never` vs missing/null/numeric-string/`0`/other strings/extra fields at HTTP and service boundaries.
  - Both `iam:Manage` and `token:ManageSelf` allow issuance (finite and never), explicit Deny precedence, and `lifetime_mode` recorded on both Allow and Deny decision rows.
  - List API `expiresAt: null` vs `0`, malformed rows, revoked-wins/expired/active precedence; metadata history/detail explicit null and contradictions.
  - Immediate and repeated revoke of indefinite tokens; owned chat/self-service acceptance and revocation of indefinite tokens; auth/SSO and built-in boundaries.
  - Localized EN/KO UI review, unselected Never default, warning text, immutable snapshot cleared on edits, Never display.
- Smallest implementation expected to make the tests pass: migration + manifest, audit/coordinator/service/store/verifier/reader changes, UI selection/review/warning, docs/contracts updates.
- Refactoring and full-check commands: scoped Biome on changed files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, plus focused node tests; GitHub 4-shard CI runs the full suite.

## Delivery

- Implementation steps:
  1. Add migration `023_proxy_token_lifetimes.sql` and register it in the migration manifest; update version fixtures.
  2. Implement audit/coordinator/service/store/verifier and all credential/metadata/list readers with strict explicit-mode validation.
  3. Update built-in, SSO and shared issuance HTTP/services, owned chat and self-service runtime guards, and `#1326` P3 regressions.
  4. Update dashboard/panel/shadcn UI and EN/KO translations; fold `#1328` output-union and no-store doc corrections.
  5. Update plan, contracts and docs; run verification and open draft PR.
- Risks and rollback or recovery:
  - **Schema-and-readers-first rollout**: apply migration `023` and deploy compatible readers/service code everywhere before enabling new issuance of `never`. Older readers reject `null` and cannot interpret indefinite rows.
  - **Rollback / downgrade**: disable new `never` issuance (revert/disable the UI/API extension or feature flag), and reconcile or revoke every indefinite row (`never_expires = true`, `expires_at_ms IS NULL`) before downgrading readers/binary. Do not delete migration history or finite credentials to make an old binary start; older code may require a separately reviewed compatibility/recovery plan. Keep historical migration bytes and rows untouched.
  - If an issuance response is lost or ambiguous, verify credential ID and revoke before reposting; no automatic retry/deduplication is added.
- Verification evidence to include in the pull request: red/green focused test commands and counts, migration fresh/upgrade results, `typecheck`, `lint`, `python3 scripts/check.py`, `compatibility:check`, `git diff --check`, and remaining risks/rollout notes.

## Round 2 review

- Exercise the serialized dashboard in English and Korean with undecodable successes, invalid opaque fields and custom dates at and beyond the Date limit. Require uncertain delivery without reveal or retry, and reject unrepresentable dates before review.
- Keep duplicate-key rejection specific to issuance. Test the existing login and SSO revocation behavior alongside both issue routes.
- Correct the minimum writer grants without changing SQL statements and distinguish dashboard, English DOM panel and shadcn capabilities in the contracts and PR.

## Round 3 review and CI

- Check the served script against the existing 1 MiB limit and keep erased type declarations outside the serialized dashboard. Test that a second confirmation clears the previous secret and Copy action even when the new outcome is uncertain.
- Exercise explicit custom selection in account and operations fixtures, apply the current credential schema in the reservation handoff fixture, and scope the SSO duplicate-key contract to issuance.
