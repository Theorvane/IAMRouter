import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import {
  type BuiltinManagementPorts,
  createBuiltinManagementHandler,
} from '../src/gateway/builtin-management-http.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createSelfServiceModels } from '../src/gateway/self-service-models.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { REVIEWED_FREE_MODEL_CATALOG } from '../src/providers/provider-catalog.ts';
import { createModelHealthStore, modelHealthKey } from '../src/storage/model-health-store.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';
import {
  actor,
  selfServiceFixture,
  syntheticUpstream,
  type UpstreamReply,
} from './helpers/self-service-fixture.ts';

const healthSql = await readFile(
  new URL('../contracts/sql/model-health.sql', import.meta.url),
  'utf8',
);
const origin = 'https://management.example.com';
const adminPassword = 'SyntheticHealthPass!2026#Only';

type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;

async function installHealth(f: Fixture) {
  await f.exec(healthSql);
}

async function fixture(options: { readonly health?: boolean } = {}) {
  const f = await selfServiceFixture();
  await f.addAccount({ accountId: 'one' });
  let clock = 100_000;
  const models = createSelfServiceModels({
    connection: f.connection,
    wrappingKeyFile: f.keyFile,
    now: () => clock,
  });
  const upstream: {
    calls: { body: string; servername: string | undefined }[];
    reply: (modelId: string, body: string) => UpstreamReply | Promise<UpstreamReply>;
  } = {
    calls: [],
    reply: (modelId) => ({
      status: 200,
      body: JSON.stringify({
        id: 'response',
        object: 'chat.completion',
        created: 1,
        model: modelId,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: `Answer ${modelId}` },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      }),
    }),
  };
  const runtimeFor = (
    overrides: {
      readonly connection?: SelfServiceRuntimePorts['connection'];
      readonly models?: typeof models;
      readonly clock?: () => number;
    } = {},
  ) =>
    createSelfServiceRuntime({
      connection: overrides.connection ?? f.connection,
      models: overrides.models ?? models,
      wrappingKeyFile: f.keyFile,
      now: overrides.clock ?? (() => clock),
      resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: syntheticUpstream(({ options, body }) => {
        const parsed = JSON.parse(body) as { model: string };
        upstream.calls.push({ body, servername: options.servername });
        return upstream.reply(parsed.model, body);
      }),
    });
  if (options.health !== false) await installHealth(f);
  const runtime = runtimeFor();
  await f.connection.query(
    "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:admin','human',true)",
    [],
  );
  await f.connection.query(
    "INSERT INTO iam_policies(policy_id,version,statements) VALUES('admin','v1',$1::jsonb)",
    [JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }])],
  );
  await f.connection.query(
    "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:admin','admin')",
    [],
  );
  await f.connection.query(
    "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('admin','user:admin',$1,'r1',true)",
    [await hashManagementPassword(adminPassword)],
  );
  async function session(
    runtimeOverride?: ReturnType<typeof runtimeFor>,
    modelsOverride?: typeof models,
  ) {
    const activeRuntime = runtimeOverride ?? runtime;
    const activeModels = modelsOverride ?? models;
    const handler = createBuiltinManagementHandler({
      client: f.connection,
      connection: f.connection,
      origin,
      now: () => clock,
      providerAccounts: f.accounts,
      selfService: { models: activeModels, runtime: activeRuntime },
    });
    const headers: Record<string, string> = {
      host: 'management.example.com',
      origin,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    };
    const bootstrap = await handler(
      new Request(`${origin}/management/auth/bootstrap`, { headers }),
    );
    const boot = (await bootstrap.json()) as { csrf: string };
    const login = await handler(
      new Request(`${origin}/management/auth/login`, {
        method: 'POST',
        headers: {
          ...headers,
          cookie: bootstrap.headers.getSetCookie()[0]?.split(';')[0] ?? '',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ account: 'admin', password: adminPassword, csrf: boot.csrf }),
      }),
    );
    assert.equal(login.status, 200);
    const loginBody = (await login.json()) as { csrf: string };
    const cookie = login.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    const authHeaders = {
      ...headers,
      cookie,
      'x-csrf-token': loginBody.csrf,
      'content-type': 'application/json',
    };
    return {
      handler,
      headers,
      authHeaders,
      get: (path: string) => handler(new Request(`${origin}${path}`, { headers: authHeaders })),
      post: (path: string, body: unknown, extra: Record<string, string> = {}) =>
        handler(
          new Request(`${origin}${path}`, {
            method: 'POST',
            headers: { ...authHeaders, ...extra },
            body: JSON.stringify(body),
          }),
        ),
      rawPost: (
        path: string,
        body: string,
        extra: Record<string, string> = {},
        headersOverride: Record<string, string> = {},
      ) =>
        handler(
          new Request(`${origin}${path}`, {
            method: 'POST',
            headers: { ...authHeaders, ...extra, ...headersOverride },
            body,
          }),
        ),
    };
  }
  return {
    ...f,
    models,
    runtime,
    runtimeFor,
    upstream,
    session,
    clock: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}
type F = Awaited<ReturnType<typeof fixture>>;

