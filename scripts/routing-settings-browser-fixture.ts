/** Loopback-only synthetic UI fixture; never contacts a real provider or loads credentials. */
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';
import { buildManagementShadcnAssets } from './build-management-shadcn.ts';

const assets = await buildManagementShadcnAssets();
const browser = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import React from 'react';import {createRoot} from 'react-dom/client';import {ManagementShadcnApp} from './src/management/shadcn/App.tsx';
import {mountManagementDashboard} from './src/management/builtin-management-dashboard.ts';import {createI18n} from './src/management/i18n/index.ts';
const params=new URLSearchParams(location.search);const role=params.get('role')||'admin';const empty=params.get('empty')||'0';const scenario=params.get('scenario')||'';
if(params.get('surface')==='builtin'){document.documentElement.dataset.theme=params.get('theme')||'light';fetch('/management/auth/session',{headers:{'x-fixture-role':role,'x-fixture-empty':empty,'x-fixture-scenario':scenario}}).then(response=>response.json()).then(session=>{const dashboard=mountManagementDashboard({document,root:document.getElementById('root'),initialView:params.get('view')||'routing',i18n:createI18n({initialLocale:params.get('locale')||'en'}),request:(path,init)=>fetch(path,{method:init?.method||'GET',headers:{'content-type':'application/json','x-fixture-role':role,'x-fixture-empty':empty,'x-fixture-scenario':scenario},...(init?.body?{body:JSON.stringify(init.body)}:{})}),now:Date.now,unauthorized:()=>{},signOut:()=>{},download:()=>{},copy:async()=>{}});dashboard.open({...session,capabilities:{...session.capabilities,usage:false,audit:false,routingConfiguration:true,approvedRegistry:true,tokenWrites:false}});});} else createRoot(document.getElementById('root')).render(<ManagementShadcnApp request={(path,init)=>fetch(path,{...init,headers:{...init.headers,'x-fixture-role':role,'x-fixture-empty':empty,'x-fixture-scenario':scenario}})} initialView={params.get('view')||'routing'} initialLocale={params.get('locale')||'en'} initialTheme={params.get('theme')||'light'}/>);
`,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
});
const providers = [
  { id: 'primary', kind: 'openai', origin: 'https://api.openai.com' },
  { id: 'backup', kind: 'anthropic', origin: 'https://api.anthropic.com' },
];
const candidates = [
  {
    id: 'one',
    transportProviderId: 'primary',
    providerId: 'primary',
    upstreamModelId: 'synthetic-fast',
    providerSlug: null,
    priority: 0,
  },
  {
    id: 'two',
    transportProviderId: 'backup',
    providerId: 'backup',
    upstreamModelId: 'synthetic-quality',
    providerSlug: null,
    priority: 1,
  },
];
let configuration = {
  schemaVersion: 1,
  providers,
  routes: [
    {
      id: 'route/work',
      alias: 'route/work',
      sourceAlias: 'approved-work',
      strategy: 'priority',
      candidates,
      research: { enabled: false, environment: 'research', sharePrompt: false },
    },
  ],
};
let revision = 1;
const calls: unknown[] = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const role = req.headers['x-fixture-role'] ?? 'admin';
  const editor = role === 'admin';
  const canReadRouting = editor || role === 'reader';
  const scenario = req.headers['x-fixture-scenario'];
  const emptyRegistry = req.headers['x-fixture-empty'] === '1';
  let raw = '';
  for await (const part of req) raw += part;
  const body = raw ? JSON.parse(raw) : {};
  const reply = (value: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === '/app.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    res.end(browser.outputFiles[0]?.text);
    return;
  }
  if (url.pathname === '/app.css') {
    res.writeHead(200, { 'content-type': 'text/css' });
    res.end(
      url.searchParams.get('surface') === 'builtin' ? managementStylesheet : assets.stylesheet,
    );
    return;
  }
  if (url.pathname === '/fixture/state') {
    reply({ configuration, revision, calls });
    return;
  }
  if (url.pathname.startsWith('/management/'))
    calls.push({ path: url.pathname, method: req.method, body, role });
  if (url.pathname === '/management/auth/session') {
    if (scenario === 'session-loading') await new Promise((resolve) => setTimeout(resolve, 5000));
    reply({
      principalId: `human:${role}`,
      csrf: 'synthetic-csrf',
      authMethod: 'standard',
      capabilities: { routingWrites: editor, jevChoice: false, jevConfigWrites: editor },
      permissions: { isAdmin: editor, routingRead: canReadRouting, routingWrite: editor },
    });
    return;
  }
  if (url.pathname === '/management/v1/routing-configurations/read') {
    if (!canReadRouting || scenario === 'denied') {
      reply({}, 403);
      return;
    }
    if (scenario === 'unavailable') {
      reply({}, 503);
      return;
    }
    if (scenario === 'loading') await new Promise((resolve) => setTimeout(resolve, 5000));
    const selectedConfiguration =
      scenario === 'stale' || scenario === 'oversized' || scenario === 'builtin-edit'
        ? {
            ...configuration,
            routes: configuration.routes.map((route) => ({
              ...route,
              name: 'Team router',
              sourceAlias: scenario === 'builtin-edit' ? 'approved-work' : 'revoked',
              research: { ...route.research, onUndecided: 'weighted' },
            })),
          }
        : configuration;
    if (body.view === 'settings')
      reply(
        emptyRegistry
          ? { publication: { revision: null, generation: 0 }, defaults: { state: 'empty' } }
          : {
              publication: { revision, generation: revision },
              configuration: selectedConfiguration,
            },
      );
    else if (body.view === 'approved-registry')
      reply({
        registry: {
          version: 'synthetic',
          providers: emptyRegistry ? [] : providers,
          mappings: [
            ...(emptyRegistry ? [] : candidates).map((candidate) => ({
              alias: 'approved-work',
              ...candidate,
              verified: true,
            })),
            ...(scenario === 'oversized'
              ? Array.from({ length: 129 }, (_, index) => ({
                  ...candidates[0],
                  alias: 'oversized',
                  id: `extra-${index}`,
                  upstreamModelId: `extra-${index}`,
                  verified: true,
                }))
              : []),
          ],
        },
      });
    else if (body.revision === null) reply({ publication: { revision, generation: revision } });
    else if (body.revision === revision) reply({ configuration });
    else reply({}, 400);
    return;
  }
  if (url.pathname === '/management/v1/routing-configurations/save') {
    if (!editor) {
      reply({}, 403);
      return;
    }
    if (scenario === 'invalid-save') {
      reply({}, 400);
      return;
    }
    if (body.expectedGeneration !== revision) {
      reply({}, 409);
      return;
    }
    configuration = body.configuration;
    revision++;
    reply({ revision, generation: revision });
    return;
  }
  if (url.pathname === '/management/v1/routing/jev') {
    reply({
      source: 'unconfigured',
      writable: editor,
      enabled: false,
      endpointUrl: '',
      origin: null,
      model: null,
      timeoutMs: 3000,
      defaultSharePrompt: false,
      tokenConfigured: false,
    });
    return;
  }
  if (url.pathname === '/management/v1/models' || url.pathname === '/v1/models') {
    reply({
      object: 'list',
      data: (emptyRegistry ? [] : configuration.routes).map((route) => ({
        id: route.alias,
        object: 'model',
        created: 0,
        owned_by: 'iamrouter',
      })),
    });
    return;
  }
  if (url.pathname.startsWith('/management/')) {
    reply({}, 404);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(
    '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Routing settings synthetic verification</title><link rel="stylesheet" href="/app.css' +
      (url.searchParams.get('surface') === 'builtin' ? '?surface=builtin' : '') +
      '"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
  );
});
server.listen(0, '127.0.0.1', () =>
  process.stdout.write(`http://127.0.0.1:${(server.address() as { port: number }).port}\n`),
);
