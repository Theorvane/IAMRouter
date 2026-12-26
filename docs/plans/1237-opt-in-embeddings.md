# Default-disabled embeddings vertical (#1237 / THE-245)

## Issue and problem

- Issue: #1237, THE-245, item 1757 owner decision e21120.
- Initial main was b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. The verified integration baseline is main 97b983a48280caab13349bddc6f5cc97c7460cbe and dependency THE-244 PR #1236 at fce10d1a4e13eb42476ca83e1a222804f36f84d4. Phase 1 classifies embeddings but does not execute them.
- FreeLLMAPI cd65d648 server/src/services/embeddings.ts:493–575 demonstrates family-bounded fallback and dimension validation; its execution authority is not reused.

## Scope and expected behavior

- Default-disabled POST /v1/embeddings, one fixed provider: registered OpenAI accounts at https://api.openai.com/v1/embeddings, exact text-embedding-3-small, 1536 dimensions, float vectors only.
- A separate non-chat configuration store preserves all existing chat definitions/router JSON and excludes embeddings from old readers and chat catalogs.
- Models alone activates embedding bindings; Routing alone changes ordered candidates and bounded attempts/time/liability settings. No import menu and no image/video/audio.
- Authentication, model/transport/provider IAM and current identity checks precede admission, DNS, secrets and contact. Mandatory durable reservations, per-attempt liability, usage and audit; bodies/vectors are never stored in operational records.
- Compatible fallback is only between bindings of that exact model/dimension, and only before possible upstream contact. Missing usage is explicit; no estimate becomes billed cost.

## Design

- Add strict embedding request/response codec reusing existing bounded JSON and pinned-network guards; bounded strings only, no token arrays, streaming, base64 or arbitrary URLs.
- Separate optional SQL contract outside migrations 001–021, a strict configuration service and opt-in runtime composition.
- Extend THE-244 eligibility with an explicit embedding-specific derivation; do not broaden existing chat derivation.
- Draft PR stacks on feat/1235-capability-eligibility and must not merge until #1236 merges and checks/review rerun on the actual main-targeting head. Metadata PR #1234 is inherited through current main, not a separate feature prerequisite or duplicated patch.
- Update PRD, architecture, acceptance, endpoint contract and OpenRouter compatibility. Freshness policy and other providers remain unresolved/out of scope.

## TDD plan

- First failing test: default-off public embeddings request returns 404 without authentication, persistence, secret or transport calls; opted-in synthetic authenticated request validates exact dimensions and provider vectors.
- Cover IAM denial, invalid inputs/options, configuration isolation, incompatible candidates, precontact fallback, timeout/cancellation, malformed/partial response, missing usage, accounting/audit failure and old-client fields.
- Run focused red/green, native PostgreSQL public-boundary tests and existing exact-baseline large-configuration rollback test; then npm run check.

## Delivery

- Implement codec, separate store, durable runtime, public composition and console boundaries incrementally with meaningful failing tests first.
- Record exact red/green and rollback evidence, dependency, local/CI results and remaining limitations in draft PR.
- Preserve synthetic 3357 saved / 2218 enabled / 34 accounts / all 2218 ordered router/custom-1 candidates. b7dbba81 compatibility is required; 755c53a6 is already incompatible above 1024 candidates.
- No production/LXC 125, provider calls, approval, merge or deployment.

## Independent review 6512107461 follow-up

- P2: enforce an invocation deadline from entry, including bounded authority/SQL waits, and fence every late continuation before custody/contact. Use transaction-local PostgreSQL statement/lock timeouts without weakening authoritative rollback. Bound response waits separately from a one-second durable cleanup allowance; timed-out or uncertain commits retain existing recovery semantics and never acknowledge success. Test delayed final-account, configuration, reservation/admission and usage/finalization work through the native authenticated gateway, including cancellation and no later provider contact.
- P3: enforce 128 as a new-binding creation limit atomically on the server. Existing larger inventories remain readable and editable, including disabled bindings; Models paginates their controls and Routing remains available. Test persisted 129-row legacy state, authenticated updates/routing, and rejection of a new binding before persistence.
- THE-244 squash-merged into verified main b1d389c2d90301cede99d1e6b853fa2ad28c00de. Transplant only THE-245 commits onto that main, retarget the draft, and rerun checks and independent review on the final head.
