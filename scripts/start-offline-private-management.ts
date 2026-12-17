import { isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readEnvAlias } from '../src/gateway/env-alias.ts';
import { launchOfflinePrivateManagement } from '../src/gateway/offline-private-launch.ts';
import { validBuiltinManagementPorts } from '../src/gateway/private-management-service.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { prepareOfflineManagementPorts } from './offline-management-bootstrap.ts';

try {
  const modulePath = readEnvAlias(process.env, 'MANAGEMENT_BOOTSTRAP_MODULE');
  if (
    !modulePath ||
    !isAbsolute(modulePath) ||
    (readEnvAlias(process.env, 'MANAGEMENT_AUTH_MODE') ?? 'builtin') !== 'builtin'
  )
    throw new Error();
  const module: unknown = await import(pathToFileURL(modulePath).href);
  if (
    !module ||
    typeof module !== 'object' ||
    !('createBuiltinManagementPorts' in module) ||
    typeof module.createBuiltinManagementPorts !== 'function'
  )
    throw new Error();
  const ports: unknown = await module.createBuiltinManagementPorts();
  if (!validBuiltinManagementPorts(ports)) throw new Error();
  await launchOfflinePrivateManagement({
    expectedBundleDigest: readEnvAlias(process.env, 'OFFLINE_BUNDLE_SHA256') ?? '',
    loadSources: loadPostgresMigrationSources,
    openConnection: async () => ports.openConnection(),
    start: async (connection) => {
      prepareOfflineManagementPorts({ ...ports, openConnection: () => connection });
      process.env.IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE = fileURLToPath(
        new URL('./offline-management-bootstrap.ts', import.meta.url),
      );
      await import('./start-private-management.ts');
    },
  });
} catch {
  process.stderr.write('Offline launch unavailable\n');
  process.exitCode = 1;
}
