import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import {
  type HttpsRequestPort,
  resolvePublicEndpoint,
  sendPinnedJson,
} from '../src/providers/public-endpoint-network.ts';
import { parseQuotaObservations, resolveQuotaScope } from '../src/providers/quota-observation.ts';
import { createJevSelectionEvidenceStore } from '../src/storage/jev-selection-evidence.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

test('bounded parser reads only distinct single scalar quota headers and rejects malformed fields', () => {
  const now = 1_700_000_000_000;
  const parsed = parseQuotaObservations(
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-limit-requests': ['100'],
      'x-ratelimit-reset-requests': ['30'],
      'x-ratelimit-remaining-tokens': ['500'],
      'x-ratelimit-limit-tokens': ['1000'],
      'x-ratelimit-reset-tokens': ['1m30s'],
      'set-cookie': ['ignored-secret'],
    },
    now,
    { upstreamModelId: 'gpt-4o-mini' },
  );
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    scope: 'model',
    upstreamModelId: 'gpt-4o-mini',
    unit: 'requests',
    sourceHeaderKind: 'x-ratelimit',
    remaining: 10,
    limitUnits: 100,
    resetAtMs: now + 30_000,
    observedAtMs: now,
    expiresAtMs: now + 30_000,
  });
  assert.equal(parsed[1]?.resetAtMs, now + 90_000);
  assert.equal(parsed[1]?.expiresAtMs, now + 60_000);

  for (const reset of [String(now / 1000 + 5), String(now + 5000), '1d2h3m4s5ms', '500ms']) {
    const [observation] = parseQuotaObservations(
      {
        'x-ratelimit-remaining-requests': ['1'],
        'x-ratelimit-reset-requests': [reset],
      },
      now,
    );
    assert.ok(observation, reset);
    assert.ok(observation.resetAtMs !== null && observation.resetAtMs > now, reset);
  }

  for (const headers of [
    {},
    { 'x-ratelimit-limit-requests': ['10'] },
    { 'x-ratelimit-remaining-requests': ['10', '20'] },
    { 'x-ratelimit-remaining-requests': ['10, 20'] },
    { 'x-ratelimit-remaining-requests': ['-1'] },
    { 'x-ratelimit-remaining-requests': ['1.5'] },
    { 'x-ratelimit-remaining-requests': ['01'] },
    { 'x-ratelimit-remaining-requests': [' 10'] },
    { 'x-ratelimit-remaining-requests': ['9007199254740992'] },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-limit-requests': ['9'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-limit-requests': ['bad'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-reset-requests': ['1h2h'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-reset-requests': ['2m1h'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-reset-requests': ['32d'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-reset-requests': ['0'],
    },
    {
      'x-ratelimit-remaining-requests': ['10'],
      'x-ratelimit-reset-requests': [String(now - 1000)],
    },
  ]) {
    assert.deepEqual(parseQuotaObservations(headers, now), [], JSON.stringify(headers));
  }

  // One invalid dimension does not discard the other valid dimension.
  const partial = parseQuotaObservations(
    {
      'x-ratelimit-remaining-requests': ['bad'],
      'x-ratelimit-remaining-tokens': ['0'],
      'x-ratelimit-limit-tokens': ['10'],
    },
    now,
  );
  assert.equal(partial.length, 1);
  assert.equal(partial[0]?.unit, 'tokens');
  assert.equal(partial[0]?.resetAtMs, null);
  assert.equal(partial[0]?.expiresAtMs, now + 60_000);
});

test('quota scope defaults to model and the account allowlist is initially empty', () => {
  assert.equal(resolveQuotaScope('openai'), 'model');
  assert.equal(resolveQuotaScope('anything-else'), 'model');
  const parsed = parseQuotaObservations({ 'x-ratelimit-remaining-requests': ['1'] }, 1000, {
    providerKind: 'openai',
    upstreamModelId: 'gpt-4o-mini',
  });
  assert.equal(parsed[0]?.scope, 'model');
  assert.equal(parsed[0]?.upstreamModelId, 'gpt-4o-mini');
});

