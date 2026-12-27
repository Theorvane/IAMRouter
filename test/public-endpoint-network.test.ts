import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import {
  type HttpsRequestPort,
  isPublicProviderAddress,
  PublicEndpointUnavailable,
  resolvePublicEndpoint,
  sendPinnedJson,
} from '../src/providers/public-endpoint-network.ts';

const endpoint = { origin: 'https://api.mistral.ai', path: '/v1/chat/completions' };
const signal = () => new AbortController().signal;

test('conservative public IPv4/IPv6 policy denies special, private and embedded destinations', () => {
  for (const address of [
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ])
    assert.equal(isPublicProviderAddress(address), true, address);
  for (const address of [
    '0.0.0.0',
    '10.0.0.1',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '192.0.2.1',
    '192.88.99.1',
    '198.18.0.1',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '::',
    '::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    '3fff::1',
    '3ffe::1',
    'not-an-ip',
    'fe80::1%lo0',
  ])
    assert.equal(isPublicProviderAddress(address), false, address);
});

test('empty, mixed/private and malformed DNS answers fail closed, never selecting the public subset', async () => {
  for (const answers of [
    [],
    [{ address: '127.0.0.1', family: 4 }],
    [
      { address: '1.1.1.1', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ],
    [{ address: '::ffff:10.0.0.1', family: 6 }],
    [{ address: '1.1.1.1', family: 6 }],
  ]) {
    await assert.rejects(
      resolvePublicEndpoint(endpoint, signal(), async () => answers),
      PublicEndpointUnavailable,
    );
  }
});

function fakeRequest(responseBody = '{"synthetic":true}', status = 200) {
  let captured: RequestOptions | undefined;
  let destroyed = false;
  let contacts = 0;
  const response = new PassThrough();
  Object.assign(response, { statusCode: status, headers: {} });
  const port: HttpsRequestPort = (options, receive) => {
    captured = options;
    contacts += 1;
    const request = new EventEmitter();
    Object.assign(request, {
      end: () => {
        receive(response as unknown as IncomingMessage);
        if (responseBody) response.end(responseBody);
      },
      destroy: () => {
        destroyed = true;
        response.destroy();
        return request;
      },
    });
    return request as unknown as ClientRequest;
  };
  return {
    port,
    response,
    options: () => captured,
    destroyed: () => destroyed,
    contacts: () => contacts,
  };
}

test('DNS pin survives rebinding and socket uses exact TLS hostname, address and path without reuse', async () => {
  let reads = 0;
  const resolver = async () => {
    reads += 1;
    return [{ address: reads === 1 ? '1.1.1.1' : '127.0.0.1', family: 4 }];
  };
  const target = { ...endpoint };
  const pin = await resolvePublicEndpoint(target, signal(), resolver);
  target.origin = 'https://caller.example.com';
  const f = fakeRequest();
  const result = await sendPinnedJson(
    pin,
    new TextEncoder().encode('{}'),
    'synthetic-key',
    signal(),
    { maxResponseBytes: 128, onResponseStarted: () => {}, request: f.port },
  );
  assert.equal(result.status, 200);
  assert.equal(reads, 1);
  const options = f.options();
  assert.ok(options);
  assert.equal(options.hostname, 'api.mistral.ai');
  assert.equal(options.servername, 'api.mistral.ai');
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.port, 443);
  assert.equal(options.agent, false);
  assert.equal(options.path, '/v1/chat/completions');
  assert.equal(f.contacts(), 1);
  let selected: unknown;
  assert.ok(options.lookup);
  options.lookup('api.mistral.ai', { all: true }, ((error: unknown, value: unknown) => {
    assert.equal(error, null);
    selected = value;
  }) as never);
  assert.deepEqual(selected, [{ address: '1.1.1.1', family: 4 }]);
  await assert.rejects(
    resolvePublicEndpoint(endpoint, signal(), resolver),
    PublicEndpointUnavailable,
  );
});

