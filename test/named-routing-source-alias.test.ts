import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  attestOwnedConfiguration,
  parseOwnedConfiguration,
} from '../src/configuration/owned-configuration.ts';
import { executeRoutingDryRun, resolveDryRunJevPool } from '../src/routing/dry-run.ts';

const provider = {
  id: 'openai',
  kind: 'openai',
  origin: 'https://api.openai.com',
  credentialRef: 'synthetic:openai',
};
const candidate = {
  id: 'slot',
  transportProviderId: 'openai',
  providerId: 'openai',
  upstreamModelId: 'synthetic-model',
  providerSlug: null,
  priority: 0,
};
const route = {
  id: 'named-work',
  alias: 'my-work',
  sourceAlias: 'approved-chat',
  strategy: 'priority' as const,
  candidates: [candidate],
  research: { enabled: false, environment: 'research', sharePrompt: false },
};
const registry = {
  version: 'approved-v1',
  providers: [provider],
  mappings: [
    {
      alias: 'approved-chat',
      transportProviderId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'synthetic-model',
      providerSlug: null,
      verified: true,
    },
  ],
};
const configuration = () => ({
  schemaVersion: 1,
  providers: [structuredClone(provider)],
  routes: [structuredClone(route)],
});

test('new route IDs attest against exact approved source bindings without granting display ID registry authority', () => {
  const parsed = parseOwnedConfiguration(configuration());
  assert.equal(attestOwnedConfiguration(parsed, registry), 'approved-v1');
  for (const change of [
    (config: ReturnType<typeof configuration>) => {
      if (config.routes[0]) config.routes[0].sourceAlias = 'missing';
    },
    (config: ReturnType<typeof configuration>) => {
      if (config.routes[0]) config.routes[0].alias = 'approved-chat';
    },
    (config: ReturnType<typeof configuration>) => {
      if (config.providers[0]) config.providers[0].credentialRef = 'synthetic:other-account';
    },
    (config: ReturnType<typeof configuration>) => {
      if (config.routes[0]?.candidates[0])
        config.routes[0].candidates[0].upstreamModelId = 'unapproved-model';
    },
  ]) {
    const config = configuration();
    change(config);
    assert.throws(() => attestOwnedConfiguration(parseOwnedConfiguration(config), registry));
  }
});

test('source alias self references, chains, cycles and display ID collisions are rejected', () => {
  const self = configuration();
  assert.ok(self.routes[0]);
  self.routes[0].sourceAlias = self.routes[0].alias;
  assert.throws(() => parseOwnedConfiguration(self));
  const chain = configuration();
  chain.routes.push({
    ...structuredClone(route),
    id: 'second',
    alias: 'my-second',
    sourceAlias: 'my-work',
  });
  assert.throws(() => parseOwnedConfiguration(chain));
  const cycle = configuration();
  assert.ok(cycle.routes[0]);
  cycle.routes[0].sourceAlias = 'my-second';
  cycle.routes.push({
    ...structuredClone(route),
    id: 'second',
    alias: 'my-second',
    sourceAlias: 'my-work',
  });
  assert.throws(() => parseOwnedConfiguration(cycle));
  const duplicate = configuration();
  duplicate.routes.push({ ...structuredClone(route), id: 'second' });
  assert.throws(() => parseOwnedConfiguration(duplicate));
});

test('preview and Jev candidate pools require both source and named model IAM under the evaluated principal', () => {
  const input = {
    requestId: 'preview',
    principalId: 'person',
    principalActive: true,
    route,
    routeVersion: 'draft',
    now: 1000,
  };
  const providerAllow = {
    effect: 'Allow' as const,
    actions: ['llm:UseProvider'],
    resources: ['provider:openai'],
  };
  for (const resources of [['model:my-work'], ['model:approved-chat']]) {
    const statements = [
      providerAllow,
      { effect: 'Allow' as const, actions: ['llm:InvokeModel'], resources },
    ];
    assert.equal(executeRoutingDryRun({ ...input, statements }).routeAllowed, false);
    assert.deepEqual(resolveDryRunJevPool({ ...input, statements }).candidates, []);
  }
  const statements = [
    providerAllow,
    {
      effect: 'Allow' as const,
      actions: ['llm:InvokeModel'],
      resources: ['model:my-work', 'model:approved-chat'],
    },
  ];
  assert.equal(executeRoutingDryRun({ ...input, statements }).routeAllowed, true);
  assert.equal(resolveDryRunJevPool({ ...input, statements }).candidates.length, 1);
});