function fakeQuotaResponse(options: {
  readonly status: number;
  readonly headersDistinct: Record<string, string[]>;
  readonly body?: string;
}) {
  let captured: RequestOptions | undefined;
  const response = new PassThrough();
  Object.assign(response, {
    statusCode: options.status,
    headers: {},
    headersDistinct: options.headersDistinct,
  });
  const port: HttpsRequestPort = (requestOptions, receive) => {
    captured = requestOptions;
    const request = new EventEmitter();
    Object.assign(request, {
      end: () => {
        receive(response as unknown as IncomingMessage);
        response.end(options.body ?? '');
      },
      destroy: () => {
        response.destroy();
        return request;
      },
    });
    return request as unknown as ClientRequest;
  };
  return { port, options: () => captured };
}

test('network callback receives distinct headers on 2xx and 429 only and isolates throws', async () => {
  const pin = await resolvePublicEndpoint(
    { origin: 'https://api.mistral.ai', path: '/v1/chat/completions' },
    new AbortController().signal,
    async () => [{ address: '1.1.1.1', family: 4 }],
  );
  for (const status of [200, 201, 204, 299, 429]) {
    const observed: { headers: Record<string, unknown>; status: number }[] = [];
    const fake = fakeQuotaResponse({
      status,
      headersDistinct: {
        'x-ratelimit-remaining-requests': ['7'],
        'x-ratelimit-limit-requests': ['10'],
      },
      body: status === 429 ? '' : '{}',
    });
    const result = await sendPinnedJson(
      pin,
      new Uint8Array(),
      'synthetic-key',
      new AbortController().signal,
      {
        maxResponseBytes: 1024,
        onResponseStarted: () => {},
        onQuotaObservation: (headers, observedStatus) => {
          observed.push({ headers: { ...headers }, status: observedStatus });
        },
        request: fake.port,
      },
    );
    assert.equal(result.status, status);
    assert.equal(observed.length, 1);
    assert.equal(observed[0]?.status, status);
    assert.deepEqual(observed[0]?.headers['x-ratelimit-remaining-requests'], ['7']);
  }
  for (const status of [199, 300, 400, 404, 500]) {
    let calls = 0;
    const fake = fakeQuotaResponse({ status, headersDistinct: {}, body: '{}' });
    const result = await sendPinnedJson(
      pin,
      new Uint8Array(),
      'synthetic-key',
      new AbortController().signal,
      {
        maxResponseBytes: 1024,
        onResponseStarted: () => {},
        onQuotaObservation: () => {
          calls++;
        },
        request: fake.port,
      },
    );
    assert.equal(result.status, status);
    assert.equal(calls, 0);
  }
  // Callback failures never change the observed response, including inspectable 429 bodies.
  let calls = 0;
  const failing = fakeQuotaResponse({
    status: 429,
    headersDistinct: { 'x-ratelimit-remaining-requests': ['0'] },
    body: '{"error":"rate limited"}',
  });
  const result = await sendPinnedJson(
    pin,
    new Uint8Array(),
    'synthetic-key',
    new AbortController().signal,
    {
      maxResponseBytes: 1024,
      maxErrorBodyBytes: 1024,
      onResponseStarted: () => {},
      onQuotaObservation: () => {
        calls++;
        throw new Error('callback failure must be isolated');
      },
      request: failing.port,
    },
  );
  assert.equal(result.status, 429);
  assert.equal(calls, 1);
});

