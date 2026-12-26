# Routing fallback diagnostics

## Issue and problem

- Issue: #1245; Linear THE-255; request `3b046cc4-664f-46e5-9e75-0b9567e80444`.
- The Playground hides the bounded Jev fallback reason and describes planning exclusions as exhausted execution attempts. Large routers render thousands of identical exclusions.

## Scope and expected behavior

- Show an allowlisted, translated Jev failure reason and summarize attempt-plan exclusions with an explicit expand control. Preserve supplied attempt and exclusion data and existing trace bounds.
- No changes to candidate eligibility, saved budgets, ordering, transport, authorization, secrets, accounting, or production settings.
- API and trace contracts stay unchanged. The shared panel serves both management shells.

## Design

- Local Jev limits are client boundaries, not verified remote capacity. Do not remove them or silently shortlist candidates: a shortlist introduces selection policy and enables new paid calls for existing large routers.
- HTTP 404 currently stops failover. The adapter records status but discards the response body, so model absence cannot be distinguished from an incorrect endpoint or request. Do not broaden all 404 retries without a separate policy decision and structured provider evidence.
- Keep unknown diagnostics generic; never display arbitrary upstream error text. Treat plan exclusions as not tried, independent of runtime stop conditions.
- Acceptance and forensic evidence: `docs/verification/1245-routing-diagnostics.md`.

## TDD plan

- First add a panel regression: one failed 404, `candidate-limit`, and 2,186 planned exclusions must show the exact local limit, truthful planning wording, and an expandable summary. It fails against the existing panel.
- Add synthetic owned-route fixtures with 2,218 candidates, a mock Jev transport, first 404/503 and healthy backup, budgets 1/2/32, unauthorized candidates, and pre-dispatch skips. Verify zero real network calls, exact dispatched IDs, audit/usage and retained diagnostics.
- Run targeted Node tests, then `npm run check`.

## Delivery

- Issue first, numbered branch, regression red, narrow implementation, regression green, full checks, standalone PR referencing THE-255.
- Rollback is reverting the UI change; stored routing and request semantics are unchanged.
- Owner decisions remain for deterministic bounded Jev shortlisting, provider-specific model-unavailable failover, stale catalogue remediation, and Infra's reported egress blocker. No merge, deployment, or live configuration change is authorized.

## Independent review follow-up

- Review `6518000151` found that a retryable 503 finishing at 1,001 ms with a 1,000 ms deadline and two allowed attempts is rewritten to `stop` with `deadline-exceeded`; the first banner wrongly blamed a terminal provider error.
- Reproduce through `invokeOwnedRoute` with a fake clock and feed the actual stored trace into the EN/KO panel tests before changing the panel. Also cover a reason-less trace with sufficient deadline evidence, actual attempt-budget exhaustion, terminal NVIDIA 404, and skips that do not count as contacts.
- Prefer an explicit deadline reason, otherwise require compatible retryable failure metadata and elapsed-budget evidence. Infer exhausted attempts only from actual contacts reaching a valid explicit budget, never from excluded/planned rows. Preserve the terminal 404 explanation even if it took longer than the deadline, because its source classification is already terminal.
- Change only panel message selection and translations; preserve routing, accounting, trace contracts and THE-257 theme/styles. Run focused checks and hosted CI on the new head, keep the PR draft, and request independent re-review.
