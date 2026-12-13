import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { digest } from '../src/routing/synthetic-health-binding.ts';
import {
  createCaptureProducer,
  createScopedReader,
  syntheticSnapshotCorrelation,
} from '../src/routing/synthetic-passive-health.ts';

test('accepted correlation is immutable and cannot be copied or supplied as JSON metadata', async () => {
  const f = fixture();
  const snapshot = await createScopedReader(f.ports).readSnapshot(
    'synthetic-reader',
    destination.id,
  );
  assert.ok(snapshot && typeof snapshot === 'object');
  const correlation = syntheticSnapshotCorrelation(snapshot);
  assert.ok(correlation);
  assert.equal(Object.isFrozen(correlation), true);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(syntheticSnapshotCorrelation(structuredClone(snapshot)), undefined);
  assert.equal(syntheticSnapshotCorrelation({ evidenceCorrelation: correlation }), undefined);
});

const destination = {
  id: 'synthetic-nvidia',
  transportProviderId: 'synthetic-nvidia-transport',
  providerId: 'synthetic-final-provider',
  upstreamModelId: 'synthetic-served-model',
  region: 'synthetic-region',
};
const policy = {
  version: 'synthetic-v1',
  mode: 'passive',
  windowMs: 10000,
  freshnessMs: 5000,
  minimumSamples: 1,
  maxSamples: 10,
  maxFailurePermille: 0,
  pollIntervalMs: 1000,
  timeoutMs: 100,
  backoffBaseMs: 1000,
  backoffMaxMs: 2000,
};
const bindingBytes = JSON.stringify({
  approvalId: 'synthetic-approval',
  approvedBy: 'synthetic-reviewer',
  approvedAt: 90000,
  validUntil: 120000,
  sourceId: 'synthetic-source',
  adapterSha256: 'a'.repeat(64),
  destination,
  policy,
});
const scope = {
  destinationId: destination.id,
  accountRef: 'synthetic-account',
  credentialVersionRef: 'synthetic-secret-version-ref',
  requestedModel: 'synthetic-requested-model',
  servedModel: destination.upstreamModelId,
  finalProvider: destination.providerId,
  region: destination.region,
};
function fixture() {
  let now = 100000,
    reads = 0;
  const keys = generateKeyPairSync('ed25519');
  const audit: unknown[] = [];
  const metadata = {
    scope: { ...scope },
    attestation: {
      kind: 'synthetic-custodian-assertion',
      accountEvidenceRef: 'synthetic-account-inventory',
      servedEvidenceRef: 'synthetic-response-metadata',
      regionEvidenceRef: 'synthetic-deployment-record',
    },
    approvedAt: 90000,
    validUntil: 110000,
    snapshot: {
      sourceId: 'synthetic-source',
      adapterSha256: 'a'.repeat(64),
      bindingSha256: digest(bindingBytes),
      producedAt: 99999,
      observations: [
        {
          id: 'synthetic-observation',
          observedAt: 99999,
          classification: 'upstream-success',
          destination,
          policyVersion: policy.version,
        },
      ],
    },
  };
  const producer = createCaptureProducer({
    syntheticOnly: true,
    privateKey: keys.privateKey,
  });
  let envelope: unknown = producer.capture(metadata);
  const ports = {
    syntheticOnly: true as const,
    publicKey: keys.publicKey,
    scope: { ...scope },
    bindingBytes,
    expectedBindingSha256: digest(bindingBytes),
    now: () => now,
    readTimeoutMs: 25,
    readEnvelope: async (_context?: { signal: AbortSignal; deadline: number }) => {
      reads++;
      return envelope;
    },
    audit: async (event: unknown) => {
      audit.push(event);
      return true;
    },
  };
  return {
    metadata,
    producer,
    ports,
    keys,
    audit,
    get reads() {
      return reads;
    },
    set now(v: number) {
      now = v;
    },
    set envelope(v: unknown) {
      envelope = v;
    },
    read: () => createScopedReader(ports).readHealth('synthetic-reader', destination.id),
  };
}
test('authenticated scoped read reuses collector and redacts metadata', async () => {
  const f = fixture();
  const result = await f.read();
  assert.deepEqual(result, { state: 'healthy' });
  assert.deepEqual(f.audit, [{ action: 'passive-health-read', outcome: 'allowed' }]);
  assert.equal(JSON.stringify(result).includes('account'), false);
  assert.equal('capture' in createScopedReader(f.ports), false);
});

test('source deadline cancels actual transport and withholds late completion', async () => {
  const f = fixture();
  let signal: AbortSignal | undefined;
  let resolve: (value: unknown) => void = () => {};
  f.ports.readEnvelope = async (context) => {
    signal = context?.signal;
    assert.equal(typeof context?.deadline, 'number');
    return new Promise((done) => {
      resolve = done;
    });
  };
  const pending = f.read();
  assert.equal(await pending, undefined);
  assert.equal(signal?.aborted, true);
  resolve(f.envelope);
  assert.deepEqual(f.audit, [{ action: 'passive-health-read', outcome: 'unavailable' }]);
});

