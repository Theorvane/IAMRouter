# README screenshot provenance

These are real browser captures of the unchanged IAMRouter management components on main at `0883b1136d5202c65893889048b8773468943aa2` (Handoff `r11cld-2`). Captured on December 27, 2026 for [THE-253](https://linear.app/theorvane/issue/THE-253) and [#1243](https://github.com/Theorvane/IAMRouter/issues/1243).

## Isolation and source

- A fresh independent local clone was used outside the bot home and shared NAS. Free disk space was checked before installing dependencies. No existing worktree or deployment was changed.
- The console is the actual React management app (`src/management/shadcn/App.tsx`), compiled through the existing self-service browser fixture and existing Tailwind builder. Sign-in uses the actual `managementBrowserResponse` HTML, script, stylesheet and icons.
- All providers, models, routers, users, groups and roles are synthetic English identities. PGlite starts empty and is disposable. The demo fixture intercepts upstream transport and directs it exclusively to a loopback mock server; no real provider requests, production database, personal login, internal network, credentials or data were used.
- Overview totals, routing publication metadata and IAM API responses are synthetic fixtures. Models and Playground use the repository's disposable self-service backend and synthetic upstream. This is UI illustration, not a production service or release certification.
- Neither runtime source nor brand assets are changed by this PR. The reproduction patch below is evidence applied only in a disposable clone, never a deployment patch.

## Reproduce

Use a fresh disposable clone at the baseline with Node.js 22.14 or later and npm. Install with `npm ci --ignore-scripts --no-audit --no-fund`, then apply this fixture-only patch locally:

```sh
git apply assets/readme/demo-fixture.patch
IAMROUTER_FIXTURE_DISCOVERY_POLICY=1 IAMROUTER_FIXTURE_PORT=19453 \
  node --experimental-strip-types scripts/self-service-browser-fixture.ts
```

In a second local terminal, run the separate signed-out fixture:

```sh
node --experimental-strip-types assets/readme/signin-fixture.ts
```

Both listeners bind loopback only. The console fixture prints its local URL. Open its root with `?view=overview&locale=en&theme=light`; use `theme=dark` for the dark hero. Other views are `models`, `routing`, `playground` and `iam`. Sign-in is served by the second fixture on port 19454 at `/management`. Never forward these disposable listeners through ingress or reuse their development authentication bridge in a deployment.

Capture with a 1440×900 desktop viewport, English locale and device scale factor 2. Orca exports CSS-pixel PNGs at 1440×900 even with device scale factor 2; these are not represented as 2880×1800 exports. All screenshots are viewport captures: longer model settings and IAM details continue below the fold. Primary tables and their visible controls fit horizontally without clipping. Screenshots have no composited controls, edited text, invented response, or added browser chrome.

## Capture inventory and inspection

Every committed PNG was opened and visually inspected. Text and icons render cleanly, primary content is readable, and there are no error banners, exposed secrets, internal domains, hostnames, IP addresses, personal identities or production information in the images. The dark and light overview images were separately inspected. The Handoff lockups in the root README retain their approved light/dark sources.

| Image | What it demonstrates | Boundary |
| --- | --- | --- |
| [Sign-in](signin.png) | Standard account/password form and SSO tab | Fields empty; no real sign-in |
| [SSO](signin-sso.png) | Existing OIDC/Keycloak option, synthetic organization label | Mock capability response; no issuer redirect or token exchange |
| [Overview](overview.png), [dark overview](overview-dark.png) | Provider usage, quota and published routes | All metrics mocked; Jev visibly disconnected |
| [Models](models.png) | Toggles, input/output modalities and discovery policy | Provider-declared fixture metadata |
| [Discovery](models-discovery.png) | Filtered discovered candidates, enabled and disabled rows | Synthetic local catalogs, not live discovery |
| [Priority routing](routing-priority.png) | Default ranking and fallback controls | Synthetic saved router |
| [Jev routing](routing-jev.png) | Actual Jev strategy selection, constraints and ranking backup | Saved locally; no decision service configured or contacted |
| [Playground](playground.png) | Sent prompt, mock answer, usage and provider attribution | Real local POST to the mock upstream, not a live model answer |
| [Users](iam-users.png), [groups](iam-groups.png), [roles](iam-roles.png), [policies](iam-policies.png) | Implemented IAM tables and policy composition UI | Mock API records; no real IAM mutations |

For discovery, enable **Show all discovered candidates** and search `demo-atlas-chat`. For the Jev capture, select **Jev**, rename the local fixture router to **Demo Jev**, and save. For Playground, select the direct `demo/atlas-chat` model, send `Hello from the synthetic README demo.`, and wait for **Answer received**. The returned text is produced by the existing synthetic reply function. IAM captures select each of the four tabs. No unsupported requested screen was omitted.

## Browser and asset verification

[Browser verification](browser-verification.json) records a separate fresh browser pass through overview, models, routing, Playground, IAM and sign-in. All 43 recorded requests were loopback. Console: four informational React development messages, zero warnings/errors. Network: one expected `401` for the signed-out `/management/auth/session`; no unexpected failed request. The Playground capture additionally recorded a successful `POST /management/v1/playground/test` (`200`) and displayed the mock response with ten synthetic tokens. No request headers, cookies, tokens, bodies or machine addresses are included in the evidence.

[Screenshot manifest](screenshots.json) pins dimensions, byte sizes, file SHA-256 values and decompressed PNG scanline hashes. PNG optimization only recompresses IDAT losslessly, with identical decompressed scanlines; no pixels were changed. The thirteen images total about 1.7 MB, each under 160 KB. Initial failed fixture experiments were corrected before selecting the committed captures; an invalid mock IAM policy document was replaced with the actual supported document shape, without changing runtime code.

Applicable checks: `python3 scripts/check.py` (planning, links, contracts and fixture secret scan), `npm run lint`, `node --experimental-strip-types --test test/brand-icons.test.ts`, `npm run check`, README resource/link preservation checks and unchanged brand hashes. Exact-head CI results belong to the PR. Native PostgreSQL integration is CI-owned; local database integration tests without an explicit test database URL skip as designed.

## Deliberately unclaimed workflows

No social-provider-specific login buttons exist; only the configured OIDC option is shown. No real SSO authentication, upstream connectivity, Jev inference, billing, production IAM write, deployment, formal approval or merge is demonstrated. The provider-charge notice in Playground is unchanged product UI; this fixture incurred no provider charge.
