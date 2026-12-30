import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';

const ollama = (body: unknown) => parseModelCatalog('openai', body, 'ollama');

const gemma4Rich = {
  slug: 'gemma4:31b',
  display_name: 'gemma4:31b',
  default_reasoning_level: 'none',
  supported_reasoning_levels: [
    { effort: 'none', description: 'Disable thinking' },
    { effort: 'medium', description: 'Enable thinking' },
  ],
  shell_type: 'unified_exec',
  visibility: 'list',
  supported_in_api: true,
  priority: 0,
  base_instructions: 'You are a coding assistant.',
  context_window: 262144,
  max_context_window: 262144,
  supported_reasoning_summary_parameter: false,
  support_verbosity: false,
  truncation_policy: { mode: 'tokens', limit: 10000 },
  experimental_supported_tools: [],
  input_modalities: ['text', 'image'],
} as const;

const beamRich = {
  slug: 'beam',
  display_name: 'beam',
  default_reasoning_level: 'max',
  shell_type: 'unified_exec',
  visibility: 'list',
  supported_in_api: true,
  priority: 0,
  context_window: 1048576,
  max_context_window: 1048576,
  input_modalities: ['text'],
} as const;

const hiddenRich = {
  slug: 'clef-2:35b-a3b',
  display_name: 'clef-2:35b-a3b',
  shell_type: 'disabled',
  visibility: 'hide',
  supported_in_api: false,
  priority: 0,
  context_window: 65536,
  max_context_window: 65536,
  input_modalities: ['text', 'image'],
} as const;

const liveOllamaEnvelope = {
  object: 'list',
  data: [
    { id: 'gemma4:31b', object: 'model', created: 1775149200, owned_by: 'ollama' },
    { id: 'beam', object: 'model', created: 1792155600, owned_by: 'ollama' },
    { id: 'clef-2:35b-a3b', object: 'model', created: 1797008400, owned_by: 'ollama' },
    { id: 'gpt-oss:120b', object: 'model', created: 1754352000, owned_by: 'ollama' },
  ],
  models: [gemma4Rich, beamRich, hiddenRich],
};

test('Ollama dual-envelope parser matches data ids to rich slug/id metadata without cross-contamination', () => {
  const parsed = ollama(liveOllamaEnvelope);
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((model) => [model.id, model]));

  assert.equal(parsed.skipped, 1);
  assert.deepEqual([...byId.keys()].sort(), ['beam', 'gemma4:31b', 'gpt-oss:120b']);
  assert.deepEqual(byId.get('gemma4:31b'), {
    id: 'gemma4:31b',
    modality: 'chat',
    inputModalities: ['text', 'image'],
    outputModalities: ['text'],
    supportedEndpoints: ['/v1/chat/completions'],
    classificationSource: 'provider',
  });
  assert.deepEqual(byId.get('beam'), {
    id: 'beam',
    modality: 'chat',
    inputModalities: ['text'],
    outputModalities: ['text'],
    supportedEndpoints: ['/v1/chat/completions'],
    classificationSource: 'provider',
  });
  // A data row with no matching rich row still parses from its bare fields, without borrowing
  // another model's modalities.
  assert.equal(byId.get('gpt-oss:120b')?.modality, 'chat');
  assert.equal(byId.get('gpt-oss:120b')?.classificationSource, 'heuristic');
  assert.deepEqual(byId.get('gpt-oss:120b')?.inputModalities, ['text']);
  assert.equal(byId.get('gpt-oss:120b')?.inputModalities?.includes('image'), false);
  assert.equal(byId.get('clef-2:35b-a3b'), undefined);
});

