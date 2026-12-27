# Signal Magenta/Pink v2 theme

## Superseding owner decision

Owner decision 57d2eeaa (item 1806) replaces the orange theme with Signal Magenta/Pink v2. Reconcile remote head d123fe31 (including main 9e897ac7) before edits; preserve the merged routing diagnostics and THE-263 boundaries. Adopt the exact approved v2 colour pairs and semantic status surfaces, recolour only existing Handoff accent attributes, preserve all SVG geometry and mono files, rerender the five PNG sizes, and update pinned asset hashes. Keep this PR draft for fresh exact-head COMMENT review and CI; prior orange approval is superseded. Validate actual light/dark console, sign-in, status, CTA, selected and focus states, including non-text boundaries, with native Chromium and full checks.

Canonical v2 source: Theorvane/design-system PR 1 at 4b1ed24a2f53465ecaacc4967ded8371e5b76ff6. Light focus retains EA1C6F and adds a strong accent outer indicator; interactive borders and selected boundaries use canonical muted ink/accent to address the inherited low-contrast boundary patterns.

### V2 independent-review follow-up

Review 6519053275 found a P3 token-fidelity issue: the late dark neutral badge rule also matched the sign-in OIDC / Keycloak brand badge. Add a dedicated dark brand rule using canonical soft foreground/background/border tokens, leave the neutral badge rule unchanged, and verify actual Chromium computed styles at 1440/390 in both themes. Record red/green regression evidence and before/after captures; preserve all 16 brand manifest hashes and THE-263 isolation. Keep draft for new exact-head CI and independent re-review.

## Original v1 implementation history

### Issue and problem

- Issue: #1246; [THE-257](https://linear.app/theorvane/issue/THE-257).
- Both consoles and sign-in still use a purple accent instead of the approved Theorvane Signal Orange v1.0.0 palette.

## Scope and expected behavior

- Apply canonical colour tokens through the existing light, dark and system theme plumbing.
- Cover sign-in, primary actions, active navigation, strategy badges, Playground Send and focus indicators.
- Keep semantic health colours, Handoff assets, geometry, permissions, secrets, usage, audit and runtime behaviour unchanged.
- No production access, deployment, approval or merge; no THE-255 runtime file overlap.

## Design

- Retain the existing `--ds-*` component contract and bridge it to canonical `--tv-*` colours.
- Keep canonical inputs alongside the bridge; built-in CSS embeds the same colour values because it is served as a standalone stylesheet.
- Use explicit accent foreground and soft foreground tokens, including dark CTA ink.
- No API or data contracts change. No unresolved product decisions or new domain terms.

## TDD plan

- Update theme contract assertions to resolve aliases and require the canonical palette, shared colour values and accessible text pairs; record the expected failure before implementation.
- Preserve geometry, CSP, theme selection and brand hash checks.
- Verify actual synthetic UI in both themes and responsive sizes; run `npm run check` and exact-head CI.

## Delivery

- Start from verified main e31b29f0 in an independent local clone.
- Add palette bridge and style-only integration, then verify screenshots, contrast, console output and unchanged brand hashes.
- Open an English PR with the plan, evidence and exact SHA for independent COMMENT review.
- Risk: legacy CSS overrides can defeat tokens; inspect computed styles on actual controls. Rollback is reverting the styling commit.

## Review follow-up

Independent review 6518014654 found that canonical light success/warning foregrounds did not reach AA on the retained legacy soft surfaces. Keep canonical foregrounds and all dark values; lighten the two light soft surfaces, add regression assertions for the actual soft pairs, and independently capture native Chromium computed colours in both rendered consoles and React Badge variants. Preserve the existing brand manifest and THE-255 file isolation.
