# Authorized health and reservation readback

## Issue and problem

- Issue: #1138. Fresh main: 772d35fb22615784abc5de73a9fb284256f7234d; no open PRs at reconciliation.
- THE-18 reservations, THE-29/THE-30 health collector and THE-59 policy validation are complete library contracts. THE-21 and THE-183 management work remains active. Existing dashboards honestly report unavailable health and quotas.
- Existing usage/configuration permissions do not authorize disclosure of operational health or reservation policy.

## Scope and expected behavior

- Add authenticated built-in management GET readbacks with explicit `health:Read` on `health-destination:<id>` and `reservations:ReadSelf` on the exact authenticated `principal:<id>`. Cross-principal readback is excluded; no production grants or role changes.
- Health uses an optional trusted approved-evidence loader and the existing health policy contract. Absent, expired, stale, mismatched or malformed evidence returns unavailable, never optimistic health.
- Reservation policy, current UTC-window admitted count and exact monetary exposure come from existing durable reservation tables, scoped to the authenticated principal. No remaining/available budget or admission guarantee is inferred.
- Await audit of access/denial before exposing results. Return only redacted bounded fields; no origin, model mapping, secret reference, owner token, request binding, content or settlement evidence.

## Design

- Reuse built-in session/current IAM, mandatory durable management audit and commit guards; add a small read-only service and optional trusted health port. Existing management authentication is not a grant.
- Read reservation state in one SQL statement, retaining unresolved exposure across windows and settled debit only in the current window, exactly as admission does. Validate policy with THE-59 parser. Report missing/expired policy or incompatible historical currency/window layout as unavailable.
- Coordinator confirmed stricter independent permissions in message msg_d47c3eb531cf; no new production grants are authorized. No held admission bridge, items 348/349, settlement/grant policy, provider call or production change.
- Operating contract: `contracts/management-readback.md`; PRD, architecture and acceptance receive bounded behavior/gate notes. OpenRouter client, discovery and adapter contracts do not change.
- Infra must separately provision approved scoped grants, trusted health wiring and narrow database privileges, then verify actual private ingress and operational evidence. No UI readiness or cutover acceptance is claimed.

## TDD plan

- First red: synthetic management normal-entry readback tests expect permission denial 403 but receive 404 before wiring; their authorized cases then require 200.
- Cover missing/old evidence, explicit/default Deny, revoked/inactive session, exact principal isolation, forbidden target query, audit failure, zero limits/count, blocked policy, retained old-window liability and current settled debit, stale policy, malformed database evidence and exact decimals.
- Smallest implementation: service validation and projection, two GET paths through existing session gates, optional health loader threading. No new migrations or admission mutations.
- Run focused tests, format, typecheck and `npm run check`; record red/green and risks in PR.

## Delivery

- Commit with authorized sjungwon03 identity, DCO and Assisted-by: Codex. Open narrow English PR linking this plan and existing Linear scope without closing unrelated work.
- Rollback removes the read paths/optional wiring; durable policy, holds and audit history remain intact. No deployment or merge.
- Monitor exact-head CI and review, fix within scope; PM coordinates separate independent review.

## Verification evidence

- RED: each new normal-entry readback test observed 404 instead of expected 403 before endpoint wiring. The future-observation regression then observed 200 instead of expected 503 before the timestamp check was corrected.
- GREEN: `node --experimental-strip-types --test test/builtin-management-dashboard-api.test.ts` passed all 14 final tests. The health success path uses the existing collector's synthetic passive evidence; remaining cases use bounded malformed/expired fixtures. Four readback cases cover the normal handler and actual loopback socket.
- `npm run check` exited 0: 11,813 tests, 11,780 passes, 33 environment-dependent skips, zero failures; both TypeScript projects, lint, planning/link/contract/fixture checks and six pinned OpenRouter schema checks passed. Final supplementary test/contract documentation changes were separately typechecked and the final 14-test API file passed; production code was unchanged during the full gate.
- `git diff --check` passed. Native production/restricted-role/private-ingress/collector-provenance acceptance was not performed; those gates remain listed in the operating contract.
