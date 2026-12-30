# Option A chat/embedding modality cleanup (PR 1)

## Issue and problem

- Issue: owner decisions `73dca9d7` (Option A) and `e26038`; work is delivered as a draft PR stacked cleanly behind open PR #1290 and PR #1291 because overlapping files are actively edited.
- Problem and affected users: the active IAMRouter UI, discovery, management list/detail, public catalog filters, and routing pickers still offer standalone image, video, audio/speech/transcription, moderation/decision, rerank, completion/other, and unknown/unclassified modalities even though IAMRouter only executes chat completions (with isolated real embeddings kept for PR 2). Unknown/unclassified models could be enabled through `allowUnclassified`/`chatOptIn` confirmation, and legacy non-chat rows could consume discovery recommendation caps and paged menu slots.
- Current behavior and evidence:
  - `src/providers/model-modality.ts` allowed `unknown` to be treated as chat and let `chatOptIn` bypass non-chat classification.
  - `src/routing/model-health-policy.ts` treated `chatEligibleByDefault` as true for `unknown` and `isEligibleForChatRouting` honored manual opt-in.
  - Management and discovery surfaces exposed all modality tabs/filters, `Show unclassified / other`, manual confirmation, and the `chat-opt-in` mutation route.
  - Public list query `output_modalities` accepted nine output generation values.

## Scope and expected behavior

