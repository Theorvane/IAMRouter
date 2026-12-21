# Live gateway authority adapters (#1201 / THE-215)

#1202 supplies the [trusted deployment composition](lxc125-gateway-deployment.md),
explicit inference/source-writer grants, shared management catalog and disposable
native-login verification. Production source provenance and actual LXC 125 deployment
remain Infra acceptance gates; the original remaining-composition section is historical.

`src/gateway/live-gateway-authorities.ts` supplies the three required function ports
of [database-owned startup](live-gateway-database-bindings.md). These opt-in PostgreSQL
adapters introduce no HTTP surface, credentials, deployment or default authority.
Install [optional SQL](sql/live-gateway-authorities.sql) explicitly after bundled
migrations. Startup neither installs it nor provisions evidence; missing schema closes.

## Approved principal snapshots

`createPostgresRuntimeApprovalLoader({ connection, now, ttlMs })` returns the existing
`loadRuntimeApproval(principalId)` port. The required positive bounded millisecond TTL
is independent of the approval's own expiry. There is no cache or outage fallback.

An administrator writes `live_gateway_runtime_approvals` with the exact principal ID,
`decision` (`approved` or `denied`), complete parsed identity attachment `identity`
snapshot and existing version-1 runtime `approval`. Identity is the output of
`createPostgresIdentitySnapshotStore(...).loadSnapshot(principalId)`, including inline
policies, active state and full policy bodies/versions. Any drift needs reapproval.
A repeatable-read transaction compares current IAM with that pin and evaluates model,
transport-provider and final-provider permissions for every entry. Explicit Deny wins.
A single denied entry withholds the whole snapshot; approve a narrower snapshot when
needed. Entries return unchanged; the existing shared catalog continues registry,
origin, sourceAlias/candidate validation and fresh IAM on both named and source aliases.
Missing identity, administrative denial, malformed data, future approval time,
entry/approval expiry, TTL expiry and storage failure withhold. Freshness is rechecked
after awaited audit and transaction completion.
Principal references use the shared audit validator: nonempty after whitespace
inspection, bounded and without Unicode control characters. Valid references retain
their exact spelling; invalid references never enter authority audit.

## Live status source and lifecycle

`createPostgresLiveHealth({ connection, now, policy, destinations })` composes the
existing `createHealthCollector`. Explicit `mode: 'status'` is required; passive/both
need independent instrumentation and are rejected. `policy.freshnessMs` is the TTL;
existing poll interval, timeout, sample validation and backoff remain authoritative.

An approved external status writer maintains `live_gateway_health_status` with exact
`destination_id`, full `destination`, `policy_version`, original `observed_at_ms` and
`state` (`operational`, `degraded`, `unavailable`). The writer must attest the exact
registered account/model scope; a generic provider status page is insufficient.
The reader checks destination/policy identity and preserves the original observation
time. DB availability never becomes healthy evidence.

Public boundaries are `readHealth(destination)`, `collect(signal?)`, `run(signal)` and
idempotent `close()`. Construction starts no timers and health begins missing.
`collect` polls eligible targets once. `run` polls until cancelled/closed, then closes
permanently; concurrent run is rejected. Close aborts collector waits, clears evidence
and ignores late healthy results. Caller owns the DB connection: a driver query may
finish after cancellation, but cannot restore evidence. Deployment must bound DB
statement timeouts and own pool shutdown. A known read outage invalidates status;
unobserved source failure can retain the last observation only until its original TTL.
Stale/future/missing/degraded/unavailable/closed evidence never admits a target.

## Independent settlement authority

`createPostgresSettlementResolver({ connection, now, ttlMs, authorities })` returns
the existing `resolveEvidence(evidenceId)` port. The nonempty trusted authority allowlist
is captured at construction. Only independent billing writers may append
`live_gateway_settlement_evidence`; inference usage/estimates cannot write it.

The `evidence` JSON has exactly these fields:

- `evidenceId`, `receiptId`, `authority`, `source: 'provider-billed'`, `final: true`,
  `decision: 'approved'`, original `observedAt`, `validUntil`;
