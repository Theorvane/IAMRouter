# Scoped guardrail policy and ZDR retention attestations (#1292 / THE-300)

This is the Lane A pure contract for scoped account guardrails and administrator-reviewed retention/ZDR attestations. It implements policy validation/evaluation, fail-closed retention eligibility and optional SQL storage metadata only. Runtime enforcement, persistence writers, management surfaces, alerts, session-affinity routing and gateway enforcement are later lanes; this contract and the [implementation plan](../docs/plans/1292-guardrail-policy.md) document those boundaries without wiring them.

Owner decisions confirmed on 2026-12-30 (`e26080`):

1. Scopes are the single organization plus `principal`, `key`, `router` and `provider_account` intersection. No invented monetary defaults.
2. Reset windows are UTC calendar day and month, with a deduplicated 80% alert notification, a 100% hard block, and unsettled holds retained across rollover.
3. ZDR requires administrator-reviewed dated vendor evidence with strict opt-in. Every provider stays `unknown` until verified; all six currently allowed providers (`nvidia`, `ollama`, `zhipu`, `groq`, `google`, `mistral`) default to `unknown`. Unverified Jev Choice, judge and live preview are skipped even with `sharePrompt=false`. Stored content and `google_cache` create/reference plus the `cached_content` alias are forbidden under ZDR.
4. Session affinity is an opt-in `X-Session-Id` feature per router: a five-minute-idle, equal-best-tier local tie-breaker only. A valid Jev winner still leads, and PR #1282 round-robin, deferral, cooldown and breaker behavior is preserved. It is documented here and in the plan only for Lane A; later lanes implement it per the #1292 sequence (`guardrail-egress` and `cache-warm-affinity` / THE-289 PR 3).

## Module contract

`src/policy/guardrail-policy.ts` is pure, deterministic and side-effect-free. It receives explicit inputs and never reads a clock, environment, database or network.

- Scope kinds are exactly `org`, `principal`, `key`, `router` and `provider_account`. Scope IDs are validated exact identifiers without wildcards. Duplicate `(scopeKind, scopeId)` entries, unknown fields, missing or non-positive non-integer `version`/`generation`, negative/NaN/Infinity/non-safe numbers, invalid currency or units, malformed lists, invalid thresholds and malformed context/destination values reject. Validation failures fail closed (`invalid_policy`, `invalid_context`, `invalid_destination` or `invalid_input`).
- Single-organization consistency: multiple distinct `org` scope IDs reject, and any supplied `org` scope whose `scopeId` disagrees with context `orgId` rejects with `invalid_context`. A policy with zero `org` rows remains valid for intentionally unconfigured deployments.
- Allow/deny lists are `allowedProviders`, `deniedProviders`, `allowedModels`, `deniedModels`, `allowedRegions` and `deniedRegions`. Entries are normalized trimmed non-empty strings matched exactly (case-safe) and never widened across scopes. Allowlists present across applicable scopes intersect; denylists union across all applicable scopes; deny always beats allow, including a contradiction in one scope. Effective allowlists are nullable arrays directly: `null` is unrestricted/unconfigured, `[]` is configured deny-all, and `[...]` is restricted. There is no parallel configured flag or wrapper state.
- Caps are explicit nullable fields: `dailyUsdMicros`, `monthlyUsdMicros`, `dailyTokens`, `monthlyTokens`, `requestsPerMinute` and `requestsPerDay`. Omitted or `null` means uncapped by that field; there are no invented monetary defaults. USD caps are safe non-negative integer micro-USD; `parseUsdStringToMicros` parses exact non-negative decimal strings up to six fractional digits with integer arithmetic (no floating-point drift). Effective caps take the most restrictive configured value across applicable scopes.
- `alertThresholdPercent` accepts integers `1..99`. When any cap is configured and the field is omitted, it defaults to the owner-approved `80`; when no cap is configured it stays `null`. `100` is always the hard stop and is not a configurable alert threshold. Multiple applicable thresholds take the minimum.
- `utcCalendarDayWindow(nowMs)` and `utcCalendarMonthWindow(nowMs)` return half-open `[startIso, endIso)` UTC boundaries with epoch milliseconds and stable keys (`utc-day:YYYY-MM-DD`, `utc-month:YYYY-MM`). Month boundaries handle leap years and December-to-January rollover. `retainUnsettledHoldsAcrossRollover` keeps every unsettled hold and marks whether it was carried from another window; it never drops holds.
- `requireZdr` is a strict OR across applicable `org`, `principal`, `key`, `router` and request-level locks. A `provider_account` lock applies only to destinations on that account. `sessionAffinityEnabled` defaults to `false` and only an explicit router-scope opt-in enables it.
- `evaluateGuardrailPolicy` returns a structured `allow` or `deny` decision, stable reason code, matched scope versions/generations, effective intersected allowlists and unioned denylists, effective caps, UTC windows whenever `nowMs` is valid, `resolvedAccountId`, and a sanitized exclusion summary containing no prompt text, API keys or secrets.
- Resolved policies are explicitly bound to `resolvedAccountId: string | null` (from the destination or context account, or `null` when no account was supplied). `evaluateCandidateDestination` evaluates a destination's `providerKind`, `accountId`, `modelId` and `region` against that resolved policy and fails closed on binding violations: `account_scope_unbound` when the policy has no account binding and `account_scope_mismatch` when the destination account differs from `resolvedAccountId`, before any provider/model/region check. Callers must resolve per exact candidate account (or supply the destination to resolution); a policy resolved for account A or with no account can never be reused for account B. Resolution itself never claims ZDR verification; callers must evaluate retention eligibility before an upstream call.

