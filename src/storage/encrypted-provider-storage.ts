import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

interface SqlPort {
  query(sql: string, params: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
}

const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9._:/-]+$/);
const sealed = z
  .object({
    nonce: z.string().regex(/^[0-9a-f]{24}$/),
    tag: z.string().regex(/^[0-9a-f]{32}$/),
    ciphertext: z
      .string()
      .min(2)
      .max(32768)
      .regex(/^(?:[0-9a-f]{2})+$/),
  })
  .strict();
const envelopeSchema = z
  .object({
    version: z.literal(1),
    algorithm: z.literal('AES-256-GCM'),
    keyId: identifier,
    wrappedKey: sealed,
    payload: sealed,
  })
  .strict();
type Sealed = z.infer<typeof sealed>;

function seal(key: Buffer, value: Buffer, aad: Buffer): Sealed {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return {
    nonce: nonce.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    ciphertext: ciphertext.toString('hex'),
  };
}

function open(key: Buffer, value: Sealed, aad: Buffer): Buffer {
  let updated: Buffer | undefined;
  let finalized: Buffer | undefined;
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.nonce, 'hex'));
    cipher.setAAD(aad);
    cipher.setAuthTag(Buffer.from(value.tag, 'hex'));
    updated = cipher.update(Buffer.from(value.ciphertext, 'hex'));
    finalized = cipher.final();
    return Buffer.concat([updated, finalized]);
  } finally {
    updated?.fill(0);
    finalized?.fill(0);
  }
}

/** Isolated storage capability. Never composed into inference without separate approval. */
export function createEncryptedProviderStore(
  client: SqlPort,
  resolveWrappingKey: (keyId: string) => Promise<Uint8Array | undefined>,
) {
  async function wrappingKey(keyId: string): Promise<Buffer> {
    const supplied = await resolveWrappingKey(keyId);
    if (!(supplied instanceof Uint8Array) || supplied.length !== 32) throw new Error();
    return Buffer.from(supplied);
  }
  function context(reference: string, keyId: string, purpose: string): Buffer {
    return Buffer.from(
      JSON.stringify(['provider-envelope', 1, 'AES-256-GCM', reference, keyId, purpose]),
    );
  }
  return {
    async put(reference: string, keyId: string, secret: string): Promise<void> {
      let wrapping: Buffer | undefined;
      let dataKey: Buffer | undefined;
      let plaintext: Buffer | undefined;
      try {
        identifier.parse(reference);
        identifier.parse(keyId);
        if (typeof secret !== 'string' || !secret.length || Buffer.byteLength(secret) > 16384)
          throw new Error();
        wrapping = await wrappingKey(keyId);
        dataKey = randomBytes(32);
        plaintext = Buffer.from(secret);
        const envelope = {
          version: 1,
          algorithm: 'AES-256-GCM',
          keyId,
          wrappedKey: seal(wrapping, dataKey, context(reference, keyId, 'wrap')),
          payload: seal(dataKey, plaintext, context(reference, keyId, 'payload')),
        };
        await client.query(
          'INSERT INTO provider_credential_envelopes (credential_ref, envelope) VALUES ($1, $2::jsonb) ON CONFLICT (credential_ref) DO UPDATE SET envelope = EXCLUDED.envelope',
          [reference, JSON.stringify(envelope)],
        );
      } catch {
        throw new Error('Provider credential unavailable');
      } finally {
        wrapping?.fill(0);
        dataKey?.fill(0);
        plaintext?.fill(0);
      }
    },
    async read(reference: string): Promise<string | undefined> {
      let wrapping: Buffer | undefined;
      let dataKey: Buffer | undefined;
      let plaintext: Buffer | undefined;
      try {
        identifier.parse(reference);
        const result = await client.query(
          'SELECT credential_ref, envelope FROM provider_credential_envelopes WHERE credential_ref = $1',
          [reference],
        );
        if (!result.rows.length) return undefined;
        if (result.rows.length !== 1) throw new Error();
        const row = z
          .object({ credential_ref: z.literal(reference), envelope: envelopeSchema })
          .strict()
          .parse(result.rows[0]);
        const envelope = row.envelope;
        wrapping = await wrappingKey(envelope.keyId);
        dataKey = open(wrapping, envelope.wrappedKey, context(reference, envelope.keyId, 'wrap'));
        if (dataKey.length !== 32) throw new Error();
        plaintext = open(dataKey, envelope.payload, context(reference, envelope.keyId, 'payload'));
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plaintext);
      } catch {
        throw new Error('Provider credential unavailable');
      } finally {
        wrapping?.fill(0);
        dataKey?.fill(0);
        plaintext?.fill(0);
      }
    },
  };
}
