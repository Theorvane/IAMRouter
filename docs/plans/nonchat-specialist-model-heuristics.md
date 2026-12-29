# Exclude specialist non-chat model IDs from default chat routing

## Issue and problem

- Issue: no GitHub issue was supplied for this dispatched fix; baseline `99d0e655ece0a3477b6e119d82255dadb6564e64`.
- Problem and affected users: Live LXC 125 inventory showed specialist NVIDIA and Perplexity models passing static chat classification and occupying `router/custom-1` priorities 4..17, causing avoidable chat attempts against non-chat upstreams.
- Current behavior and evidence: `nvidia/nvclip`, `nvidia/ising-calibration-1.5-31b`, and `perplexity-ai/pplx-decider-v1.3` classified as `unknown` (default chat-eligible); `nvidia/riva-translate-4b-instruct-v2`, `nvidia/llama-3.1-nemoguard-8b-topic-control`, `nvidia/llama-3.1-nemotron-safety-guard-8b-v3`, and `nvidia/nemotron-3.5-decision-8b` classified as heuristic `chat`.

## Scope and expected behavior

- In scope:
  - Extend existing deterministic ID heuristics so `nvclip` classifies as embeddings, `nemoguard`/`safety-guard` as moderation, `decision`/`decider` as moderation with `decision` sub-modality, and `riva-translate`/`ising-calibration` as specialized `other` in the health taxonomy.
  - Preserve all seven entries in discovery/catalog output, exclude them from default chat eligibility, and retain explicit audited `chatOptIn` override because classifications remain heuristic.
  - Add focused regression tests for all seven exact IDs and positive controls for ordinary chat models plus conservative `unknown` handling of `nvidia/cosmos-reason2-8b`.
- Out of scope:
  - Provider-specific API execution, bulk model deletion, saved router mutation, provider-declared metadata precedence changes, or changes to open PR #1282 files.
- User-visible behavior and API or data contract: Discovery still returns every model with modality metadata and `chat: false`; default chat routers and Jev candidate resolution skip these heuristic non-chat models; explicit audited opt-in remains available.
- Permission, secret, usage, and audit effects: No IAM, secret custody, limits, usage accounting, or audit schemas change.

## Design

- Proposed flow and affected components:
  - `src/providers/model-modality.ts`: add `nvclip` to embedding IDs, add `nemoguard`/`safety-guard` to moderation IDs, and add heuristic `decision`/`decider` classification as moderation with `decision` sub-modality.
  - `src/routing/model-health-policy.ts`: add `nemoguard`, `safety-guard`, `decision`, `decider`, `riva-translate`, and `ising-calibration` to specialized `other` IDs and `nvclip` to embedding IDs.
  - Specialized translation/calibration IDs continue through the existing specialized-`other` projection (`unknown` legacy modality plus `heuristic` source, resolved to `other` health modality) so they are non-chat eligible by default but visible and opt-in capable.
- Alternatives considered and reason for the choice:
  - Broad `translate`, `guard`, or `clip` patterns and blocking unknown general reasoning models would risk false positives; narrow token-boundary families match the observed specialists and keep controls such as `gpt-oss-safeguard-20b` and `cosmos-reason2-8b` unchanged.
- Open decisions and dependencies: None for these heuristic labels; live provider behavior remains unverified.

## TDD plan

- First behavior-focused test or contract case and expected red result: Added regression tests in `test/model-health-policy.test.ts` and `test/model-modality-classification.test.ts`; both failed first on `nvidia/nvclip` returning `unknown` instead of `embeddings`.
- Additional success, denial, failure, and edge cases: All seven IDs asserted visible in `parseModelCatalog`, non-chat by default, opt-in capable, and negative controls cover ordinary chat models plus conservative `cosmos-reason2-8b`.
- Smallest implementation expected to make the tests pass: Extend existing regex sets and add one decision/sub-modality branch to the existing non-chat classifier.
- Refactoring and full-check commands: Targeted Node tests, Biome check, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `git diff --check`.

## Round 1 review follow-up

- Review finding (P2): Base-version `self_service_model_metadata` rows still won over updated ID heuristics on read, so Riva Translate, NeMoGuard, Nemotron Safety Guard, and Nemotron Decision (stored heuristic chat) plus NVCLIP, ising-calibration, and pplx-decider (stored unknown) still appeared in published chat and the stubbed Jev shortlist before rediscovery.
- Fix: `loadClassifications` re-evaluates stored non-provider rows with the current ID classifier while preserving authoritative `classificationSource === 'provider'` rows and explicit audited `chatOptIn`. `projectHealthModality` also rechecks non-provider chat projections and recovers every fine non-chat modality from unknown projections, including `nvclip` embeddings.
- Regression coverage: New `test/nonchat-stale-metadata.test.ts` seeds all seven base-version rows, asserts default published-chat and Jev-shortlist exclusion, verifies audited opt-in and provider metadata evidence, and keeps real chat controls eligible. Initial red failed on projected `nvclip` modality `unknown` instead of `embeddings`; green passed both tests.

## Delivery

- Implementation steps: Update both pure classifier modules, re-evaluate stale stored metadata on read, add regression tests, document the contract examples, push branch `fix/exclude-nonchat-guard-models`, and update PR #1283.
- Risks and rollback or recovery: Heuristic classifications affect only IDs matching the added families; revert the commit to restore prior behavior without data migration. Existing saved models and explicit opt-in flags are untouched.
- Verification evidence to include in the pull request: Red/green test runs, targeted discovery/modality/health/self-service metadata checks, lint/type/planning/compatibility results, and confirmation of zero overlap with PR #1282.