## Retention and ZDR evidence contract

`src/policy/retention-evidence.ts` is a pure, deterministic administrator-reviewed evidence gate, strictly separate from catalog defaults, discovered inventory, modality metadata or successful-call observations. Provider availability never implies ZDR.

`DEFAULT_UNVERIFIED_PROVIDER_KINDS` explicitly lists the six providers whose default posture is `unknown`:

| Provider kind | Default posture | Strict ZDR eligibility without dated evidence |
| --- | --- | --- |
| `nvidia` | `unknown` | Deny (`zdr_evidence_missing`) |
| `ollama` | `unknown` | Deny (`zdr_evidence_missing`) |
| `zhipu` | `unknown` | Deny (`zdr_evidence_missing`) |
| `groq` | `unknown` | Deny (`zdr_evidence_missing`) |
| `google` | `unknown` | Deny (`zdr_evidence_missing`) |
| `mistral` | `unknown` | Deny (`zdr_evidence_missing`) |

The evidence model has an explicit `posture` (`verified_zdr`, `retains`, `unknown`), `trainingPolicy` (`no_training`, `may_train`, `unknown`), `collectionPolicy` (`no_collection`, `may_collect`, `unknown`) and `cachePolicy` (`no_persistent_cache`, `persistent_allowed`, `unknown`). Each attestation is bound to exact `providerKind`, strict HTTPS `origin` (scheme, valid host and optional port only; no path, query, fragment, userinfo or trailing slash), `path`, `operation`, `accountId`, lossless `credentialRevision`, `upstreamModelId`, `modelVersion` (nullable), `region`, `tierOrPlan`, valid HTTPS `evidenceUrl` (real host with optional document path/query), `contractRevision`, `reviewer`, `verifiedAt`, `expiresAt`, `revokedAt` and positive `generation`. Malformed origins such as `https://api.groq.com/path?x=1`, `https://api.groq.com#frag`, `https://`, `https://api.groq.com/` or values with userinfo reject; malformed evidence URLs such as bare `https://` or `https:///path` reject. Host and port policy is identical in TS and SQL: require qualified DNS hostnames only (at least one dot, valid bounded labels, non-numeric TLD; reject single-label bare hosts, raw IPv4 and bracketed IPv6 literals), optional port `1..65535` with no leading zeros, and reject trailing dots/userinfo/origin paths; qualified HTTPS document paths and queries remain valid.

Credential revisions preserve string versus numeric identity end-to-end. `encodeCredentialRevision` / `decodeCredentialRevision` map `string` to `{kind: "string", value}` and non-negative safe integer `number` to canonical `{kind: "number", value}`, rejecting non-canonical numeric text such as `"07"`, negative values or out-of-range numbers. TS matching is exact (`7` never matches `"7"`), and the SQL table stores both `credential_revision_kind` (`string` or `number`) and canonical `credential_revision` text so `7` and `"7"` round-trip distinctly.

`evaluateRetentionEligibility(target, attestations, { nowMs, requireZdr, auxiliaryKind? })`:

- With `requireZdr: false`, returns allowed with the actual unambiguous posture metadata only when valid matching evidence exists, and never claims `verified_zdr` without matching valid evidence. Missing, malformed, conflicting, revoked, expired or mismatched evidence surfaces `unknown` and `zdrVerified: false`.
- With `requireZdr: true`, denies closed with stable reasons:
  - missing/empty evidence: `zdr_evidence_missing`; unreadable/malformed record or invalid interval: `zdr_evidence_invalid`;
  - exact binding mismatch in any of the fields above (including credential revision kind/value): `zdr_evidence_mismatch`;
  - conflicting active matching terms (for example `verified_zdr` versus `retains`/`unknown`, or different evidence terms at the same or newer active generation): `zdr_evidence_conflict`;
  - revoked at or before `nowMs`: `zdr_evidence_revoked`;
  - `expiresAt <= nowMs`: `zdr_evidence_expired`; `verifiedAt > nowMs`: `zdr_evidence_not_yet_valid`;
  - non-strict posture, training, collection or cache terms: `zdr_posture_not_verified`, `zdr_training_not_prohibited`, `zdr_collection_not_prohibited` or `zdr_cache_not_prohibited`.
  - Only an exact active match with `posture: verified_zdr`, `trainingPolicy: no_training`, `collectionPolicy: no_collection` and `cachePolicy: no_persistent_cache` returns `zdr_verified`.

