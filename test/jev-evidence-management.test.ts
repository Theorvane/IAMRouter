import assert from 'node:assert/strict';
import test from 'node:test';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createJevEvidenceManagement } from '../src/gateway/jev-evidence-management.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

const origin = 'https://management.synthetic.test';
const password = 'synthetic evidence management password';

async function managementEvidenceFixture() {
  const f = await selfServiceFixture();
  await f.addAccount({ accountId: 'mg-account', providerKind: 'cerebras' });
  await f.service.writeModel(actor, {
    action: 'create',
    allowUnclassified: true,
    model: {
      id: 'mg-model',
      accountId: 'mg-account',
      upstreamModelId: 'gpt-4o-mini',
      basePath: '',
      enabled: true,
    },
  });
  let now = 20_000;
  await f.connection.query(
    `INSERT INTO iam_principals(principal_id,kind,active) VALUES
      ('user:writer','human',true), ('user:reader','human',true), ('user:none','human',true)`,
    [],
  );
  await f.connection.query(
    `INSERT INTO iam_policies(policy_id,version,statements) VALUES
      ('write-policy','v1',$1::jsonb), ('read-policy','v1',$2::jsonb), ('none-policy','v1','[]'::jsonb)`,
    [
      JSON.stringify([
        {
          effect: 'Allow',
          actions: ['routing:ReadConfiguration', 'routing:WriteConfiguration'],
          resources: ['routing-configuration:organization'],
        },
      ]),
      JSON.stringify([
        {
          effect: 'Allow',
          actions: ['routing:ReadConfiguration'],
          resources: ['routing-configuration:organization'],
        },
      ]),
    ],
  );
  await f.connection.query(
    `INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES
      ('user:writer','write-policy'), ('user:reader','read-policy'), ('user:none','none-policy')`,
    [],
  );
  const record = await hashManagementPassword(password);
  await f.connection.query(
    `INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES
      ('writer','user:writer',$1,'r1',true), ('reader','user:reader',$1,'r1',true), ('none','user:none',$1,'r1',true)`,
    [record],
  );
  const runtime = createSelfServiceRuntime({
    connection: f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => now,
  });
  const handler = createBuiltinManagementHandler({
    client: f.connection,
    connection: f.connection,
    origin,
    now: () => now,
    providerAccounts: f.accounts,
    selfService: {
      models: f.service,
      runtime,
      evidence: createJevEvidenceManagement({ connection: f.connection, now: () => now }),
    },
  });
  const baseHeaders = {
    host: new URL(origin).host,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
  };
  const send = (
    path: string,
    init: {
      method?: string;
      cookie?: string;
      csrf?: string;
      body?: unknown;
      headers?: Record<string, string>;
      omitOrigin?: boolean;
    } = {},
  ) => {
    const method = init.method ?? 'GET';
    return handler(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          ...baseHeaders,
          ...(method === 'POST' && !init.omitOrigin ? { origin } : {}),
          ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.csrf !== undefined ? { 'x-csrf-token': init.csrf } : {}),
          ...(init.headers ?? {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
  };
  async function login(account: string) {
    const boot = await send('/management/auth/bootstrap');
    const bootBody = (await boot.json()) as { csrf: string };
    const loginResponse = await send('/management/auth/login', {
      method: 'POST',
      cookie: boot.headers.getSetCookie()[0]?.split(';')[0] ?? '',
      csrf: bootBody.csrf,
      body: { account, password, csrf: bootBody.csrf },
    });
    assert.equal(loginResponse.status, 200, await loginResponse.clone().text());
    const body = (await loginResponse.json()) as { csrf: string };
    return {
      cookie: loginResponse.headers.getSetCookie()[0]?.split(';')[0] ?? '',
      csrf: body.csrf,
    };
  }
  return {
    f,
    handler,
    send,
    login,
    now: () => now,
    setNow: (value: number) => {
      now = value;
    },
    async close() {
      await f.close();
    },
  };
}

test('evidence endpoints require fresh same-origin session, management headers, CSRF and read/write IAM', async () => {
  const m = await managementEvidenceFixture();
  try {
    const writer = await m.login('writer');
    const reader = await m.login('reader');
    const none = await m.login('none');

    assert.equal(
      (await m.send('/management/v1/registered-models/evidence?modelId=mg-model')).status,
      401,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
          cookie: writer.cookie,
          headers: { origin: 'https://evil.example' },
        })
      ).status,
      403,
    );
    const goodRead = await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
      cookie: writer.cookie,
    });
    assert.equal(goodRead.status, 200);
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
          cookie: reader.cookie,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
          cookie: none.cookie,
        })
      ).status,
      403,
    );

    const preview = {
      modelId: 'mg-model',
      expectedEtag: ((await goodRead.clone().json()) as { etag: string }).etag,
      dryRun: true,
      action: 'import',
      reviewed: true,
      price: {
        sourceId: 'reviewed',
        revision: 'r1',
        inputRate: '0.5',
        outputRate: '1.5',
        observedAtMs: 10_000,
        expiresAtMs: 100_000,
      },
    };
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence/write', {
          method: 'POST',
          cookie: writer.cookie,
          body: preview,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence/write', {
          method: 'POST',
          cookie: writer.cookie,
          csrf: 'wrong-csrf',
          body: preview,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence/write', {
          method: 'POST',
          cookie: reader.cookie,
          csrf: reader.csrf,
          body: preview,
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence/write', {
          method: 'POST',
          cookie: writer.cookie,
          csrf: writer.csrf,
          body: preview,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?modelId=mg-model&modelId=other', {
          cookie: writer.cookie,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?unknown=mg-model', {
          cookie: writer.cookie,
        })
      ).status,
      400,
    );
    assert.equal(
      (await m.send('/management/v1/registered-models/evidence', { cookie: writer.cookie })).status,
      400,
    );
    assert.equal(
      (
        await m.send(
          '/management/v1/provider-accounts/quota-observations?accountId=mg-account&accountId=x',
          {
            cookie: writer.cookie,
          },
        )
      ).status,
      400,
    );
    assert.equal(
      (
        await m.send('/management/v1/registered-models/evidence?modelId=missing', {
          cookie: writer.cookie,
        })
      ).status,
      404,
    );
  } finally {
    await m.close();
  }
});

