-- Optional offline storage contract for shared self-service model modality metadata.
-- Deliberately not registered in runtime migrations so rollback to 9bb292d9 keeps
-- the 21-migration history digest intact. Runtime and console probe via to_regclass
-- and fall back to deterministic classification when this table is absent.
-- Stores only closed-set sanitized modality metadata, never raw upstream strings or credentials.
CREATE TABLE IF NOT EXISTS self_service_model_metadata (
  account_id text NOT NULL CHECK (length(account_id) BETWEEN 1 AND 256),
  upstream_model_id text NOT NULL CHECK (length(upstream_model_id) BETWEEN 1 AND 256),
  primary_modality text NOT NULL CHECK (
    primary_modality IN (
      'chat', 'image', 'video', 'audio', 'embeddings', 'rerank', 'moderation', 'unknown'
    )
  ),
  sub_modality text CHECK (
    sub_modality IS NULL OR sub_modality IN ('speech', 'transcription', 'decision')
  ),
  input_modalities jsonb CHECK (
    input_modalities IS NULL OR (
      jsonb_typeof(input_modalities) = 'array'
      AND jsonb_array_length(input_modalities) <= 16
      AND input_modalities <@ '["text","image","video","audio","speech","transcription","embeddings","rerank","decisions","moderation","file"]'::jsonb
    )
  ),
  output_modalities jsonb CHECK (
    output_modalities IS NULL OR (
      jsonb_typeof(output_modalities) = 'array'
      AND jsonb_array_length(output_modalities) <= 16
      AND output_modalities <@ '["text","image","video","audio","speech","transcription","embeddings","rerank","decisions","moderation","file"]'::jsonb
    )
  ),
  supported_endpoints jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(supported_endpoints) = 'array'
    AND jsonb_array_length(supported_endpoints) <= 8
    AND supported_endpoints <@ '["/v1/chat/completions"]'::jsonb
  ),
  classification_source text NOT NULL CHECK (
    classification_source IN ('provider', 'heuristic', 'unknown')
  ),
  observed_at_ms bigint NOT NULL CHECK (observed_at_ms >= 0),
  PRIMARY KEY (account_id, upstream_model_id)
);

REVOKE ALL ON self_service_model_metadata FROM PUBLIC;

-- When installing on an existing deployment where grant scripts already ran, apply:
--   GRANT SELECT ON self_service_model_metadata
--     TO iamrouter_self_service_runtime, iamrouter_self_service_reader;
--   GRANT SELECT, INSERT, UPDATE, DELETE ON self_service_model_metadata
--     TO iamrouter_self_service_management;
-- For LXC 125 inference deployments, also apply:
--   GRANT SELECT ON self_service_model_metadata TO iamrouter_lxc125_inference;