test('caller abort propagates to transport and pre-abort avoids source access', async () => {
  const f = fixture();
  const controller = new AbortController();
  let signal: AbortSignal | undefined;
  f.ports.readEnvelope = async (context) => {
    signal = context?.signal;
    controller.abort();
    return new Promise(() => {});
  };
  const reader = createScopedReader(f.ports);
  assert.equal(
    await reader.readHealth('synthetic-reader', destination.id, controller.signal),
    undefined,
  );
  assert.equal(signal?.aborted, true);
  const g = fixture();
  assert.equal(
    await createScopedReader(g.ports).readHealth(
      'synthetic-reader',
      destination.id,
      controller.signal,
    ),
    undefined,
  );
  assert.equal(g.reads, 0);
});

test('each evidence reference requires presence and format, repetitions are permitted', async () => {
  const f = fixture();
  for (const key of ['accountEvidenceRef', 'servedEvidenceRef', 'regionEvidenceRef'] as const) {
    for (const value of ['', 'foreign', null, undefined]) {
      const malformed = {
        ...f.metadata,
        attestation: { ...f.metadata.attestation, [key]: value },
      };
      assert.throws(() => f.producer.capture(malformed));
      const payload = JSON.stringify(malformed);
      f.envelope = {
        payload,
        signature: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
      };
      assert.equal(await f.read(), undefined);
    }
    f.metadata.attestation[key] = 'synthetic-same-record';
  }
  f.envelope = f.producer.capture(f.metadata);
  assert.deepEqual(await f.read(), { state: 'healthy' });
});

test('management snapshot retains original evidence and caps validity at envelope expiry', async () => {
  const f = fixture();
  f.metadata.validUntil = 100001;
  f.envelope = f.producer.capture(f.metadata);
  const snapshot = (await createScopedReader(f.ports).readSnapshot(
    'synthetic-reader',
    destination.id,
  )) as { validUntil: number; evidence: { passiveObservedAt: number } };
  assert.equal(snapshot.validUntil, 100001);
  assert.equal(snapshot.evidence.passiveObservedAt, 99999);
});

