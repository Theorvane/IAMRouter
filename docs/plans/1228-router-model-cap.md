# Router model capacity

## Issue and problem

Issue: #1228 (THE-238). Router Save, stored reads and UI reject more than 32 candidates; owned configuration rejects more than 128. Registered model capacity is 1024.

## Scope and expected behavior

Support 1–1024 configured candidates with priorities 0–1023. Preserve old configurations, ranking, eligibility, IAM, audit, liability and fallback. Request attempts remain 1–32; timeouts remain unchanged. Include filtered bulk addition of eligible enabled models. No production writes, deployment or merge.

## Design

Raise configuration boundaries together; keep request budgets separate. Stored JSON needs no migration. Planner already filters eligibility before ordering and truncates only actual attempts. Review PRD, architecture, acceptance and self-service contract together. No unresolved product decisions are introduced.

## TDD plan

First test: save/read 33 and 1024 candidates and execute an eligible model beyond index 32 after early candidates are filtered; expect validation failure before implementation. Cover 1025 rejection, old configurations and bounded attempts. Add UI read/bulk tests before UI edits.

## Delivery

Implement API/storage and UI sequentially; run targeted regressions, npm run check, browser verification and authenticated API fixtures. Report red/green evidence and synthetic-only verification limits in the PR. Rollback restores validation limits and makes larger stored routers unreadable until repaired.

## Verification

See [verification](../verification/1228-router-cap.md) for red/green commands, the cross-layer cap map, authenticated API/runtime and browser evidence, and remaining limits.

## Maximum-identifier and Jev follow-up

A single 1024-candidate router with 256-character model IDs exceeds the prior 256 KiB body bound; owned candidate identifiers can exceed 1 MiB. Add failing authenticated socket/API and UI-decoder regressions before raising only router/configuration/dry-run bounds to bounded values sufficient for one complete maximum-identifier route. Preserve unrelated body bounds and execution controls.

Jev remains a local strategy-specific boundary: at most 255 eligible options and 32768 characters of complete structured state, after eligibility filtering. Exceeding either must retain the full local fallback pool, emit an explicit safe fallback reason, make no Jev secret/network call and never send sliced candidate metadata. Show the boundary in management UI; do not claim live server capacity or change provider limits. Existing configurations remain valid.

## Second independent review follow-up

Validate full owned read/edit envelopes including immutable provenance and widest publication metadata before any INSERT, with below/at/above 4 MiB boundary regressions and no revision/publication mutation on refusal. Preserve first-match behavior when corrupted model definitions repeat an ID. Bound total preauthentication request-body reservations at the original 16 MiB per listener rather than permitting 64 simultaneous 4 MiB buffers; test admission, refusal and release after a failed request. Deliver all fixes together in one push, then hold the head for full local and CI completion.
