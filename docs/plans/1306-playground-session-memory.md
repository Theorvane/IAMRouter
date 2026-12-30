# Client-held opt-in Playground session memory (THE-290 PR 4)

## Issue and problem

- Issue: [#1306](https://github.com/Theorvane/IAMRouter/issues/1306), Linear `THE-290` PR 4, Orca item 2018 (`e25931`, `e26973`).
- Problem and affected users: Playground conversations currently exist only in tab memory and disappear on reload. Owners approved an explicit, default-off browser-local memory so an operator can resume a conversation on the same browser without server-side transcript storage or extra model calls.
- Current behavior and evidence: `src/management/playground-panel.ts` keeps conversations in `createPlaygroundSession`; its `restore`/`save` paths persist only non-content preferences under a shared global key. `/management.js` serializes the panel and must stay under `1,048,576` bytes.

## Scope and expected behavior

- In scope:
  - Default-off, per-principal and origin-scoped browser-local session memory. Before opt-in, blocked reads during clear may trigger an empty replacement solely to erase data.
  - Compact EN/KO toggle, delete-saved-chats control and browser-local notice.
  - Immediate wipe on opt-out, Clear/Delete, explicit memory delete, sign-out/401/session clear.
  - Secret/token/header exclusion, strict restored-message validation and safe rejection/discard of malformed or oversized payloads.
  - Bounded conversation count (`50`) and stored byte size (`524,288` bytes); existing chat request/context checks stay authoritative and produce clear errors without extra model calls or silent summarization.
  - Offline tests, plan/docs/contracts updates.
- Out of scope:
  - Database migrations (`migrations/001..022` untouched), server-side transcript storage, billing/quota/reservation changes, retired `openrouter` changes, and hidden summarization.
- User-visible behavior and API or data contract:
  - Memory defaults off. Opting in saves the scoped Playground preferences and replay-safe conversation fields to browser storage; reload restores only validated conversations for the same principal and origin. No request/response API changes.
- Permission, secret, usage, and audit effects: no new server authority or accounting. Stored memory never includes API keys, bearer tokens, cookies, auth headers or provider-specific request blobs; restored histories replay through the existing chat-completion message shape and existing IAM/limit/audit path.

## Design

- Proposed flow and affected components:
  - `src/management/playground-panel.ts`: scope the storage key by encoded origin and `session.scope`, gate `save()` on opt-in, whitelist persisted conversation/turn fields, validate/discard restored payloads, attach a session-clear wipe hook, add compact side-pane controls and save calls on conversation mutations.
  - `src/management/builtin-management-browser.ts`, `src/management/shadcn/views/PlaygroundView.tsx`: pass origin and storage removal support.
  - `src/management/i18n/en.ts`, `ko.ts`: concise matching keys.
  - `contracts/playground-session-memory.md`, `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`.
- Alternatives considered and reason for choice: server-side storage needs migrations and deferred key custody; shared global key leaks across accounts; storing full traces/headers increases secret and size risk; hidden summarization adds paid calls and violates owner requirements.
- Open decisions and dependencies: server-side encrypted session storage stays deferred. No dependency on PR #1305; bundle headroom is measured directly.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: [contract](../../contracts/playground-session-memory.md).

## TDD plan

- Round 3 tests inspect both signed-out hosts after teardown. Keep the localized erasure warning visible after sign-out or 401, including when Playground never mounted, without showing saved text.

- Round 2 tests cover swallowed removal with writable and blocked fallback, conflicting deletes and retry, labeled API keys and live skip notices. Verify erasure, warn on uncertainty, check revisions before local deletion and offer explicit reload.

- Round 1 regressions (#1307) cover stale writers across revocation and renewed consent, held requests during clear/dispose, failed deletion rewrites, unavailable storage, credential-like text, remounts and invalid or replaced identities. Check the current saved revision before updates, remove before rewriting survivors, verify writes, skip entire sensitive chats and hydrate live conversations once.

- First behavior-focused test and expected red result: add Memory tests to `test/playground-panel.test.ts`; initial run fails because no opt-in control/persistence exists and default runs may write preferences.
- Additional success, denial, failure, and edge cases: default-off zero writes; opt-in persist/reload; opt-out/delete/logout wipe; principal/origin isolation; secret-field exclusion; malformed/oversized payload rejection; cross-model message hygiene; oversize-context zero-task calls; EN/KO parity; `/management.js` under 1 MiB.
- Smallest implementation expected to make the tests pass: scoped gated persistence and validation in the panel; minimal UI and i18n keys; host storage/origin plumbing.
- Refactoring and full-check commands: focused Playground/i18n tests, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `/management.js` byte check.

## Delivery

- Implementation steps: plan, red tests, implementation, docs/contracts, checks, branch push and PR against `main` with `Fixes #1306`.
- Risks and rollback or recovery: browser memory is optional and removable by opt-out/delete/logout; reverting returns to tab-only memory with no data migration.
- Verification evidence to include in the pull request: red/green output, changed files, `/management.js` size, local test counts, typecheck/lint/planning/compatibility results, head SHA, PR URL and CI run URLs.

## Verification record

- Initial red: focused `node --experimental-strip-types --test test/playground-panel.test.ts` failed 10 new #1306 tests (47/57 passed) because `memory-toggle`/scoped browser memory, opt-in persistence, wipe paths and EN/KO keys did not exist; default-off writes were not gated.
- Focused green: `node --experimental-strip-types --test test/playground-panel.test.ts` 57/57 passed; with `test/management-i18n.test.ts` 65/65 passed (i18n parity/placeholder/CSP dictionary guards and `/management.js < 1 MiB`).
- Additional management suites: `test/management-shadcn-ui.test.ts` 12/12 passed; `test/builtin-management-dashboard-ui.test.ts` + `test/builtin-management-workflows-api.test.ts` 19/19 passed.
- Static/offline checks: `npm run typecheck` passed; changed-file `biome check` clean; `npm run lint` exits 0 with repository baseline warnings/infos only; `python3 scripts/check.py` passed planning/link/contract/secret scan; `npm run compatibility:check` passed all six pinned OpenRouter schema checks; `git diff --check` passed.
- Bundle budget: served `/management.js` measured `1,024,293` bytes (`< 1,048,576`, `24,283` bytes headroom) after OpenAI-compatible/Shadcn edits and Biome formatting. Zero new DB migrations, zero billing/quota/reservation changes and zero retired `openrouter` changes.
- Round 1 (#1307) red evidence included 14 new panel failures, a served-browser account replacement failure and a missing storage-loss notice. After the fixes all 111 tests across Playground, i18n, Shadcn and the built-in dashboard passed. The formatted script measured 1,045,446 bytes (3,130 bytes spare).
- Round 2 (#1307) reproduced 14 initial failures plus failed-delete visibility and blocked readback/re-enable cases. The final Playground, i18n and Shadcn run passed 109/109. Formatted script size was 1,047,293 bytes (1,283 spare).
- Round 3 reproduced missing signed-out warnings in the served login page (send 401 and sign-out) and Shadcn boundary. All four suites passed 132/132 after adding mounted and never-mounted cases. The formatted script measured 1,047,561 bytes (1,015 spare).
