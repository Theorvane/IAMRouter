# LXC 125 gateway composition and coexistence

## Issue and problem

- Issue: #1202; THE-215; follows #1200, #1201, #1203 and #1204.
- The merged bindings and live authorities have no trusted deployment factory,
  shared management injection or restricted-role installed startup.

## Scope and expected behavior

- Compose existing PostgreSQL authorities, encrypted DB bindings and owned runtime.
- Share one catalog and authority lifecycle with management, on a dedicated pinned
  loopback listener distinct from FreeLLMAPI and management.
- Validate preinstalled migration history without migration/DDL privileges.
- Preserve deny-by-default IAM, encrypted credentials, independent settlement,
  durable accounting and site-only Jev credential entry. Never read environment tokens.
- No deployment, real credentials, real approvals, live inference or ingress changes.

## Design

- A trusted factory captures validated explicit configuration before opening storage;
  connection ownership bounds status collection and closes it on every exit path.
- Reuse #1201 readers and #1200 bindings rather than introducing another key broker.
- Management receives the exact inference catalog, using its existing independent
  management connection and write authorities.
- Contract: `contracts/lxc125-gateway-deployment.md`; deployment inputs remain
  administrator-approved inventory, references, TTLs and source writer provenance.
- No new domain terms or irreversible architecture decision is introduced.

## TDD plan

- RED: absent deployment factory and listener validation exports.
- Cover authenticated sourceAlias text, streaming and tool requests; missing/expired
  snapshots, IAM drift, missing/stale health, missing ciphertext and startup cleanup.
- Verify restricted SQL grants through disposable PostgreSQL semantics, plus shared
  catalog injection and rollback preserving FreeLLMAPI and accounting history.
- Run focused tests, typecheck, lint, both management builds, planning checker,
  pinned compatibility and full `npm run check`; record results in the PR.

## Delivery

- Add factory, installed lifecycle, explicit SQL grants and Infra rollout checklist.
- Keep the two nonblocking #1204 P3 observations outside scope unless directly touched.
- Rollback stops only the dedicated listener and restores previous ingress; never
  delete ciphertext, saved Jev settings, reservations, usage, resolution pins or audit.
- Infra Engineer owns later separately authorized rollback-backed LXC 125 deployment.

## Verification evidence

- Initial RED: the deployment test failed with `ERR_MODULE_NOT_FOUND` for the
  absent factory. Complete setup then failed on the missing grant script, and the
  overprivileged-role regression failed with `Missing expected rejection`.
- Service RED: the combined-service test failed on the missing service export.
- GREEN: eleven deployment tests pass, including real authenticated sourceAlias text,
  stream and tool HTTP, shared authenticated management discovery, audit failure,
  IAM drift/Deny, stale health, missing binding, migration/listener pins and cleanup.
- The related focused run has 37 tests: 36 passed, one existing opt-in installed
  test skipped, zero failures. The final deployment-only rerun passes 11/11.
- A fresh PostgreSQL 17.12 Unix-socket-only cluster passes the complete fixture with
  a real nonsuperuser NOINHERIT login, actual grants/denials, encrypted provider auth,
  settlement/reconciliation, immutable replay, tamper denial and rollback preserving
  a nonempty UI-saved synthetic Jev record and all durable history. The cluster is
  stopped after verification; no LXC 125 connection or deployment occurred.
- Typecheck, lint, planning/secret scan, pinned compatibility and both requested
  management builds pass. Workspace output is 235,942 bytes, SHA-256
  `5a4fcd4e694f44e8364225586b0733b52ef44d2ae2e46d6e8955934589ba1e21`.
- Full-check totals and CI status are reported in the PR. Existing unrelated Biome
  warnings/infos remain; new/changed TypeScript files have no Biome diagnostics.
- Production role/login provenance, approved source writers/observations, exact
  caller/reference/port manifest and reviewed ingress/rollback remain Infra gates.
- The two #1204 P3 observations are documented unchanged; its authority adapter and
  test files are not modified by this issue.
- Final contract regression RED: a connection with `search_path=pg_catalog,public`
  passed checks scoped to public and produced `Missing expected rejection`. Pinning
  the exact declared public search path/current schema makes this case GREEN.
