# Routing Quality PR 1: Pure prompt classifier, tier/language gate, and rolling reliability helpers

## Issue and problem

- Issue: `#1308` (routing quality PR 1 of 3; base `origin/main` at `c65f2d030c11f3ad3644fedadd1e2f10453de729`).
- Problem and affected users: live incident `ba5d2f9c-d89d-408c-b62c-bd469640ac3c` on `router/custom-1` sent a Korean React/JSX screen-building prompt through fallback. A `qwen4-35b-a3b` attempt timed out at 7039 ms and fallback selected `allam-2-7b`, which produced broken Korean output. Clients requesting Korean, code, vision, reasoning, or complex work need a fail-closed quality floor before dispatch.
- Current behavior and evidence: on `main c65f2d03`, there is no prompt task/language classifier or capability/language gate before dispatch, the fallback path does not reject weak non-Korean or `<= 8B` dense candidates, and selection evidence only carries coarse `good|poor|unknown` reliability and `fast|slow|unknown` speed buckets with a 5-sample cap and mean latency that includes failures. Compact Jev state carries no counts, timeout/429/5xx classes, p50, or p95.

## Scope and expected behavior

- In scope (PR 1, pure helpers only, zero runtime wiring or behavior change):
  - Add exported pure classifiers and gate helpers in `src/routing/jev-selection-evidence.ts` while preserving every existing export, signature, constant, and behavior verbatim.
  - Add a bounded prompt task/language classifier (`classifyRoutingPrompt`) that returns only closed-set diagnostics and never logs or retains raw prompt text.
  - Add a strict capability tier and language-fit gate (`evaluateCandidateTierAndLanguage`) with small-dense model detection (`isSmallDenseModelId`) that ignores MoE active-parameter fragments.
  - Add pure bounded rolling reliability/latency window helpers (`summarizeRollingReliability`, `appendRollingAttempt`) for a 20-attempt, 5-minute window per `(routeFingerprint, bindingRevision, modelId)` key, with mutually exclusive outcomes and separate failed durations.
  - Add exhaustive unit tests in `test/jev-selection-evidence.test.ts` and this implementation plan.
- Out of scope / explicitly deferred:
  - PR 2 wiring in `src/gateway/self-service-runtime.ts` and `src/routing/{jev-selection-evidence,owned-route,owned-strategy,plan-route,account-diversity}.ts` waits for owner approval of reviewed language coverage, high-only Korean/code floors for non-easy prompts, and empty-pool denial behavior.
  - PR 3 compact JSON Jev Choice prediction waits for offline calibration.
  - No changes to `docs/PRD.md`, `docs/acceptance.md`, `docs/architecture.md`, `docs/openrouter-compatibility.md`, UI, migrations, or live infrastructure.
- User-visible behavior and API or data contract: no runtime behavior changes in PR 1. New pure exported helpers are additive only.
- Permission, secret, usage, and audit effects: none. No I/O, global mutation, clock reads, provider calls, secret access, logging, or raw prompt retention.

## Design

- Proposed classification rules:
  - Hangul anywhere in the full text requires `ko`; mixed Hangul/Latin is `mixed` and never `easy`; unsupported scripts fail closed to `unknown`. Prompt inspection is bounded to 4096 code points; text above that limit forces `language: 'unknown'` plus a `truncated` easy veto so unseen trailing scripts cannot be dropped.
  - Unresolved translation language pairs fail closed: language names use strict own-property lookup (so inherited keys such as `constructor` never resolve), every explicitly named source or target language must resolve, both source and target are required, and any missing/unrecognized pair yields `language: 'unknown'` and never `easy`.
  - Code/complexity cues (code fences, JSX/HTML, React and its Hangul transliteration, code/coding and common programming/query terms such as Python, SQL, query, function, JavaScript, TypeScript, Java, Rust, Golang, C++, Bash, regex, API, algorithm, class, method, component, debugging/error/stacktrace, architecture/design, multi-step instructions, tools, images, reasoning, prior history, truncation, or length over 64 code points) veto `easy`.
  - `easy` only matches anchored reviewed grammar: English greeting, literal one-word translation with known non-Korean source/target pair, single elementary arithmetic fact, or an anchored standalone Korean greeting (standard Hangul greeting forms) when single-turn, `<= 64` code points, and zero other vetoes.
  - Short open questions default to `standard`. Non-greeting Korean prompts remain `standard` or `complex` and require an effective `high` tier in the gate.
- Proposed gate rules:
  - Fail closed on missing/empty `supportedLanguages`, `unknown` tier, `conflicting === true`, missing/invalid/future `verifiedAtMs`, or missing/expired window (`expiresAtMs <= nowMs`).
  - Every required language (case-normalized exact match) must appear in verified `supportedLanguages`; `language === 'unknown'` denies. `requiredLanguages` must be a nonempty array of unique lowercase 2-3 letter codes consistent with `prompt.language` (`ko` requires `ko`, `en` requires `en`, `mixed` requires both); missing, empty, malformed, or inconsistent values deny closed and an empty list never passes coverage.
  - `isSmallDenseModelId` detects unambiguous dense `<= 8B` ids such as `allam-2-7b`, `llama-3.1-8b`, `gemma-2-2b`, and `phi-3-mini`, ignoring MoE fragments such as `a3b` in `qwen4-35b-a3b` and `8x7b` in `mixtral-8x7b`.
  - `explicitWeak === true` or small-dense only caps an existing tier down to `low`; it never promotes `unknown` to `low`.
  - Required tier: `high` for code, reasoning, vision, `complex`, and all non-easy Korean prompts; `mid` for non-Korean standard prompts; `low` for `easy` prompts, including verified-`ko` anchored Korean greetings, provided verified `supportedLanguages` covers every required language.
