# Fix Ollama dual-envelope vision parsing and add reviewed vision allowlist (#1309 / THE-289)

## Issue and problem

- Issue: `#1309` (`THE-289` item 2017, owner references `e27034` and `e27081`; base `c65f2d030c11f3ad3644fedadd1e2f10453de729`).
- Problem and affected users: Ollama Cloud's `GET /v1/models` returns both `data` (OpenAI-shaped bare rows) and `models` (rich rows keyed by `slug`, including `input_modalities` and `supported_in_api`). The shared catalog parser selects the first array (`data`) and drops the rich metadata, so `gemma4:31b` loses provider-declared `["text", "image"]`. Google, NVIDIA, and Zhipu catalogs also lack a usable input-modality field, so image requests against their documented vision models fail closed even when the official model documentation attests image input.
- Current behavior and evidence: `parseModelCatalog` picks one array among `data`, `models`, and `result`; `model-modality.ts` classifies Google `generateContent` as chat with synthesized `inputs: ['text']` and has no reviewed vision source; `self-service-runtime.ts` requires fresh `classificationSource === "provider"` plus `inputModalities` containing `image` both before selection and before every attempt/send.

## Scope and expected behavior

- In scope:
  1. Merge matching rich `models` rows into `data` rows when a `/v1/models` envelope contains both arrays. Match exact `data.id` to rich `slug` or `id` only, with conflict-safe duplicate handling, no cross-model matching, and no prefix/regex model matching. Skip rich entries declaring `supported_in_api: false`. Preserve provider-declared sanitized `input_modalities` and classify input-only rich chat rows as provider chat with text output. Conflicting declarations fail closed (intersection/no image).
  2. Add a server-side immutable `Object.freeze` reviewed vision catalog in `src/providers/reviewed-vision-catalog.ts` keyed by exact normalized `(canonicalOrigin, basePath, upstreamModelId)`, with `source: "reviewed"`, official provider HTTPS `citationUrl`, `reviewedAt`, and `expiresAt` (entries expire 180 days after review; lookup fails closed at `now >= expiresAt`).
  3. Resolve effective vision support separately from stored classification: never rewrite stored metadata or label reviewed evidence as `classification_source = "provider"`. Provider positive evidence wins as provider. Provider explicit non-chat/non-image/text-only declarations block reviewed entries. The Google `/v1beta/models` synthesized text-only default is eligible for an exact-origin/exact-stored-basePath reviewed match only at the pinned Google origin and `/v1` stored base path; all other provider-source text-only declarations remain denials.
  4. Wire the reviewed lookup into both the pre-selection vision filter and every attempt/fallback recheck in `self-service-runtime.ts`, always reading fresh metadata and current `now()`.
- Out of scope:
  - Any database migration, change to `migrations/001..022`, billing/quota/reservation/usage behavior, `/management.js` bundle growth, or `openrouter` execution changes.
  - Guessing model capabilities from names, prefixes, or unverified preview names. Only entries with explicit official-provider documentation of image input are included.
- User-visible behavior and API or data contract:
  - Image requests continue to return the existing unsupported `400` when no candidate has positive provider vision or a live reviewed entry; a reviewed match only permits a candidate that is already chat-eligible and not explicitly denied.
  - Reviewed entries are server-side only and never appear in management browser bundles.
- Permission, secret, usage, and audit effects: unchanged authentication, IAM, admission, liability, usage, audit, and secret handling; the catalog stores documentation metadata only.

## Design

- Proposed flow and affected components:
  - `src/providers/model-catalog-response.ts`: join only Ollama dual envelopes by exact ID. Exclude duplicate, cross-keyed and disabled matches. Intersect input declarations, retain contrary outputs and read prices only from base rows. Single-envelope inputs cannot promote non-chat IDs.
  - `src/providers/model-modality.ts`: when a matched Ollama rich row declares only input modalities and no contrary output/capability/label evidence, classify it as provider chat with that input list and text output. Only confirmed Google generateContent omissions may use the synthesized default. Encode omission as `[]` in the existing input JSON array (previous writers emitted only nonempty lists or SQL NULL). Reject legacy text, NULL, malformed and explicit declarations for the exception.
  - `src/providers/reviewed-vision-catalog.ts`: frozen reviewed table plus exact normalized lookup and `resolveVisionSupport` helper returning `{ source: "provider" }` or `{ source: "reviewed", entry }`; enforces expiry, exact binding, Google synthesized-default distinction, and provider denial precedence.
  - `src/gateway/self-service-runtime.ts`: replace the provider-only boolean gate with the resolver using fresh classification, fresh account origin/dialect, registered model base path/ID, and `now()` at pre-selection, `beforeAttempt`, and send recheck.
- Alternatives considered and reason for the choice:
  - Relabeling reviewed entries as `provider` metadata was rejected because it would misstate provenance and could override future provider denials.
  - Persisting reviewed entries in the optional metadata table was rejected by the zero-migration constraint; an immutable server table with expiry keeps review provenance and rollback simple.
  - Broad prefix/model-name matching was rejected because it could send private images to text-only or non-chat models.
- Open decisions and dependencies:
  - Roster is intentionally conservative: includes only live-listed/officially documented image-input chat models whose official docs were reviewed on 2026-12-30; skipped models are listed in the PR for owner review. Google entries use the self-service stored base path `/v1` (the Google adapter maps to `/v1beta`); changing that stored base path does not match the immutable entry. Reviewed entries expire 2027-06-28 and require re-review.
  - Links: `contracts/self-service-models.md`, `docs/PRD.md`, `docs/acceptance.md`.

