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
