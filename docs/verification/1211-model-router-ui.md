# Slice 2 browser verification (#1211 / THE-224)

## Boundary and setup

Verified locally on 2026-12-23 KST. The stacked branch starts at reviewed PR #1212 head `9a117e5f`; that head is unchanged. No production host, database, stored credential or live provider was contacted or modified.

Run `node --experimental-strip-types scripts/self-service-browser-fixture.ts` from the checkout. It binds only `127.0.0.1:19411`, applies the real migrations to disposable PGlite, creates an encrypted synthetic provider account and a real management session, and runs the actual self-service and public gateway handlers. The development HTTP bridge maps that preauthenticated session to the HTTPS management origin, preserves incoming CSRF checks, and maps only the injected upstream transport to an actual loopback HTTP provider. Public DNS/TLS pinning remains production behavior; this fixture does not certify live DNS/TLS or a deployed reverse proxy. Its random wrapping key and generated proxy token remain in a private temporary directory removed on shutdown.

Open `/?view=models` for the React workspace and `/?surface=builtin&view=routing&theme=dark` for the built-in console. `locale=ko`, `theme=dark` and a 390×844 viewport provide the mobile language/theme inspection. `POST /fixture/failure` makes `upstream-a` return HTTP 503; `GET /fixture/evidence` exposes synthetic model/router definitions and non-secret upstream contact metadata. These fixture endpoints are never composed into production.

## Executed browser flows

| Flow | Observed result |
| --- | --- |
| Workspace discovery | Returned only `upstream-a` and `upstream-b`; neither was registered automatically. |
| Explicit registration | Registered `model/a` from discovery and `model/b` manually; full page reload read both definitions from the DB. Model bounds and enablement are explicit form fields. |
| Model lifecycle | Updated `model/b` maximum output to 256 and read it back, disabled and re-enabled it, then registered and explicitly confirmed deletion of a disposable model. Final DB readback retained two enabled models and the updated bound. |
| Built-in router selection | Configured and saved `router/priority`, `router/weighted`, `router/latency` and `router/jev` independently, each with the two registered models. Reload retained all four. |
| Ordered/weighted candidates | Priority persisted stages 0 and 1. Weighted persisted both models in stage 0 with weights 1 and 3. |
| Custom router in built-in console | Saved `router/team` with only `model/b`; reload showed its independent candidate set alongside all four built-ins. |
| Cross-tab CAS conflict | Workspace advanced the generation; the stale built-in Save returned conflict and retained the custom draft. Explicit discard/reload and reapplication then succeeded. |
| Workspace live Playground | `router/priority` returned `Local response from upstream-b`; trace showed `model/a` failed with HTTP 503 and `model/b` succeeded, including provider, reason and latency. Billing remained unverified. |
| Built-in live Playground | Same real failover and assistant output; live inference is separate from the dry-run planner. Keyboard activation was also verified at the mobile viewport. |
| External Bearer path | Actual `POST /v1/chat/completions`: missing token 401, invalid token 401, issued authorized token 200 with model `router/priority` and backup assistant output. |
| Responsive layout | English light workspace, English dark built-in mobile, and Korean dark workspace mobile inspected. Both mobile documents reported `innerWidth = scrollWidth = 390`; API examples wrap without horizontal overflow. |

Screenshots contain only synthetic fixture identities, prompt and output:

- [Workspace live result](../../test/fixtures/self-service-ui-1211/workspace-live-en-light.png)
- [Built-in mobile live result](../../test/fixtures/self-service-ui-1211/builtin-live-en-dark-mobile.png)
- [Korean mobile router editor](../../test/fixtures/self-service-ui-1211/workspace-routing-ko-dark-mobile.png)

## Automated evidence

Initial red: `node --experimental-strip-types --test test/self-service-panel.test.ts` failed because the controller module did not exist. Subsequent regression red reproduced misleading accepted-write/readback messaging and an unchanged saved-state indicator; both passed after their fixes. The React request adapter separately failed as a missing module before implementation; its test verifies private JSON headers for reads and mutations, abort propagation and session-owned CSRF. The built-in serialized URL allowlist initially rejected the new external-client example; the test now explicitly permits that informational base URL while retaining its fixed URL/CSP restrictions.

Final self-review added a red/green assertion that the built-in Playground header describes live inference and separate simulation when live capability is present, rather than retaining the earlier dry-run-only subtitle. Both English and Korean descriptions are capability-aware; the legacy simulation-only description remains when live execution is unavailable.

The focused controller, request and dashboard lifecycle suites contain 11 passing tests, covering registration/bounds, independent candidates/order/weights, CAS conflict retention, live request/trace projection, denial/session expiry, disposal, accepted-write uncertainty and immediate dirty state. `npm run check` passed: 12,230 tests, 12,193 passed, 37 skipped, zero failures, plus strict type checks, lint, planning/link/fixture secret checks and all six pinned compatibility checks. Standalone final type/lint/planning checks and catalog, workspace and React/Tailwind browser builds also passed. CI is recorded in the PR.

## Independent review 6464102197 follow-up

All three P2 findings were reproduced with committed public-boundary regressions before the fix: the controller suite had nine passing original cases and three expected failures for disabled read-only navigation, stale live selection, and lost focus. After the fixes, all 15 focused controller/request/dashboard tests pass, including valid-selection retention and avoiding focus theft when an asynchronous operation finishes after the user leaves the panel.

The disposable fixture now offers `role=reader`, authenticated as a separate real principal with `routing:ReadConfiguration` and no configuration write permission. In both browser surfaces, selecting `router/weighted` from `router/priority` returned `active: Router`, displayed the weighted definition, and retained disabled Strategy and Save controls; an actual attempted write returned HTTP 403.

Sequential keyboard verification passed in both surfaces: changing Strategy retained `active: Strategy` and value `weighted`; Tab moved to Router enabled. Enter on Add model/a focused its new stage field; Enter on Move up retained the move button; Enter on Remove moved to the surviving model/b stage; Enter on Save restored Save routers after the asynchronous readback. Router navigation likewise retained its selector. No focus restoration occurs after disposal or when the user has focused an outside control.

Both Playgrounds first ran model/a successfully, then a separate authenticated API session deleted model/a. Keyboard-triggered Reload selected model/b, cleared the old output, updated the API example and retained focus on Reload; the next live request returned `Local response from upstream-b`. After removing all router definitions and disabling the last model, both reported an empty selection, zero options, no stale output and disabled Run live test. No production service or credential was used.

Full-check, build, final head and CI results for this additive follow-up are recorded in the PR and THE-224. Backend PR #1212 remains unchanged.

An additional red/green assertion verifies that an empty enabled choice set uses the API example placeholder even when disabled definitions remain in the response; the example must not resurrect a disabled ID. Both the first and final full checks passed 12,234 tests, 12,197 passed, 37 skipped and zero failures, alongside static/planning/compatibility checks. Final catalog, workspace and React/Tailwind builds passed, and both browsers verified the placeholder with a disabled definition still present.

## Remaining rollout prerequisites

PR #1212 and this stacked PR require review and CI before merge. Coordinate the existing migration 021, runtime self-service opt-in, encrypted custody and restricted-role grants, bundle pin refresh and rollout. Then verify the deployed SSO/CSRF/reverse-proxy boundary, real provider discovery/inference, issued production-scoped proxy tokens and billing reconciliation. Live Jev service, native provider protocols, self-service streaming/Responses and additional modalities are not certified by this local fixture. No rollout is authorized by these results.
