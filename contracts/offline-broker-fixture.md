# Offline broker fixture executable and packaging (#1158 / PR1159)

This is a supported **single-process** synthetic broker/authorizer/client fixture, not a two-VM service. Run `node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/run-offline-broker-fixture.ts` with no arguments. The package supplies locked PGlite, JOSE and Zod dependencies; no install, environment secrets, operational database, provider account, HTTP listener or network access is required. It imports the real offline broker module; it is not a replacement policy simulator. The shared fixture is outside production source and is not imported by runtime startup.

The independent authorizer role is represented only by a separately generated ephemeral signing key and exact synthetic intent signing. It does not authenticate a human or expose an issuance service. All roles and keys occupy one process. This fixture cannot prove independent administrative/key custody, VM-root isolation, native database roles, TLS or distributed revocation.

## Output and execution contract

Success exits0 with one bounded JSON line, version `offline-broker-fixture-v1`, scope `single-process-pglite-fixed-fake`, `productionEnabled:false`. Eight case records expose only ID, safe status numbers, fake contact count, nonce count/states, audit action names, aggregate global counters and cleanup observations. No prompts, JWTs, private keys, provider canaries or private request/policy commitments are returned. Status numbers are module outcomes, **not HTTP response evidence**. Every A01–A17 native gate is explicitly `NOT_RUN`.

| Case | Required outcome and durable oracle |
| --- | --- |
| exact-and-replay |200 then403; one contact, one completed nonce, admission/contact-intent/completion audit, one retained synthetic reservation |
| missing-intent |403, zero contacts/nonces/counters, durable denial audit |
| revoked-identity |403 against correctly signed **current-policy** intent; zero contacts/nonces/counters |
| revoked-intent |403 against correctly signed **current-policy** intent; zero contacts/nonces/counters |
| explicit-deny |403 with matching policy digest and Allow plus final-provider Deny; zero contacts/nonces/counters |
| request-count |200 then403 with only global request cap exhausted; one contact/reservation |
| audit-failure | injected admission constraint failure returns503, zero contacts/nonces/counters |
| uncertain-contact |503 then403; one contact, started nonce, retained active capacity and full synthetic liability |

The source tests separately isolate **each** principal/cohort/global request cap, show unchanged counters/nonces on denial and admit the same nonce after raising only the exhausted cap. Separate tests also cover byte/token/liability bounds, substitution, expiry, current revocation, admission/terminal/denial audit failure, lost/malformed acknowledgment and persistent close/reopen replay.

Before reporting a passing case, the runner asserts the exact complete nonce-state array and ordered audit-action array: successful replay/count cases require `completed` and admission/contact-intent/completion/denial; uncertain contact requires `started` and admission/contact-intent/denial; zero-contact denials require no nonce and one denial; rolled-back admission audit requires neither nonce nor audit rows. Child-process fault tests preserve row counts while corrupting nonce/completion/denial values, or inject a prohibited row into rolled-back-audit evidence; each requires exit1 with no successful evidence output. The test-only preload is never imported by the runner or production startup.

Each runner case owns a private disposable on-disk PGlite directory. Database close and directory absence are verified before reporting its cleanup row. Finally the private root is removed and absence is checked. Keys exist only in memory; no secure-memory-erasure claim is made. Errors are sanitized, exit1 and withhold a successful evidence document. The120-second reference-process watchdog can terminate a stuck process and explicitly requires caller cleanup; it is not a DB/network timeout, active cancellation or hard realtime guarantee. An external execution timeout is required; the executable test uses180 seconds to permit watchdog termination under suite contention. Image execution should use an ephemeral tmpfs so process termination leaves no durable guest fixture state.

## Pinned package contract

The handoff artifact must bind exact commit/tree, all included source files and runtime import edges, generated minimal package metadata, original package.json/lockfile, exact installed dependency bytes and versions, fixture SQL, unmodified001–019 files, runner contract and all archive members. Include a dedicated `linux/amd64` image from the clean Node base digest `sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce`, not an existing OpenGranter/VM122 image. No build RUN step or production configuration is needed. Record the actual runtime version, image manifest/config ID, architecture, user, entrypoint, image-save archive SHA256 and document/source archive SHA256 in a separately communicated receipt. Source pins and successful host tests do not attest an unexecuted native image.

