# LXC 125 gateway and FreeLLMAPI coexistence (#1202 / THE-215)

This is a reviewed installation contract, not permission to deploy. Infra Engineer
owns the later rollback-backed LXC 125 deployment. All values below are inputs to
approve and record before cutover; examples are not production credentials or grants.

## Trusted factory and installed startup

`createDatabaseOwnedGatewayPorts` in `src/gateway/lxc125-gateway-deployment.ts`
composes #1201 PostgreSQL approval, status and settlement readers with #1200 DB-only
bindings and the existing owned runtime. It accepts `{ config, openConnection }`;
optional `now` and `fetcher` are deterministic test ports. No environment credential
source, separate key broker, provider probe or source writer is introduced.

The closed `config` object requires:

| Input | Exact contract |
| --- | --- |
| `listener` | `{host: '127.0.0.1', port, freeLlmApiPort, managementPort}`; explicit integers 1..65535, all three distinct. Pin actual existing FreeLLMAPI port, reviewed new management port and unused inference port. Public binding, hostname resolution, port zero and collisions fail before DB access. |
| `databaseBindings` | Existing [DB binding contract](live-gateway-database-bindings.md): protected absolute `wrappingKeyFile`, `bindingKey: {id, credentialRef}`, unique `providerCredentialRefs`. |
| `installedMigrationDigest` | SHA-256 from `migrationBundleDigest(await loadPostgresMigrationSources())` for the exact deployed revision. Installed mode validates complete existing history and protected schemas without creating migration history or applying SQL. |
| `principalIds` | Explicit nonempty unique inventory of approved authenticated callers, using exact principal IDs. No wildcard/default caller. |
| `approvalTtlMs` | Explicit positive bounded TTL, independently enforced alongside snapshot and liability expiry. |
| `healthPolicy`, `destinations` | Exact approved status-mode policy and `ownedHealthDestination(sourceAlias, originalApprovedCandidate, origin)` objects. Preserve original candidate IDs, account/model/provider scope and original observation times. Every returned runtime entry must match a configured destination and identical health policy. |
| `settlementTtlMs`, `settlementAuthorities` | Explicit positive bounded TTL and nonempty approved independent billing authority IDs. Estimates and inference telemetry never authorize settlement. |

The factory captures configuration before I/O. The one-shot `openConnection` owns
the effective restricted connection, initial status collection and cancellable polling.
Collection starts missing and never invents health. Failed startup and shutdown close
the collector and connection exactly once; late reads cannot restore authority.
Factory construction starts no connection or timers. DB statement/connection timeouts
must be bounded by trusted pool configuration.

The factory's `runtimeModelCatalog` is passed unchanged into the inference handler.
`injectDatabaseOwnedManagementCatalog(management, gateway)` injects that exact object;
a competing management catalog is rejected. Before gateway startup and after closure
its reads fail closed. Management retains separate read/write connections and existing
IAM/session/CSRF protections; its writer roles never become inference roles.

`startLxc125GatewayDeployment({gateway, management, host, port, now, newRequestId})`
checks the pinned listener and exact `https://llm.sanhouse.kr` management origin,
starts inference, injects the catalog, then starts built-in management on the pinned
management port. Management startup failure closes inference. Shutdown closes both
new lifetimes and does not operate the independent FreeLLMAPI service.

## Explicit empty-registry deny-only startup (#1207)

Supply `destinations: []` and `databaseBindings.providerCredentialRefs: []` in the
trusted deployment config to start a newly initialized registry without inference
authority. Both fields remain mandatory; omission is invalid. Either list may also
be empty independently: every approval entry must match a configured destination
and every approved provider credential reference must be allowlisted, so either
empty scope withholds inference even if a route is already published. Nonempty
entries retain existing identity, origin, scope, duplicate and credential validation.

With no published configuration, the existing shared `runtimeModelCatalog` snapshot
is absent and authenticated discovery and management model lists return empty lists.
Both listeners use the exact same catalog object, not a permissive fallback catalog.
Chat requests to either compatible base fail closed before provider dispatch, with
zero provider egress, reservations or usage charges. Existing denial auditing remains
required. Published but unapproved or out-of-scope configurations remain unavailable;
startup never fabricates models, candidates, approvals, health or billing evidence.

Initial health collection with zero destinations performs no status reads. The empty
polling loop has no source calls and retains clean abort/close semantics. All other
startup prerequisites remain required: installed schemas/digest, restricted inference
role, explicit principal inventory and settlement authorities, protected wrapping file
and an existing encrypted reservation binding key. Empty registry does not mean an
empty credential store. Normal non-secret `management_jev_config` metadata reads
still run; missing schema or unreadable metadata fails startup. Startup never seeds
or overwrites Jev settings or reads environment credentials.

