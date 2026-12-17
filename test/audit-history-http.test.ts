import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatHandler } from '../src/gateway/chat-handler.ts';

const event = {
  eventId: '8',
  occurredAt: 1000,
  kind: 'models-listed',
  requestId: 'model-list-1',
  principalId: 'person-1',
  credentialId: 'credential-1',
  policyVersions: [{ id: 'policy-1', version: 'v1' }],
  details: { count: 1, prompt: 'private prompt' },
};

function fixture(
  options: {
    statements?: readonly { effect: 'Allow' | 'Deny'; actions: string[]; resources: string[] }[];
    listAudit?: (query: unknown) => Promise<unknown>;
    writeAudit?: (event: unknown) => Promise<void>;
  } = {},
) {
  const state = { queries: [] as unknown[], audit: [] as unknown[] };
  const handler = createChatHandler({
    newRequestId: () => 'audit-read-1',
    authenticate: async () => ({
      id: 'person-1',
      active: true,
      credentialId: 'credential-1',
      policyVersions: [{ id: 'policy-1', version: 'v1' }],
      statements: options.statements ?? [
        { effect: 'Allow', actions: ['audit:Read'], resources: ['principal:person-1'] },
      ],
    }),
    resolveRoute: async () => {
      throw new Error('unexpected route');
    },
    checkLimit: async () => {
      throw new Error('unexpected limit');
    },
    resolveSecret: async () => {
      throw new Error('unexpected secret');
    },
    writeUsage: async () => {
      throw new Error('unexpected usage');
    },
    writeAudit: async (auditEvent) => {
      state.audit.push(auditEvent);
      await options.writeAudit?.(auditEvent);
    },
    invokeDirect: async () => {
      throw new Error('unexpected inference');
    },
    listAudit: async (query) => {
      state.queries.push(query);
      return ((await options.listAudit?.(query)) ?? { events: [event], nextCursor: null }) as {
        events: (typeof event)[];
        nextCursor: string | null;
      };
    },
  });
  return { handler, state };
}

function request(query = '', authorization = 'Bearer proxy-token') {
  return new Request(`http://localhost/v1/audit${query}`, { headers: { authorization } });
}

test('an explicitly granted audit reader sees only projected principal metadata', async () => {
  const { handler, state } = fixture();
  const response = await handler(request());
  assert.equal(response.status, 200);
  assert.deepEqual(state.queries, [{ principalId: 'person-1', limit: 50, cursor: null }]);
  const body = await response.text();
  assert.equal(body.includes('private prompt'), false);
  assert.equal(JSON.parse(body).data[0].details.count, 1);
  assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read');
});