async function createModel(f: F, id: string, extra: Record<string, unknown> = {}, enabled = true) {
  const result = await f.models.writeModel(actor, {
    action: 'create',
    allowUnclassified: true,
    model: {
      id,
      accountId: 'one',
      upstreamModelId: extra.upstreamModelId ?? `upstream-${id}`,
      enabled,
      ...extra,
    },
  });
  return result as { id: string; revision: string };
}

async function revisionOf(f: F, id: string) {
  const found = (await f.models.listProjectedModels()).find((model) => model.id === id);
  assert.ok(found?.revision, `missing revision for ${id}`);
  return found.revision;
}

async function seedHealth(
  f: F,
  input: {
    readonly modelId: string;
    readonly status:
      | 'ok'
      | 'not_found'
      | 'unauthorized'
      | 'rate_limited'
      | 'non_chat'
      | 'error'
      | 'unverified';
    readonly cooldownUntilMs?: number | null;
    readonly reasonCode?: string;
    readonly httpStatus?: number | null;
    readonly checkedAtMs?: number;
  },
) {
  await createModelHealthStore(f.connection).recordHealthResult({
    accountId: 'one',
    modelId: input.modelId,
    status: input.status,
    cooldownKind:
      input.cooldownUntilMs === null || input.status === 'ok' || input.status === 'unverified'
        ? 'none'
        : 'short',
    cooldownUntilMs: input.cooldownUntilMs ?? null,
    httpStatus: input.httpStatus ?? null,
    ...(input.reasonCode ? { reasonCode: input.reasonCode as never } : {}),
    checkedAtMs: input.checkedAtMs ?? f.clock(),
    source: 'runtime',
  });
}

test('GET registered-models projects scoped health and distinct storage availability for full and paged reads', async () => {
  const f = await fixture({ health: false });
  try {
    const created = await createModel(f, 'm1');
    assert.match(created.revision, /^[0-9a-f]{64}$/u);
    const s = await f.session();
    const missing = (await (await s.get('/management/v1/registered-models')).json()) as {
      healthStorage: string;
      data: { health: Record<string, unknown> }[];
    };
    assert.equal(missing.healthStorage, 'missing');
    assert.deepEqual(missing.data[0]?.health, {
      status: 'unverified',
      cooldownUntilMs: null,
      lastCheckedAtMs: null,
      reasonCode: null,
      httpStatus: null,
    });
    const missingPage = (await (
      await s.get('/management/v1/registered-models?pageSize=10')
    ).json()) as { healthStorage: string };
    assert.equal(missingPage.healthStorage, 'missing');

    await installHealth(f);
    await seedHealth(f, {
      modelId: 'upstream-m1',
      status: 'rate_limited',
      cooldownUntilMs: f.clock() + 60_000,
      reasonCode: 'http_429',
      httpStatus: 429,
      checkedAtMs: f.clock(),
    });
    const listed = await s.get('/management/v1/registered-models');
    const full = (await listed.json()) as {
      healthStorage: string;
      data: { id: string; health: Record<string, unknown> }[];
    };
    assert.equal(full.healthStorage, 'available');
    assert.deepEqual(full.data.find((m) => m.id === 'm1')?.health, {
      status: 'rate_limited',
      cooldownUntilMs: f.clock() + 60_000,
      lastCheckedAtMs: f.clock(),
      reasonCode: 'http_429',
      httpStatus: 429,
    });
    const paged = (await (await s.get('/management/v1/registered-models?pageSize=10')).json()) as {
      healthStorage: string;
      data: { health: { status: string } }[];
    };
    assert.equal(paged.healthStorage, 'available');
    assert.equal(paged.data[0]?.health.status, 'rate_limited');

    await f.exec('ALTER TABLE model_health_state DROP COLUMN reason_code');
    const broken = (await (await s.get('/management/v1/registered-models')).json()) as {
      healthStorage: string;
      data: { health: { status: string } }[];
    };
    assert.equal(broken.healthStorage, 'unavailable');
    assert.equal(broken.data[0]?.health.status, 'unverified');
  } finally {
    await f.close();
  }
});

