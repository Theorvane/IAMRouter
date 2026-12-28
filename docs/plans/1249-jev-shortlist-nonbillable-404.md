# Shortlist large Jev routes and retry verified nonbillable model rejections

## Issue and problem

- Issue: `#1249`; Linear `THE-263` ([Linear THE-263](https://linear.app/theorvane/issue/THE-263/shortlist-large-jev-routes-and-retry-verified-nonbillable-model)), child of `THE-255`.
- Baseline: `9e897ac734095847c4dd1ac15e4aa6ea6dbda239` (`main` after diagnostics PR #1247; strictly zero CSS/theme overlap with open Signal Orange PR #1248).
- Problem and affected users:
  1. Large Jev routes exceeding `MAX_JEV_OPTIONS` (255) or `MAX_JEV_WIRE_STATE_CHARS` (32,768) abort locally before contacting Jev (`candidate-limit` / `state-limit`), preventing Jev from participating in multi-thousand-candidate catalogues such as `router/custom-1` (2,218 configured / 2,124 eligible candidates).
  2. Upstream HTTP `404` stops multi-candidate failover unconditionally even when a verified provider returns a structured, machine-readable, guaranteed-nonbillable model-not-found error. Conversely, blanket HTTP 404 retry or generic phrase matching is unsafe because third-party gateways (including NVIDIA NIM) do not provide an authoritative machine-readable model-missing code or nonbilling contract.

## Scope and expected behavior

- In scope:
  1. **Deterministic bounded Jev shortlist (`src/routing/owned-strategy.ts`):**
     - When eligible candidates exceed `MAX_JEV_OPTIONS` (255) or `MAX_JEV_WIRE_STATE_CHARS` (32,768), shortlist deterministically in exact explicit priority and stable ASCII ID order (`administratorOrder`, i.e., `priority` ascending then `id` ascending) after IAM, modality/capability, health, and runtime cooldown/circuit filtering.
     - Preserve complete unmodified candidate objects within both caps (strict prefix cut so no lower-priority candidate jumps ahead of an earlier priority candidate). Fail closed with `fallbackReason: 'state-limit'` and zero secret/transport calls if fewer than 2 complete candidates fit.
     - Preserve the complete eligible local fallback set behind any Jev choice or fallback, and preserve existing prompt-sharing consent, tool-continuation short-circuiting, attempt limits, deadlines, IAM, and reservation semantics.
     - Preserve strict `RangeError` rejection in `serializeJevDecisionWireBody` for oversized raw object state.
  2. **Bounded audit, trace, and Playground UI shortlist metadata (`src/routing/routing-trace.ts`, `src/audit/owned-routing-event.ts`, `src/shared/audit/event-projection.ts`, `src/routing/owned-route.ts`, `src/management/playground-panel.ts`, `src/management/i18n/{en,ko}.ts`):**
     - Record optional closed-shape `shortlist: { eligibleCount, shortlistedCount, omittedCount, reason }` where `reason` is strictly `'candidate-limit' | 'state-limit' | 'candidate-and-state-limit'` (never prompts, credentials, or unbounded candidate IDs).
     - Enforce strict count-and-reason invariants on both write/read audit projection (`event-projection.ts`) and trace sanitization (`routing-trace.ts`): `2 <= eligibleCount <= 8192`, `0 <= shortlistedCount <= 255`, `omittedCount >= 1`, `shortlistedCount + omittedCount === eligibleCount`, and exact reason-vs-count compatibility (`candidate-limit` requires `eligibleCount > 255 && shortlistedCount === 255`; `state-limit` requires `eligibleCount <= 255 && shortlistedCount < eligibleCount`; `candidate-and-state-limit` requires `eligibleCount > 255 && shortlistedCount < 255`).
     - Emit `shortlist` on `owned-selection` audit events only when shortlisting occurred (leaving non-shortlisted `owned-selection` events unchanged), strictly validated on write and read in `event-projection.ts`.
     - Display bounded EN/KO shortlist counts and reason in Playground's existing `pg-meta` line (zero CSS changes; zero duplicate diagnostics from #1247).
  3. **Authoritative provider-specific nonbillable model-missing HTTP 404 retry (`src/providers/public-endpoint-network.ts`, `src/providers/direct-chat.ts`, `src/providers/direct-openai-stream.ts`, `src/providers/direct-openai-function-stream.ts`, `src/routing/invoke-jev-managed-route.ts`, `src/routing/failure-disposition.ts`, `src/gateway/self-service-runtime.ts`, `src/gateway/postgres-owned-chat-handler.ts`):**
     - Add an explicit opt-in contract flag `authoritativeModelNotFoundContract?: 'openai-direct'` on `DirectProviderRegistration`, enabled **only** when the caller has verified `providerKind === 'openai'` and pinned origin `'https://api.openai.com'`, consistently across both non-streaming (`stream: false`) and pre-SSE streaming (`stream: true`, zero SSE bytes emitted) paths.
     - On HTTP `404` for verified OpenAI direct calls only, perform a bounded UTF-8 JSON read (max 16 KiB, abort-safe, never retaining or logging raw error text), reject any duplicate JSON object keys at any nesting depth (including Unicode-escaped keys), require absent `usage` property (`!Object.hasOwn(root, 'usage')`, rejecting `usage: null`), and verify `error.type === 'invalid_request_error'` and `error.code === 'model_not_found'` (zero phrase matching, zero delivered content). Any 404 body read error, abort, close, overflow, or timeout preserves HTTP `404` with empty body and fails closed (`disposition: 'stop'`, `possiblyBilled: true`) instead of becoming a retryable network or timeout error.
     - Documented operational nonbilling assumption: OpenAI publishes `invalid_request_error` / `model_not_found` as a pre-execution request rejection but does not publish a contractual zero-billing SLA. Treating a strictly verified direct-OpenAI `model_not_found` 404 (with absent `usage` and zero delivered content) as unbilled (`possiblyBilled: false`, suppressing `possibleDuplicate` on failover) is an explicit documented operational assumption, not a vendor-warranted billing guarantee.
     - In `classifyRoutingFailure`, HTTP `404` continues to return `disposition: 'stop'` (`cause: 'client-error'`) by default and whenever `possiblyBilled !== false` or `verifiedNonbillableModelMissing !== true`. Only when `httpStatus === 404 && verifiedNonbillableModelMissing === true && possiblyBilled === false && !contentDelivered && !clientAborted` does it return `disposition: 'failover'`, `cause: 'model-not-found'`, `healthSignal: 'circuit-failure'`.
     - Leave NVIDIA NIM (`integrate.api.nvidia.com`), Anthropic (`api.anthropic.com`), Google Gemini (`generativelanguage.googleapis.com`), OpenRouter (`openrouter.ai`), and all generic OpenAI-compatible gateways strictly terminal on HTTP `404` (`disposition: 'stop'`, `possiblyBilled: true`) due to insufficient structured/nonbilling evidence.
  4. **Documentation & Infra coordination (`contracts/self-service-models.md`, `src/management/model-router-panel.ts`, `src/management/builtin-management-dashboard.ts`):**
     - Document the shortlist policy, the strict OpenAI-direct-only nonbillable 404 contract, the explicit NVIDIA/Anthropic/Google/OpenRouter 404 evidence limitations, prompt-sharing consent defaults, and the separate `jev.sanhouse.kr` egress prerequisite on LXC 125 (`/opt/infra/iamrouter-1700-egress-distinct-20261223/nginx.conf`) requiring Infra/owner approval.
- Out of scope:
  - Production/LXC 125 changes, egress nginx edits, live provider calls, or saved router configuration mutations.
  - CSS/styling changes (deferred to Signal Orange PR #1248).
  - Duplicate diagnostics already delivered in PR #1247.
  - Database SQL migrations (`migrations/001..021` untouched).
- Permission, secret, usage, and audit effects:
  - Existing IAM (`llm:InvokeModel`, `llm:UseProvider`), Default Deny, modality filtering (only evidenced non-chat excluded for chat), prompt-sharing consent (`sharePrompt: false` default), attempt limits, deadlines, and durable reservation fences remain unchanged.
  - Ambiguous or `possiblyBilled: true` 404s never retry and keep conservative `possiblyBilled: true`.
  - Audit `owned-selection` events gain an optional strictly bounded `shortlist` record (integers + 3-value enum only) when shortlisting occurs; non-shortlisted events remain byte-for-byte identical.

## Design

- Proposed flow and affected components:
  - `src/routing/owned-strategy.ts`: export `selectJevShortlist` enforcing `administratorOrder` prefix selection under `MAX_JEV_OPTIONS` (255) and `MAX_JEV_WIRE_STATE_CHARS` (32,768), returning bounded `JevShortlistSummary` when candidates are omitted.
  - `src/routing/routing-trace.ts`, `src/audit/owned-routing-event.ts`, `src/shared/audit/event-projection.ts`, `src/routing/owned-route.ts`: carry and strictly validate optional bounded `shortlist` metadata through trace sanitization, self-redaction, and PostgreSQL audit projection.
  - `src/providers/direct-chat.ts`, `src/routing/invoke-jev-managed-route.ts`, `src/routing/failure-disposition.ts`, `src/gateway/self-service-runtime.ts`, `src/gateway/postgres-owned-chat-handler.ts`: implement opt-in OpenAI-direct structured `model_not_found` verification (16 KiB bounded JSON inspection, zero phrase matching, fail-closed on malformed/oversized/ambiguous bodies) and double-gated `classifyRoutingFailure` failover.
  - `src/management/playground-panel.ts`, `src/management/model-router-panel.ts`, `src/management/builtin-management-dashboard.ts`, `src/management/i18n/{en,ko}.ts`: display bounded shortlist counts/reason in Playground's `pg-meta` and update Jev strategy help copy without touching CSS files or duplicating PR #1247 diagnostics.
- Alternatives considered and reason for the choice:
  - Cross-provider round-robin shortlisting was rejected because it reorders lower-priority candidates ahead of higher explicit administrator priorities; strict `administratorOrder` prefix selection preserves explicit priority and stable ASCII ID ordering within eligibility/health priorities.
  - Blanket HTTP 404 retry and generic message/phrase matching were rejected because providers without a machine-readable model-missing code and nonbilling guarantee (including NVIDIA NIM, Anthropic, Google, OpenRouter, and arbitrary OpenAI-compatible gateways) cannot be distinguished from endpoint errors or potentially billed failures without fabricating safety claims.
- Open decisions and dependencies:
  - `jev.sanhouse.kr` egress allowlisting on LXC 125 (`/opt/infra/iamrouter-1700-egress-distinct-20261223/nginx.conf`) is a separate Infra/owner-approved prerequisite before live Jev calls succeed in production.
  - Adding structured nonbillable 404 support for NVIDIA NIM or other providers remains blocked until authoritative vendor error schemas and nonbilling guarantees exist.

## TDD plan

- Red phase tests:
  1. `test/sanhouse-strategy.test.ts`: 2,124 / 2,218 candidate counts, 255-option cap, 32,768 serialized-byte cap (with and without `sharePrompt`), deterministic explicit-priority + stable-ID ordering independent of input permutation, valid Jev choice and fallback, `<2` fitting candidates failing closed with `state-limit` and 0 transport/secret calls, and bounded `shortlist` metadata with zero prompt/credential/ID leakage.
  2. `test/phase1-routing-planner.test.ts` & `test/owned-audit-projection.test.ts`: `classifyRoutingFailure` stops on bare HTTP 404, stops on `verifiedNonbillableModelMissing: true` with `possiblyBilled: true`, and fails over ONLY when `httpStatus === 404 && verifiedNonbillableModelMissing === true && possiblyBilled === false && !contentDelivered && !clientAborted`; end-to-end 2,218-candidate Jev shortlist + full local fallback + unchanged `maxAttempts`/deadline/IAM/reservation behavior; strict `owned-selection` audit projection validation (accepts valid bounded `shortlist`, rejects malformed/extra/secret keys).
  3. `test/self-service-models.test.ts`: direct OpenAI (`https://api.openai.com`) 404 with `{ error: { type: 'invalid_request_error', code: 'model_not_found' } }` fails over with `possiblyBilled: false`; ambiguous OpenAI 404 (wrong code / plain text / phrase-only message / oversized body) stops; NVIDIA NIM (`https://integrate.api.nvidia.com`) 404 stops even if body carries OpenAI-shaped JSON; reservation/usage/attempt-limit/deadline/IAM semantics stay unchanged.
  4. `test/playground-panel.test.ts`: Playground displays bounded EN/KO shortlist counts/reason cleanly (including via `.toString()` serialization) while preserving all PR #1247 stop/exclusion diagnostics and rejecting unknown shortlist reasons.
- Refactoring and full-check commands:
  - `npm run typecheck`, `biome check`, `scripts/check.py`, `npm run compatibility:check`, and full `npm test` + hosted GitHub Actions CI.

## Delivery

- Implementation steps:
  1. Write failing TDD tests across routing, strategy, audit projection, self-service execution, and Playground UI; confirm red.
  2. Implement deterministic priority-preserving Jev shortlist, bounded audit/trace/UI shortlist exposure, and verified OpenAI-direct-only nonbillable 404 failover; confirm green.
  3. Update `contracts/self-service-models.md` and UI copy; verify full test suite and checks.
  4. Push `feat/1249-jev-shortlist-nonbillable-404`, open PR against `main` (gated draft if PR #1248 has not yet landed, or rebased on `main` once #1248 lands), wait for exact-head CI and independent review, and report back on `THE-263`.
- Risks and rollback or recovery:
  - Zero SQL migrations and zero changes to persisted model/router `z.strictObject` JSONB definitions.
  - **Rollback blast radius warning:** Once **even one** shortlisted `owned-selection` audit row (containing the optional `shortlist` object) is persisted to `gateway_audit_events`, rolling back to an older audit reader prior to this PR (such as `0883b113`) causes that older reader to fail the **entire audit history page and JSON/CSV export** (`AuditHistoryUnavailable`) whenever the query encounters that row, because older readers reject unknown keys on `owned-selection` across the whole page. Non-shortlisted `owned-selection` rows omit `shortlist` and remain compatible. Non-destructive recovery is restoring a compatible build rather than deleting audit rows.
- Verification evidence to include in the pull request:
  - Exact red/green runs, full CI and local check counts, explicit provider 404 evidence table (including NVIDIA limitation), `jev.sanhouse.kr` egress prerequisite, and rollback caveat.

## Superseded update — PR #1263 (Orchestrator item 1858 / owner decision `e23045`)

PR #1263 supersedes three portions of the historical `#1249` design above without modifying existing `#1249` audit rows:

1. **Malkuth-2B Jev `/v1/decisions` limits:** `MAX_JEV_OPTIONS` is tightened from `255` to `8` (`2 <= len <= 8`, distinct nonempty `<= 160`-char options, finite integer cap validation), `MAX_JEV_WIRE_STATE_CHARS` from `32,768` to `1,200`, and conservative `head_max_len: 384` / `max_rendered_tokens: 512` token bounds apply. When fewer than 2 valid options fit, Jev is skipped cleanly (`state-limit` / `invalid-options`) with zero transport calls. Legacy persisted cap-`255` shortlist audit/trace rows remain readable. HTTP 422/400/401/403/429/5xx rejections propagate sanitized `JevTransportError` enum reasons and integer `httpStatus` through trace and optional `owned-selection` audit fields (`jevFallbackReason`, `jevHttpStatus`).
2. **Owner decision `e23045` (non-OpenAI HTTP 404 fallback retry):** Generic non-OpenAI HTTP `404` responses are no longer unconditionally terminal. Non-OpenAI self-service accounts retry the next candidate on HTTP `404` **only** when not aborted, error body read completed cleanly (`errorBodyComplete !== false`), not SSE/stream data, and either an empty completed body or unique-key JSON (`<= 16 KiB`) with zero usage/billing/token keys (normalized across camelCase/snake_case/kebab-case at any depth, including `*_tokens`, `billedTokens`, and Google native `*TokenCount` counters), zero generated output/choice shapes (`choices`, `candidates`, `content`, `output`, `outputText`/`output_text`, `generatedText`/`generated_text`, `completion`, `completionText`, `delta`, etc.), and no ambiguous billing/quota error codes/types/reasons anywhere in nested objects or arrays (including `error.details[*].code` and `errors[*]`). Non-OpenAI 404 retries preserve honest billing provenance (`possiblyBilled: true`, `billingGuarantee: 'unverified'`, `diagnosticReason: 'non-openai-no-usage-404'`). Exact direct OpenAI (`https://api.openai.com`) `invalid_request_error`/`model_not_found` retains `possiblyBilled: false` and `billingGuarantee: 'verified-nonbillable'` (also failing closed if any normalized token/billing/output/quota key or code appears at any depth).
3. **Deterministic equal-priority and equal-latency tie-breaking:** `administratorOrder` and `planRoute` (both priority and latency modes, plus Jev fallback) break ties using `chatFallbackTier` (`0`: provider-verified chat, `1`: heuristic chat, `2`: unknown/unclassified, `3`: heuristic non-chat) before ASCII ID while always preserving explicit administrator priority. Bare `bigcode/starcoder2-15b` (without `chat`/`instruct`) classifies as `unknown`. Note: `src/management/model-router-panel.ts:998-1024,1267-1273` still sorts ranked ties by model ID and serializes each position as a distinct priority on save; preserving tied priorities and aligning display order with runtime is queued for the immediate post-`#1267` UI follow-up PR alongside the deferred EN/KO trace label copy.

UI copy and panel tie-preservation updates in `src/management/model-router-panel.ts` and `src/management/i18n/{en,ko}.ts` remain deferred to the immediate post-`#1267` follow-up PR (avoiding conflicts with open PRs `#1266`/`#1267`).

### Round 7 verification for #1263

Exercise both routes with payment and unknown reasons at the root and inside errors, conflicting structured fields, and clean model names containing `feedback`, `billboard` or `coffee`. Require one possibly billed contact on ambiguity. Apply the same closed field rules at every depth. Non-null `reason` accepts only `model_not_found`, `MODEL_NOT_FOUND`, `not_found` or `NOT_FOUND`. Check prose for whole billing terms separately from compact object keys.

### Round 8 verification for #1263

Require every nonempty `message`, `detail` and `title` to match a complete known 404 form at every depth. Preserve the existing structured checks and the clean streaming and NVIDIA fixtures. Test both routes with invoicing, surcharges, acronym-prefixed usage, unfamiliar prose and appended clauses. Check that billing terms inside the model ID still stop fallback while `feedback-chat` retries.
