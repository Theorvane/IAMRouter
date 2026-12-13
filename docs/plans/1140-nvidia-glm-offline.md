# Offline NVIDIA GLM reconciliation

## Issue and problem

- Issue: #1140.
- Infra347 e15113 records selected `z-ai/glm-5.3-flash`, but account, region, actual served model and approval remain unknown. Main 4bcd1c8 and merged PR1056 only supply a Nemotron single-function codec; fixed-origin administrator support does not admit NVIDIA.

## Scope and expected behavior

- Add a pure bounded nonstream text request preview for the exact documented GLM API model and fixed NVIDIA origin. Preserve optional documented sampling controls without adding defaults.
- No transport, response parser, streaming, tools, images, reasoning controls, credentials, registry, grants, runtime bridge or activation. Existing safety holds remain.
- No IAM, usage, secret or audit changes: preview grants no authority.

## Design

- Separate versioned offline preview, following the existing inactive Gemini proposal pattern; do not widen the source-pinned PR1056 profile.
- NVIDIA build/API reference establish basic text request fields; model-card capability labels alone do not establish tool, image or reasoning wire semantics. Model-card Global geography does not resolve actual region.
- Reuse hash-verified external item1394 proposal tests separately. Its destination contains no provider account or served-model attestation; report that limitation without adding a production gate.
- Contract: contracts/nvidia-glm-offline.md; PRD, architecture, acceptance and OpenRouter compatibility receive explicit offline limits.
- Open dependencies: exact account/region/effective-model evidence, source authority, operational approval and held runtime prerequisites remain unresolved.

## TDD plan

- First test imports the absent preview and expects an exact dotted model/fixed-origin text projection; expected red is missing module.
- Cover model aliases, routing overrides, unsupported modes, byte/message/token bounds, accessors, sampling boundaries and immutable output.
- Smallest implementation: bounded JSON snapshot plus closed schema and pure immutable projection.
- Separate proposal cases cover unknown region/model, stale original time and source mismatch; document that absent account cannot be represented and that matching model labels do not attest actual service.
- Run focused Node tests, Biome, strict typecheck and npm run check.

## Delivery

- Record exact documentation URLs/retrieval date, scope mapping and evidence limits in the contract.
- Provide red/green evidence, external proposal hashes/results, full checks and remaining risks in the PR.
- Revert the isolated preview to roll back; no live state changes exist.
