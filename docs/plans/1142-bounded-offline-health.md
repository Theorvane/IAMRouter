# Bounded offline passive health integration

## Issue and problem

- Issue: #1142. Base: 0b1c7dc42300b69b7fc437f643d61cf3bb8bde8b.
- Item 1399 and Infra 347 e15190 identify uncancellable source reads, an unprotected supplemental file audit, and an incomplete management snapshot boundary.

## Scope and expected behavior

- Integrate synthetic signed evidence only, preserving the reviewed collector, exact scope, original observation timestamps, redaction and fail-closed behavior.
- Bound actual asynchronous source reads with a deadline and AbortSignal. Timeout and caller cancellation withhold late results and cancel the transport capability.
- Provide the canonical server-only management snapshot without renewing approval or evidence times. Compose through existing session/IAM, protected durable management audit and commit fencing in isolated tests.
- Require each evidence reference's presence and format; repeated references are permitted and do not establish independent attestation.
- Exclude operational bootstrap, credentials, source roles, grants, registry, provider access, admission, settlement, merge and deployment.

## Design

- Reuse the item 1399 parser and bound loader, importing the canonical health collector. Retain the synthetic-only guard and pinned public key/binding.
- Keep source cancellation explicit at the transport port; race an uncooperative promise to bound waiting and discard late results. No retry of ambiguous audit writes.
- Reuse existing management audit primitives rather than adding a writable file sink. Operational protected-role and signer/source authority acceptance remain held.
- Contract: `contracts/synthetic-passive-health.md`. No client API/model-discovery/provider adapter change.

## TDD plan

- First red: new synthetic module import fails before implementation.
- Regression red: pending source fails deadline/abort tests before cancellation is added.
- Cover signatures, scope, missing/malformed/repeated evidence references, freshness before and after audit, denied readers, durable audit failure, management session/IAM and redaction.
- Run focused tests, TypeScript, Biome and `npm run check`.

## Delivery

- Publish narrow English PR with red/green evidence and exact source pins; PM arranges independent review.
- Removal of the opt-in library restores prior behavior. No production configuration or persistent operational state changes.

## Reconciled evidence pins

- Main commit: `0b1c7dc42300b69b7fc437f643d61cf3bb8bde8b`; tree: `0fe0c8b0de0f4149e96e0bd0126d7fbabdb3ed95`.
- Item 1399 bundle manifest SHA256: `c4095cf03e59dd08504adb70a9a3c5382da997f0e2af60a2312c7803f58aa48c`; all 30 members verified locally.
- Reused capture SHA256: `a6d28423d73d2d30b8af2a0241966cb4f767561762721fc9958bb5d431e917c8`; binding SHA256: `a400bf957dee01fff7f99e07a5a1a3e03d2c049ef5497ca23555d2d83948be41`. Repository copies adapt imports/strict indexing and add the explicitly scoped lifecycle/snapshot changes; prior review is not claimed for those changes.
- Infra 347 e15190 sanitized REPORT SHA256: `78030bd69e81b764ffeeb4f19a4c02ebec90ed606be3ed8a25dcfec85af2d76b`. Native results remain attributed to that report; this work performs disposable local tests only.

## Red and green evidence

- Initial import failed with `ERR_MODULE_NOT_FOUND` before the candidate modules existed. The unchanged candidate's 11 wrapper tests then passed.
- Deadline/abort regressions reproduced uncancellable pending reads before lifecycle implementation; the pending test was cancelled because no event could settle the source promise.
- Snapshot-expiry regression failed with `120000 !== 100001` before capping returned validity at envelope expiry.
- Fixed-file transport test failed with a missing module before implementation.
- Final review found a post-audit clock race: the new regression returned healthy at clock cutoff 6 after original freshness expired. A final freshness-derived release fence now withholds, uses one clock sample per binding fence, and caps the canonical snapshot accordingly.
- At c0c1246, `npm run check` exited 0: 11836 tests, 11803 passed, 33 skipped, zero failures; strict TypeScript, lint, planning/contract/fixture checks and all six pinned OpenRouter schema checks passed.
- Independent COMMENT review 6317345155 identified staggered contributing-sample expiry. New minimum-count and failure-ratio regressions observed `104999 !== 100001`; canonical management could still commit after the older sample expired (`true !== false`).
- The materializer now caps snapshots at the earliest expiry of samples contributing at materialization, using collector freshness/window bounds. Final wrapper release honors that cap; no aggregate is kept valid solely because the newest observation remains fresh.
- Updated focused suite: 20 passed, zero failed/skipped; includes both staggered scenarios and canonical commit fencing. Run `npm run check` and exact-head CI again for this correction; final results belong in the PR.