test('forged pin, pre-abort and header injection never contact a socket', async () => {
  const f = fakeRequest();
  const aborted = new AbortController();
  aborted.abort('synthetic-private');
  const pin = await resolvePublicEndpoint(endpoint, signal(), async () => [
    { address: '1.1.1.1', family: 4 },
  ]);
  for (const [target, key, cancellation] of [
    [{}, 'synthetic', signal()],
    [pin, 'synthetic\r\nHost: private', signal()],
    [pin, 'synthetic', aborted.signal],
  ] as const)
    await assert.rejects(
      sendPinnedJson(target, new Uint8Array(), key, cancellation, {
        maxResponseBytes: 128,
        onResponseStarted: () => {},
        request: f.port,
      }),
      PublicEndpointUnavailable,
    );
  assert.equal(f.contacts(), 0);
});

test('redirect body is discarded without followup; cancellation/size limits destroy the active reader', async () => {
  const pin = await resolvePublicEndpoint(endpoint, signal(), async () => [
    { address: '1.1.1.1', family: 4 },
  ]);
  const redirect = fakeRequest('synthetic-private-body', 302);
  assert.equal(
    (
      await sendPinnedJson(pin, new Uint8Array(), 'synthetic', signal(), {
        maxResponseBytes: 128,
        onResponseStarted: () => {},
        request: redirect.port,
      })
    ).body.length,
    0,
  );
  assert.equal(redirect.contacts(), 1);
  assert.equal(redirect.response.destroyed, true);
  const large = fakeRequest('123456');
  await assert.rejects(
    sendPinnedJson(pin, new Uint8Array(), 'synthetic', signal(), {
      maxResponseBytes: 2,
      onResponseStarted: () => {},
      request: large.port,
    }),
    PublicEndpointUnavailable,
  );
  assert.equal(large.destroyed(), true);
  const stalled = fakeRequest('');
  const cancellation = new AbortController();
  const pending = sendPinnedJson(pin, new Uint8Array(), 'synthetic', cancellation.signal, {
    maxResponseBytes: 128,
    onResponseStarted: () => {
      queueMicrotask(() => cancellation.abort());
    },
    request: stalled.port,
  });
  await assert.rejects(pending, PublicEndpointUnavailable);
  assert.equal(stalled.destroyed(), true);
  assert.equal(stalled.response.destroyed, true);
});

test('THE-263: sendPinnedJson preserves HTTP 404 with empty body on error, abort, close, or overflow', async () => {
  const pin = await resolvePublicEndpoint(endpoint, signal(), async () => [
    { address: '1.1.1.1', family: 4 },
  ]);
  for (const mode of ['error', 'abort', 'close', 'overflow'] as const) {
    let observedStatus: number | undefined;
    const cancellation = new AbortController();
    const res = new EventEmitter() as IncomingMessage;
    res.statusCode = 404;
    res.headers = { 'content-type': 'application/json' };
    let resDestroyed = false;
    let reqDestroyed = false;
    res.destroy = () => {
      resDestroyed = true;
      return res;
    };
    const port: HttpsRequestPort = (_options, receive) => {
      const req = new EventEmitter() as ClientRequest;
      req.destroy = () => {
        reqDestroyed = true;
        return req;
      };
      req.end = (() => {
        queueMicrotask(() => {
          receive(res);
          res.emit('data', Buffer.from('{"error":'));
          if (mode === 'error') res.emit('error', new Error('ECONNRESET'));
          else if (mode === 'abort') cancellation.abort();
          else if (mode === 'close') res.emit('close');
          else res.emit('data', Buffer.from('x'.repeat(200)));
        });
        return req;
      }) as ClientRequest['end'];
      return req;
    };
    const result = await sendPinnedJson(pin, new Uint8Array(), 'synthetic', cancellation.signal, {
      maxResponseBytes: 128,
      maxErrorBodyBytes: 64,
      onResponseStarted: () => {},
      onHttpStatus: (status) => {
        observedStatus = status;
      },
      request: port,
    });
    assert.equal(observedStatus, 404);
    assert.equal(result.status, 404);
    assert.equal(result.body.length, 0);
    assert.equal(resDestroyed, true);
    assert.equal(reqDestroyed, true);
  }
});
