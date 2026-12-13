import { createHash } from 'node:crypto';
import {
  type MigrationConnection,
  type MigrationSource,
  validatePostgresMigrationHistory,
} from '../storage/postgres-migrations.ts';

export function migrationBundleDigest(sources: readonly MigrationSource[]): string {
  return createHash('sha256')
    .update(
      JSON.stringify(
        sources.map(({ version, sql, historicalSql }) => ({
          version,
          sql,
          ...(historicalSql === undefined ? {} : { historicalSql }),
        })),
      ),
    )
    .digest('hex');
}

export async function launchOfflinePrivateManagement<
  C extends MigrationConnection & { readonly close: () => Promise<void> },
>(options: {
  readonly expectedBundleDigest: string;
  readonly loadSources: () => Promise<readonly MigrationSource[]>;
  readonly openConnection: () => Promise<C>;
  readonly start: (connection: C) => Promise<void>;
}): Promise<void> {
  try {
    if (!/^[a-f0-9]{64}$/u.test(options.expectedBundleDigest)) throw new Error();
    const sources = await options.loadSources();
    if (migrationBundleDigest(sources) !== options.expectedBundleDigest) throw new Error();
    const connection = await options.openConnection();
    try {
      await validatePostgresMigrationHistory(connection, sources);
      await options.start(connection);
    } finally {
      await connection.close();
    }
  } catch {
    throw new Error('Offline launch unavailable');
  }
}

export async function runPinnedOfflineImage(
  options: {
    readonly imageId: string;
    readonly bundleDigest: string;
    readonly network: string;
    readonly envFile: string;
  },
  run: (args: readonly string[]) => Promise<{ readonly code: number; readonly stdout: string }>,
): Promise<void> {
  try {
    if (
      !/^sha256:[a-f0-9]{64}$/u.test(options.imageId) ||
      !/^[a-f0-9]{64}$/u.test(options.bundleDigest) ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(options.network) ||
      options.network === 'host' ||
      options.network === 'bridge' ||
      !options.envFile.startsWith('/')
    )
      throw new Error();
    const inspected = await run(['image', 'inspect', '--format', '{{.Id}}', options.imageId]);
    if (inspected.code !== 0 || inspected.stdout.trim() !== options.imageId) throw new Error();
    const launched = await run([
      'run',
      '--rm',
      '--pull=never',
      '--read-only',
      '--network',
      options.network,
      '--env-file',
      options.envFile,
      '--env',
      `OPENGRANTER_OFFLINE_BUNDLE_SHA256=${options.bundleDigest}`,
      '--entrypoint',
      'node',
      options.imageId,
      '--experimental-strip-types',
      'scripts/start-offline-private-management.ts',
    ]);
    if (launched.code !== 0) throw new Error();
  } catch {
    throw new Error('Offline launch unavailable');
  }
}