Image entrypoint is `node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/run-offline-broker-fixture.ts`, working directory `/fixture`, unprivileged UID/GID65532. After independent approval, a consumer may load the saved image offline and run its exact image ID with pull disabled, no network, read-only root, all capabilities dropped, no-new-privileges, bounded PID/memory/CPU and an ephemeral `/tmp` tmpfs. No host credentials, sockets, mounts, environment, ports or VM122 files may be supplied. The handoff recipe must use only owned artifact paths and must not launch guests, containers, services or tests implicitly. Package creation/build is separate from execution authorization.

## Infra e16027 reconciliation and exact missing dependencies

Input: Infra preflight manifest `de9f2a883159f65c5ebcbb92933d34e06052092cf5a5c09cab9eba29e0394c7a`; all members verified. The parent [A01–A17 mapping](offline-broker-intent.md) remains authoritative: **no native gate becomes passed** through this runner or package. This package removes the missing standalone entrypoint/dependency/image/archive-membership gap only for the single-process subset. No VM creation, boot or execution is performed here.

- A01–A04, A06, A08, A11, A12, A14 and A15 have executable **local portions** with the case or broader source-test oracles above. Native topology/real user authorization/account provenance/HTTP delivery remain unsupported.
- A05 has no network implementation: the fixed fake has no URL/redirect/DNS/TLS or real credential surface. `--network none` is a proposed containment condition, not observed guest egress isolation.
- A07 local shared PGlite transactions and close/reopen are supported; separate PostgreSQL pools/processes, crash/commit injection across replicas, stale-leader fencing and split brain need a new reviewed native fixture/composition.
- A09 has policy/expiry checks at existing gates, not native propagation deadlines, active cancellation or streams. The documented race after committed start remains.
- A10 supports bounded raw canonical input and fixed output. There is no HTTP/decompression/slow-input/stream/deadline adapter. The runner watchdog is not a replacement.
- A13 requires a native broker-owned PostgreSQL schema/role fixture and a runtime port split. Existing `MigrationConnection`/PostgreSQL primitives are not wired by this runner. PGlite has no authenticated least-privilege LOGIN sessions. A reviewed native broker role would need policy read/row-lock capability without policy write; nonce insert/read/state-update; counter insert/read/update; audit insert plus sequence usage/returned-sequence read, with no audit update/delete. A distinct fixture administrator would own DDL/policy publication. These are requirements for review, **not SQL grants supplied or verified**. PUBLIC/default/transitive/ownership/signal privileges and separate custody require actual native checks.
- A16 needs a separately pinned disabled recovery composition plus independent001–019/history/audit/nonce/liability backup/restore and epoch continuity oracles. Archived unchanged migrations and initial disabled503 do not implement recovery.
- A17 provides a custom offline text fixture and per-case local cleanup evidence only. No OpenAI/OpenRouter client parity, two-guest lifecycle or native service teardown is claimed.

Two-VM execution still depends on an implemented independently authenticated authorizer/client protocol and separately administered broker transport, TLS identities/rotation/revocation, private ingress/management/egress controls, native role/pool/fencing and failure injection, approved synthetic deadlines/limits and a native lifecycle/teardown runner. These are missing executable interfaces, not absent real-provider credentials; no provider key/account/cost evidence should be fetched to fill them. VM126/127 and bridge/prefix proposals remain unreserved candidates. Production authorities/routes/costs and all held provider admission/settlement remain separate and disabled.

PM must select an eligible GitHub reviewer against the exact updated PR head and package. PR author `sjungwon03-ai` cannot approve its own PR; tests, COMMENT reviews, build receipts and CI do not replace the required independent approval. Retain CI and trusted base-branch triage; no merge, deployment or activation is authorized.
