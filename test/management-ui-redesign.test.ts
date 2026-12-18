import assert from 'node:assert/strict';
import test from 'node:test';
import { buildManagementBrowser } from '../scripts/build-management-browser.ts';
import { startManagementPreview } from '../scripts/preview-management.ts';
import { mountManagementBoundaryView } from '../src/management/boundary-view.ts';
import { createManagementBrowserHandler } from '../src/management/browser-http.ts';
import type { CatalogElement } from '../src/management/catalog-view.ts';
import { mountManagementOperations } from '../src/management/operations-app.ts';

class Element implements CatalogElement {
  textContent: string | null = null;
  value = '';
  attributes: Record<string, string> = {};
  children: Element[] = [];
  listeners: Record<string, () => void> = {};
  ownerDocument = { createElement: (tag: string) => new Element(tag) };
  readonly tag: string;
  readonly tagName: string;
  parent: Element | null = null;
  focused = 0;
  constructor(tag = 'div') {
    this.tag = tag;
    this.tagName = tag.toUpperCase();
  }
  setAttribute(key: string, value: string) {
    this.attributes[key] = value;
  }
  append(...nodes: Element[]) {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes: Element[]) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.textContent = null;
    this.append(...nodes);
  }
  addEventListener(type: string, listener: () => void) {
    this.listeners[type] = listener;
  }
  closest(selector: string): Element | null {
    let cursor: Element | null = this;
    while (cursor) {
      if (cursor.tag === selector.toLowerCase()) return cursor;
      cursor = cursor.parent;
    }
    return null;
  }
  focus() {
    this.focused += 1;
  }
}

const nodes = (root: Element): Element[] => [root, ...root.children.flatMap(nodes)];
const text = (root: Element) =>
  nodes(root)
    .map((n) => n.textContent ?? '')
    .join(' ');
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function click(root: Element, label: string) {
  const node = nodes(root).find((n) => n.tag === 'button' && n.textContent === label);
  assert.ok(node, `Missing button: ${label}`);
  node.listeners.click?.();
  return node;
}
const adapter = () => ({ save: () => 'started' as const, dispose() {} });

test('app.css exposes CSP-safe FreeLLMAPI-informed monochrome tokens and unified component classes', async () => {
  const handle = createManagementBrowserHandler({
    javascript: 'export {};',
    application: async () => new Response('', { status: 404 }),
  });
  const cssRes = await handle(new Request('https://example.test/management/app.css'));
  assert.equal(cssRes.status, 200);
  const csp = cssRes.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes("style-src 'self'"));
  assert.ok(!csp.includes('unsafe-inline'));
  const css = await cssRes.text();
  for (const token of [
    '--og-bg:',
    '--og-card:',
    '--og-fg:',
    '--og-border:',
    '.og-topbar',
    '.og-page-header',
    '.og-kpi-grid',
    '.og-segmented',
    '.og-filter-grid',
    '.og-empty-card',
    '.og-boundary-card',
    '.og-secret-reveal',
    '.og-cfg-panel',
    'tabular-nums',
  ]) {
    assert.ok(css.includes(token), `Missing stylesheet rule/token: ${token}`);
  }
  assert.doesNotMatch(css, /@import|url\(/);
});

test('operations shell supports Overview landing, per-card 403 resilience, and integrated Models tab', async () => {
  const root = new Element('main');
  const calls: string[] = [];
  const app = mountManagementOperations(
    root,
    async (path) => {
      calls.push(path);
      if (path === '/management/v1/principal') {
        return Response.json({ id: 'human-admin-01', kind: 'human' });
      }
      if (path === '/management/v1/models') {
        return Response.json({
          object: 'list',
          data: [
            {
              id: 'chat/primary',
              object: 'model',
              created: 1735689600,
              owned_by: 'iamrouter',
              name: 'Primary Chat',
              description: '',
              context_length: null,
            },
          ],
        });
      }
      if (path === '/management/v1/routing-configurations/read') {
        return Response.json({ publication: { revision: 2, generation: 7 } });
      }
      if (path.startsWith('/management/v1/usage')) {
        // Usage 403 on Overview must NOT lock out the entire shell!
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 404 });
    },
    adapter,
    { initialView: 'overview' },
  );
  await tick();
  await tick();
  const rendered = text(root);
  assert.match(rendered, /Overview/);
  assert.match(rendered, /human-admin-01/);
  assert.match(rendered, /1 published alias/);
  assert.match(rendered, /Rev 2 · Gen 7/);
  assert.match(rendered, /Runtime readiness: unknown/);
  assert.match(rendered, /Access denied \(HTTP 403\)/);
  assert.doesNotMatch(rendered, /Ready/);
  // Strictly 1 h1 and 0 nested <main>, 0 inline styles
  assert.equal(nodes(root).filter((n) => n.tag === 'h1').length, 1);
  assert.equal(nodes(root).filter((n) => n.tag === 'main').length, 1);
  assert.equal(
    nodes(root).some((n) => 'style' in n.attributes),
    false,
  );

  // Navigate to Models tab inside operations shell
  click(root, 'Models');
  await tick();
  await tick();
  assert.match(text(root), /Models available to your identity/);
  assert.match(text(root), /chat\/primary/);
  assert.match(text(root), /Empty description/);
  assert.equal(nodes(root).filter((n) => n.tag === 'h1').length, 1);
  assert.equal(nodes(root).filter((n) => n.tag === 'main').length, 1);
  app.dispose();
});

