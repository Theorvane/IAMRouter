export type OfflineOperation = 'deploy' | 'migrate' | 'rollback';
export type OfflineOperationPhase = 'starting' | 'running' | 'fencing' | 'blocked' | 'idle';

export interface OfflineOperationPorts {
  readonly claim: () => Promise<{
    readonly record: (phase: OfflineOperationPhase) => Promise<void>;
    readonly release: () => Promise<void>;
  }>;
  readonly acquire: (onLoss: () => void) => Promise<{
    readonly assertHeld: () => Promise<void>;
    readonly close: () => Promise<void>;
  }>;
  readonly prepare: () => Promise<void>;
  readonly start: (operation: OfflineOperation) => Promise<{ readonly wait: () => Promise<void> }>;
  readonly publish: () => Promise<void>;
  readonly withdraw: () => void;
  readonly fenceWorkload: () => Promise<void>;
  readonly fenceDatabase: () => Promise<void>;
}

export async function superviseOfflineOperation(
  operation: OfflineOperation,
  ports: OfflineOperationPorts,
): Promise<void> {
  let claim: Awaited<ReturnType<OfflineOperationPorts['claim']>> | undefined;
  let lease: Awaited<ReturnType<OfflineOperationPorts['acquire']>> | undefined;
  let failed = false;
  let lost = false;
  let notifyLoss!: () => void;
  const loss = new Promise<void>((resolve) => {
    notifyLoss = resolve;
  });
  const onLoss = () => {
    lost = true;
    // Synchronous: no storage/network wait before removing ingress and live sockets.
    ports.withdraw();
    notifyLoss();
  };
  const requireOwnership = async () => {
    if (lost || !lease) throw new Error();
    await lease.assertHeld();
    if (lost) throw new Error();
  };
  try {
    claim = await ports.claim();
    await claim.record('starting');
    lease = await ports.acquire(onLoss);
    await requireOwnership();
    await ports.prepare();
    await requireOwnership();
    const workload = await ports.start(operation);
    await requireOwnership();
    await claim.record('running');
    await requireOwnership();
    if (operation !== 'migrate') {
      await ports.publish();
      // publish must not expose ingress after an asynchronous ownership loss.
      if (lost) ports.withdraw();
      await requireOwnership();
    }
    await Promise.race([workload.wait(), loss]);
    if (lost) throw new Error();
  } catch {
    failed = true;
  } finally {
    // A denied entrant must never withdraw or fence the actual owner's workload.
    if (claim) {
      ports.withdraw();
      let fenced = true;
      // The durable gate already exists. A stalled journal must not postpone
      // stopping a serving workload; its result is still required before release.
      const recorded = claim.record('fencing').then(
        () => true,
        () => false,
      );
      // Always attempt both independent boundaries, even when one fails.
      for (const fence of [ports.fenceWorkload, ports.fenceDatabase]) {
        try {
          await fence();
        } catch {
          fenced = false;
        }
      }
      if (!(await recorded)) fenced = false;
      try {
        await lease?.close();
      } catch {
        fenced = false;
      }
      if (fenced) {
        try {
          await claim.record('idle');
          await claim.release();
        } catch {
          fenced = false;
        }
      }
      if (!fenced) {
        failed = true;
        try {
          await claim.record('blocked');
        } catch {
          /* Exclusive gate remains held. */
        }
      }
    }
  }
  if (failed) throw new Error('Offline operation unavailable');
}
