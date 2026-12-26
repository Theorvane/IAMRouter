# THE-244 capability and eligibility verification

Issue #1235 / THE-244; independent branch from verified upstream main b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. PR #1234 remains separate at 2ff0a8683f8ed446e381c356ca1dbca6f3c784c0 and is not a source dependency. All work used a fresh local linked worktree and fresh npm dependencies under `/Users/Shared/the-243-local`; no NAS files, branches or objects changed. GitHub access uses command-pinned verified personal sjungwon03.

## Red/green

- `test/model-execution-eligibility.test.ts` first failed because registered projections had no execution object. It now covers declared chat/image, unknown/heuristic compatibility, strict stored JSON, provider non-chat denial, refresh without activation/router mutation and classification changes without rewriting activation.
- Serialized Models failed the new source/I/O/live API/activation/routing labels; Playground failed the malformed `/v1/embeddings` projection case. Routing failed the missing local API label. Each passed after its focused implementation.
- Browser inspection found that the summary counted only chat-compatible enabled rows as “on.” A regression failed on a pre-existing enabled provider image row, then passed when saved activation and chat compatibility were counted separately.
- Model settings failed the explicit operator tool-allowance label/hint before the copy change; stored capabilities remain the same request allowance and are not provider evidence.
- Final classifier/Models/Playground/projection suites: **128 passed**, zero failures/skips. Native self-service/ranking/projection suites: **83 passed**, zero failures/skips; they include actual compatible API count/filter/catalog and separate console/gateway metadata cases, with added execution-state assertions.

Initial full `npm run check`: **12403 passed / 38 skipped / zero failed**, 372.383 seconds, plus both type checks, lint, planning/link/secret scan and all six pinned OpenRouter schema checks. A frozen-head full run and hosted results are reported in the PR after finalization; later changes are the covered tool-allowance clarification and evidence/documentation.

## Actual browser and API behavior

[Receipts and reproduction](../../test/fixtures/capability-eligibility-1235/README.md) use the Orca browser and a disposable real database/session/CSRF/IAM fixture, with synthetic loopback transport only. Both imported console surfaces and the shipped serialized `/management` script were exercised at desktop/mobile sizes, English/Korean. Successful synthetic chat, unknown confirmation via keyboard, model activation without router mutation, router saves without model mutation, current catalog/Playground equality and absence of model activation controls on Routing/Playground are recorded. Root scroll width remains 390 at a 390-pixel viewport; existing table scrolling remains. Provider image chat returned 400 and embeddings 404 with zero upstream contacts for denied calls. No browser JavaScript errors were observed.

## Baseline preservation

The committed opt-in fixture runs with:

```sh
IAMROUTER_MIGRATION_TEST_SOCKET=/tmp/iamrouter-the243-socket \
IAMROUTER_CAPABILITY_ROLLBACK_BASELINE=/Users/Shared/the-243-local/rollback-b7dbba81 \
node --experimental-strip-types --test test/model-capability-rollback.test.ts
```

Result: **1 passed**, zero failures/skips. The baseline is an actual detached Git checkout whose HEAD must equal b7dbba81389f5eb7be7eb8f03440d3acd161f8bf. Current code saved/edited a synthetic **3357-model / 2218-enabled / 34-account** configuration and `router/custom-1` with **all 2218 ordered candidates**. Baseline listing, settings edit, disable/re-enable and router resave retained exact model/router JSON, order, counts and identical migration sources. Configuration SHA-256: `0a8cf0c378a4251767b941e29a821c0afdd007b1bb050373fc8b3cdf256c0ace`. This is not a live export or count measurement; older 755c53a6 cannot preserve the router above its 1024-candidate limit.

## Remaining boundaries and THE-245 dependency

Execution eligibility is model-level compatibility, not account/final-provider/IAM/health/limits/reservation authority or upstream feature certification. Unknown/heuristic compatibility and provider non-chat denial remain Phase 1 behavior. Freshness/TTL, disappeared inventory, cache eviction, account recreation and console/gateway-role visibility retain current behavior and remain policy work; no provider freshness guarantee is invented. PR #1234's separate optional-query reliability fix is not silently included.

THE-245 can use the explicit distinction and proposed DTO, but must extend the closed chat-only endpoint/eligibility contract, coordinate old-client behavior and separate non-chat persistence/old-reader exclusion before execution. Compatible embedding family/dimensions, registered provider/model admission, IAM, limits/reservations, secrets, mandatory audit/usage and replay remain independent prerequisites. No embeddings or other non-chat execution is enabled here. No production/LXC 125 access, approval, merge or deployment occurred; independent review and passing exact-head CI remain review gates.

## Merged metadata baseline integration

The branch incorporates verified main 97b983a48280caab13349bddc6f5cc97c7460cbe after PR #1234 merged. Only adjacent documentation sections needed conflict resolution; both contracts are retained. The production diff against main remains the execution projection and consumers, with optional metadata recovery unchanged from main. Full checks, native integration and isolated b7dbba81 rollback are rerun on the resulting frozen head; exact results and independent re-review are recorded in the PR.
