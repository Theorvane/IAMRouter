# Discovery policy verification

THE-250 / #1239, based on verified main `736c9603d22e295450c8e4efe282537e038c41c6`. Fresh independent local clone and child worktree under `/Users/jungwon/OrcaPrivate/the250.MT4Ziu`, outside bot home and NAS. GitHub `/user` verified personal `sjungwon03`; source and publication commands pin that identity without global auth changes. No production, LXC 125, provider endpoint or existing PR branch was changed. Embedding implementation stays outside the diff.

## Red and green

- Policy tests reproduced the previous all-provider behavior (`all` versus expected `reviewed`, 505 versus 500 selected) before implementing provider defaults, evidence and cap.
- Native registration test reproduced three new mixed-price registrations versus the expected one before common synchronization filtering.
- Shared serialized Models test initially displayed the paid candidate outside Show all; after recommendation filtering it passes in EN and KO. A separate red/green accessibility case requires the toggle's `aria-pressed` state.
- Native focused catalogue/model/router/panel suite: 173 tests passed, zero failures/skips at the first complete integration checkpoint. Additional lifecycle authorization, official-default precedence, optional-store denial/lock recovery and explicit audit rollback cases pass after hardening.
- Existing discovery/eligibility regressions: 22 tests passed after adapting one additive DTO expectation and giving the modality-only fixture explicit reviewed evidence. Existing broad-capacity fixtures now opt into all instead of accidentally relying on the old custom-account default. No behavior assertion was removed.
- Shared serialized panel plus execution eligibility suite: 88 tests passed, zero failures/skips.

## Exact old binaries

A subsequent red/green recovery case reproduced an absent selector after inventory failure and a rejected policy-only read. The authorized policy-only branch now reads preferences without upstream contact or registration; the shared panel can revert an override while inventory remains unavailable. Focused native HTTP/UI recovery cases pass.

Fresh detached independent baseline checkouts have exact HEADs `b1d389c2d90301cede99d1e6b853fa2ad28c00de` and `b7dbba81389f5eb7be7eb8f03440d3acd161f8bf`, each with fresh npm dependencies. Run `test/discovery-policy-rollback.test.ts` with `IAMROUTER_MIGRATION_TEST_SOCKET` pointing to the disposable `/tmp/iamrouter-the250-socket.m1e9Iy`, plus `IAMROUTER_DISCOVERY_BASELINE_B1` and `IAMROUTER_DISCOVERY_BASELINE_B7` naming those checkouts.

Result on final source: two passed, zero failures/skips. Each exact old binary reads, edits settings, disables/re-enables a model and resaves the full router before/after optional-table provisioning. All 3357 definitions, 2218 enabled flags, 34 accounts and every ordered router/custom-1 candidate/priority/weight remain equal. Old-binary account deletion cascades the preference; recreating its ID inherits no override. These are synthetic preservation fixtures, not live inventory measurements. Old binaries ignore the new policy and retain their original discovery behavior.

## Console and build evidence

Both actual built-in EN and workspace KO mobile surfaces ran on the disposable real-session synthetic fixture through the Orca embedded browser. Show all changed no requests/saved rows; an explicit all override added only disabled registrations. Final screenshots and fixture details are [here](../../test/fixtures/discovery-policy-1239/README.md). Mobile document width remained 390px. Workspace build passed; actual fixture startup built both console asset paths.

The optional-store native suite covers missing/malformed/future-version data, absent FK, permission denial, bounded table-lock timeout/recovery, mandatory audit rollback, account reuse and independent primary writes. It provisions only disposable schemas; optional SQL is not a runtime migration or production application.

## Full checks and remaining evidence

The first complete native run had 12443 passes, two failures and 39 skips; both failures were stale fixture expectations described above. The recovery follow-up additionally distinguishes 32 real catalogue scans from three policy-only recovery reads in the existing 34-account UI test; provider contacts do not increase. Failed-write red/green evidence also verifies that the selector restores its confirmed value.

Final frozen-source `IAMROUTER_MIGRATION_TEST_SOCKET=... npm run check`: **12448 passed, 39 skipped, zero failures**, plus successful type checking, lint (existing warnings only), planning/link/fixture secret scan and all six pinned OpenRouter schema checks. Final policy-focused suite: **116 passed**, zero failures/skips. Embedded policy-store cases: four passed, one native-only skip. Exact-baseline preservation rerun: two passed, zero failures/skips. The workspace bundle and shadcn assets build successfully; final shadcn JavaScript SHA-256 is `9d7098f331dcd621e32141b5bfb24d078ed2a66eba24ae22ae710c0e4f735546`.

CI and independent review remain tracked on the standalone PR; neither approval nor merge/deployment is performed. Infra aggregate mapping and any future curated candidate registry remain pending; unknown pricing stays unknown and no exact hosted-list parity or live-count attribution is claimed.