test('reset-health and chat-opt-in enforce strict payloads, CAS, transactional audit, and never enable or clear cooldown', async () => {
  const f = await fixture();
  try {
    const m1 = await createModel(f, 'm1');
    const m2 = await createModel(f, 'm2', {}, false);
    const m3 = await createModel(
      f,
      'unknown',
      { upstreamModelId: 'mystery-vendor/opaque-v1' },
      false,
    );
    await seedHealth(f, {
      modelId: 'upstream-m1',
      status: 'error',
      cooldownUntilMs: f.clock() + 30_000,
      reasonCode: 'http_5xx',
      httpStatus: 500,
    });
    await seedHealth(f, {
      modelId: 'upstream-unknown',
      status: 'rate_limited',
      cooldownUntilMs: f.clock() + 45_000,
      reasonCode: 'http_429',
      httpStatus: 429,
    });
    const s = await f.session();

    const invalid = await s.post('/management/v1/registered-models/reset-health', {
      id: 'm1',
      expectedRevision: m1.revision,
      extra: true,
    });
    assert.equal(invalid.status, 400);
    const stale = await s.post('/management/v1/registered-models/reset-health', {
      id: 'm1',
      expectedRevision: '0'.repeat(64),
    });
    assert.equal(stale.status, 409);
    assert.equal(((await stale.json()) as { reason: string }).reason, 'model_revision_conflict');
    assert.equal(f.upstream.calls.length, 0);
    const reset = await s.post('/management/v1/registered-models/reset-health', {
      id: 'm1',
      expectedRevision: m1.revision,
    });
    assert.equal(reset.status, 200);
    const resetBody = (await reset.json()) as {
      id: string;
      health: { status: string; cooldownUntilMs: number | null; reasonCode: string };
    };
    assert.equal(resetBody.id, 'm1');
    assert.equal(resetBody.health.status, 'unverified');
    assert.equal(resetBody.health.cooldownUntilMs, null);
    assert.equal(resetBody.health.reasonCode, 'manual_reset');
    const resetRow = (
      await f.connection.query(
        "SELECT status, cooldown_until_ms, reason_code, manual_override FROM model_health_state WHERE account_id='one' AND model_id='upstream-m1'",
        [],
      )
    ).rows[0] as Record<string, unknown>;
    assert.equal(resetRow.status, 'unverified');
    assert.equal(resetRow.cooldown_until_ms, null);
    assert.equal(resetRow.manual_override, true);
    const m1After = (await f.models.listModels()).find((model) => model.id === 'm1');
    assert.equal(m1After?.enabled, true);
    assert.equal(m1After?.chatOptIn, true);

    // Reset on an absent health row is a safe no-op and never enables the model.
    const noop = await s.post('/management/v1/registered-models/reset-health', {
      id: 'm2',
      expectedRevision: m2.revision,
    });
    assert.equal(noop.status, 200);
    const noopBody = (await noop.json()) as { health: { status: string; lastCheckedAtMs: null } };
    assert.equal(noopBody.health.status, 'unverified');
    assert.equal(noopBody.health.lastCheckedAtMs, null);
    const noRow = await f.connection.query(
      "SELECT count(*)::int AS count FROM model_health_state WHERE model_id='upstream-m2'",
      [],
    );
    assert.equal((noRow.rows[0] as { count: number }).count, 0);
    assert.equal((await f.models.listModels()).find((model) => model.id === 'm2')?.enabled, false);

    const optInvalid = await s.post('/management/v1/registered-models/chat-opt-in', {
      id: 'unknown',
      expectedRevision: m3.revision,
      enabled: 'yes',
    });
    assert.equal(optInvalid.status, 400);
    const optStale = await s.post('/management/v1/registered-models/chat-opt-in', {
      id: 'unknown',
      expectedRevision: 'f'.repeat(64),
      enabled: true,
    });
    assert.equal(optStale.status, 409);
    // m3 is currently disabled; manual opt-in enables chat eligibility only, not activation.
    const optOn = await s.post('/management/v1/registered-models/chat-opt-in', {
      id: 'unknown',
      expectedRevision: m3.revision,
      enabled: true,
    });
    assert.equal(optOn.status, 200);
    const optOnBody = (await optOn.json()) as {
      id: string;
      revision: string;
      chatOptIn: boolean;
    };
    assert.equal(optOnBody.chatOptIn, true);
    assert.notEqual(optOnBody.revision, m3.revision);
    const unknownAfter = (await f.models.listModels()).find((model) => model.id === 'unknown');
    assert.equal(unknownAfter?.chatOptIn, true);
    assert.equal(unknownAfter?.enabled, false);
    // chatOptIn never clears a cooldown or changes health state.
    const healthAfterOpt = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'upstream-unknown'),
    );
    assert.equal(healthAfterOpt?.status, 'rate_limited');
    assert.equal(healthAfterOpt?.cooldownUntilMs, f.clock() + 45_000);
    const optOff = await s.post('/management/v1/registered-models/chat-opt-in', {
      id: 'unknown',
      expectedRevision: optOnBody.revision,
      enabled: false,
    });
    assert.equal(optOff.status, 200);
    const optOffBody = (await optOff.json()) as { revision: string; chatOptIn: boolean };
    assert.equal(optOffBody.chatOptIn, false);
    assert.notEqual(optOffBody.revision, optOnBody.revision);
    assert.equal(
      (await f.models.listModels()).find((model) => model.id === 'unknown')?.chatOptIn,
      undefined,
    );

    // Provider-declared non-chat models can never be opted in.
    await f.models.recordClassifications('one', [
      {
        id: 'declared-image',
        modality: 'image',
        classificationSource: 'provider',
        outputModalities: ['image'],
        supportedEndpoints: [],
      },
    ]);
    await f.connection.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,1000)',
      [
        'declared',
        'one',
        JSON.stringify({
          id: 'declared',
          accountId: 'one',
          upstreamModelId: 'declared-image',
          basePath: '/v1',
          enabled: true,
          capabilities: ['text'],
          maxInputTokens: 32768,
          maxOutputTokens: 4096,
          liabilityCeilingUsd: '1',
          timeoutMs: 30000,
        }),
      ],
    );
    const declaredRevision = await revisionOf(f, 'declared');
    const blockedOpt = await s.post('/management/v1/registered-models/chat-opt-in', {
      id: 'declared',
      expectedRevision: declaredRevision,
      enabled: true,
    });
    assert.equal(blockedOpt.status, 400);
    assert.equal(
      ((await blockedOpt.json()) as { reason: string }).reason,
      'model_modality_unsupported',
    );

    const audit = await f.connection.query(
      'SELECT operation, resource_id, outcome FROM self_service_management_audit ORDER BY event_id',
      [],
    );
    const rows = audit.rows as { operation: string; resource_id: string | null; outcome: string }[];
    assert.ok(
      rows.some(
        (row) =>
          row.operation === 'registered-models-reset-health' &&
          row.outcome === 'allowed' &&
          row.resource_id === 'm1',
      ),
    );
    assert.ok(
      rows.some(
        (row) => row.operation === 'registered-models-reset-health' && row.outcome === 'conflict',
      ),
    );
    assert.ok(
      rows.some(
        (row) => row.operation === 'registered-models-reset-health' && row.outcome === 'invalid',
      ),
    );
    assert.ok(
      rows.some(
        (row) => row.operation === 'registered-models-chat-opt-in' && row.outcome === 'allowed',
      ),
    );
    assert.ok(
      rows.some(
        (row) => row.operation === 'registered-models-chat-opt-in' && row.outcome === 'conflict',
      ),
    );
  } finally {
    await f.close();
  }
});