test('network callback isolates async rejections without unhandledRejection including truncated 429', async () => {
  const pin = await resolvePublicEndpoint(
    { origin: 'https://api.mistral.ai', path: '/v1/chat/completions' },
    new AbortController().signal,
    async () => [{ address: '1.1.1.1', family: 4 }],
  );
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled++;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const response = new EventEmitter();
    Object.assign(response, {
      statusCode: 429,
      headers: {},
      headersDistinct: { 'x-ratelimit-remaining-requests': ['0'] },
      destroy: () => response,
    });
    const port: HttpsRequestPort = (_options, receive) => {
      const request = new EventEmitter();
      Object.assign(request, {
        end: () => {
          receive(response as unknown as IncomingMessage);
          response.emit('data', Buffer.from('partial-error-body'));
          response.emit('close');
        },
        destroy: () => request,
      });
      return request as unknown as ClientRequest;
    };
    const result = await sendPinnedJson(
      pin,
      new Uint8Array(),
      'synthetic-key',
      new AbortController().signal,
      {
        maxResponseBytes: 1024,
        maxErrorBodyBytes: 1024,
        onResponseStarted: () => {},
        onQuotaObservation: () => Promise.reject(new Error('async observer failure')) as never,
        request: port,
      },
    );
    assert.equal(result.status, 429);
    assert.equal(result.errorBodyComplete, false);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('coalescing store writes latest quota rows, enforces tie policy, capacity, expiry, lock mismatch and disposal', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'quota-account', providerKind: 'cerebras' });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'quota-model',
        accountId: 'quota-account',
        upstreamModelId: 'gpt-4o-mini',
        basePath: '',
        enabled: true,
      },
    });
    let now = 5000;
    const store = createJevSelectionEvidenceStore({
      connection: f.connection,
      now: () => now,
    });
    const base = {
      accountId: 'quota-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      basePath: '',
      upstreamModelId: 'gpt-4o-mini',
      updatedAtMs: 1000,
      unit: 'requests' as const,
      limitUnits: 10,
    };
    // Newer timestamp wins.
    store.recordQuota({
      ...base,
      remaining: 8,
      resetAtMs: 9000,
      observedAtMs: 4000,
      expiresAtMs: 9000,
    });
    store.recordQuota({
      ...base,
      remaining: 3,
      resetAtMs: 9000,
      observedAtMs: 4500,
      expiresAtMs: 9000,
    });
    // Older timestamp is ignored after a newer one.
    store.recordQuota({
      ...base,
      remaining: 1,
      resetAtMs: 9000,
      observedAtMs: 4400,
      expiresAtMs: 9000,
    });
    assert.equal(store.quotaCounters().coalesced, 2);
    await store.flushQuota();
    assert.equal(store.quotaCounters().written, 1);
    assert.equal(store.quotaCounters().bindingMismatch, 0);
    const rows = (
      await f.connection.query(
        `SELECT remaining::text AS remaining, limit_units::text AS limit_units,
                reset_at_ms::text AS reset_at_ms, expires_at_ms::text AS expires_at_ms,
                scope, upstream_model_id, source_header_kind
         FROM self_service_jev_quota WHERE account_id='quota-account' AND unit='requests'`,
        [],
      )
    ).rows as {
      remaining: string;
      limit_units: string;
      scope: string;
      upstream_model_id: string;
      source_header_kind: string;
    }[];
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.remaining, '3');
    assert.equal(rows[0]?.limit_units, '10');
    assert.equal(rows[0]?.scope, 'model');
    assert.equal(rows[0]?.upstream_model_id, 'gpt-4o-mini');
    assert.equal(rows[0]?.source_header_kind, 'x-ratelimit');

    // Equal timestamp tie policy: lower remaining replaces; equal or higher does not.
    store.recordQuota({
      ...base,
      remaining: 5,
      resetAtMs: 9000,
      observedAtMs: 4500,
      expiresAtMs: 9000,
    });
    await store.flushQuota();
    assert.equal(
      (
        (
          await f.connection.query(
            "SELECT remaining::text AS remaining FROM self_service_jev_quota WHERE account_id='quota-account' AND unit='requests'",
            [],
          )
        ).rows[0] as { remaining: string }
      ).remaining,
      '3',
    );
    store.recordQuota({
      ...base,
      remaining: 2,
      resetAtMs: 9000,
      observedAtMs: 4500,
      expiresAtMs: 9000,
    });
    await store.flushQuota();
    assert.equal(
      (
        (
          await f.connection.query(
            "SELECT remaining::text AS remaining FROM self_service_jev_quota WHERE account_id='quota-account' AND unit='requests'",
            [],
          )
        ).rows[0] as { remaining: string }
      ).remaining,
      '2',
    );

    // Coalesce a token row, then expire it before write.
    store.recordQuota({
      ...base,
      upstreamModelId: 'gpt-4o-mini',
      unit: 'tokens',
      remaining: 500,
      limitUnits: 1000,
      resetAtMs: 6000,
      observedAtMs: 5000,
      expiresAtMs: 6000,
    });
    now = 6000;
    await store.flushQuota();
    assert.ok(store.quotaCounters().expiredDropped >= 1);
    assert.equal(
      (
        (
          await f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id='quota-account' AND unit='tokens'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      0,
    );

    // Expired rows are not returned by management read.
    const read = await store.readQuotaObservations('quota-account');
    assert.equal(read.available, true);
    assert.equal(read.observations.length, 1);
    assert.equal(read.observations[0]?.unit, 'requests');

    // Account deletion invalidates the present rows; stale snapshot writes are discarded.
    const deleted = await f.accounts.write(actor, {
      action: 'delete',
      accountId: 'quota-account',
    });
    assert.equal(deleted.status, 'ok');
    assert.equal(
      (
        (
          await f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id='quota-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      0,
    );
    store.recordQuota({
      ...base,
      remaining: 1,
      resetAtMs: 9000,
      observedAtMs: 5000,
      expiresAtMs: 9000,
    });
    await store.flushQuota();
    assert.equal(
      (
        (
          await f.connection.query(
            "SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id='quota-account'",
            [],
          )
        ).rows[0] as { count: number }
      ).count,
      0,
    );
    assert.ok(store.quotaCounters().bindingMismatch >= 1);

    // Capacity drops the oldest key.
    for (let index = 0; index < 1024; index++) {
      store.recordQuota({
        ...base,
        upstreamModelId: `cap-${index}`,
        remaining: 1,
        resetAtMs: 9000,
        observedAtMs: 5000,
        expiresAtMs: 9000,
      });
    }
    assert.equal(store.quotaCounters().evicted, 0);
    store.recordQuota({
      ...base,
      upstreamModelId: 'cap-overflow',
      remaining: 1,
      resetAtMs: 9000,
      observedAtMs: 5000,
      expiresAtMs: 9000,
    });
    assert.equal(store.quotaCounters().evicted, 1);

    await store.dispose();
    // Disposed stores do not schedule or write new observations.
    const before = store.quotaCounters().invalidDropped;
    store.recordQuota({
      ...base,
      remaining: Number.NaN,
      resetAtMs: 9000,
      observedAtMs: 5000,
      expiresAtMs: 9000,
    });
    assert.equal(store.quotaCounters().invalidDropped, before);
  } finally {
    await f.close();
  }
});

test('quota store isolates missing tables and database failures without throwing', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'failure-account', providerKind: 'cerebras' });
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'failure-model',
        accountId: 'failure-account',
        upstreamModelId: 'gpt-4o-mini',
        basePath: '',
        enabled: true,
      },
    });
    await f.exec('ALTER TABLE self_service_jev_quota RENAME TO self_service_jev_quota_backing');
    const readStore = createJevSelectionEvidenceStore({
      connection: f.connection,
      now: () => 5000,
    });
    assert.deepEqual(await readStore.readQuotaObservations('failure-account'), {
      available: false,
      observations: [],
    });
    readStore.recordQuota({
      accountId: 'failure-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      basePath: '',
      upstreamModelId: 'gpt-4o-mini',
      updatedAtMs: 1000,
      unit: 'requests',
      remaining: 1,
      limitUnits: 2,
      resetAtMs: 9000,
      observedAtMs: 5000,
      expiresAtMs: 9000,
    });
    await readStore.flushQuota();
    assert.equal(readStore.quotaCounters().missingTable, 1);
    await readStore.dispose();

    await f.exec(
      `CREATE VIEW self_service_jev_quota AS
       SELECT * FROM self_service_jev_quota_backing WHERE 1 / (observed_at_ms - observed_at_ms) > 0`,
    );
    const brokenStore = createJevSelectionEvidenceStore({
      connection: f.connection,
      now: () => 5000,
    });
    assert.deepEqual(await brokenStore.readQuotaObservations('failure-account'), {
      available: false,
      observations: [],
    });
    brokenStore.recordQuota({
      accountId: 'failure-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      basePath: '',
      upstreamModelId: 'gpt-4o-mini',
      updatedAtMs: 1000,
      unit: 'requests',
      remaining: 1,
      limitUnits: 2,
      resetAtMs: 9000,
      observedAtMs: 5000,
      expiresAtMs: 9000,
    });
    await brokenStore.flushQuota();
    assert.ok(brokenStore.quotaCounters().unavailable >= 1);
    await brokenStore.dispose();
  } finally {
    await f.close();
  }
});

