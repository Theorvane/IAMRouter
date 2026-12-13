# Supervised management HTTPS origin

## Issue and problem

- Issue: #1152.
- The #1151 supervisor omits the HTTPS origin required by the built-in environment factory, so the admitted management workload cannot use that factory.

## Scope and expected behavior

- Require one administrator-owned `managementOrigin` in strict version1 configuration and forward it unchanged as `OPENGRANTER_MANAGEMENT_ORIGIN`.
- Accept only an exact canonical HTTPS origin of at most 2048 characters. Missing, malformed, normalized, credential-bearing, path, query and fragment inputs deny before admission.
- Preserve exact Host and HTTPS request checks, generated PG identity, fixed launch commands, lock-loss withdrawal and independent fencing.
- No production use, deployment, LXC, provider calls, credentials, grants, SSO, chat or optional writer changes.

## Design

- Reuse the built-in management origin validator inside the strict configuration schema; add only the one nonsecret environment value.
- Arbitrary environment maps and embedded hardcoded origins would bypass the bounded administrator contract and are excluded.
- No new domain term or costly architectural decision is needed. Actual approved origin, proxy/TLS mapping and production authority remain Infra inputs.
- Update `contracts/offline-supervision.md` and the PRD, architecture and acceptance summaries.

## TDD plan

- First add exact-origin success and invalid/missing-input cases; run them against the existing schema and record the expected red.
- Make the native synthetic fixture consume the actual built-in environment factory, assert admitted environment equality and exercise management request success and wrong-Host denial through supervised ingress.
- Preserve and run lock-loss, rollback and cleanup failure tests. Test HTTPS request semantics with the actual management handler; the reference internal ingress remains HTTP behind separately approved TLS.
- Run focused tests, synthetic Docker/PostgreSQL acceptance with local immutable image pins, and `npm run check`.

## Delivery

- Issue, canonical-source issue branch, plan, failing regression, minimal implementation, green validation, signed-off commit and reviewable PR.
- Existing supervisor configs without the new required field deliberately fail closed; update protected configuration explicitly before use.
- Report red/green logs, exact source/image/SQL pins, acceptance evidence and review/CI status. No merge or activation is authorized.

## Verification evidence

- Red: `node --experimental-strip-types --test test/offline-supervision-config.test.ts` failed both cases because the existing strict schema rejected the required origin field.
- Green: configuration, supervision and persistent-state tests passed 15/15; factory consumption preserves the exact value and leaves optional writers/signup absent.
- `npm run check` passed: 11829 passed, 35 skipped, zero failures; planning and pinned OpenRouter schema checks passed. Final TypeScript, lint and planning checks also passed after the test diagnostics changed.
- Two consecutive native Docker/PostgreSQL runs passed with local base `sha256:71a14b14bb1677f6415a33166b57945c496836ff33136ffbf593424ae8c0f49d` and PostgreSQL `sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9`: certificate-verified HTTPS bootstrap, exact admitted environment, wrong-Host denial, lock-loss fencing, rollback, all 19 history rows and correlated audit preserved, delegated denials and unconfirmed-cleanup blocking.
- The initial native attempt exceeded the outer Docker command deadline during rollback stop without an inner diagnostic. A bounded rollback-stop assertion was added; both subsequent native runs passed. The cause of that initial harness timeout is unproven; retain the failure log with the passing receipts rather than treating it as successful evidence.
- Evidence directory: `/Users/jungwon/.orca/artifacts/item1420-1152-management-origin`; independent repeat: the sibling `item1420-1152-management-origin-repeat` directory. These are synthetic artifacts, never production release or activation authority.
