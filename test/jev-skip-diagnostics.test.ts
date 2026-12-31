import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createConfiguredJevChoiceClient,
  type ManagementJevChoicePort,
} from '../src/gateway/builtin-management-jev-custody.ts';
import { createPostgresLiveGatewayBindings } from '../src/gateway/live-gateway-database-bindings.ts';
import { createPostgresBuiltinJevConfigStore } from '../src/gateway/postgres-builtin-jev-config.ts';
import {
  createSelfServiceRuntime,
  type SelfServiceRuntimePorts,
} from '../src/gateway/self-service-runtime.ts';
import { en, ko } from '../src/management/i18n/index.ts';
import {
  createPlaygroundSession,
  mountPlaygroundPanel,
  parsePlaygroundMarkdown,
} from '../src/management/playground-panel.ts';
import type { HttpsRequestPort } from '../src/providers/public-endpoint-network.ts';
import { createJevStrategy } from '../src/routing/owned-strategy.ts';
import { createValidatedJevTransport } from '../src/routing/sanhouse-choice.ts';
import {
  projectGatewayAuditEvent,
  validateOwnedAuditDetails,
} from '../src/shared/audit/event-projection.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';
import {
  actor,
  chatCompletion,
  selfServiceFixture,
  syntheticUpstream,
} from './helpers/self-service-fixture.ts';

const ALLOW_ALL = [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }];
const FAILURE_STAGES = [
  'config-read',
  'client-missing',
  'endpoint',
  'state',
  'shortlist',
  'target-resolution',
  'credential-snapshot',
  'credential-read',
  'request-setup',
  'transport',
  'response',
  'abort',
  'timeout',
  'unknown',
] as const;
type FailureStage = (typeof FAILURE_STAGES)[number];
type Fixture = Awaited<ReturnType<typeof selfServiceFixture>>;

const addedAccountFixtures = new WeakSet<Fixture>();
const routerGenerations = new WeakMap<Fixture, number>();
async function setupRoute(
  f: Fixture,
  options: {
    readonly routerId?: string;
    readonly strategy?: 'priority' | 'jev';
    readonly candidates: readonly {
      readonly modelId: string;
      readonly priority?: number;
      readonly capabilities?: readonly ('text' | 'tools')[];
    }[];
  },
) {
  if (!addedAccountFixtures.has(f)) {
    await f.addAccount({ accountId: 'one' });
    addedAccountFixtures.add(f);
  }
  const routerId = options.routerId ?? 'router/jev-skip';
  await f.service.writeModel(actor, {
    action: 'activate',
    allowUnclassified: true,
    models: options.candidates.map((candidate) => ({
      id: candidate.modelId,
      accountId: 'one',
      upstreamModelId: `claude/${candidate.modelId}`,
      ...(candidate.capabilities === undefined ? {} : { capabilities: candidate.capabilities }),
    })),
  });
  const generation = routerGenerations.get(f) ?? 0;
  await f.service.saveRouters(actor, {
    expectedGeneration: generation,
    routers: [
      {
        id: routerId,
        strategy: options.strategy ?? 'jev',
        maxAttempts: Math.max(2, options.candidates.length),
        totalTimeoutMs: 5000,
        candidates: options.candidates.map((candidate) => ({
          modelId: candidate.modelId,
          priority: candidate.priority ?? 0,
          weight: 1,
        })),
      },
    ],
  });
  routerGenerations.set(f, generation + 1);
  return routerId;
}

function runtimeFor(
  f: Fixture,
  options: {
    readonly connection?: SelfServiceRuntimePorts['connection'];
    readonly loadJevChoice?: SelfServiceRuntimePorts['loadJevChoice'];
    readonly jevChoice?: ManagementJevChoicePort;
    readonly httpsRequest?: HttpsRequestPort;
    readonly resolveHost?: SelfServiceRuntimePorts['resolveHost'];
    readonly routingQualityEnforcementEnabled?: boolean;
  } = {},
) {
  return createSelfServiceRuntime({
    connection: options.connection ?? f.connection,
    models: f.service,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
    resolveHost: options.resolveHost ?? (async () => [{ address: '8.8.8.8', family: 4 }]),
    ...(options.loadJevChoice === undefined ? {} : { loadJevChoice: options.loadJevChoice }),
    ...(options.jevChoice === undefined ? {} : { jevChoice: options.jevChoice }),
    ...(options.httpsRequest === undefined ? {} : { httpsRequest: options.httpsRequest }),
    ...(options.routingQualityEnforcementEnabled === undefined
      ? {}
      : { routingQualityEnforcementEnabled: options.routingQualityEnforcementEnabled }),
  });
}

function providerCompletion(body: string) {
  const model = (JSON.parse(body) as { model: string }).model;
  return chatCompletion(model);
}

function waitForAbort(signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) resolve();
    else signal?.addEventListener('abort', () => resolve(), { once: true });
  });
}

function providerPort(): { port: HttpsRequestPort; calls: () => number } {
  let calls = 0;
  const port = syntheticUpstream(({ body }) => {
    calls++;
    return { status: 200, body: providerCompletion(body) };
  });
  return { port, calls: () => calls };
}

async function invokeRoute(
  f: Fixture,
  runtime: ReturnType<typeof createSelfServiceRuntime>,
  routerId: string,
  requestId: string,
  messages: readonly unknown[],
  extra: Record<string, unknown> = {},
  signal?: AbortSignal,
) {
  const principal = await f.principal(`user:${requestId}`, ALLOW_ALL);
  const route = await runtime.resolveRoute(routerId, principal);
  assert.ok(route, `route ${routerId}`);
  return runtime.invokeOwned({
    route,
    principal,
    requestId,
    request: { model: routerId, messages: messages as never, ...extra },
    signal: signal ?? new AbortController().signal,
  });
}

async function selectionDetails(f: Fixture, requestId: string) {
  const rows = await f.connection.query(
    "SELECT details FROM gateway_audit_events WHERE request_id=$1 AND kind='owned-selection'",
    [requestId],
  );
  assert.equal(rows.rows.length, 1);
  return (rows.rows[0] as { details: Record<string, unknown> }).details;
}

async function startedDetails(f: Fixture, requestId: string) {
  const rows = await f.connection.query(
    "SELECT details FROM gateway_audit_events WHERE request_id=$1 AND kind='owned-selection-started'",
    [requestId],
  );
  assert.equal(rows.rows.length, 1);
  return (rows.rows[0] as { details: Record<string, unknown> }).details;
}

function sanhouseResponse(options: readonly string[], selectedIndex = 0) {
  return Response.json({
    model: 'dhtocks/malkuth-2b',
    index: selectedIndex,
    choice: options[selectedIndex] ?? options[0],
    probabilities: options.map((_option, index) =>
      index === selectedIndex ? 0.9 : 0.1 / Math.max(1, options.length - 1),
    ),
    license: 'CC-BY-NC-4.0',
    commercial_use_authorized: false,
    action_authorization: false,
    probabilities_calibrated: false,
    truncated: false,
  });
}

async function storedJevConfig(f: Fixture, options: { readonly timeoutMs?: number } = {}) {
  await f.exec(
    await readFile(new URL('../contracts/sql/management-jev-config.sql', import.meta.url), 'utf8'),
  );
  const store = createPostgresBuiltinJevConfigStore({
    connection: f.connection,
    wrappingKeyFile: f.keyFile,
    now: () => 1000,
  });
  await store.put(actor, {
    enabled: true,
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    token: 'synthetic-jev-token',
    model: null,
    timeoutMs: options.timeoutMs ?? 3000,
    defaultSharePrompt: false,
  });
  return store;
}

