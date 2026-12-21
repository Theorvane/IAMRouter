# Bind new named routes to approved source aliases

Accepted owner decision for issue #1195 / THE-215.

Administrators may create independent stable route model IDs without separately provisioning each display ID in the trusted routing registry. Each new ID declares one `sourceAlias` that already has exact approved provider/model/account bindings. Discovery and execution require the actual caller's model permission on both the new ID and that source alias, plus the existing registered transport and final-provider permissions. Every stage, including Jev selection and fallback, retains exact source destination approval, source health, liability bounds and reservation/accounting controls.

Source references are direct: self references, chains and cycles are rejected. New IDs cannot collide with existing configured, registry or legacy catalog model IDs. Missing sources, revoked source access, missing/revoked exact approvals and ambiguous runtime slots fail closed. Existing configurations without a source reference retain their current meaning.

The alternative was separate trusted registry/runtime provisioning for every named ID. Source binding makes administrative route creation useful without copying destination authority, at the cost of two model permissions and a lasting dependency on the source alias. Requiring only the new ID would silently turn route editing into authority to bypass a source model Deny; that is explicitly rejected. Stable IDs and the authorization relationship become client-visible contracts, so future changes require deliberate migration.
