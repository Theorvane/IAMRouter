# Provider model selection workflow

## Issue and problem

- Issue: #1211 / THE-224.
- Enabled provider accounts currently require manual discovery and entry of executable model definitions. NVIDIA uses the supported OpenAI-compatible adapter but has the same workflow friction.

## Scope and expected behavior

- Models automatically discovers enabled provider accounts when opened after an account save or enable. Discovery never enables a model on its own.
- Display one flat model list with provider/account metadata, retain existing registrations, and persist checkbox changes through the existing authenticated write boundary. Offer explicit retry, empty and failed catalog states.
- Derive new local IDs and use the existing bounded registration defaults; retain advanced manual management for exceptions and editing bounds.
- Router IDs, strategy, candidate ordering, weights and fallback remain in Routing & Fallback. Enabled models and saved routers remain available through the existing authorized Playground and external API paths.
- Preserve IAM, CSRF, audit, encrypted credential custody, destination restrictions and accounting. No production mutation or provider charges are authorized by the local fixture verification.

## Design

- Reuse the shared panel on both consoles and existing discovery/write endpoints. Load accounts and registrations first, then discover each enabled account independently so one unavailable catalog cannot hide another.
- Existing model definitions are authoritative, including registrations missing from a later upstream catalog. New checkbox registrations use deterministic account-scoped IDs and existing default bounds; advanced editing preserves explicit bounds.
- Dependency: repair PR #1214 supplies registration-grant and diagnostic fixes and remains a separate reviewable PR. This workflow must report unsupported adapters or discovery failures without treating them as empty catalogs.
- No changes to inference protocols or claims of broader OpenRouter compatibility.

## TDD plan

- First assert automatic discovery, zero implicit registration, checkbox persistence and retry/empty behavior; run focused panel tests and record expected failures before implementing.
- Cover existing disabled registrations, read-only access, denial, failed writes and readback failure. Retain router CAS, inference IAM and fallback coverage.
- Run focused suites, `npm run check`, all management builds, and disposable authenticated browser/API fixtures. Record production gaps separately.

## Delivery

- Add catalog selection to Models, retain advanced management and independent router controls, update contract and acceptance documentation.
- Review bounded defaults and ID collisions; never overwrite an existing registration while enabling a discovered entry.
- Open a separate workflow PR with red/green and browser/API evidence, then document the result in English in THE-224.
