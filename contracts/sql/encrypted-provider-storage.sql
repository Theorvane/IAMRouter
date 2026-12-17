-- Optional offline storage contract. Not registered in runtime migrations.
CREATE TABLE provider_credential_envelopes (
  credential_ref text PRIMARY KEY CHECK (length(credential_ref) BETWEEN 1 AND 256),
  envelope jsonb NOT NULL CHECK (jsonb_typeof(envelope) = 'object')
);
REVOKE ALL ON provider_credential_envelopes FROM PUBLIC;