## Round 1 review

- Keep 19 exact entries (9 Google, 5 NVIDIA, 5 Zhipu) as listed in the [catalog](../../src/providers/reviewed-vision-catalog.ts). Pair the Gemma card with the [deployment guide](https://gemma.ai/deployment/gemini-api/). Use the [hosted NVIDIA example](https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b) for Super VL. Bare Ising remains unknown.
- Withhold pending exact hosted evidence `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-3.1-flash-lite-preview`, `gemini-3.5-flash`, `gemini-3.7-flash`, `gemini-flash-latest`, `gemini-flash-lite-latest`, `meta/llama-3.2-90b-vision-instruct`, `google/diffusiongemma-26b-a4b-it`, `glm-4.6v-flash`.
- Reproduce Google omission versus denial via discovery, storage and fallback, both orders of ambiguous joins, rich pricing/output conflicts, single-envelope non-chat regressions and the exact roster before implementing corrections.

## Round 2 review

- Test negative image capabilities through discovery and sending for Google, NVIDIA and Zhipu. A conflicting duplicate must store a denial regardless of row order, even when an earlier observation was positive.
- Only fresh upstream observations may persist classifications. Test a cached inventory synchronization after another runtime records a newer denial.
- Check rich Ollama exclusions with the existing classifier and intersect nested inputs. Verify the served Google fixture and the withheld ID separately.

## Round 3 review

- Keep disabled or ambiguous Ollama data IDs out of inventory and persist their exclusions alongside survivors using the existing observation-time guard. Test a positive observation followed by disabled, duplicate, cross-keyed or all-excluded refreshes, including refresh during fallback.
- Intersect both recognized modality arrow locations on each side of the Ollama join with array declarations. Test text-only arrows against rich image inputs.

## Round 4 review

- Start with a stored positive. Reject affected image attempts after failed exclusion writes and during backoff, including from a separate reader. Preserve text traffic and unrelated evidence. Restore image permission only with a newer persisted observation.
- During write failure the additional denial guard is shared by services in the same process using the same wrapping-key path. Separate processes and restarts cannot see a denial that shared storage refused. The existing degraded metadata indicator remains observable.
- Make denial win equal observation times in either completion order. Test a strictly newer positive after both orders.
- Treat a disjoint Ollama input intersection as an explicit image denial without dropping output exclusions. Exercise top-level and architecture arrows.

## Round 5 review

- Apply the vision resolver at the observed binding and time for equal timestamps and failed writes. Test unlisted NVIDIA and Zhipu rows in both orders, plus eligible and expired MiniMax evidence.
- Retire failed denials after a strictly newer write returns the affected ID, including six embedding IDs with no image reads. Verify failed, stale and equal writes preserve the guard.

## Round 6 review

- On one account and upstream ID, test both orders of a text-only denial and a bare observation from a different path. A mismatched path or origin must never supply reviewed evidence for the registered binding.
- Keep a failed denial active across a newer mismatched observation. Confirm a strictly newer eligible observation at the exact binding restores reviewed vision.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add `test/model-catalog-response.test.ts` using the sanitized live Ollama dual-envelope shape (`gemma4:31b` image, `beam` text-only, `clef-2:35b-a3b` `supported_in_api: false`, missing matches, duplicate slug and conflicting declarations); fails before parser/model-modality changes.
  - Add `test/reviewed-vision-catalog.test.ts` for frozen schema/citations, exact origin/basePath/model binding, expiry, Google synthesized-default distinction, denial precedence, and reviewed-vs-provider source separation; fails before the module exists.
  - Extend `test/jev-selection-runtime.test.ts` with NVIDIA reviewed pre-selection/fallback/send rechecks, expiry fail-closed, denial precedence, and Google synthesized-default reviewed runtime successes; fails before runtime wiring.
- Additional success, denial, failure, and edge cases:
  - Malformed rich arrays/rows, missing rich entries, duplicate rich keys, rich-only `id` matching, `supported_in_api` non-false values, text-only/vision rich rows, non-chat rich rows, unsafe labels dropped.
  - Wrong origin, wrong basePath, wrong model/prefix, expired or malformed catalog entries, provider-source text-only/audio-only/non-chat/output-conflict denials, heuristic chat allowance, stored source remains provider/unchanged.
- Smallest implementation expected to make the tests pass: parser dual-envelope merge and input-only classification; frozen catalog module and resolver; minimal runtime gate replacement in both locations.
- Refactoring and full-check commands: focused `node --experimental-strip-types --test`, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `npm run check`.

## Delivery

- Implementation steps:
  1. Add this plan and failing tests; record red outputs.
  2. Implement dual-envelope parser + input-modality classification changes; verify tests.
  3. Implement reviewed vision catalog/resolution and runtime wiring; verify focused tests.
  4. Update contract/PRD/acceptance notes; run required checks; push branch, open PR with `Fixes #1309` and `THE-289`, confirm hosted CI starts.
- Risks and rollback or recovery:
  - Reviewed entries are a fail-closed allowlist with expiry; removing an entry or rolling back the server-only catalog immediately removes reviewed vision without data migration.
  - Skipped official models remain un-routable for image requests until reviewed and added.
  - Ollama `supported_in_api: false` rows are omitted from discovery so unsupported models are not offered.
- Verification evidence to include in the pull request: red/green test output, focused test counts, typecheck/lint/planning/compatibility results, changed files, reviewed roster with citations and skips, head SHA, and CI run URLs.
