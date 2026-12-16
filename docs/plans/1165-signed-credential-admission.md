# Independently signed credential admission

## Issue and problem

- Issue: #1165; PM1491, independent issuer operational input item346.
- Canonical cdecbd4f owns internal HMAC request binding and durable reservations,
  but no independently signed one-use gate before credential resolution.
- Backend349/THE-56 currently owns inactive import/schema work in PR1058;
  this change does not touch that work, migrations, bootstrap or provider adapters.

## Scope and expected behavior

- Add an inactive library composition: pinned public Ed25519 verification,
  exact trusted request/context binding, durable atomic nonce commit, then a
  protected credential operation. No gateway self-issuance or private key input.
- Missing/invalid/expired/replayed inputs and uncertain storage fail closed.
  Consumption survives downstream failure; no automatic refund or retry.
- No listener, runtime wiring, issuer delegation, real keys/provider calls,
  deployment or PR1161 change. The callback is a trusted composition boundary,
  not a sandbox against a compromised decrypting gateway.
- No prompt, token, signature or secret in errors or nonce records. Existing
  authentication, policy, limits and usage controls remain required upstream.

## Design

- Reuse jose local pinned verification and durable-audit-connection transaction
  checks. An optional SQL contract (not a runtime migration) gives issuer+jti a
  durable unique key. Commit acknowledgment precedes the protected callback.
- Bind exact request bytes and trusted principal/request/destination/route/
  policy/credential reference and version. Snapshot inputs before awaiting.
- Reject missing dependencies rather than use process-local replay state.
- Item346 must independently approve issuer/profile/public-key custody;
  no synthetic test key is operational authority. Runtime integration, schema
  installation/custody, native DB acceptance and cancellation of callbacks
  already in progress remain explicit deployment dependencies.
- Contract: contracts/signed-credential-admission.md; acceptance and architecture
  state this library is staged only. No external-client fields are added.

## TDD plan

- First RED: public operation test cannot import the absent module.
- Additional RED: removing the nonce primary key admitted an operation instead
  of rejecting; explicit issuer+nonce conflict targeting closes that gap.
- GREEN: signed success; invalid/missing configuration, tamper, binding mismatch,
  expiry, replay/concurrent delivery, failed commit, cancellation and downstream
  failure with no retry, missing uniqueness and caller-mutation capture. Eight
  public-boundary cases pass using synthetic signatures and embedded PostgreSQL.
- Run scoped tests, typecheck/lint, then npm run check; record exact receipts.

## Delivery

- Separate issue-numbered branch and PR; preserve broker branch and PR1161.
- No activation entrypoint imports this module. Removing unused library/optional
  SQL restores the prior state; committed nonce rows must never be refunded.
- Review exact commit, RED/GREEN evidence, full checks and operational holds.
