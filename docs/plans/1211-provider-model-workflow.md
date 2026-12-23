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

## Review reconciliation

- Integrate main after repair #1214 without dropping server eligibility, safe diagnostics, staged reload validation, unavailable saved definitions, callable candidate filtering or selected-ID reconciliation.
- P2 readback: test stale existing enablement and a missing new record after an acknowledged write; verify the intended ID, account/upstream binding and enabled state before announcing success. Mismatches retain the accepted-write warning and never retry automatically.
- P2 slow catalogs: publish validated saved state before discovery, use independent bounded catalog tasks and retain interactive disablement while another provider is pending. Test independent account completion and disposal/cancellation.
- P2 shared admission: coordinate discovery across panel mounts using a session-scoped cache and bounded automatic request budget, reserve capacity for Playground, and surface deferred/rate-limited states distinctly. Test thirteen accounts, repeated mounting, retry admission and safe invalidation after account metadata changes. Preserve the existing server limiter and allowlisted errors.
- Rerun combined repair/workflow regressions, full check, browser builds and authenticated provider catalog/Playground/external fallback flows on the reconciled head; update English review evidence on the PR and THE-224.
- Preserve the existing browser-storage ban. Browser coordination stays in memory; a stricter server discovery subset (eight of the existing twelve per-principal management admissions) reserves four Playground slots across page reloads. A failing public management HTTP regression must demonstrate the ninth discovery is denied without upstream contact while four Playground requests still succeed, with reset after the existing minute window.

## Second review follow-up

- Reproduce a pending catalog completing while Advanced model management is expanded and an input is focused; retain native disclosure state, draft values and usable keyboard focus across background renders and Edit/New actions.
- Reproduce a discovery 401 while a second request is held and a third account is queued; abort active catalog and panel lifecycles immediately, invalidate session discovery state, notify session rejection once and suppress all late responses/queued work.
- Run focused regressions before implementation, then combined UI/security tests, full checks, management builds and local browser checks on both consoles. Keep prior P2 fixes, server admission and #1214 eligibility/diagnostics intact; add an additive commit and request exact-head re-review without merging.

## Editing baseline and selection follow-up

- Reproduce Edit followed by a catalog disable and Update silently re-enabling the record. Keep a saved editing baseline, merge authoritative changes into clean fields, retain unrelated local edits and block conflicting or missing-record updates until explicit review. Refresh the baseline before Update; never silently replace another model identity.
- Reproduce a selected substring/caret being lost when a held catalog settles. Capture selection only for model draft text fields and restore it only when control identity, draft generation and value are unchanged. New/Edit/save/reload reset the draft generation.
- Cover clean enablement/binding/bounds reconciliation, conflicting bounds with unrelated name edits, successful/error discovery selection retention and same-value Edit resets. Verify affected React/built-in browser flows and retain all earlier editor, 401, eligibility and admission regressions.
