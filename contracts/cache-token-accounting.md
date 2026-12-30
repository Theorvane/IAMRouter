# Cache read/write token accounting

Issue `#1297` (`THE-290` PR 2). Plan: [1297-cache-token-accounting](../docs/plans/1297-cache-token-accounting.md).

The existing `usage_records.record` JSONB `usage` object adds optional nullable unsigned
safe-integer `cacheReadTokens` and `cacheWriteTokens` fields. No SQL migration or change
to stored configuration JSONB is required. Writers read already-normalized
`prompt_tokens_details.cached_tokens` and `prompt_tokens_details.cache_write_tokens`
(OpenAI cached tokens, Anthropic cache read/creation counters, Google
`cachedContentTokenCount`); raw provider payloads and unrelated detail keys stay out of
storage, logs, audits and errors.

Semantics are strict:

- Absent legacy fields, missing details, explicit `null` and invalid provider detail
  values are unknown (`null`). Invalid or malformed persisted cache counters are rejected
  by the strict stored-row reader. Unknown is never coerced to `0`. New writes omit
  unknown nullable cache keys from the stored JSONB to preserve legacy serialization, and
  idempotent replay treats absent and `null` cache keys equivalently only for these two
  optional fields while explicit `0` and changed positive counts still conflict.
- Explicit `0` remains `0` and is distinct from unknown. Positive safe integers are
  preserved exactly; cache counters never change `promptTokens`, `completionTokens`,
  `totalTokens`, reservation liabilities, quota math or `estimate-cost.ts`.
- Cache counters are informational categories only. They never add to prompt/input tokens
  and never claim provider-billed savings, TTL guarantees or invoice reconciliation.

## Management surfaces

- Validated usage JSON and CSV retain per-record `cacheReadTokens`/`cacheWriteTokens`
  (CSV columns `cache_read_tokens` and `cache_write_tokens`; unknown stays empty, zero
  stays `0`).
- Per-record details show cache read/write tokens, per-record read hit (`Yes`/`No`) and
  read share of prompt, with unknown labels rather than zero.
- Current-page analytics, the Overview payload and the active Overview hero card expose
  reporting coverage (attempts with valid cache read counters), hit rate (`positive read
  attempts / attempts reporting valid reads`), token fraction (`summed reads / summed
  prompt` only on matched rows reporting both) and cache write totals. A zero denominator
  or unrepresentable unsafe aggregate yields unknown (`null`); aggregate sums use exact
  `BigInt` accumulation before safe-integer conversion. Possible duplicates and
  possibly-billed attempts remain separate counts; included attempts are never silently
  deduplicated or presented as savings.
- Sanitized routing trace attempts may carry optional bounded `cacheReadTokens` and
  `cacheWriteTokens` values. Existing authentication, IAM, self-redaction, usage audit
  and trace read gates remain unchanged; denied reads expose no usage or cache metrics.

PR 3 (`THE-289` cache-warm affinity) and PR 4 (client-held opt-in session memory) remain
separate follow-ups. Durable Google cache ownership, live provider verification and
provider-billed savings remain open.
