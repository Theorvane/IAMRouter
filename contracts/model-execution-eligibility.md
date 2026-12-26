# Model capability, activation and execution eligibility (#1235 / THE-244)

`modality`, `subModality`, `inputModalities`, `outputModalities` and `classificationSource` describe a sanitized classification observation. Only `classificationSource: provider` is provider-declared capability; `heuristic` and `unknown` are not provider attestations. Input image/audio support does not establish image/audio output or a non-chat endpoint. Existing `supportedEndpoints` is legacy classification metadata, not activation, route membership, provider health or execution authority.

Provider I/O metadata does not certify that every advertised request codec or feature is implemented on the locally compatible endpoint.

Registered-model read DTOs add `execution`, never stored in definition/router JSON:

| Field | Meaning |
| --- | --- |
| `liveEndpoint` | Canonical locally compatible endpoint, `/v1/chat/completions`, or `null` for unsupported provider-declared modality. Both existing chat API base aliases remain supported. This does not certify upstream success. |
| `canActivate` | Whether the existing model-modality rules permit enabling, subject to account/final-provider checks and explicit confirmation. |
| `requiresConfirmation` | Whether a future enabling transition requires strict `allowUnclassified: true`; this is not a record of past confirmation and does not retroactively disable legacy rows. |
| `routingEligibility` | Model-level `eligible`, `model_disabled`, or `unsupported_modality`; account, final-provider binding, IAM, health, limits, reservations and mandatory audit remain independent checks. |

| Classification | Saved enabled | Live endpoint | Can activate / confirmation | Routing |
| --- | --- | --- | --- | --- |
| Provider chat | false | Chat completions | true / false | model_disabled |
| Provider chat | true | Chat completions | true / false | eligible |
| Provider non-chat (including a pre-existing enabled row) | either | null | false / false | unsupported_modality |
| Unknown or heuristic non-chat | false | Chat completions compatibility | true / true | model_disabled |
| Unknown or heuristic non-chat | true | Chat completions compatibility | true / true | eligible |

Heuristic chat retains existing chat behavior without extra confirmation. Provider non-chat cannot be overridden with `allowUnclassified`. A live endpoint value on unknown/heuristic rows is local compatibility under Phase 1 rules, not a provider declaration. Activation remains the original `enabled` setting; classification refresh never changes it or router membership.

Models shows provider-declared/inferred/unclassified capability, sanitized input/output modalities, local live API, saved activation and model-level routing state separately. Its summary counts all saved activated models independently of chat compatibility. Routing alone edits router membership, order and selection; it shows capability and local API for existing entries and explains skipped non-chat/disabled/unavailable entries. Playground alone offers callable enabled targets after model/account and current IAM catalog filtering. It labels the local chat API and retains the unclassified marker. Neither Routing nor Playground offers model activation. Both consoles provide EN/KO copy and responsive layouts; no FreeLLMAPI import menu is introduced.

The existing stored `capabilities` text/tools array is an operator request allowance, not provider-declared feature evidence. Model settings label its checkbox “Allow tool requests” and explain that provider support is separate; enabling it changes neither classification nor endpoint availability.

Clients accept absent execution projections from older servers and keep Phase 1 guards. When present, the execution object must contain exactly the four defined fields and agree with classification/enabled state; unknown endpoints or contradictory values close the UI read rather than offering stale targets. Writes use the existing definition whitelist and exclude all read-time fields. Stored definitions/routers and migrations 001–021 are unchanged, so exact b7dbba81 readers remain compatible with existing configuration. New assets/server should be deployed together; this does not promise old clients can execute future non-chat endpoints.

Freshness/expiry is not decided here. Existing provider observations, timestamp ordering, bounded cache eviction, missing-table fallback, add-only discovery, disappeared saved rows, account cleanup/recreation behavior and console/gateway role differences remain as in Phase 1. No observation timestamp is presented as a freshness guarantee, and classification alone grants no invocation authority. PR #1234 separately addresses optional SQL failures; this independent main-based change neither includes nor requires that implementation.

THE-245 extends the shared execution field type with `/v1/embeddings` only for its separate embedding binding DTO and explicit embedding eligibility derivation. Existing chat projections and their client validation remain chat-only; provider-declared embedding rows in the chat namespace remain unsupported. The [opt-in embedding contract](opt-in-embeddings.md) defines fixed provider/model admission, family/dimensions, separate storage/old-reader exclusion, Routing-only membership, IAM, quotas/reservations, custody, attempt audit, usage and no replay after possible contact. Non-chat UI availability alone is never endpoint enablement.

Evidence references: [THE-242 audit](https://linear.app/theorvane/issue/THE-242/audit-iamrouter-modality-separation-against-freellmapi#comment-855472a5), FreeLLMAPI [cd65d648 modality tabs](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/client/src/components/models-tabs.tsx) and [discovery](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/server/src/services/model-discovery.ts). These are historical source references, not live parity certification. See [plan](../docs/plans/1235-capability-eligibility.md).
