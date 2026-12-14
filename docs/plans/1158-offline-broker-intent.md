# Offline one-use broker intent

## Issue and problem

- Issue: #1158; owner 346 e15985 (not GitHub #346).
- Base: fresh main 146cb0cb. Infra347 review manifest SHA256: 51eff391f32f7f2778ee704398f40d3818fecd17d3c3a3cb1f646a0e15304af8.
- A stolen VM identity must not authorize arbitrary operations or expose provider credentials. Existing routing/reservation primitives do not implement independent per-operation authorization.

## Scope and expected behavior

- An isolated offline client and broker module, synthetic issuers/identities, a fixed fake destination and dummy key only. Independently signed exact canonical request intent is mandatory, short lived and consumed once.
- Durable broker-owned policy, nonce, bounded admission counters and audit; missing composition, policy, bounds, ledger or audit denies. Explicit Deny overrides Allow. Preserve uncertainty without retry or fallback.
- No held provider admission/settlement integration, actual networking, HTTP listener, grants, production configuration, deployment, activation or migration changes. Production remains disabled with empty policy.

## Design

- Reuse JOSE verification, canonical JSON/digest, IAM evaluation, migration transaction ports and durable audit connection checks. An isolated disposable SQL fixture is not added to migrations001–019.
- Canonical UTF8 wire equality rejects duplicate keys, alternate encodings and ambiguous JSON. Strict bounded text-only request; no streams, tools, alternate destinations or URLs.
- Serialize admission on one broker-owned policy row, atomically consume intent nonce, reserve synthetic liability/capacity across principal/cohort/global and append admission audit. Commit a fresh authorization/contact intent before a synchronous fixed synthetic destination; validate again before terminal success.
- Retain all cumulative reservations, including unknown contact. No settlement, expiry write-off, policy renewal counter reset or retry authority. Successful operations release only concurrent capacity.
- Production authority names, exact routes, numeric whole-charge bounds, placement, distributed fencing, revocation propagation and compatible recovery artifacts remain open and blocking. Shared hypervisor/storage are trusted; broker guest/admin/issuer/key domain must be separate from VM122.
- Contract: [offline broker](../../contracts/offline-broker-intent.md); PRD, architecture, acceptance and compatibility documents will link its explicit limits.

## TDD plan

- First add public-boundary tests importing the missing module; run and record module-not-found RED before implementation.
- Test genuine one-use success, stolen exact intent redemption, missing/forged/mismatched intent and identity, current Deny/revocation, expiry, concurrent duplicate admission and shared caps, atomic audit rollback, uncertain contact, terminal failure, restart replay and zero-contact denials.
- Implement the smallest isolated synthetic module and disposable durable SQL fixture, then run focused tests, type checking, lint and `npm run check`.

## Delivery

- Draft PR links this plan, RED/GREEN evidence, exact base/head and Infra manifest pins.
- Recovery is explicitly disabled503; preserve001–019, audit and liability. No merge/deploy. PM arranges independent review; synthetic success is not production readiness.

## Verification evidence

- RED: `node --experimental-strip-types --test test/offline-broker-intent.test.ts` initially failed with `ERR_MODULE_NOT_FOUND` for the unimplemented module (`/tmp/1158-red.log`).
- Additional meaningful RED: full-policy/liability commitment mismatch incorrectly returned200 (`/tmp/1158-policy-red.log`); verified-principal audit attribution was absent (`/tmp/1158-attribution-red.log`); malformed admission audit acknowledgment incorrectly returned200 (`/tmp/1158-ack-red.log`). Each was corrected before GREEN.
- GREEN: the focused command passed11 tests, zero failures/skips (`/tmp/1158-final-focused.log`). Tests include persistent PGlite close/reopen, local concurrent service instances, per-cap denial, retained unknown liability, revocation between gates, lost commit acknowledgment and malformed/failed audit. This is not native multi-host acceptance.
- The first `npm run check` passed type checking, lint,11855 passing tests,36 existing environment-gated skips, zero failures, planning/link/contract/fixture-secret checks and all six pinned OpenRouter schemas (`/tmp/1158-check.log`). The11 broker tests, including the final acknowledgment regression, were included. A final whole-tree rerun is retained separately in `/tmp/1158-final-check.log`.
- Both Infra manifests and every listed member passed local SHA256 verification. No Infra resource/runtime case, SQL grant, real provider request, image build, deploy, recovery, merge or activation was performed.
- Complete A01–A17 classification and remaining authorities/pins are in the [contract](../../contracts/offline-broker-intent.md). Synthetic liability is not monetary settlement; current shared-hypervisor trust does not imply isolation from its trusted administrators.

## Follow-up: defensive tests and runnable subset (e16027)