test('probe endpoint enforces CSRF/origin/strict confirmation, captures upstream outcome, records single usage and audits every outcome', async () => {
  const f = await fixture();
  try {
    const model = await createModel(f, 'm1');
    const s = await f.session();
    const payload = {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    };
    assert.equal(
      (
        await s.post('/management/v1/registered-models/probe', payload, {
          'x-csrf-token': 'wrong',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await s.post('/management/v1/registered-models/probe', payload, {
          origin: 'https://evil.example.com',
        })
      ).status,
      403,
    );
    for (const bad of [
      { ...payload, confirmBillingRisk: false },
      { ...payload, confirmBillingRisk: 'true' },
      { id: 'm1', expectedRevision: model.revision },
      { ...payload, url: 'https://api.example.com/v1/chat/completions' },
      { ...payload, prompt: 'private prompt' },
      { id: 'm1', expectedRevision: '0'.repeat(64), confirmBillingRisk: true },
    ]) {
      const response = await s.post('/management/v1/registered-models/probe', bad);
      assert.ok(
        [400, 409].includes(response.status),
        JSON.stringify({ bad, status: response.status }),
      );
      assert.equal(f.upstream.calls.length, 0);
    }
    assert.equal(
      (
        await s.post('/management/v1/registered-models/probe', {
          ...payload,
          expectedRevision: '0'.repeat(64),
        })
      ).status,
      409,
    );
    // Body is not routed to Playground.
    const fallthrough = await s.post('/management/v1/registered-models/probe', {
      model: 'm1',
      messages: [{ role: 'user', content: 'Hello' }],
    });
    assert.equal(fallthrough.status, 400);
    assert.equal(f.upstream.calls.length, 0);

    const ok = await s.post('/management/v1/registered-models/probe', payload);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as {
      id: string;
      health: { status: string; reasonCode: string; httpStatus: number; lastCheckedAtMs: number };
      outcome: {
        status: string;
        reasonCode: string;
        httpStatus: number;
        cooldownUntilMs: number | null;
      };
    };
    assert.equal(body.id, 'm1');
    assert.equal(body.health.status, 'ok');
    assert.equal(body.health.reasonCode, 'http_200');
    assert.equal(body.health.httpStatus, 200);
    assert.equal(body.health.lastCheckedAtMs, f.clock());
    assert.equal(body.outcome.status, 'ok');
    assert.equal(body.outcome.cooldownUntilMs, null);
    assert.equal(f.upstream.calls.length, 1);
    const sent = JSON.parse(f.upstream.calls[0]!.body) as {
      model: string;
      max_tokens: number;
      messages: { role: string; content: string }[];
    };
    assert.equal(sent.model, 'upstream-m1');
    assert.equal(sent.max_tokens, 1);
    assert.deepEqual(sent.messages, [{ role: 'user', content: 'ping' }]);
    assert.equal(f.upstream.calls[0]!.servername, 'api.cerebras.ai');
    const exported = JSON.stringify(body);
    assert.ok(!exported.includes('synthetic-provider-secret'));
    assert.ok(!exported.includes('api.example.com'));

    const state = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'upstream-m1'),
    );
    assert.equal(state?.status, 'ok');
    assert.equal(state?.lastSource, 'probe');
    assert.equal(state?.reasonCode, 'http_200');
    const events = await f.connection.query(
      'SELECT status, reason_code, http_status FROM model_health_probe_events',
      [],
    );
    assert.equal(events.rows.length, 1);
    assert.deepEqual(events.rows[0], { status: 'ok', reason_code: 'http_200', http_status: 200 });
    const usage = await f.connection.query(
      "SELECT count(*)::int AS count FROM usage_records WHERE principal_id='user:admin'",
      [],
    );
    assert.equal((usage.rows[0] as { count: number }).count, 1);
    const liabilities = await f.connection.query(
      "SELECT count(*)::int AS count FROM self_service_attempt_liabilities WHERE provider_id='one'",
      [],
    );
    assert.equal((liabilities.rows[0] as { count: number }).count, 1);
    const audit = await f.connection.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='registered-models-probe' ORDER BY event_id",
      [],
    );
    const outcomes = (audit.rows as { outcome: string }[]).map((row) => row.outcome);
    assert.ok(outcomes.includes('allowed'));
    assert.ok(outcomes.includes('invalid'));
    assert.ok(outcomes.includes('conflict'));
    const attemptAudit = await f.connection.query(
      "SELECT count(*)::int AS count FROM gateway_audit_events WHERE kind='attempt' AND request_id IS NOT NULL",
      [],
    );
    assert.ok((attemptAudit.rows[0] as { count: number }).count >= 1);

    // Model-level IAM Deny on the probe principal returns 403 and never calls upstream.
    await f.connection.query(
      "UPDATE iam_policies SET statements=$1::jsonb,version='v2' WHERE policy_id='admin'",
      [
        JSON.stringify([
          { effect: 'Allow', actions: ['routing:*', 'llm:UseProvider'], resources: ['*'] },
          { effect: 'Deny', actions: ['llm:InvokeModel'], resources: ['model:m1'] },
        ]),
      ],
    );
    const callsBefore = f.upstream.calls.length;
    const denied = await s.post('/management/v1/registered-models/probe', payload);
    assert.equal(denied.status, 403);
    assert.equal(f.upstream.calls.length, callsBefore);
    const deniedAudit = await f.connection.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='registered-models-probe' ORDER BY event_id DESC LIMIT 1",
      [],
    );
    assert.equal((deniedAudit.rows[0] as { outcome: string }).outcome, 'denied');
  } finally {
    await f.close();
  }
});

