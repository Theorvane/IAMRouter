import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  type ApprovedConfigurationRegistry,
  discoverApprovedConfigurationRegistry,
} from '../configuration/owned-configuration.ts';

const maxRegistryBytes = 512 * 1024;
const unavailable = () => new Error('Approved routing registry unavailable');

/** Reads an operator-owned private approved-registry JSON file with strict symlink and mode guards. */
export async function loadProtectedApprovedRegistryFile(
  filePath: string,
): Promise<ApprovedConfigurationRegistry> {
  try {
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
        stat.size > maxRegistryBytes
      ) {
        throw unavailable();
      }
      const bytes = Buffer.alloc(stat.size + 1);
      try {
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== stat.size || bytesRead > maxRegistryBytes) throw unavailable();
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
        const parsed: unknown = JSON.parse(text);
        return discoverApprovedConfigurationRegistry(parsed);
      } finally {
        bytes.fill(0);
      }
    } finally {
      await handle.close();
    }
  } catch {
    throw unavailable();
  }
}