- In scope (this draft PR):
  - Strict chat gate: require positive `chat` classification, a compatible fine health label, and no contrary non-text output evidence. Missing/unknown never defaults to chat. `chatOptIn` and `allowUnclassified` cannot bypass the gate.
  - Owner `e26038`: exact `provider + ID` chat evidence only for `nvidia` and `poolside/laguna-xs-2.1`, `thinkingmachines/inkling-2-mini`, `thinkingmachines/inkling-2-small`, and `nvidia/cosmos-reason2-8b`. No broad NVIDIA family allowlist; negative classifiers and authoritative provider exclusions still win. Same IDs under non-NVIDIA providers stay unclassified and ineligible.
  - Preserve classifier/storage vocabulary as negative evidence only; keep isolated real embedding `/v1/embeddings` and the model-router-panel embedding section (`paintEmbeddingSection` in [model-router-panel.ts at e8047ca7](https://github.com/Theorvane/IAMRouter/blob/e8047ca7/src/management/model-router-panel.ts#L5066-L5294)) intact for PR 2.
  - Discovery and synchronization: preserve negative metadata before filtering and stale re-evaluation; filter strict chat before recommendation, before the 500-entry recommendation cap, and before paged counts; non-chat/unknown entries cannot consume cap or page; chat entries hidden by reviewed policy remain available through presentation-only Show all (`recommended: false`); sync saves only strict chat entries disabled.
  - Writes/activation/routers/registry: reject non-chat/unknown creates, activations, set-enabled, and enabled settings edits; close `/management/v1/registered-models/chat-opt-in`; restrict new chat-router candidates/validations to strict chat while preserving legacy hidden router references under CAS and allowing explicit unrank/remove cleanup; gate registry strictly.
  - Paged management `/management/v1/registered-models`: enforce supported `chat`/`embeddings` filter values and suppress legacy unsupported/unknown rows from primary paged counts/pages; `?modality=image|unknown` rejects 400. Unpaged cleanup internals and explicit remove/unrank operations remain available.
  - Query/catalog: public `output_modalities` accepts only `text` or standalone `all`; unsupported output values reject 400 before reads. SSO/management catalog list/detail apply shared strict chat scope after validation/IAM before filtering/count/paging. Optional OpenRouter presentation metadata can narrow chat visibility but never implicitly converts to chat; missing metadata leaves attested chat route authority intact.
  - UI EN/KO: only `Chat` and `Embeddings` modality tabs remain in Models; remove unsupported modality labels/badges/tabs/filters, unclassified confirmation, probe/unclassified markers, `Show unclassified / other`, generic router purpose selector, and the unrelated generic `"Embeddings router"` selector. Keep the isolated OpenAI embedding Models/Routing section unchanged. Remove public canonical publication input/output modality filters/displays, retain supported parameters. No missing -> chat defaults.
  - Contracts updated for model-health, model-execution-eligibility, discovery-policy, model-output-filters, model-discovery-filters, and canonical-model-discovery.
- Out of scope / deferred:
  - `src/management/builtin-management-dashboard.ts:3377-3619` (also remove its modality filter/display i18n key dependencies when PR #1290 merges; keys retained here because the deferred dashboard still references them and `management-i18n` requires them).
  - `src/gateway/chat-handler.ts:1165-1230,1269-1319` (public `/api/v1/models` visible filter/common strict chat scope, to be folded after PR #1291 merges; model-list query filter vocabulary is already restricted here).
  - `src/gateway/self-service-runtime.ts:789-915,964-965,2059,2449-2465,2535-2538,2659-2671` (PR #1291 overlap; runtime already consumes strict `isModelChatEligible`/`chatFallbackTier`/`projectHealthModality` through shared helpers, and deferred ranges remain documented for provider-aware discovery cache enrichment if needed).
  - `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md` (owned/changed by #1290/#1291).
  - `src/providers/provider-catalog.ts`, `src/providers/reviewed-free-catalog.ts`, `src/providers/discovery-policy.ts:48-58`, `src/providers/direct-chat.ts`, `src/providers/google-cached-content.ts`, `src/providers/google-client-functions.ts`, `src/providers/public-endpoint-network.ts`.
  - `src/management/shadcn/lib/provider-usage.ts`, `test/provider-quota-overview.test.ts`, `test/continuity-prefix-cache.test.ts`, `test/self-service-continuity-cache.test.ts`.
  - `migrations/021_self_service_models.sql`, `contracts/sql/self-service-model-metadata.sql` (no SQL narrowing/deletion).
- User-visible behavior and API or data contract: active menus/discovery/catalog options list only chat (+ isolated embeddings section); unsupported output filters return 400; unknown/non-chat writes return 400 `model_modality_unsupported`; legacy rows remain visible only in authorized cleanup operations; health `non_chat` remains a health outcome and is not conflated with model menus.
- Permission, secret, usage, and audit effects: unchanged authentication, same-origin/CSRF, IAM, default-deny, audit, custody, limits, reservations, and usage. No provider keys/tokens are exposed. Isolated embedding storage/IAM/quota/audit behavior is unchanged.

## Design

- Proposed flow and affected components:
  - `src/providers/model-modality.ts`: strict `isModelChatEligible`, `modelExecutionEligibility` (no confirmation bypass), exact NVIDIA+ID evidence helper, provider-aware `classifyModelId`/`classifyCatalogEntry`, contrary output evidence rejection, audio output generation classification, `routerPurposeFor` unknown -> `other`.
  - `src/routing/model-health-policy.ts`: `chatEligibleByDefault` only for `chat`; `isEligibleForChatRouting` ignores manual opt-in.
  - `src/gateway/self-service-models.ts`: provider-kind-aware exact evidence plumbing, negative metadata preservation, discovery/sync strict prefilter before recommendation/cap, paged visible scope (`chat` with strict gate, `embeddings`) before page boundaries, strict write/activate/set-enabled/update gates, closed chat-opt-in, strict router/registry gates, hidden reference preservation under CAS.
  - `src/gateway/builtin-management-http.ts` / `builtin-management-server.ts`: remove chat-opt-in route/limit/domain, apply shared strict chat scope to `/management/v1/models` list/detail.
  - `src/gateway/model-list-query.ts`: output list only `text`/`all`; existing input/parameter/context/search/sort syntax retained.
  - `src/gateway/model-discovery-metadata.ts`, `src/gateway/postgres-sso-model-catalog.ts`: shared `isStrictChatPublishedModel` scope and application after validation/IAM before filtering/count/paging/detail.
  - `src/management/model-router-panel.ts`, `playground-panel.ts`, `shadcn/views/ModelsView.tsx`, `catalog-publication-filter.ts`, `catalog-view.ts`, `model-detail-view.ts`, `i18n/{en,ko}.ts`: Option A active UI only; isolated embeddings section preserved.
- Alternatives considered and reason for the choice:
  - Treating missing/unknown as chat (status quo) was rejected by owner `73dca9d7`: it hides non-chat failures behind confirmation/opt-in and populates chat routers with unverified models.
  - Broad NVIDIA family allowlist was rejected by owner `e26038`: only the four exact models have reviewed chat evidence; family matching would re-admit guards, rerankers, embeddings, and unknown NVIDIA models.
  - Narrowing SQL/deleting stored modality values was rejected: negative metadata is required for stale re-evaluation and rollback; no migration/JSONB schema change is made.
  - Editing PR #1290/#1291-owned files was rejected to keep this draft PR disjoint; deferred edits are listed below.
- Open decisions and dependencies:
  - Public `/api/v1/models` handler filter in `chat-handler.ts` deferred behind PR #1291; query vocabulary rejection and SSO/management scope are complete in this PR.
  - Deferred dashboard modality filter/display and i18n key cleanup happen with PR #1290.
  - `self-service-runtime.ts` deferred ranges wait for PR #1291; shared strict helpers already flow through unchanged runtime call sites.
  - PR 2 stack plan: add `GET /v1/embeddings/models` for isolated embedding model discovery (fixed provider/model admission, family/dimensions, IAM, quota, audit) and enhance the isolated embedding section (`paintEmbeddingSection` in [model-router-panel.ts at e8047ca7](https://github.com/Theorvane/IAMRouter/blob/e8047ca7/src/management/model-router-panel.ts#L5066-L5294)) for embedding Models activation + Routing settings while keeping chat menus separate.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: contracts updated here (PRD/architecture/acceptance/openrouter-compatibility are PR #1290/#1291-owned and deferred). No new ADR needed; owner decisions are recorded in this plan and contracts.

## TDD plan

- Round 3 covers completion and classification tasks before exact-ID or text grants, explicit audio and video generation versus input-only health controls, and a bounded test-only timer for the synthetic stalled request. Exercise bare and text-output task declarations through registry reload.

- Round 2 regressions cover cooldown edits with and without shared metadata, contradictory provider declarations through reload, input-only media, and full saved counts across cursors and searches. Preserve provider and credential cache boundaries and remove duplicate checks.

- First behavior-focused test or contract case and expected red result:
  - `test/model-modality-classification.test.ts` added explicit strict-gate and four `e26038` NVIDIA ID tests (positive controls, non-NVIDIA same-ID negative controls, provider exclusion override, broad-family negative controls); they failed against permissive unknown/opt-in behavior and `projectHealthModality`/`isModelChatEligible` before the implementation.
  - `test/model-health-policy.test.ts` reversed unknown default eligibility and manual opt-in expectations.
  - `test/self-service-models.test.ts` / `test/self-service-ranking.test.ts` reversed unknown activation/opt-in expectations and asserted legacy opt-in cannot bypass; `test/model-router-panel.test.ts` / `test/playground-panel.test.ts` reversed non-chat/unknown visibility and confirmation expectations.
  - `test/model-output-filters.test.ts`, `test/model-discovery-filters.test.ts`, `test/model-count.test.ts`, `test/user-model-discovery.test.ts`, SDK filter tests, and canonical catalog tests reversed unsupported output/modality expectations.
- Additional success, denial, failure, and edge cases:
  - Chat transport entry points continue to require provider/account/IAM; isolated embeddings tests (`test/embedding-vertical.test.ts`, `test/model-router-panel.test.ts:180-309`) remain passing.
  - Negative metadata is preserved and re-evaluated on load; `nvidia/cosmos-reason2-8b` under provider `nvidia` is chat while the same ID elsewhere is unknown; provider-declared chat:false or image output still excludes exact NVIDIA IDs.
  - Discovery cap/Show all and paged management hidden row behavior asserted; denied/no-contact, audit, stale revision/CAS, and cleanup disable/remove/unrank paths retained.
- Smallest implementation expected to make the tests pass:
  - Strict classifier/gate, provider evidence helper, discovery/write/router/registry gates, query filter restriction, shared published chat scope, active UI removal with embedding section untouched, contracts/plan.
- Refactoring and full-check commands:
  - `npx biome check` changed files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and one `npm run check`.

## Delivery

- Implementation steps:
  1. Branch `feat/option-a-chat-embedding-modalities` from `origin/main` `e8047ca704c7b32995401e908aaca5be18c0e074`.
  2. Implement strict gate/exact NVIDIA evidence, self-service/query/catalog/HTTP changes, active UI cleanup, contracts and this plan.
  3. Update targeted tests and add explicit NVIDIA/strict-gate coverage; run targeted suites and full validation.
  4. Commit with required DCO/Assisted-by trailers, push non-force, open draft PR to `main`; document exact deferred edits above.
- Risks and rollback or recovery:
  - Legacy unknown/non-chat rows become hidden from primary chat surfaces and execution; cleanup still allows disable/remove and router unrank/remove. Rollback is source revert only (no migration/DDL/JSONB key change). Deferred public list filter and dashboard edits are isolated and documented for follow-up after #1290/#1291 merge.
- Verification evidence to include in the pull request:
  - Red/green targeted runs, explicit e26038 positive/negative tests, strict-gate/opt-in/query/UI reversals, full check results, changed file list/count, and exact deferred file/line list above.
