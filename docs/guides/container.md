# Gateway container deployment

This optional image packages the existing [service executable](service.md). It is not a turnkey production installation. Organization provisioning, IAM, routes, real quota enforcement, secret-manager integration, TLS, SSO, readiness, backup/recovery and load acceptance remain deployment responsibilities.

## Build and release

Use Docker with a Linux container engine from the repository root:

~~~sh
docker build --pull --tag iamrouter:local .
~~~

The official Node22 bookworm-slim base tag follows security updates and is mutable. Resolve and record the base and resulting image digests for each deployment; rebuild and scan on your release schedule. A package lock is not a complete reproducible/signed supply-chain guarantee. CI smoke-tests the native runner platform only; other architectures require their own validation.

Only package metadata, runtime source, bundled SQL migrations and the executable enter the build context. No development dependencies, repository metadata, tests, local environment files or bootstrap are copied into the runtime image. Keep credentials outside these allowlisted source files too: the context filter cannot detect secrets accidentally placed in source. Dependencies are installed from the lock without lifecycle scripts. Application files remain root-owned; the process runs as the official image node user (uid1000). No runtime package installation is supported.

## Required deployment bootstrap

The image also includes `scripts/start-lxc125-gateway.ts` for the explicitly selected
[combined LXC 125 service](service.md#lxc-125-combined-deployment-1202), including
empty-registry deny-only startup. Select it with `--entrypoint node` and arguments
`--experimental-strip-types /app/scripts/start-lxc125-gateway.ts`. Its pinned loopback
listeners require the reviewed LXC networking arrangement; the bridge wildcard-bind
example below is for the standalone service. The default entrypoint is unchanged.

The same packaged entry point additionally supports explicit `IAMROUTER_ROUTING_MODE=owned` with `createOwnedGatewayPorts` under the [service guide](service.md#explicit-owned-routing). Keep the image's default legacy mode unless an administrator explicitly opts in. Existing owned approvals, health, keys, reservations and settlement provisioning are required; no new bootstrap or live acceptance is implied. Supply the mode as an explicit container environment setting alongside the existing bootstrap path. No image-layout change is required because the reviewed runtime source is already included. Local service-artifact tests are not a built-image or base-digest certification.

Supply a trusted, administrator-owned ESM module exporting createGatewayPorts as described in the [service guide](service.md). Return explicit PostgreSQL connection, secret resolver and limits ports; no permissive implementation is bundled. In-container imports must use container paths, for example /app/src/storage/postgres-connection.ts for the connection helper. An externally mounted module does not resolve /app/node_modules through ordinary bare imports: use absolute imports or separately provision its dependencies. Mount any extra configuration/secrets read-only and make them readable only by the required runtime identity. Never bake raw credentials into an image or pass them on the command line.

Example invocation assumes /etc/iamrouter contains the deployment-owned module and any required read-only configuration, with appropriate traversal/read permissions for uid1000:

~~~sh
docker run --name iamrouter --read-only --cap-drop ALL \
  --security-opt no-new-privileges \
  --stop-timeout 40 \
  --publish 127.0.0.1:8080:8080 \
  --mount type=bind,src=/etc/iamrouter,dst=/bootstrap,readonly \
  --env IAMROUTER_BOOTSTRAP_MODULE=/bootstrap/bootstrap.mjs \
  --env IAMROUTER_HOST=0.0.0.0 \
  --env IAMROUTER_PORT=8080 \
  --env IAMROUTER_SHUTDOWN_MS=30000 \
  iamrouter:local
~~~

The explicit wildcard bind is needed inside the container for bridge port publication. The image does not change the executable loopback default. The published port above is host-loopback only; ingress/TLS/firewall configuration is separate. Container localhost is not the host database: configure a reachable administrator-approved database hostname in your bootstrap. Do not use the CI test database trust configuration in production.

The image launches Node directly as PID1 and uses SIGTERM. Allow an external stop timeout greater than the configured shutdown deadline (40s vs30s above); increases to one must be reflected in the other. The reference bootstrap must not require child-process reaping. If your trusted bootstrap spawns children, supply a suitable init/supervisor and verify signal forwarding. No automatic restart policy or healthcheck is installed. A listening log is not ongoing readiness.

The read-only filesystem and dropped capabilities are deployment flags, not protections enforced by the image against a privileged operator. Bootstrap integrations needing writable state require explicitly scoped mounts; never make application code writable. Extra module-owned resources remain its responsibility. No traffic or production resources are created by this guide.

## Validation and recovery

The Container workflow builds the image, checks uid/runtime dependencies/migrations and absence of development files, verifies failure without bootstrap, then starts a disposable PostgreSQL-backed gateway using test-only deny-all ports on a read-only filesystem. Independent host and bridge matrix cases exercise the loopback default and explicit wildcard listener with host-loopback port publication respectively; the bridge case connects to the disposable database on its Docker network. An unauthenticated compatible model request must return401; SIGTERM must exit0 before the external stop deadline. The #633 follow-up restarts the same gateway against the same database, repeats the HTTP probe and checks an inert disabled catalog row and exact migration history. The #654 follow-up, with the gateway stopped, archives the disposable PostgreSQL database using pg_dump, deliberately deletes the sentinel, restores using pg_restore, and compares catalog and migration history before reopening the gateway and repeating the HTTP/data/shutdown checks. The transient archive contains fixture data only and is removed at cleanup. The #656 follow-up stops and restarts the same PostgreSQL container with the gateway stopped, waits for database readiness with a bounded poll, verifies exact catalog/history before reopening, then repeats HTTP/data/shutdown checks. The #658 follow-up removes the stopped gateway, checks exact database state before startup, creates a different container from the same image with identical hardened launch flags, and repeats HTTP/data/shutdown checks. This is not image-version rollback. This does not simulate volume loss, certify operator backup/restore or test real credentials, authorized provider calls, external exposure, readiness, quota correctness or load. See the [restore regression plan](../plans/654-container-pg-restore.md) and [database restart plan](../plans/656-container-pg-restart.md) and [gateway replacement plan](../plans/658-container-replacement.md).

Stop with docker stop; do not replay possibly billed requests after forced termination. Reverting an image does not revert committed database migrations. Back up and test restore using your database procedures before production changes. See [contract](../../contracts/gateway-service.md) and [implementation plan](../plans/566-container-packaging.md).

Bridge CI follow-up: [plan](../plans/568-container-bridge-smoke.md). Local Docker verification is not claimed; inspect exact-head CI results before deployment.

For the bounded installed-host and real-client/provider gates, use the [limited bridge acceptance checklist](limited-bridge-acceptance.md). No live acceptance is implied by CI.
