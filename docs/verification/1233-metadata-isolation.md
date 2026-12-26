# Optional modality metadata isolation verification

Issue: #1233 / THE-243. Local macOS arm64, Node 22.23.2, npm 10.9.8 and PostgreSQL 17. Fresh private clone and child worktree under `/Users/Shared/the-243-local`; no object alternates, NAS dependency reuse, global credential changes or shared NAS repairs. GitHub personal account `sjungwon03` was verified with `/user` and pinned per command, including credential helpers.

## Red and green

The initial native regression used the normal `writeModel` entry point and a metadata relation whose query fails after a successful probe. It failed at model creation with `PostgresUnavailable` from `requireAccount`, demonstrating that optional SQL had poisoned the authoritative transaction. The cleanup regression independently failed at account deletion with DELETE but no SELECT on the metadata table. Both tests used the native `adaptPostgresPool` path, not a transaction fake.

Commands use `IAMROUTER_MIGRATION_TEST_SOCKET=/tmp/iamrouter-the243-socket` with an isolated PostgreSQL cluster on local port 55438:

- `node --experimental-strip-types --test test/optional-metadata-isolation.test.ts test/postgres-connection.test.ts`: 21 passed, no failures (before final test-fixture portability edits).
- `node --experimental-strip-types --test test/optional-metadata-isolation.test.ts test/postgres-connection.test.ts test/self-service-models.test.ts test/self-service-ranking.test.ts`: 101 passed, no failures at the initial implementation.
- CI connection-string path (`IAMROUTER_TEST_DATABASE_URL=postgresql://jungwon@127.0.0.1:55438/postgres`) on the six new metadata cases: 6 passed, no failures.
- Full native `npm run check`: 12411 passed, 36 skipped, no failures; type checking, lint (existing warnings only), planning/secret scan and all six pinned OpenRouter schema checks passed. A final repeat on the frozen implementation follows the cold-health regression below.
- Final adjacent native suites after the health-read correction: 103 passed, no failures. A separate cold-health regression first returned `available` for a query-failing relation, then passed after the status endpoint performed an actual bounded read.
- Embedded metadata cases: 4 passed, 2 native-only cases skipped. The first embedded aggregate exposed multi-statement test setup and raw PGlite error expectations; setup now uses `exec` and the sanitized-error assertion is explicitly native-adapter-specific. That superseded aggregate was stopped after the known failures.

The regressions cover wrong account/model column types, post-probe query failure, native lock/statement timeouts, timeout restoration, retry suppression, partial read/write grants, independent write/read health, provider-declared non-chat denial, refresh and restart, account-delete partial grants/wrong types/lock failure, and mandatory audit rollback. Adapter tests prove that earlier authoritative failures and failed savepoint recovery cannot become successful commits.

## Exact baseline rollback

The detached local baseline checkout was verified at `b7dbba81389f5eb7be7eb8f03440d3acd161f8bf`, identical to verified upstream main and the supplied deployed baseline. Run:

```sh
IAMROUTER_MIGRATION_TEST_SOCKET=/tmp/iamrouter-the243-socket \
IAMROUTER_METADATA_ROLLBACK_BASELINE=/Users/Shared/the-243-local/rollback-b7dbba81 \
node --experimental-strip-types --test test/optional-metadata-rollback.test.ts
```

Result: 1 passed, no failures. Generated 3357 synthetic saved models, exactly 2218 enabled, 34 encrypted synthetic provider accounts and `router/custom-1` with all 2218 candidates and priorities 0–2217. Current code saved the router and edited settings; the exact baseline listed identical models/routers, edited settings, disabled/re-enabled a model and resaved the router. Both versions then read identical definition/router JSON, all candidates in order, unchanged account count and unchanged enabled count. Migration sources compare identically. Configuration SHA-256: `0a8cf0c378a4251767b941e29a821c0afdd007b1bb050373fc8b3cdf256c0ace`.

This fixture is synthetic; no live export or counts were measured. It does not authorize rollback to `755c53a6`, whose 1024-candidate limit cannot preserve this router. Repair/remove a broken optional metadata table before returning to the baseline implementation, which lacks this isolation.

## Limits and remaining work

No production access, LXC 125 access, provider calls, capability UI, embeddings execution, approval, merge or deployment occurred. Review readiness requires independent review through PM and passing CI. Server-side SQL waits are bounded; pool acquisition and broken-network stalls are not a total request deadline. Healthy metadata reads still occur at existing call sites. Freshness/TTL, stale cache, silent RLS filtering, failed-cleanup leftovers and concurrent account recreation remain separate concerns; console health is not gateway-role health. A failed recovery or connection still aborts authoritative work rather than claiming an uncertain save succeeded.
