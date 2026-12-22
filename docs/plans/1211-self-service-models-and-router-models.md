# Self-service models and router models

## Issue and problem

- Issue: #1211 / THE-224.
- Provider account CRUD already encrypts keys in PostgreSQL, but does not register executable models. Owned inference additionally requires deployment-provisioned approval, health and settlement artifacts. A blank Jev model is already omitted by the wire serializer.

## Scope and expected behavior

- Slice 1: explicit DB-backed registered models and router models, atomic router Save, public and management discovery, bounded upstream discovery, and a live Playground using the same owned routing coordinator as external inference.
- Slice 2: use these contracts in both existing management surfaces, including import, model bounds, router editing, IAM grants, and live browser verification. UI implementation and deployment are outside this PR.
- All writes require a current authenticated management session, CSRF and routing configuration IAM; Playground also requires inference IAM. Audit is mandatory. Keys remain in existing encrypted envelopes.
- Existing static and source-bound routes retain their strict approval, health, reservation and settlement requirements. No automatic conversion or fallback to self-service is allowed.

## Design

- Separate registered-model and router-model records make the self-service authority boundary explicit. Routers reference enabled registered model IDs across accounts; they do not borrow a source alias.
- Compose the existing HTTP parser, authentication, owned strategy coordinator, audit, usage and configured principal reservation policies. DB credentials are resolved just in time; public HTTPS DNS pinning precedes egress.
- Per-model administrator bounds cover input/output tokens, timeout and a USD liability ceiling. Missing billing remains unverified liability, never verified zero cost. This exception applies only to this explicit self-service path, as confirmed by the coordinator.
- Prefer a management Playground endpoint over accepting proxy tokens in browser sessions: preserve session/CSRF protections and return sanitized telemetry from the actual inference executor.
- See [ADR 0017](../adr/0017-self-service-execution-boundary.md) and [contract](../../contracts/self-service-models.md).
- Open decisions: provider-native modalities and streaming coverage remain limited to adapters verified by conformance tests; no complete compatibility claim.

## TDD plan

- First add PostgreSQL/API tests registering two encrypted-account models and atomically saving routers; expect missing module/endpoints before implementation.
- Cover empty DB, account/model revocation, collision, IAM denial, CSRF, upstream DNS/redirect/timeout/size controls, all four strategies and fallback, uncertain billing, secret-free trace, and blank/explicit Jev wire models.
- Verify transaction rollback, migration history/checksums and restricted grants using disposable local PostgreSQL where available.
- Run npm run check, typecheck, lint, compatibility:check, Python planning checks and both management builds.

## Delivery

- Audit existing composition; record policy boundary; add migration/store; implement management API and runtime composition; verify synthetic HTTP end to end; document Slice 2 contracts; commit and open a PR referencing #1211 and THE-224.
- Rollback: disable self-service records before reverting application code; retain additive tables and encrypted envelopes. Do not change historical migration bytes.
- Risks: unknown upstream billing retains liability until reconciliation, custom providers differ in compatibility, and separately deployed management/inference roles need the additive table grants.
- PR evidence will distinguish executed checks from pending verification and CI.

## Implementation and red/green evidence

- Added `createSelfServiceModels`, additive checksummed migration 021 and a separate CAS router-model configuration; encrypted provider account CRUD/custody is reused unchanged.
- Added `createSelfServiceRuntime` beside the attested runtime. Both public inference and the live management Playground reuse the existing common parser, owned strategy coordinator, gateway audit, usage ledger and configured durable reservations. Existing static/sourceAlias execution remains strict.
- Red: the first store test failed with a missing module; management registration then failed 404. Green: provider account and model registration, merged approved choices, both catalogs, atomic Save, external proxy-token calls and real synthetic upstream responses pass.
- Red: ignored provider quota, unavailable merged registry, global rejection of a capable fallback candidate, a nonresponsive Jev timeout, delegated OpenRouter misclassification, unrelated static approval blocking self-service discovery, and Jev endpoint/token rotation were reproduced at public module/HTTP boundaries. Each corresponding regression is now green.
- Strategy tests verify weights, measured latency, eligible Jev choice and 429/500/503/timeout/Jev-error fallback. Discovery tests cover private/mixed DNS, redirect, size, malformed JSON, key-bearing IDs and timeout. Existing blank-model wire serialization is retained and covered for omitted/null/blank/whitespace and explicit model values.
- Installed disposable PostgreSQL verifies the same suite, migration history/checksums through the standard runner, provider/model CRUD, atomic Save rollback, principal reservations with retained unverified debit, and restricted role append/read versus configuration-write/history-delete denial. No live database or stored credential was accessed.
- All three browser builds (catalog, workspace and React/Tailwind assets) pass. Final full-check and installed PostgreSQL totals are recorded in the PR.

## Final validation

- `npm run check`: 12,205 tests, 12,168 passed, 37 skipped, zero failures; strict type checks, lint, planning/fixture checks and all six pinned compatibility schema checks passed.
- Installed PostgreSQL 17.12: all 24 self-service tests passed, zero skips/failures. The disposable fixture was stopped after verification.
- Standalone `npm run typecheck`, `npm run lint`, `python3 scripts/check.py` and `npm run compatibility:check` passed. Catalog/workspace/React-Tailwind builds passed; UI browser verification belongs to Slice 2.
- CI and human review remain required after the PR is pushed. No merge or deployment is authorized by this validation record.
