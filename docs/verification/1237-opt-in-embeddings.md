# Embeddings verification (#1237 / THE-245)

Initial base: b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. Rebased integration baseline: verified main 97b983a48280caab13349bddc6f5cc97c7460cbe, stacked THE-244 PR #1236 fce10d1a4e13eb42476ca83e1a222804f36f84d4. Independent private HTTPS clone and child worktree under `/Users/jungwon/OrcaPrivate/the245` on local APFS, no alternates; original NAS/agent-host checkout untouched.

## Red and green

- Codec, isolated store and runtime tests first failed because their new public modules did not exist. The opt-in HTTP-path test then failed on 404, and the serialized panel regression failed on missing embedding controls before implementation.
- Final regressions failed on ambiguous family-only activation audit records and a visible empty default-off card; binding-specific activate/deactivate audit records and an explicitly hidden default-off section now pass.
- Focused protocol/configuration/runtime tests: 6 passed on PostgreSQL 17, using synthetic DNS/HTTPS only. Includes default-off, IAM/budget/quota denial, strict inputs, exact model/dimensions, missing usage, timeout, precontact same-family fallback and no replay after contacted 500. The account-race regression first returned 200 after disable at the final identity assertion; a final account recheck now stops before contact. Account quota skips return 429.
- Native PostgreSQL authenticated management/public tests: 2 passed. Models activation/Routing save round-trip through real session and socket boundaries without changing chat storage, unauthorized writes return 403, an issued proxy token serves synthetic embeddings and revocation returns 401 with no further upstream call. The pinned OpenAI SDK additionally succeeds with explicit float encoding over a real local socket; its default base64 encoding returns 400 with no added upstream call.
- Serialized Models/Routing panel suite: 84 passed, including activation only on Models and routing settings only on Routing; the same mount is used by the React workspace. Contradictory or extra fields in the closed embedding execution projection were rejected after a failing public-panel regression, preserving THE-244's client contract.
- Actual browser receipts: [desktop built-in Models, mobile Korean React Routing and persisted readback](../../test/fixtures/embeddings-1237/README.md), using real disposable management boundaries and synthetic accounts only. No JavaScript errors; mobile root/viewport width both 390.

## Exact baseline preservation

Disposable local PostgreSQL 17 socket `/tmp/the245-pg-socket`, isolated schemas only. Executed `test/model-capability-rollback.test.ts` against a detached exact b7dbba81 checkout. Added active embedding state before exercising baseline readers and writes; old readers left it unchanged. Result: 3357 saved, 2218 enabled, 34 accounts and every one of 2218 ordered `router/custom-1` candidates preserved. Configuration SHA-256: `0a8cf0c378a4251767b941e29a821c0afdd007b1bb050373fc8b3cdf256c0ace`. Migrations 001–021 match baseline. Older 755c53a6 remains invalid above 1024 candidates. This is synthetic evidence, not a production export.

## Delivery gates

Final frozen `npm run check` passes on Node 22.23.2 / macOS arm64 with disposable PostgreSQL 17.12: both TypeScript checks, lint (existing warnings, no errors), 12461 tests / 12425 passed / 36 skipped / zero failed, planning/link/contract/fixture secret scan, and all six pinned OpenRouter schema checks. Native test socket and exact-baseline environment variables were set, so the rollback test ran rather than skipped. Command receipt is `/tmp/the245-complete-check.log` on the worker host.

The PR remains draft and stacked; no merge until THE-244 is merged, the branch targets actual main, and hosted checks and independent review are rerun on that exact head. Metadata PR #1234 is inherited through main, without a duplicated feature patch. No production/LXC 125, real provider calls, approval, merge or deployment.
