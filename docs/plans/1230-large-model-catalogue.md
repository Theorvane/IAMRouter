# Thousands-scale provider model catalogue

## Issue and problem

- Issue: [#1230](https://github.com/Theorvane/IAMRouter/issues/1230); overlaps #1227 and extends #1226.
- Verified remote main is `755c53a64c12bb4484df0192d7c617aaba10361b`, the merge of #1229 head `384651d6b596b66e3fd47acfe3cc7a12bb0df67f`.
- A 1,024-entry count does not bound serialized response size. Existing accepted rows can exceed the management response budget and prevent repair.

## Scope and expected behavior

- Support 2,000 and 5,000 discovered and saved models with bounded reads and writes. Provider registration populates Models; Models controls enablement and Routing controls assignment.
- Preserve account-specific eligibility, IAM, public discovery completeness, audit and limits. Inference remains bounded to 32 attempts.
- No live provider calls, credential reads, copied source, destructive migrations, merge or deployment.

## Design

- Add bounded management catalogue pages and search/filter support; keep finite catalogue and router bounds separate from execution attempts. Batch mutations retain atomic audit and existing defaults/settings.
- Preserve disappeared rows and operator enablement during refresh. Never infer routing assignment from discovery.
- Keep public `/v1/models` unpaged and complete for the caller, with an explicit finite byte budget that is verified at 5,000 entries.
- PM reporting checkpoint approved continuation, including complete public-list and downgrade evidence requirements.
- Reference only: authorized FreeLLMAPI checkout `/Users/jungwon/workspace/freellmapi-deploy/source`, revision `cd65d6485788dfc7828f06c1147cdea207b28322`, MIT license (`LICENSE:1-21`). `server/src/routes/models.ts:480-504` lists persisted rows without pagination; `services/model-listing.ts:94-194` derives public model listings from stored rows. `services/custom-model-sync.ts:18-19` preserves disappeared models. `services/builtin-model-discovery.ts:166-193` inserts discoveries and fallback entries; IAMRouter deliberately keeps assignment separate.
- Bounds: 8,192 saved/discovered models and candidates per router, 100 management definitions per page, unchanged 256-entry model mutation envelopes and a 4 MiB router Save envelope. The existing shared 16 MiB pre-authentication request reservation cap remains unchanged. Legacy full saved-model responses retain their shape with a 16 MiB envelope; callable management lists use 4 MiB. Upstream discovery retains its 8 MiB body bound and rejects count overflow.
- Deployed baseline: PM supplied Infra verification for `755c53a64c12bb4484df0192d7c617aaba10361b`, Orca item 1740 event e20691, including version/authentication checks and isolated 33-/1,024-model round trips. This worker did not access the deployment. Source findings are recorded in [the reference report](../research/1230-freellmapi-model-catalogue.md).

## TDD plan

- First reproduce large saved-catalogue and router rejection through public boundaries; record expected failures before implementation.
- Cover paging/search/filter completeness, oversized rows, failed discovery and refresh, disappeared models, enable/disable/removal, account-specific and IAM denial, unauthenticated bounds, and audit failure.
- Exercise both consoles at desktop/mobile sizes with a local fake provider. Measure discovery/API/page durations at 2,000 and 5,000 models.
- Run focused tests and `npm run check`, recording failures and skips accurately.

## Delivery

### Independent review follow-up (PR review 6494847955)

- Reproduce all three blocking P2s before fixes: a maximum-width 5,000-model discovery response through the real authenticated socket, complete 5,000/8,192-ID selection events through audit history/CSV/client download, and weighted planning work at 8,192 candidates with one attempt.
- Discovery receives the same finite 4 MiB response envelope as model/router reads, without changing its existing request/body/authentication gates or truncating results.
- Audit history retains complete events and principal/filter/keyset validation. Use a single bounded SQL query with a byte-budgeted prefix plus one continuation probe; target 3 MiB of events inside a 4 MiB JSON/CSV transport/client envelope and an 8 MiB aggregate audit-download limit; usage downloads remain 2 MiB. Preserve a continuation when bytes limit a page before its row limit. This avoids transferring a full 100-event page of large evidence to the application.
- Replace repeated weighted-pool scans with a weighted prefix-sum tree for supported integer weights, preserving deterministic weighted-without-replacement ordering, every eligible candidate and full-scope liability. Preserve the legacy numeric behavior for noninteger/overflow inputs outside normal registered-weight bounds. Verify operation counts and full permutation equivalence, not a flaky wall-clock assertion.
- Document that new paged assets cannot load against old servers; downgrade requires matching assets/server and a compatible-page recovery route. Keep response buffering separate from the unchanged preauthentication request reservation.
- Re-run focused success/denial/failure cases and the full gate; publish a new full SHA for independent re-review before declaring readiness.

- Update PRD, acceptance, architecture, self-service contract and OpenRouter compatibility documentation for changed behavior.
- Publish a signed issue-numbered PR; send PM full head, URL and timing/test evidence for independent exact-head review. Own fixes and CI; never approve, merge or deploy.
- Rollback is non-destructive: retain all database rows. At `7ca51541`, routers above **32** candidates or priority 128 close as unreadable; at the deployed `755c53a6`, the limits are 1,024 candidates and priority 1,023. Both retain 5,000 model rows when reading them, but reject further creates above their 1,024 saved-entry ceiling. The older management transport can refuse oversized full model lists, making UI repair inaccessible. No schema rollback is needed. Export definitions and router JSON, preflight counts/priorities/bytes, and explicitly reduce configuration only after an owner decision; replacing an unreadable router without the export would lose its original membership. Prefer rolling forward to restore access.
- Drain and inspect durable reservations before downgrade: both older builds reject stored candidate bindings above 1,024, preventing their normal settlement/reconciliation until compatible code is restored. Preserve binding, attempt, liability and usage rows; never truncate them. Larger aggregate router payloads may also become uneditable under the older 1 MiB Save envelope. Unassigned OpenRouter inventory must remain disabled; the new runtime independently rejects missing/mismatched final-provider bindings, while older builds do not contain that new guard. Do not enable or edit such inventory under an old build. Rollback is unsupported until these preflight conditions are satisfied; no automated data reduction is authorized.

### Second independent follow-up (6495382605)

Reuse the existing audit review controller in the React workspace to expose current-page Previous/Next, complete event details and authorized server CSV download, with cancellation and denial invalidation. Reproduce the missing controls with three maximum-width selection events in the real browser before the change, then traverse both consoles at desktop/mobile sizes. Index resolved models once with first-match semantics before complete liability construction; instrument ID reads in an 8,192-candidate monetary-policy request and assert full bindings/slots with one attempt. Fix the optional extreme-integer NaN draw regression without changing supported weighted probabilities. The SQL byte window still sizes at most 101 rows and is a returned-row bound, not an early-stop database-work bound; retain that measured limitation explicitly. No schema or data reduction is involved.
