# Retire active OpenRouter destinations while preserving stored reads

## Issue and problem

- [#1253](https://github.com/Theorvane/IAMRouter/issues/1253), THE-267 owner decision e22054.
- Built-in adapters and discovery can contact hosted OpenRouter; generic/custom origins can bypass a kind-only retirement. Historical account/model/mapping/metadata and routing documents must remain readable.
- This independent clone/branch starts from public main `1bb98b5ca834aec7edd110f3f6bc56293dbac9eb`; PR #1252 remains unchanged and is not a code prerequisite.

## Scope and expected behavior

- A pure destination policy rejects retired kind aliases and known `openrouter.ai` exact/subdomain origins after canonical URL parsing. Malformed executable destinations fail closed; unrelated generic providers and model labels are not substring-blocked. Opaque third-party forwarding is not detectable here.
- Separate active catalog/new admission from historical readers. Do not rewrite saved flags, candidate order, metadata, mappings, audit/usage, aliases or migrations. Retired enabled flags do not confer runtime availability.
- Deny before provider secret reads, DNS/connect/request or reservation at all applicable boundaries: account writes/discovery/auto-sync, owned/legacy/delegated routing and fallback, generic adapters and pinned transports. Embeddings inherit account admission and retain their narrower existing origin/kind constraints.
- Local `/v1` and `/api/v1` client contracts remain supported for unrelated executable providers. OpenRouter final-provider selection and fixed-host dispatch are retired rather than converted automatically into generic providers.
- No live database/egress access, deployment, approval or merge.

## Design

- Retain stored-kind/schema and quota/default read compatibility separately from the active preset catalog. Do not remove historical SQL or source-evidence parsers.
- Filter execution candidates before health/selection/reservation and retain their stored IDs/order. Legacy delegated requests return safe unavailable responses with required audit, without mapping/secret/limit/network work.
- Guard generic origin validation and public endpoint capture as independent defense against explicitly configured custom destinations. Fixed-host legacy invokers become inert compatibility boundaries with fixed safe configuration errors.
- Reject unsafe new account/configuration/model/router admissions. Existing unrelated routing saves can preserve already-stored dormant members; never persist a filtered runtime view.
- Supersede hosted-provider requirements in current product/architecture/acceptance documentation. Historical schemas, old metadata naming, legacy read DTOs and historical documents remain intentional residuals; broad neutral metadata and tooling cleanup is separate from this runtime slice.

## TDD plan

- First write failing zero-side-effect cases for known origins and aliases, new admissions vs old reads, generic fetch and pinned DNS/request surfaces, all three retired invokers, delegated HTTP/SSE and mixed owned routing before reservation.
- Use synthetic PostgreSQL-compatible fixtures to retain account/model/router/metadata snapshots exactly, including disabled and enabled legacy rows. Prove unrelated custom origins still execute their registered fake transport and local client compatibility remains.
- No production keys or provider traffic. Assert counts for secrets, DNS, fetch/pinned requests, reservation and unexpected fallback; audit denial may still append.
- Run focused tests red/green, then strict types/lint, full tests, planning/link/contract checks and six offline pinned contracts. Existing positive hosted-adapter conformance fixtures need explicit conversion to local/generic contract fixtures or retirement expectations, not a runtime escape hatch or skipped failures.

## Delivery and rollback

- Open a draft with exact head and report independent review/CI gates to PM; do not report readiness while required suites fail.
- Binary rollback can restore hosted connectivity even though no rows were changed. An operator rollback must retain the known-destination guard/egress restriction; do not claim an old binary is a safe zero-request rollback. No migration/down-migration or data rollback exists in this slice.
- Further neutral metadata contracts, optional client/tooling dependency cleanup, historical document annotation and any operator mapping/egress manifest remain distinct reviewed work. The full audit matrix is not operational certification.

## Verification

- RED: the first five retirement cases failed at the active preset/admission, generic fetch, pinned DNS, fixed-host invoker and saved-account discovery boundaries. Additional red cases reproduced live schema fetching, retired evidence poisoning unrelated runtime availability, loss of explicit IAM Deny status, stored Jev endpoint read rejection and unrelated disabled-generic ranking rejection before each correction.
- GREEN: all 14 targeted retirement cases pass. They exercise both local client bases, HTTP/SSE denial, generic fetch and pinned transport counters, no wrapping-key custody on rejected account writes, embedding admission, unchanged stored model/router/metadata/mapping snapshots, dormant alias reservation, mixed candidate reservation, expired retired evidence and unaffected generic operation.
- All 326 existing native OpenAI/Anthropic/Google consumer/invoker and managed-delivery cases passed at the native checkpoint; strict type checks, lint, planning/link/contract/fixture-secret checks and all six offline pinned contracts pass.
- Full canonical-suite checkpoints are **red**, not readiness evidence: existing positive hosted-adapter/delegated/SDK and live schema-fetch expectations require an explicit conformance/tooling port. Tests were not skipped or supplied a retirement bypass. Final exact-head results are reported on the draft PR; no merge readiness is claimed.

### Required conformance/tooling split before readiness

Preserve local client/codec/SSE/history/usage assertions by moving host-independent cases to registered native/generic local fixtures, and convert hosted-specific positive account/discovery/adapter/delegated assertions to retired-denial and historical-read assertions. Keep installed-client socket coverage; do not merely remove these tests or turn retirement back on for fixtures. Convert live schema-download CLI expectations to offline integrity plus explicit live-refresh denial. Package/dependency naming cleanup, inactive preview/source fixtures and exhaustive historical-document annotation can follow separately; none may restore a hosted runtime path. Rerun the complete canonical gate and exact-head independent review after that port before promoting this draft.

### Conformance continuation on merged main

Main `4075218124d2a3616ed25c894c0f88714180a624` includes the neutral-stream slice and is integrated without modifying its implementation. The same-PR continuation is sequential: first preserve historical schema drift coverage through an explicit bounded local `--source-file` comparison (no downloader or pin writes); then port shared native/generic transport and installed-client fixtures; finally convert hosted-only expectations and triage PostgreSQL/runtime regressions. No duplicate branch or bypass lane is needed. Compare representative failing families against that exact main before porting, and record file-family deltas and residual unknowns before review. A local file comparison retains the six pins and their structural validation; `--live` remains denied before any fetch.

The first continuation checkpoint preserves all assertions in 1,044 transport-status/retry/timeout cases and 665 common-field cases by replaying their former hosted variants through the native OpenAI mock. The explicit `openai-replay` fixture kind selects the real native invokers and managed routing; it cannot restore a retired transport. Common-field cases retain exact probability, user, metadata, prediction and cache-key assertions; the obsolete hosted provider-routing override becomes an explicit absent-override assertion. Existing native variants remain intact. Fifty-four separate cases assert that those controls, sessions, service tier and text modality cannot revive legacy HTTP/SSE execution; the invalid prediction/tool combination retains its prior 400 precedence.

Discovery metadata/filter/order/paging/count/detail/installed-client fixtures use a distinct approved managed custom-provider ID instead of delegated execution. Fresh IAM denial targets that ID, retaining every denial, no-store, audit and privacy assertion. Historical delegated catalog objects are additionally snapshotted and remain unchanged while excluded from effective discovery on both client bases. The discovery checkpoint has 1,293 tests, 1,292 passes and one pre-existing optional skip; management/socket discovery has 281 passes. The schema/client-denial checkpoint has 388 passes, including all historical drift projections and three additional invalid/oversized local-file cases. Exact-main representative timeout/probability/schema suites passed all 343 cases before these ports. No new skips, production bypass, storage changes or native-stream implementation changes were introduced.

Remaining sequential scopes are not readiness evidence: (1) streaming/tool/signature/session/cache-control client fixture ports with native capability-specific assertions, (2) obsolete fixed-host/delegated success expectations replaced by explicit unavailable/readable/no-side-effect regressions while keeping neutral codec tests, and (3) PostgreSQL configuration/routing/discovery/history regressions, followed by complete canonical checks and exact-head CI with no unknown failures or cancellations. Do not request independent review until these gates are green.

### Checkpoint 1: streaming and tool compatibility

- The frozen `f4b59a96d9184bcc7f24ccae97ee05bec1da75ec` canonical check completed with 12,584 tests: 11,173 passed, 1,304 failed, 62 cancelled and 45 pre-existing optional skips. Exactly 812 failed/cancelled records disappeared, matching the ported families; no untriaged remainder was called intentional.
- Preserve the complete public-prefix, installed OpenAI/OpenRouter SDK and AI SDK tool/structured/image workflow assertions using actual native invokers. OpenCode mock defaults now use managed native execution; the named replay lane is normalized explicitly to the actual managed route kind. Explicit retired paths still deny.
- Local compatible SSE mocks have a fixed synthetic destination and supplied in-process producer only, with no origin input/default network, account admission or hosted transport. They retain the existing decoder/sequence, final-choice probabilities/native metadata, callback backpressure, clean/truncated EOF, refusal/reasoning, terminal ordering and cancellation assertions through managed delivery. Native protocol encoders remain separately exercised; this is not a generic-runtime availability claim.
- RED uncovered a real managed-delivery gap: final native finish metadata was omitted, including explicit null, rather than preserving the former local wire behavior. Fourteen focused text/function cases failed before the fix. GREEN snapshots and validates that optional sidecar once before persistence, rejects invalid values with safe failed accounting and never records response metadata in audit/usage. Native adapter parsing and missing-field behavior remain unchanged.
- The checkpoint's affected suites plus neutral-isolation regression pass all 1,069 cases with no failures/cancellations/skips. Existing neutral/native isolation still denies retired module loading and outbound fetch in its child suite. Representative exact-main comparisons additionally passed 317 stream/SDK/reasoning cases and 69 finish/token/signature cases before porting; all affected existing cases are also compared against that exact main. Types, lint and planning/contract checks pass. The full gate remains red until checkpoints 2–4 complete; independent review remains deferred.

### Checkpoint 2: session, cache and native capability fixtures

- Preserve exact cache-key/options/breakpoint, automatic/explicit root/tool/text/result cache encoding and 5m/1h/30m capability assertions with actual OpenAI/Anthropic native mocks. Replay lanes resolve explicitly to their native wire kind; fresh IAM, limits, privacy, persistence, missing usage and cancellation assertions remain. Inline image budgets, modality and native service-tier behavior retain their original boundaries.
- Explicit body sessions and 12h cache TTL were hosted-only capabilities: native adapters still reject unsupported body preferences before credentials and still validate/strip bounded advisory session headers. Hosted-only successes now assert fixed retirement unavailability, no credentials/transport/usage and intact supplied input. Auth/IAM denial and malformed selected-input precedence remain 401/403/400; quota is not reserved for a retired destination. Both installed SDKs still exercise both local socket prefixes. No unsupported native capability was made available to make a test pass.
- GREEN: all 1,371 affected cases pass; all 1,311 pre-existing cases in those files pass on exact main before the port. Existing test cases were retained, with six additional priority-tier retirement cases. Checkpoints 1–2 pass all 2,440 affected cases together, without failures, cancellations or skips. Strict types and lint pass. The frozen full-run baseline now has 452 records in 76 files not yet cleared by affected-suite validation; this is not a fresh full-gate or zero-unknown claim.
