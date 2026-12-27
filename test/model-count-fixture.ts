import { discoveryCatalog, type discoveryFixture } from './model-discovery-filters-fixture.ts';

export function countCatalog(kind: 'managed' | 'generic' = 'managed') {
  const models = discoveryCatalog();
  for (const model of models)
    for (const route of model.routes) {
      Object.assign(route, { kind: 'managed' });
      for (const candidate of route.candidates) {
        if (kind === 'generic' && candidate.providerId === 'provider')
          Object.assign(candidate, { providerId: 'registered-custom' });
      }
    }
  return models;
}
export function countRequest(f: ReturnType<typeof discoveryFixture>, query = '') {
  const request = f.request(query);
  const url = new URL(request.url);
  url.pathname += '/count';
  return new Request(url, request);
}
