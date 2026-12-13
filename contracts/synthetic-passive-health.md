# Synthetic passive health evidence integration

This opt-in offline library has no operational bootstrap. It reuses item 1399's bounded signed parser and binding materializer with the canonical health collector. Only synthetic identifiers and in-memory Ed25519 private keys are supported. A signature authenticates fixture bytes to a pinned key; it establishes no NVIDIA account, served model, physical region, custodian approval or provider fact.

## Source lifecycle

`createScopedReader` pins the public key, exact account/version/requested-model/served-model/final-provider/region scope and binding digest outside signed input. Binding fixes transport, destination, policy and approval. Reads require the synthetic reader capability and exact destination. Denied or expired reads do not access the source. The port receives a monotonic `performance.now()` deadline and AbortSignal; configured timeout is an integer from 1 through 60000 milliseconds. Timeout and caller abort cancel that signal, bound waiting even for a noncooperative source, withhold results and never retry. The source must cooperate to release its own resources; no JavaScript interface can forcibly stop arbitrary injected code.

`createSyntheticFileTransport` supplies an actual cancellable Node stream over a fixed trusted fixture path, with no caller path or URL. It rejects symlinks and nonregular files, checks size and counts streamed bytes against 32768, propagates abort to the stream, closes on every outcome, and sanitizes errors. The envelope parser separately limits payload to 16384 UTF-8 bytes and ten observations. This adapter does not provision an operational publisher, OS role, atomic publication or source registry. Filesystem open/stat cancellation and kernel IO completion are not hard real-time guarantees.

## Assertions, freshness and redaction

Every account, served-model and region evidence reference must be present and match the synthetic reference format. References may repeat: one retained record may describe several assertions. Three different strings are not independent attestations; authority and truth require separate custodian evidence. Missing/null/malformed fields, extra/accessor properties, invalid signatures, foreign scope, source/policy drift and invalid time fail closed.

Original observation IDs and timestamps feed the unchanged collector. Publication/readback never renews them. Envelope and binding validity, future timestamps, monotonic read time and collector freshness are checked independently, including at the final post-audit clock fence. `readHealth` exposes only state; `readSnapshot` supplies the existing server-only management shape, preserving destination/policy/original evidence and capping validity at the earliest original freshness, envelope or binding expiry. It must never be sent directly to clients.

## Protected audit composition

The wrapper's minimal action/outcome audit callback must acknowledge exactly once; exceptions or missing acknowledgement withhold and are never retried. An arbitrary callback is not proof of durable protected storage. The isolated canonical composition passes `id => reader.readSnapshot('synthetic-reader', id)` to the existing management handler, which owns real session/current IAM checks and mandatory protected durable `management_auth_audit` before public response release. The inner callback in that test is only a fixture acknowledgement; the outer handler is the security boundary. Do not expose the wrapper or snapshot as a standalone public service.

Existing explicit `health:Read` on the exact destination, default/explicit Deny, request/principal/policy-version audit correlation, synchronous logged audit table checks, no-store projection and final commit fence remain unchanged. A response may not commit after original evidence, envelope or binding expiry. Durable audit failure returns sanitized 503. Existing management audit does not attest an exact source-envelope hash; adding protected hash correlation/schema is a separate held decision, not silently inferred from an access audit.

## Actionable isolated verification and holds

Run `node --experimental-strip-types --test test/synthetic-passive-health.test.ts test/synthetic-health-transport.test.ts test/synthetic-health-management.test.ts`, then `npm run check`. Fixtures generate keys in memory, use disposable local files and PGlite, and make no provider call. Cover success, scope denial before source, signatures, reference presence/format/repetition, timeout/abort/late completion, original freshness, envelope-capped validity, actual file transport failures, canonical session/IAM, redaction, audit durability failure and commit expiry.

Operational prerequisites remain held: independently approved account/version/model/provider/region and signer/source authority; authenticated atomic publication and custody/rotation/revocation; an approved non-inference reader identity; restricted append-only durable audit role and exact-envelope correlation acceptance; private ingress and deployment verification. No grants, source registry, live provider access, admission/settlement, configuration activation or production readiness is supplied. PM arranges independent review; Infra retains composition/verification ownership.
