import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createManagementBrowserServer } from '../src/management/browser-http.ts';
import { buildManagementShadcnAssets } from './build-management-shadcn.ts';

/** Opt-in synthetic, read-only, inference-disabled shadcn/ui management preview only.
 * Never composed into production gateway, never connects to a DB, SSO, or upstream providers.
 * All write/mutation/inference routes independently return HTTP 405 Method Not Allowed with Allow.
 */
const syntheticModels = [
  {
    id: 'chat/primary',
    object: 'model',
    created: 1735689600,
    owned_by: 'iamrouter',
    name: 'Primary Organization Chat',
    description: 'Synthetic fixture alias for interface inspection. Inference is disabled.',
    context_length: 128000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    supported_parameters: ['temperature', 'tools', 'max_tokens'],
    top_provider: { context_length: 128000, max_completion_tokens: 16384 },
    pricing: { prompt: '0.0000004', completion: '0.0000016' },
  },
  {
    id: 'code/reasoning',
    object: 'model',
    created: 1735776000,
    owned_by: 'iamrouter',
    name: 'Code and Reasoning Alias',
    description: 'Synthetic fixture alias for coding review. No upstream connection exists.',
    context_length: 200000,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
    supported_parameters: ['tools', 'reasoning', 'max_tokens'],
    top_provider: { context_length: 200000, max_completion_tokens: 8192 },
    pricing: { prompt: '0.000003', completion: '0.000015' },
  },
  {
    id: 'fast/summarizer',
    object: 'model',
    created: 1735862400,
    owned_by: 'iamrouter',
    name: 'Fast Summarizer',
    description: '',
    context_length: null,
    architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  },
] as const;

const syntheticUsage = [
  {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    requestId: 'req-sample-0001',
    attemptId: 'att-sample-0001-a',
    modelAlias: 'code/reasoning',
    routeKind: 'managed',
    upstreamModelId: 'claude-sonnet-4',
    selectedCandidateId: 'cand-anthropic-direct',
    actualInferenceProviderId: 'anthropic',
    occurredAt: 1796091600000,
    latencyMs: 910,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    usage: { status: 'reported', promptTokens: 2100, completionTokens: 740, totalTokens: 2840 },
    estimatedCost: { amountDecimal: '0.017400', currency: 'USD', priceVersion: 'pv-sample-1' },
    upstreamBilledCost: {
      amountDecimal: '0.017450',
      currency: 'USD',
      source: 'direct-provider',
    },
  },
  {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    requestId: 'req-sample-0002',
    attemptId: 'att-sample-0002-a',
    modelAlias: 'chat/primary',
    routeKind: 'managed',
    upstreamModelId: 'gpt-4.1-mini',
    selectedCandidateId: 'cand-openai-direct',
    actualInferenceProviderId: 'openai',
    occurredAt: 1796090400000,
    latencyMs: 642,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    usage: { status: 'reported', promptTokens: 1240, completionTokens: 380, totalTokens: 1620 },
    estimatedCost: { amountDecimal: '0.001104', currency: 'USD', priceVersion: 'pv-sample-1' },
    upstreamBilledCost: {
      amountDecimal: '0.001120',
      currency: 'USD',
      source: 'direct-provider',
    },
  },
  {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    requestId: 'req-sample-0003',
    attemptId: 'att-sample-0003-a',
    modelAlias: 'fast/summarizer',
    routeKind: 'managed',
    upstreamModelId: 'gemini-2.5-flash',
    selectedCandidateId: 'cand-google-direct',
    actualInferenceProviderId: 'google',
    occurredAt: 1796089200000,
    latencyMs: 395,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    usage: { status: 'reported', promptTokens: 890, completionTokens: 290, totalTokens: 1180 },
    estimatedCost: { amountDecimal: '0.000320', currency: 'USD', priceVersion: 'pv-sample-1' },
    upstreamBilledCost: {
      amountDecimal: '0.000325',
      currency: 'USD',
      source: 'direct-provider',
    },
  },
  {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    requestId: 'req-sample-0004',
    attemptId: 'att-sample-0004-a',
    modelAlias: 'chat/primary',
    routeKind: 'delegated',
    upstreamModelId: 'openai/gpt-4.1-mini',
    selectedCandidateId: 'cand-openrouter-fallback',
    actualInferenceProviderId: 'openrouter',
    occurredAt: 1796088000000,
    latencyMs: 780,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    usage: { status: 'reported', promptTokens: 480, completionTokens: 160, totalTokens: 640 },
    estimatedCost: { amountDecimal: '0.000448', currency: 'USD', priceVersion: 'pv-sample-1' },
    upstreamBilledCost: {
      amountDecimal: '0.000460',
      currency: 'USD',
      source: 'openrouter',
    },
  },
  {
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    requestId: 'req-sample-0005',
    attemptId: 'att-sample-0005-a',
    modelAlias: 'code/reasoning',
    routeKind: 'delegated',
    upstreamModelId: 'anthropic/claude-sonnet-4',
    selectedCandidateId: null,
    actualInferenceProviderId: null,
    occurredAt: 1796086800000,
    latencyMs: null,
    outcome: 'unknown',
    possiblyBilled: true,
    possibleDuplicate: true,
    usage: { status: 'missing', promptTokens: null, completionTokens: null, totalTokens: null },
    estimatedCost: null,
    upstreamBilledCost: null,
  },
] as const;

