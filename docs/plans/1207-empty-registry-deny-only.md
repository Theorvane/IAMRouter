# Empty-registry deny-only startup

## Issue and problem

- Issue: #1207.
- Newly initialized LXC 125 databases cannot start the combined management and
  inference service because explicit empty destination and credential lists fail
  validation, including inside the health collector.

## Scope and expected behavior

- Accept explicitly supplied empty `destinations` and `providerCredentialRefs`.
  Missing fields remain invalid. Either empty list withholds inference authority;
  independently valid nonempty entries retain all existing validation.
- Management remains available with the exact inference catalog object. An
  unpublished database returns an empty catalog without manufacturing approvals.
- Keep encrypted binding-key custody, Jev metadata reads, UI-only Jev writes,
  authentication, IAM, database privileges, audit and accounting unchanged.
- No deployment, provider calls, placeholder data, #1206 changes or UI changes.
- Package the existing combined entrypoint in Docker's explicit context allowlist;
  preserve the default standalone entrypoint and document explicit selection.

## Design

- Relax only the three collection lower bounds in deployment, database bindings
  and automatic health. Existing approval destination and credential scope checks
  prevent invocation when either list is empty, even with a published route.
- Empty health collection performs no source reads; polling retains cancellable
  lifecycle semantics. No special mode flag or competing catalog is needed:
  explicit empty lists express the operator's deny-only configuration.
- Registering routes in the UI alone does not activate inference. Operators must
  separately provision approved authorities, credentials and deployment lists.
- Update deployment/binding contracts, service guidance and acceptance scenarios.
- Record deny-only terminology in CONTEXT.md and the unchanged protocol boundary
  in the OpenRouter compatibility document.
- No unresolved product decisions or new irreversible architectural choices.

## TDD plan

- Add regressions for empty collector lifecycle, encrypted bindings, combined
  service startup, authenticated empty discovery/management and denied inference.
  Expect the existing collection validators to reject these tests first.
- Cover mismatched lists against an otherwise invocable route, malformed entries,
  missing binding/Jev schema, and existing privilege/override guards.
- Remove only collection minimums after recording red evidence; retain strict
  item validation, limits, duplicates, origins and mandatory policy/custody inputs.
- Run focused suites, full `npm run check`, explicit typecheck/lint/Biome,
  document and compatibility checks, and both management builds.

## Delivery

- Branch from main `1547e0b7e2dc9f1cb66742ba6fe9d285e37574d1`, implement the
  regression cases and minimal change, update contracts, validate and open a PR.
- Roll back by restoring the previous service revision; retain all database data.
- Report red/green evidence, verification and pending CI/review. No live LXC or
  provider verification is performed or implied.

## Verification evidence

- Red: the initial three-file regression run reported 25 passed and 7 failed,
  with empty health, bindings, factory and service cases rejected by existing
  lower bounds. Packaging regressions separately reported 1 passed and 2 failed
  for the missing combined entrypoint and context allowlist.
- Green implementation removes only the three lower bounds and packages the
  existing entrypoint. Runtime/catalog and inference-role validation are unchanged.
- Focused deployment, bindings, runtime, service, authorities, health and packaging
  suites pass all 120 tests, including existing privilege and override regressions.
- Full `npm run check` passes: 12,127 tests passed, 36 skipped, zero failed,
  followed by passing planning-document and pinned compatibility checks.
- Explicit typecheck, lint, changed-file Biome, planning-document and pinned
  compatibility checks pass. Both management builds pass with explicit workspace
  entry/output arguments. No UI/management source changed.
- Docker builds successfully; the packaged combined executable imports on a
  read-only, network-disabled container and rejects absent configuration as expected.
  This proves packaging, not combined container deployment or live acceptance.
