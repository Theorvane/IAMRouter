import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  defaultDiscoveryPolicy,
  parseDiscoveryJson,
  selectDiscoveryCandidates,
} from '../src/providers/discovery-policy.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';

test('raw-price provenance does not alter parsed values or leak into catalogue JSON', () => {
  const raw =
    '{"data":[{"id":"gpt-4o-paid","pricing":{"prompt":1e-9999,"completion":0}},{"id":"gpt-4o-zero","pricing":{"prompt":0,"completion":0e-9999}}],"extra":[0,1e-9999]}';
  const parsed = parseDiscoveryJson(raw);
  assert.deepEqual(parsed, JSON.parse(raw));
  assert.equal(JSON.stringify(parsed), JSON.stringify(JSON.parse(raw)));
  assert.deepEqual(
    selectDiscoveryCandidates('reviewed', parseModelCatalog('openai', parsed)?.models ?? []).map(
      (row) => row.id,
    ),
    ['gpt-4o-zero'],
  );
});

test('official direct defaults pass all parsed models while mixed hosts require evidence', () => {
  for (const kind of ['openai', 'google', 'mistral'])
    assert.equal(defaultDiscoveryPolicy(kind), 'all');
  for (const kind of ['custom', 'openrouter', 'cohere', 'groq', 'deepseek', 'xai'])
    assert.equal(defaultDiscoveryPolicy(kind), 'reviewed');
  const rows =
    parseModelCatalog('openai', {
      data: [
        { id: 'gpt-free', pricing: { prompt: '0', completion: '0', request: 0 } },
        { id: 'gpt-paid', pricing: { prompt: '0', completion: '0.01' } },
        { id: 'gpt-unknown' },
        { id: 'gpt-mixed', pricing: { prompt: 0, completion: 0, request: 'unknown' } },
        { id: 'gpt-claim:free' },
      ],
    })?.models ?? [];
  assert.deepEqual(
    selectDiscoveryCandidates('all', rows).map((m) => m.id),
    rows.map((m) => m.id),
  );
  assert.deepEqual(
    selectDiscoveryCandidates('reviewed', rows).map((m) => m.id),
    ['gpt-free'],
  );
});

test('reviewed cap and duplicate evidence are deterministic and never rename a binding', () => {
  const data = Array.from({ length: 505 }, (_, i) => ({
    id: `gpt-${String(i).padStart(3, '0')}`,
    pricing: { prompt: 0, completion: 0 },
  }));
  const rows = parseModelCatalog('openai', { data: [...data].reverse() })?.models ?? [];
  const chosen = selectDiscoveryCandidates('reviewed', rows);
  assert.equal(chosen.length, 500);
  assert.equal(chosen[0]?.id, 'gpt-000');
  assert.equal(chosen.at(-1)?.id, 'gpt-499');
  assert.equal(selectDiscoveryCandidates('all', rows).length, 505);
  for (const values of [
    [{ id: 'gpt-a', pricing: { prompt: 0, completion: 0 } }, { id: 'gpt-a' }],
    [{ id: 'gpt-a' }, { id: 'gpt-a', pricing: { prompt: 0, completion: 0 } }],
  ])
    assert.equal(
      selectDiscoveryCandidates(
        'reviewed',
        parseModelCatalog('openai', { data: values })?.models ?? [],
      ).length,
      0,
    );
});

test('strict freeEvidence rejects raw underflow, overflow, paid components and conflicting duplicates', () => {
  const rows = (body: unknown) => parseModelCatalog('openai', body)?.models ?? [];
  const raw = rows(
    parseDiscoveryJson(
      '{"data":[' +
        '{"id":"zero","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"flat-free","price":"free"},' +
        '{"id":"flat-zero","price":0},' +
        '{"id":"underflow","pricing":{"prompt":1e-9999,"completion":0}},' +
        '{"id":"underflow-extra","pricing":{"prompt":0,"completion":0,"request":1e-9999}},' +
        '{"id":"unrelated-underflow","pricing":{"prompt":0,"completion":0},"score":1e-400},' +
        '{"id":"overflow","price":1e400},' +
        '{"id":"paid-component","pricing":{"prompt":0,"completion":0,"request":0.01}},' +
        '{"id":"dup-free-paid","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-paid","pricing":{"prompt":1,"completion":0}},' +
        '{"id":"dup-paid-free","pricing":{"prompt":1,"completion":0}},' +
        '{"id":"dup-paid-free","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-unknown","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-unknown"},' +
        '{"id":"dup-free-free","pricing":{"prompt":0,"completion":0}},' +
        '{"id":"dup-free-free","pricing":{"prompt":0,"completion":0}}' +
        ']}',
    ),
  );
  const byId = new Map(raw.map((entry) => [entry.id, entry]));
  assert.equal(byId.get('zero')?.freeEvidence, true);
  assert.equal(byId.get('flat-free')?.freeEvidence, true);
  assert.equal(byId.get('flat-zero')?.freeEvidence, undefined);
  assert.equal(byId.get('underflow')?.freeEvidence, undefined);
  assert.equal(byId.get('underflow-extra')?.freeEvidence, undefined);
  assert.equal(byId.get('unrelated-underflow')?.freeEvidence, true);
  assert.equal(byId.get('overflow')?.freeEvidence, undefined);
  assert.equal(byId.get('paid-component')?.freeEvidence, undefined);
  assert.equal(byId.get('dup-free-paid')?.freeEvidence, undefined);
  assert.equal(byId.get('dup-paid-free')?.freeEvidence, undefined);
  assert.equal(byId.get('dup-free-unknown')?.freeEvidence, undefined);
  assert.equal(byId.get('dup-free-free')?.freeEvidence, true);
  for (const entry of raw) assert.equal('priceClass' in entry, false);
});
