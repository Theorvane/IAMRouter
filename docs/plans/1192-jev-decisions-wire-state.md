# Implementation Plan: Serialize Jev `/v1/decisions` Wire State as JSON String

## Issue and problem

- Issue: `#1192` (follow-up to `#1190` / PR `#1191`)
- Problem and affected users: Live deployment verification of PR `#1191` on `https://llm.sanhouse.kr/` against `https://jev.sanhouse.kr/v1/decisions` succeeded at pinned-HTTPS TLS and Bearer authentication (43ms, zero token leakage) but returned HTTP 422 (`{"detail":"exactly bounded state, instruction, distinct options required"}`).
- Current behavior and evidence:
  - `createSanhouseTransport`, `createValidatedJevTransport`, and `executeJevConnectionTest` in `src/routing/sanhouse-choice.ts` call `JSON.stringify(request)` / `JSON.stringify(payload)` directly, sending `state` as a nested JSON object instead of a bounded JSON string.
  - Sanhouse `/v1/decisions` requires `typeof body.state === "string"` and exact 3 top-level keys `{"state", "instruction", "options"}` (rejecting nested object `state` or extra keys like `model` with HTTP 422).

## Scope and expected behavior

- In scope:
  - Add a shared wire-payload serializer in `src/routing/sanhouse-choice.ts` used by `createSanhouseTransport`, `createValidatedJevTransport` (both pinned HTTPS and injected fetcher paths), and `executeJevConnectionTest` (both pinned HTTPS and injected fetcher paths).
  - Always serialize non-string `state` into a bounded JSON string (`typeof state === 'string' ? state : JSON.stringify(state)`, capped cleanly at a safe byte/character limit) before sending to `/v1/decisions`.
  - When `model` is blank/unset, emit ONLY the exact 3 keys `["instruction", "options", "state"]` (never an undefined/null `model` key).
  - When `model` is explicitly configured (non-empty string), forward top-level `model` for custom Jev servers while ensuring default blank model remains strictly 3-key Sanhouse-compatible and `executeJevConnectionTest` surfaces upstream `response.model` (e.g. `dhtocks/malkuth-2b`) in `result.modelUsed`.
  - Update existing wire-payload tests (`test/owned-jev-gateway.test.ts`, `test/management-jev-config.test.ts`) to assert `typeof body.state === 'string'` and parse the serialized JSON string, plus add dedicated strict 3-key Sanhouse wire-contract regression tests.
- Out of scope:
  - Changing the internal `JevChoiceRequest` domain object passed into `createJevStrategy`'s `fetchDecision` port (domain functions stay strongly typed; wire serialization happens at the HTTP transport boundary in `src/routing/sanhouse-choice.ts`).
  - Changing UI, database schema, IAM policies, or pinned-HTTPS SSRF logic.
- User-visible behavior and API or data contract:
  - `POST /management/v1/routing/jev/test` and live Jev dry-run / routing calls against `https://jev.sanhouse.kr/v1/decisions` with blank `model` succeed with HTTP 200 and surface upstream `response.model` (e.g. `dhtocks/malkuth-2b`) in `modelUsed`.
- Permission, secret, usage, and audit effects:
  - Unchanged. Zero token leakage, same IAM gating, same pinned-HTTPS SSRF protection, same bounded 64 KiB response cap.

## Design

- Proposed flow and affected components:
  - `src/routing/sanhouse-choice.ts`: add `serializeJevDecisionWireBody(request)` helper producing `{ state: string, instruction: string, options: readonly string[], ...(model ? { model } : {}) }` and call it in `createSanhouseTransport`, `createValidatedJevTransport`, and `executeJevConnectionTest`.
  - `test/sanhouse-strategy.test.ts`, `test/management-jev-config.test.ts`, `test/owned-jev-gateway.test.ts`: assert stringified `state`, exact 3 keys when `model` is blank, `modelUsed` surfacing from upstream `response.model`, and explicit `model` override behavior.
- Alternatives considered and reason for the choice:
  - Silently retrying without `model` on HTTP 422 was avoided because silently dropping an explicit administrator model override could mislead operators into believing a custom model was active; keeping blank `model` as the default (exact 3 keys) while honestly surfacing `upstream_http_422` when a server rejects an explicit `model` override is transparent and safe.
- Open decisions and dependencies:
  - None.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant:
  - Builds directly on `docs/plans/1190-jev-ui-encrypted-config.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result:
  - Add regression tests in `test/sanhouse-strategy.test.ts` and `test/management-jev-config.test.ts` using a strict Sanhouse `/v1/decisions` validator (rejecting non-string `state` or extra keys with HTTP 422) verifying `createSanhouseTransport`, `createValidatedJevTransport`, and `executeJevConnectionTest`.
  - Run `node --experimental-strip-types --test test/sanhouse-strategy.test.ts test/management-jev-config.test.ts` and record the initial red failures (object `state` rejected with 422).
- Additional success, denial, failure, and edge cases:
  - Blank/whitespace `model` omits top-level `model` key (`["instruction", "options", "state"]`).
  - Explicit `model` override includes top-level `model` with stringified `state` (`["instruction", "model", "options", "state"]`).
  - Upstream `response.model` (e.g. `dhtocks/malkuth-2b`) is surfaced in `executeJevConnectionTest` `modelUsed`.
  - Oversized `state` is cleanly bounded before transmission.
- Smallest implementation expected to make the tests pass:
  - Add `serializeJevDecisionWireBody` in `src/routing/sanhouse-choice.ts` and route all three HTTP payload builders through it.
- Refactoring and full-check commands:
  - `npm run check`
  - `npm run management:build -- src/management/workspace-entry.ts --output <tmp>`
  - `npm run management:workspace:build -- --output <tmp>`

## Delivery

- Implementation steps:
  1. Write this plan and failing TDD regression tests; record red failure.
  2. Implement `serializeJevDecisionWireBody` in `src/routing/sanhouse-choice.ts` across all three transports.
  3. Update existing wire-body assertions in `test/owned-jev-gateway.test.ts` and `test/management-jev-config.test.ts` for stringified `state`.
  4. Run full `npm run check` and both management builds; commit, push, open PR, and wait for 6/6 CI checks green.
- Risks and rollback or recovery:
  - Low risk: strictly aligns wire serialization with the observed live Sanhouse `/v1/decisions` contract while keeping internal domain types untouched.
- Verification evidence to include in the pull request:
  - Initial TDD red run output and post-fix green output.
  - Full `npm run check`, `npm run management:build`, `npm run management:workspace:build`, and 6/6 green GitHub Actions CI checks.
