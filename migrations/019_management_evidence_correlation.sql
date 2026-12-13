-- Optional protected metadata. Existing rows and old INSERT column lists remain valid.
ALTER TABLE management_auth_audit ADD COLUMN evidence_correlation jsonb
  CHECK (evidence_correlation IS NULL OR (
    jsonb_typeof(evidence_correlation) = 'object'
    AND evidence_correlation ?& ARRAY['kind','envelopeSha256','bindingSha256','signerSha256']
    AND evidence_correlation - ARRAY['kind','envelopeSha256','bindingSha256','signerSha256'] = '{}'::jsonb
    AND evidence_correlation->>'kind' = 'synthetic-envelope-sha256-v1'
    AND jsonb_typeof(evidence_correlation->'envelopeSha256') = 'string'
    AND jsonb_typeof(evidence_correlation->'bindingSha256') = 'string'
    AND jsonb_typeof(evidence_correlation->'signerSha256') = 'string'
    AND evidence_correlation->>'envelopeSha256' ~ '^[a-f0-9]{64}$'
    AND evidence_correlation->>'bindingSha256' ~ '^[a-f0-9]{64}$'
    AND evidence_correlation->>'signerSha256' ~ '^[a-f0-9]{64}$'
    AND NOT evidence_correlation @> '{"kind":null}'::jsonb
    AND NOT evidence_correlation @> '{"envelopeSha256":null}'::jsonb
    AND NOT evidence_correlation @> '{"bindingSha256":null}'::jsonb
    AND NOT evidence_correlation @> '{"signerSha256":null}'::jsonb
  ));
