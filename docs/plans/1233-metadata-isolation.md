# Optional modality metadata isolation

## Issue and problem

- Issue: #1233; [THE-243](https://linear.app/theorvane/issue/THE-243/isolate-optional-modality-metadata-failures-from-model-and-router).
- Review 6507085716 and THE-242 audit 855472a5 identify optional SQL errors poisoning authoritative model/router transactions through `adaptPostgresPool`.
- Verified upstream main and deployed baseline: b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. The NAS checkout has AppleDouble pack-index errors; implementation uses a fresh local private clone without alternates or reused dependencies.

## Scope and expected behavior

- Optional metadata wrong types, failed probes/reads/writes, partial privileges and SQL timeouts must not abort normal model/router saves or account deletion.
- Keep provider classification fallback, IAM, audit durability, secrets, usage and authoritative rollback semantics unchanged. No endpoint, capability UI or embeddings execution changes.
- Metadata health reflects actual read/write outcomes independently; fixed sanitized diagnostics are deduplicated and retry work is bounded.

## Design

- Isolate optional SQL in explicit recoverable scopes; validate expected column types and preserve the adapter's sticky authoritative transaction failures. `MigrationTransaction.optional` permits recovery only after successful server-side rollback and release of the scope; prior authoritative failures, broken clients and recovery failures still prevent commit.
- Bound metadata statements/locks and suppress repeated failed work during a short retry interval. Only successful operations recover their own health channel.
- Account cleanup is best effort in an optional scope within the deletion transaction, with SELECT and DELETE privilege checks. The account, credential and mandatory audit remain atomic.
- Moving every read outside writes was considered. Registry projection also executes inside owned-configuration transactions, and prefetching before serialization would introduce another classification snapshot. Explicit adapter-controlled recovery keeps current validation ordering and snapshots, unlike allowing arbitrary rollback SQL to clear the adapter's failed state. No existing authoritative call is wrapped in an optional scope.
- No migration or model/router JSON changes. Update the self-service contract, architecture and acceptance scenarios; existing PRD scope remains unchanged.
- No unresolved product decision; owner approved this isolated reliability slice. Freshness/TTL and account-recreation races remain separate product work.

## TDD plan

- Native PostgreSQL via `adaptPostgresPool`: wrong-type metadata, lock/statement timeout and query failure must leave normal create/activate/set-enabled/update/router saves usable.
- Partial grants, healthy provider non-chat denial, refresh recovery, cleanup failures, sanitized bounded logs and failed authoritative writes/audit must be covered.
- Run the new regression first and record its expected red, then smallest implementation and green; run `npm run check` and focused native suites.

## Delivery

- Create issue/branch and plan; add failing regressions; implement isolation; verify partial grants and refresh/cleanup; document evidence and open PR.
- Generate isolated synthetic 3357-model/2218-enabled/34-account configuration, preserving router/custom-1 and all 2218 ordered candidates; read/edit/save with b7dbba81 and compare exact configuration.
- Older 755c53a6 is not a valid rollback for that router. No live export, production access, approval, merge or deployment.
- Report exact SHA, red/green, full local/CI results, rollback evidence and remaining gaps; request independent review through PM.
- Verification receipts and limitations: [verification](../verification/1233-metadata-isolation.md). The fresh health indicator performs a bounded read rather than trusting a successful probe; native red/green confirms this additional failure case.
