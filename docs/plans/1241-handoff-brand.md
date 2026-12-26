# Handoff Brand Mark

## Issue and problem

- Issue: `#1241`
- Problem and affected users: The finalized IAMRouter mark, Handoff (`r11cld-2`), is not used in the product, so operators and readers still see the earlier icon.
- Current behavior and evidence: On `main`, `assets/iamrouter-icon.svg`, `/favicon.svg`, the login emblem, the built-in console sidebar and the React sidebar draw the earlier shield-and-route tile. The legacy operations header draws a dot. Only an SVG favicon exists.

The owner selected Handoff during this issue in place of the mark first proposed there. It follows the Theorvane family look: the Graphstead diagonal grid, obsidian tile with a light rim, and coral accent.

## Scope and expected behavior

- In scope: brand assets, the favicon and touch icons, the components that draw the mark, the README header and the related documentation.
- Out of scope: interface palette changes, a web app manifest (the product has none), and deployment.
- User-visible behavior and API or data contract: `GET /favicon.svg` returns the small-size variant. `GET /favicon-16.png`, `/favicon-32.png` and `/apple-touch-icon.png` are new public static paths with the same request checks as `/favicon.svg`.
- Permission, secret, usage, and audit effects: none. The icons are public, fixed bytes.

## Design

- Proposed flow and affected components:
  - `assets/brand/` holds unmodified copies of the kit SVG and PNG files and replaces `assets/iamrouter-icon.svg`. A test pins their SHA-256 values.
  - `src/management/brand-icons.ts` embeds the four served icons. The container image copies `src/` but not `assets/`, so a test keeps both copies identical.
  - The login emblem (36 px), console sidebar (28 px) and React sidebar (26 px) draw the transparent mark inline: rails `M32 64V98M96 30V64` at width 14.8 and a dot of radius 8.5. The tokens `--ds-mark-ink` and `--ds-mark-dot` supply the kit's light and dark colours. These marks have no DOM IDs, so they cannot collide.
  - The legacy operations header uses `<img src="/favicon.svg" alt="">`, since it draws the mark below 24 px. The favicon has its own kit geometry: rails `M32 64V96M96 32V64` at width 16 and a dot of radius 9.6, on the obsidian tile.
  - The built-in socket bridge buffered every response as text, which corrupts binary bodies. It now buffers bytes with the same size limits.
- Alternatives considered and reason for the choice: The obsidian tile inline would need gradient IDs, and the kit sets its minimum size at 48 px, above every inline use. Serving the mark through new static paths would break the login emblem behind a reverse proxy with an explicit path allowlist.
- Open decisions and dependencies: none.
- Links to updated documents: [design system](../design-system.md), [built-in management guide](../guides/builtin-management.md), [management contract](../../contracts/builtin-management-auth.md).

## TDD plan

- First behavior-focused test and expected red result: `test/brand-icons.test.ts` compares served icons, inline marks and theme colours with the kit. It fails while the earlier drawings remain.
- Additional cases: denied cross-site and query requests, icon bytes over the built-in socket, no DOM IDs in inline marks, and an unchanged Content Security Policy.
- Smallest implementation expected to make the tests pass: the icon module, two route tables, the byte-safe bridge, two colour tokens and the replaced drawings.
- Refactoring and full-check commands: `npm run check`

## Delivery

- Implementation steps: add tests, add assets and routes, replace drawings, update documents, verify in a browser on both themes.
- Risks and rollback or recovery: a proxy with a path allowlist that omits the new icon paths loses only the browser tab and touch icons. Reverting the change restores the earlier icon; there is no stored state.
- Verification evidence to include in the pull request: red and green test results, and browser console, network and appearance results on both themes.