test('evidence read/write enforces strict payloads, ETag races, preview invariance and audit failure rollback', async () => {
  const m = await managementEvidenceFixture();
  try {
    const writer = await m.login('writer');
    const get = async () => {
      const response = await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
        cookie: writer.cookie,
      });
      assert.equal(response.status, 200);
      return (await response.json()) as {
        modelId: string;
        accountId: string;
        canonicalOrigin: string;
        basePath: string;
        upstreamModelId: string;
        modelRevision: string;
        price: null | {
          status: string;
          inputRate: string;
          outputRate: string;
          sourceId: string;
          revision: string;
        };
        benchmarks: { task: string; tier: string; status: string }[];
        etag: string;
        availability: { prices: string; benchmarks: string };
      };
    };
    const write = (body: unknown) =>
      m.send('/management/v1/registered-models/evidence/write', {
        method: 'POST',
        cookie: writer.cookie,
        csrf: writer.csrf,
        body,
      });
    const initial = await get();
    assert.deepEqual(Object.keys(initial).sort(), [
      'accountId',
      'availability',
      'basePath',
      'benchmarks',
      'canonicalOrigin',
      'etag',
      'modelId',
      'modelRevision',
      'price',
      'upstreamModelId',
    ]);
    assert.equal(initial.modelId, 'mg-model');
    assert.equal(initial.accountId, 'mg-account');
    assert.equal(initial.canonicalOrigin, 'https://api.cerebras.ai');
    assert.equal(initial.basePath, '');
    assert.equal(initial.upstreamModelId, 'gpt-4o-mini');
    assert.match(initial.modelRevision, /^[0-9a-f]{64}$/u);
    assert.equal(initial.price, null);
    assert.deepEqual(initial.benchmarks, []);
    assert.deepEqual(initial.availability, { prices: 'available', benchmarks: 'available' });

    const importBody = {
      modelId: 'mg-model',
      expectedEtag: initial.etag,
      dryRun: false,
      action: 'import',
      reviewed: true,
      price: {
        sourceId: 'reviewed',
        revision: 'r1',
        inputRate: '0.000000000001',
        outputRate: '0.50',
        observedAtMs: 10_000,
        expiresAtMs: 100_000,
      },
      benchmarks: [
        {
          sourceId: 'reviewed',
          revision: 'r1',
          task: 'chat',
          tier: 'high',
          reviewedAtMs: 10_000,
          expiresAtMs: 100_000,
        },
      ],
    };
    const badPayloads: unknown[] = [
      { ...importBody, action: 'import', reviewed: false },
      { ...importBody, unknown: true },
      { ...importBody, expectedEtag: 'not-an-etag' },
      { ...importBody, price: { ...importBody.price, inputRate: '0.0000000000001' } },
      { ...importBody, price: { ...importBody.price, inputRate: '-1' } },
      { ...importBody, benchmarks: [{ ...importBody.benchmarks[0], tier: 'ultra' }] },
      {
        ...importBody,
        benchmarks: [{ ...importBody.benchmarks[0] }, { ...importBody.benchmarks[0] }],
      },
      {
        modelId: 'mg-model',
        expectedEtag: initial.etag,
        dryRun: false,
        action: 'clear',
        price: false,
        tasks: [],
      },
      {
        modelId: 'mg-model',
        expectedEtag: initial.etag,
        dryRun: false,
        action: 'clear',
        price: true,
        tasks: ['chat', 'chat'],
      },
    ];
    for (const body of badPayloads)
      assert.equal((await write(body)).status, 400, JSON.stringify(body));

    // Preview is audited and leaves persisted rows untouched.
    const preview = await write({ ...importBody, dryRun: true });
    assert.equal(preview.status, 200);
    const previewBody = (await preview.json()) as { dryRun: boolean; price: { status: string } };
    assert.equal(previewBody.dryRun, true);
    assert.equal(previewBody.price.status, 'current');
    assert.deepEqual(await get(), initial);
    const previewAudit = await m.f.connection.query(
      "SELECT operation, outcome FROM self_service_management_audit WHERE operation='jev-evidence:preview'",
      [],
    );
    assert.deepEqual(previewAudit.rows, [
      { operation: 'jev-evidence:preview', outcome: 'allowed' },
    ]);

    const imported = await write(importBody);
    assert.equal(imported.status, 200, await imported.clone().text());
    const importedBody = (await imported.json()) as {
      etag: string;
      price: { status: string; inputRate: string; outputRate: string };
      benchmarks: { status: string; tier: string }[];
    };
    assert.equal(importedBody.price.status, 'current');
    assert.equal(importedBody.price.inputRate, '0.000000000001');
    assert.equal(importedBody.price.outputRate, '0.50');
    assert.equal(importedBody.benchmarks[0]?.tier, 'high');
    assert.notEqual(importedBody.etag, initial.etag);
    const persisted = await get();
    assert.deepEqual(persisted.price, {
      sourceId: 'reviewed',
      revision: 'r1',
      currency: 'USD',
      unit: 'million_tokens',
      inputRate: '0.000000000001',
      outputRate: '0.50',
      observedAtMs: 10_000,
      expiresAtMs: 100_000,
      status: 'current',
    });
    assert.equal(persisted.etag, importedBody.etag);

    // Stale ETag fails with 409 and leaves rows unchanged.
    const race = await write({
      ...importBody,
      price: { ...importBody.price, observedAtMs: 12_000, expiresAtMs: 120_000, inputRate: '1' },
    });
    assert.equal(race.status, 409);
    assert.deepEqual(await get(), persisted);
    // Same timestamp/content is idempotent; same timestamp/changed content conflicts.
    const repeated = await write({ ...importBody, expectedEtag: persisted.etag });
    assert.equal(repeated.status, 200);
    const changedAtSameTime = await write({
      ...importBody,
      expectedEtag: persisted.etag,
      price: { ...importBody.price, inputRate: '1' },
    });
    assert.equal(changedAtSameTime.status, 409);
    const older = await write({
      ...importBody,
      expectedEtag: persisted.etag,
      price: { ...importBody.price, observedAtMs: 9000, inputRate: '1' },
    });
    assert.equal(older.status, 409);

    // Newer timestamp updates.
    const updated = await write({
      ...importBody,
      expectedEtag: persisted.etag,
      price: { ...importBody.price, observedAtMs: 12_000, expiresAtMs: 120_000, inputRate: '1' },
    });
    assert.equal(updated.status, 200);
    const afterUpdate = await get();
    assert.equal(afterUpdate.price?.inputRate, '1');
    assert.equal(
      (
        await write({
          modelId: 'mg-model',
          expectedEtag: afterUpdate.etag,
          dryRun: false,
          action: 'clear',
          price: true,
          tasks: ['chat'],
        })
      ).status,
      200,
    );
    const cleared = await get();
    assert.equal(cleared.price, null);
    assert.deepEqual(cleared.benchmarks, []);

    // Audit failure rolls back all mutation rows and reports 503.
    await m.f.exec(
      `ALTER TABLE self_service_management_audit RENAME TO self_service_management_audit_backing;
       CREATE TABLE self_service_management_audit (
         event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
         occurred_at_ms bigint NOT NULL,
         request_id text NOT NULL,
         actor_id text NOT NULL,
         policy_versions jsonb NOT NULL,
         operation text NOT NULL CHECK(operation <> 'jev-evidence:import'),
         resource_id text,
         outcome text NOT NULL
       );`,
    );
    const auditFail = await write({ ...importBody, expectedEtag: cleared.etag });
    assert.equal(auditFail.status, 503);
    assert.deepEqual(await get(), cleared);
  } finally {
    await m.close();
  }
});

