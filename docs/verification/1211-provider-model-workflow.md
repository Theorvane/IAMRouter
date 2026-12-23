# Provider model workflow verification

Verified locally on 2026-12-23 for #1211 / THE-224, from main `5d42681b`. The final model layout follows the owner's clarification: one flat list, with provider/account metadata on each row. Repair PR #1214 remains independent; its SQL grants and server diagnostics are not copied into this branch.

## Red and green evidence

- `node --experimental-strip-types --test test/self-service-panel.test.ts`: the first new regression failed because opening Models issued no discovery request. After implementation all 17 tests passed, including zero implicit registration, checkbox persistence, NVIDIA adapter path, retention of existing registrations, failed versus empty catalogs, explicit retry, read-only and unsupported adapters, router CAS and Playground behavior.
- A second regression failed because the catalog lacked visible cost bounds. The panel now states USD 1 liability per attempt, 32,768 input tokens, 4,096 output tokens and 30 seconds before selection; it distinguishes limits from price estimates and preserves existing definitions.
- Following the owner's layout clarification, the NVIDIA regression failed because no flat accessible model list existed. It now verifies one list with provider metadata and no provider section headings. A final browser pass confirmed interleaved NVIDIA/custom rows sorted by upstream ID, persisted selections and a saved cross-provider priority router.
- The first full check caught unused signup URLs in the serialized built-in provider catalog (`management-jev-config.test.ts`, strict endpoint allowlist). Projecting only kind/name/protocol/auth mechanism/API base path fixed that regression; the focused test passes. No endpoint allowlist was weakened.
- Final `npm run check` passed: 12,238 tests, 12,201 passed, 37 skipped and zero failures, including both TypeScript projects, lint, planning/link/secret checks and pinned OpenRouter schema integrity checks. The serialized built-in script returned HTTP 200 and parsed as JavaScript; legacy workspace and shadcn JS/CSS builds also passed.

## Authenticated browser and HTTP flows

Run `node --experimental-strip-types scripts/self-service-browser-fixture.ts`. This disposable PGlite fixture applies real migrations, uses actual management sessions, CSRF, IAM, encrypted synthetic account custody, management handlers and public gateway handlers. Its only injected inference transport maps explicitly allowlisted synthetic and NVIDIA hostnames to a real loopback HTTP upstream. It never contacts a commercial provider. The generated proxy token and wrapping key live in a private temporary directory removed at shutdown.

| Flow | Observed result |
| --- | --- |
| Automatic catalog | Opening the React Models page discovered `upstream-a` and `upstream-b` from the existing account without clicking Discover or creating registrations. |
| Model selection | Checked both models. Actual database readback contained enabled `model/local-provider/upstream-a` and `model/local-provider/upstream-b`, `/v1` base path and bounded defaults. |
| Router configuration | Routing offered both enabled models as candidates. Saved `router/priority` with stages 0 and 1, weight 1 each, four maximum attempts and 60 seconds total timeout; authoritative generation became 1. |
| External model discovery | Missing and invalid Bearer tokens returned 401. The generated authorized token returned 200 with both enabled model IDs and `router/priority`. |
| External router execution | `POST /v1/chat/completions` with `model: "router/priority"` returned 200 and `Local response from upstream-a`. |
| Controlled fallback | `POST /fixture/failure` made primary chat return HTTP 503. External router chat returned 200 from `upstream-b`; recorded real loopback contacts were primary 503 then fallback 200. |
| Playground | The saved Priority router appeared in live choices. A real test returned `upstream-b`; the visible trace reported primary failure 503/server-error and fallback success, with measured latency and billing unverified. |
| Built-in Korean/dark/mobile | At 390 by 844 pixels, existing enabled selections appeared correctly. Unchecked `upstream-a`, reloaded the whole page and observed it remained unchecked while `upstream-b` remained checked; re-enabling succeeded. |
| NVIDIA account save | In a fresh disposable fixture, saved an NVIDIA NIM account through Providers & Keys at its canonical `https://integrate.api.nvidia.com` origin with a synthetic key. The UI confirmed encrypted/redacted storage. Opening Models automatically displayed its two discovered models with provider/account metadata alongside the existing custom provider. |
| NVIDIA selection and execution | Checked `upstream-a` for the NVIDIA account without entering IDs or runtime fields. DB readback contained enabled `model/acct-nvidia-01/upstream-a` with `/v1` and bounded defaults; external Bearer chat to that model returned 200 through the injected loopback transport. |
| Final flat-list cross-provider flow | Selected NVIDIA `upstream-a` and custom `upstream-b` from the same flat list, saved them as stages 0 and 1 of `router/priority`, and verified authorized external listing (200; missing/invalid tokens 401). Both Playground and external router chat fell back from NVIDIA synthetic HTTP 503 to custom HTTP 200; the browser trace showed both account IDs and measured latency. |
| Origin restriction | An attempted noncanonical NVIDIA origin was rejected with HTTP 400; using its canonical origin succeeded. |
| Read-only authorization | The final React flat list displayed saved models with disabled checkboxes for the separate reader session. An actual CSRF-valid registered-model enablement write from that principal returned HTTP 403. |

Screenshots were visually inspected:

- [Flat model list with NVIDIA and custom provider metadata](../../test/fixtures/provider-model-workflow-1211/workspace-nvidia-models.png)
- [Korean dark mobile catalog](../../test/fixtures/provider-model-workflow-1211/builtin-models-ko-mobile.png)
- [Playground fallback result](../../test/fixtures/provider-model-workflow-1211/playground-fallback.png)

## Production gaps and limits

No production host, database, account, key, proxy token or deployment was changed. Live NVIDIA DNS/TLS, credential validity, catalog contents, inference response shape and billing are not verified by a synthetic transport. Deployed Authelia/SSO and reverse-proxy behavior, corrected #1214 role grants, browser assets and production restart/rollout remain separate verification steps after review and merge.

Automatic discovery runs when Models opens after account save or enable, and when saved state is reloaded; it does not run a background poll or silently enable new upstream catalog additions. Existing management discovery/Playground rate limits still apply. Discovery errors are isolated per account and explicit retry is available. Native, delegated, OAuth/session and parameterized-path adapters remain outside this direct discovery path. Exceptional generated-ID collisions or IDs exceeding 256 characters safely require advanced registration. Existing streaming and Responses limitations remain unchanged.