Auxiliary operations are separately gated:

- `isJevAllowedUnderZdr` covers Jev Choice, reply judge and live preview. It returns `false` unless an exact valid `verified_zdr` attestation matches the Jev binding and operation. `sharePrompt: false` never waives this check.
- `isStoredCacheOperationAllowedUnderZdr` unconditionally denies `google_cache` `create` and `reference` and the `cached_content` alias under strict ZDR, regardless of evidence. Separately authorized cleanup `delete` of existing objects is allowed only to flag `cleanup_delete_only`; it performs no gateway action here.
- `isStoredContentAllowedUnderZdr` returns `false` while ZDR is required, forbidding stored prompt/response content.

## SQL contract (`contracts/sql/guardrail-policy.sql`)

The optional standalone PostgreSQL-compatible contract is not registered in `migrations/`, changes no migration digest and is not applied to any live database by this change. It stores metadata only.

- `guardrail_policy_scope` has a non-deferrable `(scope_kind, scope_id)` primary key, positive `version`/`generation`, `require_zdr` and `session_affinity_enabled` defaulting to `false`, nullable allowlists, non-null default-empty denylists, nullable explicit caps with non-negative/positive checks and no default monetary amounts, a default-80 `alert_threshold_percent` constrained to `1..99`, `updated_by` and `updated_at`. Partial unique index `guardrail_policy_scope_single_org_idx` on `((true)) WHERE scope_kind = 'org'` allows at most one org row and zero org rows while permitting unlimited other scopes.
- `provider_retention_attestation` has a non-deferrable `attestation_id` primary key, exact binding columns, closed-set posture/policy checks, PostgreSQL regex CHECK constraints for strict `origin` (no path/query/fragment/userinfo/trailing slash) and `evidence_url` (real host with optional path/query), lossless `credential_revision_kind` (`string`/`number`) with canonical numeric text check, nullable `model_version`/`revoked_at`, `expires_at > verified_at`, positive `generation`, and an active-lookup index on `(provider_kind, account_id, upstream_model_id, origin, path, operation)` where `revoked_at IS NULL`.
- Monotonic write invariant: `BEFORE UPDATE` triggers reject `NEW.version <= OLD.version` or `NEW.generation <= OLD.generation` on `guardrail_policy_scope`, and reject `NEW.generation <= OLD.generation` on `provider_retention_attestation` (SQLSTATE `23514`). Inserts start at version/generation >= 1. Lane B writers use explicit conditional-write CAS: read the current row and expected `version`/`generation`, update with `WHERE scope_kind = $1 AND scope_id = $2 AND version = $expectedVersion AND generation = $expectedGeneration`, write strictly greater values (typically +1) atomically with audit in one transaction, and treat zero updated rows as a stale-configuration conflict (for example 409) with no silent retry or partial mutation; callers must re-read and retry explicitly. Evidence writers insert a new strictly greater `generation` for the binding or use conditional generation checks and never lower or repeat a generation; zero-row conflicts are rejected rather than overwritten. Lane A adds triggers and documents the CAS contract only; no persistence writer is wired.
- Both tables revoke `PUBLIC` privileges. No seed rows, default verified evidence, prompt text, response bodies or provider keys are stored.

## Lane dependencies and product boundaries

Exact dependency sequence with #1292:

1. **Lane A (`guardrail-policy`):** active now (independent foundation): pure guardrail policy validation/evaluation, UTC window metadata, retention/ZDR evidence gate, Jev/cache restrictions, optional SQL contract, contract and plan.
2. **Lane B (`guardrail-budgets`):** after Lane A.
3. **Lane C (`guardrail-egress`):** after A, B, PR #1290, PR #1291, Option A PRs 1-2.
4. **Lane D (`routing-guardrails`):** after C + Option A PR 2.
5. **Lane E (`cache-warm-affinity` / THE-289 PR 3):** after C + THE-290 PR 2 cache-token ledger (client memory reserved for PR 4).
6. **Later provider-preferences override PR:** after C/E.

Product boundaries: Models only enables models; Routing owns guardrail policy and routing semantics; there is no FreeLLMAPI import UI, no custom provider shortcut, no automatic provider fallback widening, and no live database or deployment mutation in Lane A. Affinity is contract-only here and must never override a valid Jev winner, IAM Deny, health/cooldown/breaker, caps or ZDR gates. `google_cache` create/reference and `cached_content` aliases remain forbidden under ZDR, while cleanup delete stays separately authorized.