test('evidence reads degrade on missing tables, quota observations return fresh rows, and writes return 503', async () => {
  const m = await managementEvidenceFixture();
  try {
    const writer = await m.login('writer');
    await m.f.connection.query(
      `INSERT INTO self_service_jev_quota(account_id,canonical_origin,base_path,upstream_model_id,scope,source_header_kind,unit,remaining,limit_units,reset_at_ms,observed_at_ms,expires_at_ms)
       VALUES
       ('mg-account','https://api.cerebras.ai','','gpt-4o-mini','model','x-ratelimit','requests',5,10,NULL,15000,75000),
       ('mg-account','https://api.cerebras.ai','','gpt-4o-mini','model','x-ratelimit','tokens',100,200,NULL,14000,74000),
       ('mg-account','https://api.cerebras.ai','','digit-ten','model','x-ratelimit','requests',5,10,NULL,10000,70000),
       ('mg-account','https://api.cerebras.ai','','digit-nine','model','x-ratelimit','requests',5,10,NULL,9999,69999),
       ('mg-account','https://api.cerebras.ai','','old-model','model','x-ratelimit','requests',1,10,NULL,1000,61000)`,
      [],
    );
    m.setNow(65_000);
    const quota = await m.send(
      '/management/v1/provider-accounts/quota-observations?accountId=mg-account',
      { cookie: writer.cookie },
    );
    assert.equal(quota.status, 200);
    const quotaBody = (await quota.json()) as {
      available: boolean;
      observations: { unit: string; remaining: number; observedAtMs: number }[];
    };
    assert.equal(quotaBody.available, true);
    assert.deepEqual(
      quotaBody.observations.map((row) => row.observedAtMs),
      [15000, 14000, 10000, 9999],
    );
    assert.equal(quotaBody.observations[0]?.remaining, 5);

    // Expire every quota row: fresh-only read returns an empty available list.
    m.setNow(200_000);
    const quotaExpired = await m.send(
      '/management/v1/provider-accounts/quota-observations?accountId=mg-account',
      { cookie: writer.cookie },
    );
    assert.equal(quotaExpired.status, 200);
    assert.deepEqual(await quotaExpired.json(), { available: true, observations: [] });

    const evidence = await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
      cookie: writer.cookie,
    });
    const evidenceBody = (await evidence.json()) as { etag: string };
    await m.f.exec('ALTER TABLE self_service_jev_prices RENAME TO self_service_jev_prices_backing');
    const missingRead = await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
      cookie: writer.cookie,
    });
    assert.equal(missingRead.status, 200);
    const missingBody = (await missingRead.json()) as {
      price: unknown;
      availability: { prices: string; benchmarks: string };
    };
    assert.equal(missingBody.price, null);
    assert.equal(missingBody.availability.prices, 'missing');
    const unavailableWrite = await m.send('/management/v1/registered-models/evidence/write', {
      method: 'POST',
      cookie: writer.cookie,
      csrf: writer.csrf,
      body: {
        modelId: 'mg-model',
        expectedEtag: evidenceBody.etag,
        dryRun: false,
        action: 'import',
        reviewed: true,
        price: {
          sourceId: 'reviewed',
          revision: 'r1',
          inputRate: '1',
          outputRate: '2',
          observedAtMs: 10_000,
          expiresAtMs: 100_000,
        },
      },
    });
    assert.equal(unavailableWrite.status, 503);

    await m.f.exec('ALTER TABLE self_service_jev_quota RENAME TO self_service_jev_quota_backing');
    const quotaMissing = await m.send(
      '/management/v1/provider-accounts/quota-observations?accountId=mg-account',
      { cookie: writer.cookie },
    );
    assert.equal(quotaMissing.status, 200);
    assert.deepEqual(await quotaMissing.json(), { available: false, observations: [] });
  } finally {
    await m.close();
  }
});

