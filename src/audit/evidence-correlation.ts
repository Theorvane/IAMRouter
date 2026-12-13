import { z } from 'zod';

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
/** Protected metadata only; never part of public health readback or policy_versions. */
export const evidenceCorrelationSchema = z.strictObject({
  kind: z.literal('synthetic-envelope-sha256-v1'),
  envelopeSha256: sha256,
  bindingSha256: sha256,
  signerSha256: sha256,
});
export type EvidenceCorrelation = Readonly<z.infer<typeof evidenceCorrelationSchema>>;
