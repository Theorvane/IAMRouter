import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { createManagementBrowserHandler } from '../src/management/browser-http.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';
import { mountManagementDashboard } from '../src/management/builtin-management-dashboard.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const origin = 'https://management.synthetic.test';
const icons = [
  ['/favicon.svg', 'iamrouter-favicon.svg', 'image/svg+xml; charset=utf-8'],
  ['/favicon-16.png', 'favicon-16.png', 'image/png'],
  ['/favicon-32.png', 'favicon-32.png', 'image/png'],
  ['/apple-touch-icon.png', 'apple-touch-icon-180.png', 'image/png'],
] as const;

/** SHA-256 of every file in the approved Handoff (r11cld-2) kit. */
const kit: Readonly<Record<string, string>> = {
  'apple-touch-icon-180.png': 'a04006b20b962cc1e41495fd7ba59c846c25bc6a8a1a39de6ba3a5655e1b107a',
  'favicon-16.png': 'a852b833087b215a080d525af977411f86cc2f282bc3ab9e41b0826224cecdd4',
  'favicon-32.png': '71485eeb07199eee49a6809f4c9fec6fe7cc3086fe254d84dd579807c42a9df4',
  'iamrouter-favicon.svg': 'f6e78386487b6842b6b1f42f92764cc10fdf0ac74d26446ebe2167ba18d632c8',
  'iamrouter-icon-light.svg': 'b8b136f3cf6914655e560a78c95d46ffa423021a34599cd59573a03eba20698a',
  'iamrouter-icon.svg': '219c0bbf5c431a4be8829955efffe23ee741010980ebf05f22f90910bd102a9c',
  'iamrouter-lockup-dark.svg': '51f87b509c56f2a777ed77b1d8df92ad979b4e3ccc4056b8fff6a56ee2467334',
  'iamrouter-lockup-light.svg': 'ed607aa3c04dbe6ddd68aa8dc817aee6acc82978bda4981724ba94cd37db391f',
  'iamrouter-lockup-stacked.svg':
    '2c7f8845e38d67f56662d42a6c1af08e4160db4a8e8b0bd031108a0cc47b921f',
  'iamrouter-mark-dark.svg': 'ca15b7a2881c91f4ef542be964029674665e7d85e2379c823bcbeed61a34e058',
  'iamrouter-mark-light.svg': '82a01ad07d803e8aed05995610da61e751c205268ec264c264883f245342bfe5',
  'iamrouter-mark-mono-dark.svg':
    '1e10b638950441aa8956081296c23953f62a8865afd558139e7447938bbb79b6',
  'iamrouter-mark-mono-light.svg':
    '3a09de4d0cc965d34b54b9bf3ec2fa3cd535b6a023151251b848dce71ca7ff47',
  'icon-192.png': 'bcf5ee17047ead3031bc12068df538209c6a1fdf12824a0b6943f2c8d1578b55',
  'icon-512.png': '9263266bed111d059d30810c0ce3d3aba2b185dd49696a686f0bcdf36f68fb2b',
};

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

type Shape = Record<string, string | undefined>;

/** Rails and dot of one mark, from its elements. */
function markOf(shapes: readonly { tag: string; attributes: Shape }[]) {
  return shapes
    .filter(({ tag }) => tag !== 'svg' && tag !== 'title')
    .map(({ tag, attributes }) => {
      const { d, cx, cy, r } = attributes;
      return {
        tag,
        d,
        cx,
        cy,
        r,
        width: attributes['stroke-width'],
        cap: attributes['stroke-linecap'],
      };
    });
}

function elementsIn(markup: string) {
  return [...markup.matchAll(/<(\w+)\b([^>]*)>/gu)].map(([, tag = '', rest = '']) => ({
    tag,
    attributes: Object.fromEntries(
      [...rest.matchAll(/([\w-]+)="([^"]*)"/gu)].map((match) => [match[1], match[2]]),
    ) as Shape,
  }));
}

const kitMark = async (theme: 'light' | 'dark') =>
  elementsIn((await asset(`iamrouter-mark-${theme}.svg`)).toString('utf8'));

