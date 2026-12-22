# Live owned gateway database bindings (#1200 / THE-215)

#1202 now supplies the [trusted LXC 125 composition](lxc125-gateway-deployment.md),
restricted installed startup and shared management injection. The historical blocker
audit below records this slice's original frontier; actual production provisioning
and deployment remain separately authorized Infra work.

This first vertical slice composes existing owned routing with encrypted database
credentials. It creates no separate custody broker and does not declare LXC 125 ready
for cutover. Live evidence authorities and deployment composition remain required.

#1201 supplies opt-in [PostgreSQL authority adapters](live-gateway-authorities.md).
Their optional SQL, independent source writers, approvals, TTLs and collector lifecycle
must be explicitly composed by #1202; nothing activates them automatically.

## Runtime and deployment contract

`npm start` accepts explicit `IAMROUTER_ROUTING_MODE=owned-database`. The trusted
absolute `IAMROUTER_BOOTSTRAP_MODULE` exports `createDatabaseOwnedGatewayPorts()`
returning `DatabaseOwnedGatewayBootstrapPorts`:

- `openConnection`: a `PostgresConnection` for the existing PostgreSQL database.
  Use `createPostgresConnection` with deployment-owned connection configuration;
  never log the DSN. Bundled migrations run before listening.
- `databaseBindings.wrappingKeyFile`: absolute owner-only ordinary file containing
  existing version-1 wrapping-key JSON. Existing ownership, symlink, hardlink, size
  and permission guards apply. Wrapping keys stay outside the database.
- `databaseBindings.bindingKey`: `{ id, credentialRef }`. That encrypted record holds
  exactly 64 lowercase hex characters representing a nonzero 32-byte reservation
  binding key. Startup never creates or rotates the record.
