# Implementation Plan: Named Routing Settings

## Issue and problem

- Issue: #1195; Linear THE-215.
- Administrators need independent named Jev or Custom routes, editable configured fallback defaults, and one explicit Save instead of revision-management tasks.
- Existing owned configurations already contain unique route aliases and runtime publication, but configuration writes and publication require separate operations. Registry and runtime approvals remain authoritative.

## Scope and expected behavior

- Provide an atomic settings save with existing Write and Publish permissions, concurrency protection, immutable revision storage, and durable audit. Reads never publish or change live settings.
- Generate editable deterministic fallback defaults exclusively from approved configured model/provider bindings, with an explicit empty result when none exist. No imported FreeLLMAPI credentials or unsupported origins are activated.
- Each named route uses a stable unique model alias; inference and discovery resolve the same published configuration. Existing configurations and opt-in activation boundaries remain valid.
- Keep Jev Choice restricted to eligible candidates and preserve deterministic fallback on unavailable/error. Use configured Jev custody; never copy secrets into settings.
- Standard screen centers named routes, Jev/Custom settings and Save, with en/ko and light/dark support. Remove standard publication, revision lookup/history and runtime metadata panels.

## Design

- Reuse configuration validation, registry attestation, publication CAS, runtime approval, model discovery, IAM and accounting boundaries.
- Keep revisions/audit internal; Save creates and selects a revision in one transaction. Save does not provision deployment approvals or silently change gateway mode.
- Owner-approved source binding: new model IDs declare an existing approved `sourceAlias`; require actual-caller IAM on both model IDs and preserve exact source account/destination approvals and health for every attempt. Reject self references, chains, cycles and ID collisions. See [ADR 0015](../adr/0015-source-bound-named-routes.md).
- Approved project evidence: docs/freellmapi-migration.md preserves ordered fallback metadata but explicitly excludes source automatic aliases/profile routing. Defaults therefore derive from current IAMRouter approvals, rather than asserting source parity.
- The owner explicitly authorized using the existing IAMRouter design system for this settings UI. Reuse its components, tokens, spacing, localization and light/dark themes; Juice is reserved for landing pages or explicit requests.
- Update PRD, architecture, acceptance and OpenRouter compatibility contracts as implementation settles. Do not claim complete compatibility or activation without runtime prerequisites.

## TDD plan

- First tests: atomic save succeeds through HTTP, requires Write and Publish, detects stale edits, and leaves publication/revisions unchanged on validation or audit failure.
- Defaults: stable ordering, independent routes, eligible configured targets only, explicit empty state, no shared mutable state or publication side effects.
- Runtime: distinct model IDs select distinct chains; collision rejection, access filtering, Jev unavailable/error fallback, and legacy configurations.
- Run targeted red/green tests before implementation, then npm run check and management builds; verify runtime through synthetic public HTTP requests without real credentials.

## Delivery

1. Record issue/plan and red evidence; implement backend and runtime with tests.
2. Use the owner-approved existing IAMRouter design system and structured controls across supported surfaces.
3. Validate compatibility, old configurations and failure paths; open PR linking this plan and THE-215.
4. Own CI/review until ready to merge; report deployment/activation prerequisites. Do not deploy or change live routing.

Risks: gateway activation requires explicit deployment configuration and fresh runtime approvals; registry-scoped aliases must not become authority to route arbitrary targets. Rollback selects the prior internal revision under existing permissions; legacy installations remain opt-in.

## Verification checkpoint

- Red evidence: Save was rejected as an unsupported operation (400/404); current reads had no defaults; sourceAlias configurations were rejected and source-only/new-ID-only preview permissions were incorrectly sufficient; configured Jev was ignored; the SSO catalog omitted configured IDs; late model-ID collisions were incorrectly selectable or executable.
- Green evidence: targeted public-boundary regressions now cover atomic Save, stale CAS, CSRF, audit rollback, source binding and dual-ID IAM, missing/revoked approvals, source health, Jev and fallback, source chains/cycles and ID collisions. Synthetic HTTP Save creates and edits a new model ID in the running gateway, which immediately discovers and executes it without restart. Legacy configurations and explicit legacy composition remain covered.
- Final full test run: 12,055 tests; 12,019 passed, 36 skipped, zero failed. Type checking and linting passed. The document checker exposed binary PNGs in its text-scanned docs tree; screenshots were moved to test/fixtures/routing-settings-1195, then planning/contract and pinned OpenRouter schema checks passed. A subsequent catalog wording-only adjustment passed 23 targeted dashboard tests.
- `npm run management:build -- src/management/workspace-entry.ts --output <new-path>` and `npm run management:workspace:build -- --output <new-path>` passed. `buildManagementShadcnAssets` also passed (955,089 JavaScript bytes and 68,234 stylesheet bytes).
- UI delivery: both management surfaces now use structured Jev/Custom named-route settings and explicit atomic Save, with revision workflows internal. Approved presets, whole-stage ordering, targets, strategy, thresholds, timeouts and source binding remain editable. Models exposes authorized editor links and never reads private settings for viewers. See [browser verification](../verification/1195/README.md).
- UI red/green: missing helpers, unsupported-origin choices and a dropped legacy first-token timeout were reproduced and corrected. The served /management.js workflow now verifies atomic Save through the real handler and reload. Local validation and visual checks are complete; current-head CI, independent approval and deployment prerequisites remain separate gates.

Cancellation-test follow-up: fetch-entry synchronization now races early decision settlement and uses a 30-second test-only deadline, so credential-file I/O contention cannot turn the controlled caller-abort test into an unbounded wait. The six Jev Choice tests and strict type checks pass after this test-only change; production deadlines are unchanged.

Final Jev boundary check: a real-browser assertion reproduced a route timeout maximum of 30,000 ms while the route contract permits only 3,000 ms. Both route editors now use 3,000 ms, and the checked-in browser assertion plus built-in DOM check pass. The concurrency fixture now waits for both held requests, respects aborts and releases holds in cleanup instead of relying on a 25 ms sleep; its stored route uses the valid 3,000 ms maximum. Sixteen targeted Jev/settings/dashboard tests and strict type checking pass.