test('same-millisecond credential rotation bumps account version so queued observations cannot reinsert deleted quota', async () => {
  const f = await selfServiceFixture();
  try {
    const accounts = createPostgresBuiltinProviderAccountsPort({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 10_000,
    });
    const created = await accounts.write(actor, {
      action: 'create',
      accountId: 'same-ms-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      label: 'Same millisecond account',
      enabled: true,
      credential: 'synthetic-initial-secret',
    });
    assert.equal(created.status, 'ok');
    await f.service.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'same-ms-model',
        accountId: 'same-ms-account',
        upstreamModelId: 'gpt-4o-mini',
        basePath: '',
        enabled: true,
      },
    });
    const store = createJevSelectionEvidenceStore({
      connection: f.connection,
      now: () => 10_000,
    });
    store.recordQuota({
      accountId: 'same-ms-account',
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      basePath: '',
      upstreamModelId: 'gpt-4o-mini',
      updatedAtMs: 10_000,
      unit: 'tokens',
      remaining: 5,
      limitUnits: 10,
      resetAtMs: 60_000,
      observedAtMs: 10_000,
      expiresAtMs: 60_000,
    });
    const rotated = await accounts.write(actor, {
      action: 'rotate-credential',
      accountId: 'same-ms-account',
      credential: 'synthetic-rotated-secret',
    });
    assert.equal(rotated.status, 'ok');
    assert.equal(rotated.status === 'ok' && rotated.account.updatedAtMs, 10_001);
    await store.flushQuota();
    assert.equal(store.quotaCounters().written, 0);
    assert.equal(store.quotaCounters().bindingMismatch, 1);
    const rows = (
      await f.connection.query(
        "SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id='same-ms-account'",
        [],
      )
    ).rows[0] as { count: number };
    assert.equal(rows.count, 0);
    await store.dispose();
  } finally {
    await f.close();
  }
});

