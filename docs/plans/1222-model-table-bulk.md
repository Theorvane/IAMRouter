# Accessible model table and bulk enablement

## Issue and problem

- Issue: [#1222](https://github.com/Theorvane/IAMRouter/issues/1222).
- Models renders provider-grouped lists with row selection and bulk actions, but lacks a flat semantic table, global filtered select-all with mixed state, and selected/matching/total counts.
- The shared controller runs in the built-in workspace and React console; composition must retain native semantics and the existing design-system primitives.

## Scope and expected behavior

- Render a flat semantic table with caption, scoped headers, model/provider/account information, row selection and independent persisted enabled state.
- Filter by model, provider and account text. Select-all affects filter-matching rows only, including matches beyond the initial 50 rendered rows, exposes native indeterminate and ARIA mixed state, and reports selected/matching/total counts. Hidden selections remain explicit in the count; clearing selection is available.
- Reuse the existing activate/deactivate bulk actions and serialized write lane, preserving explicit saved bounds and using the server-owned bounded defaults for new registrations. Disabled/unavailable accounts cannot be bulk enabled; saved registrations can still be disabled.
- Preserve the existing 128-model request batches and server limits; bound visible rendering with an explicit Show all control. Do not automatically retry writes or bypass server admission. Stop at the first failure, refresh authoritative state, and retain unconfirmed selections for an explicit subsequent action.
- No new permissions, API, SQL, upstream calls, pricing assumptions or audit paths. Existing server IAM, CSRF, model CAS and limits remain authoritative.
- Out of scope: replacing all native controls with Radix, redesigning unrelated views, atomic multi-model transactions and production deployment.

## Design

- Reuse shared DOM factories for both surfaces and React design-system primitives for concrete composition gaps found in the audit. Keep controllers serializable and text-only under CSP.
- Selection uses stable saved IDs or account/upstream identities, not display text. Publish state only after readback confirms the intended binding and enabled state.
- Audit shared tables/forms and React Radix wrappers/usages for invalid nesting, lost labels, mixed-state indicators and keyboard/focus behavior; record findings and evidence rather than claiming a complete accessibility certification.
- Dependency: #1220 merged to upstream main `7b8461140aa69d656886e917b496cedd8bbf53dc`. The isolated follow-up was applied to that verified main with three-way reconciliation; both controllers/styles and mounting paths are retained and verified together.
- Update acceptance, self-service contract and verification documentation. No new domain term or costly architectural decision is introduced.

## TDD plan

- First failures: semantic table/header structure, filtered select-all mixed state/count and preservation of hidden selection.
- Additional cases: saved disable preserving bounds, discovered enable defaults, 128-row batch bound, no-op rows, partial failure/readback mismatch, 401 cancellation, read-only denial and unavailable accounts.
- Add focused regressions for concrete shared/Radix composition findings before fixing production code.
- Run targeted controller/design-system tests, both TypeScript projects, all management builds and `npm run check`.

## Delivery

1. Verify idle workspace and preserve unrelated AppleDouble metadata and the original branch. Shared Git metadata prevents merge, so use the coordinator-authorized private local clone without object alternates and apply the exported commit to verified upstream main.
2. Branch from verified current upstream main; add this plan before implementation.
3. Record red/green evidence, implement shared selection and bounded operations, and fix audited composition gaps.
4. Verify both authenticated surfaces with keyboard selection, filters, mixed state and bulk success/failure; record English evidence and remaining production/screen-reader gaps.
5. Reconcile #1220, open a separate PR, and own it through CI and independent review readiness without approving, merging or deploying.

Risks: a server admission window can reject a bulk operation partway through; the UI must preserve confirmed state and explain partial completion. Full model replacement remains separate from enablement and must retain current CAS behavior. Rollback is the isolated UI commit; no data migration is required.

## Review follow-up 6489307338

Reproduce the two P3 findings before changing production code: replace a selected catalog-only row and require zero selection in both the live count and action bar; finish a held discovery while the table scroll region owns keyboard focus and require focus and horizontal position to survive. Synchronize selection before publishing the table and reuse the existing keyed-focus mechanism for the scroll region. Verify successful and failed background discovery, outside-focus protection, and both native browser surfaces, then rerun the full gate and request exact-head re-review.

The owner reiterated the flat table and provider filter requirement during this follow-up. Retain the existing single table, provider column, provider filter, search and on/off filters. Add visible bilingual guidance that filtered select-all affects matches while bulk actions affect all selected rows, including hidden selections, and verify the combined provider/search/hidden-selection flow before final re-review.
