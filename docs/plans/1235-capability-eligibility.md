# Capability, activation and routing eligibility

## Issue and problem

- Issue: #1235; [THE-244](https://linear.app/theorvane/issue/THE-244/separate-iamrouter-capability-activation-and-routing-eligibility).
- References: THE-242 audit comment 855472a5 and FreeLLMAPI cd65d6485788dfc7828f06c1147cdea207b28322. Its modality tabs and separate execution pipelines are source evidence, not IAMRouter runtime capability.
- Verified upstream main is b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. This independent branch does not include or require PR #1234; its optional-metadata recovery remains separately reviewable.
- Existing classification and supportedEndpoints fields can be mistaken for saved activation or actual route eligibility, especially for enabled unknown/heuristic models and pre-existing enabled provider non-chat rows.

## Scope and expected behavior

- Keep provider-declared inputs/outputs and classification provenance distinct from implemented live endpoint compatibility, saved activation and model-level routing eligibility.
- Add read-only execution eligibility to registered-model projections: liveEndpoint (chat or null), canActivate, requiresConfirmation and routingEligibility (eligible/model_disabled/unsupported_modality). This is model-level eligibility, not IAM/account/health/reservation authority.
- Models shows source/capability, local endpoint and saved activation separately. Routing selects enabled chat-compatible models and retains explicit skip reasons; Playground uses the same projection plus account/IAM callable results. Both consoles support EN/KO and desktop/mobile.
- Activation remains only in Models; routing controls remain only in Routing. No import menu, non-chat execution, embeddings execution, production/LXC access, merge or deployment.
- Preserve strict confirmation, provider non-chat denial and pre-existing enabled unknown/heuristic chat compatibility. Classification/refresh alone changes neither activation nor router membership.

## Design

- Central pure execution-eligibility derivation in model-modality.ts; registered-model DTO projection adds execution without changing strict stored definitions or router JSON. Reuse it in runtime admission/catalog selection while retaining existing account and IAM checks.
- UI consumes validated optional execution projections and preserves Phase 1 behavior with old servers. All serialized mount helpers remain self-contained. Existing whitelist-based write serialization excludes read-only fields.
- Existing classification metadata remains closed-set sanitized; supportedEndpoints is legacy classification metadata, not proof of live provider success. Explicit liveEndpoint describes local compatible execution only.
- Freshness/expiry, disappeared-row deletion, account-recreation races and cross-role metadata visibility remain unresolved policies and keep current behavior. No TTL, implicit enablement, new persistence or invented provider freshness guarantee.
- Update CONTEXT.md terms, PRD, architecture, acceptance, self-service contract and OpenRouter compatibility notes. No costly irreversible decision requiring an ADR.
- THE-245 dependency: extend the endpoint-aware capability/eligibility contract before enabling embeddings, with separate compatible-family/dimension, storage/old-reader, IAM, reservation, audit and usage decisions. Chat-only types in this PR deliberately cannot advertise embeddings execution.

## TDD plan

- First regression: provider-declared image, declared chat, unknown and heuristic non-chat rows must project distinct endpoint/activation/routing state while retaining saved enabled state and identical stored JSON.
- Cover source/I/O display, old-server fallback and malformed DTOs; disabled model exclusion, provider non-chat denial, unknown confirmation and API/catalog/Playground consistency. Test serialized and imported mounts, success/denial/failure and refresh without implicit activation/router mutation.
- Verify actual browser Models, Routing and Playground in both consoles at desktop/mobile EN/KO, including keyboard actions and API payloads.
- Run focused red/green, npm run check and native PostgreSQL cases; record exact head and CI.

## Delivery

- Issue and plan, failing tests, smallest projection and UI changes, native/API consistency tests, real-browser receipts, full checks, isolated rollback and standalone PR.
- Synthetic preservation fixture: 3357 saved / 2218 enabled / 34 accounts and every ordered candidate in router/custom-1 must be accepted/read/edited/resaved by exact b7dbba81 without new JSON keys or migrations.
- Older 755c53a6 is not a valid rollback for this router. No live export/count verification is implied.
- Report independent PR/head, red/green, full/CI and rollback evidence, remaining gaps and the THE-245 contract dependency; request independent review through PM without approval/merge/deploy.
