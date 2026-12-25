# Separate LLM, image, video, and other model modalities (Phase 1)

## Issue and problem

- Issue: `THE-241` ([Linear THE-241](https://linear.app/theorvane/issue/THE-241/separate-llm-image-video-and-other-model-modalities-in-iamrouter)); baseline `9bb292d9614b3f52045efc478bb565c3812319e0` (main after PR #1231).
- Problem and affected users: Provider catalogs mix text/chat LLMs with image generation, video generation, audio (speech/transcription), embeddings, rerank, moderation/decision, and unclassified models. Today, `parseModelCatalog` reduces all provider capability metadata to a single `chat?: false` flag, silently defaults unrecognized IDs to chat, drops rich architecture fields, and lets non-chat models be enabled in Models, added to chat routers in Routing, exposed in Playground, and dispatched to `/v1/chat/completions` or `:generateContent` where they fail upstream after incurring liability and quota accounting.
- Current behavior and evidence:
  - `src/providers/model-catalog-response.ts` keeps only `{ id, chat?: false }` and uses a narrow `NON_CHAT_NAME` regex fallback that defaults unrecognized IDs to chat and misclassifies dual-output image models (`output_modalities: ["image", "text"]`) as chat.
  - `src/gateway/self-service-models.ts` performs no modality validation in `writeModel`, `activate`, or `saveRouters`, and `self-service-runtime.ts` dispatches any enabled registered model to chat endpoints.
  - `src/management/model-router-panel.ts` hardcodes `chat: true` for all saved rows in `rowsOf()`, exposes a single `includeOther` checkbox that allows turning non-chat rows on, and offers all enabled models in Routing's candidate picker.
  - `src/management/playground-panel.ts` offers every enabled model/router in `/management/v1/models` without modality filtering.

## Scope and expected behavior

- In scope (Phase 1):
  - Pure modality taxonomy and classification (`chat`, `image`, `video`, `audio` with optional `subModality: 'speech' | 'transcription'`, `embeddings`, `rerank`, `moderation` with optional `subModality: 'decision'`, and explicit `unknown`) following OpenRouter's modality and invocation-endpoint separation.
  - Additive discovery metadata (`modality`, `subModality?`, `inputModalities?`, `outputModalities?`, `supportedEndpoints`, `classificationSource`) while retaining `chat?: false`.
  - Zero-migration, rollback-safe read-time classification projection for `GET /management/v1/registered-models` (with optional `?modality=` filter at 8,192 scale) backed by an optional shared SQL metadata table (`contracts/sql/self-service-model-metadata.sql`, outside `migrations/001..021`, probed via `to_regclass`) plus bounded in-memory cache and deterministic fallback when absent.
  - Closed-set allow-list sanitization for `inputModalities` and `outputModalities` so arbitrary upstream strings, credentials, and control characters are never echoed or stored.
  - Server guards: chat-only auto-sync in `synchronizeModels()`, unconditional 400 `model_modality_unsupported` ONLY for provider-declared non-chat models (`classificationSource === 'provider' && modality !== 'chat'`) on writes, new router candidates, and chat runtime execution, while treating `unknown` and heuristic-only non-chat models safely on upgrade (pre-existing enabled rows remain callable on `/v1/chat/completions`, settings edits on already-enabled rows work without extra flags, and creating/activating/enabling strictly requires `allowUnclassified === true` with audit recording `model:unclassified:<action>`).
  - Observable optional-table degradation: when `self_service_model_metadata` is absent, missing expected columns, lacks required grants, or is blocked by RLS, discovery and live traffic degrade to local heuristics instead of returning 503, emit one deduplicated structured warning log (`self_service_model_metadata_unavailable`), and expose `sharedMetadata` on `GET /management/v1/registered-models` so Models displays an explicit EN/KO warning notice that console and public gateway classifications can differ until the optional table is applied.
  - Accurate `/api/v1/models?output_modalities=text` and `/api/v1/models/count` matching for classified self-service chat models without fabricating unattested pricing or moderation metadata.
  - UI separation across both consoles (React workspace and serialized built-in console): modality tabs with counts on Models, read-only status for non-chat rows (while keeping disable/remove for pre-existing saved rows), explicit inline confirmation flow for turning on `Unclassified` models, accurate bulk-enable modality skip reporting, chat + explicitly enabled `Unclassified` picker plus `"Skipped: not a chat model"` warning chips in Routing, and non-chat exclusion in Playground (English and Korean).
- Out of scope (deferred to later phases):
  - Live execution endpoints for `/v1/images/*`, `/v1/videos/*`, `/v1/embeddings`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/rerank`, `/v1/moderations`, or `/v1/responses`.
  - Database schema migrations (`migrations/022_*.sql`) or mutations to stored `self_service_registered_models.definition` / `self_service_router_configuration.routers` JSONB schemas.
  - Production deployment, LXC 125 changes, or live provider calls.
- Permission, secret, usage, and audit effects:
  - Existing IAM (`routing:ReadConfiguration`, `routing:WriteConfiguration`, `routing:PublishConfiguration`, `llm:InvokeModel`, `llm:UseProvider`), Default Deny, CSRF, secret custody, and durable audit controls remain unchanged.
  - Non-chat and `unknown` models are refused before secret decryption, liability insertion, or upstream contact; IAM checks still run before returning `model_modality_unsupported` on inference so unauthorized principals receive 403 `forbidden` rather than model-modality leakage.

## Design

- Proposed flow and affected components:
  - `src/providers/model-modality.ts`: pure modality taxonomy, provider-field extractors (OpenRouter/OpenAI-compat `architecture`, `modalities`, `type`, `kind`, `capabilities`, `pipeline_tag`, `supported_endpoint_types`; Google `supportedGenerationMethods`; Cloudflare `task.name`), dual-output `image`/`video` precedence, positive LLM and negative non-chat heuristics protecting multimodal-input LLMs (such as `gpt-4o-audio-preview` and vision-chat LLMs), and explicit `unknown` fallback.
  - `src/providers/model-catalog-response.ts`: enrich `CatalogEntry` with additive classification fields while preserving `chat?: false`.
  - `src/gateway/self-service-models.ts`: keep `RegisteredModel` (stored JSONB) strictly separate from `ProjectedRegisteredModel` (API response DTO), maintain a bounded in-memory observed-classification map populated on discovery, add `?modality=` filtering in `listModelPage()`, enforce `model_modality_unsupported` guards in `writeModel()`/`activate()`/`saveRouters()`, and keep `synchronizeModels()` chat-only.
  - `src/gateway/self-service-runtime.ts`, `src/gateway/chat-handler.ts`, `src/gateway/client-errors.ts`: record discovery classifications, exclude non-chat/`unknown` models from `/v1/models` and chat candidate planning, surface `400 model_modality_unsupported` on direct or all-non-chat router chat calls after IAM authorization, and expose internal output-modality metadata on `PublishedModel` so `/api/v1/models?output_modalities=text` and `/api/v1/models/count` include classified self-service chat models.
  - `src/gateway/builtin-management-http.ts`: project registered models on unpaged and paged `GET /management/v1/registered-models`.
  - `src/management/model-router-panel.ts`, `src/management/model-router-panel-css.ts`, `src/management/playground-panel.ts`, `src/management/i18n/{en,ko}.ts`: modality tabs/filters, badges, read-only non-chat rows, preserved saved-row classification, Routing chat-only picker and non-chat skip chips, and Playground chat-only target picker. All runtime helpers inside `mountModelRouterPanel` and `mountPlaygroundPanel` remain self-contained for `.toString()` serialization.
- Alternatives considered and reason for the choice:
  - Adding `migrations/022_*.sql` or new fields inside `definition`/`routers` JSONB was rejected because `9bb292d9` enforces `assertMatchingHistory` (`history.length === 21`) and `z.strictObject` on stored JSONB rows; zero-migration read-time projection preserves 100% rollback compatibility to `9bb292d9`.
  - Treating all providers without structured `architecture` metadata as `unknown` was rejected because most OpenAI-compatible providers (Groq, Cerebras, NVIDIA NIM, Ollama, Custom) return bare `{ id }` rows; Option 1A (provider-declared fields -> dual-output rule -> positive LLM & negative non-chat heuristics -> explicit `unknown`) balances safety and usability.
- Open decisions and dependencies:
  - Live non-chat invocation endpoints (`/v1/images/*`, `/v1/videos/*`, `/v1/audio/*`, `/v1/embeddings`, `/v1/rerank`, `/v1/moderations`, `/v1/responses`) remain separate future phases.

## TDD plan

- Red phase:
  1. Write `test/model-modality-classification.test.ts` covering OpenRouter, Google, Cloudflare, NVIDIA, OpenAI, SiliconFlow, dual-output (`["image", "text"]`, `["video", "text"]`), multimodal-input LLMs (`gpt-4o-audio-preview`, vision LLMs), negative non-chat IDs (`sora-2`, `kling-v2`, `wan-2.1`, `runway-gen4`, `luma-*`, `midjourney`, `ideogram`, `recraft`, `suno`, `kokoro`, `eleven_*`, `voyage-3`, `nomic-text-v1.5`, `jina-v3`, `llama-guard-3`, `shieldgemma`, `gpt-realtime`), and unrecognized `unknown` IDs; verify red failure.
  2. Add server guard tests in `test/self-service-models.test.ts`, UI separation tests in `test/model-router-panel.test.ts`, and Playground filtering tests in `test/playground-panel.test.ts`; verify red failure.
- Green & refactor phase:
  - Implement pure classifier, server guards/projections, and UI separation; update existing synthetic fixture IDs where needed to satisfy the explicit-`unknown` contract without weakening assertions.
  - Run `npm run format` and `npm run check` (`typecheck`, `lint`, full `npm test`, `python3 scripts/check.py`, `npm run compatibility:check`).

## Delivery

- Implementation steps:
  1. Add `src/providers/model-modality.ts` and update `src/providers/model-catalog-response.ts`.
  2. Update `src/gateway/client-errors.ts`, `src/gateway/chat-handler.ts`, `src/gateway/self-service-models.ts`, `src/gateway/self-service-runtime.ts`, and `src/gateway/builtin-management-http.ts`.
  3. Update `src/management/model-router-panel.ts`, `src/management/model-router-panel-css.ts`, `src/management/playground-panel.ts`, and `src/management/i18n/{en,ko}.ts`.
  4. Update `contracts/self-service-models.md` and `docs/openrouter-compatibility.md`.
  5. Verify full `npm run check`, commit with authorized trailers, push `feat/the-241-modality-separation`, and open PR against `main`.
- Risks and rollback or recovery:
  - Rollback to `9bb292d9` is 100% non-destructive: zero new SQL migrations (`001..021` untouched, `installedMigrationDigest` unchanged), zero new keys written to `self_service_registered_models.definition` or `self_service_router_configuration.routers` JSONB, `chat?: false` retained on `discover-models`, the optional `self_service_model_metadata` table is ignored by `9bb292d9`, and matching server + browser assets roll back cleanly without data loss.
  - Rollout notes: open browser pages loaded from `9bb292d9` send projected fields back on activate or settings save until reloaded (reload open tabs after deployment). A new browser page against the `9bb292d9` server works for standard chat models, but confirming an unclassified/heuristic model returns 400 because the `9bb292d9` schema rejects `allowUnclassified`. Installing optional `contracts/sql/self-service-model-metadata.sql` (and least-privilege grants) shares provider-declared classifications across console and public gateway instances; without it, console and public gateway can classify provider-declared models differently, a deduplicated warning is logged, and Models displays a clear notice.
- Verification evidence to include in the pull request:
  - Baseline SHA `9bb292d9614b3f52045efc478bb565c3812319e0`, red/green test runs, full `npm run check` counts, live vs separated modality table, and rollback checklist.