test('probe records sanitized non-chat failure, bypasses only target cooldown, and never leaks raw upstream text', async () => {
  const f = await fixture();
  try {
    const model = await createModel(f, 'm1');
    await seedHealth(f, {
      modelId: 'upstream-m1',
      status: 'rate_limited',
      cooldownUntilMs: f.clock() + 120_000,
      reasonCode: 'http_429',
      httpStatus: 429,
      checkedAtMs: f.clock() - 1000,
    });
    f.upstream.reply = () => ({
      status: 422,
      body: JSON.stringify({ error: { message: 'Not a chat model; raw sk-secret-value' } }),
    });
    const s = await f.session();
    const response = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      health: { status: string; reasonCode: string; cooldownUntilMs: number | null };
      outcome: { status: string; reasonCode: string; httpStatus: number };
    };
    // The target's own cooldown did not block the probe.
    assert.equal(f.upstream.calls.length, 1);
    assert.equal(body.outcome.status, 'non_chat');
    assert.equal(body.outcome.reasonCode, 'modality_mismatch');
    assert.equal(body.outcome.httpStatus, 422);
    assert.ok(body.health.cooldownUntilMs !== null && body.health.cooldownUntilMs > f.clock());
    const text = JSON.stringify(body);
    assert.ok(!text.includes('sk-secret-value'));
    assert.ok(!text.includes('Not a chat model'));
    const state = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'upstream-m1'),
    );
    assert.equal(state?.status, 'non_chat');
    assert.equal(state?.reasonCode, 'modality_mismatch');
    assert.equal(state?.lastSource, 'probe');
    const history = (
      await f.connection.query(
        'SELECT status, reason_code FROM model_health_probe_events ORDER BY event_id DESC LIMIT 1',
        [],
      )
    ).rows[0] as { status: string; reason_code: string };
    assert.deepEqual(history, { status: 'non_chat', reason_code: 'modality_mismatch' });
  } finally {
    await f.close();
  }
});

test('probe preflight rejects read-only or partial health storage and rolls back state when history fails', async () => {
  const f = await fixture();
  try {
    const model = await createModel(f, 'm1');
    const role = `probe_storage_${Date.now()}`;
    await f.exec(`
      CREATE ROLE ${role};
      GRANT USAGE ON SCHEMA public TO ${role};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role};
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${role};
      REVOKE UPDATE ON model_health_state FROM ${role};
    `);
    const roleConnection = {
      query: (sql: string, params: readonly unknown[]) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return tx.query(sql, params);
        }),
      transaction: (callback: Parameters<typeof f.connection.transaction>[0]) =>
        f.connection.transaction(async (tx) => {
          await tx.exec(`SET LOCAL ROLE ${role}`);
          return callback(tx);
        }),
    };
    const roleModels = createSelfServiceModels({
      connection: roleConnection as never,
      wrappingKeyFile: f.keyFile,
      now: () => f.clock(),
    });
    const roleRuntime = f.runtimeFor({
      connection: roleConnection as never,
      models: roleModels,
    });
    const s = await f.session(roleRuntime, roleModels);
    const rejected = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(rejected.status, 503);
    assert.equal(f.upstream.calls.length, 0);
    const resetRejected = await s.post('/management/v1/registered-models/reset-health', {
      id: 'm1',
      expectedRevision: model.revision,
    });
    assert.equal(resetRejected.status, 503);

    await f.exec(`
      GRANT UPDATE ON model_health_state TO ${role};
      REVOKE INSERT ON model_health_probe_events FROM ${role};
    `);
    const missingEventsGrant = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(missingEventsGrant.status, 503);
    assert.equal(f.upstream.calls.length, 0);

    // Full privileges but atomic state+history rollback if the history insert fails.
    await f.exec(`
      GRANT INSERT ON model_health_probe_events TO ${role};
      CREATE FUNCTION reject_probe_history() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'history failure'; END;
      $$ LANGUAGE plpgsql;
      CREATE TRIGGER reject_probe_history BEFORE INSERT ON model_health_probe_events
        FOR EACH ROW EXECUTE FUNCTION reject_probe_history();
    `);
    const s2 = await f.session();
    const failed = await s2.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(failed.status, 503);
    const rows = await f.connection.query(
      "SELECT count(*)::int AS count FROM model_health_state WHERE model_id='upstream-m1'",
      [],
    );
    assert.equal((rows.rows[0] as { count: number }).count, 0);
  } finally {
    await f.close();
  }
});

