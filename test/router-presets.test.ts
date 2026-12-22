import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOwnedConfiguration } from '../src/configuration/owned-configuration.ts';
import { routingPreviewRoute } from '../src/management/owned-configuration-client.ts';
import {
  BUILTIN_ROUTER_PRESETS,
  createRouterFromPreset,
  rebindCustomRouter,
  routerPresetStatus,
} from '../src/management/router-presets.ts';

const empty = { providers: [], routes: [] };
const choices = {
  providers: [{ id: 'openai', kind: 'openai', origin: 'https://api.openai.com' }],
  mappings: ['a', 'b'].map((upstreamModelId) => ({
    alias: 'approved',
    transportProviderId: 'openai',
    providerId: 'openai',
    upstreamModelId,
    providerSlug: null,
    verified: true as const,
  })),
};
test('all four immutable presets remain inspectable without approved models', () => {
  assert.deepEqual(
    BUILTIN_ROUTER_PRESETS.map((p) => p.id),
    ['jev', 'priority', 'weighted', 'latency'],
  );
  for (const preset of BUILTIN_ROUTER_PRESETS) {
    assert.equal(routerPresetStatus(preset, { providers: [], mappings: [] }, false), 'needsModels');
    assert.throws(() =>
      createRouterFromPreset(empty, { providers: [], mappings: [] }, '', preset.id),
    );
  }
  assert.equal(routerPresetStatus(BUILTIN_ROUTER_PRESETS[0]!, choices, false), 'needsJev');
  assert.equal(routerPresetStatus(BUILTIN_ROUTER_PRESETS[0]!, choices, true), 'ready');
});
test('changing an approved model group resets targets without changing the stable model ID', () => {
  const route = createRouterFromPreset(empty, choices, 'approved', 'weighted').routes[0]!;
  const nextChoices = {
    ...choices,
    mappings: [
      ...choices.mappings,
      { ...choices.mappings[0]!, alias: 'other', upstreamModelId: 'other-model' },
    ],
  };
  const rebound = rebindCustomRouter(route, nextChoices, 'other');
  assert.equal(rebound.id, route.id);
  assert.equal(rebound.alias, route.alias);
  assert.equal(rebound.sourceAlias, 'other');
  assert.deepEqual(
    rebound.candidates.map((c) => [c.upstreamModelId, c.priority, c.weight]),
    [['other-model', 0, 1]],
  );
  assert.throws(() => rebindCustomRouter(route, nextChoices, 'missing'));
  const legacy = { ...route, alias: 'approved' };
  const restored = rebindCustomRouter(legacy, choices, 'approved');
  assert.equal(restored.sourceAlias, undefined);
});
test('preset copies map strategies to exact source-approved independent custom routes', () => {
  for (const preset of BUILTIN_ROUTER_PRESETS) {
    const first = createRouterFromPreset(empty, choices, 'approved', preset.id);
    const route = first.routes[0]!;
    assert.equal(route.sourceAlias, 'approved');
    assert.equal(route.strategy, preset.id === 'jev' ? 'jev' : preset.id);
    assert.equal(route.sharePrompt, false);
    assert.equal(route.jevEnabled, preset.id === 'jev');
    assert.deepEqual(
      route.candidates.map((c) => c.priority),
      preset.id === 'weighted' ? [0, 0] : [0, 1],
    );
    const second = createRouterFromPreset(first, choices, 'approved', preset.id);
    assert.notEqual(second.routes[1]?.alias, route.alias);
    assert.deepEqual(first.routes[0], second.routes[0]);
    assert.notEqual(first.routes[0], second.routes[0]);
    assert.throws(() => createRouterFromPreset(first, choices, 'unapproved', preset.id));
  }
});
test('custom names round-trip without changing model identity and an empty selection is deny-only', () => {
  const route = createRouterFromPreset(empty, choices, 'approved', 'priority').routes[0]!;
  const raw = routingPreviewRoute({ ...route, name: 'My team router' });
  assert.equal('name' in raw, false);
  const parsed = parseOwnedConfiguration({
    schemaVersion: 1,
    providers: [{ ...choices.providers[0], credentialRef: 'synthetic:key' }],
    routes: [
      { ...raw, name: 'My team router', research: { ...raw.research, environment: 'research' } },
    ],
  });
  assert.equal(parsed.routes[0]?.name, 'My team router');
  assert.equal(parsed.routes[0]?.alias, route.alias);
  assert.deepEqual(parseOwnedConfiguration({ schemaVersion: 1, ...empty }).routes, []);
  assert.throws(() =>
    parseOwnedConfiguration({ ...parsed, routes: [{ ...parsed.routes[0], name: 'bad\nname' }] }),
  );
});
