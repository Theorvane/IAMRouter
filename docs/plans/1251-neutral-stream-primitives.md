# Extract provider-neutral local stream primitives

## Issue and problem

- Issue: [#1251](https://github.com/Theorvane/IAMRouter/issues/1251), first independently deployable code slice of THE-267.
- The standalone source audit pinned public main `1bb98b5ca834aec7edd110f3f6bc56293dbac9eb`. Native OpenAI, Anthropic and Google consumers share OpenRouter-named local payload/decoder, sequence and client-SSE modules. These are local contracts, not inherently hosted transports.

## Scope and expected behavior

- Extract neutral data/decoder, text/function sequence and SSE encoder modules; move direct/native consumers and managed delivery to them. Retain legacy module exports as aliases of the same implementation so delegated paths and existing callers continue unchanged.
- Preserve exact public `/v1` and compatibility `/api/v1` events, tool fragments/signatures, reasoning/refusal, usage/unknown usage, terminal/EOF behavior, cancellation and delivery ordering. No permission, secret resolution, audit, reservation or persistence changes.
- No preset/host/adapter removal, custom URL policy decision, route disabling, account/model metadata conversion, storage/schema/migration change or user-data mutation. This slice does not establish zero OpenRouter requests.

## Design

- Neutral `stream-chunks`, `text-stream-sequence`, `function-stream-sequence` and `client-sse` own the current implementation. Existing OpenRouter module paths re-export compatibility names without an implementation fork or reverse dependency.
- Native OpenAI/Anthropic/Google consumers and managed text/function delivery import the neutral contracts directly. Move shared chunk identity out of the delegated text orchestration module; retain its old type export.
- Preserve legacy fixed diagnostic messages and error identity during this extraction; renaming diagnostics or changing parser acceptance would be a separate behavior change.
- Prefer this mechanical move plus aliases to duplicated parsers, which could drift between native and delegated routes. No new domain term or irreversible ADR decision is introduced.
- See [architecture](../architecture.md), [acceptance](../acceptance.md), [compatibility](../openrouter-compatibility.md), and [local stream contract](../../contracts/provider-neutral-streams.md).

## TDD plan

- First add a child-process test that refuses all OpenRouter/delegated module resolution and provider fetch, then executes the existing native consumer/invoker and managed-delivery suites. Before extraction native imports must fail at the module boundary.
- Add neutral-boundary cases for exact SSE, reasoning/refusal, unknown usage, tool signatures, immutable sequence summaries and terminal ordering; legacy aliases must share the same function/class identities and diagnostics.
- Run new tests red before production edits, then green. Run existing direct/delegated/client/stream/SDK suites and full `npm run check`, including all six offline pinned contracts. CI must validate the exact submitted head; request an independent COMMENT review, never approval/merge/deploy.

## Delivery and later phases

1. This PR: local streaming extraction only; delegates remain fully supported.
2. Later reviewed slice: own metadata/capability/pricing contracts and separate stored-read compatibility from new-write/runtime admission, preserving all legacy rows and ordered candidates.
3. Later owner-gated slice: remove active built-in preset/host/adapter/discovery/routing coupling and enforce the approved custom-destination policy; execute the audit's full zero-request matrix then, not here.
4. Later cleanup/migration: tooling/current documentation and explicit operator migration/rollback manifests; preserve historical migrations and user data. Production/egress/data changes require separate decisions.

Open owner decisions remain explicit custom OpenRouter URL treatment, later client deprecation, metadata authority/freshness and migration/rollback behavior. None is needed to preserve behavior in this extraction. Rollback is the inverse source move; no data rollback exists or is required. Keep this fresh clone/branch separate from active THE-263.

## Verification

- RED: `node --experimental-strip-types --test test/provider-neutral-streams.test.ts` failed both new parent cases: forbidden legacy module loading in the native child suites, and missing neutral API. The child runner clears inherited `NODE_TEST_CONTEXT` and asserts a nonzero passing-test count so it cannot silently skip execution.
- GREEN: the same focused command passes both cases after extraction, including 11 existing native consumer/invoker and managed-delivery suites under the module/fetch refusal harness. All six offline pinned contracts pass.
- The first default-concurrency `npm run check` reached 12,465 passes and 45 skips; one unchanged 20 ms discovery timeout fixture expired during credential setup instead of transport (two failure records including its parent). The unchanged discovery suite then passed 21/21 in isolation. No discovery code, assertions or deadlines were changed.
- Full same-gates validation with Node test concurrency 4 passed: strict type checks, lint, all 12,512 tests (12,467 passed, 45 optional integrations skipped, zero failed/cancelled), planning/link/contract/fixture-secret scan and all six pinned schema checks. Command: `npm run typecheck && npm run lint && node --experimental-strip-types --test-concurrency=4 --test test/*.test.ts && python3 scripts/check.py && npm run compatibility:check`.
- Independent staged review found no actionable correctness issue and independently compared the four moved implementations. Exact-head PR readback/COMMENT review and canonical CI remain delivery gates; local optional integrations are not claimed executed. No production verification or total zero-request claim is made.