- Continue this issue/PR as explicitly requested; no new product authorization or activation. Infra preflight manifest `de9f2a883159f65c5ebcbb92933d34e06052092cf5a5c09cab9eba29e0394c7a` and every member verified before use.
- Add tests whose signed policy digest matches the current revoked/explicit-Deny policy, so those rules cannot pass merely because of a digest mismatch. Independently exhaust each request-count cap while all other counters and caps have headroom; assert no nonce/reservation/contact on denial.
- Share only synthetic fixture construction between tests and a bounded standalone runner. It generates ephemeral dummy issuer keys, independently signs exact fixture intent and calls the existing broker; it does not implement an authorizer service, user authentication or two-domain isolation.
- First test the new runner through its executable boundary and record expected missing-entrypoint RED; then add the smallest implementation and run focused/full checks. No production broker behavior change is planned.
- Prepare a self-contained source/dependency archive and, if a clean cached linux/amd64 Node runtime is available, a dedicated offline image without a build-time RUN/network dependency. Pin runtime/image/config, entrypoint, complete source/import/dependency membership, lockfile, SQL and archive. Never reuse VM122/application review images as the broker image.
- Runnable scope remains a single-process local fixture with private ephemeral state, fixed fake destination and bounded safe output. Actual two-VM authorizer/broker TLS/network/deadline/least-privilege native DB roles/fencing/recovery remain unsupported unless an existing implemented boundary can honestly exercise them. No guests are created, booted or executed.
- Map A01–A17 per-case result/oracle and teardown evidence versus explicit unsupported native gates. PM must obtain review by an eligible GitHub reviewer against the exact updated head and package; author tests, archived code and image pins do not constitute independent approval.

### Follow-up evidence

- Four new defensive tests pass: matching-current-policy identity revocation, intent revocation and explicit final-provider Deny share one test; each of the three request-count caps has its own test with other caps available and a one-cap relaxation control. Production broker code is unchanged.
- Runner RED: `node --experimental-strip-types --test test/offline-broker-runner.test.ts` failed because the entrypoint did not exist (`/tmp/1159-runner-red.log`). The implemented executable and shared fixture passed the combined16-test focused suite (`/tmp/1159-focused.log`), plus strict type checking. Its eight-case JSON document verifies database closure and private-state absence; every native gate remains NOT_RUN.
- Packaging uses a fresh clean public Node linux/amd64 base at `sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce` (image metadata Node22.24.0). No existing OpenGranter/VM122 image is reused. Build has no RUN steps; no guest or image execution is part of packaging. Actual archive/image/config/import/document pins belong in the separately communicated handoff receipt after source commit.
- The [fixture contract](../../contracts/offline-broker-fixture.md) records output/teardown/deadline behavior, image restrictions, the exact A01–A17 subset and missing native interfaces. No synthetic runner result is an independent approval or native acceptance.
- Follow-up full `npm run check` passed:11860 passing tests,36 existing skips, zero failures (11896 reported), strict types/lint, planning/link/contract/fixture-secret checks and all six pinned schemas. The executable runner and all four defensive tests passed in this full run (`/tmp/1159-check.log`). New/changed TypeScript files also pass focused Biome with no warnings. Production `src/` has no diff from the prior PR head.

### Independent review correction: terminal evidence

- Private review of6f045d9 confirmed the requested defensive tests and CI but found that the runner emitted nonce states and full audit sequences without asserting every documented terminal outcome. This is an evidence-runner gap, not a production broker authorization change.
- First add executable fault-injection tests that preserve valid row shapes/counts while corrupting nonce/completion/denial values, plus inject a prohibited rolled-back audit row. Record that the old runner incorrectly returns success. Then require exact state and complete audit sequence for every case before emitting successful evidence.
- Preserve the6f045d9 package as superseded evidence; prepare a new source/image/archive/document pin set from the corrected head. No old package/CI/private review substitutes for the final-head review. All native gates remain NOT_RUN and an eligible GitHub review remains required.
- RED: all four executable fault tests failed with `Missing expected rejection` because the6f045d9 runner accepted corrupt terminal evidence (`/tmp/1159-r2-terminal-red.log`). GREEN: exact per-case state/audit assertions make the combined20-test focused suite pass, zero failures/skips (`/tmp/1159-r2-focused.log`); faulted runs exit1 with sanitized stderr and no successful document. Only the synthetic runner/test/docs change; production broker behavior remains unchanged.
- Corrected full `npm run check` passed11864 tests,36 existing skips, zero failures (11900 reported), types/lint, planning/link/contract/fixture-secret checks and six pinned schemas (`/tmp/1159-r2-check.log`). This includes all four new executable fault tests, not merely the earlier20-test producer run. Final-head CI/package/review evidence must use the corrected source pin; previous6f045d9 CI and private review remain superseded.
