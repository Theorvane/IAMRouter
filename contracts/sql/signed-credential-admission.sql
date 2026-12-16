-- Optional staged contract, not a registered runtime migration or installation command.
-- Trusted deployment owns schema/search_path/ACL and must prohibit nonce refunds.
CREATE TABLE signed_request_nonces (
  issuer text NOT NULL,
  nonce text NOT NULL,
  binding_digest text NOT NULL CHECK (binding_digest ~ '^[a-f0-9]{64}$'),
  expires_at_seconds bigint NOT NULL CHECK (expires_at_seconds >= 0),
  PRIMARY KEY (issuer, nonce)
);
REVOKE ALL ON signed_request_nonces FROM PUBLIC;
