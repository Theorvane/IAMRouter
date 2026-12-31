# Option A PR 2: OpenRouter-style embeddings catalog and isolated UI upgrade

## Issue and problem

- Issue: owner decisions `73dca9d7` (Option A: chat plus OpenRouter-style separate embeddings only) and the PR 2 follow-up stack; work is delivered as a draft PR against `main` at `39c944394da9e58a18ec4d12952825696459bedf`.
- Problem and affected users: verified OpenAI embedding bindings and the isolated `/v1/embeddings` endpoint exist, but clients have no authenticated embedding discovery endpoint and the isolated Models/Routing embedding section does not identify the reserved alias, catalog path or loaded-binding route selector. Public chat discovery also still carries deferred strict chat scope from PR #1300.
- Current behavior and evidence: `src/gateway/chat-handler.ts` recognized only `POST /v1/embeddings`, and `src/gateway/embedding-runtime.ts` exposed only `invoke`. `src/gateway/model-discovery-path.ts` did not mark `/v1/embeddings/models` as principal-specific discovery, so Node fallback responses could be cacheable. `src/management/model-router-panel.ts` showed the embedding section with a manual-only candidate field.

## Scope and expected behavior

- In scope:
  - Add opt-in `GET /v1/embeddings/models` through an optional embedding catalog port beside `invokeEmbeddings` in `src/gateway/chat-handler.ts`, wired only when `selfServiceModels: true` and `embeddingsEnabled: true` from `src/gateway/postgres-owned-chat-handler.ts`.
  - Default-off or absent port returns 404 before authentication, matching `POST /v1/embeddings`.
  - When enabled, authenticate the existing proxy credential, recheck current identity/policy authority, require model IAM (`llm:InvokeModel` on `model:embedding/default`), direct provider IAM (`llm:UseProvider` on `provider:<accountId>`), current enabled routed OpenAI binding, and commit the required `models-listed` audit event; authority/configuration/audit faults fail closed with 503.
  - Return only fixed safe alias metadata `{ id: "embedding/default", object: "model", created: 0, owned_by: "iamrouter" }` in `{ object: "list", data: [] }`, empty when no binding is authorized, with zero account IDs, credentials, DNS/upstream hosts, provider calls, secret resolution, reservations or inference usage.
  - Emit `Cache-Control: no-store` on every success and error response for `/v1/embeddings/models`, including Node HTTP fallback via `src/gateway/model-discovery-path.ts`.
  - Fold deferred PR #1300 strict chat scope into public `GET /v1/models`: filter non-text output declarations, reject reserved `embedding/default` alias collisions, and reject chat routing to `embedding/default` without calling Jev or inference.
  - Upgrade only the isolated embedding section in `src/management/model-router-panel.ts`: show `embedding/default`, `GET /v1/embeddings/models` and `POST /v1/embeddings`; add an eligible loaded-binding selector for Routing candidates while retaining manual entry and preserving Models activation vs Routing ordering/CAS separation; never infer support for unsupported discovered entries.
  - Document the endpoint and deferred follow-up ranges in `contracts/opt-in-embeddings.md`, and add `test/embedding-catalog.test.ts` plus `/v1/embeddings/models` coverage in `test/node-discovery-cache.test.ts`.
- Out of scope / explicitly deferred:
  - `src/gateway/self-service-runtime.ts` (`reservedAliases`/`listPublishedModels` deferred ranges at 785-795, 861, 934-972) and `src/gateway/self-service-models.ts` (paged modality visibility/list filtering at 598-600, 1098-1170) remain untouched behind active PR #1303 / #1298; fixed alias reservation and shared runtime strict scope remain follow-ups.
  - `src/gateway/builtin-management-operations.ts`, `src/management/builtin-management-dashboard.ts` (modality filter/display at 3474-3619), `src/management/i18n/en.ts` and `src/management/i18n/ko.ts` remain untouched behind active PR #1298; any new UI copy stays inline and key migration is deferred.
  - `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md` remain untouched behind active PR #1303.
  - `src/routing/{cache-affinity,jev-request-state,owned-route,owned-strategy,plan-route}.ts` remain untouched behind PR #1303; no migrations/SQL narrowing and no live database changes.
- User-visible behavior and API or data contract: `GET /v1/embeddings/models` returns an OpenAI/OpenRouter-style list containing at most `embedding/default`; public `GET /v1/models` lists only strict chat models; the isolated UI shows alias/catalog/execution endpoints and loaded-binding selector.
- Permission, secret, usage, and audit effects: unchanged authentication, default-deny IAM, Deny overrides Allow, same-origin/CSRF management actions, encrypted credential custody, reservation/quota policy and usage/audit semantics. Catalog listing adds only `models-listed` metadata audit count and never resolves or exposes provider secrets; no usage or reservation records are written.

## Design

