# Run the gateway service

This execution adapter starts the persisted direct/OpenRouter chat runtime by default. Explicit owned routing is available as described below. It does not configure an organization, seed permissions, issue proxy tokens, provision quotas, expose SSO management, or provide complete production deployment configuration.

## Explicit owned routing

Set `IAMROUTER_ROUTING_MODE=owned` to select the reviewed owned composition at the same installed entry point. Absent mode or `legacy` retains the existing factory and routing; any other value fails before bootstrap import. Owned mode requires a separate named `createOwnedGatewayPorts` factory returning `OwnedRoutingGatewayBootstrapPorts` from `src/gateway/gateway-service.ts`:

- `openConnection`: a fresh owned PostgreSQL connection, as below; migrations run before listening.
- `loadRuntimeApproval`, `readHealth`, `bindingKey`, `resolveSecret`, `resolveEvidence`: the existing [owned-runtime bootstrap contract](../../contracts/owned-runtime-gateway.md#bootstrap-and-discovery), with its administrator-approved versioned evidence, matching health collector, server-held binding key and authoritative settlement resolver. Optional `fetcher` retains the reviewed adapter/test-fixture contract.

The executable supplies host, port, clock and fresh request IDs. It does not accept bootstrap overrides for those fields or an injected connection/handler. Owned mode uses real PostgreSQL reservations and mandatory durable audit/accounting; legacy `checkLimit` is not an alternative admission authority. Missing ports fail startup. Missing, invalid, stale or revoked evidence fails closed under the existing request contract, with no legacy fallback. A listening message does not establish routing readiness or valid approvals.

```sh
IAMROUTER_ROUTING_MODE=owned IAMROUTER_BOOTSTRAP_MODULE=/etc/iamrouter/bootstrap.mjs npm start
```

The deployment remains responsible for existing approval/registry/health sources, principal policies, binding-key distribution, secrets and settlement evidence. No production defaults, permissive bootstrap or provisioning implementation is supplied. Imported module resources other than the returned connection remain deployment-owned; do not acquire extra resources in the factory without an explicit lifecycle owner. To stop owned admission, remove the opt-in at the next supervised start while retaining all migration history, usage/audit records and uncertain holds; do not replay uncertain requests or revert to an incomplete migration bundle. Installed synthetic local evidence is separate from container, production and live-provider certification. See [plan](../plans/1037-installed-owned-gateway.md).

## Prerequisites

Use Node >=22.14, `npm ci`, PostgreSQL with migration permissions, and administrator-provisioned identities, routes and provider registrations. The runtime applies bundled migrations under its existing serialized migration boundary before listening. Use a disposable database for experiments.

Create an absolute, deployment-owned ESM module exporting `createGatewayPorts`. Its return value must implement `GatewayBootstrapPorts` from `src/gateway/gateway-service.ts`. Required ports are:

- `openConnection`: create a fresh owned `PostgresConnection`, for example with `createPostgresConnection` and deployment-supplied PostgreSQL configuration.
- `resolveSecret`: resolve only administrator-configured credential references through your secret manager. Do not store raw keys in the module, repository or command line. The isolated #1160 envelope adapter is not wired here; its separate wrapping-key bootstrap port has no approved production delivery unit. Do not substitute it into inference until independent authorization and custody are approved. See [contract](../../contracts/encrypted-provider-storage.md).
- `checkLimit`: your explicit limits service. Do not substitute an always-allow function for production enforcement. A deny-all implementation is appropriate for a startup-only probe.

Optional runtime ports (such as upstream timeout/fetcher or migration directory) retain their existing contracts. Do not acquire resources inside the factory: return factories/resolvers; the gateway owns only the connection returned by `openConnection` and its HTTP server. Extra resources, logging and any code executed by imports remain the module author's responsibility. The module and its parent directories must not be writable by untrusted users. This is trusted executable code, not a sandbox or client-uploadable configuration.

```sh
IAMROUTER_BOOTSTRAP_MODULE=/etc/iamrouter/bootstrap.mjs npm start
```

| Variable | Default | Validation |
| --- | --- | --- |
| `IAMROUTER_BOOTSTRAP_MODULE` | required | Absolute filesystem path, not a URL; named factory required |
| `IAMROUTER_ROUTING_MODE` | `legacy` | Exact `legacy` or `owned`; separate factory for owned routing |
| `IAMROUTER_HOST` | `127.0.0.1` | Nonempty, <=253 characters, no whitespace/NUL; OS validates bind address |
| `IAMROUTER_PORT` | `8080` | Decimal integer 1..65535 |
| `IAMROUTER_SHUTDOWN_MS` | `30000` | Decimal integer 1..2147483647 |

Configuration is checked before importing the module. The executable overrides any module-supplied host, port, clock or request-ID generator. Invalid bootstrap ports stop startup rather than silently disabling secrets/limits. Existing IAM, audit and usage behavior is unchanged. No provider requests are made just to start the process.

## Process supervision

For a container/service supervisor, launch Node directly so the gateway is the signal target (npm signal forwarding is not a deployment guarantee):

```sh
exec node --experimental-strip-types scripts/start-gateway.ts
```

Provide the same environment and run from the release root. Protect ingress with the deployment's TLS/network controls. Loopback is the safe default; binding publicly is an operator decision. A fixed `Gateway listening` message means startup/listen completed, not an ongoing readiness check.

SIGINT/SIGTERM records one shutdown intent. A signal during module loading or factory resolution prevents later startup where possible; a runtime already starting is closed once it returns. HTTP drains before PostgreSQL closes, using existing runtime ownership. One referenced deadline covers pending startup and draining; repeated signals neither restart it nor duplicate cleanup. The process stays alive while bootstrap is pending so signals remain effective.

Success exits 0. Configuration/startup/close failure or deadline expiry exits 1 with fixed diagnostics; thrown objects, stacks, module paths and connection strings are not printed by the runner. Trusted bootstrap code can itself log or terminate the process and must follow the same secret rules. Deadline expiry forces process termination, can interrupt in-flight persistence, and does not prove successful cleanup. Supervisors should allow more than the configured deadline before sending SIGKILL. An unresponsive synchronous module blocks the event loop, so an external supervisor remains necessary.

Startup cleanup may not undo committed migrations. Never automatically replay possibly billed requests after forced shutdown. Backup/restore, accounting recovery, readiness, vendor secret adapters, real quotas and the separate SSO lifecycle remain additional deployment work.

See [service contract](../../contracts/gateway-service.md) and [plan](../plans/564-service-entrypoint.md).

An optional non-root image and explicit networking/mount/stop instructions are in the [container guide](container.md); packaging does not settle these remaining deployment requirements.

For opt-in Linux supervision of this same executable, see the [systemd guide](systemd.md). It supplies no production bootstrap or operational acceptance.
## LXC 125 combined deployment (#1202)

The explicit `scripts/start-lxc125-gateway.ts` entrypoint composes the trusted
`createDatabaseOwnedGatewayPorts` factory with built-in management and shares the
exact runtime catalog. It requires installed schema, restricted inference grants,
distinct pinned loopback ports and `IAMROUTER_ROUTING_MODE=owned-database`.
See the [complete service, ingress and rollback contract](../../contracts/lxc125-gateway-deployment.md).
Infra Engineer owns later separately authorized deployment; FreeLLMAPI remains an
independent service, and saved Jev credentials are entered only by the owner in UI.

For an empty registry, explicitly configure `destinations: []` and
`databaseBindings.providerCredentialRefs: []` in the trusted factory. This starts
deny-only inference alongside reachable management with the same empty catalog.
Installed schema, restricted roles, encrypted binding custody and Jev metadata
readability remain required. Saving routes in the UI does not activate inference;
review and provision authorities and nonempty deployment scopes separately.
The image packages the combined executable; explicitly use `--entrypoint node` and
arguments `--experimental-strip-types /app/scripts/start-lxc125-gateway.ts` instead
of the default standalone entrypoint. Preserve this contract's loopback networking.