const syntheticAudit = [
  {
    eventId: '9007199254740995',
    occurredAt: 1796090405000,
    kind: 'models-listed',
    requestId: 'req-sample-0001',
    principalId: 'sample-human-01',
    credentialId: 'cred-sample-001',
    policyVersions: [{ id: 'org-default-policy', version: 'v4' }],
    details: { count: 3 },
  },
] as const;

const syntheticConfiguration = {
  schemaVersion: 1,
  providers: [
    { id: 'openai-direct', kind: 'openai', origin: 'https://api.openai.com' },
    {
      id: 'google-direct',
      kind: 'google',
      origin: 'https://generativelanguage.googleapis.com',
    },
    { id: 'openrouter-hub', kind: 'openrouter', origin: 'https://openrouter.ai' },
  ],
  routes: [
    {
      id: 'route-chat-primary',
      alias: 'chat/primary',
      strategy: 'administrator-priority',
      candidates: [
        {
          id: 'cand-openai-direct',
          transportProviderId: 'openai-direct',
          providerId: 'openai-direct',
          upstreamModelId: 'gpt-4.1-mini',
          providerSlug: null,
          priority: 0,
        },
        {
          id: 'cand-google-direct',
          transportProviderId: 'google-direct',
          providerId: 'google-direct',
          upstreamModelId: 'gemini-2.5-flash',
          providerSlug: null,
          priority: 5,
        },
        {
          id: 'cand-openrouter-fallback',
          transportProviderId: 'openrouter-hub',
          providerId: 'openai',
          upstreamModelId: 'openai/gpt-4.1-mini',
          providerSlug: 'openai',
          priority: 10,
        },
      ],
      research: { enabled: false, environment: 'research', sharePrompt: false },
    },
  ],
} as const;

export type PreviewLoopbackHost = '127.0.0.1' | '::1';

export interface ShadcnManagementPreviewOptions {
  readonly port?: number;
  readonly host?: PreviewLoopbackHost;
}

export interface ParsedShadcnPreviewCliOptions {
  readonly port: number;
  readonly host: PreviewLoopbackHost;
}

const DEFAULT_PORT = 18778;
const DEFAULT_HOST: PreviewLoopbackHost = '127.0.0.1';
const CANONICAL_PORT_PATTERN = /^(0|[1-9]\d{0,4})$/u;

function parseCanonicalPort(raw: string, source: string): number {
  if (!CANONICAL_PORT_PATTERN.test(raw)) {
    throw new Error(
      `Invalid preview port from ${source}: expected canonical base-10 integer 0..65535`,
    );
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error(
      `Invalid preview port from ${source}: expected canonical base-10 integer 0..65535`,
    );
  }
  return port;
}

function parseLoopbackHost(raw: string, source: string): PreviewLoopbackHost {
  if (raw === '127.0.0.1' || raw === 'localhost') return '127.0.0.1';
  if (raw === '::1') return '::1';
  throw new Error(
    `Invalid preview host from ${source}: loopback-only bind allows 127.0.0.1, ::1, or localhost`,
  );
}

export function parseShadcnPreviewCliOptions(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): ParsedShadcnPreviewCliOptions {
  let cliPort: string | undefined;
  let cliHost: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--port') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --port');
      cliPort = argv[++i];
      continue;
    }
    if (arg.startsWith('--port=')) {
      cliPort = arg.slice('--port='.length);
      continue;
    }
    if (arg === '--host') {
      if (i + 1 >= argv.length) throw new Error('Missing value for --host');
      cliHost = argv[++i];
      continue;
    }
    if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  const port =
    cliPort !== undefined
      ? parseCanonicalPort(cliPort, '--port')
      : env.PORT !== undefined
        ? parseCanonicalPort(env.PORT, 'PORT')
        : DEFAULT_PORT;
  const host =
    cliHost !== undefined
      ? parseLoopbackHost(cliHost, '--host')
      : env.HOST !== undefined
        ? parseLoopbackHost(env.HOST, 'HOST')
        : DEFAULT_HOST;
  return { port, host };
}

function noStoreJson(body: unknown, status = 200, method = 'GET') {
  if (method === 'HEAD') {
    return new Response(null, {
      status,
      headers: {
        'cache-control': 'no-store',
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
      },
    });
  }
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  });
}