- `databaseBindings.providerCredentialRefs`: explicit unique administrator-approved
  references. Binding and Jev references cannot appear here. Only allowlisted refs
  resolve for inference; disabled provider accounts withhold keys.
  An empty list is valid and resolves no inference provider secrets. The encrypted
  binding key, wrapping custody and normal Jev metadata read remain required.
  Missing lists and malformed or duplicate nonempty entries remain invalid. See
  [deny-only startup](lxc125-gateway-deployment.md#explicit-empty-registry-deny-only-startup-1207).
- Required trusted `loadRuntimeApproval(principalId)`, `readHealth(destination)` and
  `resolveEvidence(evidenceId)` functions. No defaults manufacture approvals, healthy
  evidence or settled money.
- Optional existing `migrationDirectory`, `jevEnvironment`, `jevTimeoutMs`, `fetcher`,
  `targetStateStore` and `traceStore` runtime ports.

This process mode rejects `resolveSecret`, plaintext `bindingKey`, `loadJevChoice`,
`encryptedProviderStorage`, `legacy` and `jevFetcher` override ports. It rejects
competing `IAMROUTER_ENCRYPTED_PROVIDER_STORAGE` / `IAMROUTER_WRAPPING_KEY_FILE`
environment settings; databaseBindings is the single custody configuration.
Legacy/owned modes keep their existing contracts.

Other variables: `IAMROUTER_HOST` (default `127.0.0.1`), `IAMROUTER_PORT` (default
`8080`), `IAMROUTER_SHUTDOWN_MS` (default `30000`) and optional
`IAMROUTER_JEV_ENVIRONMENT=research` for explicitly enabled Jev research routes.
Production remains the Jev default gate. `readEnvAlias` (`src/gateway/env-alias.ts`)
silently prefers `IAMROUTER_*` over `OPENGRANTER_*` when both are present. This is
separate from route-alias collision checks and the mismatch check between the Jev
environment setting and `ports.jevEnvironment`.
No Jev token environment variable is read by this binding.

Optional SQL contracts `contracts/sql/encrypted-provider-storage.sql` and
`contracts/sql/management-jev-config.sql` must already be installed. Startup validates
wrapping custody, envelope-table reachability, binding decryption and Jev-table
readability before listening. Structurally invalid config fails before opening
PostgreSQL; later startup failures close the connection. Provider decryption is JIT.
Bootstrap binding bytes are erased after the handler captures its lifetime copy.

## Latest Jev and shared catalog

Each selection reads `management_jev_config`; this binding never writes it or uses
environment credentials. Missing, disabled or tokenless config yields no client;
DB errors are unavailable. Existing owned routing uses the configured deterministic
Jev fallback while preserving IAM, health, reservations and audit.

Before token decryption, the client starts a `REPEATABLE READ, READ ONLY` transaction
and checks the complete captured record in the same snapshot as decryption. It needs
only SELECT on the Jev configuration and encrypted envelope tables. Token resolution
rejects any credential reference other than `jev-routing:default` before envelope
access. Resolver-owned wrapping buffers are erased after reads and writes, including
failures. Changed settings
invalidate the old client; the next request reads current settings. A new endpoint's
token cannot be sent to a previously captured endpoint. Existing validated public
HTTPS transport preserves DNS/destination restrictions. The owner enters the real
credential in the site UI; startup must never seed or overwrite it. Prompt sharing
still requires existing route configuration.

`createPostgresLiveGatewayBindings` returns `runtimeModelCatalog` using the same
connection, clock, approval loader and health reader. A trusted combined bootstrap
can pass this object to management's `runtimeModelCatalog` port. Standalone inference
startup does not start or modify management. Direct helper callers must erase
`bindingKey.key` after handing it to a handler that captures its own copy.

## Six-blocker audit at main 7e1ee16e

| Blocker | Already in main | This PR | Remaining for LXC 125 |
| --- | --- | --- | --- |
| 1. sourceAlias entrypoint / FreeLLMAPI | Owned handler/catalog enforce sourceAlias; npm start owned mode takes injected ports | Explicit owned-database process mode and migrated DB-bound listener | Actual trusted deployment factory, dedicated loopback service/port, ingress selection and rollback alongside FreeLLMAPI |
| 2. Principal approval snapshot | Per-principal approval port with strict expiry/registry/capability/liability checks and fresh IAM | Mandatory existing loader, no implicit approval | Approved caller inventory, source bindings, policy versions, liability limits and loader provenance |
| 3. Health collector / TTL | createHealthCollector, exact destinations/policy versions, stale/future/missing denial | Same mandatory health port for catalog/inference; no TTL override | Approved live passive/status source, collector lifecycle, policy and original-timestamp evidence |
| 4. Binding custody | HMAC binding, durable reservation engine, protected wrapping file resolver | Explicit encrypted DB reference and validation, excluded from inference lookup | Provision approved versioned encrypted binding record and owner-only wrapping file; no separate broker; #1163 remains open |
| 5. Provider credentials | JIT encrypted resolver, disabled-account checks and approved registry refs | DB-only allowlist composed into startup without alternate fallback | Approve exact account references; ensure encrypted records and restricted DB privileges |
| 6. Settlement / catalog / Jev | Durable settlement resolver port, shared catalog and injectable Jev loader | Latest DB Jev loader with endpoint/token fencing; shared catalog available | Independent settlement evidence authority/resolver and catalog injection into final combined management bootstrap |

## Exact remaining PR sequence

1. **#1201: THE-215 live authority adapters** (opt-in library adapters): administrator-approved principal runtime
   snapshot loader, approved live health collector with explicit TTL/shutdown, and
   authoritative settlement evidence resolver. Test source drift, expiry, Deny,
   outages, unresolved liabilities and settlement replay. Usage estimates must never
   become provider-billed settlement evidence.
2. **#1202: THE-215 LXC 125 composition and coexistence**: bind those adapters and this
   composition into the deployment factory, inject the shared catalog into management,
   document restricted SQL privileges, and add service/ingress/rollback inputs.
   Include SELECT grants for direct `connection.query` inference reads of
   `provider_credential_envelopes` and `management_provider_accounts` when present;
   the SELECT-only Jev transaction test alone does not verify those paths.
   Verify authenticated sourceAlias nonstream/stream/tool requests and denials in a
   disposable complete setup before Infra changes live ingress.

## Infra inputs and rollback

Supply reviewed factory absolute path/SHA, existing DB connection/role, approved
principal snapshots, health source/policy, settlement authority, binding reference/ID,
approved provider references and protected wrapping-key file. Choose an unused
loopback port distinct from FreeLLMAPI and management; Infra selects exact ingress
paths. Do not deploy on #1200 alone.

Back up DB/config/ingress and record the running service revision before cutover.
Rollback restores previous ingress/service and stops the new listener while retaining
ciphertext and all reservation/usage/audit history. Never delete unsettled reservations,
reset the saved Jev credential or roll back accounting schema.
