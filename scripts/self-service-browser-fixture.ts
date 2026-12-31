/** Disposable loopback fixture: real DB, session/CSRF, IAM and gateway; synthetic upstream only.
 * The local HTTP bridge maps a preauthenticated fixture cookie to its HTTPS management session.
 * Never use this development bridge in a deployed service.
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { createPostgresGatewayAuditStore } from '../src/audit/postgres-gateway-audit.ts';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createPostgresBuiltinProviderAccountsPort } from '../src/gateway/postgres-builtin-provider-accounts.ts';
import { createPostgresOwnedChatHandler } from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  createSelfServiceModels,
  registeredModelSchema,
} from '../src/gateway/self-service-models.ts';
import { createSelfServiceRuntime } from '../src/gateway/self-service-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';
import { createModelHealthStore } from '../src/storage/model-health-store.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
  type MigrationTransaction,
} from '../src/storage/postgres-migrations.ts';
import { buildManagementShadcnAssets } from './build-management-shadcn.ts';

const directory = await mkdtemp(join(tmpdir(), 'iamrouter-slice2-browser-'));
const db = new PGlite();
/** Added to every query on request, like the network round trip to a separate database host. */
let latencyMs = 0;
let queries = 0;
const roundTrip = async () => {
  queries++;
  if (latencyMs) await new Promise((resolve) => setTimeout(resolve, latencyMs));
};
const connection: MigrationConnection & Pick<MigrationTransaction, 'query'> = {
  query: async (sql, params) => {
    await roundTrip();
    return db.query(sql, [...params]);
  },
  transaction: (callback) =>
    db.transaction((tx) =>
      callback({
        exec: (sql) => tx.exec(sql),
        query: async (sql, params) => {
          await roundTrip();
          return tx.query(sql, [...params]);
        },
      }),
    ),
};
await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), Date.now);
for (const name of ['encrypted-provider-storage', 'management-provider-accounts', 'model-health'])
  await db.exec(await readFile(new URL(`../contracts/sql/${name}.sql`, import.meta.url), 'utf8'));
const discoveryPolicyFixture = process.env.IAMROUTER_FIXTURE_DISCOVERY_POLICY === '1';
if (discoveryPolicyFixture)
  await db.exec(
    await readFile(
      new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
      'utf8',
    ),
  );
