# Account Self-Service Password Change, Active Sessions, and Admin Password Reset

## Issue and problem

- Issue: `#1174`
- Problem and affected users:
  - Signed-in users with built-in native management accounts cannot change their own passwords from the management console or API.
  - Signed-in users cannot inspect their own active management sessions or sign out other sessions ("Sign out all other sessions" or individual session revocation).
  - IAM administrators cannot reset a local user's password from `/iam` Users while revoking the target user's active sessions, requiring manual database operations instead.
- Current behavior and evidence:
  - `src/gateway/builtin-management-http.ts` supports login, logout, session readback, and IAM/operations endpoints, but provides no self-service password-change endpoint, no active session listing/revocation API, and no opaque session IDs.
  - `src/management/iam-store.ts` (`writeUser`) supports `create`, `set-active`, `set-groups`, `attach-policy`, `detach-policy`, `put-inline-policy`, `delete-inline-policy`, `set-quota`, and `clear-quota`, but has no `reset-password` action and does not expose whether a human principal has a local password credential.
  - `src/management/builtin-management-dashboard.ts` renders a "Not available" placeholder for Sessions on the Account view and no Password Change or Admin Password Reset forms.
  - `src/management/shadcn/views/AccountView.tsx` and `IamView.tsx` display read-only principal and user details without password change, active session management, or admin password reset controls.

## Scope and expected behavior