- Proposed rolling window rules:
  - Pure bounded samples with mutually exclusive outcomes `ok`, `timeout`, `rate_limited_429`, `server_5xx`, `other_failure`; discard samples older than `nowMs - 300_000`, future samples, and oldest entries beyond 20.
  - Smoothed score uses an exact integer numerator first: `denom = n + 4`, `numerator = (ok + 2) - (2 * timeout + rateLimited429 + server5xx + otherFailure)`, `S = numerator / denom`, and `band = Math.floor((10 * numerator) / denom)` (no floating subtraction band drift). Empty prior returns `0.5` with `status: 'unknown'`.
  - Quarantine uses exact integer math matching the owner wording: `n >= 5 && ok * 5 < n` (raw success rate below 20% over at least 5 samples).
  - Nearest-rank `p50Ms` / `p95Ms` use successful `ok` durations only, rounded up to the nearest 100 ms, and are `null` below 3 successful latency samples. Latency buckets order `le_1s`, `le_2s`, `unknown`, `le_4s`, `gt_4s` so `unknown` sorts between `le_2s` and `le_4s`.
- Open decisions and dependencies:
  - Jev thresholds `0.70 / 0.20` stay unchanged until PR 3 offline calibration.
  - Empty eligible pool must return a clear denial with no low-tier fallback.
  - Live LXC 125 deploy awaits the separate 11-model non-chat hotfix PR.
  - Strict non-overlap preserves open PR `#1307`, queued `#1301`, deferred Option A fold-ins, and `THE-300` Lane C.
- Alternatives considered and reason for the choice:
  - Classifying only from request flags was rejected because it misses Hangul/React/code cues in plain text.
  - Promoting small/weak candidates to `low` was rejected as fail-open; capping only preserves `unknown` denial.
  - Keeping quarantine on smoothed score was rejected by owner policy; raw integer `ok * 5 < n` preserves the exact 20% success-rate boundary while smoothed score remains for ranking.
- Links to updated PRD, architecture, acceptance scenarios, contract cases, and ADRs where relevant: no shared product documents are changed in PR 1 to avoid overlap with active PRs; later PRs update them once enforcement behavior is approved.

## TDD plan

- First behavior-focused test and expected red result: add tests for the live Korean React/JSX incident classification, Korean greeting easy policy, translation pair coverage, open questions, veto flags, tier/language fail-closed gate, small-dense and MoE id detection, and rolling reliability/quarantine/latency boundaries; initial run fails because the new exports do not exist yet.
- Additional success, denial, failure, and edge cases: mixed script, code fences, Python/SQL/programming query terms requiring `high`, tools, images, reasoning, prior history, truncation, 4096-code-point cutoff trailing-script detection, unresolved explicit translation source/target and prototype-key targets denied through the gate, missing/expired/conflicting/future evidence, `unknown` tier never promoted, `allam-2-7b` denied without verified `ko` and allowed only for verified-`ko` easy greetings or verified non-Korean easy, MoE ids not capped, empty/malformed/inconsistent `requiredLanguages` denied, empty prior `0.5`/`unknown`, 20-sample eviction, expired/future drop, exact integer score and band including `n=6 ok=4 other=2` and exhaustive `n <= 20` BigInt floor matching, `n=5 ok=0` quarantined vs `n=5 ok=1` not quarantined vs `n=4 ok=0` not quarantined, failed durations excluded from percentiles, below 3 successes null, ceil-to-100ms rounding, and latency bucket ordering with `unknown` between `le_2s` and `le_4s`.
- Smallest implementation expected to make the tests pass: pure additive exports in `src/routing/jev-selection-evidence.ts` plus this plan and tests only; no other files.
- Refactoring and full-check commands: `node --experimental-strip-types --test test/jev-selection-evidence.test.ts`, scoped `npx biome check` on the three files, `npm run typecheck`, `npm run lint`, `python3 scripts/check.py`, `npm run compatibility:check`, and `git diff --check`.

## Delivery

- Implementation steps:
  1. Branch `feat/1308-routing-quality-helpers` from `origin/main` `c65f2d030c11f3ad3644fedadd1e2f10453de729`.
  2. Write this plan, add failing unit tests, then add only pure exported helpers while preserving all existing exports and behavior byte-for-byte.
  3. Run targeted and full validation, commit with DCO and `Assisted-by` trailers, push non-force, and open a draft PR to `main` referencing `Closes #1308`.
- Risks and rollback or recovery: PR 1 is additive pure code with zero runtime wiring, so rollback is a source revert of the three owned files only. Remaining risks are heuristic classifier coverage and future PR 2/3 enforcement decisions; both are explicitly deferred.
- Verification evidence to include in the pull request: red/green test output, validation command results, exact three-file `git diff --stat`, head SHA, and draft PR URL.