test('probe serializes per account, revalidates queued targets after bind changes, supports cancellation, and throttles', async () => {
  const f = await fixture();
  try {
    const m1 = await createModel(f, 'm1');
    const m2 = await createModel(f, 'm2');
    let releaseFirst: (() => void) | undefined;
    const firstReached = new Promise<void>((resolve) => {
      f.upstream.reply = (modelId) => {
        if (modelId === 'upstream-m1') {
          resolve();
          return new Promise<UpstreamReply>((release) => {
            releaseFirst = () =>
              release({
                status: 200,
                body: JSON.stringify({
                  id: 'x',
                  object: 'chat.completion',
                  created: 1,
                  model: modelId,
                  choices: [
                    {
                      index: 0,
                      message: { role: 'assistant', content: 'ok' },
                      finish_reason: 'stop',
                    },
                  ],
                  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
                }),
              });
          });
        }
        return {
          status: 200,
          body: JSON.stringify({
            id: 'x',
            object: 'chat.completion',
            created: 1,
            model: modelId,
            choices: [
              { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
        };
      };
    });
    const s = await f.session();
    const first = s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: m1.revision,
      confirmBillingRisk: true,
    });
    await firstReached;
    const second = s.post('/management/v1/registered-models/probe', {
      id: 'm2',
      expectedRevision: m2.revision,
      confirmBillingRisk: true,
    });
    // Let the second request finish initial validation and queue behind the first account slot.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await f.connection.query(
      "UPDATE self_service_registered_models SET definition=jsonb_set(definition,'{upstreamModelId}',to_jsonb('rebound-upstream'::text)), updated_at_ms=updated_at_ms+1 WHERE model_id='m2'",
      [],
    );
    releaseFirst?.();
    const firstResponse = await first;
    assert.equal(firstResponse.status, 200);
    const secondResponse = await second;
    assert.equal(secondResponse.status, 409);
    assert.equal(
      ((await secondResponse.json()) as { reason: string }).reason,
      'model_revision_conflict',
    );
    assert.equal(
      (f.upstream.calls as { body: string }[]).filter((call) => call.body.includes('upstream-m2'))
        .length,
      0,
    );
    const m2Health = await f.connection.query(
      "SELECT count(*)::int AS count FROM model_health_state WHERE model_id LIKE '%m2%'",
      [],
    );
    assert.equal((m2Health.rows[0] as { count: number }).count, 0);

    // AbortSignal before dispatch produces a cancelled result, no upstream call, and no health write.
    const aborted = new AbortController();
    aborted.abort();
    const cancelled = await f.runtime.probeModel({
      principal: {
        id: 'user:admin',
        active: true,
        credentialId: 'management-session',
        statements: [{ effect: 'Allow', actions: ['*'], resources: ['*'] }],
        policyVersions: [{ id: 'admin', version: 'v1' }],
      },
      id: 'm1',
      expectedRevision: m1.revision,
      confirmBillingRisk: true,
      signal: aborted.signal,
      requestId: 'cancel-probe',
    });
    assert.equal(cancelled.cancelled, true);
    assert.equal(f.upstream.calls.length, 1);

    // Management admission window is 12 per minute per principal.
    for (let i = 0; i < 12; i += 1) {
      try {
        f.runtime.admitManagement('user:admin');
      } catch {
        // The window is full once earlier probe calls consumed admission.
      }
    }
    const throttled = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: m1.revision,
      confirmBillingRisk: true,
    });
    assert.equal(throttled.status, 429);
  } finally {
    await f.close();
  }
});