test('constrained numeric price columns degrade reads and return 503 for preview and import', async () => {
  const m = await managementEvidenceFixture();
  try {
    const writer = await m.login('writer');
    const get = async () => {
      const response = await m.send('/management/v1/registered-models/evidence?modelId=mg-model', {
        cookie: writer.cookie,
      });
      assert.equal(response.status, 200);
      return (await response.json()) as {
        etag: string;
        price: unknown;
        availability: { prices: string; benchmarks: string };
      };
    };
    const write = (dryRun: boolean) =>
      m.send('/management/v1/registered-models/evidence/write', {
        method: 'POST',
        cookie: writer.cookie,
        csrf: writer.csrf,
        body: {
          modelId: 'mg-model',
          expectedEtag: initialEtag,
          dryRun,
          action: 'import',
          reviewed: true,
          price: {
            sourceId: 'reviewed',
            revision: 'r1',
            inputRate: '1',
            outputRate: '2',
            observedAtMs: 10_000,
            expiresAtMs: 100_000,
          },
        },
      });
    let initialEtag = '';
    for (const column of ['input_rate', 'output_rate']) {
      await m.f.exec(
        `ALTER TABLE self_service_jev_prices ALTER COLUMN ${column} TYPE numeric(9,2) USING round(${column}::numeric, 2)`,
      );
      const degraded = await get();
      initialEtag = degraded.etag;
      assert.equal(degraded.price, null);
      assert.equal(degraded.availability.prices, 'unavailable');
      assert.equal((await write(true)).status, 503);
      assert.equal((await write(false)).status, 503);
      await m.f.exec(
        `ALTER TABLE self_service_jev_prices ALTER COLUMN ${column} TYPE numeric USING ${column}::numeric`,
      );
    }
  } finally {
    await m.close();
  }
});
