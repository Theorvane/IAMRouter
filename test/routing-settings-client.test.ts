import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  readRoutingSettings,
  routingPreviewRoute,
  saveRoutingSettings,
} from '../src/management/owned-configuration-client.ts';
import { executeRoutingDryRun } from '../src/routing/dry-run.ts';

const configuration = {
  schemaVersion: 1,
  providers: [{ id: 'openai', kind: 'openai', origin: 'https://api.openai.com' }],
  routes: [
    {
      id: 'work',
      alias: 'work',
      sourceAlias: 'approved-work',
      strategy: 'jev',
      candidates: [
        {
          id: 'one',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: 'synthetic-model',
          providerSlug: null,
          priority: 0,
        },
      ],
      research: { enabled: true, environment: 'research', sharePrompt: false },
    },
  ],
};

test('settings client reads redacted current Jev settings in one request without revision history', async () => {
  const calls: unknown[] = [];
  const result = await readRoutingSettings(async (path, init) => {
    calls.push([path, JSON.parse(String(init?.body))]);
    return Response.json({
      publication: { revision: 7, generation: 3 },
      configuration,
      provenance: null,
    });
  }, new AbortController().signal);
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.equal(result.data.configuration?.routes[0]?.jevEnabled, true);
  assert.deepEqual(calls, [['/management/v1/routing-configurations/read', { view: 'settings' }]]);
  assert.doesNotMatch(JSON.stringify(result), /credentialRef/);
});

test('settings client saves against the observed generation and never sends credential references or follows with publish', async () => {
  const read = await readRoutingSettings(
    async () =>
      Response.json({
        publication: { revision: 7, generation: 3 },
        configuration,
        provenance: null,
      }),
    new AbortController().signal,
  );
  assert.equal(read.state, 'ready');
  if (read.state !== 'ready' || !read.data.configuration) return;
  const calls: unknown[] = [];
  const result = await saveRoutingSettings(
    async (path, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push([path, body]);
      assert.equal(body.expectedRevision, 7);
      assert.equal(body.expectedGeneration, 3);
      assert.equal(
        (body.configuration as { routes: { sourceAlias: string }[] }).routes[0]?.sourceAlias,
        'approved-work',
      );
      assert.doesNotMatch(JSON.stringify(body), /credentialRef/);
      return Response.json({ revision: 8, generation: 4 });
    },
    read.data.configuration,
    read.data.publication,
    new AbortController().signal,
  );
  assert.deepEqual(result, { state: 'ready', data: { revision: 8, generation: 4 } });
  assert.equal(calls.length, 1);
  assert.equal((calls[0] as unknown[])[0], '/management/v1/routing-configurations/save');
});

test('settings client explicitly distinguishes empty and unsaved configured defaults and handles save conflicts', async () => {
  const signal = new AbortController().signal;
  const empty = await readRoutingSettings(
    async () =>
      Response.json({
        publication: { revision: null, generation: 0 },
        defaults: { state: 'empty' },
      }),
    signal,
  );
  assert.deepEqual(empty, {
    state: 'ready',
    data: { publication: { revision: null, generation: 0 }, defaults: { state: 'empty' } },
  });
  const defaults = await readRoutingSettings(
    async () =>
      Response.json({
        publication: { revision: null, generation: 0 },
        defaults: { state: 'ready', configuration },
      }),
    signal,
  );
  assert.equal(defaults.state, 'ready');
  if (defaults.state !== 'ready' || defaults.data.defaults?.state !== 'ready') return;
  assert.equal(defaults.data.configuration, undefined);
  const conflict = await saveRoutingSettings(
    async () => Response.json({ error: 'publication_conflict' }, { status: 409 }),
    defaults.data.defaults.configuration,
    defaults.data.publication,
    signal,
  );
  assert.deepEqual(conflict, { state: 'conflict' });
});

test('preview serialization preserves source authorization instead of treating a named ID as new destination authority', async () => {
  const read = await readRoutingSettings(
    async () => Response.json({ publication: { revision: 7, generation: 3 }, configuration }),
    new AbortController().signal,
  );
  assert.equal(read.state, 'ready');
  if (read.state !== 'ready') return;
  const configuredRoute = read.data.configuration?.routes[0];
  assert.ok(configuredRoute);
  const route = routingPreviewRoute(configuredRoute);
  const preview = executeRoutingDryRun({
    requestId: 'preview',
    principalId: 'person',
    principalActive: true,
    now: 1000,
    route,
    routeVersion: 'draft',
    statements: [
      { effect: 'Allow', actions: ['llm:InvokeModel'], resources: ['model:work'] },
      { effect: 'Allow', actions: ['llm:UseProvider'], resources: ['provider:openai'] },
    ],
  });
  assert.equal(preview.routeAllowed, false);
  assert.equal(preview.attemptsPlanned.length, 0);
  assert.equal('environment' in route.research, false);
});

test('editor choices retain only eligible approved destinations and never retain credential references', async () => {
  const { readRoutingSettingsChoices } = await import(
    '../src/management/owned-configuration-client.ts'
  );
  const result = await readRoutingSettingsChoices(
    async () =>
      Response.json({
        registry: {
          providers: [
            {
              id: 'openai',
              kind: 'openai',
              origin: 'https://api.openai.com',
              credentialRef: 'protected-reference',
            },
            { id: 'other', kind: 'openai', origin: 'https://unsupported.example' },
          ],
          mappings: [
            {
              alias: 'source',
              transportProviderId: 'openai',
              providerId: 'openai',
              upstreamModelId: 'one',
              providerSlug: null,
              verified: true,
            },
            {
              alias: 'unsupported',
              transportProviderId: 'other',
              providerId: 'other',
              upstreamModelId: 'two',
              providerSlug: null,
              verified: true,
            },
          ],
        },
      }),
    new AbortController().signal,
  );
  assert.equal(result.state, 'ready');
  if (result.state !== 'ready') return;
  assert.deepEqual(
    result.data.mappings.map((mapping) => mapping.alias),
    ['source'],
  );
  assert.doesNotMatch(JSON.stringify(result), /credentialRef|protected-reference|unsupported/);
});
