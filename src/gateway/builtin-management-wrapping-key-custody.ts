import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';

const maxCustodyFileBytes = 16 * 1024;
const keyIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);
const hexKey32Schema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/u)
  .refine((value) => !/^0{64}$/u.test(value));
const custodySchema = z
  .strictObject({
    version: z.literal(1),
    activeKeyId: keyIdSchema,
    keys: z.record(keyIdSchema, hexKey32Schema),
  })
  .refine((value) => {
    const entries = Object.keys(value.keys);
    return (
      entries.length >= 1 && entries.length <= 16 && Object.hasOwn(value.keys, value.activeKeyId)
    );
  });

const unavailable = () => new Error('Wrapping key custody unavailable');

export interface WrappingKeyCustodySnapshot {
  readonly activeKeyId: string;
  readonly keyIds: readonly string[];
}

async function readValidatedCustodyRecord(filePath: string) {
  if (
    typeof filePath !== 'string' ||
    filePath.length === 0 ||
    filePath.length > 4096 ||
    filePath.includes('\0') ||
    !isAbsolute(filePath)
  ) {
    throw unavailable();
  }
  const linkStat = await lstat(filePath);
  if (
    linkStat.isSymbolicLink() ||
    !linkStat.isFile() ||
    linkStat.uid !== process.getuid?.() ||
    (linkStat.mode & 0o077) !== 0
  ) {
    throw unavailable();
  }
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      stat.size < 1 ||
      stat.size > maxCustodyFileBytes
    ) {
      throw unavailable();
    }
    const bytes = Buffer.alloc(stat.size + 1);
    try {
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== stat.size || bytesRead > maxCustodyFileBytes) throw unavailable();
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
      return custodySchema.parse(JSON.parse(text));
    } finally {
      bytes.fill(0);
    }
  } finally {
    await handle.close();
  }
}

/** Validates an external owner-only wrapping-key file and returns non-secret key identifiers only. */
export async function readProtectedWrappingKeyCustody(
  filePath: string,
): Promise<WrappingKeyCustodySnapshot> {
  try {
    const parsed = await readValidatedCustodyRecord(filePath);
    return {
      activeKeyId: parsed.activeKeyId,
      keyIds: Object.keys(parsed.keys).sort(),
    };
  } catch {
    throw unavailable();
  }
}

/** On-demand wrapping-key resolver compatible with PR #1161 createEncryptedProviderStore. */
export function createProtectedWrappingKeyResolver(
  filePath: string,
): (keyId: string) => Promise<Uint8Array | undefined> {
  return async (keyId: string): Promise<Uint8Array | undefined> => {
    try {
      if (!keyIdSchema.safeParse(keyId).success) return undefined;
      const parsed = await readValidatedCustodyRecord(filePath);
      if (!Object.hasOwn(parsed.keys, keyId)) return undefined;
      const hex = parsed.keys[keyId];
      if (!hex) return undefined;
      const key = Buffer.from(hex, 'hex');
      if (key.length !== 32 || key.every((byte) => byte === 0)) {
        key.fill(0);
        throw unavailable();
      }
      return key;
    } catch {
      throw unavailable();
    }
  };
}
