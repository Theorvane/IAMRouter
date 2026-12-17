# Staged independently signed credential admission (#1165)

This inactive library has no gateway route, bootstrap factory, runtime migration,
issuer, private key or provider adapter. Item346 must authorize an existing
independent issuer and its public verification-key/profile reference. A test key
is not that authority. PR1161 remains storage-only and separately reviewed.
This narrow candidate supports only the described Ed25519 profile; it does not
assert that an existing operational issuer implements this protocol. Item346
must confirm compatible issuance or require a separately reviewed protocol
change before any runtime composition.

The trusted composition first authenticates the caller, resolves approved route
candidates, evaluates the complete destination policy scope and checks/reserves
limits. It then supplies a trusted immutable binding: principal, request, proxy
credential, reservation and attempt IDs, reservation fencing token,
destination, route and policy SHA256 digests, credential reference and immutable
credential version. These are not accepted from caller token assertions as
authority. Route/policy digests must include all enforceable scope/current
versions; destination digest includes the administrator-approved host/transport,
final provider, model, region/account. Exact UTF8 request bytes are committed
without decoding, omission, normalization or external-client field changes.

The signature profile pins exactly one public Ed25519 JWK and its kid, issuer,
audience, maximum lifetime (1..300 seconds) and request size (1..1048576 bytes).
There is no JWKS fetch, caller-selected key, key generation or signing API.
JWT protected header contains only alg=EdDSA, kid and
typ=opengranter-credential-admission+jwt. Payload contains exactly iss, aud, sub,
jti, iat, nbf, exp and bindingDigest. Sub equals authenticated principal; times
are integer Unix seconds, no tolerance, iat <= nbf < exp, issued/not-before <=
current time < expiry. Max lifetime and byte size are explicit approved inputs,
not production policy defaults.

bindingDigest is SHA256 of UTF8 `opengranter-credential-admission-v1`, NUL,
existing canonical sorted-key JSON of the validated binding, NUL, then the exact
request bytes. The exported digest helper only computes a commitment; it grants
no authority. Token and request/context inputs are captured before awaiting.

After verification, a transaction rechecks cancellation/expiry and inserts a
unique (issuer,jti) into the optional logged ordinary signed_request_nonces
table, retaining only nonce, issuer, binding digest and expiry. Existing durable
connection checks reject synchronous_commit=off and missing/unlogged tables.
The explicit ON CONFLICT (issuer,nonce) target denies if its required unique
constraint is missing rather than silently admitting duplicates. One RETURNING
acknowledgment and successful transaction commit are required
before the trusted withCredential operation can begin. Replay across instances
and concurrent duplicate delivery lose the unique insert and cannot enter it.
The SQL contract is deliberately not registered or applied by runtime startup.

Trusted deployment must pin the installed schema, search_path, database role,
unique constraint and durable transaction implementation; restrict schema DDL
and nonce UPDATE/DELETE/refund to independently controlled maintenance. Nonces
must not be discarded while a signature could be accepted, including clock
rollback, restore, replay across deployments and issuer/key rotation. No nonce
deletion/cleanup or refund API is supplied. Native PostgreSQL privileges,
concurrent commit/restore and synchronous durability acceptance are still
required; embedded tests are not evidence of production DB custody.

The postcommit clock/cancellation gate precedes the protected callback. Commit
failure/uncertain acknowledgment, expiry, cancellation and downstream failure
deny without refund; uncertain execution is never automatically retried. The
callback owns actual PR1161 decryption, bounded borrowed-key cleanup, independent
reservation fencing, provider access and usage/audit outcomes. No key is passed
through this module. Once the callback starts, it must honor its signal and
manage any in-flight work; cancellation does not erase running copies or undo
an external operation. Errors are fixed and include no token/request/key or
underlying driver details. Operational audit integration remains required and
must not log these inputs; the nonce ledger is not a complete audit pipeline.

Independent signing preserves issuance authority outside the gateway. It does
not make same-process decryption/enforcement resistant to arbitrary gateway
compromise or a trusted caller bypassing this library. Supported runtime wiring,
full policy freshness/transaction coordination, approved issuer and real key
custody/provider/config/deployment references remain pending. No inference
activation or management-only cutover change is made by this staged component.
