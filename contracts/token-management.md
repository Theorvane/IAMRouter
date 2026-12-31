# Internal PostgreSQL token-management service

`createPostgresTokenManagementService({ client, now })` exposes `issue` and `revoke` to trusted application code. It does not authenticate actors or expose an HTTP endpoint. `authenticatedActorId` must originate from prior trusted authentication; accepting it directly from request data would permit impersonation.

- `issue({ authenticatedActorId, requestId, principalId, expiresAt })` returns the credential ID and one-time raw token on successful mutation.
- `revoke({ authenticatedActorId, requestId, credentialId })` returns the existing revocation result. The owner comes from stored credential state.
- IDs are nonempty strings of at most 256 characters. Expiry is a nonnegative safe integer. After required authorization audit, persisted target kind selects a maximum new-token lifetime: human 30 days, service 90 days. Expiry must be future and within that cap relative to one captured credential creation timestamp. See [lifetime contract](proxy-token-lifetimes.md).
- Each operation reads one consistent current actor/role/policy snapshot, with no actor cache. Extra caller fields (including actor state, statements, policy versions, or nominated owner) cannot affect evaluation or audit.
- Missing/inactive actors are denied with empty evaluated policy versions. Active unattached actors default deny; direct and inherited statements apply together, with explicit Deny precedence.
- Successful snapshot resolution feeds the existing `iam:Manage` owner-scoped coordinator. Required allow/deny decision persistence precedes credential mutation. Credential lifecycle events record successful completion atomically with mutation.
- Invalid request inputs throw `InvalidTokenManagementInput` before SQL. Valid policy denials throw `TokenManagementDenied` after required decision persistence. After Allow and required audit, a guarded issuance can throw fixed InvalidTokenManagementLifetime for past/equal-now or over-cap expiry, and a missing persisted target principal throws fixed InvalidTokenManagementInput; both contain no underlying cause or detail. Snapshot/read/write failures throw fixed `TokenManagementUnavailable` with no driver cause or secrets and no credential mutation.
- A failed actor snapshot read cannot produce a reliable policy decision and therefore writes no allowed/denied decision. A decision-write failure also prevents target-kind lookup and mutation. Missing target rows throw `InvalidTokenManagementInput`; malformed, wrong-principal, duplicate, unknown-kind and unavailable target-kind lookups throw `TokenManagementUnavailable`. Post-authorization target or lifetime failures write no credential/lifecycle rows; an allowed decision is not an issuance-success event.
- Policies changed between operations affect the next read. Changes concurrent with an operation after its snapshot read are not revalidated; no transaction spans snapshot, decision, and mutation.

## Executable cases

`test/postgres-token-management-service.test.ts` and `test/proxy-token-lifetime-caps.test.ts` cover persisted role grants, direct Deny precedence, next-operation policy/attachment/active-state changes, missing actors, ignored forged fields, immutable owner scoping, missing target input versus malformed/duplicate/unknown-kind/unavailable target rows, required decision-store failure, and invalid inputs before SQL. `test/builtin-management-dashboard-api.test.ts` and `test/postgres-sso-management-http.test.ts` cover Deny-before-lookup, authorized missing-target 400, target-state 503 and valid 201 at both public boundaries.

The [internal SSO composition](sso-token-management.md) derives this trusted actor ID from an injected verified access-token identity and a current pre-registered human binding. It retains these authorization/mutation controls and has a configured RFC 9068 verifier; the separate [public HTTP boundary](sso-management-http.md) authenticates before body parsing and reuses this service.

## Operation snapshots

Capture validated service request fields before actor resolution. The coordinator captures operation fields and projects immutable actor/policy context before owner lookup or audit; decision events and evaluated policy versions are frozen. Caller updates during asynchronous work cannot change this operation's target, expiry, credential, or attribution. Subsequent calls inspect current caller values and reload persisted policies. See [snapshot contract](token-management-snapshots.md).