test('Ollama dual-envelope parser matches rich entries by id as well as slug and never by prefix', () => {
  const parsed = ollama({
    object: 'list',
    data: [
      { id: 'gemma4:31b', object: 'model', owned_by: 'ollama' },
      { id: 'gemma4:31b-vision', object: 'model', owned_by: 'ollama' },
      { id: 'gemma4', object: 'model', owned_by: 'ollama' },
    ],
    models: [
      { id: 'gemma4:31b', supported_in_api: true, input_modalities: ['text', 'image'] },
      { slug: 'gemma4:31b-vision', supported_in_api: true, input_modalities: ['text'] },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((model) => [model.id, model]));
  assert.deepEqual(byId.get('gemma4:31b')?.inputModalities, ['text', 'image']);
  assert.deepEqual(byId.get('gemma4:31b-vision')?.inputModalities, ['text']);
  assert.equal(byId.get('gemma4')?.inputModalities?.includes('image'), false);
  assert.notEqual(byId.get('gemma4')?.classificationSource, 'provider');
});

test('duplicate rich slugs and conflicting declarations fail closed without mixing models', () => {
  const parsed = ollama({
    object: 'list',
    data: [
      { id: 'llama-conflict', object: 'model' },
      { id: 'llama-split', object: 'model', input_modalities: ['text'] },
      { id: 'llama-agree', object: 'model', input_modalities: ['text', 'image'] },
    ],
    models: [
      { slug: 'llama-conflict', supported_in_api: true, input_modalities: ['text', 'image'] },
      { slug: 'llama-conflict', supported_in_api: true, input_modalities: ['text'] },
      { slug: 'llama-split', supported_in_api: true, input_modalities: ['text', 'image'] },
      { slug: 'llama-agree', supported_in_api: true, input_modalities: ['text', 'image'] },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((model) => [model.id, model]));
  assert.equal(byId.has('llama-conflict'), false);
  // Data and rich declarations disagree: fail closed to the intersection (text only).
  assert.equal(byId.get('llama-split')?.classificationSource, 'provider');
  assert.deepEqual(byId.get('llama-split')?.inputModalities, ['text']);
  assert.equal(byId.get('llama-agree')?.classificationSource, 'provider');
  assert.deepEqual(byId.get('llama-agree')?.inputModalities, ['text', 'image']);
});

test('malformed rich rows and non-array models do not break ordinary catalog parsing', () => {
  const ordinary = ollama({
    data: [{ id: 'gpt-4o', object: 'model' }],
  });
  assert.equal(ordinary?.models[0]?.modality, 'chat');
  assert.equal(ordinary?.models[0]?.classificationSource, 'heuristic');

  const malformed = ollama({
    object: 'list',
    data: [
      { id: 'gemma4:31b', object: 'model' },
      { id: 'llama-ok', object: 'model' },
    ],
    models: [
      null,
      'not-an-object',
      { slug: '', input_modalities: ['text', 'image'], supported_in_api: true },
      { slug: 'gemma4:31b', supported_in_api: true, input_modalities: 'image' },
      { slug: 'llama-ok', supported_in_api: true, input_modalities: ['text', 7, 'image'] },
    ],
  });
  assert.ok(malformed);
  const byId = new Map(malformed.models.map((model) => [model.id, model]));
  assert.equal(byId.get('gemma4:31b')?.inputModalities?.includes('image'), false);
  assert.notEqual(byId.get('gemma4:31b')?.classificationSource, 'provider');
  assert.deepEqual(byId.get('llama-ok')?.inputModalities, ['text', 'image']);
  assert.equal(byId.get('llama-ok')?.classificationSource, 'provider');

  const stringModels = ollama({
    data: [{ id: 'gpt-4o-mini', object: 'model' }],
    models: 'not-an-array',
  });
  assert.equal(stringModels?.models[0]?.id, 'gpt-4o-mini');
  assert.equal(stringModels?.models[0]?.modality, 'chat');

  const modelsOnly = parseModelCatalog('google', {
    models: [{ name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'] }],
  });
  assert.equal(modelsOnly?.models[0]?.id, 'gemini-3-flash');
  assert.equal(modelsOnly?.models[0]?.modality, 'chat');
});

test('rich non-chat declarations and supported_in_api false stay excluded from chat vision', () => {
  const parsed = ollama({
    object: 'list',
    data: [
      { id: 'embed-model', object: 'model' },
      { id: 'disabled-vision', object: 'model' },
      { id: 'audio-model', object: 'model' },
    ],
    models: [
      {
        slug: 'embed-model',
        supported_in_api: true,
        input_modalities: ['text'],
        output_modalities: ['embeddings'],
      },
      { slug: 'disabled-vision', supported_in_api: false, input_modalities: ['text', 'image'] },
      {
        slug: 'audio-model',
        supported_in_api: true,
        input_modalities: ['text'],
        output_modalities: ['audio'],
      },
    ],
  });
  assert.ok(parsed);
  const byId = new Map(parsed.models.map((model) => [model.id, model]));
  assert.equal(byId.get('embed-model')?.chat, false);
  assert.equal(byId.get('embed-model')?.modality, 'embeddings');
  assert.equal(byId.get('disabled-vision'), undefined);
  assert.equal(byId.get('audio-model')?.chat, false);
  assert.equal(byId.get('audio-model')?.modality, 'audio');
});

for (const reverse of [false, true]) {
  test(`Ollama rejects cross-key matches and duplicate exclusions (reverse=${reverse})`, () => {
    const vision = { input_modalities: ['text', 'image'], output_modalities: ['text'] };
    const data = [
      { id: 'a' },
      { id: 'b' },
      { id: 'ok' },
      { id: 'duplicate', ...vision },
      { id: 'duplicate', input_modalities: ['text'] },
      { id: 'hidden', ...vision },
      { id: 'conflict', ...vision },
    ];
    const models = [
      { slug: 'a', id: 'b', ...vision },
      { slug: 'duplicate', ...vision },
      { slug: 'hidden', ...vision },
      { id: 'hidden', supported_in_api: false },
      { slug: 'conflict', ...vision },
      { slug: 'conflict', input_modalities: ['text'] },
    ];
    if (reverse) {
      data.reverse();
      models.reverse();
    }
    assert.deepEqual(
      ollama({ data, models })?.models.map((row) => row.id),
      ['ok'],
    );
  });
}

test('only Ollama enriches inputs and rich rows never supply free evidence', () => {
  const body = {
    data: [{ id: 'llama-chat', price: 'paid' }],
    models: [{ slug: 'llama-chat', price: 'free', cost: 0, input_modalities: ['text', 'image'] }],
  };
  assert.equal(ollama(body)?.models[0]?.freeEvidence, undefined);
  assert.deepEqual(
    parseModelCatalog('openai', body),
    parseModelCatalog('openai', { data: body.data }),
  );
});

test('rich text cannot erase base audio output', () => {
  const result = ollama({
    data: [{ id: 'llama-chat', output_modalities: ['audio'] }],
    models: [
      { slug: 'llama-chat', input_modalities: ['text', 'image'], output_modalities: ['text'] },
    ],
  });
  assert.equal(result?.models[0]?.modality, 'audio');
});

for (const contrary of [
  { capabilities: { chat: false } },
  { type: 'embeddings' },
  { supported_endpoint_types: ['embeddings'] },
  { architecture: { output_modalities: ['audio'] } },
  { modalities: { input: ['text'] } },
]) {
  test(`Ollama respects rich exclusions ${JSON.stringify(contrary)}`, () => {
    const model = ollama({
      data: [{ id: gemma4Rich.slug }],
      models: [{ ...gemma4Rich, ...contrary }],
    })?.models[0];
    assert.ok(model);
    assert.equal(model.modality === 'chat' && model.inputModalities?.includes('image'), false);
  });
}

for (const side of ['base', 'rich']) {
  for (const arrow of [{ architecture: { modality: 'text->text' } }, { modality: 'text->text' }]) {
    test(`Ollama respects ${side} ${JSON.stringify(arrow)} against rich image inputs`, () => {
      const result = ollama({
        data: [{ id: gemma4Rich.slug, ...(side === 'base' ? arrow : {}) }],
        models: [{ ...gemma4Rich, ...(side === 'rich' ? arrow : {}) }],
      });
      assert.deepEqual(result?.models[0]?.inputModalities, ['text']);
    });
  }
}

for (const nested of [false, true]) {
  test(`disjoint Ollama arrows cannot restore image input (nested=${nested})`, () => {
    const arrow = (modality: string) => (nested ? { architecture: { modality } } : { modality });
    const parse = (output: string) =>
      ollama({
        data: [{ id: gemma4Rich.slug, ...arrow(`image->${output}`) }],
        models: [{ ...gemma4Rich, ...arrow('text->text') }],
      })?.models[0];
    const chat = parse('text');
    assert.ok(chat);
    assert.notEqual(chat.inputModalities?.includes('image'), true);
    assert.equal(parse('audio')?.modality, 'audio');
  });
}
