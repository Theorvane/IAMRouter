# Saved-model limit and bulk removal verification (#1225)

Checked on 2026-12-24 in headless Chrome with real mouse and keyboard input, in the built-in console and the React workspace, at 1440×900 and 390×844. The database was a disposable PGlite instance and the only upstream was a synthetic loopback server. No provider was contacted and nothing was deployed.

## Reproduce

Run `node --experimental-strip-types scripts/self-service-browser-fixture.ts` and open `http://127.0.0.1:19411/management#models` or `http://127.0.0.1:19411/?view=models`.

- `POST /fixture/catalog?mode=large`: the synthetic provider lists 1,100 models.
- `POST /fixture/store?fill=850`: another administrator replaces the saved models with that many, and ranks the first one in a router.
- `POST /fixture/latency?ms=8`: every query waits 8 ms, as with a separate database host.

## Browser results

Every row passed in both consoles at both sizes. "Shown" means inside the visible part of the page.

| Case | Observed |
| --- | --- |
| 1,132 models selected | Shown: 1,132 are not saved and 1,024 places are left; Turn on is disabled |
| Injected 503, then retry | Shown: 0 of 111 are on; all 111 stayed selected; the retry turned all of them on |
| Limit reached on the server while the page was outdated | Shown: 128 of 212 are on, 84 are not, the limit is 1,024 and 978 are saved; the 84 stayed selected |
| Bulk removal of 850 models, one of them in a router | The question named `filler-1 (Main router)`; 849 were removed in batches and that model stayed |
| Activation after removal | The 85 models still selected were turned on; one removed listed model was offered again and turned on |
| Next step | "Next: create a router" opened Routing |
| Keyboard focus | On Cancel when the question opens, on Dismiss after the removal |
| Read after a bulk action fails, for Turn on, Turn off and Remove | Shown: the saved state could not be confirmed; no counts and no next step; all 11 models stayed selected |
| Playground with 1,024 models and 8 ms per query | Ready in 0.4–0.9 s; a chat was answered |

A Korean, dark, mobile check of the capacity and next-step texts was made in the workspace.

There was no script or content security policy error. The console entries were the injected 503, the expected 409, the fixture's two unreachable providers and its missing favicon.

## Listing time

`GET /v1/models` with a real proxy token, 1,024 saved models, one router and 8 ms per query, measured on the same machine:

| Code | Time | Queries |
| --- | --- | --- |
| Before | 21.0 s | about two per model |
| After | 0.15 s | 11, including authentication and audit |

## Red and green

- Server: the limit reason, `remove`, the in-use refusal and the constant query count failed first (9 queries for 3 models and 123 for 60), then passed.
- Panel: nine tests on the serialized controller failed first, then passed.
- Failed read after a bulk action (review 6489949744): eight cases covering Turn on, Turn off and Remove, with accepted and refused writes, failed first, then passed.
- Lost keyboard focus after a removal was found in the browser and fixed after a failing test. The same loss after a removal whose read fails (review 6490133759) was fixed the same way; focus outside the panel stays there.

## Full check

All parts of `npm run check` passed on a local copy without NAS metadata files: type checking, lint, documents, compatibility, and 12,378 tests with 12,341 passed, 37 skipped and none failed. An earlier run, with the browser checks running at the same time, failed one existing discovery timeout case. That case passed three times alone and in every later full run.

## Not verified

Production data, real providers, native PostgreSQL, screen readers, Safari and Firefox.

## Screenshots

![A selection that does not fit](../../test/fixtures/1225-model-limit/console-desktop-over-limit.png)
![Limit reached during a batch](../../test/fixtures/1225-model-limit/console-mobile-limit-reached.png)
![Removal question with a router in use](../../test/fixtures/1225-model-limit/console-mobile-remove-question.png)
![Result of a bulk removal](../../test/fixtures/1225-model-limit/workspace-desktop-removed.png)
![Next step in Korean](../../test/fixtures/1225-model-limit/workspace-mobile-ko-next-step.png)
![Playground with 1,024 models](../../test/fixtures/1225-model-limit/workspace-desktop-playground-1024.png)
