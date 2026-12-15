import type { Server } from 'node:http';

export function listenCustodiedManagement(
  server: Server,
  port: number,
  allowed: () => boolean,
): Promise<void> {
  return Promise.resolve().then(() => {
    if (!allowed()) throw new Error('Custodied management unavailable');
    return new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  });
}

export async function closeCustodiedManagementResources(resources: {
  readonly server: Server | undefined;
  readonly listening: Promise<void> | undefined;
  readonly closeReader: () => Promise<void>;
  readonly closeCustody: () => Promise<void>;
}): Promise<void> {
  // Listen is assigned before its deferred start, so cleanup fences even an abort
  // inside listen. Failed/cancelled starts still need the connection cleanup.
  await resources.listening?.catch(() => {});
  if (resources.server?.listening) {
    resources.server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      resources.server?.close((error) => (error ? reject(error) : resolve())),
    );
  }
  // No HTTP authority remains. Always attempt custody release, including when
  // reader shutdown fails; the supported executable treats failure as terminal.
  try {
    await resources.closeReader();
  } finally {
    await resources.closeCustody();
  }
}