const keyFile = join(directory, 'keys.json');
await writeFile(
  keyFile,
  JSON.stringify({
    version: 1,
    activeKeyId: 'fixture',
    keys: { fixture: randomBytes(32).toString('hex') },
  }),
  { mode: 0o600 },
);
await db.query(
  "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:fixture','human',true)",
);
await db.query(
  "INSERT INTO iam_policies(policy_id,version,statements) VALUES('fixture','v1',$1::jsonb)",
  [JSON.stringify([{ effect: 'Allow', actions: ['*'], resources: ['*'] }])],
);
await db.query(
  "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:fixture','fixture')",
);
await db.query(
  "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('fixture','user:fixture',$1,'v1',true)",
  [await hashManagementPassword('SyntheticBrowser!2026#Only')],
);
await db.query(
  "INSERT INTO iam_principals(principal_id,kind,active) VALUES('user:reader','human',true)",
);
await db.query(
  "INSERT INTO iam_policies(policy_id,version,statements) VALUES('reader','v1',$1::jsonb)",
  [
    JSON.stringify([
      { effect: 'Allow', actions: ['routing:ReadConfiguration', 'llm:*'], resources: ['*'] },
    ]),
  ],
);
await db.query(
  "INSERT INTO iam_principal_policies(principal_id,policy_id) VALUES('user:reader','reader')",
);
await db.query(
  "INSERT INTO management_credentials(account_name,principal_id,password_record,revision,enabled) VALUES('reader','user:reader',$1,'v1',true)",
  [await hashManagementPassword('SyntheticReader!2026#Only')],
);
const accounts = createPostgresBuiltinProviderAccountsPort({
  connection,
  wrappingKeyFile: keyFile,
  now: Date.now,
});
await accounts.write(
  { actorId: 'user:fixture', requestId: 'fixture-account', policyVersions: [] },
  {
    action: 'create',
    accountId: 'local-provider',
    providerKind: 'custom',
    label: 'Local synthetic provider',
    enabled: true,
    origin: 'https://provider.example.com',
    credential: 'synthetic-browser-provider-credential',
  },
);
for (const [accountId, providerKind, label, origin, credential] of [
  ['groq-main', 'groq', 'Groq', 'https://api.groq.com', 'synthetic-groq-credential'],
  ['mistral-main', 'mistral', 'Mistral', 'https://api.mistral.ai', 'synthetic-mistral-credential'],
  [
    'google-main',
    'google',
    'Google',
    'https://generativelanguage.googleapis.com',
    'synthetic-google-credential',
  ],
  [
    'workers-main',
    'cloudflare',
    'Workers AI',
    'https://api.cloudflare.com',
    'cf-account-0001:synthetic-cloudflare-token',
  ],
  [
    'slow-provider',
    'custom',
    'Unreachable provider',
    'https://timeout.example.com',
    'synthetic-timeout-credential',
  ],
  [
    'old-key',
    'custom',
    'Expired key provider',
    'https://expired.example.com',
    'synthetic-expired-credential',
  ],
  [
    'claude',
    'anthropic',
    'Anthropic',
    'https://api.anthropic.com',
    'synthetic-anthropic-credential',
  ],
] as const) {
  const created = await accounts.write(
    { actorId: 'user:fixture', requestId: `fixture-${accountId}`, policyVersions: [] },
    { action: 'create', accountId, providerKind, label, enabled: true, origin, credential },
  );
  assert.equal(created.status, 'ok', `${accountId}: ${created.status}`);
}
/** Synthetic catalogues in each provider's own list shape, keyed by pinned host. */
const catalogues: Record<string, unknown> = {
  'api.groq.com': {
    data: ['llama-3.3-70b', 'qwen3-32b', 'gpt-oss-120b', 'whisper-large-v3'].map((id) => ({ id })),
  },
  'api.mistral.ai': {
    data: Array.from({ length: 24 }, (_, index) => ({ id: `mistral-model-${index + 1}` })),
  },
  'generativelanguage.googleapis.com': {
    models: ['gemini-3-flash', 'gemini-3-pro'].map((name) => ({
      name: `models/${name}`,
      supportedGenerationMethods: ['generateContent'],
    })),
  },
  'api.cloudflare.com': {
    result: [{ name: '@cf/meta/llama-3.1-8b-instruct', task: { name: 'Text Generation' } }],
  },
};
if (discoveryPolicyFixture)
  catalogues['api.groq.com'] = {
    data: [
      { id: 'llama-3.3-70b', pricing: { prompt: '0', completion: '0' } },
      { id: 'qwen3-32b', pricing: { prompt: '0.1', completion: '0.2' } },
      { id: 'gpt-oss-120b' },
    ],
  };
