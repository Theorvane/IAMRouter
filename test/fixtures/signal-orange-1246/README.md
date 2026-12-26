# Signal Orange verification

Synthetic local UI evidence for [THE-257](https://linear.app/theorvane/issue/THE-257) / #1246, based on main `e31b29f0da850d0d5ddd3c6e6d9e70b32f5e6888`.

## Environment and boundaries

- Independent local clone; no NAS, production server, production account, upstream inference, database or SSO connection.
- Native headless Chromium using the repository's existing CDP verification method. Orca's embedded browser was used first, then returned runtime timeouts during computed-style inspection.
- Actual built-in management document, actual React workspace build, shared routing/Playground components, and actual sign-in document. Only fixture API responses were synthetic.
- A callable synthetic model and a synthetic priority router make the existing controls visible. No Send, save, publish or other mutation action was invoked.
- Screenshots contain synthetic identities only. Local URLs and expected unauthenticated sign-in requests appear in evidence.

## Results

| Check | Result |
| --- | --- |
| Sign-in and both consoles, light/dark, 1440×1000 and 390×1000 | 12 combinations; no horizontal overflow |
| Playground and routing in both consoles at both sizes and themes | 16 additional screenshots |
| JavaScript console errors and uncaught exceptions | 0 |
| Unexpected failed network responses | 0; sign-in session probes intentionally return 401 |
| Active Send foreground/background | Light: white on #C6381F; dark: #141416 on #FF6A4D |
| Primary hover, real mouse input | Light #B2301A; dark #FF8066; foreground retained |
| Strategy selection | Light #B2301A on #FFF1ED; dark #FF947E on #2A1916 |
| Keyboard focus-visible after colour transition | 2px solid #F24E32 light / #FF6A4D dark |
| Visible text contrast, desktop overview and sign-in | 246 checked text elements; 0 failures at WCAG AA size thresholds |
| Canonical status, link, soft-selection, CTA and hover contrast | Automated palette contract: ≥4.5:1 for text and ≥3:1 for focus rings |
| Handoff assets and embedded brand module | 16 SHA-256 values unchanged from base |
| Workflow boundaries and runtime logic | Unchanged; production changes are CSS/token declarations only |

The text audit accounts for the sign-in tab indicator behind its selected label. Disabled controls are excluded from the text contrast requirement. Focus measurements use keyboard input and wait for the existing colour transition to settle.

## Evidence

- [Computed UI states and network/console observations](evidence.json)
- [Visible text contrast audit](contrast-audit.json)
- [Primary hover audit](hover-audit.json)
- [Unchanged Handoff hashes](brand-hashes.json)
- [Before, light](builtin-before-light-1440.png) / [after, light](builtin-light-1440.png)
- [Before, dark](builtin-before-dark-1440.png) / [after, dark](builtin-dark-1440.png)
- [Actual sign-in, mobile light](signin-light-390.png) / [mobile dark](signin-dark-390.png)
- [Workspace Playground, dark](workspace-playground-dark-1440.png)
- [Built-in strategy selection, dark](builtin-routing-dark-1440.png)

The before images serve the base commit's built-in CSS against the same unchanged management document and synthetic fixture. The canonical CSS inputs are retained byte-for-byte; the canonical JSON is formatter-normalized without changing its values. Full local checks and exact-head CI results are recorded in the pull request.
