# Model capability, activation and execution eligibility (#1235 / THE-244)

`modality`, `subModality`, `inputModalities`, `outputModalities` and `classificationSource` describe a sanitized classification observation. Only `classificationSource: provider` is provider-declared capability; `heuristic` and `unknown` are not provider attestations. Input image/audio support does not establish image/audio output or a non-chat endpoint. Existing `supportedEndpoints` is legacy classification metadata, not activation, route membership, provider health or execution authority.

Explicit chat denials, generation flags, non-chat tasks and non-chat-only endpoints take precedence over text output and positive ID evidence. An unrecognized output blocks chat without retaining the raw label. Declared image, audio or video inputs with text-only output remain chat-compatible when the matching capability indicates media support without generation. Cooldown edits preserve these observations. A change in account provider or credential identity invalidates the local observation.

Paged management responses report all saved rows in `inventoryCount`, including hidden rows, independent of cursor and search. Visible counts remain scoped to the menu.

Provider I/O metadata does not certify that every advertised request codec or feature is implemented on the locally compatible endpoint.

Registered-model read DTOs add `execution`, never stored in definition/router JSON:

| Field | Meaning |
| --- | --- |
| `liveEndpoint` | `/v1/chat/completions` only for positively classified chat models passing the strict chat gate; `null` for all non-chat/unknown rows. Both existing chat API base aliases remain supported. This does not certify upstream success. |
| `canActivate` | True only for positively classified chat models, subject to account/final-provider checks. |
| `requiresConfirmation` | Always `false`: there is no `allowUnclassified` or `chatOptIn` confirmation bypass. |
| `routingEligibility` | Model-level `eligible` (strictly chat and enabled), `model_disabled` (strictly chat and disabled), or `unsupported_modality` (every non-chat/unknown row, even pre-existing enabled legacy rows); account, final-provider binding, IAM, health, limits, reservations and mandatory audit remain independent checks. |

| Classification | Saved enabled | Live endpoint | Can activate / confirmation | Routing |
| --- | --- | --- | --- | --- |
| Positive chat (provider or compatible heuristic) | false | Chat completions | true / false | model_disabled |
| Positive chat (provider or compatible heuristic) | true | Chat completions | true / false | eligible |
| Any provider/heuristic non-chat or `unknown` (including a pre-existing enabled legacy row) | either | null | false / false | unsupported_modality |

The strict chat gate requires positive `chat` modality, a compatible fine health label, no contrary non-text output evidence, and ignores legacy `chatOptIn`. Writes, activation, set-enabled, settings edits on enabled rows, probes, registry, chat routers, and published chat all refuse non-chat/unknown models; cleanup disable/remove and legacy router unrank remain available. Exact provider+ID chat evidence exists only for `nvidia` plus the four owner-approved IDs and never overrides a provider exclusion or negative classifier. Activation remains the original `enabled` setting; classification refresh never changes it or router membership. The isolated embedding binding DTO and `/v1/embeddings` path remain unchanged for PR 2.

Models shows only supported active modalities (`chat` and isolated `embeddings`) in tabs/filters/badges; unsupported modalities and `unknown`/`unclassified` are removed from menus, tabs, filters, badges, discovery, and catalog options while legacy negative rows remain out of primary paged menu surfaces and available only for authorized cleanup (unrank/disable/remove). Its summary counts activated and chat-compatible rows. Routing alone edits router membership, order and selection; it removes generic non-chat purposes and `Show unclassified / other`, offers strict chat candidates, and preserves hidden legacy references under CAS review/removal. Playground alone offers callable enabled chat targets after model/account and current IAM catalog filtering; it labels the local chat API without an unclassified marker. Neither Routing nor Playground offers model activation. Both consoles provide EN/KO copy and responsive layouts; no FreeLLMAPI import menu is introduced.

The existing stored `capabilities` text/tools array is an operator request allowance, not provider-declared feature evidence. Model settings label its checkbox “Allow tool requests” and explain that provider support is separate; enabling it changes neither classification nor endpoint availability.

Clients accept absent execution projections from older servers and keep Phase 1 guards. When present, the execution object must contain exactly the four defined fields and agree with classification/enabled state; unknown endpoints or contradictory values close the UI read rather than offering stale targets. Writes use the existing definition whitelist and exclude all read-time fields. Stored definitions/routers and migrations 001–021 are unchanged, so exact b7dbba81 readers remain compatible with existing configuration. New assets/server should be deployed together; this does not promise old clients can execute future non-chat endpoints.

Freshness/expiry is not decided here. Existing provider observations, timestamp ordering, bounded cache eviction, missing-table fallback, add-only discovery, disappeared saved rows, account cleanup/recreation behavior and console/gateway role differences remain as in Phase 1. No observation timestamp is presented as a freshness guarantee, and classification alone grants no invocation authority. PR #1234 separately addresses optional SQL failures; this independent main-based change neither includes nor requires that implementation.

THE-245 extends the shared execution field type with `/v1/embeddings` only for its separate embedding binding DTO and explicit embedding eligibility derivation. Existing chat projections and their client validation remain chat-only; provider-declared embedding rows in the chat namespace remain unsupported. The [opt-in embedding contract](opt-in-embeddings.md) defines fixed provider/model admission, family/dimensions, separate storage/old-reader exclusion, Routing-only membership, IAM, quotas/reservations, custody, attempt audit, usage and no replay after possible contact. Non-chat UI availability alone is never endpoint enablement.

Evidence references: [THE-242 audit](https://linear.app/theorvane/issue/THE-242/audit-iamrouter-modality-separation-against-freellmapi#comment-855472a5), FreeLLMAPI [cd65d648 modality tabs](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/client/src/components/models-tabs.tsx) and [discovery](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/server/src/services/model-discovery.ts). These are historical source references, not live parity certification. See [plan](../docs/plans/1235-capability-eligibility.md).
