# Self-service registration diagnostics (#1211 / THE-224)

> Updated by #1217: Models and Routing & Fallback now use `mountModelRouterPanel`; discovery has its own admission window, separate reason codes and a safe log line; OpenRouter, Google and Cloudflare accounts are supported. The current behavior is in the [self-service contract](../../contracts/self-service-models.md#provider-dialects-1217). The Playground now uses `mountPlaygroundPanel` (#1218), and `self-service-panel.ts` has been removed. The text below records the #1211 investigation.

## Message provenance at main 5d42681b

Both consoles use `mountSelfServicePanel` in `src/management/self-service-panel.ts`.
The built-in dashboard injects that controller through
`src/management/builtin-management-browser.ts`; the shadcn workspace mounts it
through `src/management/shadcn/views/SelfServicePanel.tsx`. These strings have
**no dictionary i18n keys**: the controller selects inline English/Korean pairs
with `tr(en, ko)` using the console locale.

| Reported Korean message position | English equivalent | Original producer |
| --- | --- | --- |
| First | Operation unavailable. | `failure()` default branch, original lines 230–231 |
| Second | No success was confirmed. | Same string and branch; these first two messages are one notice |
| Third | Self-service models unavailable. | `render()` non-ready/non-denied state, original line 1023 |

`run()` catches a failed discovery, registration, registry read, router Save,
live test or reload and sets the failure notice. Initial `load()` concurrently
reads registered models, router configuration and (on the Models page) provider
accounts. Its catch sets state to unavailable unless the error is `denied`.
Consequently an initial failed load can display both the operation notice and
the unavailable-state message. A failed action after loading does not by itself
replace the ready state. A successfully accepted write followed by failed
readback has a separate warning against resubmission.

## HTTP and local failure matrix

The old request wrapper discarded every HTTP error body. These classifications
apply to every self-service request in both consoles:

| Condition | HTTP status / management error | Original panel result |
| --- | --- | --- |
| No session, expired session, changed credential/session identity | 401 / `unauthorized` | Clears panel, invokes existing login handling; no unavailable notice |
| Invalid method/query/body shape at browser boundary, Bearer header on management, invalid same-origin headers, CSRF/session proof failure, IAM Deny | 403 / `forbidden` | Permission denied; initial state denied |
| Invalid JSON, model schema/bounds, router candidate references/duplicates, unsupported account at registration, invalid discovery base path | 400 / `invalid_request` | Check model/candidates/bounds; initial state unavailable if a read returned 400 |
| Missing self-service composition, missing optional provider-account port, removed model, unusable discovery account | 404 / `not_found` | Generic operation unavailable; initial state unavailable |
| Alias collision with static/catalog/owned authority, duplicate model, model capacity, stale router generation | 409 / `conflict` | Configuration changed; retain draft |
| Management discovery/live admission throttle (12/minute) or live inference limits | 429 / `try_later` (or chat error envelope) | Rate-limit notice; initial state unavailable if a read returned 429 |
| Missing schema/columns/grants, audit insert/returning/sequence failure, non-durable audit, unavailable registry/invalid stored data, custody failure, upstream network/status/body failure | 503 / `unavailable` (or chat error envelope) | Generic operation unavailable; initial state unavailable |
| Fetch rejection, JSON parse failure, incompatible/malformed successful response or readback mismatch | No HTTP response, or local validation of 2xx response | Generic operation unavailable; initial state unavailable |

The handler's outer failure boundary returns sanitized 503 if even failure
auditing cannot complete. It does not bypass the audit gate to report success.
Missing session capabilities prevent either console from mounting this panel;
they do not directly generate these strings. A stale open panel can still see
404 after the server capability is removed. The approved-registry path also
fails closed for an unavailable static registry or a provider/alias collision.

Discovery previously mapped disabled, missing, cooling-down, unsupported-kind,
missing-reference and invalid-origin accounts to the same 404. It maps DNS or
mixed/private DNS rejection, TLS/connect/body deadline, redirects, non-200
upstream HTTP (including 401/403/404/429/5xx), oversized response, invalid JSON,
invalid/secret-bearing IDs and credential resolution failures to 503. No raw
upstream status body or exception should be shown to a user.

Live chat additionally uses the existing compatible chat error envelope:
unsupported request/capability/bounds is 400; missing model/inference permission
or no eligible candidates denies; limits return 429; unavailable current
identity/configuration, custody, accounting or upstream execution returns a
sanitized failure. These failures share the same panel HTTP classification.

## Confirmed defects and repair

1. The published self-service grant template grants `INSERT` on
   `self_service_management_audit`, but the implementation uses
   `INSERT ... RETURNING event_id`. PostgreSQL additionally requires column-level
   `SELECT(event_id)`. The original grant test never called the audit method,
   so it missed the defect. An actual management audit fails with permission
   denied, then the operation returns 503. Add only that column privilege.