/** Chat answers only at the path each provider really uses, so a wrong saved path is visible. */
const chatPaths: Record<string, string> = {
  'api.groq.com': '/openai/v1/chat/completions',
  'api.cloudflare.com': '/client/v4/accounts/cf-account-0001/ai/v1/chat/completions',
};
const models = createSelfServiceModels({ connection, wrappingKeyFile: keyFile, now: Date.now });
const contacts: { path: string; host: string; model: string; status: number }[] = [];
const failing = new Set<string>();
const browserAborts: string[] = [];
let upstreamAborts = 0;
type UpstreamMode = 'normal' | 'primary-down' | 'all-down' | 'hold' | 'no-usage';
const upstreamModes: readonly string[] = ['normal', 'primary-down', 'all-down', 'hold', 'no-usage'];
let upstreamMode: UpstreamMode = 'normal';
/** Echoes the replayed conversation, so a browser check can prove multi-turn context. */
function syntheticReply(model: string | undefined, messages: { role: string; content: string }[]) {
  const said = messages.filter((message) => message.role === 'user');
  const system = messages.find((message) => message.role === 'system');
  return [
    `Local response from **${model}**.`,
    `- Messages received: ${messages.length}`,
    `- Your first message: ${said[0]?.content.split('\n')[0]}`,
    `- Your latest message: ${said.at(-1)?.content.split('\n')[0]}`,
    ...(system ? [`- System prompt: ${system.content}`] : []),
    '',
    '```ts',
    'const answer = "synthetic";',
    '```',
  ].join('\n');
}
let catalogMode = 'normal';
const capabilityCatalogue = [
  {
    id: 'gpt-capability-chat',
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
  },
  {
    id: 'declared-image',
    architecture: { input_modalities: ['text'], output_modalities: ['image'] },
  },
  { id: 'declared-embedding', architecture: { output_modalities: ['embeddings'] } },
  { id: 'vendor/opaque' },
  { id: 'qwen-image-edit' },
];
let catalogCount = 5000;
const heldCatalogs = new Set<() => void>();
const heldCatalogResponses = new Set<() => void>();
const upstream = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const parsed = raw
    ? (JSON.parse(raw) as { model?: string; messages?: { role: string; content: string }[] })
    : {};
  const host = String(req.headers['x-fixture-provider'] ?? '');
  const google = /\/models\/([^:/]+):generateContent$/u.exec(req.url ?? '')?.[1];
  const body = google ? { ...parsed, model: google } : parsed;
  const catalogue = req.method === 'GET' ? catalogues[host] : undefined;
  if (host === 'expired.example.com' || catalogue) {
    const listed = (req.url ?? '').endsWith('/endpoints')
      ? { data: { endpoints: [{ tag: 'groq' }, { tag: 'deepinfra/fp8' }] } }
      : catalogue;
    contacts.push({ path: req.url ?? '', host, model: '', status: catalogue ? 200 : 401 });
    res.writeHead(catalogue ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(listed ?? { error: 'synthetic expired key' }));
    return;
  }
  if (req.method === 'POST' && !google && req.url !== (chatPaths[host] ?? '/v1/chat/completions')) {
    contacts.push({ path: req.url ?? '', host, model: body.model ?? '', status: 404 });
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'synthetic unknown path' }));
    return;
  }
  if (
    req.url === '/v1/models' &&
    catalogMode === 'slow' &&
    req.headers['x-fixture-provider'] === 'provider.example.com'
  ) {
    await new Promise<void>((resolve) => {
      const finish = () => {
        heldCatalogs.delete(finish);
        resolve();
      };
      heldCatalogs.add(finish);
      res.once('close', finish);
    });
  }
  const status =
    (req.url === '/v1/models' && catalogMode === 'error') ||
    failing.has(body.model ?? '') ||
    (body.model && upstreamMode === 'all-down') ||
    (upstreamMode === 'primary-down' && body.model === 'upstream-a')
      ? 503
      : 200;
  contacts.push({ path: req.url ?? '', host, model: body.model ?? '', status });
  if (body.model && upstreamMode === 'hold') {
    await new Promise<void>((resolve) => res.once('close', resolve));
    upstreamAborts++;
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      req.url === '/v1/models'
        ? {
            data:
              catalogMode === 'capability'
                ? capabilityCatalogue
                : catalogMode === 'empty'
                  ? []
                  : catalogMode === 'large' && host === 'provider.example.com'
                    ? Array.from({ length: catalogCount }, (_, index) => ({
                        id: `large-${index + 1}`,
                      }))
                    : [{ id: 'upstream-a' }, { id: 'upstream-b' }],
          }
        : status === 503
          ? { error: 'synthetic failure' }
          : google
            ? {
                candidates: [
                  {
                    content: { role: 'model', parts: [{ text: `Local response from ${google}` }] },
                    finishReason: 'STOP',
                  },
                ],
              }
            : {
                id: randomUUID(),
                object: 'chat.completion',
                created: 1,
                model: body.model,
                choices: [
                  {
                    index: 0,
                    message: {
                      role: 'assistant',
                      content: syntheticReply(body.model, body.messages ?? []),
                    },
                    finish_reason: 'stop',
                  },
                ],
                ...(upstreamMode === 'no-usage'
                  ? {}
                  : { usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }),
              },
    ),
  );
});
await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamAddress = upstream.address();
assert.ok(upstreamAddress && typeof upstreamAddress !== 'string');
const runtime = createSelfServiceRuntime({
  connection,
  models,
  wrappingKeyFile: keyFile,
  now: Date.now,
  resolveHost: async (host) =>
    host === 'timeout.example.com' ? new Promise(() => {}) : [{ address: '8.8.8.8', family: 4 }],
  discoveryTimeoutMs: 1500,
  log: (entry) => console.log(JSON.stringify(entry)),
  httpsRequest: (options, receive) => {
    assert.ok(
      [
        'provider.example.com',
        'integrate.api.nvidia.com',
        'expired.example.com',
        ...Object.keys(catalogues),
      ].includes(String(options.servername)),
    );
    assert.equal(options.rejectUnauthorized, true);
    return httpRequest(
      {
        ...options,
        headers: { ...options.headers, 'x-fixture-provider': String(options.servername) },
        protocol: 'http:',
        hostname: '127.0.0.1',
        port: upstreamAddress.port,
        lookup: undefined,
        agent: false,
      },
      receive,
    );
  },
});
const origin = 'https://management.example.com';
const management = createBuiltinManagementHandler({
  client: connection,
  connection,
  origin,
  now: Date.now,
  providerAccounts: accounts,
  selfService: { models, runtime },
});
const headers = {
  host: 'management.example.com',
  origin,
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'same-origin',
  'sec-fetch-dest': 'empty',
  'x-iamrouter-management': '1',
  accept: 'application/json',
};
async function loginFixture(account: string, password: string) {
  const boot = await management(new Request(`${origin}/management/auth/bootstrap`, { headers }));
  const csrf = ((await boot.json()) as { csrf: string }).csrf;
  const login = await management(
    new Request(`${origin}/management/auth/login`, {
      method: 'POST',
      headers: {
        ...headers,
        cookie: boot.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ account, password, csrf }),
    }),
  );
  assert.equal(login.status, 200);
  return login.headers.getSetCookie()[0]?.split(';')[0] ?? '';
}
const sessionCookie = await loginFixture('fixture', 'SyntheticBrowser!2026#Only');
const readerCookie = await loginFixture('reader', 'SyntheticReader!2026#Only');
const gateway = createPostgresOwnedChatHandler({
  connection,
  now: Date.now,
  newRequestId: randomUUID,
  bindingKey: { id: 'fixture', key: randomBytes(32) },
  resolveSecret: async () => undefined,
  loadRuntimeApproval: async () => {
    throw new Error('Static route not part of fixture');
  },
  readHealth: () => {
    throw new Error('Static health not part of fixture');
  },
  resolveEvidence: async () => undefined,
  selfServiceRuntime: runtime,
});
const token = await createProxyTokenService({
  store: createPostgresProxyCredentialStore(connection),
  now: Date.now,
}).issue({
  principalId: 'user:fixture',
  actorId: 'user:fixture',
  requestId: 'fixture-token',
  expiresAt: Date.now() + 3600000,
});
await writeFile(join(directory, 'bearer-token'), token.token, { mode: 0o600 });
const assets = await buildManagementShadcnAssets();
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import React from 'react'; import {createRoot} from 'react-dom/client';
import {ManagementShadcnApp} from './src/management/shadcn/App.tsx';
import {mountManagementDashboard} from './src/management/builtin-management-dashboard.ts';
import {createPlaygroundSession,mountPlaygroundPanel,parsePlaygroundMarkdown} from './src/management/playground-panel.ts';
import {mountModelRouterPanel} from './src/management/model-router-panel.ts';
import {PROVIDER_CATALOG} from './src/providers/provider-catalog.ts';
import {createI18n} from './src/management/i18n/index.ts';
const params=new URLSearchParams(location.search); const locale=params.get('locale')==='ko'?'ko':'en';
const request=(path,init={})=>{const headers=new Headers(init.headers);headers.set('x-iamrouter-management','1');headers.set('accept','application/json');headers.set('x-fixture-role',params.get('role')||'admin');return fetch(path,{...init,headers});};
if(params.get('surface')==='builtin') {
 document.documentElement.dataset.theme=params.get('theme')||'light';
 request('/management/auth/session').then(r=>r.json()).then(session=>{
 const privateRequest=(path,init)=>request(path,{method:init?.method||'GET',headers:{'content-type':'application/json','x-csrf-token':session.csrf},...(init?{body:JSON.stringify(init.body),signal:init.signal}:{})});
 const i18n=createI18n({initialLocale:locale});
 const dashboard=mountManagementDashboard({document,root:document.getElementById('root'),initialView:params.get('view')||'models',i18n,
 mountPlayground:(root,options)=>mountPlaygroundPanel({root,document,...options,session:createPlaygroundSession(),parseMarkdown:parsePlaygroundMarkdown,t:(key,vars)=>i18n.translateDynamic(key,key,vars),now:Date.now,copy:async()=>{},request:privateRequest,unauthorized:()=>{}}),
 request:privateRequest,mountSelfService:(root,mode,canWrite,options)=>mountModelRouterPanel({root,...options,heading:false,document,mode,canWrite,locale,translate:(key,fallback)=>i18n.translateDynamic(key,fallback),providerCatalog:PROVIDER_CATALOG,request:privateRequest,unauthorized:()=>{}}),
 now:Date.now,unauthorized:()=>{},signOut:()=>{},download:()=>{},copy:async()=>{}}); dashboard.open(session);
 });
} else createRoot(document.getElementById('root')).render(<ManagementShadcnApp request={request} initialView={params.get('view')||'models'} initialLocale={locale} initialTheme={params.get('theme')||'light'}/>);
`,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  write: false,
});
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === '/app.js') {
      res.setHeader('content-type', 'text/javascript');
      res.end(bundle.outputFiles[0]?.text);
      return;
    }
    if (url.pathname === '/app.css') {
      res.setHeader('content-type', 'text/css');
      res.end(
        url.searchParams.get('surface') === 'builtin' ? managementStylesheet : assets.stylesheet,
      );
      return;
    }
    if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html');
      res.setHeader(
        'content-security-policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'",
      );
      res.end(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css?surface=${url.searchParams.get('surface') === 'builtin' ? 'builtin' : 'workspace'}"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
      );
      return;
    }
    if (url.pathname === '/fixture/failing' && req.method === 'POST') {
      failing.clear();
      for (const id of url.searchParams.getAll('model')) failing.add(id);
      reply({ failing: [...failing] });
      return;
    }
    if (url.pathname === '/fixture/failure' && req.method === 'POST') {
      upstreamMode = 'primary-down';
      reply({ upstreamMode });
      return;
    }
    if (url.pathname === '/fixture/upstream' && req.method === 'POST') {
      const mode = url.searchParams.get('mode') ?? '';
      if (!upstreamModes.includes(mode)) {
        reply({ error: 'invalid mode' }, 400);
        return;
      }
      upstreamMode = mode as UpstreamMode;
      reply({ upstreamMode });
      return;
    }
    // Stands in for another administrator who changes the configuration while a page is open.
    if (url.pathname === '/fixture/audit' && req.method === 'POST') {
      const candidateIds = Array.from({ length: 8192 }, (_, n) => `audit-${n}`.padEnd(256, 'x'));
      const writer = createPostgresGatewayAuditStore(connection, Date.now);
      for (let n = 0; n < 3; n++)
        await writer.append({
          kind: 'owned-selection-started',
          requestId: 'large-audit',
          principalId: 'user:fixture',
          credentialId: 'fixture-session',
          policyVersions: [],
          routeVersion: 'fixture',
          modelAlias: 'router/main',
          candidateIds,
        });
      reply({ saved: 3 });
      return;
    }
    if (url.pathname === '/fixture/store' && req.method === 'POST') {
      const size = Math.min(8192, Math.max(0, Number(url.searchParams.get('fill')) || 0));
      await db.query('DELETE FROM self_service_registered_models');
      const context = { actorId: 'user:fixture', requestId: 'fixture-store', policyVersions: [] };
      const ids = Array.from({ length: size }, (_, index) =>
        url.searchParams.has('idWidth') || url.searchParams.get('longIds') === '1'
          ? `filler-${index + 1}`.padEnd(
              Math.min(256, Math.max(12, Number(url.searchParams.get('idWidth')) || 256)),
              'x',
            )
          : `filler-${index + 1}`,
      );
      for (let start = 0; start < size; start += 256)
        await models.writeModel(context, {
          action: 'activate',
          allowUnclassified: true,
          models: ids
            .slice(start, start + 256)
            .map((id) => ({ id, accountId: 'local-provider', upstreamModelId: id })),
        });
      const { generation } = await models.listRouters();
      await models.saveRouters(context, {
        expectedGeneration: generation,
        routers: size
          ? Array.from(
              { length: Math.min(128, Math.max(1, Number(url.searchParams.get('routers')) || 1)) },
              (_, at) => ({
                id: at ? `router/extra-${at}` : 'router/main',
                displayName: at ? `Extra router ${at}` : 'Main router',
                strategy: 'priority',
                candidates:
                  url.searchParams.get('rankAll') === '1'
                    ? ids.map((modelId) => ({ modelId }))
                    : [{ modelId: ids[0] }],
              }),
            )
          : [],
      });
      reply({ saved: size });
      return;
    }
    if (url.pathname === '/fixture/latency' && req.method === 'POST') {
      latencyMs = Math.min(100, Math.max(0, Number(url.searchParams.get('ms')) || 0));
      queries = 0;
      reply({ latencyMs });
      return;
    }
    if (url.pathname === '/fixture/catalog' && req.method === 'POST') {
      const mode = url.searchParams.get('mode');
      if (!mode || !['normal', 'empty', 'error', 'slow', 'large', 'hold-response'].includes(mode)) {
        reply({ error: 'invalid mode' }, 400);
        return;
      }
      catalogMode = mode;
      catalogCount = Math.min(8192, Math.max(1, Number(url.searchParams.get('count')) || 5000));
      if (mode !== 'slow') for (const finish of heldCatalogs) finish();
      if (mode !== 'hold-response') for (const finish of heldCatalogResponses) finish();
      reply({ catalogMode });
      return;
    }
    if (url.pathname === '/fixture/capability' && req.method === 'POST') {
      catalogMode = 'capability';
      await db.exec(
        await readFile(
          new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
          'utf8',
        ),
      );
      await db.query('DELETE FROM self_service_registered_models');
      await runtime.discover('local-provider', { refresh: true });
      const context = {
        actorId: 'user:fixture',
        requestId: 'capability-fixture',
        policyVersions: [],
      };
      for (const [id, upstreamModelId, enabled] of [
        ['fixture/chat', 'gpt-capability-chat', true],
        ['fixture/chat-off', 'gpt-capability-chat', false],
        ['fixture/unknown', 'vendor/opaque', true],
        ['fixture/heuristic', 'qwen-image-edit', true],
      ] as const)
        await models.writeModel(context, {
          action: 'create',
          allowUnclassified: true,
          model: { id, accountId: 'local-provider', upstreamModelId, enabled },
        });
      // Deliberately pre-existing enabled non-chat row: capability refresh must not silently rewrite activation.
      const legacy = registeredModelSchema.parse({
        id: 'fixture/image-legacy',
        accountId: 'local-provider',
        upstreamModelId: 'declared-image',
        enabled: true,
      });
      await db.query(
        'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
        [legacy.id, legacy.accountId, JSON.stringify(legacy), Date.now()],
      );
      await db.query(
        'UPDATE self_service_router_configuration SET generation=generation+1,routers=$1::jsonb',
        [
          JSON.stringify([
            {
              id: 'router/capability',
              strategy: 'priority',
              enabled: true,
              maxAttempts: 4,
              totalTimeoutMs: 60000,
              sharePrompt: false,
              candidates: [
                { modelId: 'fixture/chat', priority: 0, weight: 1 },
                { modelId: legacy.id, priority: 1, weight: 1 },
              ],
            },
          ]),
        ],
      );
      reply({ models: await models.listProjectedModels(), routers: await models.listRouters() });
      return;
    }
    if (url.pathname === '/fixture/phase3' && req.method === 'POST') {
      const now = Date.now();
      catalogMode = 'empty';
      const context = { actorId: 'user:fixture', requestId: 'phase3-fixture', policyVersions: [] };
      await db.query('DELETE FROM model_health_probe_events');
      await db.query('DELETE FROM model_health_state');
      await db.query('DELETE FROM self_service_registered_models');
      await db.query(
        "DELETE FROM management_provider_accounts WHERE account_id <> 'local-provider'",
      );
      await db.exec(
        await readFile(
          new URL('../contracts/sql/self-service-model-metadata.sql', import.meta.url),
          'utf8',
        ),
      );
      await models.recordClassifications('local-provider', [
        {
          id: 'gpt-4o-health-ok',
          modality: 'chat',
          classificationSource: 'provider',
          inputModalities: ['text', 'image'],
          outputModalities: ['text'],
          supportedEndpoints: ['/v1/chat/completions'],
        },
        {
          id: 'declared-image',
          modality: 'image',
          classificationSource: 'provider',
          outputModalities: ['image'],
          supportedEndpoints: [],
        },
        {
          id: 'declared-image-2',
          modality: 'image',
          classificationSource: 'provider',
          outputModalities: ['image'],
          supportedEndpoints: [],
        },
      ]);
      const chatModels = [
        ['fixture/ok', 'gpt-4o-health-ok'],
        ['fixture/not-found', 'gpt-4o-health-not-found'],
        ['fixture/unauthorized', 'gpt-4o-health-unauthorized'],
        ['fixture/rate-limited', 'gpt-4o-health-rate-limited'],
        ['fixture/non-chat', 'gpt-4o-health-non-chat'],
        ['fixture/error', 'gpt-4o-health-error'],
        ['fixture/unverified', 'gpt-4o-health-unverified'],
        ['fixture/unknown', 'vendor/opaque'],
        ['fixture/heuristic', 'qwen-image-edit'],
      ] as const;
      for (const [id, upstreamModelId] of chatModels)
        await models.writeModel(context, {
          action: 'create',
          allowUnclassified: true,
          model: { id, accountId: 'local-provider', upstreamModelId, enabled: true },
        });
      for (const id of ['fixture/image-legacy', 'fixture/image-legacy-2']) {
        const upstreamModelId = id.endsWith('-2') ? 'declared-image-2' : 'declared-image';
        const definition = registeredModelSchema.parse({
          id,
          accountId: 'local-provider',
          upstreamModelId,
          enabled: false,
        });
        await db.query(
          'INSERT INTO self_service_registered_models(model_id,account_id,definition,updated_at_ms) VALUES($1,$2,$3::jsonb,$4)',
          [definition.id, definition.accountId, JSON.stringify(definition), now],
        );
      }
      const health = createModelHealthStore(connection);
      const statuses = [
        ['gpt-4o-health-ok', 'ok', 'none', null, 'http_200', 200],
        ['gpt-4o-health-not-found', 'not_found', 'long', now + 86_400_000, 'http_404', 404],
        ['gpt-4o-health-unauthorized', 'unauthorized', 'long', now + 86_400_000, 'http_403', 403],
        ['gpt-4o-health-rate-limited', 'rate_limited', 'short', now + 120_000, 'http_429', 429],
        ['gpt-4o-health-non-chat', 'non_chat', 'long', now + 86_400_000, 'modality_mismatch', 422],
        ['gpt-4o-health-error', 'error', 'short', now + 60_000, 'http_5xx', 500],
      ] as const;
      for (const [
        modelId,
        status,
        cooldownKind,
        cooldownUntilMs,
        reasonCode,
        httpStatus,
      ] of statuses)
        await health.recordHealthResult({
          accountId: 'local-provider',
          modelId,
          status,
          cooldownKind,
          cooldownUntilMs,
          httpStatus,
          reasonCode,
          checkedAtMs: now,
          source: 'runtime',
        });
      await db.query(
        `UPDATE self_service_router_configuration
         SET generation=generation+1, routers=$1::jsonb WHERE singleton=true`,
        [
          JSON.stringify([
            {
              id: 'router/custom-1',
              displayName: 'Main chat router',
              enabled: true,
              purpose: 'chat',
              strategy: 'priority',
              maxAttempts: 4,
              totalTimeoutMs: 60000,
              sharePrompt: false,
              candidates: [
                { modelId: 'fixture/ok', priority: 0, weight: 1 },
                { modelId: 'fixture/unknown', priority: 0, weight: 1 },
                { modelId: 'fixture/image-legacy', priority: 1, weight: 1 },
                { modelId: 'fixture/image-legacy-2', priority: 2, weight: 1 },
              ],
            },
            {
              id: 'router/embeddings',
              displayName: 'Embedding router',
              enabled: true,
              purpose: 'embeddings',
              strategy: 'priority',
              maxAttempts: 1,
              totalTimeoutMs: 60000,
              sharePrompt: false,
              candidates: [{ modelId: 'fixture/unverified', priority: 0, weight: 1 }],
            },
          ]),
        ],
      );
      reply({
        models: await models.listProjectedModels(),
        routers: await models.listRouters(),
      });
      return;
    }
    if (url.pathname === '/fixture/evidence') {
      reply({
        models: await models.listModels(),
        routers: await models.listRouters(),
        contacts,
        queries,
        browserAborts,
        upstreamAborts,
        heldCatalogs: heldCatalogs.size,
        heldCatalogResponses: heldCatalogResponses.size,
      });
      return;
    }
    // The production console page, script and stylesheet, with their real CSP.
    const pageHeaders = new Headers({ host: 'management.example.com' });
    for (const name of ['sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user']) {
      const value = req.headers[name];
      if (typeof value === 'string') pageHeaders.set(name, value);
    }
    const page = managementBrowserResponse(
      new Request(`${origin}${url.pathname}${url.search}`, { headers: pageHeaders }),
      origin,
    );
    if (page) {
      res.writeHead(page.status, Object.fromEntries(page.headers));
      res.end(await page.text());
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const incoming = new Headers();
    for (const [key, value] of Object.entries(req.headers))
      if (typeof value === 'string') incoming.set(key, value);
    incoming.set('host', 'management.example.com');
    if (url.pathname.startsWith('/management/')) {
      incoming.set(
        'cookie',
        req.headers['x-fixture-role'] === 'reader' ? readerCookie : sessionCookie,
      );
      incoming.set('origin', origin);
      incoming.set('sec-fetch-site', 'same-origin');
      incoming.set('sec-fetch-mode', 'same-origin');
      incoming.set('sec-fetch-dest', 'empty');
    }
    const browserAbort = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) {
        browserAborts.push(url.pathname);
        browserAbort.abort();
      }
    });
    const request = new Request(`${origin}${url.pathname}${url.search}`, {
      signal: browserAbort.signal,
      method: req.method ?? 'GET',
      headers: incoming,
      ...(body ? { body } : {}),
    });
    const response =
      url.pathname.startsWith('/v1/') || url.pathname.startsWith('/api/v1/')
        ? await gateway(request)
        : await management(request);
    if (
      url.pathname === '/management/v1/provider-accounts/discover-models' &&
      catalogMode === 'hold-response' &&
      response.ok
    ) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          heldCatalogResponses.delete(finish);
          resolve();
        };
        heldCatalogResponses.add(finish);
        res.once('close', finish);
      });
    }
    if (res.destroyed) return;
    // The surrounding legacy editor is available in deployed composition; enable its navigation in this isolated self-service fixture.
    if (url.pathname === '/management/auth/session' && response.ok) {
      const session = (await response.json()) as { capabilities: Record<string, unknown> };
      session.capabilities.routingConfiguration = true;
      session.capabilities.approvedRegistry = true;
      session.capabilities.routingWrites = true;
      reply(session);
      return;
    }
    const continuationHeaders: Record<string, string> = {};
    for (const name of ['x-has-more', 'x-next-cursor', 'content-disposition']) {
      const value = response.headers.get(name);
      if (value !== null) continuationHeaders[name] = value;
    }
    res.writeHead(response.status, {
      ...continuationHeaders,
      'content-type': response.headers.get('content-type') ?? 'application/json',
      'cache-control': 'no-store',
    });
    res.end(await response.text());
  } catch {
    res.writeHead(500);
    res.end('{"error":"Fixture unavailable"}');
  }
});
const browserPort = Number(process.env.IAMROUTER_FIXTURE_PORT ?? 19411);
await new Promise<void>((resolve) => server.listen(browserPort, '127.0.0.1', resolve));
console.log(
  JSON.stringify({
    url: `http://127.0.0.1:${browserPort}`,
    directory,
    tokenFile: join(directory, 'bearer-token'),
  }),
);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    server.close();
    upstream.close();
    void db
      .close()
      .then(() => rm(directory, { recursive: true, force: true }))
      .finally(() => process.exit(0));
  });
