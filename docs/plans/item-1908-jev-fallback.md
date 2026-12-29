# Item 1908: Jev fallback judgment, compact Choice evidence, and 404/non-answer failover

## Issue and problem

- Issue: item `1908` (owner directives `3f79bd7a` + `3ef96a69`; live request `46aeaaeb` evidence).
- Problem and affected users: self-service non-OpenAI routes stopped on unknown-wrapper HTTP 404 error bodies instead of trying the next admitted candidate; failed attempts lost their observed numeric HTTP status; compact Jev Choice prompts exceeded practical head/rendered budgets on large model catalogues; and a buffered HTTP 200 carrying only a service-error sentence could be delivered as a successful ready answer.
- Current behavior and evidence: live request `46aeaaeb` recorded `diagnosticReason=unrecognized-envelope`, `bodyShape=json_object`, `retryBlockedBy=envelope` and stopped without walking the configured backup. Existing Jev wire state serialized all candidate objects and full IDs (measured example: `H 426 / R 505` for only 3 options). Jev had no typed answered-vs-service-error judgment and failed selections could not retain actual HTTP 200 status.

## Scope and expected behavior

- In scope:
  1. Compatible non-OpenAI HTTP 404 fallback walks to backup for any complete <=16 KiB UTF-8 empty/plain/canonical/unique-key JSON object after a strengthened recursive forbidden-field scan; strict direct-OpenAI verification is unchanged.
  2. Explicit hard quota/payment HTTP 429 bodies veto failover; transient 429/408/5xx/network/timeout-before-delivery still fail over. Client abort is propagated into managed classification; delivered bytes/SSE, expired deadlines, exhausted attempts, and admission/audit/usage failures always stop.
  3. 2xx non-answer responses (complete empty/whitespace, proven empty service-error wrapper, or optional self-service empty normalized answer without usage/other content) carry a typed `nonAnswer` flag, `contentDelivered: false`, actual status, and unverified failover; unclear/malformed JSON stops. Failed 2xx attempts never mark a model healthy.
  4. Failed numeric `httpStatus` 100-599 is persisted on failed attempt audit rows (including failed 200); succeeded rows remain strictly verified numeric 200; 404 diagnostics remain enum-only and only on failed 404 or legacy missing status.
  5. Compact Jev Choice wire (self-service only) uses concise safe labels mapped request-locally to exact candidate IDs, bounded 4-signal terse KV state (`p`, `q`, `a`, `r`), longest fitting prefix of administrator order, and rejects state/budget overflow without truncating rows.
  6. Optional typed `judgeReply` on both Jev custody clients, invoked at most once per request only for ambiguous buffered HTTP 200 `stop` text <=160 code points with locally recognized service-error descriptors and no usage/other content. `service_error_only` is retryable only when `allowSemanticNonAnswerRetry` is explicitly enabled (default `false`); otherwise the original completion is preserved and the judgment telemetry is recorded.
  7. Optional validated Jev telemetry (probabilities, margin, thresholds, latency, actual HTTP status including success, shortlist rejection count/budget cap, and separate attempt judgment) flows through trace and audit projection without raw text, state, secrets, or prompt data.
- Out of scope:
  - No live Jev/provider calls, no deployment, no changes to `model_health` schema/migrations/grants, no secret file reads.
  - No revival of retired hosted OpenRouter/custom destinations; no complete OpenRouter compatibility claim.
  - No new model-health writes or fabricated quota/rate data.
- Permission, secret, usage, and audit effects:
  - Existing IAM, Default Deny, same-kind routing, `maxAttempts`, fresh principal/config/secret checks, reservations, handoff, and durable no-replay rules remain unchanged.
  - Every unverified retry keeps `possiblyBilled: true`, `settlement: unverified`, failed/missing/null token and cost fields, and marks subsequent successes `possibleDuplicate: true`.
  - Raw upstream body text, Jev state, reply text, headers, keys, tokens, IDs, URLs, prompts, and tool data never enter state, logs, trace, or audit.

## Design

- Proposed flow and affected components:
  - `direct-chat.ts`: strengthen `scanForbidden404Fields` (recursive keys/values/string arrays/plain prose; receipts/amount/debit; generated output; assistant/completion markers; contradictory success codes; nested status; auth/invalid-request/output/billing/quota) and remove only the positive envelope allowlist from `failNonOpenAi404`; parse JSON-looking bodies regardless of MIME; reject arrays/scalars/duplicates/overdepth/faults. Add typed `nonAnswer` and `hardQuotaOrPayment` failure flags and an opt-in self-service non-answer check.
  - `public-endpoint-network.ts` + `self-service-runtime.ts`: opt-in bounded error-body inspection for 429; runtime vetoes explicit hard quota/payment before direct-chat 429 handling; runtime tracks observed status and persists it on failed attempts with diagnostics only on failed 404.
  - `invoke-jev-managed-route.ts` + `failure-disposition.ts`: propagate client abort and hard-quota/nonAnswer flags into classification; preserve first veto ordering.
  - `jev-limits.ts` + `owned-strategy.ts` + `jev-request-state.ts`: budget measurement returns which cap failed; compact label derivation/disambiguation and immutable label-to-candidate map; compact state header/legend/rows from four signals; typed reply judgment constants, descriptor mapping, judgment state, thresholds, and telemetry.
  - `self-service-runtime.ts`: bounded per-fingerprint/target last-5 outcome memory, target-state EMA/cooldown, optional `SELECT`-only model-health evidence, audit availability moved outside the health-mode read guard; judgment invocation with a fresh <=250ms bounded signal/config check and at-most-once guard.
  - `builtin-management-jev-custody.ts` + `sanhouse-choice.ts`: optional typed `judgeReply`; capture actual HTTP status before JSON parse in both transports; exact `{state,instruction,options}` judgment gateway payload.
  - `routing-trace.ts`, `owned-route.ts`, `audit/owned-routing-event.ts`, `shared/audit/event-projection.ts`: validated optional telemetry fields and attempt judgment projection.