test('all locked account writes advance updated_at_ms monotonically so queued quota cannot return after rotation', async () => {
  const f = await selfServiceFixture();
  try {
    const accounts = createPostgresBuiltinProviderAccountsPort({
      connection: f.connection,
      wrappingKeyFile: f.keyFile,
      now: () => 10_000,
    });
    const sequences: readonly {
      readonly name: string;
      readonly run: (accountId: string) => Promise<unknown>;
    }[] = [
      {
        name: 'label update',
        run: (accountId) =>
          accounts.write(actor, {
            action: 'update',
            accountId,
            label: 'Renamed account',
            enabled: true,
          }),
      },
      {
        name: 'set-cooldown',
        run: (accountId) =>
          accounts.write(actor, {
            action: 'set-cooldown',
            accountId,
            cooldownUntilMs: 20_000,
          }),
      },
      {
        name: 'set-enabled(true)',
        run: (accountId) =>
          accounts.write(actor, { action: 'set-enabled', accountId, enabled: true }),
      },
      {
        name: 'disable/re-enable',
        run: async (accountId) => {
          const disabled = await accounts.write(actor, {
            action: 'set-enabled',
            accountId,
            enabled: false,
          });
          assert.equal(disabled.status, 'ok');
          return accounts.write(actor, { action: 'set-enabled', accountId, enabled: true });
        },
      },
    ];
    for (const [index, sequence] of sequences.entries()) {
      const accountId = `mono-account-${index}`;
      const modelId = `mono-model-${index}`;
      const created = await accounts.write(actor, {
        action: 'create',
        accountId,
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
        label: `Monotonic ${index}`,
        enabled: true,
        credential: 'synthetic-initial-secret',
      });
      assert.equal(created.status, 'ok');
      assert.equal(created.status === 'ok' && created.account.updatedAtMs, 10_000);
      await f.service.writeModel(actor, {
        action: 'create',
        allowUnclassified: true,
        model: {
          id: modelId,
          accountId,
          upstreamModelId: 'gpt-4o-mini',
          basePath: '',
          enabled: true,
        },
      });
      const store = createJevSelectionEvidenceStore({
        connection: f.connection,
        now: () => 10_000,
      });
      store.recordQuota({
        accountId,
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
        basePath: '',
        upstreamModelId: 'gpt-4o-mini',
        updatedAtMs: 10_000,
        unit: 'tokens',
        remaining: 5,
        limitUnits: 10,
        resetAtMs: 60_000,
        observedAtMs: 10_000,
        expiresAtMs: 60_000,
      });
      const rotated = await accounts.write(actor, {
        action: 'rotate-credential',
        accountId,
        credential: 'synthetic-rotated-secret',
      });
      assert.equal(rotated.status, 'ok', sequence.name);
      assert.equal(rotated.status === 'ok' && rotated.account.updatedAtMs, 10_001, sequence.name);
      const after = await sequence.run(accountId);
      assert.equal(
        typeof after === 'object' && after !== null && 'status' in after && after.status,
        'ok',
        sequence.name,
      );
      assert.equal(
        typeof after === 'object' &&
          after !== null &&
          'account' in after &&
          typeof after.account === 'object' &&
          after.account !== null &&
          'updatedAtMs' in after.account &&
          typeof after.account.updatedAtMs === 'number' &&
          after.account.updatedAtMs > 10_001 &&
          after.account.updatedAtMs <= 9007199254740991,
        true,
        sequence.name,
      );
      await store.flushQuota();
      assert.equal(store.quotaCounters().written, 0, sequence.name);
      assert.equal(store.quotaCounters().bindingMismatch, 1, sequence.name);
      const rows = (
        await f.connection.query(
          'SELECT count(*)::int AS count FROM self_service_jev_quota WHERE account_id=$1',
          [accountId],
        )
      ).rows[0] as { count: number };
      assert.equal(rows.count, 0, sequence.name);
      await store.dispose();
    }

    const overflowAccount = 'max-version-account';
    const created = await accounts.write(actor, {
      action: 'create',
      accountId: overflowAccount,
      providerKind: 'cerebras',
      origin: 'https://api.cerebras.ai',
      label: 'Max version account',
      enabled: true,
      credential: 'synthetic-initial-secret',
    });
    assert.equal(created.status, 'ok');
    await f.connection.query(
      'UPDATE management_provider_accounts SET updated_at_ms=9007199254740991 WHERE account_id=$1',
      [overflowAccount],
    );
    for (const action of [
      { action: 'set-enabled' as const, accountId: overflowAccount, enabled: false },
      {
        action: 'set-cooldown' as const,
        accountId: overflowAccount,
        cooldownUntilMs: 20_000,
      },
      {
        action: 'update' as const,
        accountId: overflowAccount,
        label: 'Overflow update',
        enabled: true,
      },
      {
        action: 'rotate-credential' as const,
        accountId: overflowAccount,
        credential: 'synthetic-overflow-secret',
      },
    ]) {
      await assert.rejects(accounts.write(actor, action), /Provider account write unavailable/u);
    }
    const version = (
      await f.connection.query(
        'SELECT updated_at_ms::text AS updated_at_ms FROM management_provider_accounts WHERE account_id=$1',
        [overflowAccount],
      )
    ).rows[0] as { updated_at_ms: string };
    assert.equal(version.updated_at_ms, '9007199254740991');
  } finally {
    await f.close();
  }
});
