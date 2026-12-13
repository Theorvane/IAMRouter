# Synthetic passive health evidence integration

This opt-in offline library has no operational bootstrap. It reuses item 1399's bounded signed parser and binding materializer with the canonical health collector. Only synthetic identifiers and in-memory Ed25519 private keys are supported. A signature authenticates fixture bytes to a pinned key; it establishes no NVIDIA account, served model, physical region, custodian approval or provider fact.

## Source lifecycle

`createScopedReader` pins the public key, exact account/version/requested-model/served-model/final-provider/region scope and binding digest outside signed input. Binding fixes transport, destination, policy and approval. Reads require the synthetic reader capability and exact destination. Denied or expired reads do not access the source. The port receives a monotonic `performance.now()` deadline and AbortSignal; configured timeout is an integer from 1 through 60000 milliseconds. Timeout and caller abort cancel that signal, bound waiting even for a noncooperative source, withhold results and never retry. The source must cooperate to release its own resources; no JavaScript interface can forcibly stop arbitrary injected code.

`createSyntheticFileTransport` supplies an actual cancellable Node stream over a fixed trusted fixture path, with no caller path or URL. It rejects symlinks and nonregular files, checks size and counts streamed bytes against 32768, propagates abort to the stream, closes on every outcome, and sanitizes errors. The envelope parser separately limits payload to 16384 UTF-8 bytes and ten observations. This adapter does not provision an operational publisher, OS role, atomic publication or source registry. Filesystem open/stat cancellation and kernel IO completion are not hard real-time guarantees.

## Assertions, freshness and redaction

Every account, served-model and region evidence reference must be present and match the synthetic reference format. References may repeat: one retained record may describe several assertions. Three different strings are not independent attestations; authority and truth require separate custodian evidence. Missing/null/malformed fields, extra/accessor properties, invalid signatures, foreign scope, source/policy drift and invalid time fail closed.

Original observation IDs and timestamps feed the unchanged collector. Publication/readback never renews them. Envelope and binding validity, future timestamps, monotonic read time and collector freshness are checked independently, including at the final post-audit clock fence. A snapshot expires at the earliest expiry of any contributing sample, using the collector's freshness/window bounds: losing an older sample can change minimum sample count or failure ratio while the newest remains fresh. Samples already expired at materialization do not extend that deadline. `readHealth` exposes only state; `readSnapshot` supplies the existing server-only management shape, preserving destination/policy/original evidence and capping validity at the earliest contributing-sample, envelope or binding expiry. It must never be sent directly to clients.

## Protected audit composition

The wrapper's minimal action/outcome audit callback must acknowledge exactly once; exceptions or missing acknowledgement withhold and are never retried. An arbitrary callback is not proof of durable protected storage. The isolated canonical composition passes `id => reader.readSnapshot('synthetic-reader', id)` to the existing management handler, which owns real session/current IAM checks and mandatory protected durable `management_auth_audit` before public response release. The inner callback in that test is only a fixture acknowledgement; the outer handler is the security boundary. Do not expose the wrapper or snapshot as a standalone public service.

Existing explicit `health:Read` on the exact destination, default/explicit Deny, request/principal/policy-version audit correlation, synchronous logged audit table checks, no-store projection and final commit fence remain unchanged. A response may not commit after original evidence, envelope or binding expiry. Durable audit failure returns sanitized 503.

## Optional protected correlation (#1144)

The accepted snapshot returned by `readSnapshot` has an immutable, private object-identity association with correlation metadata. The outer canonical handler captures that association before validating/projecting the snapshot. Cloning or JSON serialization loses it; adding caller-selected digest fields does not create it. The associated snapshot and metadata are frozen, as are their nested collector destination/policy/evidence values. No callback, caller query or second source read supplies correlation. The post-audit reader rematerializes the same already verified envelope; replacing a source file cannot renew a prior response or change its correlation.

`management_auth_audit.evidence_correlation` is a nullable JSON object with exactly four string fields:

| Field | Meaning |
| --- | --- |
| `kind` | Literal `synthetic-envelope-sha256-v1` |
| `envelopeSha256` | Lowercase SHA-256 of UTF-8 `JSON.stringify({ payload, signature })`, in that field order, using the exact accepted payload/signature strings |
| `bindingSha256` | Independently pinned and verified binding digest |
| `signerSha256` | SHA-256 of the pinned Ed25519 public key exported as DER SPKI |

An independent reviewer holding the original envelope, binding and public key can reproduce those digests. The envelope encoding is independent of whitespace/property order in the transport file; payload string bytes remain exact. The audit stores no payload, signature, credential, scope references or private key. These digests are protected correlation metadata, never public health JSON. A matching digest authenticates synthetic bytes under a pinned key, not provider truth, operational signer authority, external attestation or nonrepudiation.

The handler inserts correlation atomically in the same durable access-audit row as request, principal and unchanged IAM `policy_versions`. Write failure or absent migration returns sanitized 503 with no uncorrelated fallback or retry. Audit success records an allowed access decision; it does not prove response delivery, since expiry/session/socket commit fencing may still withhold it after the INSERT. Denied/unavailable reads have no accepted snapshot association. Legacy rows remain NULL and ordinary reads retain the old INSERT column list and behavior even before migration 019.

Migration 019 is additive and prior migrations are unchanged. Separately review/deploy schema before enabling correlated composition; existing column-restricted roles may require independently approved INSERT permission for the new column. Missing permission fails closed. This change supplies no production grants or migration application. Roll back by disabling correlated composition while retaining the nullable column and audit history; no destructive downgrade is needed. Existing consumers selecting explicit columns and `policy_versions` remain compatible; consumers requiring an exact `SELECT *` row shape must adapt before rollout. Operational restricted-role, source-authority and HA/TLS acceptance remain held.

The existing complete-bundle migration-history gate now expects 001..019. An older 018-only artifact cannot reopen a database whose history records 019, even though its legacy INSERT SQL remains compatible. Rollback therefore requires a 019-capable artifact with correlation disabled, or a separately reviewed recovery plan; never delete audit data or migration history to force old-artifact startup. The protected-import operator continues to require exact trusted history and gains no source/admission/settlement authorization from this schema extension.

## Actionable isolated verification and holds

Run `node --experimental-strip-types --test test/synthetic-passive-health.test.ts test/synthetic-health-transport.test.ts test/synthetic-health-management.test.ts test/management-evidence-correlation.test.ts`, then `npm run check`. Set `OPENGRANTER_TEST_DATABASE_URL` only to a disposable PostgreSQL database to run the native correlation rollout contract; it creates/drops its own unique schema. Fixtures generate keys in memory, use disposable local files and PGlite, and make no provider call. Cover success, scope denial before source, signatures, reference presence/format/repetition, timeout/abort/late completion, original freshness, envelope-capped validity, actual file transport failures, canonical session/IAM, redaction, audit durability failure and commit expiry. Correlation cases cover exact digests, source replacement, identity-copy rejection, NULL old rows, unchanged IAM versions, absent migration and atomic failed writes.

Operational prerequisites remain held: independently approved account/version/model/provider/region and signer/source authority; authenticated atomic publication and custody/rotation/revocation; an approved non-inference reader identity; deployed restricted append-only durable audit role and operational correlation acceptance; private ingress and deployment verification. No grants, source registry, live provider access, admission/settlement, configuration activation or production readiness is supplied. PM arranges independent review; Infra retains composition/verification ownership.
