import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  parseOfflineSupervisorConfig,
  runDockerOfflineOperation,
} from '../src/gateway/docker-offline-supervision.ts';
import { requirePrivatePath } from '../src/gateway/offline-supervision-state.ts';

try {
  const [operation, path, ...extra] = process.argv.slice(2);
  if (
    !['deploy', 'migrate', 'rollback'].includes(operation ?? '') ||
    !path ||
    !isAbsolute(path) ||
    extra.length
  )
    throw new Error();
  await requirePrivatePath(path, false);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  let config: unknown;
  try {
    config = JSON.parse(await file.readFile('utf8'));
  } finally {
    await file.close();
  }
  if (operation !== 'deploy' && operation !== 'migrate' && operation !== 'rollback')
    throw new Error();
  await runDockerOfflineOperation(parseOfflineSupervisorConfig(config), operation);
} catch {
  process.stderr.write('Offline operation unavailable\n');
  process.exitCode = 1;
}
