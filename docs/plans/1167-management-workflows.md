# Native management workflows

## Issue and problem

Issue #1167. The native console needs working owner workflows for models,
routing, provider accounts and credentials, and recorded request analytics.
FreeLLMAPI's sanitized workflow reference informs task order and terminology.
OpenGranter keeps its existing UI components and native session boundary.

## Scope and design

- Show outcomes from the currently authorized usage page. Count attempts
  individually and report distinct request IDs within the page. Preserve
  empty and unavailable states and existing cost and usage projections.
- Reuse published configurations and draft creation for model and ordered
  fallback editing. Preserve route destination validation and durable audit.
- Compose provider account operations with encrypted credential storage and
  protected custody. Credential entry is write-only; responses are redacted.
- Keep existing owner authentication and authorization. IAM UI, integration,
  new roles, visual redesign, and inference activation are outside scope.

## TDD and delivery

First verify mixed, repeated-request and empty usage pages. The summary
must distinguish successful, failed and unknown attempts without deduplicating
them or treating page counts as account totals. For subsequent workflows,
test persistence after reload, invalid or stale writes, anonymous denial,
and absence of credential material in responses and logs. Run the focused
tests and `npm run check`. Deliver separately reviewable slices. The routing
writer and approved destination registry must be available before live writes.
Encrypted provider storage needs a reviewed custody integration before release.
