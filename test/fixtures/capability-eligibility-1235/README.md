# Capability and eligibility browser receipts

Disposable local fixture, real database/session/CSRF/IAM and synthetic loopback upstream only. No production or provider service was contacted. Use `IAMROUTER_FIXTURE_PORT=19444 node --experimental-strip-types scripts/self-service-browser-fixture.ts`, then `POST http://127.0.0.1:19444/fixture/capability` to seed declared multimodal-input chat, disabled chat, provider image/embedding, unknown and heuristic image cases.

The shipped serialized console is `/management`; imported built-in/workspace mounts are available at `/?surface=builtin|workspace&view=models|routing|playground&locale=en|ko`. Both use the real management API. The fixture prints a private token-file path for optional public API checks; never print or commit its token. Root fixture routes are loopback development controls, not production endpoints.

Orca browser actions verified:

- Models enables a disabled chat alias without changing router membership.
- Routing removes an unsupported legacy image member, adds an already-enabled unknown member and saves without changing model definitions/activation.
- Workspace Models disables unknown, opens explicit confirmation without enabling it, then keyboard Enter confirms activation while routing remains unchanged.
- Workspace Routing renames/resaves the router without changing model definitions or candidate order.
- Both consoles and the shipped serialized script complete synthetic chat. Playground's enabled target set equals the public `/v1/models` list and excludes declared non-chat.
- Provider image chat returns 400; embeddings returns 404; neither rejected call contacts the synthetic upstream.
- Mobile 390×844 Korean view checks have no page overflow or model activation controls on Routing/Playground. Desktop screenshots use 1440×1000. Mobile tables retain their existing horizontal table scrolling.

See `actions.json`, `api-evidence.json` and `mobile-views.json`; PNGs show declared versus inferred image capability, independently preserved activation, unavailable versus chat-compatible API, explicit confirmation, routing and successful synthetic chat. `builtin-serialized-desktop-models.png` and `builtin-desktop-playground.png` use the actual shipped `/management` page with its CSP and serialized functions. Other images use the real imported mounts in the development composition. Browser console inspection reported no JavaScript errors; React development informational messages remain.

Two automation inputs were correctly refused (a stale accessibility ref and a Send button covered by the open settings pane). Fresh state and closing that pane resolved them without product-code changes.