- In scope:
  1. **Self-Service Password Change (`POST /management/v1/account/password`)**:
     - Enforces authenticated built-in management session cookie, exact `Host` and `Origin`, same-origin Fetch Metadata, `X-IAMRouter-Management: 1`, `Accept: application/json`, `Content-Type: application/json`, and constant-time session `X-CSRF-Token`.
     - Rejects SSO sessions / SSO-only accounts without a local password (`400`, `sso_account_unsupported`).
     - Validates `currentPassword` (non-empty, `<= 1024` UTF-8 bytes, no NUL) and `newPassword` against the existing 12–1024 UTF-8 byte policy without NUL (`validManagementPassword`), and rejects identical passwords (`400`, `password_unchanged`) or policy violations (`400`, `password_policy_violation`).
     - Throttles password-change attempts per principal and globally (`429`).
     - Verifies `currentPassword` using the constant-time scrypt verifier (`verifyManagementPassword`), returning `403` (`invalid_current_password`) without terminating the current session when wrong.
     - Updates `management_credentials` (`password_record`, `revision`) transactionally with optimistic concurrency check (`WHERE account_name = $1 AND principal_id = $2 AND enabled = true AND password_record = $3 AND revision = $4`) and appends a durable audit event (`iam_management_audit`, `operation = 'account:password-change'`) in the same transaction; fails closed and rolls back if `synchronous_commit = off` or audit cannot commit.
     - Revokes all other active sessions for the principal, rotates the current session cookie and CSRF token seamlessly, and returns `{ changed: true, csrf, sessionId, revokedOtherSessions }`.
     - Never logs or returns plaintext passwords, hashes, or raw cookies.
  2. **Active Sessions Management (`GET /management/v1/account/sessions`, `POST /management/v1/account/sessions/revoke`)**:
     - Assigns each authenticated management session an independent opaque server-generated `sessionId` (never derived from the raw session cookie or its hash).
     - `GET /management/v1/account/sessions` sweeps expired sessions and returns only the signed-in user's own live sessions (`sessionId`, `maskedId`, `authMethod`, `createdAt`, `lastSeenAt`, `expiresAt`, `absoluteExpiresAt`, `isCurrent`), never leaking CSRF tokens, cookie digests, or other principals' sessions.
     - `POST /management/v1/account/sessions/revoke` supports `{ scope: 'single', sessionId }` and `{ scope: 'others' }`, enforces CSRF and same-origin guards, rejects attempts to revoke another user's session with a uniform non-enumerating `404` (`session_not_found`) while writing an internal durable `cross_user` denial audit, rejects attempts to revoke the current session via this endpoint (`400` + durable audit, directing caller to logout), and requires durable audit commit (`management_auth_audit`, plus `iam_management_audit` when IAM writes are wired) and fresh caller-session liveness verification right before mutating session state.
  3. **Admin Password Reset in `/iam` Users (`POST /management/v1/iam/users/write`, `action: 'reset-password'`)**:
     - Exposes `hasLocalPassword: boolean` on `GET /management/v1/iam/users`.
     - Requires full IAM administrator authority (`iam:Write` / `iam:Manage` on `arn:iamrouter::iam/settings`) in addition to `iam:Write` / `iam:Manage` on `arn:iamrouter::user/<principalId>`, preventing any delegated non-admin writer from taking over conditional admins, IAM writers, role-assuming principals, or privileged operators (`403` + durable audit denial).
     - Acquires the admin mutation advisory lock (`acquireAdminMutationLock`), re-verifies target admin status inside the transaction, rejects service accounts and SSO-only users without local credentials (`400`), validates `newPassword` against the 12–1024 byte policy, updates `management_credentials` (`password_record` + `revision`) atomically with durable `iam_management_audit` (`iam:user:reset-password`, never logging plaintext passwords), and immediately revokes all active sessions of the target user (clearing the caller's cookie if an admin resets their own password).
  4. **Console UI (Built-in Dashboard & shadcn Workspace)**:
     - Built-in `/management` dashboard (`builtin-management-dashboard.ts` & `builtin-management-browser.ts`): wire Account screen Password Change form (with seamless CSRF rotation via `onSessionRotated`), Active Sessions list with individual revoke and "Sign out all other sessions", and Admin Password Reset form inside `/iam` Users detail.
     - Shadcn workspace (`AccountView.tsx`, `IamView.tsx`, `App.tsx`, `preview-management-shadcn.ts`): wire Account screen Password Change and Active Sessions cards, Admin Password Reset action in `/iam` Users, session CSRF propagation, and 405 write-route guards in the read-only preview server.
- Out of scope:
  - Database schema changes or new SQL migrations (reuses `management_credentials`, `management_auth_audit`, and `iam_management_audit` cleanly without altering migration 001–020 checksums or `management-019-preflight.ts`).
  - Adding a `display_name` column to `iam_principals` (existing schema stores only `principal_id`, `kind`, `active`; skipped to avoid schema bloat).
  - Multi-instance distributed session storage or password recovery via email/SMTP.
- User-visible behavior and API or data contract:
  - `GET /management/auth/session` includes `capabilities.accountSessions` (`true`) and `capabilities.passwordChange` (boolean, `true` when `iamWrites` is wired) and `sessionId`.
  - New authenticated routes registered in both `builtin-management-server.ts` (`routeLimits`) and `builtin-management-http.ts`:
    - `POST /management/v1/account/password` (JSON `<= 4096` bytes)
    - `GET /management/v1/account/sessions` (no query, `0` bytes)
    - `POST /management/v1/account/sessions/revoke` (JSON `<= 4096` bytes)
  - `POST /management/v1/iam/users/write` adds `{ action: 'reset-password', principalId, newPassword }`.
- Permission, secret, usage, and audit effects:
  - Deny by default; Explicit Deny overrides Allow.
  - Delegated non-admin IAM writers cannot escalate privileges by resetting an admin's password.
  - Passwords, password hashes, session cookies, and CSRF tokens are never written to logs, audit summaries, or error messages.
  - All mutations and denials write durable PostgreSQL audit events and fail closed if durable audit cannot commit.

## Design

- Proposed flow and affected components:
  - `src/management/iam-store.ts`:
    - Add `hasLocalPassword` to `listUsers`.
    - Add `reset-password` action to `writeUser` with privilege-escalation guard (`targetHasAdminPrivileges` evaluated under `principalActive: true`), local-credential verification, transactional scrypt password + revision update, and durable `iam_management_audit` append.
    - Add `changeOwnPassword` helper (transactional update on `management_credentials` with optimistic concurrency check + durable `iam_management_audit` append) and `recordAccountAudit` helper for durable `iam_management_audit` logging of password/session events.
  - `src/gateway/builtin-management-operations.ts`:
    - Expose `accountSessions: true` and `passwordChange: iam?.writesEnabled === true` in `capabilities`.
    - Wire `changeOwnPassword` and `auditAccountEvent` adapters to `iam-store.ts`.
  - `src/gateway/builtin-management-http.ts` & `src/gateway/builtin-management-server.ts`:
    - Register `/management/v1/account/password`, `/management/v1/account/sessions`, and `/management/v1/account/sessions/revoke` in `routeLimits` and `domainRoutes`.
    - Add opaque `sessionId` to authenticated `Session` records created on login, SSO callback, and rotation.
    - Implement password-change throttling, SSO-only rejection, constant-time current-password verification, transactional password update + durable audit, revocation of other sessions for the principal, and seamless rotation of the current session cookie + CSRF token.
    - Implement active sessions listing (`GET /management/v1/account/sessions`) and revocation (`POST /management/v1/account/sessions/revoke`) with cross-user denial and durable audit.
    - Revoke all active in-memory sessions of `targetPrincipalId` immediately after `iam-users-write` `reset-password` succeeds.
  - `src/management/builtin-management-browser.ts` & `src/management/builtin-management-dashboard.ts`:
    - Pass `accountSessions`, `passwordChange`, and `onSessionRotated` into the dashboard host.
    - Render Password Change and Active Sessions cards on the Account screen and Admin Password Reset card on `/iam` Users detail; clear password fields on submit, view switch, `clearSecrets()`, and `close()`.
  - `src/management/shadcn/App.tsx`, `views/AccountView.tsx`, `views/IamView.tsx`, `scripts/preview-management-shadcn.ts`:
    - Wire session capability/CSRF state in `App.tsx`, Password Change and Active Sessions cards in `AccountView.tsx`, Admin Password Reset form in `IamView.tsx`, and 405 guards in the read-only preview server.
  - `docs/guides/builtin-management.md`: document the new routes and capabilities.
- Alternatives considered and reason for the choice:
  - *Adding a `021` migration to alter `management_auth_audit` or add `iam_principals.display_name`*: rejected because `iam_management_audit` (migration `020`) already supports structured durable audit rows for user operations without altering migration `018`/`019` schemas or `management-019-preflight.ts`, and adding `display_name` would introduce unnecessary schema bloat.
  - *Forcing sign-out on self-service password change*: rejected in favor of revoking all other sessions and seamlessly rotating the current session cookie + CSRF token so the active user stays signed in with fresh session credentials while any stolen/other session is immediately invalidated.
- Open decisions and dependencies:
  - Multi-instance session revocation continues to rely on `management_credentials.revision` + `passwordFingerprint` re-verification on every request for password changes/resets; cross-instance listing of in-process sessions remains out of scope for the single-instance launcher.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Updates `docs/guides/builtin-management.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/account-self-service.test.ts` testing:
    1. Self-service password change success (verifies current password, updates hash & revision, revokes other active sessions for that user, rotates current session cookie & CSRF token, old password fails login, new password succeeds login, durable audit written without plaintext passwords).
    2. Self-service password change failures: wrong current password (`403`, session remains valid, durable audit denied), SSO-only session (`400`), short `< 12` bytes / empty / oversized `> 1024` bytes / NUL / identical password (`400`), missing CSRF or cross-origin header (`403`), durable audit rollback on `synchronous_commit = off` (`503`, old password still works).
    3. Active sessions listing & revocation: lists only own sessions with masked/opaque IDs, revokes single other session, "Sign out all other sessions", denies cross-user session revocation (`403`, other user's session stays valid, durable audit denied), refuses revoking current session (`400`), enforces CSRF (`403`), fails closed when durable audit unavailable (`503`).
    4. Admin password reset via `/management/v1/iam/users/write` (`reset-password`): full admin resets regular local user's password, revokes all active sessions of that user, writes durable audit without password leakage; rejects delegated non-admin writer attempting to reset an admin's password (`403`); rejects regular user (`403`), service account (`400`), SSO-only user without local credential (`400`), and `< 12` byte password (`400`); rolls back atomically on `synchronous_commit = off`.
  - Run the new test file first and record the expected red failures (`404` / unsupported action) before implementing production code.
- Additional success, denial, failure, and edge cases:
  - Built-in dashboard UI tests verifying Account screen renders Change Password form (with CSRF rotation & password clearing) and Active Sessions list/revoke actions, and `/iam` Users detail renders Reset Password form.
  - Shadcn asset build & preview test verifying compiled bundle builds cleanly with zero unsafe sinks and read-only preview rejects `/management/v1/account/password` and `/management/v1/account/sessions/revoke` with `405`.
  - Socket server route-limit verification for the new `/management/v1/account/*` paths.
- Smallest implementation expected to make the tests pass:
  - Implement store/operations methods, HTTP/server routes, built-in dashboard + browser host updates, and shadcn UI updates in small focused steps.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build -- src/management/workspace-entry.ts`
  - `npm run management:workspace:build -- --output <tmp>`
  - `node --experimental-strip-types --test test/account-self-service.test.ts test/iam-management-api.test.ts test/iam-ui-overview-icon.test.ts test/builtin-management-dashboard-api.test.ts test/builtin-management-dashboard-ui.test.ts test/management-shadcn-ui.test.ts`

## Delivery

- Implementation steps:
  1. Create issue `#1174`, branch `feat/1174-account-self-service`, and commit/record this plan.
  2. Write failing backend & security regression tests in `test/account-self-service.test.ts` and record the red failure.
  3. Implement backend password change, active sessions, and admin password reset in `iam-store.ts`, `builtin-management-operations.ts`, `builtin-management-http.ts`, and `builtin-management-server.ts`; confirm backend tests go green.
  4. Wire Account and `/iam` Users UIs in `builtin-management-dashboard.ts`, `builtin-management-browser.ts`, `src/management/shadcn/App.tsx`, `AccountView.tsx`, `IamView.tsx`, and `scripts/preview-management-shadcn.ts`.
  5. Add UI rendering & behavior tests, update `docs/guides/builtin-management.md`, and run `npm run check`, `management:build`, and `management:workspace:build`.
  6. Commit with required trailers (`Refs: #1174`, `Assisted-by: Codex`, `Signed-off-by: sjungwon03 <sjungwon03@gmail.com>`), push via command-pinned `sjungwon03`, open PR, and verify all 6/6 CI checks pass.
- Risks and rollback or recovery:
  - Risk: Password change CSRF/cookie rotation desynchronizing the browser host. Mitigation: return rotated `csrf` in the 200 payload, immediately update `csrf` via `onSessionRotated` in `builtin-management-browser.ts` and `App.tsx`, and verify in integration + UI tests.
  - Risk: Delegated non-admin IAM writer escalating to admin by resetting an admin's password. Mitigation: check target admin privileges (with `principalActive: true`) inside the advisory-locked transaction and require `iam:Write` on `arn:iamrouter::iam/settings` for any privileged target.
  - Risk: Breaking `management-019-preflight.ts` or read-only runtime DB role guarantees. Mitigation: zero schema changes to migrations 001–020; credential writes use only `iamWrites.connection`, and session revocation audits durably on `management_auth_audit` (plus `iam_management_audit` when wired).
- Verification evidence to include in the pull request:
  - Red/green test output for `test/account-self-service.test.ts` and UI tests.
  - Full `npm run check`, `management:build`, `management:workspace:build`, and shadcn asset build outputs.
  - PR URL, exact head SHA, and 6/6 green GitHub Actions checks.