test('default and explicit Deny stop reads before storage', async () => {
  for (const statements of [
    [],
    [
      { effect: 'Allow' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
      { effect: 'Deny' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
    ],
  ]) {
    const { handler, state } = fixture({ statements });
    assert.equal((await handler(request())).status, 403);
    assert.deepEqual(state.queries, []);
    assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read-denied');
  }
});

test('cross-principal read requires a grant on the target principal', async () => {
  const targetEvent = { ...event, principalId: 'person-2' };
  const granted = fixture({
    statements: [{ effect: 'Allow', actions: ['audit:Read'], resources: ['principal:person-2'] }],
    listAudit: async () => ({ events: [targetEvent], nextCursor: null }),
  });
  const response = await granted.handler(request('?principal_id=person-2'));
  assert.equal(response.status, 200);
  assert.deepEqual(granted.state.queries, [{ principalId: 'person-2', limit: 50, cursor: null }]);
  const denied = fixture();
  assert.equal((await denied.handler(request('?principal_id=person-2'))).status, 403);
  assert.deepEqual(denied.state.queries, []);
});

test('invalid queries and unauthenticated calls cannot reach the reader', async () => {
  for (const query of [
    '?limit=0',
    '?limit=101',
    '?limit=1&limit=2',
    '?cursor=0',
    '?cursor=99999999999999999999',
    '?principal_id=',
    '?principal_id=person%0A2',
    '?unknown=x',
  ]) {
    const { handler, state } = fixture();
    assert.equal((await handler(request(query))).status, 400, query);
    assert.deepEqual(state.queries, []);
  }
  const { handler, state } = fixture();
  assert.equal((await handler(request('', 'invalid'))).status, 401);
  assert.deepEqual(state.queries, []);
});

test('pagination preserves the bounded principal filter and cursor', async () => {
  const { handler, state } = fixture({
    listAudit: async (query) => ({
      events: [
        (query as { cursor: string | null }).cursor === null ? event : { ...event, eventId: '7' },
      ],
      nextCursor: (query as { cursor: string | null }).cursor === null ? '8' : null,
    }),
  });
  const first = await handler(request('?limit=1'));
  assert.equal(first.status, 200);
  assert.equal(((await first.json()) as { next_cursor: string }).next_cursor, '8');
  const second = await handler(request('?limit=1&cursor=8'));
  assert.equal(second.status, 200);
  assert.deepEqual(state.queries, [
    { principalId: 'person-1', limit: 1, cursor: null },
    { principalId: 'person-1', limit: 1, cursor: '8' },
  ]);
});

test('malformed and cross-principal reader pages fail without partial data', async () => {
  for (const page of [
    { events: [{ ...event, principalId: 'person-2' }], nextCursor: null },
    { events: [{ ...event, eventId: 'bad' }], nextCursor: null },
    { events: [event, { ...event, eventId: '9' }], nextCursor: null },
    { events: [event], nextCursor: '7' },
    { events: [{ ...event, details: { count: -1 } }], nextCursor: null },
    { events: [event, event], nextCursor: null },
  ]) {
    const { handler, state } = fixture({ listAudit: async () => page });
    const response = await handler(request());
    assert.equal(response.status, 503);
    assert.equal((await response.text()).includes('private'), false);
    assert.equal((state.audit.at(-1) as { kind: string }).kind, 'audit-history-read-unavailable');
  }
});

test('storage and required audit failures return safe service errors', async () => {
  const storage = fixture({
    listAudit: async () => {
      throw new Error('private database detail');
    },
  });
  const storageResponse = await storage.handler(request());
  assert.equal(storageResponse.status, 503);
  assert.equal((await storageResponse.text()).includes('private'), false);
  const write = fixture({
    writeAudit: async () => {
      throw new Error('private audit detail');
    },
  });
  const writeResponse = await write.handler(request());
  assert.equal(writeResponse.status, 503);
  assert.equal((await writeResponse.text()).includes('private'), false);
});

test('audit read events persist only target and count metadata', async () => {
  const { projectGatewayAuditEvent } = await import('../src/audit/postgres-gateway-audit.ts');
  const base = {
    principalId: 'person-1',
    credentialId: 'credential-1',
    policyVersions: [{ id: 'policy-1', version: 'v1' }],
    requestId: 'audit-read-1',
    targetPrincipalId: 'person-2',
    prompt: 'private prompt',
  };
  for (const kind of [
    'audit-history-read',
    'audit-history-read-denied',
    'audit-history-read-unavailable',
  ]) {
    const projected = projectGatewayAuditEvent({ ...base, kind, count: 2 }, 1000);
    assert.equal(projected.details.targetPrincipalId, 'person-2');
    assert.equal(JSON.stringify(projected).includes('private prompt'), false);
    assert.deepEqual(
      projected.details,
      kind === 'audit-history-read'
        ? { targetPrincipalId: 'person-2', count: 2 }
        : { targetPrincipalId: 'person-2' },
    );
  }
});

test('audit time bounds reach the authorized reader', async () => {
  const { handler, state } = fixture();
  const response = await handler(request('?from_ms=1000&to_ms=1001'));
  assert.equal(response.status, 200);
  assert.deepEqual(state.queries, [
    { principalId: 'person-1', limit: 50, cursor: null, fromMs: 1000, toMs: 1001 },
  ]);
});

test('out-of-range injected audit pages fail closed', async () => {
  for (const query of ['?from_ms=1001', '?to_ms=1000']) {
    const { handler, state } = fixture();
    assert.equal((await handler(request(query))).status, 503);
    assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read-unavailable');
  }
});

test('invalid audit time ranges reject before storage', async () => {
  for (const query of [
    '?from_ms=-1',
    '?from_ms=01',
    '?to_ms=1.5',
    '?from_ms=',
    '?to_ms=9007199254740992',
    '?from_ms=1000&to_ms=1000',
    '?from_ms=1001&to_ms=1000',
    '?from_ms=0&from_ms=1',
  ]) {
    const { handler, state } = fixture();
    assert.equal((await handler(request(query))).status, 400);
    assert.equal(state.queries.length, 0);
  }
});

test('audit ranges do not bypass permissions or required read auditing', async () => {
  for (const statements of [
    [],
    [
      { effect: 'Allow' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
      { effect: 'Deny' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
    ],
  ]) {
    const { handler, state } = fixture({ statements });
    assert.equal((await handler(request('?from_ms=0'))).status, 403);
    assert.equal(state.queries.length, 0);
  }
  const { handler } = fixture({
    writeAudit: async () => {
      throw new Error('private failure');
    },
  });
  assert.equal((await handler(request('?from_ms=0'))).status, 503);
});

test('authorized ranged audit CSV uses identical scope and exposes continuation', async () => {
  const { handler, state } = fixture({
    listAudit: async () => ({ events: [event], nextCursor: '8' }),
  });
  const response = await handler(request('?format=csv&from_ms=1000&to_ms=1001'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(
    response.headers.get('content-disposition'),
    'attachment; filename="iamrouter-audit.csv"',
  );
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('x-has-more'), 'true');
  assert.equal(response.headers.get('x-next-cursor'), '8');
  assert.deepEqual(state.queries, [
    { principalId: 'person-1', limit: 50, cursor: null, fromMs: 1000, toMs: 1001 },
  ]);
  const csv = await response.text();
  assert.ok(csv.includes('"8","1000","models-listed"'));
  assert.ok(!csv.includes('private'));
  assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read');
});

test('audit CSV cannot bypass permissions, page validation, or required audit', async () => {
  for (const statements of [
    [],
    [
      { effect: 'Allow' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
      { effect: 'Deny' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
    ],
  ]) {
    const { handler, state } = fixture({ statements });
    assert.equal((await handler(request('?format=csv'))).status, 403);
    assert.equal(state.queries.length, 0);
  }
  for (const options of [
    {
      listAudit: async () => {
        throw new Error('private storage');
      },
    },
    { listAudit: async () => ({ events: [{ ...event, principalId: 'other' }], nextCursor: null }) },
    { listAudit: async () => ({ events: [{ ...event, occurredAt: 999 }], nextCursor: null }) },
    {
      writeAudit: async () => {
        throw new Error('private audit');
      },
    },
  ]) {
    const { handler } = fixture(options);
    const response = await handler(request('?format=csv&from_ms=1000'));
    assert.equal(response.status, 503);
    assert.ok(response.headers.get('content-type')?.includes('application/json'));
    assert.ok(!(await response.text()).includes('private'));
  }
});

test('empty audit CSV contains headers only and explicit completion', async () => {
  const { handler } = fixture({ listAudit: async () => ({ events: [], nextCursor: null }) });
  const response = await handler(request('?format=csv'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-has-more'), 'false');
  assert.equal(response.headers.get('x-next-cursor'), null);
  assert.equal((await response.text()).split('\r\n').length, 2);
});

test('audit formats are explicit, bounded, and reject before storage when invalid', async () => {
  for (const query of ['?format=', '?format=xml', '?format=CSV', '?format=csv&format=json']) {
    const { handler, state } = fixture();
    assert.equal((await handler(request(query))).status, 400);
    assert.equal(state.queries.length, 0);
  }
  const { handler } = fixture();
  assert.equal((await handler(request('?format=json'))).status, 200);
});

test('exact model audit filters apply equally to authorized JSON and CSV pages', async () => {
  const modelEvent = {
    ...event,
    kind: 'route-unavailable',
    details: { modelAlias: 'chat', prompt: 'private prompt' },
  };
  for (const format of ['json', 'csv']) {
    const { handler, state } = fixture({
      listAudit: async () => ({ events: [modelEvent], nextCursor: '8' }),
    });
    const response = await handler(
      request(`?model=chat&from_ms=1000&to_ms=1001&cursor=9&format=${format}`),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(state.queries, [
      {
        principalId: 'person-1',
        limit: 50,
        cursor: '9',
        modelAlias: 'chat',
        fromMs: 1000,
        toMs: 1001,
      },
    ]);
    const body = await response.text();
    assert.ok(body.includes('chat'));
    assert.ok(!body.includes('private'));
    assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read');
    if (format === 'csv') assert.equal(response.headers.get('x-next-cursor'), '8');
  }
});

test('invalid or duplicate model filters reject before storage', async () => {
  for (const model of ['', '%20', '%00', 'a'.repeat(257), 'chat&model=other']) {
    const { handler, state } = fixture();
    assert.equal((await handler(request(`?model=${model}`))).status, 400);
    assert.equal(state.queries.length, 0);
  }
});

test('model filters cannot widen principal permissions or bypass required audit', async () => {
  for (const statements of [
    [],
    [
      { effect: 'Allow' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
      { effect: 'Deny' as const, actions: ['audit:Read'], resources: ['principal:person-1'] },
    ],
  ]) {
    const { handler, state } = fixture({ statements });
    assert.equal((await handler(request('?model=chat'))).status, 403);
    assert.equal(state.queries.length, 0);
  }
  const denied = fixture();
  assert.equal((await denied.handler(request('?principal_id=person-2&model=chat'))).status, 403);
  assert.equal(denied.state.queries.length, 0);
  const { handler } = fixture({
    listAudit: async () => ({ events: [], nextCursor: null }),
    writeAudit: async () => {
      throw new Error('private failure');
    },
  });
  assert.equal((await handler(request('?model=chat'))).status, 503);
});

test('other, absent, or spoofed projected model aliases reject injected pages as safe JSON errors', async () => {
  for (const candidate of [
    event,
    { ...event, details: { count: 1, modelAlias: 'chat' } },
    { ...event, kind: 'route-unavailable', details: { modelAlias: 'other' } },
  ]) {
    for (const format of ['json', 'csv']) {
      const { handler, state } = fixture({
        listAudit: async () => ({ events: [candidate], nextCursor: null }),
      });
      const response = await handler(request(`?model=chat&format=${format}`));
      assert.equal(response.status, 503);
      assert.ok(response.headers.get('content-type')?.includes('application/json'));
      assert.ok(!(await response.text()).includes('private'));
      assert.equal((state.audit[0] as { kind: string }).kind, 'audit-history-read-unavailable');
    }
  }
});

test('proxy audit exact request filter propagates for JSON/CSV and rejects forged rows', async () => {
  const f = fixture();
  for (const format of ['json', 'csv']) {
    const response = await f.handler(request(`?request_id=model-list-1&format=${format}`));
    assert.equal(response.status, 200);
    assert.equal((f.state.queries.at(-1) as { requestId: string }).requestId, 'model-list-1');
    assert.doesNotMatch(await response.text(), /private prompt/u);
  }
  for (const format of ['json', 'csv']) {
    const mismatch = await f.handler(request(`?request_id=absent&format=${format}`));
    assert.equal(mismatch.status, 503);
    assert.doesNotMatch(await mismatch.text(), /model-list-1/u);
  }
  const before = f.state.queries.length;
  for (const query of ['?request_id=', '?request_id=a&request_id=a', '?request_id=a+b']) {
    assert.equal((await f.handler(request(query))).status, 400);
  }
  assert.equal(f.state.queries.length, before);
  assert.doesNotMatch(JSON.stringify(f.state.audit), /request_id|absent|model-list-1/u);
  const denied = fixture({
    statements: [{ effect: 'Deny', actions: ['audit:Read'], resources: ['*'] }],
  });
  assert.equal((await denied.handler(request('?request_id=model-list-1'))).status, 403);
  assert.equal(denied.state.queries.length, 0);
});
