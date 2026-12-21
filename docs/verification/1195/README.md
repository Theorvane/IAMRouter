# Routing settings verification (#1195)

The owner authorized the existing IAMRouter design system for this product settings screen after Juice was unavailable. No external mockup or new visual system was introduced.

## Browser checks

Run `node --experimental-strip-types scripts/routing-settings-browser-fixture.ts` to serve the loopback-only synthetic fixture. It renders the real shadcn app and supports `locale=en|ko`, `theme=light|dark`, `role=admin|viewer`, `view=models|routing`, and `surface=builtin`. Its synthetic API is a UI wiring fixture, not evidence of production activation or backend authorization.

- English light/dark and Korean light/dark desktop screenshots were inspected. Korean dark at 390 × 844 was also inspected; document scroll width equaled viewport width (390), with no horizontal overflow.
- Create a second named route from the approved source, rename it to `route/quality`, select Jev, move the second fallback stage first, and Save once. The fixture recorded one Save and retained the original `route/work` chain unchanged. The new route retained its source binding and its independent order.
- A second tab saved against an old concurrency token after another tab changed settings. It displayed the conflict message and retained its unsaved model ID.
- The self-contained dashboard was also inspected in Korean dark mode using its existing design tokens and structured controls.
- Models showed both saved IDs. The second route's editor link opened that exact ID and Jev mode.
- Viewer Models retained search and modality/parameter filters, omitted route editor links, and made only session and models reads: no routing-configuration request.
- The standard screen showed simple saved feedback and no publication, generation, readiness, revision history or manual publish panel.

[Screenshots](../../../test/fixtures/routing-settings-1195/) contain synthetic model names and no credentials. Jev threshold, timeout, consent and weighted fallback controls were also inspected in dark mode. Screenshots cover the initial settings viewport; meaningful controls and fallback ordering were also exercised below the fold.

## Public-boundary checks

Backend tests use synthetic approved registry/runtime accounts and actual HTTP handlers. They verify Save → discovery → inference against the already-running owned gateway, distinct chains, default and Jev failures, dual-ID IAM, source revocation and health, collisions, legacy configuration compatibility, CSRF, stale edits and audit rollback. The served self-contained dashboard test exercises the actual management handler, atomic settings Save and reload, while preserving provider-key redaction.

UI regression tests cover whole-stage reordering, independent named presets, credential-free approved choices, empty/error boundaries, retained legacy first-token timeouts and concurrency tokens. Red evidence included missing editor helpers, unsupported-origin choices and loss of an existing first-token timeout; corrected cases pass. An existing abort-propagation test now waits for fetch entry rather than racing file I/O with a 10 ms sleep (observed CI failure before this change).

This is local synthetic acceptance. Real credentials, live routing, deployment, infrastructure grants and gateway activation were not changed.

Validation: the complete test run passed 12,019 tests with 36 skipped and zero failures (12,055 total). Type checking and linting passed; after moving binary screenshots out of the document text-scanning tree, planning/contract checks and pinned OpenRouter schema integrity passed. Browser and workspace builds passed. A final copy-only catalog wording adjustment also passed its 23 targeted dashboard tests. CI and independent review remain separate from local acceptance.

Cancellation-test follow-up: fetch-entry synchronization now races early decision settlement and uses a 30-second test-only deadline, so credential-file I/O contention cannot turn the controlled caller-abort test into an unbounded wait. The six Jev Choice tests and strict type checks pass after this test-only change; production deadlines are unchanged.

Final Jev boundary check: a real-browser assertion reproduced a route timeout maximum of 30,000 ms while the route contract permits only 3,000 ms. Both route editors now use 3,000 ms, and the checked-in browser assertion plus built-in DOM check pass. The concurrency fixture now waits for both held requests, respects aborts and releases holds in cleanup instead of relying on a 25 ms sleep; its stored route uses the valid 3,000 ms maximum. Sixteen targeted Jev/settings/dashboard tests and strict type checking pass.