- Alternatives considered and reason for the choice:
  - Blanket 404 retry was rejected: forbidden usage/content/billing/duplicate/malformed/oversized evidence must still stop. Only positive envelope matching was removed on the compatible path.
  - Retrying semantic 200 by default was rejected because a service-error 200 may still have been billed; the explicit default-false `allowSemanticNonAnswerRetry` gate protects users until owner opt-in.
  - Sending original reply text to Jev for judgment was rejected; only fixed ordered descriptors leave the runtime.
- Open decisions and dependencies:
  - Semantic 200 retry remains disabled by default pending owner opt-in for potential double billing.
  - Live Jev/provider behavior is unverified; tests are offline/synthetic. `model_health` stays optional SELECT-only.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: `docs/PRD.md`, `docs/architecture.md`, `docs/acceptance.md`, `docs/openrouter-compatibility.md`, `docs/contracts/owned-route-configuration.md`.

## TDD plan

- First behavior-focused test or contract case and expected red result: unknown-wrapper non-OpenAI 404 must walk to backup while preserving `possiblyBilled: true`, `unverified`, and `possibleDuplicate: true`; currently it stops with `unrecognized-envelope`.
- Additional success, denial, failure, and edge cases: negative 404 security matrix; hard-quota 429 veto vs transient 429 retry; failed numeric `httpStatus` roundtrip (404/200); hard-veto matrix (client abort, delivered bytes, deadline); compact 2,751-candidate label packing within `384`/`512`, collision disambiguation, cap boundaries and telemetry; Jev answered/service-error judgment with descriptor-only state, no raw text leak, timeout/uncertainty preserving 200, default-false vs opted-in retry, actual `jevHttpStatus` including 200; missing/read-only `model_health` graceful degradation.
- Smallest implementation expected to make the tests pass: strengthen 404 scan and compatible fallback; add typed flags/classification; compact wire/labels/state; optional judgment and telemetry.
- Refactoring and full-check commands: `npm run typecheck`, `npm run lint`, targeted `node --experimental-strip-types --test ...`, `python3 scripts/check.py`, `npm run compatibility:check`, `git diff --check`, and full `npm run check` when feasible.

## Delivery

- Implementation steps:
  1. Write failing tests and update existing assertions only where superseded behavior (`unrecognized-envelope` -> stronger forbidden reason, compact labels in self-service wire, failed 200 persistence).
  2. Implement 404/non-answer/httpStatus/429 changes; verify green.
  3. Implement compact labels/state/signals/telemetry and judgment; verify green.
  4. Update the minimal product/contract docs; run checks; push branch and open a focused non-draft PR for review.
- Risks and rollback or recovery:
  - Audit projection is strict: older readers reject unknown optional owned fields/attempt judgment objects. Rollback restores a compatible reader rather than deleting historical rows.
  - Compact labels change only self-service Jev wire options; local fallback and exact candidate mapping remain authoritative. If a label/state cannot be safely represented, Jev is skipped and the full fallback pool remains available.
  - Semantic 200 retry is off by default to avoid duplicate billing; enabling it uses unverified liability and duplicate markers.
- Verification evidence to include in the pull request: red/green test runs, targeted and full check outputs, changed files, and remaining risks.

## Round 1 review fixes (review 6538734541)

- HTTP 200 service-error wrappers now recursively reject nested usage/billing/output/stream/success/ambiguous evidence and duplicate keys before setting `nonAnswer`; incompatible nested payment/stream/success markers on compatible 404s still stop with one contact.
- Collision labels use only public upstream model qualifiers or numeric suffixes; private account/provider identifiers never enter outgoing Jev options or state.
- Compatible non-OpenAI 404s accept benign vendor missing-deployment/model codes, reasons, and statuses while retaining contradictory status, billing, auth/payment, stream, and output vetoes; strict direct-OpenAI remains closed.
- 429 hard-quota veto separates short-window rate/quota pressure (per minute/second, retry in Ns) from exhausted credits, hard limits, billing caps, and payment exhaustion.
- Descriptor extraction uses own-property lookup (no prototype names) and rejects any non-ASCII or unrecognized substantive text before judgment.
- Optional judgment reserves 100 ms of route-deadline headroom, preserves the original valid 200 on judgment timeout, and records actual elapsed latency.
- Low-confidence Jev selection preserves the validated indexed `selectedProbability` through strategy, trace, and audit while keeping `choice: null` and deterministic fallback.
- Removed the redundant canonical 404 branch/helper and single-forwarding judgment state helper.
