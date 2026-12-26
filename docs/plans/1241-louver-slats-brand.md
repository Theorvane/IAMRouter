# Louver Slats Brand Mark

## Issue and problem

- Issue: `#1241`
- Problem and affected users: The finalized IAMRouter mark (`gemr5-2`, "Louver Slats") is not used in the product, so operators and readers still see the earlier icon.
- Current behavior and evidence: `assets/iamrouter-icon.svg`, `/favicon.svg`, the login emblem, the built-in console sidebar and the React sidebar all draw the earlier shield-and-route tile. The legacy operations header draws a dot. Only an SVG favicon exists.

## Scope and expected behavior

- In scope: brand assets, the favicon and touch icons, the components that draw the mark, the README header and the related documentation.
- Out of scope: discovery policy (#1239), interface palette changes, a web app manifest (the product has none), and deployment.
- User-visible behavior and API or data contract: `GET /favicon.svg` returns the small-size variant. `GET /favicon-16.png`, `/favicon-32.png` and `/apple-touch-icon.png` are new public static paths with the same request checks as `/favicon.svg`.
- Permission, secret, usage, and audit effects: none. The icons are public, fixed bytes.

## Design

- Proposed flow and affected components:
  - `assets/brand/` holds unmodified copies of the brand kit SVG and PNG files and replaces `assets/iamrouter-icon.svg`.
  - `src/management/brand-icons.ts` embeds the four served icons. The container image copies `src/` but not `assets/`, so a test keeps both copies identical.
  - The login emblem, console sidebar and React sidebar draw the mark inline without a tile, because the gradient mark is designed for both light and dark surfaces. Each has its own gradient ID prefix; React uses `useId()`.
  - The legacy operations header uses `<img src="/favicon.svg" alt="">`, since it draws the mark below 24 px.
  - The built-in socket bridge buffered every response as text, which corrupts binary bodies. It now buffers bytes with the same size limits.
- Alternatives considered and reason for the choice: Serving the mark through new static paths would break the login emblem behind a reverse proxy with an explicit path allowlist. Inline marks need no new path. The product name stays HTML text, so it follows the theme and interface font.
- Open decisions and dependencies: none.
- Links to updated documents: [design system](../design-system.md), [built-in management guide](../guides/builtin-management.md), [management contract](../../contracts/builtin-management-auth.md).

## TDD plan

- First behavior-focused test and expected red result: `test/brand-icons.test.ts` requests each icon from both browser handlers and over the built-in socket. It fails because the PNG paths do not exist and the SVG is the earlier icon.
- Additional cases: denied cross-site and query requests, unique gradient IDs across the login page and dashboard and across two React icons, and an unchanged Content Security Policy.
- Smallest implementation expected to make the tests pass: the icon module, two route tables, the byte-safe bridge and the replaced drawings.
- Refactoring and full-check commands: `npm run check`

## Delivery

- Implementation steps: add tests, add assets and routes, replace drawings, update documents, verify in a browser on both themes.
- Risks and rollback or recovery: a proxy with a path allowlist that omits the new icon paths loses only the PNG and touch icons. Reverting the change restores the earlier icon; there is no stored state.
- Verification evidence to include in the pull request: red and green test results, light and dark screenshots, and browser console and network results.
