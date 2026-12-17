# Gateway service execution contract

## Explicit owned mode (#1037 / THE-53)

The existing installed `scripts/start-gateway.ts` selects legacy routing when `IAMROUTER_ROUTING_MODE` is absent or `legacy`. Exact `owned` requires `createOwnedGatewayPorts` and the existing owned-handler trust ports plus `openConnection`; unknown mode rejects before module import. No inference from publication/factory presence, silent fallback, new evidence authority or default limit exists. The migrated connection is passed to the reviewed owned handler through the existing Node HTTP adapter. The executable owns host/port/clock/request IDs; extra bootstrap connection/handler fields cannot replace this composition. Shared process shutdown and migration/history retention remain unchanged. Other service wrappers do not interpret this gateway-only mode.

Owned bootstrap supplies approval/health readers, binding key, secret and settlement resolvers under the [owned-runtime contract](owned-runtime-gateway.md). Missing functions/key shape reject startup; the reviewed handler validates binding-key bounds and all request-specific authority. Mandatory audit/accounting and real reservations remain authoritative. Missing/stale/invalid evidence denies without legacy routing or provider contact. Operational source/key/policy provisioning and broader release acceptance remain open. See [installed tests](../test/installed-owned-gateway.test.ts) and [plan](../docs/plans/1037-installed-owned-gateway.md).

- Validate required absolute bootstrap path, listener and bounded positive shutdown milliseconds before importing deployment code. Defaults: loopback, port 8080, 30000ms drain.
- Require the mode's named factory and explicit infrastructure ports. Legacy requires connection, secret and limit functions; owned requires its reviewed evidence/key/resolver ports and real reservation infrastructure. Never infer allow-all limits, credentials or SSO configuration. Executable-owned host/port/clock/request IDs override extra module properties.
- Register SIGINT/SIGTERM before dynamic bootstrap import. A first signal initiates one deadline across startup and shutdown. Later signals do not reset the deadline. Stop before runtime creation when possible; close a late runtime exactly once.
- Runtime continues owning migrations, HTTP drain, then database cleanup. Clean completion exits 0; invalid configuration, startup/shutdown failure and expired deadline exit 1 with fixed, secret-free messages. Bootstrap is trusted code, not sandboxed.
- Deadline expiry is forced process termination, not confirmation of completed audit/usage persistence or database cleanup. The executable cannot bound synchronous event-loop blockage; deployment supervisors must provide an external kill deadline.
- No new authorization bypass, permissive quota default, provider call on startup, storage schema, SSO listener or request compatibility change.

Verification: [boundary tests](../test/gateway-service.test.ts), [actual process/socket tests](../test/gateway-service-cli.test.ts), [plan](../docs/plans/564-service-entrypoint.md). Deployment prerequisites and limitations are in the [service guide](../docs/guides/service.md).

## Optional container boundary (#566)

The image installs locked production dependencies without lifecycle scripts and includes only runtime source, migrations, package metadata and the executable. It runs as non-root with root-owned application files and direct Node/SIGTERM ownership; no bootstrap, permissive limits, secret values, public bind or healthcheck is supplied. The operator mounts trusted configuration and sets networking/shutdown grace explicitly. Static [packaging tests](../test/container-packaging.test.ts) complement the actual Container workflow smoke test against disposable PostgreSQL. Read-only operation is validated by CI but must be requested by the operator. See [guide](../docs/guides/container.md).

## Optional systemd packaging (#570)

The optional unit preserves this executable contract: direct non-root Node, required external bootstrap, loopback defaults, SIGTERM with a greater supervisor stop grace, no automatic replay/restart, and read-only release paths. A simple service is not readiness. Static verification does not certify an installed host. See the [guide](../docs/guides/systemd.md).
