# Free-model routing verification

## Issue and problem

- Issue: #1258; [THE-276](https://linear.app/theorvane/issue/THE-276/investigate-and-fix-free-model-routing-in-iamrouter).
- Investigate reported free-model routing concerns without a new failing request ID. The public `main` checkout is `816ff2490b40d8c9a7fec3a5b6ad91601c6867c2`, including #1247 and #1250.

## Scope and expected behavior

- Trace free evidence, reviewed discovery, explicit activation, eligibility, alias invocation and bounded fallback against FreeLLMAPI `cd65d6485788dfc7828f06c1147cdea207b28322` and THE-249/THE-250.
- Exercise authenticated Playground and supported API with disposable databases and synthetic transports. Preserve saved order, Jev shortlist, diagnostics, IAM/Deny, final provider checks, usage, reservations and OpenRouter retirement.
- Exclude THE-275 Settings/UI, personal import, production access, provider calls, deployment, approval and merge.

## Design

- Add integration evidence for alternate-account eligibility and quota/failure/budget boundaries; reuse existing source tests for strict 404 and Jev shortlist contracts.
- Repair only reproduced development-fixture defects: retired OpenRouter account creation prevents startup, and the `/api/v1/` compatibility prefix is misdirected to management. Neither changes production execution.
- Change production behavior only if a regression fails for an established contract violation. Otherwise publish a verification report and precise missing production evidence; no new entitlement rules or speculative retry policy.
- Existing contracts: [self-service](../../contracts/self-service-models.md), [discovery](../../contracts/discovery-policy.md), [compatibility](../openrouter-compatibility.md).

## TDD plan

- Investigation tests establish whether the current boundary violates its contract; no expected red is invented when behavior is already correct.
- Check account cooldown/disable, quota exhaustion, alternate-account permission denial, 429, verified versus ambiguous 404, actual attempt bounds, deadlines and reservation denial.
- For any confirmed production-code defect, record the failing assertion before the smallest fix. A verification-only change requires no production implementation.
- Run focused tests and full `npm run check`, management builds and exact-head hosted checks.

## Delivery

- Record source pins, test receipts and limits in `docs/verification/1258-free-routing-verification.md` and link from the draft PR.
- Send exact draft head to PM for independent `sjungwon03-ai` COMMENT review; author writes use verified `sjungwon03`.
- No schema or runtime changes are planned; rollback removes only verification material. A new production failure needs its request ID, deployed revision and sanitized trace before a production root cause can be asserted.
