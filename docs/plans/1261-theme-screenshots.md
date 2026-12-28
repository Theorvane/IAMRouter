# THE-274: document Settings-only appearance

- Issue: [#1261](https://github.com/Theorvane/IAMRouter/issues/1261), [THE-274](https://linear.app/theorvane/issue/THE-274).
- Problem: the README gallery predates the seven-palette adoption and the Settings-only controls merged in #1259.
- Scope: README theme gallery, the built-in management guide, optimized PNGs and capture provenance. No production source, tests, dependencies, brand assets or workflows change.
- Expected guidance: both authenticated Settings surfaces offer Theorvane, Catppuccin, Tokyo Night, Nord, GitHub, Gruvbox and Solarized, independently from System/Light/Dark. Signed-out pages only consume saved appearance. Preferences are browser-local and grant no authority.
- Permission and audit impact: none. All illustration uses a synthetic non-admin member and same-origin synthetic API replies on loopback, with no real authentication or upstream access.
- Verification: capture actual documents at baseline `4862e4d9dafbff3b6f18de18f5725fda57bd01cf`; exercise all 42 authenticated palette/mode combinations and reload persistence; inspect every committed PNG; verify no signed-out appearance controls, clipping, unexpected requests or console errors. Record source, fixture boundaries, hashes and screenshot dimensions in [capture provenance](../../assets/themes/README.md).
- Checks: run the repository check, document/link checker and exact-head GitHub Checks/Container workflows. Native PostgreSQL coverage belongs to CI when no local test database is configured.
- Review gate: report the PR/head and checks for an independent `sjungwon03-ai` COMMENT review; no approval, merge or deployment.
- Risks and limits: fixtures illustrate presentation rather than authentication, authorization or live inference. Older feature captures remain explicitly historical. A native dropdown may be captured open only if the browser includes its popup pixels; never modify the control to manufacture a screenshot.
- Open decisions: none within this documentation scope.
