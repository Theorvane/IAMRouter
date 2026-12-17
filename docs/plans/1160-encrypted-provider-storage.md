# Opt-in encrypted provider credential storage

## Issue and problem

- Issue: #1160. No provider envelope store exists; existing resolvers are deployment ports.
- Owner a0ea1dba explicitly approved a narrow exception to reference-only database storage.

## Scope and expected behavior

- Offline storage adapter and optional SQL schema only; dummy credentials in tests.
- AES-256-GCM envelope encryption with independent random data keys, versioned metadata and authenticated credential/key identifiers.
- Wrapping keys arrive through a trusted bootstrap port, never PostgreSQL.
- No inference wiring, public endpoint, broker changes, deployment or management item 1490 changes.

## Design

- Encrypt before SQL; decrypt only through an explicit storage port. All failures use fixed diagnostics.
- Gateway decryption authority increases the trusted boundary: process compromise defeats in-process controls.
- Keep the existing reference-only production resolver until independent request authorization is decided.
- Request capabilities must bind exact request and destination and consume synchronously before the first await. Existing Ed25519 issuer signatures in draft #1159 could preserve separate issuance without a service, but trusted issuer custody and canonical binding remain unresolved; do not import that draft or activate inference.
- Production protected wrapping-key delivery is unconfirmed. Synthetic systemd custody evidence (1454/1452) is not production approval.
- Contract: contracts/encrypted-provider-storage.md. Product, architecture and acceptance documents describe the opt-in exception.

## TDD plan

- Independent review item 1494 identified uncleared decipher update/final buffers and stripped leading U+FEFF. Add public round-trip BOM regressions and instrument actual crypto result buffers for successful reads and both layers' rejected authentication before fixing. Clear intermediate buffers in finally; retain fatal decoding with ignoreBOM to preserve credential bytes.

- First run the new public adapter test before implementation: expected missing-module failure.
- Cover randomized ciphertext, round trip, row substitution, tampering, missing/wrong wrapping key, SQL failure sanitization and dummy SQL install/rollback.
- Run focused tests and npm run check; record exact evidence in the PR.

## Delivery

- Add tests, implement the isolated store, document trust boundaries, run checks and request independent review.
- Rollback removes only the unused optional table; never drop populated production data or replay inference.
- Keep inference disabled pending owner decision and wrapping-key custody approval. No production security equivalence is claimed.
