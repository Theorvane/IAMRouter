# Per-account discovery policy

## Issue and problem

- Issue: #1239 / THE-250, following THE-249 and owner decision e21233.
- Base: 736c9603d22e295450c8e4efe282537e038c41c6; embeddings are outside this change.
- Broad provider lists currently auto-register every classified chat ID disabled. Presentation filters cannot prevent hidden registrations.

## Scope and expected behavior

- Official direct OpenAI, Google and Mistral default to all valid discovered candidates, retaining existing security/parser limits and modality gates. xAI and DeepSeek are not supported provider kinds at this base; no new dialect, including Anthropic discovery.
- Every other kind defaults to reviewed discovery. Only explicit reviewed IDs or explicit provider-declared zero pricing qualify; missing/invalid/mixed pricing is unknown. Deterministic exact-ID deduplication and a 500-candidate reviewed cap apply before automatic registration. No destructive source sync or hosted-catalogue parity claim.
- A temporary Show all discovered candidates switch changes presentation only. Explicit Models activation can select supported edge candidates. Automatic registration remains disabled and leaves all saved models, settings and routers unchanged.
- Per-account auto/all/reviewed override is a separately versioned optional SQL side store. No billingTier reuse, strict definition keys or runtime migrations. Missing/broken read uses visible provider default. Explicit writes require existing provider-management write authorization and durable audit; failure is not success. FK cascade prevents stale inheritance across old/new account deletion and ID reuse.

## Design

- Pure provider policy and price-evidence selection; raw discovery retains all candidates and annotates recommended selection. Synchronize applies policy independently at its common boundary, covering Models and account lifecycle callers.
- Optional side-store access uses bounded savepoint isolation for reads; explicit writes remain authoritative and transactional. Both consoles use the shared serialized Models/Routing panel.
- Source reference: FreeLLMAPI cd65d6485788dfc7828f06c1147cdea207b28322, notably explicit zero-price detection and bounded sorted discovery. Its destructive catalogue sync and hosted lists are not copied.
- Infra aggregate mapping is pending. No live count, entitlement or exact catalogue-membership conclusion follows from the synthetic 3357 saved / 2218 enabled / 34 account preservation fixture.
- Contracts: self-service-models, SQL discovery policy side store, model discovery response, OpenRouter compatibility, PRD, architecture and acceptance.

## TDD plan

- First red: mixed known-free/paid/unknown discovery and direct-provider passthrough, deterministic cap and override selection.
- Storage: absent/table failure fallback, explicit write success/failure, mandatory audit rollback, lifecycle deletion/recreation, native bounded reads and old-binary operation with/without optional table.
- Integration: every automatic caller policy filtering, no auto-enabling or router writes; explicit edge activation; shared console Show all and account override, saved/legacy rows always visible.
- Refactor with focused tests, npm run check and CI; verify exact b1d389c2 and b7dbba81 in isolation with ordered 2218-candidate router fixture.

## Delivery

- Implement source/policy and persistence first, then boundary/UI integration and documentation.
- Prepare standalone PR, retain ownership through independent review; no approval, merge, deploy or production schema application.
- Report red/green, full checks, CI and rollback evidence with material limitations.

## Independent review follow-up

- Separate policy identity reads from execution eligibility. Authenticated cooldown/disabled/unsupported-account recovery must not resolve credentials, contact providers, register inventory or relax real discovery gates. Both console locales must offer cooldown policy recovery on first load.
- Preserve raw JSON zero-price provenance so nonzero numeric tokens rounded to zero cannot qualify as free. Keep parsed values, direct-provider pass-through and serialized catalogue shapes intact.
- Reproduce both findings through normal management HTTP entry points, then rerun focused/full checks, both exact old binaries, console builds and exact-head CI before independent re-review.
