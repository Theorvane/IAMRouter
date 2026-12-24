# Separate self-service execution from attested enterprise routes

For #1211 / THE-224 the owner authorized a new, explicit DB-registered model path whose provider account keys stay encrypted in PostgreSQL. Administrator-configured runtime bounds replace deployment-only destination provisioning for this path; existing principal limit policies and reservations still apply when configured. Missing provider billing or settlement is recorded as unverified liability and does not withhold a successful assistant response. It must never be represented as verified zero cost.

Separate registered-model and router-model records prevent existing static or ADR 0015 source-bound routes from silently losing their stricter approval, independent health, reservation or settlement guarantees. Alias collisions fail closed. Reusing the owned routing coordinator preserves strategies, IAM-before-selection, fallback and attempt accounting without creating a second routing algorithm. The alternative, generating synthetic independent approval and settlement artifacts from model registration, would misrepresent their authority and keep the deployment-only lock-in hidden.

The management live Playground uses a dedicated session-authenticated, CSRF-protected endpoint and the same inference execution pipeline, rather than exposing or synthesizing provider keys or proxy tokens in browser JavaScript. Slice 2 consumes its sanitized telemetry in both existing management surfaces.

## Update (#1217)

This path also admits OpenRouter, Google AI Studio and Cloudflare Workers AI accounts through their existing adapters. OpenRouter keeps ADR 0004 and ADR 0009: each registered model names one final provider, and model, account and final provider must all be allowed.
