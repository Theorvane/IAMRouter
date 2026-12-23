import type { CatalogRequest } from './catalog-client.ts';
import type { ModelRouterPanelEnv } from './model-router-panel.ts';

/** The supplied session request owns CSRF rotation; this adapter owns only JSON transport. */
export function createSelfServicePanelRequest(
  request: CatalogRequest,
  signal: AbortSignal,
): ModelRouterPanelEnv['request'] {
  return (path, init) =>
    request(path, {
      cache: 'no-store',
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
      headers: {
        'x-iamrouter-management': '1',
        accept: 'application/json',
        ...(init ? { 'content-type': 'application/json' } : {}),
      },
      ...(init ? { method: init.method, body: JSON.stringify(init.body) } : {}),
    });
}
