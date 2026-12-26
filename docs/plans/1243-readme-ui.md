# README UI Gallery

## Issue and problem

- Issue: [#1243](https://github.com/Theorvane/IAMRouter/issues/1243), tracking [THE-253](https://linear.app/theorvane/issue/THE-253).
- Readers currently see diagrams and terminal output without the implemented management UI.
- Main at `0883b1136d5202c65893889048b8773468943aa2` contains the finalized Handoff `r11cld-2` assets and UI components.

## Scope and expected behavior

- In scope: English README, real UI PNGs, provenance and verification evidence.
- Out of scope: runtime, brand assets, deployment, production access, formal approval and merge.
- API behavior, permissions, secrets, usage and audit contracts remain unchanged.

## Design

- Build the existing management components in a fresh independent local clone. Use disposable synthetic fixtures and loopback listeners only.
- Capture sign-in, overview, models, routing, Playground and implemented IAM tabs. Retain honest unavailable/unconfigured states rather than inventing functionality.
- Keep the finalized theme-aware lockup, add a hero and compact gallery, and preserve useful setup, compatibility, operations and security links.
- No product or contract change requires a PRD, architecture or ADR update. Fixture images are illustrations of implemented UI, not deployment acceptance.
- Dependency: supported fixture coverage determines which screens can be captured cleanly.

## TDD plan

- Documentation-only: no production behavior changes or new production tests.
- Inspect every PNG for clipping, broken icons, errors, private information and readable contrast; inspect real browser console and failed requests.
- Run planning/link checks, lint and pinned brand tests; check every README resource and unchanged brand hashes.

## Delivery

- Capture and inspect assets, update README, record provenance, validate, then open an English PR.
- Rollback removes the documentation changes; no data or runtime rollback is required.
- Report exact commit SHA, check URLs, screenshot evidence and omitted unsupported workflows. Independent exact-head COMMENT review remains a separate PM step after CI passes.
