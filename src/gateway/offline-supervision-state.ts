import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { OfflineOperation, OfflineOperationPhase } from './offline-supervision.ts';

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function requirePrivatePath(path: string, directory: boolean): Promise<void> {
  const stat = await lstat(path);
  if (
    stat.isSymbolicLink() ||
    stat.isDirectory() !== directory ||
    (!directory && !stat.isFile()) ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0
  )
    throw new Error('Offline operation unavailable');
}

export async function claimOfflineTarget(
  directory: string,
  operation: OfflineOperation,
  binding?: {
    readonly systemIdentifier: string;
    readonly databaseOid: number;
    readonly imageId: string;
    readonly bundleDigest: string;
    readonly network: string;
    readonly workloadKind?: 'management' | 'owned-chat';
    readonly factorySha256?: string;
    readonly feature?: 'enabled' | 'disabled';
  },
) {
  await requirePrivatePath(directory, true);
  await mkdir(join(directory, 'active'), { mode: 0o700 });
  await syncDirectory(directory);
  const journal = join(directory, 'operation.json');
  try {
    const previous: unknown = JSON.parse(await readFile(journal, 'utf8'));
    if (
      !previous ||
      typeof previous !== 'object' ||
      !('version' in previous) ||
      previous.version !== 1 ||
      !('operation' in previous) ||
      !['deploy', 'migrate', 'rollback'].includes(String(previous.operation)) ||
      !('supervisorPid' in previous) ||
      typeof previous.supervisorPid !== 'number' ||
      !Number.isSafeInteger(previous.supervisorPid) ||
      previous.supervisorPid <= 0 ||
      !('phase' in previous) ||
      previous.phase !== 'idle' ||
      !('identity' in previous) ||
      typeof previous.identity !== 'string' ||
      !/^[a-f0-9]{32}$/u.test(previous.identity)
    )
      throw new Error();
    if (
      binding !== undefined &&
      (!('binding' in previous) ||
        !previous.binding ||
        typeof previous.binding !== 'object' ||
        !('systemIdentifier' in previous.binding) ||
        previous.binding.systemIdentifier !== binding.systemIdentifier ||
        !('databaseOid' in previous.binding) ||
        previous.binding.databaseOid !== binding.databaseOid)
    )
      throw new Error();
  } catch {
    // Absence cannot distinguish first enrollment from lost state over a live workload.
    throw new Error('Offline operation unavailable');
  }
  const identity = randomUUID().replaceAll('-', '');
  let phase: OfflineOperationPhase = 'starting';
  return {
    identity,
    record: async (next: OfflineOperationPhase) => {
      const temporary = join(directory, `${identity}.tmp`);
      const handle = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        await handle.writeFile(
          JSON.stringify({
            version: 1,
            identity,
            supervisorPid: process.pid,
            operation,
            phase: next,
            ...(binding === undefined ? {} : { binding }),
          }),
        );
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, journal);
      await syncDirectory(directory);
      phase = next;
    },
    release: async () => {
      if (phase !== 'idle') throw new Error('Offline operation unavailable');
      await rmdir(join(directory, 'active'));
      await syncDirectory(directory);
    },
  };
}
