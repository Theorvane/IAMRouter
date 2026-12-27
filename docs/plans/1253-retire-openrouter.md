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
