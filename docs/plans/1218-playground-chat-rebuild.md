# Rebuild the Playground as a multi-turn chat

## Issue and problem

- Issue: `#1218` (Linear THE-230)
- Problem and affected users: owners cannot hold a conversation or see why a request failed in the Playground. It combines a dry-run planner with a single-prompt live form.
- Current behavior and evidence: `PlaygroundView.tsx`, `renderPlayground()` in the built-in dashboard, and the `playground` mode of the self-service panel each render part of one page. A failed `POST /management/v1/playground/test` drops the routing trace.

## Scope and expected behavior

- In scope: a new chat Playground in the built-in console and the React workspace, trace data on failed Playground requests, a 256 KiB Playground request limit, removal of the old Playground UI, translations and tests.
- Out of scope: streaming, image input, server-side transcript storage, reasoning controls, web search, dictation, and changes to the Models or Routing workflows. The dry-run and trace APIs stay.
- User-visible behavior: the parity checklist and deliberate differences in issue #1218.
- Permission, secret, usage, and audit effects: none are relaxed. The endpoint keeps session, CSRF, `routing:WriteConfiguration`, inference IAM, limits, liability and audit. Failure traces use the existing sanitized projection. Transcripts and system prompts stay in browser memory for the signed-in principal and are dropped on sign-out. Local storage holds only the selected target, sampling values and pane state.

## Design

- `src/management/playground-panel.ts` exports three self-contained functions: `createPlaygroundSession` (in-memory conversations), `parsePlaygroundMarkdown` (text to a small block tree, never HTML) and `mountPlaygroundPanel` (DOM through injected ports). The built-in console serializes them into `/management.js`; the workspace imports them through a thin `PlaygroundView`. One implementation keeps both consoles identical.
- `src/management/playground-css.ts` holds one stylesheet written against the shared `--ds-*` tokens. The built-in stylesheet includes it, and the workspace build appends it.
- Targets come from `registered-models` and `router-models`, narrowed by account eligibility and by the IAM-filtered `/management/v1/models` list. All lists are validated before any target is shown; a list that cannot be read never widens the choices. The server still decides each request.
- The unstarted chat and every conversation each own their unsent message and attachments. A file takes its place in its owner before it is read, so a late read cannot move to another conversation or bypass the limits.
- #1217 moved Models and Routing to `mountModelRouterPanel`. With the chat in place nothing uses `mountSelfServicePanel`, so that controller, its discovery session and its tests are removed here. Router entries no longer have a switch; a model is turned off only on the Models page.
- Alternatives considered: separate React and built-in implementations, rejected because they would drift; streaming, deferred because the self-service contract is nonstream and the management socket bridge buffers behind a commit guard.
- Open decisions and dependencies: whether to add streaming and an audited transcript store later. Neither is assumed here.
- Updated documents: PRD, architecture, acceptance, `contracts/self-service-models.md`, `docs/openrouter-compatibility.md`.

## TDD plan

- First red tests: a failed Playground request must return its attempts and reasons; a 40 KiB conversation must reach the model limit check instead of the transport limit.
- Found in the browser and fixed with red tests first: Enter reopened a rename, a rename ended by a click swallowed that click, and a non-ASCII separator broke without a charset.
- Found in review and fixed with red tests first: malformed eligibility or a failed callable list widened the targets; a pending file read moved to the next conversation; overlapping reads bypassed the file limits.
- Follow-up from the #1219 review, red test first: Save on the Routing page stayed enabled when a queued refresh met an older server.
- Found while combining with #1219, red tests first: the socket table still limited bulk model writes to 32 KiB although the contract and parser allow 256 KiB; a finished Routing save took focus back from a control outside the panel.
- Panel tests: target choice, multi-turn history, answer metadata, fallback sequence, stop, retry, clear, conversations, settings, attachments, Markdown safety, every empty/permission/error state, both locales, and 401 cleanup.
- Smallest implementation: extend the existing Playground response; add the panel; remove the old UI.
- Full check: `npm run check`, then the disposable browser fixture at desktop and mobile widths.

## Delivery

- Implementation steps: backend, panel, both consoles, removal, documents, browser evidence.
- Risks and rollback or recovery: no migration or stored data; reverting the pull request restores the old page. Operators lose the dry-run form in the UI but keep its API.
- Verification evidence: [`docs/verification/1218/README.md`](../verification/1218/README.md) with screenshots.