function jevRequestHandler(
  handle: (
    options: Parameters<HttpsRequestPort>[0],
    receive: Parameters<HttpsRequestPort>[1],
  ) => ClientRequest,
  provider: { port: HttpsRequestPort; calls: () => number },
): HttpsRequestPort {
  return (options, receive) => {
    if (String(options.path) === '/v1/decisions') return handle(options, receive);
    return provider.port(options, receive);
  };
}

function responseWith(
  statusCode: number,
  chunks: readonly string[] = [],
  headers: IncomingMessage['headers'] = {},
): IncomingMessage {
  const response = new EventEmitter() as IncomingMessage;
  response.statusCode = statusCode;
  response.headers = headers;
  response.destroy = (() => response) as IncomingMessage['destroy'];
  queueMicrotask(() => {
    for (const chunk of chunks) response.emit('data', Buffer.from(chunk));
    response.emit('end');
  });
  return response;
}

test('self-service skips label single-candidate and tool-continuation without jev-error or loader/transport calls', async () => {
  const cases = [
    {
      name: 'two admitted candidates narrowing to one priority',
      routerId: 'router/skip-narrow',
      candidates: [
        { modelId: 'primary', priority: 0 },
        { modelId: 'backup', priority: 1 },
      ],
      messages: [{ role: 'user', content: 'Hello' }],
      outcome: 'single-candidate',
      jevCandidateCount: 1,
      expectedCandidate: 'primary',
    },
    {
      name: 'literal singleton',
      routerId: 'router/skip-singleton',
      candidates: [{ modelId: 'only', priority: 0 }],
      messages: [{ role: 'user', content: 'Hello' }],
      outcome: 'single-candidate',
      jevCandidateCount: 1,
      expectedCandidate: 'only',
    },
    {
      name: 'tool continuation with multiple candidates',
      routerId: 'router/skip-tool-multi',
      candidates: [
        { modelId: 'tool-primary', priority: 0, capabilities: ['text', 'tools'] as const },
        { modelId: 'tool-backup', priority: 0, capabilities: ['text', 'tools'] as const },
      ],
      messages: [
        { role: 'user', content: 'Run tests' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'run', arguments: '{}' } },
          ],
        },
        { role: 'tool', content: 'all green', tool_call_id: 'call_1' },
      ],
      outcome: 'tool-continuation',
      jevCandidateCount: 2,
      expectedCandidate: 'tool-backup',
    },
    {
      name: 'tool continuation with a single candidate keeps tool precedence',
      routerId: 'router/skip-tool-single',
      candidates: [{ modelId: 'tool-only', priority: 0, capabilities: ['text', 'tools'] as const }],
      messages: [
        { role: 'user', content: 'Run tests' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [
            { id: 'call_1', type: 'function', function: { name: 'run', arguments: '{}' } },
          ],
        },
        { role: 'tool', content: 'all green', tool_call_id: 'call_1' },
      ],
      outcome: 'tool-continuation',
      jevCandidateCount: 1,
      expectedCandidate: 'tool-only',
    },
  ] as const;
  for (const [index, scenario] of cases.entries()) {
    const f = await selfServiceFixture();
    try {
      const routerId = await setupRoute(f, {
        routerId: scenario.routerId,
        candidates: scenario.candidates,
      });
      let loaderCalls = 0;
      let decideCalls = 0;
      const jevChoice: ManagementJevChoicePort = {
        origin: 'https://jev.sanhouse.kr',
        decide: async () => {
          decideCalls++;
          return { outcome: 'selected', choice: 'backup', fallbackStrategy: 'priority' };
        },
      };
      const loader: SelfServiceRuntimePorts['loadJevChoice'] = async () => {
        loaderCalls++;
        return jevChoice;
      };
      const provider = providerPort();
      const runtime = runtimeFor(f, { loadJevChoice: loader, httpsRequest: provider.port });
      const requestId = `req-skip-${index}`;
      const result = await invokeRoute(f, runtime, routerId, requestId, scenario.messages);
      assert.equal(result.status, 'invoked', JSON.stringify(result));
      assert.equal(
        result.status === 'invoked' ? result.candidate.id : '',
        scenario.expectedCandidate,
      );
      assert.equal(loaderCalls, 0, scenario.name);
      assert.equal(decideCalls, 0, scenario.name);
      assert.equal(provider.calls(), 1, scenario.name);

      const started = await startedDetails(f, requestId);
      assert.equal((started.candidateIds as readonly unknown[]).length, scenario.candidates.length);

      const details = await selectionDetails(f, requestId);
      assert.equal(details.selection, 'deterministic-fallback', scenario.name);
      assert.equal(details.jevFallbackReason, scenario.outcome, scenario.name);
      assert.equal(details.jevCandidateCount, scenario.jevCandidateCount, scenario.name);
      assert.equal(details.jevFailureStage, undefined, scenario.name);
      assert.equal(details.latencyMs, undefined, scenario.name);
      assert.equal(details.minProbability, undefined, scenario.name);
      assert.equal(details.minMargin, undefined, scenario.name);
      assert.equal(details.jevHttpStatus, undefined, scenario.name);
      assert.equal(details.shortlist, undefined, scenario.name);
      assert.equal(details.selectionOptions, undefined, scenario.name);

      const trace = runtime.trace(requestId, true);
      assert.equal(trace?.jev?.outcome, scenario.outcome, scenario.name);
      assert.equal(trace?.jev?.fallbackReason, scenario.outcome, scenario.name);
      assert.equal(trace?.jev?.jevCandidateCount, scenario.jevCandidateCount, scenario.name);
      assert.equal(trace?.jev?.latencyMs, undefined, scenario.name);
      assert.equal(trace?.jev?.thresholds, undefined, scenario.name);
      assert.equal(trace?.jev?.jevFailureStage, undefined, scenario.name);
    } finally {
      await f.close();
    }
  }
});

test('Playground renders neutral skip copy in EN/KO and suppresses historical jev-error skip labels', async () => {
  for (const locale of ['en', 'ko'] as const) {
    const dictionary = locale === 'en' ? en : ko;
    for (const outcome of ['single-candidate', 'tool-continuation'] as const) {
      for (const fallbackReason of [outcome, 'jev-error']) {
        const fixture = await uiFixture({ locale });
        try {
          await flushUi();
          fixture.choose('router/jev');
          fixture.next(
            200,
            answer('ok', {
              trace: {
                strategy: 'jev',
                maxAttempts: 4,
                totalTimeoutMs: 60000,
                totalDurationMs: 10,
                excluded: [],
                attempts: [attempt('one')],
                jev: { outcome, choice: null, fallbackReason },
              },
            }),
          );
          await fixture.say('Hi');
          fixture.click('details:1');
          const page = fixture.text();
          const skipKey = `playground.jevSkip.${outcome}` as 'playground.jevSkip.single-candidate';
          assert.ok(
            page.includes(dictionary[skipKey]),
            `${locale}/${outcome}/${fallbackReason}: ${page}`,
          );
          assert.equal(
            page.includes(dictionary['playground.jevNoChoice']),
            false,
            `${locale}/${outcome}/${fallbackReason}`,
          );
          assert.equal(
            page.includes(dictionary['playground.jevReason.jev-error']),
            false,
            `${locale}/${outcome}/${fallbackReason}`,
          );
          assert.deepEqual(fixture.missing, []);
        } finally {
          fixture.dispose();
        }
      }
    }
  }
});