test('Overview 401 still fails closed and clears private DOM immediately', async () => {
  const root = new Element('main');
  const app = mountManagementOperations(
    root,
    async () => new Response(null, { status: 401 }),
    adapter,
    { initialView: 'overview' },
  );
  await tick();
  await tick();
  assert.match(text(root), /Sign-in required/);
  assert.equal(nodes(root).filter((n) => n.tag === 'button').length, 0);
  // Boundary inside <main> does not create nested <main>
  assert.equal(nodes(root).filter((n) => n.tag === 'main').length, 1);
  app.dispose();
});

test('boundary view avoids nested <main> inside a <main> ancestor while keeping standalone <main>', () => {
  const insideMainRoot = new Element('main');
  mountManagementBoundaryView(insideMainRoot, 'denied');
  assert.equal(insideMainRoot.children[0]?.tag, 'section');
  assert.ok((insideMainRoot.children[0]?.attributes.class ?? '').includes('og-boundary-card'));

  const standaloneRoot = new Element('div');
  mountManagementBoundaryView(standaloneRoot, 'denied');
  assert.equal(standaloneRoot.children[0]?.tag, 'main');
  assert.ok((standaloneRoot.children[0]?.attributes.class ?? '').includes('og-boundary-card'));
});

test('unified preview server enforces strict CSP, synthetic read-only banner, and 405 on writes/inference', async () => {
  const preview = await startManagementPreview(0);
  try {
    const base = preview.url;
    const htmlRes = await fetch(`${base}/management`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') ?? '';
    assert.equal(
      csp,
      "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; img-src 'self'",
    );
    const html = await htmlRes.text();
    assert.doesNotMatch(html, /<style/i);
    assert.match(html, /\/management\/app\.css/);

    const cssRes = await fetch(`${base}/management/app.css`);
    assert.equal(cssRes.status, 200);
    assert.match(await cssRes.text(), /--og-bg:/);

    const jsRes = await fetch(`${base}/management/app.js`);
    assert.equal(jsRes.status, 200);
    const js = await jsRes.text();
    assert.match(js, /PREVIEW · SAMPLE DATA · INFERENCE DISABLED/);
    assert.doesNotMatch(js, /localStorage|sessionStorage/);

    // Read-only synthetic endpoints work
    const modelsRes = await fetch(`${base}/management/v1/models`);
    assert.equal(modelsRes.status, 200);
    const principalRes = await fetch(`${base}/management/v1/principal`);
    assert.equal(principalRes.status, 200);

    // All mutations & inference MUST return 405
    for (const [method, path] of [
      ['POST', '/v1/chat/completions'],
      ['POST', '/management/v1/proxy-tokens'],
      ['POST', '/management/v1/proxy-tokens/revoke'],
      ['POST', '/management/v1/routing-configurations/create'],
      ['POST', '/management/v1/routing-configurations/publish'],
    ] as const) {
      const blocked = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(blocked.status, 405, `Expected 405 for ${method} ${path}`);
    }
  } finally {
    await preview.close();
  }
});

test('redesigned operations-app builds cleanly within strict browser-only bundle boundary', async () => {
  const js = await buildManagementBrowser({
    root: process.cwd(),
    entry: 'src/management/operations-app.ts',
  });
  assert.match(js, /mountManagementOperations/);
  assert.doesNotMatch(js, /process\.env|node:|localStorage|sessionStorage/);
});

test('mobile active nav hover and focus-visible preserve primary foreground contrast', async () => {
  const handler = createManagementBrowserHandler({
    javascript: 'export {};',
    application: async () => new Response('not found', { status: 404 }),
  });
  const css = await (await handler(new Request('http://127.0.0.1/management/app.css'))).text();
  const desktopIndex = css.indexOf('@media (min-width: 48rem)');
  assert.ok(desktopIndex > 0, 'Expected desktop media query');
  const mobileCss = css.slice(0, desktopIndex);
  assert.match(
    mobileCss,
    /#app button\.og-ops-nav-button\[aria-pressed="true"\]:hover:not\(:disabled\)[^{]*\{[^}]*color:\s*var\(--og-primary-fg\)/u,
  );
  assert.match(
    mobileCss,
    /#app button\.og-ops-nav-button\[aria-pressed="true"\]:focus-visible:not\(:disabled\)[^{]*\{[^}]*color:\s*var\(--og-primary-fg\)/u,
  );
});

test('Overview updates KPI cards in place without detaching focused CTA buttons across 200/403/503', async () => {
  for (const outcome of ['200', '403', '503'] as const) {
    let resolveUsage!: (res: Response) => void;
    const usageDeferred = new Promise<Response>((resolve) => {
      resolveUsage = resolve;
    });
    const root = new Element('main');
    const app = mountManagementOperations(
      root,
      async (path) => {
        if (path === '/management/v1/principal') {
          return Response.json({ id: 'human-1', kind: 'human' });
        }
        if (path === '/management/v1/models') {
          return Response.json({ object: 'list', data: [] });
        }
        if (path === '/management/v1/routing-configurations/read') {
          return Response.json({ publication: { revision: 2, generation: 7 } });
        }
        if (path.startsWith('/management/v1/usage')) {
          return usageDeferred;
        }
        return new Response(null, { status: 404 });
      },
      adapter,
      { initialView: 'overview' },
    );
    await tick();
    const initialCta = nodes(root).find(
      (n) => n.tag === 'button' && n.textContent === 'Open models',
    );
    assert.ok(initialCta, `Expected Open models CTA before usage settles (${outcome})`);
    // Simulate passive mount: no forced focus() call occurred.
    assert.equal(initialCta.focused, 0);

    resolveUsage(
      outcome === '200'
        ? Response.json({
            object: 'list',
            data: [
              {
                principalId: 'human-1',
                credentialId: 'cred-1',
                policyVersions: [{ id: 'org-policy', version: 'v1' }],
                requestId: 'req-1',
                attemptId: 'att-1',
                modelAlias: 'chat/primary',
                routeKind: 'managed',
                upstreamModelId: 'gpt-4.1-mini',
                selectedCandidateId: 'cand-1',
                actualInferenceProviderId: 'openai',
                occurredAt: 1796090400000,
                latencyMs: 250,
                outcome: 'succeeded',
                possiblyBilled: false,
                possibleDuplicate: false,
                usage: {
                  status: 'reported',
                  promptTokens: 10,
                  completionTokens: 5,
                  totalTokens: 15,
                },
                estimatedCost: null,
                upstreamBilledCost: null,
              },
            ],
            has_more: false,
            next_cursor: null,
          })
        : new Response(null, { status: Number(outcome) }),
    );
    await tick();
    await tick();

    const afterCta = nodes(root).find((n) => n.tag === 'button' && n.textContent === 'Open models');
    assert.strictEqual(
      afterCta,
      initialCta,
      `Expected Open models CTA node to stay connected in place after ${outcome}`,
    );
    if (outcome === '200') assert.match(text(root), /1 record/);
    if (outcome === '403') assert.match(text(root), /Access denied \(HTTP 403\)/);
    if (outcome === '503') assert.match(text(root), /Unavailable/);

    // Activating the preserved CTA navigates to Models cleanly.
    initialCta.listeners.click?.();
    await tick();
    await tick();
    assert.match(text(root), /Models available to your identity|No models are available/);
    app.dispose();
  }

  // Navigating away before Overview usage settles must drop the late response without mutating Models.
  let resolveLateUsage!: (res: Response) => void;
  const lateUsage = new Promise<Response>((resolve) => {
    resolveLateUsage = resolve;
  });
  const navRoot = new Element('main');
  const navApp = mountManagementOperations(
    navRoot,
    async (path) => {
      if (path === '/management/v1/principal')
        return Response.json({ id: 'human-1', kind: 'human' });
      if (path === '/management/v1/models') return Response.json({ object: 'list', data: [] });
      if (path === '/management/v1/routing-configurations/read') {
        return Response.json({ publication: { revision: 1, generation: 1 } });
      }
      if (path.startsWith('/management/v1/usage')) return lateUsage;
      return new Response(null, { status: 404 });
    },
    adapter,
    { initialView: 'overview' },
  );
  await tick();
  const modelsCta = nodes(navRoot).find(
    (n) => n.tag === 'button' && n.textContent === 'Open models',
  );
  assert.ok(modelsCta);
  modelsCta.listeners.click?.();
  await tick();
  await tick();
  const beforeLateText = text(navRoot);
  resolveLateUsage(
    Response.json({ object: 'list', data: [{ id: 'late' }], has_more: false, next_cursor: null }),
  );
  await tick();
  await tick();
  assert.equal(text(navRoot), beforeLateText);
  assert.doesNotMatch(text(navRoot), /Recent usage page sample/);
  navApp.dispose();
});

test('preview server emits accurate 405 Allow headers and 404 for unknown endpoints', async () => {
  const preview = await startManagementPreview(0);
  try {
    const base = preview.url;

    // GET/HEAD-only synthetic read endpoints support HEAD and reject mutating methods with 405 + Allow: GET, HEAD
    const headModels = await fetch(`${base}/management/v1/models`, { method: 'HEAD' });
    assert.equal(headModels.status, 200);
    assert.equal(await headModels.text(), '');

    for (const [method, path] of [
      ['DELETE', '/management/v1/models'],
      ['DELETE', '/management/v1/models/chat%2Fprimary'],
      ['POST', '/management/v1/principal'],
      ['PUT', '/management/v1/me'],
      ['POST', '/management/v1/usage'],
      ['DELETE', '/management/v1/audit'],
    ] as const) {
      const res = await fetch(`${base}${path}`, { method });
      assert.equal(res.status, 405, `Expected 405 for ${method} ${path}`);
      assert.equal(
        res.headers.get('allow'),
        'GET, HEAD',
        `Expected Allow: GET, HEAD for ${method} ${path}`,
      );
    }

    // POST-only read endpoint rejects non-POST with 405 + Allow: POST
    const readGet = await fetch(`${base}/management/v1/routing-configurations/read`, {
      method: 'GET',
    });
    assert.equal(readGet.status, 405);
    assert.equal(readGet.headers.get('allow'), 'POST');

    // Disabled write/inference/approved-registry/CSV routes emit 405 with explicit Allow header
    for (const [method, path, body] of [
      ['POST', '/v1/chat/completions', '{}'],
      ['POST', '/management/v1/proxy-tokens', '{}'],
      ['POST', '/management/v1/proxy-tokens/revoke', '{}'],
      ['POST', '/management/v1/routing-configurations/create', '{}'],
      ['POST', '/management/v1/routing-configurations/publish', '{}'],
      ['POST', '/management/v1/routing-configurations/import', '{}'],
      ['POST', '/management/v1/routing-configurations/approved-registry', '{}'],
      ['POST', '/management/v1/routing-configurations/read', '{"view":"approved-registry"}'],
      ['GET', '/management/v1/usage?format=csv', undefined],
      ['GET', '/management/v1/audit?format=csv', undefined],
    ] as const) {
      const init: RequestInit =
        body !== undefined
          ? { method, headers: { 'content-type': 'application/json' }, body }
          : { method };
      const res = await fetch(`${base}${path}`, init);
      assert.equal(res.status, 405, `Expected 405 for ${method} ${path}`);
      assert.ok(res.headers.has('allow'), `Expected Allow header on 405 for ${method} ${path}`);
      assert.equal(res.headers.get('allow'), '');
    }

    // Unknown paths still return 404
    const missing = await fetch(`${base}/management/v1/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await preview.close();
  }
});

test('integrated Models retries the unavailable detail without returning to the list', async () => {
  const root = new Element('main');
  const model = { id: 'demo', object: 'model', created: 1, owned_by: 'iamrouter' };
  const requests: string[] = [];
  let fail = true;
  const app = mountManagementOperations(
    root,
    async (path) => {
      requests.push(path);
      if (!path.endsWith('/demo')) return Response.json({ object: 'list', data: [model] });
      return fail ? new Response(null, { status: 503 }) : Response.json(model);
    },
    adapter,
    { initialView: 'models' },
  );
  try {
    await tick();
    const retired = click(root, 'demo');
    await tick();
    retired.listeners.click?.();
    const count = requests.length;
    fail = false;
    const retry = click(root, 'Retry model lookup');
    await tick();
    retry.listeners.click?.();
    assert.equal(requests.length, count + 1);
    assert.deepEqual(requests.slice(-2), [
      '/management/v1/models/demo',
      '/management/v1/models/demo',
    ]);
    assert.match(text(root), /Published by/);
  } finally {
    app.dispose();
  }
});
