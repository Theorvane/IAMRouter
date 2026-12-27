# Signal Magenta/Pink v2 verification

## P3 dark SSO badge follow-up

Independent COMMENT review [6519053275](https://github.com/Theorvane/IAMRouter/pull/1248#pullrequestreview-6519053275), inline [5064358357](https://github.com/Theorvane/IAMRouter/pull/1248#discussion_r5064358357), found a late neutral dark override on the actual OIDC / Keycloak badge. The pair was accessible but not canonical. The dedicated dark `.badge-secure` rule now uses canonical soft foreground, surface and border tokens; the neutral `.badge-muted` override remains separate.

`p3-sso-before.json` and `p3-sso-after.json`, plus eight before/after PNGs, record native Chromium computed styles on the actual SSO sign-in at light/dark 1440/390. The after capture asserts exact dark FF8AB8 on 2A121D, unchanged light B00F50 on FFF0F6, and byte-equal computed foreground/background/border values for muted/pass/error/warning/info class probes under both themes. Both pairs exceed 4.5:1; exact ratios are recorded in the after JSON. No browser exceptions or console errors were observed. The focused stylesheet regression was run red before the fix and green afterward. All Handoff assets and the pinned brand manifest are unchanged by this follow-up; no runtime or THE-263 file is edited.

This revision supersedes the historical Signal Orange evidence in `../signal-orange-1246`. Owner decision `57d2eeaa` (item 1806) replaces the palette and permits recoloring the existing Handoff r11cld-2 accent layers. It does not reuse the orange review or approval.

## Canonical source and scope

Canonical tokens come from [Theorvane/design-system PR 1](https://github.com/Theorvane/design-system/pull/1), pinned to `4b1ed24a2f53465ecaacc4967ded8371e5b76ff6`. `canonical-provenance.json` records source and vendored checksums; formatter normalization preserves parsed JSON values and CSS declarations. Canonical neutral tokens are unchanged. Existing theme aliases, green/amber/red/blue status meanings and dark status behavior are retained.

The starting head was `d123fe31cd01403c0ec4120f43ac26484209999b`, including main `9e897ac734095847c4dd1ac15e4aa6ea6dbda239`. Changes are limited to theme styles, static brand data/assets, documentation, tests and evidence. Routing, authentication, request handling, THE-255 diagnostics and THE-263 are outside this revision.

## Native Chromium evidence

The 46 PNGs capture real locally rendered sign-in and both management-console documents, using synthetic localhost fixtures and native Chromium. The matrix covers light/dark at 1440 and 390 CSS pixels, standard and SSO sign-in, active navigation, routing pills, Playground Send, focus, status/control probes and brand assets. All eight composer captures verify Send is visible after scrolling; the mobile page intentionally scrolls. No console errors or unexpected failed requests were observed. Signed-out authentication probes return the expected 401.

- `evidence.json`: computed styles, viewport/overflow observations and keyboard focus in the screen matrix.
- `contrast-audit.json`: 278 visible normal-text samples across desktop sign-in, SSO and both consoles, with no samples below 4.5:1. The compositor accounts for the selected SSO tab indicator behind its nested label.
- `computed-contrast-summary.json`: relevant CTA/selected text minimum 5.6755:1, selected strategy boundary minimum 5.1477:1 and strong outer focus boundary minimum 5.1668:1.
- `status-controls-audit.json`: actual built-in classes and React Badge/Input/Button server-rendered markup placed in both console documents. Status text minimum 5.7911:1, input/outline boundary minimum 5.9429:1 and settled strong focus minimum 5.4375:1 across both themes.
- `hover-audit.json`: native mouse hover confirms light B00F50 and dark FF6EA8 for sign-in, primary controls and Send.
- `brand-browser-audit.json`: all ten SVGs load inside their original viewBox bounds; all five PNGs load with expected dimensions and no clipping or missing assets.

The approved light inner focus color EA1C6F is only 3.9062:1 against an elevated surface. Its canonical color is retained, with an additional stronger outer boundary exceeding 4.5:1; the inner ring alone is not claimed to meet that stricter threshold. Decorative hairlines and canonical soft borders are not claimed to meet 4.5:1. These are scoped author-produced synthetic UI/component checks, not universal WCAG certification, an authenticated end-to-end test or independent review. No real SSO, provider, Send, save or publish operation was invoked.

## Brand integrity

`svg-geometry.json` pins color-normalized hashes from the starting head. Every colored SVG is byte-identical after only the approved accent substitutions; all paths, transforms, viewBoxes and non-accent content remain exact. Both monochrome SVGs are byte-identical, with SHA-256 `1e10b638950441aa8956081296c23953f62a8865afd558139e7447938bbb79b6` (dark) and `3a09de4d0cc965d34b54b9bf3ec2fa3cd535b6a023151251b848dce71ca7ff47` (light).

The five PNGs were rerendered using resvg 2.6.2 at 16/32/180/192/512 pixels. Native center pixels at 32/180/192/512 are exactly FF4D94; the 16px center is antialiased RGBA (241,74,141,255), while its source SVG accent is exactly FF4D94. `brand-hashes.json` pins all 15 assets and the embedded brand module. Thirteen asset hashes and the embedded module intentionally change for v2; only the two monochrome asset hashes remain unchanged. Tests verify served bytes, PNG dimensions, hashes and preserved SVG geometry.

## Local validation and remaining gates

The v2 palette regression failed first against the old C6381F token. The focused suite passes 47 tests. A clean full `npm run check` passes type checking, lint, 12,456 tests (zero failed, 45 skipped), planning-document checks and pinned compatibility schemas. The skipped cases retain their existing environment requirements; synthetic UI does not replace those integration paths. The initial full run exposed a missing built-in info-soft alias, now fixed and covered. Lint retains the existing 119 warnings and 228 informational diagnostics.

Exact-head CI and a fresh independent COMMENT review are separate gates after push. Keep PR 1248 draft until the PM evaluates the new magenta head; earlier orange approvals do not apply. No approval, merge, deployment or production access is part of this work.
