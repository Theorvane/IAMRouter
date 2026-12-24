# Router capacity verification (#1228)

Baseline: upstream main 7ca51541fd59fc20e757289b89a198c1d9fa11e0, containing merged #1224 (8523d177f618256ab545f93f808e8d924769c96e) and #1226. GitHub identity was verified as sjungwon03 with a command-scoped personal token; the original NAS checkout was untouched. Implementation uses an independent HTTPS clone without alternates.

## Cross-layer map

Self-service Save and stored reads capped candidates at 32 and priorities at 128. The serialized panel capped read/add capacity at 32. Owned configuration, dry-run, settings decoding and registration/editors independently capped candidates at 128. Storage is JSON and needs no migration. The planner already filters eligibility before ordering and caps actual attempts after selection; runtime algorithms and IAM/reservation/usage behavior are unchanged. Providers and routes retain their separate 128 limits; self-service request/response byte bounds and Jev payload bounds are unchanged. Owned dry-run admission and parsing now share the existing 256 KiB configuration/Save bound; the old 64 KiB bound rejected a representative 1024-candidate draft before planning. A socket regression failed with 403 before this change and passes with two planned attempts, a viewer denial and an oversized-body rejection.

## Red and green

The initial command below failed all three new capacity/bulk cases: Save rejected 33 and 1024 candidates, and the bulk control was absent. After implementation, all three passed. Further focused regressions cover authenticated management Save/read at both capacities, owned configuration persistence and browser-client decoding, filtered bulk addition, validation boundaries, and weighted selection beyond index 32.

`node --experimental-strip-types --test --test-name-pattern="router capacity|router bulk addition" test/self-service-ranking.test.ts test/model-router-panel.test.ts`

Runtime tests use real Bearer tokens, IAM and a disposable database with synthetic provider transport. With 33 and 1024 configured candidates, provider failures stop after two calls; disabling all earlier models allows exactly the last candidate to execute. Weighted selection chooses candidate 33 on its first attempt with a deterministic random source. Validation rejects 1025 candidates, priority 1024, attempts 33, empty candidates and excessive deadlines; legacy defaults remain four attempts and 60000 ms. Existing authorization, fallback and legacy stored-row regressions remain in the suite.

## Browser

Run `node --experimental-strip-types scripts/self-service-browser-fixture.ts`. Seed with `POST /fixture/store?fill=33` or `fill=1024`; open `/management#routing` or `/?view=routing`. Both surfaces use real management sessions and CSRF. Click Add all matching models, then Save. Both surfaces completed 33- and 1024-candidate saves. Fixture evidence independently confirmed workspace counts 33/1024 and the built-in count 1024; the final priority was 1023 and maxAttempts stayed four. The workspace loaded all 1024 saved ranks and had no horizontal page overflow at 390×844.

![Workspace mobile with 1024 saved candidates](../../test/fixtures/1228-router-cap/workspace-mobile-1024.png)

## Limits

No live provider, production data, production PostgreSQL, rollout, merge or deployment was used. Existing byte bounds mean very long IDs or many maximum-sized routers can still exceed HTTP limits. Large Jev inputs remain subject to their existing size/latency bounds and configured fallback. Rollback to the earlier validators makes larger stored routers unreadable until repaired.

## Full validation

The first full npm run check passed: 12,388 tests, 12,351 passed, 37 skipped, zero failed; type checking, lint, planning/contract checks and all six pinned OpenRouter schema integrity checks passed. After the additional dry-run byte-bound regression and fix, the full gate is rerun on the integrated head before readiness.

Final UI review reproduced the old Allow all label on a 1,024-candidate router. Its regression failed before the label was changed to Allow up to 32 tries; the control is disabled at 32 attempts and the Save test verifies that bound.

## Maximum identifiers and independent review follow-up

Supersedes the earlier byte-bound caveat: a measured self-service Save of 1024 256-character IDs is 304136 bytes, above the old 262144-byte bound; a representative owned candidate array with maximum-length identifiers is 1169338 bytes, above the former UI response bound. New authenticated socket regressions save/read/edit/save again for one 1024-by-256 router and four 1024-by-36 routers, using compact initial input and fully expanded editor resubmission. A compact 20-router request under 1 MiB is rejected before mutation when its expanded editable form would exceed the bound. Its first red result was an accepted write followed by a 503 response, proving why transport increases alone were insufficient. Visible error reason is router_payload_too_large.

Router Save is now bounded at 1 MiB, with precommit expanded-form validation; owned configuration/dry-run requests and routing/catalog responses are bounded at 4 MiB. Response and Content-Length admission remain bounded, and unrelated API request/response limits are preserved. The larger control-plane envelopes increase bounded memory per admitted request; the existing 64-request admission ceiling and deadlines remain.

Jev regressions cover explicit candidate-limit fallback at 256 and 1024, state-limit fallback for long metadata below the option-count boundary, zero transport/secret contact, 255 complete supported options, and full local fallback after eligibility filtering. Structured serialization throws instead of slicing candidate metadata. UI displays 255 eligible models and 32768 complete-state characters; existing configurations remain valid. Official TypeSafe docs were unavailable during this follow-up; no remote Jev capability was inferred and no live request was made.

Independent review also found bulk focus loss; a failing focus regression now passes with focus on the strategy control and an announced model count. Runtime model and rank lookups use snapshot maps. The weighted sampling algorithm retains its existing bounded quadratic work to preserve selection behavior; this minor performance observation is not claimed resolved.

Rollback requires a compatible revision first: an older build closes any self-service router above 32 candidates, while an owned route above the old 128-candidate boundary makes the entire owned revision unreadable. New larger envelopes may also be refused by old transports. No rollback, merge or deployment was performed.

The first maximum-identifier full run caught the fixed browser public-source closure rejecting a server-directory constants import. The pure envelope constants were moved into the permitted public management source tree; the allowlist was not widened. All three canonical browser-artifact build regressions then passed.

## Second independent review: owned envelopes and preauthentication memory

The reviewer reproduced a 4194284-byte compact owned create whose 4194571-byte readback exceeded 4 MiB. New prewrite validation measures the normalized read form with actual immutable provenance and widest publication metadata, and the editable Save form. Public HTTP/service/client regressions cover 4194303, 4194304 and 4194305 expanded bytes: below/at remain readable, edit and Save again; above returns 400 with zero revision rows and unchanged publication. A subsequent small valid create receives revision 1, proving refusal occurred before INSERT consumed an identity. The red test accepted the over-limit create with 201; all three now pass.

The unauthenticated raw request-buffer bound is restored from the expanded naive 64×4 MiB=256 MiB to 16 MiB per listener by reserving Content-Length before reading a body, alongside the existing 64-request ceiling. A real socket regression holds four 4 MiB anonymous uploads at the exact 16 MiB reservation bound and rejects a fifth tiny body before the handler runs. Completing one request with a handler failure releases its reservation and permits a subsequent request. This test failed with 200 for the fifth request before the aggregate cap; it now passes. The figure concerns buffered request bodies, not whole-process RSS or authenticated response buffers.

A corrupted-storage regression reproduced the snapshot map selecting the second duplicate definition instead of the prior first match. The map now keeps its first entry, and the public Bearer gateway invokes the first upstream again. All five new targeted boundary/corruption/memory cases pass.

The publication path also validates the existing revision before changing its pointer. A fixture representing an older oversized stored revision reproduced an unsafe successful publish; the regression now rejects it with 400 and preserves publication. Complete affected test files passed 52 tests after isolating the provider fixture used by the maximum-identifier cases.