Management UI, authentication and API remain reachable with their existing Fetch
Metadata, origin, cookie, session, CSRF, IAM and DB-only encryption boundaries. Operators
can save real Routing & Fallbacks configuration there. UI publication alone does not
activate inference: independently approve runtime snapshots, health/status sources,
limits and encrypted provider references, then restart with reviewed nonempty scope
lists. No automatic reload or activation is introduced. A missing publication differs
from database failure: catalog errors continue to fail closed.

The container includes `scripts/start-lxc125-gateway.ts`. Its default entrypoint stays
the standalone gateway; explicitly replace the entrypoint with `node` and pass
`--experimental-strip-types /app/scripts/start-lxc125-gateway.ts` to run the combined
service. Use container-absolute bootstrap imports and the reviewed loopback/network
arrangement; the generic bridge wildcard-bind example does not satisfy this contract.
No bootstrap, credentials or operational deployment authorization are bundled.

## Operator inventory and source writers

Before deployment, attach a protected, reviewed manifest containing exact values:

1. Deployed commit, absolute trusted bootstrap path and digest, migration-bundle digest,
   database/cluster identity, fixed search path `public`, connection timeout, statement
   timeout, lock timeout, effective role and dedicated OS account. Do not log DSNs.
2. For every `principalIds` entry, exact current output of
   `createPostgresIdentitySnapshotStore(...).loadSnapshot(id)`, policy bodies/versions,
   active state, matching `reservation_principals` limit version, currency, request
   limit, budget/window/expiry and approved complete runtime JSON. Source alias,
   named alias, original candidate ID, registry version, provider/account reference,
   model, capability, output bounds and liability attestation must all be explicit.
   The runtime loader compares the entire current identity snapshot and evaluates IAM;
   any drift requires independent reapproval, not automatic resnapshotting.
3. For every provider, exact registered transport/final-provider IDs, fixed approved
   origin, upstream model/slug and encrypted credential reference. The allowlist must
   cover the approved registry without containing the binding or Jev references.
4. Exact encrypted reservation-binding credential reference and independent binding
   key ID/version. Its decrypted value is a nonzero canonical lowercase 32-byte hex
   string. Provision through approved protected custody tooling, never environment
   seeds or committed fixtures. Retain historical IDs and durable bindings.
5. Protected wrapping-key JSON file's absolute path, owner and mode (0600), active
   wrapping-key ID and approved access procedure. Existing ordinary-file, owner,
   link-count, symlink and size checks apply. Wrapping keys stay outside PostgreSQL;
   provider and binding ciphertext stays in PostgreSQL under the approved envelope
   store. No separate custody broker is permitted.
6. Exact status writer identity/provenance and scope; write original observations to
   `live_gateway_health_status`, never periodic copies with refreshed timestamps.
   Approve policy version, TTL/poll/backoff/timeouts and observation expiry handling.
7. Independent billing writer identity/provenance and authority allowlist; append
   exact final [settlement evidence](live-gateway-authorities.md) correlated to durable
   request/binding/attempt/candidate/account. Do not derive it from `usage_records`.

Administrative approval, status and append-only billing source writers are separate
from inference and from each other. Use [writer capability grants](sql/lxc125-authority-writers.sql)
with independently approved login/service identities. These grants do not certify
source provenance or supply live observations. The administrator explicitly writes
approved or denied snapshot rows; no deployed process grants itself an approval.

The owner enters the Jev credential directly in the web UI at `llm.sanhouse.kr`.
Do not import, seed or overwrite saved Jev credentials from environment tokens.
Keep the existing provider-account/explicit Jev writer enabled in management and use
the same protected wrapping file. Missing/disabled Jev uses only the existing approved
deterministic route fallback; it never changes IAM, health, limits or accounting.

## Least-privilege installation

Use a separate migration owner to install bundled migrations and these optional SQL
contracts before startup: `encrypted-provider-storage.sql`,
`management-provider-accounts.sql`, `management-jev-config.sql`,
`live-gateway-authorities.sql`, then `lxc125-inference-grants.sql` and the writer grants.
Never make the runtime role an owner or grant it DDL/migration privileges.

[Inference grants](sql/lxc125-inference-grants.sql) enumerate exact relations/columns:
SELECT on used IAM/configuration/credential/authority sources (excluding unused
assumed-role session hashes), SELECT/INSERT on
usage/reservations/resolution pins, narrowly scoped reservation UPDATE columns,
append-only audit and its explicit identity-sequence USAGE. SELECT on envelope and
provider-account tables covers direct inference reads; Jev needs SELECT only.
Minimal non-content columns on protected-import/audit tables support structural
history validation without exposing imported bodies. No blanket/default grants.

