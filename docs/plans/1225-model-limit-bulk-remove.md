# Explain the saved-model limit and allow bulk removal

## Issue and problem

- Issue: [#1225](https://github.com/Theorvane/IAMRouter/issues/1225) (Linear THE-234). Builds on #1222.
- Problem and affected users: an owner who turns on every model reaches the limit of 1,024 saved models and is told that somebody else changed the configuration, far above the visible area. Turning models off frees nothing, removal works one model at a time, and with 1,024 saved models the Playground cannot load on a database with ordinary latency.
- Current behavior and evidence: `activate` and `create` in `src/gateway/self-service-models.ts` throw a 409 without a reason. `resolve()` in `src/gateway/self-service-runtime.ts` runs two queries for every listed alias, one after another. Reproduced on `main` `7b846114`.

## Scope and expected behavior

- In scope: a limit reason and reported limit, capacity shown before an action, results in the bulk bar, bulk removal, the in-use rule on the server, one set of shared checks per listing, and the next step after activation.
- Out of scope: raising the limit (management responses are capped at 1 MiB, and very long definitions can already pass that cap; see [#1227](https://github.com/Theorvane/IAMRouter/issues/1227)), changing routers as a side effect of removal, batching the per-account reads of a listing.
- User-visible behavior: see acceptance scenarios for #1225.
- Permission, secret, usage, and audit effects: removal needs `routing:WriteConfiguration`, the same as activation, and writes one `model:remove` audit row per model in the same transaction. Listing still evaluates every model, router and provider permission for each entry.

## Design

- `model_limit_reached` and `model_in_router` are closed reason codes on the existing 409 response. `GET /management/v1/registered-models` adds `limit`.
- `{action:"remove",ids}` takes 1–256 IDs and is all or nothing. It holds the configuration lock that router saves also take, so a model cannot be ranked and removed at the same time. The single `delete` action applies the same in-use rule.
- `loadDefinitions()` reads the catalog aliases and the published configuration once and passes the reserved aliases to `resolve()`. Only a listing passes a snapshot. A chat request still loads everything itself on every resolution.
- The panel keeps one result region inside the sticky bar. Every action on the Models page reports there, and a bulk action releases only the models that the readback confirmed. When the readback itself fails, nothing is counted or confirmed and the whole selection stays.
- Removal reads the routers again before it asks, names the routers in use and leaves those models out. The server decides again.
- Already saved models are sent before new ones, so a full store still turns on what it can.
- Alternatives considered: removing models from routers automatically, rejected because it changes rankings silently; a larger limit, rejected because of the response cap.
- Open decisions and dependencies: none. #1224 must land first.

## TDD plan

- First red tests: limit reason and reported limit; atomic audited removal with the in-use refusal; a listing whose query count is equal for 3 and 60 models while a denied model and a reserved alias stay closed.
- Panel tests on the serialized controller: capacity before sending, a limit reached during a batch, a retry after a failure, removal with a model in a router, activation after removal, the next step, both languages.
- Full check: `npm run check`, then the browser fixture on desktop and mobile in both consoles.

## Delivery

- Implementation steps: server, listing, panel, both consoles, documents, browser evidence.
- Risks and rollback or recovery: no migration. Reverting restores the old behavior; removed models stay removed and can be turned on again.
- Verification evidence: [`docs/verification/1225-model-limit-bulk-remove.md`](../verification/1225-model-limit-bulk-remove.md).
