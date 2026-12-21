import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRoutingSettingsDefaults } from '../src/configuration/routing-settings-defaults.ts';

const provider = {
  id: 'openai',
  kind: 'openai',
  origin: 'https://api.openai.com',
  credentialRef: 'synthetic:openai',
};
const mapping = (alias: string, model: string) => ({
  alias,
  transportProviderId: 'openai',
  providerId: 'openai',
  upstreamModelId: model,
  providerSlug: null,
  verified: true,
});

test('configured defaults form independent deterministic editable chains without activating anything', () => {
  const input = {
    version: 'approved-v1',
    providers: [provider],
    mappings: [mapping('work', 'z-model'), mapping('chat', 'b-model'), mapping('chat', 'a-model')],
  };
  const original = structuredClone(input);
  const result = buildRoutingSettingsDefaults(input);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(
    result.configuration.routes.map((route) => route.alias),
    ['route/chat', 'route/work'],
  );
  assert.deepEqual(
    result.configuration.routes.map((route) => route.sourceAlias),
    ['chat', 'work'],
  );
  assert.deepEqual(
    result.configuration.routes[0]?.candidates.map((c) => [c.upstreamModelId, c.priority]),
    [
      ['a-model', 0],
      ['b-model', 1],
    ],
  );
  assert.deepEqual(
    result.configuration.routes.map((r) => r.research),
    [
      { enabled: false, environment: 'research', sharePrompt: false },
      { enabled: false, environment: 'research', sharePrompt: false },
    ],
  );
  const reordered = buildRoutingSettingsDefaults({
    ...input,
    mappings: [...input.mappings].reverse(),
  });
  assert.deepEqual(reordered, result);
  const first = result.configuration.routes[0]?.candidates[0];
  assert.ok(first);
  first.priority = 7;
  assert.deepEqual(input, original);
  assert.deepEqual(buildRoutingSettingsDefaults(input), reordered);
});

test('unconfigured defaults have an explicit empty state and invalid registries fail closed', () => {
  assert.deepEqual(
    buildRoutingSettingsDefaults({ version: 'empty-v1', providers: [provider], mappings: [] }),
    { state: 'empty' },
  );
  assert.throws(() =>
    buildRoutingSettingsDefaults({
      version: 'bad-v1',
      providers: [],
      mappings: [mapping('chat', 'forged')],
    }),
  );
});

test('defaults avoid reserved source IDs and exclude origins the runtime cannot execute', () => {
  const reserved = buildRoutingSettingsDefaults({
    version: 'v1',
    providers: [provider],
    mappings: [mapping('chat', 'a'), mapping('route/chat', 'b')],
  });
  assert.equal(reserved.state, 'ready');
  if (reserved.state === 'ready') {
    assert.deepEqual(
      reserved.configuration.routes.map((route) => [route.alias, route.sourceAlias]),
      [
        ['route/chat-2', 'chat'],
        ['route/route/chat', 'route/chat'],
      ],
    );
  }
  const unavailable = buildRoutingSettingsDefaults({
    version: 'v1',
    providers: [{ ...provider, origin: 'https://unsupported.synthetic.test' }],
    mappings: [mapping('chat', 'a')],
  });
  assert.deepEqual(unavailable, { state: 'empty' });
});