The effective role must be `iamrouter_lxc125_inference`, NOINHERIT, nonsuperuser,
without role/database creation, replication, RLS bypass, object ownership, inherited
memberships or effective schema/database CREATE or database TEMP. Startup rejects source mutations,
and requires the exact `search_path=public` and current schema `public`, matching the
schema whose effective privileges are checked. It rejects
audit/usage/resolution UPDATE and DELETE/TRUNCATE/TRIGGER privileges across ordinary
and partitioned public tables. UPDATE is checked per column: only `blocked` on
`reservation_principals`, `owner_token` on `routing_reservations`, and `attempt_id`,
`started_at_ms`, `handed_off`, `allow_fallback`, `debit`, `evidence` on
`routing_reservation_attempts` are permitted. A broader table-level UPDATE grant
therefore fails too. Neither inference nor the approval writer can read
`iam_role_sessions`. A separate nonprivileged login may SET ROLE to this NOLOGIN capability role;
pin that selection on every pooled connection. It must have no additional role paths,
ownership, schema search-path changes or privileges available through RESET ROLE.
Verify this with the actual production login as part of Infra acceptance; disposable
PGlite tests use SET LOCAL ROLE. The opt-in fresh native PostgreSQL fixture separately
uses a nonsuperuser NOINHERIT login with only the inference membership, pinned role
and search path on each pooled connection. Neither certifies production authentication
or arbitrary concurrent authority changes.

PostgreSQL normally grants database TEMP to PUBLIC. A per-role REVOKE does not deny
that inherited privilege, and `pg_temp` can shadow public relations despite the
declared search path. The runtime rejects effective TEMP rather than changing ACLs.
Neither SQL grant script silently revokes PUBLIC privileges. Before removing PUBLIC
TEMP on a shared database, Infra must inventory existing workload/login roles,
explicitly preserve their approved TEMP privileges through direct grants, approve
the scoped database change and verify FreeLLMAPI/management behavior. If preservation
cannot be established, stop rollout and obtain an explicit database-placement
decision. Do not broadly revoke unrelated PUBLIC privileges. Disposable fixtures
revoke PUBLIC TEMP only inside their own fresh test databases. This PR changes no live role.

## Concrete service entrypoint

`node --experimental-strip-types scripts/start-lxc125-gateway.ts` requires
`IAMROUTER_ROUTING_MODE=owned-database`, an absolute trusted
`IAMROUTER_BOOTSTRAP_MODULE`, `IAMROUTER_HOST=127.0.0.1` and explicit
`IAMROUTER_PORT` matching `config.listener.port`. Set a reviewed bounded
`IAMROUTER_SHUTDOWN_MS`. Competing encrypted-storage/wrapping-file environment
settings are rejected.
The explicit host and port, bootstrap path and custody environment exclusions are
validated before module import. Returned gateway ports are then checked with the
same DB-only guard as standalone startup, rejecting `bindingKey`, `resolveSecret`,
`encryptedProviderStorage`, `loadJevChoice`, `legacy` and `jevFetcher` keys even when
their values are undefined, before runtime startup. Direct installed-only runtime
calls also reject structurally invalid host/port before opening a lazy connection.
The bootstrap exports:

```ts
import { createDatabaseOwnedGatewayPorts as compose } from '/opt/iamrouter/current/src/gateway/lxc125-gateway-deployment.ts';

export function createDatabaseOwnedGatewayPorts() {
  return compose({ config: approvedDeploymentConfig, openConnection: openRestrictedInferenceConnection });
}
export function createLxc125DeploymentPorts() {
  return {
    gateway: createDatabaseOwnedGatewayPorts(),
    management: {
      ...approvedExistingManagementPorts,
      origin: 'https://llm.sanhouse.kr',
    },
  };
}
```

The three variables above are protected, deployment-reviewed inputs, not new defaults.
Do not run both this combined management listener and the old management service on
the same port. Preserve the existing management configuration and writer connections.
Standalone `npm start` can still use the zero-argument database factory for inference
alone; it does not arrange cross-process object sharing or replace management.

Example reviewed unit template (substitute actual pinned paths/ports before use):

```ini
[Service]
User=iamrouter-gateway
Group=iamrouter-gateway
WorkingDirectory=/opt/iamrouter/current
Environment=IAMROUTER_ROUTING_MODE=owned-database
Environment=IAMROUTER_BOOTSTRAP_MODULE=/etc/iamrouter/lxc125-bootstrap.ts
Environment=IAMROUTER_HOST=127.0.0.1
Environment=IAMROUTER_PORT=<approved-unused-gateway-port>
Environment=IAMROUTER_SHUTDOWN_MS=30000
ExecStart=/usr/bin/node --experimental-strip-types scripts/start-lxc125-gateway.ts
Restart=on-failure
TimeoutStopSec=40
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
```

Provide DB authentication through an approved protected service configuration, never
inline unit secrets or diagnostics. Allow only the required wrapping-file read path
and trusted bootstrap/config paths under these filesystem restrictions.

## Ingress and rollout handoff checklist

