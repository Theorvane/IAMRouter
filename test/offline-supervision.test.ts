import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type OfflineOperationPorts,
  superviseOfflineOperation,
} from '../src/gateway/offline-supervision.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture() {
  const events: string[] = [];
  const loss = deferred<void>();
  const exit = deferred<void>();
  const ready = deferred<void>();
  let claimed = false;
  let blocked = false;
  let cleanup = true;
  const ports: OfflineOperationPorts = {
    claim: async () => {
      if (claimed || blocked) throw new Error('busy');
      claimed = true;
      events.push('claim');
      return {
        record: async (phase) => {
          events.push(phase);
          if (phase === 'blocked') blocked = true;
        },
        release: async () => {
          claimed = false;
          events.push('release');
        },
      };
    },
    acquire: async (onLoss) => {
      events.push('acquire');
      void loss.promise.then(onLoss);
      return {
        assertHeld: async () => {
          events.push('held');
        },
        close: async () => {
          events.push('close');
        },
      };
    },
    prepare: async () => {
      events.push('prepare');
    },
    start: async (operation) => {
      events.push(`start:${operation}`);
      return { wait: () => exit.promise };
    },
    publish: async () => {
      events.push('ready');
      ready.resolve();
    },
    withdraw: () => {
      events.push('withdraw');
    },
    fenceWorkload: async () => {
      events.push('fence-workload');
      if (!cleanup) throw new Error('unknown');
    },
    fenceDatabase: async () => {
      events.push('fence-database');
      if (!cleanup) throw new Error('unknown');
    },
  };
  return {
    ports,
    events,
    loss,
    exit,
    ready,
    failCleanup: () => {
      cleanup = false;
    },
  };
}

test('lock loss while serving withdraws readiness before exact workload and DB fencing', async () => {
  const f = fixture();
  const running = superviseOfflineOperation('deploy', f.ports);
  await f.ready.promise;
  f.loss.resolve();
  await assert.rejects(running, /Offline operation unavailable/);
  assert.ok(f.events.indexOf('withdraw') < f.events.indexOf('fence-workload'));
  assert.ok(f.events.indexOf('fence-database') < f.events.indexOf('release'));
  assert.ok(f.events.includes('idle'));
});

test('unconfirmed workload or DB cleanup leaves target blocked and replacement denied', async () => {
  const f = fixture();
  const running = superviseOfflineOperation('deploy', f.ports);
  await f.ready.promise;
  f.failCleanup();
  f.loss.resolve();
  await assert.rejects(running);
  assert.ok(f.events.includes('blocked'));
  assert.ok(
    f.events.includes('fence-database'),
    'DB fencing still attempted when workload stop fails',
  );
  assert.ok(!f.events.includes('release'));
  await assert.rejects(superviseOfflineOperation('rollback', f.ports));
  assert.equal(f.events.filter((event) => event.startsWith('start:')).length, 1);
});

test('replacement racing lock loss cannot start until old cleanup is confirmed', async () => {
  const f = fixture();
  const running = superviseOfflineOperation('deploy', f.ports);
  await f.ready.promise;
  await assert.rejects(superviseOfflineOperation('migrate', f.ports));
  f.loss.resolve();
  await assert.rejects(superviseOfflineOperation('rollback', f.ports));
  await assert.rejects(running);
  assert.equal(f.events.filter((event) => event.startsWith('start:')).length, 1);
});

test('explicit 019 rollback and migration use the same lifecycle and release only after fencing', async () => {
  for (const operation of ['rollback', 'migrate'] as const) {
    const f = fixture();
    const running = superviseOfflineOperation(operation, f.ports);
    if (operation === 'rollback') await f.ready.promise;
    else
      while (!f.events.includes('start:migrate'))
        await new Promise<void>((done) => setImmediate(done));
    f.exit.resolve();
    await running;
    assert.ok(f.events.includes(`start:${operation}`));
    assert.ok(f.events.indexOf('fence-workload') < f.events.indexOf('release'));
    assert.equal(f.events.includes('ready'), operation !== 'migrate');
  }
});

test('loss during preparation never starts or publishes a late workload', async () => {
  const f = fixture();
  const prepared = deferred<void>();
  const resume = deferred<void>();
  const running = superviseOfflineOperation('deploy', {
    ...f.ports,
    prepare: async () => {
      prepared.resolve();
      await resume.promise;
    },
  });
  await prepared.promise;
  f.loss.resolve();
  await new Promise<void>((done) => setImmediate(done));
  resume.resolve();
  await assert.rejects(running);
  assert.ok(!f.events.includes('start:deploy'));
  assert.ok(!f.events.includes('ready'));
});

test('stalled fencing journal cannot delay shutdown after serving lock loss', async () => {
  const f = fixture();
  const journalWrite = deferred<void>();
  const running = superviseOfflineOperation('deploy', {
    ...f.ports,
    claim: async () => {
      const claim = await f.ports.claim();
      return {
        ...claim,
        record: async (phase) => {
          if (phase === 'fencing') await journalWrite.promise;
          await claim.record(phase);
        },
      };
    },
  });
  await f.ready.promise;
  f.loss.resolve();
  await new Promise<void>((done) => setImmediate(done));
  const shutdownStarted = f.events.includes('fence-workload');
  journalWrite.resolve();
  await assert.rejects(running);
  assert.equal(shutdownStarted, true);
});

for (const phase of ['running-journal', 'publish'] as const) {
  test(`loss fences workload and DB while ${phase} is stalled`, { timeout: 2000 }, async () => {
    const f = fixture();
    const entered = deferred<void>();
    const resume = deferred<void>();
    const running = superviseOfflineOperation('deploy', {
      ...f.ports,
      claim: async () => {
        const claim = await f.ports.claim();
        return {
          ...claim,
          record: async (next) => {
            if (phase === 'running-journal' && next === 'running') {
              entered.resolve();
              await resume.promise;
            }
            await claim.record(next);
          },
        };
      },
      publish: async () => {
        entered.resolve();
        await resume.promise;
        await f.ports.publish();
      },
    });
    await entered.promise;
    f.loss.resolve();
    await new Promise<void>((done) => setImmediate(done));
    const stopped = f.events.includes('fence-workload');
    const connectionsFenced = f.events.includes('fence-database');
    assert.ok(!f.events.includes('release'));
    assert.ok(
      !f.events.includes('fencing'),
      'journal writes remain serialized behind the stalled phase',
    );
    resume.resolve();
    await assert.rejects(running);
    assert.equal(stopped, true);
    assert.equal(connectionsFenced, true);
  });
}

test('uncertain workload cleanup cannot postpone independent database fencing', {
  timeout: 2000,
}, async () => {
  const f = fixture();
  const stopping = deferred<void>();
  const resume = deferred<void>();
  const running = superviseOfflineOperation('deploy', {
    ...f.ports,
    fenceWorkload: async () => {
      stopping.resolve();
      await resume.promise;
      await f.ports.fenceWorkload();
    },
  });
  await f.ready.promise;
  f.exit.resolve();
  await stopping.promise;
  await new Promise<void>((done) => setImmediate(done));
  const databaseStarted = f.events.includes('fence-database');
  assert.ok(!f.events.includes('release'));
  resume.resolve();
  await running;
  assert.equal(databaseStarted, true);
});