test('full-fit and capped compact shortlists persist jevCandidateCount and shortlistCount', async () => {
  const full = await selfServiceFixture();
  try {
    const routerId = await setupRoute(full, {
      routerId: 'router/full-fit',
      candidates: [
        { modelId: 'full-a', priority: 0 },
        { modelId: 'full-b', priority: 0 },
      ],
    });
    let network = 0;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_url, init) => {
        network++;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { options: string[] };
        return sanhouseResponse(parsed.options);
      },
    });
    const provider = providerPort();
    const runtime = runtimeFor(full, { jevChoice, httpsRequest: provider.port });
    const result = await invokeRoute(full, runtime, routerId, 'req-full-fit', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(network, 1);
    const details = await selectionDetails(full, 'req-full-fit');
    assert.equal(details.selection, 'strategy');
    assert.equal(details.jevCandidateCount, 2);
    assert.equal(details.shortlistCount, 2);
    assert.equal(details.shortlist, undefined);
    assert.equal(details.jevFailureStage, undefined);
    const selectionOptions = details.selectionOptions as
      | {
          readonly version?: number;
          readonly optionIds?: readonly string[];
          readonly options?: readonly unknown[];
          readonly selectedIndex?: number | null;
        }
      | undefined;
    assert.equal(selectionOptions?.version, 3);
    assert.deepEqual(selectionOptions?.optionIds, ['A', 'B']);
    assert.equal(selectionOptions?.options?.length, 2);
    assert.equal(selectionOptions?.selectedIndex, 0);
    const trace = runtime.trace('req-full-fit', true);
    assert.equal(trace?.jev?.jevCandidateCount, 2);
    assert.equal(trace?.jev?.shortlistCount, 2);
  } finally {
    await full.close();
  }

  const capped = await selfServiceFixture();
  try {
    const ids = Array.from({ length: 10 }, (_, index) => `cap-${index}`);
    const routerId = await setupRoute(capped, {
      routerId: 'router/capped',
      candidates: ids.map((modelId) => ({ modelId, priority: 0 })),
    });
    let network = 0;
    const jevChoice = createConfiguredJevChoiceClient({
      endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
      resolveToken: async () => 'synthetic-token',
      fetcher: async (_url, init) => {
        network++;
        const parsed = JSON.parse(String(init?.body ?? '{}')) as { options: string[] };
        assert.ok(parsed.options.length >= 2 && parsed.options.length <= 8);
        return sanhouseResponse(parsed.options);
      },
    });
    const provider = providerPort();
    const runtime = runtimeFor(capped, { jevChoice, httpsRequest: provider.port });
    const result = await invokeRoute(capped, runtime, routerId, 'req-capped', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(network, 1);
    const details = await selectionDetails(capped, 'req-capped');
    assert.equal(details.jevCandidateCount, 10);
    assert.equal(details.shortlistCount, 6);
    assert.deepEqual(details.shortlist, {
      eligibleCount: 10,
      shortlistedCount: 6,
      omittedCount: 4,
      reason: 'candidate-and-state-limit',
    });
    const cappedSelectionOptions = details.selectionOptions as
      | { readonly version?: number; readonly optionIds?: readonly string[] }
      | undefined;
    assert.deepEqual(cappedSelectionOptions?.optionIds, [...'ABCDEF']);
    assert.equal(cappedSelectionOptions?.version, 3);
  } finally {
    await capped.close();
  }
});