- exact `attemptId`, `principalId`, `requestId`, `requestBinding`, `modelAlias`,
  `routeVersion`, `candidateId`, `providerId`, `transportProviderId`, `upstreamModelId`;
- nonnegative decimal-string `amount` (up to 64 fractional digits) and uppercase
  three-letter `currency`. Zero needs the same independent final evidence.

The authority proves actual account/model/attempt correlation and final total liability;
the adapter cannot authenticate arbitrary provider telemetry as billing proof.
Unresolved/estimated usage, unapproved authority, denial, scope drift and expiry close.
The original billing observation must not predate the durable attempt's start time.
One repeatable-read transaction compares the durable reservation and selected candidate,
pins complete first evidence and audits. Unique evidence, attempt and
`(authority, receiptId)` pins prevent reuse across IDs, processes and restarts.
Identical retries are idempotent; modified money/scope under an old ID fails.
An invisible concurrent pin, PostgreSQL serialization failure or sanitized
`PostgresUnavailable` from the owned pool adapter restarts complete
repeatable-read validation, up to three attempts. Transient conflicts do not commit
denial audit; visible conflicting attempt/receipt pins are denied and audited.
Exhausted transient retries withhold authority and require a later caller retry.
Unique immutable pins make this bounded resolution retry safe even after uncertain
commit; it does not retry provider invocation or reservation execution.
Deterministic tests model MVCC visibility/serialization and sanitized pool failures; native multi-connection
acceptance remains #1202.
Existing durable reconciliation retains its own attempt/currency, debit/audit,
overrun blocking and idempotency checks. Resolution neither releases reservations nor
writes usage. Either transaction failing preserves unresolved liability. Freshness is
rechecked before returning; freshness after return remains the caller's responsibility.

## Audit and privileges

Snapshot and settlement decisions append content-free allowed/denied events to
`live_gateway_authority_audit`. Failed/empty audit acknowledgement withholds authority;
audit failure rolls back new resolution pins. Storage failure may prevent denial audit
too and still closes. Errors expose only `OwnedRuntimeUnavailable`. No prompts,
responses or credentials enter authority tables/errors. Health keeps collector semantics.
Construction failures also expose only `OwnedRuntimeUnavailable`, including invalid
TTLs, authority lists, health policies and destinations.

Freshness is checked immediately before and after mandatory audit. Expiration detected
inside the transaction rolls back the allowed event and any new pin, then attempts a
separate denial audit. If expiration is detected only after commit, the valid-at-decision
allowed event/pin cannot be rolled back: a separate denied event records failure to
return authority, preserving committed history. No freshness is promised after return;
failed denial-audit storage still withholds authority. Source and resolution evidence
JSONB columns all require object values.

Inference needs SELECT on source tables and current IAM tables; SELECT/INSERT on
settlement resolutions; INSERT, sequence privilege and `RETURNING event_id` SELECT
privilege on authority audit; and existing reservation-engine privileges. Reader SELECTs
do not lock rows or require additional UPDATE grants. Source writers are distinct:
administrator approval, approved status observation and independent append-only billing.
Inference must have no source INSERT/UPDATE/DELETE or resolution UPDATE/DELETE authority.
Retain receipt, resolution and audit history. Actual roles/grants, source provenance,
approval workflow and native PostgreSQL privilege/concurrency acceptance remain #1202.

## Remaining composition (#1202)

Build the actual reviewed factory and source writers; approve principal snapshots,
exact destinations/status policy, independent billing authority, TTLs and timeouts;
install optional SQL with restricted roles; run/close collection with service lifetime,
including startup failure cleanup. Pass the three functions to owned-database startup,
inject its shared catalog into management, provision encrypted binding/provider references
and protected wrapping file, and preserve site-managed Jev credentials. Verify sourceAlias
nonstream/stream/tool successes and denials in a disposable complete setup before
service/ingress coexistence, rollback and separately authorized deployment. No LXC 125
change is authorized here.