test('built-in management socket admits only bounded new health routes and does not fall through', async () => {
  let calls = 0;
  const handler = async (request: Request) => {
    calls += 1;
    assert.ok(request.method === 'POST' || request.method === 'GET');
    return Response.json({ ok: true });
  };
  const server = createBuiltinManagementServer(origin, handler, () => true);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const send = (path: string, body?: string, method = 'POST') =>
    new Promise<number>((resolve, reject) => {
      const text = body ?? '';
      const req = nodeRequest(
        {
          host: '127.0.0.1',
          port: address.port,
          path,
          method,
          headers: {
            host: 'management.example.com',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'same-origin',
            'sec-fetch-dest': 'empty',
            'x-iamrouter-management': '1',
            accept: 'application/json',
            ...(method === 'POST'
              ? {
                  'content-type': 'application/json',
                  origin,
                  'content-length': Buffer.byteLength(text),
                }
              : {}),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(text);
    });
  try {
    assert.equal(await send('/management/v1/registered-models/probe', '{}'), 200);
    assert.equal(await send('/management/v1/registered-models/reset-health', '{}'), 200);
    assert.equal(await send('/management/v1/registered-models/chat-opt-in', '{}'), 200);
    assert.equal(
      await send(
        '/management/v1/registered-models/probe',
        JSON.stringify({ pad: 'x'.repeat(4097) }),
      ),
      403,
    );
    assert.equal(await send('/management/v1/registered-models/probe', '', 'GET'), 403);
    assert.equal(calls, 3);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await f_close_noop();
  }
});

async function f_close_noop() {}

function conditionalFailConnection(
  base: SelfServiceRuntimePorts['connection'],
  shouldFail: (sql: string, params: readonly unknown[]) => boolean,
): SelfServiceRuntimePorts['connection'] {
  return {
    query: async (sql: string, params: readonly unknown[]) => {
      if (shouldFail(sql, params)) throw new Error('synthetic connection failure');
      return base.query(sql, params);
    },
    transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>): Promise<T> =>
      base.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql: string, params: readonly unknown[]) => {
            if (shouldFail(sql, params)) throw new Error('synthetic connection failure');
            return tx.query(sql, params);
          },
        }),
      ),
  };
}

test('probe propagates post-response usage and outcome-audit failures as 503 without false OK health or retry', async () => {
  for (const failureMode of ['usage-unavailable', 'outcome-audit-unavailable'] as const) {
    const f = await fixture();
    try {
      const model = await createModel(f, 'm1');
      const failingConnection = conditionalFailConnection(f.connection, (sql, params) => {
        if (failureMode === 'usage-unavailable') return sql.startsWith('INSERT INTO usage_records');
        return (
          sql.includes('gateway_audit_events') &&
          params.some(
            (param) => typeof param === 'string' && param.includes('"outcome":"succeeded"'),
          )
        );
      });
      const failingRuntime = f.runtimeFor({ connection: failingConnection });
      const s = await f.session(failingRuntime);
      const response = await s.post('/management/v1/registered-models/probe', {
        id: 'm1',
        expectedRevision: model.revision,
        confirmBillingRisk: true,
      });
      assert.equal(response.status, 503, failureMode);
      assert.equal(f.upstream.calls.length, 1, `${failureMode}: no second upstream request`);
      const state = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
        modelHealthKey('one', 'upstream-m1'),
      );
      assert.equal(state, undefined, `${failureMode}: no health write`);
      const events = await f.connection.query(
        'SELECT count(*)::int AS count FROM model_health_probe_events',
        [],
      );
      assert.equal((events.rows[0] as { count: number }).count, 0);
    } finally {
      await f.close();
    }
  }
});

test('malformed HTTP 200 probe body does not report OK or clear an existing cooldown', async () => {
  const f = await fixture();
  try {
    const model = await createModel(f, 'm1');
    const cooldownUntilMs = f.clock() + 86_400_000;
    await seedHealth(f, {
      modelId: 'upstream-m1',
      status: 'not_found',
      cooldownUntilMs,
      reasonCode: 'http_404',
      httpStatus: 404,
      checkedAtMs: f.clock() - 1000,
    });
    f.upstream.reply = () => ({ status: 200, body: '{"not":"a completion"}' });
    const s = await f.session();
    const response = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(response.status, 503);
    assert.equal(f.upstream.calls.length, 1);
    const state = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'upstream-m1'),
    );
    assert.equal(state?.status, 'not_found');
    assert.equal(state?.cooldownUntilMs, cooldownUntilMs);
    assert.equal(state?.reasonCode, 'http_404');
    assert.equal(state?.lastSource, 'runtime');
    const events = await f.connection.query(
      'SELECT count(*)::int AS count FROM model_health_probe_events',
      [],
    );
    assert.equal((events.rows[0] as { count: number }).count, 0);
  } finally {
    await f.close();
  }
});

