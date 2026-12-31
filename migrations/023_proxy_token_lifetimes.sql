-- Migration 023: explicit never-expires proxy credentials and decision lifetime mode.
-- Historical rows remain finite (never_expires false, lifetime_mode null).
ALTER TABLE proxy_credentials ALTER COLUMN expires_at_ms DROP NOT NULL;
ALTER TABLE proxy_credentials ADD COLUMN never_expires boolean NOT NULL DEFAULT false;
ALTER TABLE proxy_credentials ADD CONSTRAINT proxy_credentials_never_expires CHECK (never_expires = (expires_at_ms IS NULL));

ALTER TABLE token_management_decisions ADD COLUMN lifetime_mode text;
ALTER TABLE token_management_decisions ADD CONSTRAINT token_management_decisions_lifetime_mode CHECK (lifetime_mode IS NULL OR lifetime_mode IN ('finite', 'never'));

-- Least-privilege column grants for deployment (no PUBLIC grant is added):
--   token writer: on proxy_credentials INSERT(credential_id, principal_id, token_digest,
--     created_at_ms, expires_at_ms, never_expires), SELECT(credential_id, principal_id,
--     revoked_at_ms) and UPDATE(revoked_at_ms); on proxy_credential_events INSERT(credential_id,
--     principal_id, actor_id, request_id, action, occurred_at_ms), SELECT(event_id) and USAGE
--     on its identity sequence; on token_management_decisions INSERT(occurred_at_ms, operation,
--     outcome, request_id, actor_id, target_principal_id, credential_id, lifetime_mode,
--     policy_versions), SELECT(event_id) and USAGE on its identity sequence. The writer does
--     not need SELECT(token_digest).
--   verifier reader: SELECT(credential_id, principal_id, token_digest, expires_at_ms,
--     never_expires, revoked_at_ms) on proxy_credentials.
--   metadata/list readers: SELECT(credential_id, principal_id, created_at_ms,
--     expires_at_ms, never_expires, revoked_at_ms) on proxy_credentials.
-- Previously issued rows keep expires_at_ms non-null and never_expires=false; the coupled
-- check forbids an omitted expiry from implying permanence.