Infra must record each completed item and its evidence before a separately authorized
cutover; unknown production values remain blockers rather than fabricated defaults.

1. Back up DB and protected configuration; record current FreeLLMAPI/management
   service revisions, listeners, ingress routes and tested restore commands. Preserve
   a versioned previous ingress file and service unit. Confirm backup restore access.
2. Complete the exact manifest above, source writer approvals and roles. Verify current
   schema history/digest, native restricted-login grants/denials, encrypted binding
   and provider-account enablement. Confirm saved Jev was entered by the owner in UI.
3. Choose and reserve the three exact distinct loopback ports; check actual sockets
   and process ownership. Review bootstrap/unit SHA, service account access, DB I/O
   deadlines and management writer configuration. Stage without public cutover.
4. Approve an explicit path map for the existing public site: route exact
   `/v1/chat/completions` and `/api/v1/chat/completions` plus authenticated
   `/v1/models`, `/v1/models/*`, `/api/v1/models`, `/api/v1/models/count`,
   `/api/v1/models/user` and `/api/v1/model/*` to the new listener only where those gateway paths are
   intentionally replacing existing ownership. Preserve all other FreeLLMAPI
   paths/upstreams. Preserve the site's existing built-in management path mapping,
   forwarded HTTPS/host/origin and cookies; point its exact reviewed paths to the
   combined management listener. Do not create a catch-all proxy or forward admin
   paths into inference. Review wildcard precedence and exact existing route owners.
5. Verify privately with an approved caller: authenticated model discovery and named
   sourceAlias nonstream/stream/tool requests, no automatic client retries, IAM Deny,
   unknown/revoked caller, expired approval/status, disabled account, missing binding,
   DB/audit failure, usage/reservation retention and independent settlement replay.
   Do not run billable production probes without their own authorization.
6. Stage and syntax-check ingress; verify FreeLLMAPI endpoints remain on their prior
   upstream and management/owner Jev edits work. Require CI and independent PR review,
   deployment authorization and a named Infra operator before switching any route.
7. Cut over only reviewed paths. Check denial/audit/usage and health freshness without
   logging tokens or prompt/response bodies. Keep previous service/ingress available.
8. On failure, restore previous ingress first, stop only the new combined service,
   and restore the previous management service if it was replaced. Verify FreeLLMAPI
   and prior management remain reachable. Retain ciphertext, wrapping-key history,
   saved Jev settings, schema/migrations, usage, reservation liabilities, resolution
   pins and all audit. Never reset budgets, TTL-release uncertainty, delete rows,
   downgrade accounting schema or regenerate credentials as rollback.

## Verification frontier

Disposable PGlite and native PostgreSQL 17.12/loopback fixtures execute the actual factory, authority
readers, optional SQL/grants, encrypted bindings, HTTP authentication, named sourceAlias
text/stream/tool requests and shutdown. They verify effective role denial paths and
unchanged independent FreeLLMAPI fixture/history. Native verification also exercises
actual restricted login, direct credential reads, settlement reconciliation, immutable
receipt replay, tamper denial and denied source/history mutations. They do not certify live caller
inventory, live status/billing provenance, actual LXC filesystem/service/ingress,
production login authentication, multi-connection MVCC races or production provider behavior.
Complete OpenRouter compatibility and independent production key-custody acceptance
remain separate. The #1204 P3 retry amplification/pool-serialization branch and weak
replay-audit row-count observation are unchanged and remain nonblocking follow-ups.

To reproduce native acceptance, initialize a fresh owner-only directory using
`mktemp -d /tmp/iamrouter1202-native.XXXXXX`, run `initdb` into its `data` directory
with local trust authentication, then `pg_ctl` with that directory as the Unix-socket
directory, port 55439 and `listen_addresses=''`. Run only the `restricted complete setup`
test with `IAMROUTER_LXC125_TEST_SOCKET` set to that directory. One complete fixture
installs its own public schema and fixed test roles; use a new disposable cluster for
each rerun. Stop the cluster with `pg_ctl -m fast -w stop` afterward. Never point this
fixture at an existing database or LXC 125. Default tests use isolated PGlite instances.

## Jev evidence grant boundary (#1289 / THE-289 PR 1)

Migration `022` tables are read-only (`SELECT`) for base `iamrouter_lxc125_inference`. When self-service is explicitly enabled, the operator applies the self-service grant template with the effective runtime role mapped to the inference role to add only `INSERT` on `self_service_jev_quota` and `UPDATE(remaining, limit_units, reset_at_ms, observed_at_ms, expires_at_ms)`. Startup rejects quota writes when `selfServiceModels` is not explicitly true and rejects any broader grant, including table-level `UPDATE`, extra update columns, `DELETE`, or price/benchmark writes. No inference membership, key updates, price/benchmark writes or history deletion is granted.
