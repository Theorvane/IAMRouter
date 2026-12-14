# Supervised owned chat

## Issue and problem

- Issue: #1156
- The supervisor supports management only; owned installed startup migrates at runtime.
- Canonical starting main: 6c35a3172884468016d53b3180e54892ad2f3f86.

## Scope and expected behavior

- Add a closed owned-chat workload with pinned embedded factory, fixed loopback entrypoint and forwarding, using the #1155 single-use same-target validation seam.
- One workload per enrolled target and state root; reuse lock, journal, readiness withdrawal and independent workload/operation-role/session fences.
- Explicit rollback selects a separately pinned migration019-compatible feature-disabled release. No down migration or history/audit deletion.
- Deny optional writers, SSO, alternate DB credentials and Jev research/alternate transport ports. No provider, IAM, limit or accounting bypass.
- No production credentials, external calls, held 348/349, THE-60, LXC, grants on real targets, deployment or public change. Synthetic disposable grants are fixture setup only.

## Design

- Keep existing management config compatible. Owned releases carry a strict kind, factory content digest and fixed feature mode; deploy enables owned chat and rollback disables chat. Runtime DB connection is built exclusively from generated operation credentials and passed to the pinned factory as a required identical capability.
- Runtime factory has a strict supported shape; no optional connection/writer/SSO/custom fetcher/JeV ports. Required secret/approval/health/settlement resolvers remain protected operational inputs in trusted embedded code. Their presence does not establish authority.
- Reuse the installed process lifetime for signals and bounded shutdown. No runtime DDL. Journal records kind and factory pins for exact recovery.
- Separate operational owner inputs and protected evidence remain Infra347 responsibilities. No new deployment lane.
- Contract: contracts/supervised-owned-chat.md; PRD, architecture, acceptance and OpenRouter compatibility updated.

## TDD plan

- First test: closed owned release config accepted while malformed pins, mixed/unknown kinds and unsafe rollback deny; initially fails because schema rejects kind.
- Public-boundary startup tests cover fixed bind, digest before import, missing/wrong input, alternate connection and optional port denial, exact same-target no-DDL handoff and disabled rollback HTTP.
- Native synthetic actual HTTP, restricted SQL denial, lock loss with exact workload/role/session readback, replacement race and019 history/correlated audit retention.
- Run focused tests, formatting and npm run check. Record red/green evidence in PR.

## Delivery

- Issue, new numbered branch, plan, failing tests, minimal implementation, checks, signed/disclosed commit and reviewable PR.
- Risk: embedded trusted factory custody and grant matrices require separate review; no arbitrary factory can be made safe by a shape check. Existing generated-role fences cover only that credential.
- Open operational decisions: actual target, owner-approved factory/resolvers/secret delivery, role grants, ingress/TLS, registry/health/liability/settlement authority, exact release and rollback acceptance.