function methodNotAllowed(allow = '') {
  return new Response('Read-only preview: write and inference operations are disabled.', {
    status: 405,
    headers: {
      allow,
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  });
}

export async function startShadcnManagementPreview(
  options: number | ShadcnManagementPreviewOptions = {},
) {
  const port = typeof options === 'number' ? options : (options.port ?? DEFAULT_PORT);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('Invalid preview port: expected integer 0..65535');
  }
  const host = parseLoopbackHost(
    typeof options === 'number' ? DEFAULT_HOST : (options.host ?? DEFAULT_HOST),
    'options.host',
  );
  const assets = await buildManagementShadcnAssets({
    root: process.cwd(),
    preview: {
      title: 'PREVIEW · SAMPLE DATA · INFERENCE DISABLED',
      description:
        'Read-only shadcn/ui synthetic demonstration — not live SSO, DB, or production activation.',
      principalLabel: 'sample-human-01',
    },
  });
  const server = createManagementBrowserServer({
    javascript: assets.javascript,
    stylesheet: assets.stylesheet,
    application: async (request) => {
      const url = new URL(request.url);
      const path = url.pathname;
      if (
        path.startsWith('/v1/') ||
        path === '/management/v1/proxy-tokens' ||
        path === '/management/v1/proxy-tokens/revoke' ||
        path === '/management/v1/routing-configurations/create' ||
        path === '/management/v1/routing-configurations/publish' ||
        path === '/management/v1/routing-configurations/import' ||
        path === '/management/v1/routing-configurations/approved-registry' ||
        path === '/management/v1/account/password' ||
        path === '/management/v1/account/sessions/revoke' ||
        path === '/management/v1/iam/users/write'
      ) {
        return methodNotAllowed('');
      }
      const isGetOrHead = request.method === 'GET' || request.method === 'HEAD';
      if (path === '/management/v1/principal') {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        return noStoreJson({ id: 'sample-human-01', kind: 'human' }, 200, request.method);
      }
      if (path === '/management/v1/me') {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        return noStoreJson({ principalId: 'sample-human-01' }, 200, request.method);
      }
      if (path === '/management/v1/models') {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        return noStoreJson({ object: 'list', data: syntheticModels }, 200, request.method);
      }
      if (path.startsWith('/management/v1/models/')) {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        const id = decodeURIComponent(path.slice('/management/v1/models/'.length));
        const model = syntheticModels.find((m) => m.id === id);
        return model
          ? noStoreJson(model, 200, request.method)
          : noStoreJson({ error: 'not_found' }, 404, request.method);
      }
      if (path === '/management/v1/usage') {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        if (url.searchParams.get('format') === 'csv') return methodNotAllowed('');
        return noStoreJson(
          { object: 'list', data: syntheticUsage, has_more: false, next_cursor: null },
          200,
          request.method,
        );
      }
      if (path === '/management/v1/audit') {
        if (!isGetOrHead) return methodNotAllowed('GET, HEAD');
        if (url.searchParams.get('format') === 'csv') return methodNotAllowed('');
        return noStoreJson(
          { object: 'list', data: syntheticAudit, has_more: false, next_cursor: null },
          200,
          request.method,
        );
      }
      if (path === '/management/v1/routing-configurations/read') {
        if (request.method !== 'POST') return methodNotAllowed('POST');
        let input: Record<string, unknown>;
        try {
          input = (await request.json()) as Record<string, unknown>;
        } catch {
          return noStoreJson({ error: 'invalid_request' }, 400);
        }
        const publication = { revision: 2, generation: 7 };
        if (input.view === 'revisions') {
          return noStoreJson({
            revisions: [
              { revision: 2, createdAtMs: 1796080000000 },
              { revision: 1, createdAtMs: 1796000000000 },
            ],
            nextCursor: null,
          });
        }
        if (input.view === 'approved-registry') return methodNotAllowed('');
        if (input.revision === null) return noStoreJson({ publication });
        if (input.revision === 1 || input.revision === 2) {
          return noStoreJson({
            publication,
            configuration: syntheticConfiguration,
            provenance: { routeId: 'legacy-chat', version: 'v1', kind: 'managed' },
          });
        }
        return noStoreJson({ error: 'not_found' }, 404);
      }
      return noStoreJson({ error: 'not_found' }, 404);
    },
  });
  await new Promise<void>((done, reject) => {
    server.once('error', reject);
    server.listen(port, host, done);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview failed to bind');
  const urlHost = host === '::1' ? '[::1]' : host;
  return {
    server,
    url: `http://${urlHost}:${address.port}`,
    javascriptSha256: assets.javascriptSha256,
    stylesheetSha256: assets.stylesheetSha256,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.closeAllConnections();
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const options = parseShadcnPreviewCliOptions(process.argv.slice(2), process.env);
    const preview = await startShadcnManagementPreview(options);
    const shutdown = () => {
      void preview.close().finally(() => process.exit(0));
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    console.log(`Read-only shadcn management preview: ${preview.url}/management/`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