test('probe maps local quota exhaustion to 429 without health writes while upstream 429 remains a recorded outcome', async () => {
  const f = await fixture();
  try {
    const model = await createModel(f, 'm1');
    await f.connection.query(
      "UPDATE management_provider_accounts SET quota_unit='RPD', quota_limit=1, quota_reset_policy='rolling_24h' WHERE account_id='one'",
      [],
    );
    await f.connection.query(
      "INSERT INTO self_service_attempt_liabilities(attempt_id,request_id,principal_id,model_id,provider_id,ceiling_usd,occurred_at_ms,quota_units) VALUES('pre','pre','user:admin','m1','one','1',$1,1)",
      [f.clock()],
    );
    const s = await f.session();
    const localDenied = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(localDenied.status, 429);
    assert.equal(f.upstream.calls.length, 0);
    const localHealth = await f.connection.query(
      "SELECT count(*)::int AS count FROM model_health_state WHERE model_id='upstream-m1'",
      [],
    );
    assert.equal((localHealth.rows[0] as { count: number }).count, 0);
    const localEvents = await f.connection.query(
      'SELECT count(*)::int AS count FROM model_health_probe_events',
      [],
    );
    assert.equal((localEvents.rows[0] as { count: number }).count, 0);
    const localAudit = await f.connection.query(
      "SELECT outcome FROM self_service_management_audit WHERE operation='registered-models-probe' ORDER BY event_id DESC LIMIT 1",
      [],
    );
    assert.equal((localAudit.rows[0] as { outcome: string }).outcome, 'denied');
    const managementAudit = await f.connection.query(
      "SELECT outcome FROM management_auth_audit WHERE operation='session' ORDER BY event_id DESC LIMIT 1",
      [],
    );
    assert.equal((managementAudit.rows[0] as { outcome: string }).outcome, 'throttled');

    await f.connection.query(
      "UPDATE management_provider_accounts SET quota_limit=NULL, quota_reset_policy=NULL WHERE account_id='one'",
      [],
    );
    f.upstream.reply = () => ({
      status: 429,
      body: JSON.stringify({ error: { message: 'provider rate limited' } }),
    });
    const upstreamLimited = await s.post('/management/v1/registered-models/probe', {
      id: 'm1',
      expectedRevision: model.revision,
      confirmBillingRisk: true,
    });
    assert.equal(upstreamLimited.status, 200);
    const body = (await upstreamLimited.json()) as {
      health: { status: string; reasonCode: string; httpStatus: number };
      outcome: { status: string; reasonCode: string; httpStatus: number };
    };
    assert.equal(body.outcome.status, 'rate_limited');
    assert.equal(body.outcome.reasonCode, 'http_429');
    assert.equal(body.outcome.httpStatus, 429);
    assert.equal(body.health.status, 'rate_limited');
    assert.equal(f.upstream.calls.length, 1);
    const upstreamHealth = (await createModelHealthStore(f.connection).getHealthMap(['one'])).get(
      modelHealthKey('one', 'upstream-m1'),
    );
    assert.equal(upstreamHealth?.status, 'rate_limited');
    assert.equal(upstreamHealth?.lastSource, 'probe');
    assert.equal(upstreamHealth?.reasonCode, 'http_429');
    const upstreamEvents = await f.connection.query(
      'SELECT status, reason_code FROM model_health_probe_events ORDER BY event_id DESC LIMIT 1',
      [],
    );
    assert.deepEqual(upstreamEvents.rows[0], { status: 'rate_limited', reason_code: 'http_429' });
  } finally {
    await f.close();
  }
});

test('probe preflight rejects an unverified B-only sibling before DNS when one verified pair exists', async () => {
  const f = await fixture();
  const originalCatalog = [...REVIEWED_FREE_MODEL_CATALOG];
  try {
    const pair = {
      providerKind: 'kilo' as const,
      upstreamModelId: 'kilo/verified-chat',
      basePath: '/api/gateway/v1',
      modality: 'chat' as const,
      origin: 'https://api.kilo.ai',
      catalogRevision: 'v0.16.91',
      recordedAt: '2026-12-29T09:22:43Z',
    };
    REVIEWED_FREE_MODEL_CATALOG.splice(0, REVIEWED_FREE_MODEL_CATALOG.length, pair);
    await f.addAccount({
      accountId: 'kilo-reviewed',
      providerKind: 'kilo',
      origin: 'https://api.kilo.ai',
      credential: 'synthetic-kilo-key',
    });
    const verified = (await f.models.writeModel(actor, {
      action: 'create',
      allowUnclassified: true,
      model: {
        id: 'verified-model',
        accountId: 'kilo-reviewed',
        upstreamModelId: pair.upstreamModelId,
        enabled: true,
      },
    })) as { id: string; revision: string };
    assert.match(verified.revision, /^[0-9a-f]{64}$/u);
    await f.connection.query(
      'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,1000)',
      [
        'unverified-sibling',
        'kilo-reviewed',
        JSON.stringify({
          id: 'unverified-sibling',
          accountId: 'kilo-reviewed',
          upstreamModelId: 'kilo/unverified-chat',
          basePath: '/api/gateway/v1',
          enabled: true,
          capabilities: ['text'],
          maxInputTokens: 32768,
          maxOutputTokens: 4096,
          liabilityCeilingUsd: '1',
          timeoutMs: 30000,
        }),
      ],
    );
    const siblingRevision = await revisionOf(f, 'unverified-sibling');
    let dns = 0;
    let contacts = 0;
    const runtime = createSelfServiceRuntime({
      connection: f.connection,
      models: f.models,
      wrappingKeyFile: f.keyFile,
      now: () => f.clock(),
      resolveHost: async () => {
        dns++;
        return [{ address: '8.8.8.8', family: 4 }];
      },
      httpsRequest: syntheticUpstream(() => {
        contacts++;
        return {
          status: 200,
          body: JSON.stringify({
            id: 'response',
            object: 'chat.completion',
            created: 1,
            model: 'kilo/unverified-chat',
            choices: [
              {
                index: 0,
                message: { role: 'assistant', content: 'unexpected' },
                finish_reason: 'stop',
              },
            ],
          }),
        };
      }),
    });
    const session = await f.session(runtime);
    const response = await session.post('/management/v1/registered-models/probe', {
      id: 'unverified-sibling',
      expectedRevision: siblingRevision,
      confirmBillingRisk: true,
    });
    assert.equal(response.status, 400);
    assert.equal(dns, 0);
    assert.equal(contacts, 0);
  } finally {
    REVIEWED_FREE_MODEL_CATALOG.splice(0, REVIEWED_FREE_MODEL_CATALOG.length, ...originalCatalog);
    await f.close();
  }
});
