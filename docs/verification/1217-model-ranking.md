# Model activation and per-router ranking verification (#1217)

Run against `scripts/self-service-browser-fixture.ts`: a disposable PGlite database, real sessions, CSRF, IAM, encrypted accounts and gateway, with a synthetic upstream. No provider was contacted and no real credential was used. The browser was headless Chromium.

## Journey (built-in console and React workspace)

1. Models: switch on one model, select and bulk-activate two, activate an OpenRouter model (pinned to `groq`), and switch on one more. Models offers no router control.
2. Routing & Fallback: create "Fast", add four models from "On, not ranked in this router" and order them by mouse drag, and three in "Smart" with the arrow keys. Save, then reload; both orders are unchanged.
3. Call `/v1/chat/completions` with each router ID and a proxy token, and read the upstream contacts.

| Router and saved order | All healthy | Failures forced |
| --- | --- | --- |
| Fast: qwen3-32b, gpt-oss-120b, gemini-3-flash, llama-3.3-70b | qwen3-32b | qwen3-32b (503), gpt-oss-120b |
| Smart: gemini-3-pro, qwen3-32b, gemini-3-flash | gemini-3-pro | gemini-3-pro (503), qwen3-32b (503), gemini-3-flash |

Also checked: touch drag at 390 px, no horizontal overflow at 390 and 900 px, Korean, dark theme, a read-only account, and a save conflict between two open consoles that kept the second editor's changes.

## From Models to a router

In both consoles, at 1280 px and at 390 px with touch:

1. Three models were switched on in Models. Opening Routing & Fallback showed them under an existing router with nothing opened and nothing to save.
2. They were added to a new router, the third was moved to first place, and the ranking was saved and reloaded unchanged.
3. The API call went to the first model. With the first two forced to 503, the calls followed the saved order to the third.
4. Switching the first model off in Models sent the next call to the second. Routing kept its place and showed "Skipped: model is off".

## Stored routers without usable entries

- Automated, through a real database and `/v1/chat/completions`: old candidate switches with some or all entries off, damaged rows and repeated IDs. Entries stored as off were never called, affected routers returned 403, other routers and models kept working, and a repairing save removed the old field.
- Browser, both consoles, at 1280 px and at 390 px with touch: an unreadable router was added to the real list response. The screen explained it, and adding a model, turning it on and saving stored a normal router.

| Desktop | Mobile |
| --- | --- |
| ![Unreadable router](../../test/fixtures/1217-model-ranking/routing-unreadable-workspace.png) | ![Unreadable router, mobile](../../test/fixtures/1217-model-ranking/routing-unreadable-mobile.png) |

## Settings, conflicts and provider paths

The synthetic upstream answers chat only at each provider's real path and returns 404 elsewhere. In both consoles:

1. A Groq model switched on from the list was saved with `/openai/v1`, and both routers called `/openai/v1/chat/completions` with status 200.
2. A settings draft with an active backward text selection survived a full refresh with value, focus, range and direction unchanged.
3. A second console (390 px, touch) saved a different output limit and switched the model off. Saving the draft was blocked and showed both values. After "Keep my values" it was saved, and the model stayed off.
4. With the save request held open, every settings field and every ranking control was disabled; both saves then completed. A reload with one incomplete model row kept the previous list and sent no discovery request.

## Screenshots

| | |
| --- | --- |
| ![Models](../../test/fixtures/1217-model-ranking/models-desktop.png) | ![Fast router](../../test/fixtures/1217-model-ranking/routing-fast-desktop.png) |
| ![Smart router](../../test/fixtures/1217-model-ranking/routing-smart-desktop.png) | ![Dragging](../../test/fixtures/1217-model-ranking/routing-dragging-desktop.png) |
| ![Bulk selection and settings](../../test/fixtures/1217-model-ranking/models-bulk-settings-workspace.png) | ![Save conflict](../../test/fixtures/1217-model-ranking/routing-conflict.png) |
| ![Models, Korean mobile](../../test/fixtures/1217-model-ranking/models-mobile-ko.png) | ![Ranking, Korean mobile](../../test/fixtures/1217-model-ranking/routing-mobile-ko.png) |
| ![Settings conflict](../../test/fixtures/1217-model-ranking/settings-conflict-workspace.png) | ![Settings, mobile](../../test/fixtures/1217-model-ranking/settings-mobile.png) |
| ![Models that are on but not ranked](../../test/fixtures/1217-model-ranking/routing-unranked-workspace.png) | ![Not ranked, mobile](../../test/fixtures/1217-model-ranking/routing-unranked-mobile.png) |
| ![Touch drag](../../test/fixtures/1217-model-ranking/routing-touch-drag-mobile.png) | ![Dark theme](../../test/fixtures/1217-model-ranking/models-dark-workspace.png) |

## Not verified

Listing and chat with real provider accounts, including the live Cloudflare `models/search` response, and discovery from the production network.
