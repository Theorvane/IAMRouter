# Free-model routing investigation (THE-276)

## Conclusion and limits

No new production routing defect has been reproduced. The confirmed defects are in the disposable browser fixture: it aborts while creating a retired OpenRouter account, and it sends `/api/v1/` requests to management instead of the gateway. This change removes the obsolete fixture account/transport declarations and routes both supported API prefixes to the same gateway. Production code, SQL, saved data, activation, account policy, budgets and UI remain unchanged.

The new synthetic integration matrix exercises `router/custom-1` through authenticated session/CSRF Playground over loopback HTTP and Bearer-authenticated `/v1/chat/completions` and `/api/v1/chat/completions` over loopback HTTP. It does not establish current provider availability, free-tier entitlement, production Jev reachability or production success. No exact new failing production request ID was supplied. Request `3b046cc4-664f-46e5-9e75-0b9567e80444` predates the already merged fixes and is not evidence of a regression on this baseline.

## Reproducible sources and historical evidence

- Independent local clone of public [Theorvane/IAMRouter](https://github.com/Theorvane/IAMRouter), verified `main` = `816ff2490b40d8c9a7fec3a5b6ad91601c6867c2`, including the supplied production baseline. No NAS workspace or bot-home checkout is used.
- Independent reference clone of [FreeLLMAPI at cd65d6485788dfc7828f06c1147cdea207b28322](https://github.com/tashfeenahmed/freellmapi/tree/cd65d6485788dfc7828f06c1147cdea207b28322); no implementation copied or reference app executed.
- [THE-249 audit](https://linear.app/theorvane/issue/THE-249), [THE-250 implementation](https://linear.app/theorvane/issue/THE-250) and merged [#1240](https://github.com/Theorvane/IAMRouter/pull/1240): frontier pass-through versus conservative reviewed defaults; preserve existing bindings and order.
- Related Orca items 1670, 1700, 1720, 1746, 1794 and 1796 describe historical registration, capacity, Playground and actual-inference verification gaps. They record saved/enabled inventory and the original Jev/404 incident, not a new failing request on `816ff249`.
- Merged [#1247](https://github.com/Theorvane/IAMRouter/pull/1247), merge `9e897ac734095847c4dd1ac15e4aa6ea6dbda239`: distinguish plan exclusions from actual attempts, terminal provider errors and exhausted deadlines.
- Merged [#1250 / THE-263](https://github.com/Theorvane/IAMRouter/pull/1250), merge `352f1ef8dfd02507eee62d26e4106288fdd468db`: bounded Jev shortlist and strictly verified direct-OpenAI model-not-found continuation. NVIDIA 404 remains terminal by design.

## Trace from discovery to dispatch

1. [Catalog parser](../../src/providers/model-catalog-response.ts) keeps modality classification separate from `freeEvidence`. [Discovery policy](../../src/providers/discovery-policy.ts) requires explicit zero-price evidence for reviewed recommendations, rejects unknown/conflicting/rounded-to-zero evidence and limits recommendations to a deterministic 500 IDs. `:free`, a familiar provider name, a quota or a model's chat classification is not proof of free entitlement.
2. [Policy store](../../src/gateway/discovery-policy-store.ts) defaults to pass-through only for the official pinned OpenAI/Google/Mistral origins; otherwise defaults to reviewed, with explicit audited account overrides. Show all changes presentation, not runtime authority or billing classification. The optional policy store's absence cannot invent free evidence.
3. [Model service](../../src/gateway/self-service-models.ts) adds recommended chat inventory disabled, retains saved bindings/enabled flags and requires explicit activation. An explicit operator-confirmed unknown model may be callable without being classified free. Provider-declared unsupported modalities remain blocked. Saved inventory counts are not live eligibility counts.
4. [Runtime resolver](../../src/gateway/self-service-runtime.ts) resolves the exact saved router/model alias, then filters disabled models, IAM model/provider Deny, unavailable accounts, retired providers/destinations, final-provider authority mismatches and provider-declared unsupported modalities. Alternate credentials are not silently substituted: a separately activated, saved and authorized account binding must be a candidate.
5. [Owned coordinator](../../src/routing/owned-route.ts) orders administrator priorities and stable ASCII IDs, applies target health/cooldown/circuit state, keeps the Jev shortlist and complete local fallback pool, and reserves before attempts. Final current principal/configuration/account checks remain authoritative. Runtime quota admission occurs under an account advisory transaction lock before durable attempt intent or secret resolution. Quota skips release unstarted reservation liability with zero debit.
6. Provider 429/5xx/network/timeout may continue within the existing plan, deadline and reservation bounds. HTTP 404 is terminal except the explicitly opted-in direct OpenAI contract: pinned official origin, exact unique-key JSON `invalid_request_error` / `model_not_found`, absent usage, bounded readable body and no delivered content. The documented nonbilling treatment is an operational assumption, not a vendor billing warranty. Generic/NVIDIA, ambiguous and body-fault 404s remain possibly billed and stop. Accounting never calls unknown price or an administrator ceiling a verified billed cost.

## Reference differences that are not regressions

At the pinned FreeLLMAPI revision, `server/src/services/builtin-model-discovery.ts` allows only LongCat/SiliconFlow outside its curated catalogue and defaults to manual discovery because funded accounts can incur charges. `server/src/services/model-discovery.ts` bounds live discovery to 500. `server/src/services/model-listing.ts` groups persisted logical models with usable keys. These are different counting and discovery policies, not evidence that IAMRouter should auto-enable broad inventory.

`server/src/services/provider-credential.ts` can walk sibling custom keys sharing a base URL, applying scope/cooldown/monthly-budget gates. `server/src/services/router.ts` selects keys with quota and scope checks. IAMRouter instead requires explicit account-bound models and evaluates IAM on each destination. Copying sibling-key substitution would expand authority beyond a saved binding.

`server/src/lib/fallback-loop.ts` skips model-not-found models and can continue, while giving the first retry an exception to its wall-clock budget. IAMRouter's stricter possibly-billed stop and hard deadline are deliberate contracts. Blanket 404 retry, a guaranteed extra hop after the deadline, or automatic NVIDIA StarCoder reordering would violate this task's boundaries.

## Verification cases

| Synthetic condition | Expected contact/result on each of the three HTTP paths |
| --- | --- |
| Primary account RPD quota exhausted | Only alternate `b`; success; primary reservation slots stay unstarted with zero debit |
| Primary account cooling down or disabled | Only authorized alternate `b`; success |
| Primary returns 429 | `a`, then alternate `b`; success |
| Strict direct OpenAI model-not-found 404 | `a`, then `b`; success |
| Generic ambiguous 404 | Only `a`; terminal failure |
| IAM Deny on alternate provider | Only `a`; no unauthorized alternate contact |
| Attempt cap one | Only `a`; no extra attempt |
| Total deadline consumed by primary | Only `a`; no late alternate |
| Reservation policy blocked | Zero contacts and zero attempt liabilities |

The matrix uses independent API runtimes to isolate first-failure cases and aligns its deterministic runtime/authentication clocks between requests. An initial test expectation wrongly assumed a reused runtime would contact `a` again after 429; observed cooldown correctly skipped it. That was a test assumption, not a product defect. Existing strategy tests separately cover persistent cooldown/latency behavior.

Existing `test/self-service-models.test.ts` cases also cover malformed/duplicate-key/usage-bearing/oversized 404 bodies, read faults and stalls, NVIDIA terminal 404, Jev errors and large candidate pools. `test/discovery-policy*.test.ts` covers price provenance, missing-store policy, saved-binding/order retention and old-reader compatibility. Retirement, direct-provider, IAM and reservation suites remain part of full checks.

Browser fixture red evidence: startup raises `AssertionError: openrouter-main: invalid` at the removed retired account. After removing it, the console loads; the operator sees no activated Playground models, activates free-evidenced synthetic Groq `llama-3.3-70b` in Models, adds it to `router/custom-1`, saves and receives a local synthetic answer showing `groq-main`. The synthetic `/v1/` API call returns 200 with the router alias. Before the prefix fix, the fixture's `/api/v1/` call returns 404 despite native gateway matrix coverage; after restarting the corrected bridge, both prefixes return 200 for synthetic `router/main`, proving that fixture-only dispatch repair. No production provider is contacted.

Validation receipts are recorded in the PR for its exact head. Initial PGlite runs under concurrent suite load encountered an unrelated `gateway-service-cli.test.ts` child-readiness timeout and short test-only attempt deadlines before transport contact; neither is claimed as a production routing defect. Superseded broad local runs were stopped, test-only wall-clock envelopes widened, and the deadline scenario uses deterministic clock advancement. Final local verification uses a fresh disposable native PostgreSQL cluster with TCP disabled and a private `/tmp` Unix socket; it never connects to an existing database.

## Evidence needed for a production-specific diagnosis

Request a new exact request ID, timestamp and deployed revision; sanitized router alias/strategy, configured and eligible counts, Jev outcome/shortlist reason, actual attempt IDs/account IDs/statuses/dispositions, exclusions and stop reason; current attempt/deadline budgets and remaining quota/cooldown state; and whether each intended fallback binding is saved, activated and authorized. Account/provider mapping and optional metadata/policy-store readiness matter, but credentials, prompt/response bodies and database exports are unnecessary. A matching trace can distinguish missing discovery evidence, inactive Models, exhausted accounts, terminal NVIDIA 404 and a new implementation defect. This investigation makes no production root-cause claim without that evidence.
