# 0013: Permit isolated opt-in provider envelope storage

## Status

Accepted for offline storage by owner a0ea1dba; inference activation is deferred.

## Context

The reference-only secret-manager policy required separate custody. The owner requested reuse of PostgreSQL without a broker or new infrastructure and explicitly approved this narrow exception after the conflict was escalated.

## Decision

Permit authenticated versioned envelope ciphertext in an isolated optional PostgreSQL table. Keep wrapping keys outside the database through a trusted bootstrap port. Do not compose the adapter into inference or register its SQL in runtime migrations.

## Consequences

Database ciphertext protection trades away separate secret-service enforcement if the gateway eventually receives wrapping-key authority. Gateway compromise then defeats local authorization. Production key delivery and an owner decision on the independent authorization boundary remain required; existing synthetic custody evidence does not establish either. Separate issuer signatures may preserve independent issuance without another service, but runtime binding and consumption remain undecided. Existing broker draft work stays separate.
