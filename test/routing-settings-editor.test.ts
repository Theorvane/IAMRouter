import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConfigurationDisplay } from '../src/management/owned-configuration-client.ts';
import {
  addNamedRoutingRoute,
  moveRoutingStage,
  renameRoutingModel,
} from '../src/management/routing-settings-editor.ts';

const provider = { id: 'openai', kind: 'openai', origin: 'https://api.openai.com' };
const mappings = ['small', 'large'].map((upstreamModelId) => ({
  alias: 'source',
  transportProviderId: 'openai',
  providerId: 'openai',
  upstreamModelId,
  providerSlug: null,
  verified: true as const,
}));
const choices = { providers: [provider], mappings };
const empty: ConfigurationDisplay = { providers: [], routes: [] };
test('adding named routes gives independent editable approved presets and never rewrites existing routes', () => {
  const first = addNamedRoutingRoute(empty, choices, 'source');
  assert.equal(first.routes[0]?.sourceAlias, 'source');
  assert.equal(first.routes[0]?.alias, 'route/source');
  assert.deepEqual(
    first.routes[0]?.candidates.map((c) => c.priority),
    [0, 1],
  );
  assert.equal(first.routes[0]?.sharePrompt, false);
  const second = addNamedRoutingRoute(first, choices, 'source');
  assert.equal(second.routes[1]?.alias, 'route/source-2');
  assert.deepEqual(first.routes[0], second.routes[0]);
  assert.equal(empty.routes.length, 0);
  assert.throws(() => addNamedRoutingRoute(empty, choices, 'unknown'));
});
test('stage reordering moves entire groups and model renaming preserves the approved source and internal identity', () => {
  const config = addNamedRoutingRoute(empty, choices, 'source');
  const route = config.routes[0];
  assert.ok(route);
  const moved = moveRoutingStage(route, 0, 1);
  assert.deepEqual(
    [...moved.candidates].sort((a, b) => a.priority - b.priority).map((c) => c.upstreamModelId),
    ['large', 'small'],
  );
  assert.equal(route.candidates[0]?.priority, 0);
  const renamed = renameRoutingModel(route, 'team-fast');
  assert.equal(renamed.sourceAlias, 'source');
  assert.equal(renamed.id, route.id);
  assert.equal(renamed.alias, 'team-fast');
});

test('named routing presets accept 1024 destinations with bounded attempts', () => {
  const large = {
    ...choices,
    mappings: Array.from({ length: 1024 }, (_, i) => ({
      ...mappings[0]!,
      upstreamModelId: `large-${i}`,
    })),
  };
  const result = addNamedRoutingRoute(empty, large, 'source');
  assert.equal(result.routes[0]?.candidates.length, 1024);
  assert.equal(result.routes[0]?.policy?.maxAttempts, 4);
  assert.throws(() =>
    addNamedRoutingRoute(
      empty,
      { ...large, mappings: [...large.mappings, { ...mappings[0]!, upstreamModelId: 'overflow' }] },
      'source',
    ),
  );
});
