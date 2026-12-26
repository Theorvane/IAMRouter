import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createManagementBrowserHandler } from '../src/management/browser-http.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { mountManagementDashboard } from '../src/management/builtin-management-dashboard.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const origin = 'https://management.synthetic.test';
const icons = [
  ['/favicon.svg', 'iamrouter-favicon.svg', 'image/svg+xml; charset=utf-8'],
  ['/favicon-16.png', 'favicon-16.png', 'image/png'],
  ['/favicon-32.png', 'favicon-32.png', 'image/png'],
  ['/apple-touch-icon.png', 'apple-touch-icon-180.png', 'image/png'],
] as const;

const asset = (name: string) => readFile(new URL(`../assets/brand/${name}`, import.meta.url));
const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());
const imageHeaders = {
  host: new URL(origin).host,
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'no-cors',
  'sec-fetch-dest': 'image',
};

function builtin(path: string, headers: Record<string, string> = imageHeaders) {
  const response = managementBrowserResponse(new Request(origin + path, { headers }), origin);
  assert.ok(response, path);
  return response;
}

async function loginDocument() {
  return builtin('/management', {
    ...imageHeaders,
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
  }).text();
}

const workspace = createManagementBrowserHandler({
  javascript: 'export {};',
  application: async () => new Response('not found', { status: 404 }),
});

function iconLinks(html: string): string[] {
  return [...html.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="([^"]+)"/gu)].map(
    (match) => match[1] ?? '',
  );
}

type Shape = Record<string, string>;
const geometry = ['x', 'y', 'width', 'height', 'rx'] as const;

/** Bars and gradient references of one mark, from markup. */
function marksIn(markup: string) {
  const attributes = (tag: string): Shape =>
    Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/gu)].map((m) => [m[1], m[2]]));
  return {
    ids: [...markup.matchAll(/<linearGradient[^>]*\bid="([^"]+)"/gu)].map((m) => m[1] ?? ''),
    bars: [...markup.matchAll(/<rect\b[^>]*>/gu)].map((m) => attributes(m[0])),
  };
}

function assertLouverSlats(bars: Shape[], ids: string[], canonical: Shape[]) {
  const numbers = (list: Shape[]) => list.map((bar) => geometry.map((key) => Number(bar[key])));
  assert.deepEqual(numbers(bars), numbers(canonical));
  assert.equal(ids.length, 2);
  const [blue, gold] = ids;
  assert.deepEqual(
    bars.map((bar) => bar.fill),
    [blue, blue, gold, gold].map((id) => `url(#${id})`),
  );
}

function dashboardEmblem() {
  const root = new FakeNode('div');
  mountManagementDashboard({
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    request: async () => {
      throw new Error('unused');
    },
    now: () => 0,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  }).open({
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: false,
      audit: false,
      routingConfiguration: false,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
    },
  });
  const emblem = all(root).find((node) => node.attributes.class === 'emblem');
  assert.ok(emblem);
  return all(emblem);
}

test('both management handlers serve and link the brand kit icons unchanged', async () => {
  const documents = [
    await loginDocument(),
    await (await workspace(new Request('http://127.0.0.1/management'))).text(),
  ];
  for (const html of documents)
    assert.deepEqual(
      iconLinks(html).sort(),
      icons.map(([path]) => path as string).sort(),
      'every served icon is linked and every linked icon is served',
    );
  for (const [path, file, type] of icons) {
    const expected = await asset(file);
    for (const response of [
      builtin(path),
      await workspace(new Request(`http://127.0.0.1${path}`)),
    ]) {
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('content-type'), type);
      assert.match(response.headers.get('content-security-policy') ?? '', /img-src 'self'/u);
      assert.deepEqual(await bytes(response), expected, path);
    }
  }
});

test('icon paths deny cross-site, script and query requests without a body', async () => {
  for (const [path] of icons) {
    for (const response of [
      builtin(path, { ...imageHeaders, 'sec-fetch-site': 'cross-site' }),
      builtin(path, { ...imageHeaders, 'sec-fetch-dest': 'script' }),
      builtin(`${path}?v=1`),
    ]) {
      assert.equal(response.status, 403, path);
      assert.equal((await bytes(response)).length, 0);
    }
    assert.equal((await workspace(new Request(`http://127.0.0.1${path}?v=1`))).status, 400);
    const head = await workspace(new Request(`http://127.0.0.1${path}`, { method: 'HEAD' }));
    assert.equal(head.status, 200);
    assert.equal((await bytes(head)).length, 0);
  }
});

test('the built-in socket bridge delivers icon bytes without text conversion', async () => {
  const server = createBuiltinManagementServer(
    origin,
    async (request) =>
      managementBrowserResponse(request, origin) ?? new Response('', { status: 404 }),
    () => true,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const [path, file] of icons) {
      const received = await new Promise<{ status: number | undefined; body: Buffer }>(
        (resolve, reject) => {
          httpRequest(
            { host: '127.0.0.1', port: address.port, path, headers: imageHeaders, agent: false },
            (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.on('error', reject);
              response.on('end', () =>
                resolve({ status: response.statusCode, body: Buffer.concat(chunks) }),
              );
            },
          )
            .on('error', reject)
            .end();
        },
      );
      assert.equal(received.status, 200, path);
      assert.deepEqual(received.body, await asset(file), path);
    }
  } finally {
    server.close();
  }
});

test('login and console marks match the kit and never share gradient IDs', async () => {
  const canonical = marksIn((await asset('iamrouter-mark.svg')).toString('utf8')).bars;
  const html = await loginDocument();
  const start = html.indexOf('<div class="emblem" aria-hidden="true">');
  assert.ok(start > 0, 'the login mark is decorative next to the product name');
  const login = marksIn(html.slice(start, html.indexOf('</svg>', start)));
  assertLouverSlats(login.bars, login.ids, canonical);

  const nodes = dashboardEmblem();
  assert.equal(nodes.find((node) => node.tag === 'svg')?.attributes['aria-hidden'], 'true');
  const consoleIds = nodes
    .filter((node) => node.tag === 'linearGradient')
    .map((node) => node.attributes.id ?? '');
  assertLouverSlats(
    nodes.filter((node) => node.tag === 'rect').map((node) => node.attributes),
    consoleIds,
    canonical,
  );
  assert.equal(new Set([...login.ids, ...consoleIds]).size, 4);
});

test('repeated React marks match the kit and get their own gradient IDs', async () => {
  const canonical = marksIn((await asset('iamrouter-mark.svg')).toString('utf8')).bars;
  const output = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { IamRouterIcon } from './src/management/shadcn/components/IamRouterIcon.tsx';
        export const markup = renderToStaticMarkup(<><IamRouterIcon /><IamRouterIcon size={40} /></>);
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const module = { exports: {} as { markup: string } };
  new Function('module', 'exports', 'require', output.outputFiles[0]?.text ?? '')(
    module,
    module.exports,
    (await import('node:module')).createRequire(import.meta.url),
  );
  const drawings = module.exports.markup.split('</svg>').slice(0, 2);
  const parsed = drawings.map(marksIn);
  for (const mark of parsed) assertLouverSlats(mark.bars, mark.ids, canonical);
  assert.equal(new Set(parsed.flatMap((mark) => mark.ids)).size, 4);
  for (const drawing of drawings) assert.match(drawing, /aria-hidden="true"/u);
});
