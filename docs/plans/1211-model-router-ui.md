# Model registration and router selection UI

## Issue and problem

- Issue: #1211 / THE-224, Slice 2 stacked on reviewed backend PR #1212 at `9a117e5f`.
- The management surfaces do not yet expose the self-service APIs defined in `contracts/self-service-models.md`.

## Scope and expected behavior

- Reuse existing encrypted provider account setup, then discover or manually register models with explicit bounds. Support update, enable/disable and delete with saved readback.
- Configure each built-in or custom router independently over registered models, including ordered priority stages, weights, attempts, deadline and explicit Jev prompt sharing. Save through the dedicated generation-checked API.
- Offer real nonstream inference and sanitized fallback trace separately from existing dry-run simulation. Explain external Bearer access and required model/provider IAM.
- Preserve session, CSRF, IAM, audit, secret custody and inference limits. No deployment, production changes, merge or compatibility expansion.

## Design

- Share a self-contained browser controller across the serialized dashboard and React workspace, using existing private request adapters and visual primitives. Keep draft state local; refresh only after confirmed mutations, and retain drafts on conflict/failure.
- Consume only Slice 1 endpoints; never send self-service routers to legacy attested Save.
- Existing provider account and legacy route editors remain available. Capabilities gate the new panel, while the server remains authoritative.
- Dependencies: migration 021, self-service runtime opt-in, configured encrypted storage and restricted role grants. No new domain decision is required.
- Contract: `contracts/self-service-models.md`; acceptance and compatibility documentation will record the browser workflow and existing limits.

## TDD plan

- First test shared controller behavior using a fake DOM and public request boundary; missing module is the expected initial red.
- Cover discovery without implicit registration, model bounds, save/reload, per-router candidate order, CAS conflict, denied/unavailable responses, cancellation and real live request/trace projection.
- Verify both browser builds and actual local browser flows with synthetic providers, including external authorized Bearer inference and failover.
- Run `npm run check` and management builds; record exact red/green and browser evidence in the PR.

## Delivery

- Create isolated `feat/1211-model-router-ui`, implement/test shared controller, wire both surfaces, verify local flows, update documentation and THE-224, then open a stacked PR and resolve CI failures.
- Risks: provider compatibility and unknown billed usage retain Slice 1 limitations; stale generation requires explicit reload and reapplication. Rollback is the UI commit; no database mutation or production rollout is performed by development.

## Implementation and verification

- Added one shared self-contained controller for serialized dashboard and React workspace, a narrow JSON request adapter, capability forwarding and separate additional routing/Jev settings. Existing provider account custody and backend contracts are unchanged.
- Red: missing controller module; later tests reproduced misleading accepted-write/readback failure messaging and a stale saved-state indicator. Green: all 11 controller/request/dashboard lifecycle tests pass, including order/weights, conflict retention, denial/session expiry and disposal. The request adapter initially failed as a missing module. The existing fixed-URL/CSP test separately rejected the new informational API example before its explicit allowlist update.
- Real browser verification with disposable PGlite, real management session/CSRF/IAM and gateway, and an actual loopback provider covers discovery, explicit/manual registration, bounds/lifecycle, all four built-ins and an independent custom router, save/reload, cross-tab conflict, 503 failover and external missing/invalid/authorized Bearer responses (401/401/200).
- English/light desktop and English/Korean dark mobile layouts were inspected. The existing `dash-pre` wrapping primitive fixed the API example's mobile overflow; both mobile documents now report width/scrollWidth 390/390. Catalog, workspace and React/Tailwind builds pass. See [verification evidence](../verification/1211-model-router-ui.md) for fixture boundaries, screenshots and deployment prerequisites; full-check and CI results are reported in the PR.
- Final self-review reproduced the old dry-run-only built-in header under live capability and corrected its English/Korean subtitle. The lifecycle regression now verifies the live/simulation distinction as well as disposal when navigating to Playground.

## Independent review 6464102197 follow-up

- Address all three P2 findings on `2a91f597` additively on this branch: read-only saved-router navigation, stale live selection after reload, and focus loss when the shared panel rerenders.
- Write failing request/DOM-boundary regressions first. Separate navigation selectors from editing controls; reconcile selected IDs against refreshed enabled choices, clear stale live results and withhold submission when none remain; preserve focused control identity through rendering and choose a deliberate successor after removal.
- Verify both consoles with the disposable browser fixture, including an actual read-only session, external model removal followed by reload/live inference, and sequential keyboard strategy/router/candidate operations. Run focused suites, full `npm run check`, builds and CI; record red/green/browser evidence on the PR and THE-224.
- No backend contract, authorization, merge or rollout changes are in scope; backend PR #1212 remains unchanged.
- Red/green evidence: the nine original controller cases passed while all three new P2 regressions failed before implementation. The focused suites now have 15 passing tests; a further assertion reproduced the disabled-model API-example fallback and passed after the example was restricted to enabled choices or its placeholder. The first full check passed 12,234 tests / 12,197 passed / 37 skipped / zero failures; the final gate and CI are recorded in the PR.