2. The registration selector offered every enabled provider account, despite
   the narrower direct OpenAI-compatible execution contract. It now consumes
   server-computed eligibility and explains excluded accounts. No account or
   protocol is silently converted.
3. Protocol metadata alone allowed Codex OAuth accounts into this API-key JSON
   path even though their account-specific dialect is unsupported. Require
   `api_key` or `keyless_or_api_key` account authentication; include only the
   non-secret `auth_mechanism` metadata column in the narrow reader grant.
4. Generic frontend mapping hid both account eligibility and bounded discovery
   failure reasons. Responses now optionally include a reviewed `reason` code;
   both consoles render local English/Korean instructions from an allowlist,
   never server exception text. Unknown 503 failures tell the operator to check
   database grants, audit storage and key custody; 404 explains capability/version
   checks; 403 explains permission/session verification checks.

`GET /management/v1/registered-models` adds `accounts`, an array of
`{accountId,eligible,reason?}` without credential references or envelopes. Reasons
are `account_not_found`, `account_disabled`, `account_credential_missing`,
`account_protocol_unsupported`, `account_auth_unsupported`,
`account_origin_unsupported`, and `account_cooldown`. Registration/discovery use
the same validator; missing accounts return 404 and other eligibility failures
return 400. Runtime selection continues to exclude ineligible accounts.
Discovery adds `discovery_endpoint_unavailable`,
`discovery_credential_unavailable`, `discovery_rejected`, and
`discovery_response_invalid` on 503. Existing `error` values remain unchanged.
If metadata audit failure reporting itself fails, 503 adds
`management_audit_unavailable` and both consoles name the required audit
INSERT, `SELECT(event_id)`, sequence and durable-storage checks. It never
confirms success or returns private database diagnostics.

## Intentional restrictions and upgrade behavior

The review follow-up applies account eligibility to callable Playground choices and new router candidates, while retaining saved definitions and existing candidates for repair. Reload reconciles live selection; routers need at least one eligible enabled candidate. Recovery guidance appears on every panel. Contradictory `credential_configured=false` metadata rejects when the catalog forbids keyless operation, without rejecting genuine catalog-supported keyless accounts.

Providers & Keys supports native Anthropic/Google, delegated OpenRouter,
Cloudflare-specific credentials, OAuth/account sessions and other specialized
accounts. Creating such an account does not certify the self-service JSON path.
Use their existing adapters; this repair adds no native or delegated transport.
The `openrouter` kind and `openrouter.ai` including subdomains remain excluded,
even when labeled custom. Known catalog kinds retain their canonical origins.

Custom provider-account storage accepts a broader safe-public HTTPS syntax than
this execution path. Self-service additionally requires a canonical public DNS
hostname, port 443, no IP literal and no trailing dot. Custom ports, public IP
literals and trailing dots can therefore be stored as accounts but remain
ineligible here; the panel explains how to update the origin. Loopback/private
origins remain blocked. Public DNS resolution is pinned and every returned
address must be permitted. No SSRF restriction was relaxed.

Eligible provider accounts created before migration 021 work without rotating
their keys or recreating their rows. Migration 021 adds no account conversion.
Existing optional provider/envelope schemas and external wrapping-key custody
must already be installed and usable by the provider writer and inference role.

## Disposable reproduction and rollout

The self-service integration suite runs with
`IAMROUTER_MIGRATION_TEST_SOCKET=/tmp/<disposable-socket>` on port 55438. It
creates unique schemas and roles and never targets a deployed database. Its
owner-flow case installs the existing LXC inference grant contract and the
self-service template, with separate management reader, provider writer and
inference roles. It exercises Providers & Keys creation, discovery, registration,
approved registry, catalog, all router strategies, actual Playground fallback,
Bearer discovery/chat, quotas, budgets and token revocation. Only the test
transport redirects a validated synthetic public hostname to loopback HTTP;
production DNS/TLS/SSRF checks are unchanged.

The added audit regression fails under the original template with PostgreSQL
`permission denied for table self_service_management_audit`. After granting only
`SELECT(event_id)`, it passes. Reader envelope denial, runtime configuration/history
write denial, and transaction rollback remain covered.

LXC 125 rollout requires review/merge, the new application/browser bundles and
explicit additive grants on its **actual** provider writer and reader/runtime
roles: `SELECT(event_id)` on the self-service management audit for the writer,
and `SELECT(auth_mechanism)` on provider accounts wherever metadata is read.
Verify the rest of the published template and existing IAM, catalog alias,
owned-publication, envelope, gateway audit, usage and reservation grants.
Do not grant inference a role membership or configuration writes. No new
migration or credential rotation is required. Independent live infra findings
must establish which of these prerequisites are missing on LXC 125; local
reproduction alone cannot certify live configuration or provider credentials.