test('failure stages cover config-read, client-missing, endpoint, target-resolution, credential-snapshot and credential-read', async () => {
  const configRead = await selfServiceFixture();
  try {
    const routerId = await setupRoute(configRead, {
      routerId: 'router/config-read',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(configRead);
    const provider = providerPort();
    const connection: SelfServiceRuntimePorts['connection'] = {
      query: async (sql, params) => {
        if (sql.includes("to_regclass('management_jev_config')"))
          throw new Error('private database detail');
        return configRead.connection.query(sql, params);
      },
      transaction: (callback) => configRead.connection.transaction(callback),
    };
    const runtime = runtimeFor(configRead, { connection, httpsRequest: provider.port });
    const result = await invokeRoute(configRead, runtime, routerId, 'req-config-read', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(configRead, 'req-config-read');
    assert.equal(details.jevFallbackReason, 'jev-error');
    assert.equal(details.jevFailureStage, 'config-read');
    assert.equal(JSON.stringify(details).includes('private database detail'), false);
  } finally {
    await configRead.close();
  }

  const missing = await selfServiceFixture();
  try {
    const routerId = await setupRoute(missing, {
      routerId: 'router/client-missing',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    const runtime = runtimeFor(missing, {
      loadJevChoice: async () => undefined,
      httpsRequest: provider.port,
    });
    const result = await invokeRoute(missing, runtime, routerId, 'req-client-missing', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(missing, 'req-client-missing');
    assert.equal(details.jevFallbackReason, 'jev-error');
    assert.equal(details.jevFailureStage, 'client-missing');
  } finally {
    await missing.close();
  }

  const endpoint = await selfServiceFixture();
  try {
    const routerId = await setupRoute(endpoint, {
      routerId: 'router/endpoint',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(endpoint);
    await endpoint.connection.query(
      'UPDATE management_jev_config SET endpoint_url=$1 WHERE singleton=true',
      ['https://openrouter.ai/v1/decisions'],
    );
    const provider = providerPort();
    const runtime = runtimeFor(endpoint, { httpsRequest: provider.port });
    const result = await invokeRoute(endpoint, runtime, routerId, 'req-endpoint', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(endpoint, 'req-endpoint');
    assert.equal(details.jevFailureStage, 'endpoint');
  } finally {
    await endpoint.close();
  }

  const dns = await selfServiceFixture();
  try {
    const routerId = await setupRoute(dns, {
      routerId: 'router/dns',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(dns);
    const provider = providerPort();
    const runtime = runtimeFor(dns, {
      resolveHost: async (hostname) =>
        hostname === 'jev.sanhouse.kr'
          ? [{ address: '127.0.0.1', family: 4 }]
          : [{ address: '8.8.8.8', family: 4 }],
      httpsRequest: provider.port,
    });
    const result = await invokeRoute(dns, runtime, routerId, 'req-dns', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(dns, 'req-dns');
    assert.equal(details.jevFailureStage, 'target-resolution');
    assert.equal(details.selectionOptions, undefined);
    assert.equal(details.shortlistCount, 2);
  } finally {
    await dns.close();
  }

  const snapshot = await selfServiceFixture();
  try {
    const routerId = await setupRoute(snapshot, {
      routerId: 'router/snapshot',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(snapshot);
    const provider = providerPort();
    const connection: SelfServiceRuntimePorts['connection'] = {
      query: (sql, params) => snapshot.connection.query(sql, params),
      transaction: (callback) =>
        snapshot.connection.transaction((tx) =>
          callback({
            exec: async (sql) => {
              if (sql.includes('REPEATABLE READ')) throw new Error('private snapshot detail');
              return tx.exec(sql);
            },
            query: (sql, params) => tx.query(sql, params),
          }),
        ),
    };
    const runtime = runtimeFor(snapshot, { connection, httpsRequest: provider.port });
    const result = await invokeRoute(snapshot, runtime, routerId, 'req-snapshot', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(snapshot, 'req-snapshot');
    assert.equal(details.jevFailureStage, 'credential-snapshot');
  } finally {
    await snapshot.close();
  }

  const credential = await selfServiceFixture();
  try {
    const routerId = await setupRoute(credential, {
      routerId: 'router/credential',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(credential);
    await credential.connection.query(
      'DELETE FROM provider_credential_envelopes WHERE credential_ref=$1',
      ['jev-routing:default'],
    );
    const provider = providerPort();
    const runtime = runtimeFor(credential, { httpsRequest: provider.port });
    const result = await invokeRoute(credential, runtime, routerId, 'req-credential', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(credential, 'req-credential');
    assert.equal(details.jevFailureStage, 'credential-read');
    assert.equal(details.selectionOptions, undefined);
  } finally {
    await credential.close();
  }
});

test('failure stages cover request-setup, transport, redirect early status, 401, abort, timeout and unknown', async () => {
  const setup = await selfServiceFixture();
  try {
    const routerId = await setupRoute(setup, {
      routerId: 'router/request-setup',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(setup);
    const provider = providerPort();
    const port: HttpsRequestPort = (options, receive) => {
      if (String(options.path) === '/v1/decisions') throw new Error('private setup error');
      return provider.port(options, receive);
    };
    const runtime = runtimeFor(setup, { httpsRequest: port });
    const result = await invokeRoute(setup, runtime, routerId, 'req-request-setup', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(setup, 'req-request-setup');
    assert.equal(details.jevFailureStage, 'request-setup');
    assert.equal(details.selectionOptions, undefined);
    assert.equal(JSON.stringify(details).includes('private setup error'), false);
  } finally {
    await setup.close();
  }

  const transportError = await selfServiceFixture();
  try {
    const routerId = await setupRoute(transportError, {
      routerId: 'router/transport',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(transportError);
    const provider = providerPort();
    const port = jevRequestHandler((_options, _receive) => {
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => {
        queueMicrotask(() => request.emit('error', new Error('private connection error')));
        return request;
      }) as ClientRequest['end'];
      return request;
    }, provider);
    const runtime = runtimeFor(transportError, { httpsRequest: port });
    const result = await invokeRoute(transportError, runtime, routerId, 'req-transport', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(transportError, 'req-transport');
    assert.equal(details.jevFailureStage, 'transport');
    assert.equal((details.selectionOptions as { selectedIndex: unknown }).selectedIndex, null);
    assert.equal(details.jevHttpStatus, undefined);
  } finally {
    await transportError.close();
  }

  const redirect = await selfServiceFixture();
  try {
    const routerId = await setupRoute(redirect, {
      routerId: 'router/redirect',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(redirect);
    const provider = providerPort();
    let requests = 0;
    const port: HttpsRequestPort = jevRequestHandler((_options, receive) => {
      requests++;
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => {
        queueMicrotask(() => receive(responseWith(302)));
        return request;
      }) as ClientRequest['end'];
      return request;
    }, provider);
    const runtime = runtimeFor(redirect, { httpsRequest: port });
    const result = await invokeRoute(redirect, runtime, routerId, 'req-redirect', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(redirect, 'req-redirect');
    assert.equal(details.jevFailureStage, 'response');
    assert.equal(details.jevHttpStatus, 302);
    assert.equal(requests, 1);
  } finally {
    await redirect.close();
  }

  const unauthorized = await selfServiceFixture();
  try {
    const routerId = await setupRoute(unauthorized, {
      routerId: 'router/401',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(unauthorized);
    const provider = providerPort();
    const port: HttpsRequestPort = jevRequestHandler((_options, receive) => {
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => {
        queueMicrotask(() => receive(responseWith(401)));
        return request;
      }) as ClientRequest['end'];
      return request;
    }, provider);
    const runtime = runtimeFor(unauthorized, { httpsRequest: port });
    const result = await invokeRoute(unauthorized, runtime, routerId, 'req-401', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(unauthorized, 'req-401');
    assert.equal(details.jevFailureStage, 'response');
    assert.equal(details.jevHttpStatus, 401);
    assert.equal(details.jevFallbackReason, 'unauthorized');
  } finally {
    await unauthorized.close();
  }

  const aborted = await selfServiceFixture();
  try {
    const routerId = await setupRoute(aborted, {
      routerId: 'router/abort',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(aborted);
    const provider = providerPort();
    let started: () => void = () => {};
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const port: HttpsRequestPort = jevRequestHandler((_options, _receive) => {
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => {
        started();
        return request;
      }) as ClientRequest['end'];
      return request;
    }, provider);
    const runtime = runtimeFor(aborted, { httpsRequest: port });
    const controller = new AbortController();
    const pending = invokeRoute(
      aborted,
      runtime,
      routerId,
      'req-abort',
      [{ role: 'user', content: 'Hello' }],
      {},
      controller.signal,
    );
    await startedPromise;
    controller.abort();
    await pending;
    const details = await selectionDetails(aborted, 'req-abort');
    assert.equal(details.jevFailureStage, 'abort');
    assert.equal(details.jevFallbackReason, 'jev-error');
    assert.equal(typeof details.latencyMs, 'number');
    assert.equal(details.minProbability, 0.7);
    assert.equal(details.minMargin, 0.2);
  } finally {
    await aborted.close();
  }

  const timeout = await selfServiceFixture();
  try {
    const routerId = await setupRoute(timeout, {
      routerId: 'router/timeout',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    await storedJevConfig(timeout, { timeoutMs: 500 });
    const provider = providerPort();
    const port: HttpsRequestPort = jevRequestHandler((_options, _receive) => {
      const request = new EventEmitter() as ClientRequest;
      request.destroy = () => request;
      request.end = (() => request) as ClientRequest['end'];
      return request;
    }, provider);
    const runtime = runtimeFor(timeout, { httpsRequest: port });
    const result = await invokeRoute(timeout, runtime, routerId, 'req-timeout', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(timeout, 'req-timeout');
    assert.equal((details.selectionOptions as { selectedIndex: unknown }).selectedIndex, null);
    assert.equal(details.jevFailureStage, 'timeout');
    assert.equal(details.jevFallbackReason, 'timeout');
    assert.equal(details.jevHttpStatus, undefined);
    assert.equal(typeof details.latencyMs, 'number');
  } finally {
    await timeout.close();
  }

  const unknown = await selfServiceFixture();
  try {
    const routerId = await setupRoute(unknown, {
      routerId: 'router/unknown',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async () => {
        throw new Error('private unknown failure');
      },
    };
    const runtime = runtimeFor(unknown, { jevChoice, httpsRequest: provider.port });
    const result = await invokeRoute(unknown, runtime, routerId, 'req-unknown', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(unknown, 'req-unknown');
    assert.equal(details.jevFailureStage, 'unknown');
    assert.equal(JSON.stringify(details).includes('private unknown failure'), false);
  } finally {
    await unknown.close();
  }
});

test('outer deadline and caller cancellation discard late choices while preserving bounded observations', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRoute(f, {
      routerId: 'router/late-choice',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    let mode: 'timeout' | 'caller' | 'invalid-latency' | 'mismatched-shortlist' = 'timeout';
    let resolveStarted: () => void = () => {};
    let started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async ({ signal }) => {
        if (mode === 'caller') resolveStarted();
        await waitForAbort(signal);
        await Promise.resolve();
        if (mode === 'invalid-latency')
          return {
            outcome: 'selected',
            choice: 'b',
            fallbackStrategy: 'priority',
            latencyMs: Number.MAX_SAFE_INTEGER + 1,
            thresholds: { minProbability: 0.7, minMargin: 0.2 },
            minProbability: 0.7,
            minMargin: 0.2,
            httpStatus: 200,
            shortlistCount: 2,
          };
        if (mode === 'mismatched-shortlist')
          return {
            outcome: 'selected',
            choice: 'b',
            fallbackStrategy: 'priority',
            latencyMs: 17,
            thresholds: { minProbability: 0.7, minMargin: 0.2 },
            minProbability: 0.7,
            minMargin: 0.2,
            httpStatus: 200,
            shortlistCount: 1,
            shortlist: {
              eligibleCount: 2,
              shortlistedCount: 1,
              omittedCount: 1,
              reason: 'candidate-limit',
            },
          };
        return mode === 'timeout'
          ? {
              outcome: 'selected',
              choice: 'b',
              fallbackStrategy: 'priority',
              latencyMs: 17,
              thresholds: { minProbability: 0.7, minMargin: 0.2 },
              minProbability: 0.7,
              minMargin: 0.2,
              httpStatus: 200,
              shortlistCount: 2,
            }
          : {
              outcome: 'selected',
              choice: 'b',
              fallbackStrategy: 'priority',
              latencyMs: 5,
              minProbability: 0.7,
              minMargin: 0.2,
              httpStatus: 200,
              shortlistCount: 2,
            };
      },
    };
    const runtime = runtimeFor(f, { jevChoice, httpsRequest: provider.port });
    const result = await invokeRoute(f, runtime, routerId, 'req-late-choice', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    assert.equal(result.status === 'invoked' ? result.candidate.id : '', 'a');
    const details = await selectionDetails(f, 'req-late-choice');
    assert.equal(details.selection, 'deterministic-fallback');
    assert.equal(details.candidateId, 'a');
    assert.equal(details.jevFallbackReason, 'timeout');
    assert.equal(details.jevFailureStage, 'timeout');
    assert.equal(details.latencyMs, 17);
    assert.equal(details.minProbability, 0.7);
    assert.equal(details.minMargin, 0.2);
    assert.equal(details.jevHttpStatus, 200);
    assert.equal(details.shortlistCount, 2);
    const trace = runtime.trace('req-late-choice', true);
    assert.equal(trace?.jev?.outcome, 'timeout');
    assert.equal(trace?.jev?.choice, null);
    assert.equal(trace?.jev?.fallbackReason, 'timeout');
    assert.equal(trace?.jev?.jevFailureStage, 'timeout');
    assert.equal(trace?.jev?.latencyMs, 17);

    mode = 'caller';
    started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    const controller = new AbortController();
    const pending = invokeRoute(
      f,
      runtime,
      routerId,
      'req-abort-late-choice',
      [{ role: 'user', content: 'Hello' }],
      {},
      controller.signal,
    );
    await started;
    controller.abort();
    await pending;
    const abortDetails = await selectionDetails(f, 'req-abort-late-choice');
    assert.equal(abortDetails.selection, 'deterministic-fallback');
    assert.equal(abortDetails.candidateId, 'a');
    assert.equal(abortDetails.jevFallbackReason, 'jev-error');
    assert.equal(abortDetails.jevFailureStage, 'abort');
    assert.equal(abortDetails.latencyMs, 5);
    assert.equal(abortDetails.jevHttpStatus, 200);
    assert.equal(abortDetails.shortlistCount, 2);
    const abortTrace = runtime.trace('req-abort-late-choice', true);
    assert.equal(abortTrace?.jev?.outcome, 'error');
    assert.equal(abortTrace?.jev?.choice, null);
    assert.equal(abortTrace?.jev?.fallbackReason, 'jev-error');
    assert.equal(abortTrace?.jev?.jevFailureStage, 'abort');

    for (const invalidMode of ['invalid-latency', 'mismatched-shortlist'] as const) {
      mode = invalidMode;
      const requestId = `req-${invalidMode}`;
      const invalidResult = await invokeRoute(f, runtime, routerId, requestId, [
        { role: 'user', content: 'Hello' },
      ]);
      assert.equal(invalidResult.status, 'invoked', JSON.stringify(invalidResult));
      assert.equal(invalidResult.status === 'invoked' ? invalidResult.candidate.id : '', 'a');
      const invalidDetails = await selectionDetails(f, requestId);
      assert.equal(invalidDetails.selection, 'deterministic-fallback');
      assert.equal(invalidDetails.candidateId, 'a');
      assert.equal(invalidDetails.jevFallbackReason, 'timeout');
      assert.equal(invalidDetails.jevFailureStage, 'timeout');
      assert.equal(invalidDetails.minProbability, 0.7);
      assert.equal(invalidDetails.minMargin, 0.2);
      assert.equal(invalidDetails.jevHttpStatus, 200);
      if (invalidMode === 'invalid-latency') {
        assert.equal(invalidDetails.latencyMs, undefined);
        assert.equal(invalidDetails.shortlistCount, 2);
      } else {
        assert.equal(invalidDetails.latencyMs, 17);
        assert.equal(invalidDetails.shortlist, undefined);
        assert.equal(invalidDetails.shortlistCount, 1);
      }
      const invalidTrace = runtime.trace(requestId, true);
      assert.equal(invalidTrace?.jev?.outcome, 'timeout');
      assert.equal(invalidTrace?.jev?.fallbackReason, 'timeout');
      assert.equal(invalidTrace?.jev?.jevFailureStage, 'timeout');
      assert.equal(invalidTrace?.jev?.shortlist, undefined);
      if (invalidMode === 'invalid-latency') assert.equal(invalidTrace?.jev?.latencyMs, undefined);
    }
  } finally {
    await f.close();
  }
});

test('outer deadline normalizes abort-aware failure observations to timeout with diagnostics', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRoute(f, {
      routerId: 'router/deadline-normalize',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async ({ signal }) => {
        await waitForAbort(signal);
        await Promise.resolve();
        return {
          outcome: 'error',
          choice: null,
          fallbackStrategy: 'priority',
          fallbackReason: 'jev-error',
          jevFailureStage: 'abort',
          latencyMs: 23,
          thresholds: { minProbability: 0.7, minMargin: 0.2 },
          minProbability: 0.7,
          minMargin: 0.2,
          httpStatus: 200,
          shortlistCount: 2,
        };
      },
    };
    const runtime = runtimeFor(f, { jevChoice, httpsRequest: provider.port });
    const result = await invokeRoute(f, runtime, routerId, 'req-deadline-normalize', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(result.status, 'invoked', JSON.stringify(result));
    const details = await selectionDetails(f, 'req-deadline-normalize');
    assert.equal(details.selection, 'deterministic-fallback');
    assert.equal(details.jevFallbackReason, 'timeout');
    assert.equal(details.jevFailureStage, 'timeout');
    assert.equal(details.latencyMs, 23);
    assert.equal(details.minProbability, 0.7);
    assert.equal(details.minMargin, 0.2);
    assert.equal(details.jevHttpStatus, 200);
    assert.equal(details.shortlistCount, 2);
    const trace = runtime.trace('req-deadline-normalize', true);
    assert.equal(trace?.jev?.outcome, 'timeout');
    assert.equal(trace?.jev?.fallbackReason, 'timeout');
    assert.equal(trace?.jev?.jevFailureStage, 'timeout');
    assert.equal(trace?.jev?.latencyMs, 23);
    assert.equal(trace?.jev?.httpStatus, 200);
  } finally {
    await f.close();
  }
});

test('lazy request state tool continuation precedes singleton skip with zero fetch or credentials', async () => {
  let resolved = 0;
  let fetches = 0;
  const strategy = createJevStrategy({
    enabled: true,
    environment: 'research',
    resolveRequestState: () => {
      resolved++;
      return {
        signals: {
          hasTools: true,
          hasImage: false,
          messageCount: 2,
          estimatedContextTokens: 10,
          isToolContinuation: true,
        },
      };
    },
    fetchDecision: async () => {
      fetches++;
      throw new Error('must not fetch');
    },
  });
  const result = await strategy.selectDetailed?.([
    { id: 'only', priority: 0, providerId: 'p', upstreamModelId: 'm/only' },
  ]);
  assert.equal(resolved, 1);
  assert.equal(fetches, 0);
  assert.equal(result?.jevDecision?.outcome, 'tool-continuation');
  assert.equal(result?.jevDecision?.fallbackReason, 'tool-continuation');
  assert.equal(result?.jevDecision?.jevFailureStage, undefined);
});

test('shortlist and state failure stages are explicit and skip promotion does not add jevFailureStage', async () => {
  const duplicateFetch = async () => {
    calls++;
    return {};
  };
  let calls = 0;
  const duplicate = createJevStrategy({
    enabled: true,
    environment: 'research',
    compactChoice: true,
    fetchDecision: duplicateFetch,
  });
  const duplicated = await duplicate.selectDetailed?.([
    { id: 'a', priority: 0, providerId: 'p', upstreamModelId: 'm/a' },
    { id: 'a', priority: 0, providerId: 'p', upstreamModelId: 'm/b' },
  ]);
  assert.equal(calls, 0);
  assert.equal(duplicated?.jevDecision?.outcome, 'error');
  assert.equal(duplicated?.jevDecision?.fallbackReason, 'invalid-options');
  assert.equal(duplicated?.jevDecision?.jevFailureStage, 'shortlist');

  const skip = createJevStrategy({
    enabled: true,
    environment: 'research',
    requestState: {
      signals: {
        hasTools: true,
        hasImage: false,
        messageCount: 2,
        estimatedContextTokens: 10,
        isToolContinuation: true,
      },
    },
    fetchDecision: async () => {
      throw new Error('must not call');
    },
  });
  const toolSkip = await skip.selectDetailed?.([
    { id: 'a', priority: 0, providerId: 'p', upstreamModelId: 'm/a' },
  ]);
  assert.equal(toolSkip?.jevDecision?.outcome, 'tool-continuation');
  assert.equal(toolSkip?.jevDecision?.fallbackReason, 'tool-continuation');
  assert.equal(toolSkip?.jevDecision?.jevFailureStage, undefined);

  const transport = createValidatedJevTransport({
    endpointUrl: 'https://jev.sanhouse.kr/v1/decisions',
    resolveSecret: async () => 'synthetic',
    resolveHost: async () => [{ address: '8.8.8.8', family: 4 }],
  });
  const stages: FailureStage[] = [];
  await assert.rejects(
    transport(
      {
        state: { candidates: [], prompt: 'x'.repeat(1300) } as never,
        instruction: 'Choose',
        options: ['a', 'b'],
      },
      new AbortController().signal,
      undefined,
      ((stage: FailureStage) => stages.push(stage)) as never,
    ),
    { message: 'Jev decision unavailable' },
  );
  assert.deepEqual(stages, ['state']);
});

test('live gateway bindings report config-read, credential-snapshot and credential-read stages', async () => {
  const db = new PGlite();
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-jev-stage-'));
  const wrappingKeyFile = join(dir, 'keys.json');
  await writeFile(
    wrappingKeyFile,
    JSON.stringify({ version: 1, activeKeyId: 'wk1', keys: { wk1: '31'.repeat(32) } }),
    { mode: 0o600 },
  );
  try {
    for (const name of ['encrypted-provider-storage', 'management-jev-config'])
      await db.exec(
        await readFile(new URL(`../contracts/sql/${name}.sql`, import.meta.url), 'utf8'),
      );
    const rawConnection = {
      query: (sql: string, params: readonly unknown[] = []) => db.query(sql, [...params]),
      transaction: (
        callback: (tx: {
          exec: (sql: string) => Promise<unknown>;
          query: (sql: string, params?: readonly unknown[]) => Promise<unknown>;
        }) => Promise<unknown>,
      ) =>
        db.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params = []) => tx.query(sql, [...params]),
          }),
        ),
    };
    const encrypted = createEncryptedProviderStore(rawConnection as never, async () =>
      Buffer.from('31'.repeat(32), 'hex'),
    );
    await encrypted.put('binding:live-v1', 'wk1', '42'.repeat(32));
    await encrypted.put('provider:openai', 'wk1', 'synthetic-provider-secret');
    const store = createPostgresBuiltinJevConfigStore({
      connection: rawConnection as never,
      wrappingKeyFile,
      now: () => 1000,
    });
    await store.put(
      { actorId: 'operator', requestId: 'configure', policyVersions: [] },
      {
        enabled: true,
        endpointUrl: 'https://jev.synthetic.test/v1/decisions',
        token: 'synthetic-jev-token',
        model: null,
        timeoutMs: 1500,
        defaultSharePrompt: false,
      },
    );
    let failTransactions = false;
    const connection = {
      query: rawConnection.query,
      transaction: (callback: Parameters<typeof rawConnection.transaction>[0]) =>
        failTransactions
          ? Promise.reject(new Error('private transaction failure'))
          : rawConnection.transaction(callback),
    };
    const bindings = await createPostgresLiveGatewayBindings({
      connection: connection as never,
      now: () => 1000,
      loadRuntimeApproval: async () => {
        throw new Error('No approval');
      },
      readHealth: async () => {
        throw new Error('No health');
      },
      config: {
        wrappingKeyFile,
        bindingKey: { id: 'live-v1', credentialRef: 'binding:live-v1' },
        providerCredentialRefs: ['provider:openai'],
      },
    });
    const signal = new AbortController().signal;
    failTransactions = true;
    const configStages: FailureStage[] = [];
    await assert.rejects(
      bindings.loadJevChoice(signal, (stage) => configStages.push(stage)),
      /Live gateway bindings unavailable/,
    );
    assert.deepEqual(configStages, ['config-read']);
    failTransactions = false;
    const choice = await bindings.loadJevChoice(signal, () => {});
    assert.equal(choice?.origin, 'https://jev.synthetic.test');
    let observedStages: FailureStage[] = [];
    const stageChoice = await bindings.loadJevChoice(signal, (stage) => {
      observedStages.push(stage);
    });
    const resolveToken = stageChoice?.resolveToken;
    assert.ok(resolveToken);
    failTransactions = true;
    await assert.rejects(resolveToken(), /Live gateway bindings unavailable/);
    assert.deepEqual(observedStages, ['credential-snapshot']);
    observedStages = [];
    failTransactions = false;
    await db.query('DELETE FROM provider_credential_envelopes WHERE credential_ref=$1', [
      'jev-routing:default',
    ]);
    await resolveToken();
    assert.deepEqual(observedStages, ['credential-read']);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('non-failure selections drop jevFailureStage from audit and trace', async () => {
  const f = await selfServiceFixture();
  try {
    const routerId = await setupRoute(f, {
      routerId: 'router/non-failure',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    let outcome: 'selected' | 'low-confidence' = 'selected';
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async () => ({
        outcome,
        choice: outcome === 'selected' ? 'b' : null,
        fallbackStrategy: 'priority',
        ...(outcome === 'low-confidence' ? { fallbackReason: 'below-threshold' } : {}),
        jevFailureStage: 'transport',
      }),
    };
    const runtime = runtimeFor(f, { jevChoice, httpsRequest: provider.port });
    for (const next of ['selected', 'low-confidence'] as const) {
      outcome = next;
      const requestId = `req-non-failure-${next}`;
      const result = await invokeRoute(f, runtime, routerId, requestId, [
        { role: 'user', content: 'Hello' },
      ]);
      assert.equal(result.status, 'invoked', JSON.stringify(result));
      const details = await selectionDetails(f, requestId);
      assert.equal(details.jevFailureStage, undefined);
      const trace = runtime.trace(requestId, true);
      assert.equal(trace?.jev?.outcome, next);
      assert.equal(trace?.jev?.jevFailureStage, undefined);
    }
  } finally {
    await f.close();
  }
});

test('owned audit validators accept bounded diagnostics and reject malformed, out-of-range, unknown and secret-bearing metadata', () => {
  const base = {
    principalId: 'person-1',
    credentialId: 'credential-1',
    policyVersions: [{ id: 'allow', version: 'v1' }],
    requestId: 'req-validate',
    routeVersion: 'route-v1',
    modelAlias: 'chat',
    kind: 'owned-selection' as const,
    candidateId: 'candidate-1',
    selection: 'deterministic-fallback' as const,
    strategy: 'jev-research' as const,
  };
  for (const stage of FAILURE_STAGES) {
    const projected = projectGatewayAuditEvent(
      {
        ...base,
        jevFallbackReason: 'jev-error',
        jevCandidateCount: 2,
        shortlistCount: 2,
        jevFailureStage: stage,
        jevHttpStatus: 302,
      },
      1000,
    );
    assert.equal(projected.details.jevFailureStage, stage);
    assert.equal(projected.details.jevCandidateCount, 2);
    assert.equal(projected.details.shortlistCount, 2);
    assert.equal(projected.details.jevHttpStatus, 302);
    validateOwnedAuditDetails('owned-selection', {
      routeVersion: 'route-v1',
      modelAlias: 'chat',
      candidateId: 'candidate-1',
      selection: 'deterministic-fallback',
      strategy: 'jev-research',
      jevFallbackReason: 'jev-error',
      jevFailureStage: stage,
      jevCandidateCount: 2,
      shortlistCount: 2,
    });
  }
  for (const historical of [
    { strategy: 'administrator-priority' as const, selection: 'deterministic-fallback' as const },
    { strategy: 'custom' as const, selection: 'deterministic-fallback' as const },
    {
      strategy: 'jev-research' as const,
      selection: 'deterministic-fallback' as const,
      jevFallbackReason: 'single-candidate' as const,
    },
    { strategy: 'jev-research' as const, selection: 'deterministic-fallback' as const },
    { strategy: 'jev-research' as const, selection: 'strategy' as const },
  ]) {
    const projected = projectGatewayAuditEvent({ ...base, ...historical }, 1000);
    assert.equal(projected.details.jevFailureStage, undefined);
    validateOwnedAuditDetails('owned-selection', {
      routeVersion: 'route-v1',
      modelAlias: 'chat',
      candidateId: 'candidate-1',
      ...historical,
    });
  }
  const invalidCases = [
    { jevCandidateCount: -1 },
    { jevCandidateCount: 1.5 },
    { jevCandidateCount: '2' },
    { shortlistCount: -1 },
    { shortlistCount: 9 },
    { shortlistCount: 1.5 },
    { shortlistCount: '8' },
    { jevFailureStage: 'prompt-leak' },
    { jevFailureStage: 'Bearer sk-secret-secret-secret-secret' },
    { jevFailureStage: 'config-read private' },
    { jevFailureStage: 1 },
    { jevFailureStage: null },
    { jevCandidateCount: 2, token: 'sk-secret-secret-secret-secret' },
    { jevFailureStage: 'config-read', prompt: 'private prompt' },
    { jevFailureStage: 'transport', selection: 'strategy' },
    { jevFailureStage: 'transport', selection: 'strategy', jevFallbackReason: 'jev-error' },
    {
      strategy: 'administrator-priority',
      selection: 'deterministic-fallback',
      jevFailureStage: 'transport',
    },
    {
      strategy: 'custom',
      selection: 'deterministic-fallback',
      jevFailureStage: 'transport',
    },
    {
      strategy: 'administrator-priority',
      selection: 'deterministic-fallback',
      jevFallbackReason: 'jev-error',
      jevFailureStage: 'transport',
    },
    {
      strategy: 'custom',
      selection: 'deterministic-fallback',
      jevFallbackReason: 'jev-error',
      jevFailureStage: 'transport',
    },
    {
      strategy: 'jev-research',
      selection: 'deterministic-fallback',
      jevFailureStage: 'transport',
    },
    { jevFailureStage: 'transport', jevFallbackReason: 'single-candidate' },
    { jevFailureStage: 'transport', jevFallbackReason: 'tool-continuation' },
    { jevFailureStage: 'transport', jevFallbackReason: 'below-threshold' },
    { jevFailureStage: 'transport', jevFallbackReason: 'disabled' },
    { jevFailureStage: 'transport', jevFallbackReason: 'circuit-open' },
    {
      shortlist: {
        ...{ eligibleCount: 2, shortlistedCount: 2, omittedCount: 0, reason: 'state-limit' },
      },
      secret: 'x',
    },
  ];
  for (const bad of invalidCases) {
    assert.throws(
      () => projectGatewayAuditEvent({ ...base, ...bad }, 1000),
      { name: 'InvalidGatewayAuditEvent' },
      JSON.stringify(bad),
    );
    assert.throws(
      () =>
        validateOwnedAuditDetails('owned-selection', {
          routeVersion: 'route-v1',
          modelAlias: 'chat',
          candidateId: 'candidate-1',
          selection: 'deterministic-fallback',
          strategy: 'jev-research',
          ...bad,
        }),
      { name: 'InvalidGatewayAuditEvent' },
      JSON.stringify(bad),
    );
  }
});

test('PR #1315 default-off parity and PR #1318 402 failover remain unchanged with diagnostics', async () => {
  const priorityFixture = await selfServiceFixture();
  try {
    const routerId = await setupRoute(priorityFixture, {
      routerId: 'router/default-off',
      strategy: 'priority',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    const runtime = runtimeFor(priorityFixture, { httpsRequest: provider.port });
    const priority = await invokeRoute(priorityFixture, runtime, routerId, 'req-default-off', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(priority.status, 'invoked', JSON.stringify(priority));
  } finally {
    await priorityFixture.close();
  }

  const jevFixture = await selfServiceFixture();
  try {
    const jevRouteId = await setupRoute(jevFixture, {
      routerId: 'router/jev-default-off',
      strategy: 'jev',
      candidates: [
        { modelId: 'a', priority: 0 },
        { modelId: 'b', priority: 0 },
      ],
    });
    const provider = providerPort();
    let jevDecisions = 0;
    const jevChoice: ManagementJevChoicePort = {
      origin: 'https://jev.sanhouse.kr',
      decide: async ({ candidates }) => {
        jevDecisions++;
        return {
          outcome: 'selected',
          choice: candidates[1]?.id ?? null,
          fallbackStrategy: 'priority',
        };
      },
    };
    const runtime = runtimeFor(jevFixture, { jevChoice, httpsRequest: provider.port });
    const selected = await invokeRoute(jevFixture, runtime, jevRouteId, 'req-jev-default-off', [
      { role: 'user', content: 'Hello' },
    ]);
    assert.equal(selected.status, 'invoked', JSON.stringify(selected));
    assert.equal(jevDecisions, 1);
    assert.equal(selected.status === 'invoked' ? selected.candidate.id : '', 'b');
  } finally {
    await jevFixture.close();
  }

  const failoverFixture = await selfServiceFixture();
  try {
    await failoverFixture.addAccount({ accountId: 'one' });
    await failoverFixture.addAccount({ accountId: 'two' });
    addedAccountFixtures.add(failoverFixture);
    await failoverFixture.service.writeModel(actor, {
      action: 'activate',
      allowUnclassified: true,
      models: [
        { id: '402-first', accountId: 'one', upstreamModelId: 'claude/402-first' },
        { id: '402-backup', accountId: 'two', upstreamModelId: 'claude/402-backup' },
      ],
    });
    const failoverRouter = 'router/402-failover';
    await failoverFixture.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        {
          id: failoverRouter,
          strategy: 'priority',
          maxAttempts: 2,
          totalTimeoutMs: 5000,
          candidates: [
            { modelId: '402-first', priority: 0, weight: 1 },
            { modelId: '402-backup', priority: 1, weight: 1 },
          ],
        },
      ],
    });
    const failoverPort: HttpsRequestPort = syntheticUpstream(({ body }) => {
      const model = (JSON.parse(body) as { model: string }).model;
      if (model === 'claude/402-first')
        return {
          status: 402,
          body: JSON.stringify({ error: { message: 'Payment required' } }),
        };
      return { status: 200, body: chatCompletion(model) };
    });
    const failoverRuntime = runtimeFor(failoverFixture, { httpsRequest: failoverPort });
    const failedOver = await invokeRoute(
      failoverFixture,
      failoverRuntime,
      failoverRouter,
      'req-402-failover',
      [{ role: 'user', content: 'Hello' }],
    );
    assert.equal(failedOver.status, 'invoked', JSON.stringify(failedOver));
    assert.equal(failedOver.status === 'invoked' ? failedOver.candidate.id : '', '402-backup');
  } finally {
    await failoverFixture.close();
  }
});

const flushUi = async () => {
  for (let i = 0; i < 15; i++) await new Promise((resolve) => setImmediate(resolve));
};
const uiModel = (id: string) => ({
  id,
  accountId: 'account',
  upstreamModelId: `upstream-${id}`,
  modality: 'chat',
  classificationSource: 'heuristic',
  enabled: true,
  capabilities: ['text'],
  basePath: '/v1',
  maxInputTokens: 32768,
  maxOutputTokens: 4096,
  liabilityCeilingUsd: '1',
  timeoutMs: 30000,
});
const uiRouter = (id: string, modelIds: readonly string[]) => ({
  id,
  strategy: 'jev',
  enabled: true,
  sharePrompt: false,
  maxAttempts: 4,
  totalTimeoutMs: 60000,
  candidates: modelIds.map((modelId, priority) => ({ modelId, priority, weight: 1 })),
});
const attempt = (candidateId: string, extra: Record<string, unknown> = {}) => ({
  attemptNumber: 1,
  stage: 0,
  candidateId,
  providerId: 'account',
  upstreamModelId: `upstream-${candidateId}`,
  status: 'succeeded',
  latencyMs: 10,
  possiblyBilled: true,
  contentDelivered: true,
  ...extra,
});
function answer(content: string, extra: Record<string, unknown> = {}) {
  return {
    response: {
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
    },
    trace: { requestId: 'req-1', strategy: 'jev', excluded: [], attempts: [attempt('one')] },
    selectedModel: 'one',
    selectedProvider: 'account',
    totalLatencyMs: 812,
    billingStatus: 'unverified',
    ...extra,
  };
}
async function uiFixture(options: { readonly locale: 'en' | 'ko' }) {
  const root = new FakeNode('div');
  const replies: (() => Promise<{ status: number; body: unknown }>)[] = [];
  const models = [uiModel('one'), uiModel('two')];
  const routers = [uiRouter('router/jev', ['one', 'two'])];
  const session = createPlaygroundSession('fixture-user');
  const missing: string[] = [];
  const locale = options.locale;
  const reply = (status: number, body: unknown) => ({
    status,
    ok: status < 400,
    json: async () => body,
  });
  const controller = mountPlaygroundPanel({
    root,
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    session,
    parseMarkdown: parsePlaygroundMarkdown,
    origin: 'https://fixture.example',
    canSend: true,
    enabled: true,
    now: () => 1000,
    t: (key, vars) => {
      const text = (locale === 'ko' ? ko : en)[key as keyof typeof en] as string | undefined;
      if (text === undefined) missing.push(key);
      return (text ?? key).replace(/\{\{(\w+)\}\}/gu, (_, name: string) =>
        String(vars?.[name] ?? ''),
      );
    },
    storage: {
      get: () => null,
      set: () => {},
      remove: () => {},
    },
    copy: async () => {},
    navigate: () => {},
    canOpen: () => true,
    unauthorized: () => {},
    request: async (path, _init) => {
      if (path.endsWith('/playground/test')) {
        const next = replies.shift();
        const result = await (next
          ? next()
          : Promise.resolve({ status: 200, body: answer(`Reply ${Date.now()}`) }));
        return reply(result.status, result.body);
      }
      const name = new URL(path, 'https://fixture.example').pathname.split('/').at(-1) ?? '';
      if (name === 'registered-models')
        return reply(200, {
          data: models,
          accounts: [{ accountId: 'account', eligible: true }],
        });
      if (name === 'router-models') return reply(200, { generation: 1, routers });
      return reply(200, { data: [...models, ...routers].map((row) => ({ id: row.id })) });
    },
  });
  const nodes = () => all(root);
  const text = () =>
    nodes()
      .flatMap((node) => [
        node.textContent ?? '',
        ...node.children.filter((child): child is string => typeof child === 'string'),
      ])
      .filter(Boolean)
      .join('\n');
  const get = (key: string) => {
    const node = nodes().find((item) => item.attributes['data-key'] === key);
    assert.ok(node, `Missing control ${key}. Page:\n${text()}`);
    return node;
  };
  return {
    root,
    missing,
    text,
    click: (key: string) => get(key).click(),
    choose: (id: string) => {
      get('target').click();
      get(`target:${id}`).click();
    },
    next: (status: number, body: unknown) => {
      replies.push(async () => ({ status, body }));
    },
    say: async (value: string) => {
      const input = get('input');
      input.value = value;
      input.fire('input');
      get('send').click();
      await flushUi();
    },
    dispose: () => {
      void controller;
    },
  };
}