for (const scenario of ['minimum-samples', 'failure-ratio']) {
  test(`staggered ${scenario} snapshot expires before the newest observation`, async () => {
    const f = fixture();
    const configured = JSON.parse(bindingBytes);
    configured.policy.minimumSamples = scenario === 'minimum-samples' ? 2 : 1;
    configured.policy.maxFailurePermille = 500;
    f.ports.bindingBytes = JSON.stringify(configured);
    f.ports.expectedBindingSha256 = digest(f.ports.bindingBytes);
    f.metadata.snapshot.bindingSha256 = f.ports.expectedBindingSha256;
    f.metadata.snapshot.observations = [
      {
        id: 'synthetic-older-success',
        observedAt: 95001,
        classification: 'upstream-success',
        destination,
        policyVersion: policy.version,
      },
      {
        id: 'synthetic-newer',
        observedAt: 99999,
        classification: scenario === 'failure-ratio' ? 'upstream-failure' : 'upstream-success',
        destination,
        policyVersion: policy.version,
      },
    ];
    f.envelope = f.producer.capture(f.metadata);
    const snapshot = (await createScopedReader(f.ports).readSnapshot(
      'synthetic-reader',
      destination.id,
    )) as { validUntil: number; evidence: { reason: string } };
    assert.equal(snapshot.evidence.reason, 'healthy');
    assert.equal(snapshot.validUntil, 100001);
    f.ports.audit = async () => {
      f.now = 100001;
      return true;
    };
    assert.equal(await f.read(), undefined);
  });
}
test('unknown reader and destination deny before source access and audit', async () => {
  const f = fixture(),
    r = createScopedReader(f.ports);
  assert.equal(await r.readHealth('foreign-reader', destination.id), undefined);
  assert.equal(await r.readHealth('synthetic-reader', 'foreign-destination'), undefined);
  assert.equal(f.reads, 0);
  assert.deepEqual(f.audit, Array(2).fill({ action: 'passive-health-read', outcome: 'denied' }));
});
test('tamper, wrong key, oversize and unknown envelope fields fail closed', async () => {
  for (const kind of ['tamper', 'key', 'oversize', 'extra']) {
    const f = fixture();
    const e = f.producer.capture(f.metadata);
    if (kind === 'tamper') e.payload = e.payload.replace('synthetic-account', 'synthetic-foreign');
    if (kind === 'key') f.ports.publicKey = generateKeyPairSync('ed25519').publicKey;
    if (kind === 'oversize') e.payload = 'x'.repeat(16385);
    if (kind === 'extra') Object.assign(e, { raw: 'forbidden' });
    f.envelope = e;
    assert.equal(await f.read(), undefined, kind);
  }
});
test('every missing attestation and exact scope drift is unavailable even when signed', async () => {
  for (const key of Object.keys(scope)) {
    const f = fixture();
    f.metadata.scope[key as keyof typeof scope] = 'synthetic-foreign';
    // Scope in reader must be independently configured, never learned from payload.
    f.ports.scope = { ...scope };
    const payload = JSON.stringify(f.metadata);
    f.envelope = {
      payload,
      signature: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
    };
    assert.equal(await f.read(), undefined, key);
  }
  for (const key of Object.keys(fixture().metadata.attestation)) {
    const f = fixture();
    Object.assign(f.metadata.attestation, { [key]: null });
    const payload = JSON.stringify(f.metadata);
    f.envelope = {
      payload,
      signature: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
    };
    assert.equal(await f.read(), undefined, key);
  }
});
test('approval interval, source time and exclusive expiry are enforced', async () => {
  for (const change of ['expired', 'future', 'reversed', 'stale', 'source-drift', 'clock']) {
    const f = fixture();
    if (change === 'expired') f.now = 110000;
    if (change === 'future') f.metadata.approvedAt = 100001;
    if (change === 'reversed') f.metadata.validUntil = f.metadata.approvedAt;
    if (change === 'stale') {
      const observation = f.metadata.snapshot.observations[0];
      assert.ok(observation);
      observation.observedAt = 94999;
    }
    if (change === 'source-drift') f.metadata.snapshot.sourceId = 'synthetic-foreign';
    if (change === 'clock') f.ports.now = () => NaN;
    const payload = JSON.stringify(f.metadata);
    f.envelope = {
      payload,
      signature: sign(null, Buffer.from(payload), f.keys.privateKey).toString('base64'),
    };
    assert.equal(await f.read(), undefined, change);
  }
});
test('mandatory audit exception or missing acknowledgement withholds all readback', async () => {
  for (const fail of [
    async () => {
      throw Error('do not expose');
    },
    async () => false,
  ]) {
    const f = fixture();
    let writes = 0;
    f.ports.audit = async () => {
      writes++;
      return fail();
    };
    assert.equal(await f.read(), undefined);
    assert.equal(writes, 1);
  }
});
test('upstream failure remains unhealthy, missing observations remain unavailable', async () => {
  const f = fixture();
  const observation = f.metadata.snapshot.observations[0];
  assert.ok(observation);
  observation.classification = 'upstream-failure';
  f.envelope = f.producer.capture(f.metadata);
  assert.deepEqual(await f.read(), { state: 'unhealthy' });
  f.metadata.snapshot.observations = [];
  f.envelope = f.producer.capture(f.metadata);
  assert.equal(await f.read(), undefined);
});
test('binding expiry prevents source access and denied audit failure cannot reveal data', async () => {
  const f = fixture();
  f.now = 120000;
  assert.equal(await f.read(), undefined);
  assert.equal(f.reads, 0);
  f.ports.audit = async () => {
    throw Error('private audit failure');
  };
  assert.equal(
    await createScopedReader(f.ports).readHealth('foreign-reader', destination.id),
    undefined,
  );
});
test('post-audit expiry or stale original observation cannot be renewed', async () => {
  for (const end of [105000, 110000]) {
    const f = fixture();
    f.ports.audit = async () => {
      f.now = end;
      return true;
    };
    assert.equal(await f.read(), undefined);
  }
});

test('freshness expiry at any post-audit clock fence withholds the result', async () => {
  for (let cutoff = 0; cutoff < 12; cutoff++) {
    const f = fixture();
    let afterAudit = false;
    let clocks = 0;
    let expired = false;
    f.ports.now = () => {
      if (!afterAudit) return 100000;
      if (clocks++ < cutoff) return 104998;
      expired = true;
      return 104999;
    };
    f.ports.audit = async () => {
      afterAudit = true;
      return true;
    };
    const result = await f.read();
    if (expired) assert.equal(result, undefined, `clock cutoff ${cutoff}`);
  }
});
test('source failure and signed unknown content stay unavailable without raw error leakage', async () => {
  const f = fixture();
  f.ports.readEnvelope = async () => {
    throw Error('private raw body');
  };
  assert.equal(await f.read(), undefined);
  assert.deepEqual(f.audit, [{ action: 'passive-health-read', outcome: 'unavailable' }]);
  assert.throws(() => f.producer.capture({ ...f.metadata, prompt: 'excluded' }));
});
test('producer rejects accessors and cannot sign non-synthetic attestation', () => {
  const f = fixture();
  let reads = 0;
  assert.throws(() =>
    f.producer.capture({
      ...f.metadata,
      get prompt() {
        reads++;
        return 'excluded';
      },
    }),
  );
  assert.equal(reads, 0);
  f.metadata.attestation.kind = 'provider-verified';
  assert.throws(() => f.producer.capture(f.metadata));
});
