import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CatalogRequestInit } from '../src/management/catalog-client.ts';
import { createSelfServicePanelRequest } from '../src/management/self-service-request.ts';

test('catalog cancellation is combined with the enclosing React lifecycle', async () => {
  const panel = new AbortController();
  const catalog = new AbortController();
  let seen: AbortSignal | undefined;
  const request = createSelfServicePanelRequest(async (_path, init) => {
    seen = init.signal ?? undefined;
    return Response.json({});
  }, panel.signal);
  await request('/management/v1/provider-accounts/discover-models', {
    method: 'POST',
    body: { accountId: 'account' },
    signal: catalog.signal,
  });
  catalog.abort();
  assert.equal(seen?.aborted, true);
  assert.equal(panel.signal.aborted, false);
});

test('React self-service reads and mutations carry private headers without acquiring credentials', async () => {
  const abort = new AbortController();
  const seen: { path: string; init: CatalogRequestInit }[] = [];
  const request = createSelfServicePanelRequest(async (path, init) => {
    seen.push({ path, init });
    return Response.json({});
  }, abort.signal);
  await request('/management/v1/registered-models');
  await request('/management/v1/router-models/save', {
    method: 'POST',
    body: { expectedGeneration: 1, routers: [] },
  });
  for (const { init } of seen) {
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-iamrouter-management'), '1');
    assert.equal(headers.get('accept'), 'application/json');
    assert.equal(headers.has('authorization'), false);
    assert.equal(
      headers.has('x-csrf-token'),
      false,
      'CSRF remains supplied by the active session adapter',
    );
    assert.equal(init.cache, 'no-store');
    assert.equal(init.signal, abort.signal);
  }
  assert.equal(new Headers(seen[1]?.init.headers).get('content-type'), 'application/json');
  assert.equal(seen[1]?.init.body, JSON.stringify({ expectedGeneration: 1, routers: [] }));
});
