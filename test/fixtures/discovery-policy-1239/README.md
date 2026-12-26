# Discovery policy console evidence

Synthetic loopback-only `scripts/self-service-browser-fixture.ts`, started with `IAMROUTER_FIXTURE_DISCOVERY_POLICY=1 IAMROUTER_FIXTURE_PORT=19439`. It provisions its own embedded database and optional preference contract. Every provider request is redirected to its synthetic upstream; no production credentials or endpoints are used.

- `builtin-en-reviewed.png`: built-in console, English, Groq filter. One explicit zero-priced candidate is displayed; paid/unknown candidates remain outside defaults. Google and Mistral pass through and the initial saved total is 27, all disabled.
- `workspace-ko-mobile-all.png`: workspace console, Korean, 390x844, OpenRouter filter with Show all pressed. Two unknown-price candidates are revealed; the saved total remains 27, all disabled. Document scroll width is 390, with the existing table scroller handling wide rows.

The initial built-in run showed resource count 19 before and after Show all, and unchanged saved count 27. Explicit Groq account override to all subsequently read back successfully, adding only two disabled registrations (29 saved, zero activated). Workspace Show all likewise left resource count 18 and saved count unchanged. These are fixture counts, not the owner inventory. Automated EN/KO shared serialized-panel tests also assert zero writes from Show all and explicit override readback/failure behavior.