- Proposed flow and affected components:
  - `src/gateway/embedding-runtime.ts` gains `listModels({ principal, signal })` sharing the existing `configuration`, `connection`, `assertPrincipal`, `evaluate`, `requireAccount` and error mapping; it returns the fixed frozen safe catalog entry only after authority/IAM/current-binding checks and never reads secrets or contacts providers.
  - `src/gateway/chat-handler.ts` adds optional `listEmbeddingModels` port, strict response shape validation, `models-listed` audit with fail-closed 503, `isStrictChatPublishedModel` filtering, `EMBEDDING_ALIAS` catalog rejection and reserved-alias chat routing rejection.
  - `src/gateway/postgres-owned-chat-handler.ts` wires `listEmbeddingModels` only when `selfServiceRuntime.embeddings.enabled`, and rejects `embedding/default` collisions in merged chat publication.
  - `src/gateway/model-discovery-path.ts` recognizes `/v1/embeddings/models` for `no-store` in direct and Node fallback responses.
  - `src/management/model-router-panel.ts` updates `paintEmbeddingSection` header lines and adds a `choose` selector populated only from loaded validated embedding rows, appending up to three candidates while manual candidates remain editable.
- Alternatives considered and reason for the choice:
  - Serving embedding discovery from public `/v1/models` was rejected: chat catalogs must stay strictly chat-only and reserved embedding alias collisions must be rejected.
  - A parallel embedding configuration store was rejected: listing reuses `EmbeddingConfiguration.read` and `requireAccount`.
  - Returning upstream model/provider details in catalog metadata was rejected: only fixed safe alias metadata is exposed and zero provider/secret contact occurs.
- Open decisions and dependencies:
  - Active PR #1303 and PR #1298 overlap forbidden files; deferred ranges are listed above and in the contract.
  - No new migration or schema change is introduced.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: updated `contracts/opt-in-embeddings.md`; shared PRD/architecture/acceptance/openrouter-compatibility documents remain deferred behind active PR #1303. No new ADR is needed because this follows locked owner decision `73dca9d7`.

## TDD plan

- First behavior-focused test or contract case and expected red result: added `test/embedding-catalog.test.ts` before implementation; all 8 tests failed against the base (endpoint 404 instead of catalog, missing `no-store`, missing strict chat filter/alias reservation). `test/node-discovery-cache.test.ts` gained `/v1/embeddings/models` in its discovery path matrix.
- Additional success, denial, failure, and edge cases: default-off 404 pre-auth; unauthorized/invalid token 401 with zero catalog calls; revoked/authority fault and audit fault 503; empty catalog with zero authorized bindings; disabled binding and wrong origin return empty; exact safe metadata with zero DNS/provider/usage/reservations; malicious extra field or wrong alias rejected; Node normal and fallback `no-store`; strict chat list filtering for image/audio/video/moderation/unknown output; reserved alias collision rejection; chat routing to `embedding/default` 404 before route/Jev/inference.
- Smallest implementation expected to make the tests pass: runtime `listModels`, chat-handler catalog route with validation/audit/strict scope, discovery path entry, postgres wiring/collision check, isolated UI endpoint/selector, contract and plan.
- Refactoring and full-check commands: targeted suites (`embedding-catalog`, `node-discovery-cache`, `embedding-vertical`, `model-router-panel`, `self-service-models`, chat-handler/public discovery tests), scoped `npx biome check`, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`.

## Delivery

- Implementation steps:
  1. Branch `feat/option-a-embeddings-catalog` from `origin/main` `39c944394da9e58a18ec4d12952825696459bedf`.
  2. Add failing catalog tests, implement runtime/chat-handler/discovery/postgres/UI changes, update contract and plan.
  3. Run targeted and full validation, commit with required DCO/Assisted-by trailers, push non-force, open draft PR to `main`.
- Risks and rollback or recovery: listing is read-only and feature-gated; rollback is source revert only. Existing embedding execution, tables, flags and chat behavior remain unchanged. The main risk is missing deferred shared runtime/i18n/contract folds behind active #1303/#1298, listed explicitly for follow-up.
- Verification evidence to include in the pull request: red/green targeted test output, `no-store` fallback coverage, zero provider/usage assertions, UI text/selector checks, validation command results, exact changed-file list, head SHA and draft PR URL.

## Deferred UI/i18n cleanup (item 2026)

The disjoint Option A deferred UI/i18n cleanup landed separately on `chore/option-a-deferred-ui-i18n-cleanup` from `0562d932af907f8b1e92cef0135bbc3b72f66194`: `src/management/builtin-management-dashboard.ts` drops the obsolete input/output modality filter state, choices, predicates, detail fields, column and controls while retaining supported parameters; the seven obsolete `models.*` keys were removed from both dictionaries; the embedding catalog and loaded-binding selector copy moved into EN/KO i18n dictionaries; and obsolete `allowUnclassified` fixtures were cleared. That cleanup merged as PR #1324.

## Final tail completion (item 2026)

The Option A final tail is complete. This draft PR (`chore/option-a-embedding-alias-tail`) reserves `EMBEDDING_ALIAS` unconditionally in `src/gateway/self-service-runtime.ts` for both direct chat resolution and public chat listing, applies the shared published-model predicate before appending while retaining the strict candidate check, and adds red/green regression coverage for a colliding chat alias while the separate embedding catalog remains untouched. The four shared contract documents (`docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`) are corrected for strict output filters, removal of unknown opt-in claims and obsolete UI claims, and document default-off `GET /v1/embeddings/models`, fixed `embedding/default` chat/embedding isolation, IAM, `Cache-Control: no-store` and `models-listed` audit behavior. Together with the earlier landed Option A strict chat/modality cleanup (#1300), embeddings catalog and strict chat discovery (#1304), and deferred UI/i18n cleanup (#1324), no Option A deferred items remain.