test('v2 recolours only Handoff accent attributes and preserves mono variants and PNG sizes', async () => {
  const geometry = JSON.parse(
    await readFile(
      new URL('fixtures/signal-magenta-v2-1246/svg-geometry.json', import.meta.url),
      'utf8',
    ),
  ) as Record<string, string>;
  for (const [name, expected] of Object.entries(geometry)) {
    const source = (await asset(name)).toString('utf8');
    const normalized = source.replace(/#(?:FF6A4D|F24E32|F9674B|FF4D94|EA1C6F)/giu, '#ACCENT');
    assert.equal(createHash('sha256').update(normalized).digest('hex'), expected, name);
    assert.doesNotMatch(source, /#FF6A4D|#F24E32|#F9674B/iu);
  }
  for (const [name, size] of [
    ['favicon-16.png', 16],
    ['favicon-32.png', 32],
    ['apple-touch-icon-180.png', 180],
    ['icon-192.png', 192],
    ['icon-512.png', 512],
  ] as const) {
    const png = await asset(name);
    assert.equal(png.readUInt32BE(16), size, `${name} width`);
    assert.equal(png.readUInt32BE(20), size, `${name} height`);
  }
});

/** An inline mark has the kit geometry, themed colours and no document-wide IDs. */
async function assertHandoff(shapes: readonly { tag: string; attributes: Shape }[]) {
  assert.deepEqual(markOf(shapes), markOf(await kitMark('light')));
  const svg = shapes.find(({ tag }) => tag === 'svg');
  assert.equal(svg?.attributes.viewBox, '0 0 128 128');
  assert.equal(shapes.find(({ tag }) => tag === 'path')?.attributes.stroke, 'var(--ds-mark-ink)');
  assert.equal(shapes.find(({ tag }) => tag === 'circle')?.attributes.fill, 'var(--ds-mark-dot)');
  for (const { attributes } of shapes) assert.equal(attributes.id, undefined);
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

test('assets/brand holds exactly the approved Handoff kit files', async () => {
  const names = await readdir(new URL('../assets/brand/', import.meta.url));
  assert.deepEqual(names.filter((name) => !name.startsWith('.')).sort(), Object.keys(kit).sort());
  for (const [name, sha256] of Object.entries(kit))
    assert.equal(
      createHash('sha256')
        .update(await asset(name))
        .digest('hex'),
      sha256,
      name,
    );
});

test('login and console marks draw the kit geometry without document-wide IDs', async () => {
  const html = await loginDocument();
  const start = html.indexOf('<div class="emblem" aria-hidden="true">');
  assert.ok(start > 0, 'the login mark is decorative next to the product name');
  const svgStart = html.indexOf('<svg', start);
  await assertHandoff(elementsIn(html.slice(svgStart, html.indexOf('</svg>', svgStart))));

  const nodes = dashboardEmblem().filter((node) => node.attributes.class !== 'emblem');
  assert.equal(nodes.find((node) => node.tag === 'svg')?.attributes['aria-hidden'], 'true');
  await assertHandoff(nodes);
});

test('both stylesheets give the mark the kit colours on light and dark themes', async () => {
  const tokens = await readFile(
    new URL('../src/management/shadcn/ds/tokens.css', import.meta.url),
    'utf8',
  );
  const colours = async (theme: 'light' | 'dark') => {
    const shapes = await kitMark(theme);
    return [
      shapes.find(({ tag }) => tag === 'path')?.attributes.stroke,
      shapes.find(({ tag }) => tag === 'circle')?.attributes.fill,
    ].map((colour) => colour?.toLowerCase());
  };
  const declared = (css: string, selector: RegExp) => {
    const block = new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`, 'u').exec(css)?.[1] ?? '';
    return ['ink', 'dot'].map(
      (name) => new RegExp(`--ds-mark-${name}:\\s*(#[0-9a-f]{6});`, 'iu').exec(block)?.[1],
    );
  };
  for (const [css, selector, theme] of [
    [tokens, /:root/u, 'light'],
    [tokens, /\[data-theme="dark"\]/u, 'dark'],
    [managementStylesheet, /:root/u, 'light'],
    [managementStylesheet, /:root\[data-theme="dark"\]/u, 'dark'],
    [managementStylesheet, /:root:not\(\[data-theme\]\)/u, 'dark'],
  ] as const)
    assert.deepEqual(declared(css, selector), await colours(theme), `${selector.source} ${theme}`);
});

test('repeated React marks draw the kit geometry without document-wide IDs', async () => {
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
  assert.equal(drawings.length, 2);
  for (const drawing of drawings) await assertHandoff(elementsIn(drawing));
  for (const drawing of drawings) assert.match(drawing, /aria-hidden="true"/u);
});

test('no superseded brand reference remains in product sources, assets or guidance', async () => {
  const root = new URL('../', import.meta.url);
  const files = ['README.md', 'docs/design-system.md', 'docs/guides/builtin-management.md'];
  files.push('contracts/builtin-management-auth.md');
  for (const directory of ['src/management', 'src/gateway', 'assets', 'docs/plans'])
    for (const name of await readdir(new URL(`${directory}/`, root), { recursive: true }))
      if (/\.(?:tsx?|css|svg|md)$/u.test(name)) files.push(`${directory}/${name}`);
  // Assembled so this file does not match its own search.
  const superseded = new RegExp(['louver', 'gemr5'].join('|'), 'iu');
  for (const file of files) {
    if (file.split('/').at(-1)?.startsWith('._')) continue;
    assert.doesNotMatch(file, superseded);
    assert.doesNotMatch(await readFile(new URL(file, root), 'utf8'), superseded, file);
  }
});
