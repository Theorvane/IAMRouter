# Discovery policy (#1239 / THE-250)

Official direct OpenAI (`openai`, `https://api.openai.com`), Google (`google`, `https://generativelanguage.googleapis.com`) and Mistral (`mistral`, `https://api.mistral.ai`) default to all valid discovered candidates under existing parser/security/modality limits, without additional curated caps or pricing filters. A nonofficial origin does not obtain this default by claiming a provider kind. xAI and DeepSeek are absent from the baseline catalogue. Anthropic lacks a self-service list dialect. No new dialect is implemented.

Other kinds, mixed-tier vendors, inference hosts, aggregators and custom endpoints default to reviewed discovery. Initial evidence is upstream `price: "free"`, or explicit decimal-zero prompt and completion pricing with every additional advertised component zero. Conflicting fields/duplicates lose free evidence. Missing, invalid, underflowed positive and mixed pricing are never free; names, suffixes, billing tier, quota and liability ceiling are not evidence. Provider declaration is not verified entitlement. No historical hosted-list registry is bundled as current reviewed membership; Infra mapping and future curated provenance remain pending.

Raw discovery JSON retains numeric-token provenance for zero pricing: a nonzero token such as `1e-9999` that rounds to zero cannot establish free evidence. A private non-enumerable marker changes neither parsed values nor serialized catalogue data. Runtimes without JSON reviver source context conservatively treat numeric zero as unproven; exact string-zero evidence remains available. This restriction does not filter all-mode candidates.

Reviewed selection uses exact-ID deduplication from the parser, code-point sorting and a 500-candidate cap before automatic chat registration. All mode retains parsed order and existing limits. Preview, latest, dated and fine-tuned IDs are not substituted or semantically merged. Provider/account display grouping and ordering never merge saved bindings or final-provider choices across accounts.

The source-confirmed [FreeLLMAPI cd65d648 parser](https://github.com/tashfeenahmed/freellmapi/blob/cd65d6485788dfc7828f06c1147cdea207b28322/server/src/services/model-discovery.ts) informs explicit price evidence and bounded sorted discovery. Its manual/custom/built-in rules differ; no universal pricing filter, destructive catalogue sync, hosted-list parity or current production revision is inferred.

## Shared boundaries

Every Models discovery and account create/update/rotation/enable caller reaches the common policy-filtered synchronization boundary. Only missing compatible chat entries are saved, disabled; existing definitions/flags/IDs and router membership/order are untouched. Saved legacy rows remain visible. Explicit authorized Models activation may select compatible edge candidates, retaining unknown confirmation and provider non-chat denial. Routing never activates models.

Both consoles use the shared Models panel. Discovery responses annotate each entry with `recommended` and expose policy version/providerDefault/override/effective/status. **Show all discovered candidates** is temporary presentation only: zero requests, preference writes, auto-registration, activation or router changes. Raw cached inventory is independent of policy, so overrides take effect without requiring a new upstream fetch.

An account selector writes `{action:"discovery-policy",accountId,policy:"auto"|"all"|"reviewed"}` through the existing authenticated, CSRF-protected, provider-management-write-authorized `/management/v1/registered-models/write` boundary. Durable `discovery-policy:write` audit is in the same transaction. Later scans can save newly permitted entries disabled. Success requires authoritative readback; failed write/readback never claims success.

## Optional persistence and rollback

When catalogue loading/population fails (including the saved-model limit), the same authorized discovery boundary accepts `{accountId,policyOnly:true}` with no other discovery options. It reads policy without provider contact or inventory synchronization, retaining normal admission/authentication/CSRF/IAM/audit. Models uses this fallback to retain the selector and readback, so a broad override can be reverted while inventory remains unavailable.

Policy-only reads require an existing account identity, independently of execution readiness, credentials, cooldown or model-list dialect. Fresh cooldown accounts receive this metadata-only read in both consoles, and their override readback stays on that path. Real discovery retains its existing cooldown, enabled-state and protocol gates.

[self-service-discovery-policy.sql](sql/self-service-discovery-policy.sql) is a separately provisioned v1 optional side store, not a runtime migration or production schema application. It uses a logged ordinary table with no RLS, a primary account key and validated FK to `management_provider_accounts(account_id) ON DELETE CASCADE`. Reads reject malformed/unsupported versions, use bounded savepoint isolation (200ms statement / 100ms lock waits), and visibly fall back to provider defaults as missing/unavailable. Failed optional reads cannot poison primary saves. No secret, billing field or strict account/model/router JSON key changes.

Explicit writes require valid v1 data, an existing locked account, a healthy table and mandatory audit. Write/audit failures abort the transaction. Provisioning needs separately reviewed scoped SELECT/INSERT/UPDATE for the management writer; PUBLIC gets none. A table without the validated cascading FK is rejected. Current and old account deletion cascade atomically, preventing ID reuse inheriting stale overrides; ordinary updates/rotations retain the preference.

Exact b1d389c2 and b7dbba81 can read/edit/resave unchanged primary data with or without this table; they ignore the new policy and retain their old discovery behavior. Downgrade matching server/assets. No retroactive policy enforcement by old binaries is claimed. Synthetic 3357 saved / 2218 enabled / 34 account fixtures preserve all 2218 ordered router/custom-1 candidates; these are not live aggregates.
