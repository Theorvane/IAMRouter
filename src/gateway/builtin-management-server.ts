import { createServer, type Server } from 'node:http';
import {
  ROUTER_MODELS_MAX_BYTES,
  ROUTING_CONFIGURATION_MAX_BYTES,
} from '../management/routing-payload-limits.ts';
import { AUDIT_HISTORY_MAX_BYTES } from '../shared/audit/payload-limits.ts';
import { managementOrigin } from './builtin-management-http.ts';

interface RouteLimit {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly maxBytes: number;
  readonly allowEmptyBody?: boolean;
  readonly bodyKind?: 'json' | 'form';
  /** Bounded printable-ASCII query string; every other route rejects any query. */
  readonly query?: boolean;
  readonly deadlineMs?: number;
}

const maxQueryBytes = 2048;
// Preserve the original 64 * 256 KiB maximum before any header authentication occurs.
const maxBufferedRequestBytes = 16 * 1024 * 1024;
const modelDetail: RouteLimit = { method: 'GET', maxBytes: 0 };
const modelDetailPattern = /^\/management\/v1\/models\/[^/?#]{1,768}$/u;

const routeLimits = new Map<string, RouteLimit>([
  ['/management/v1/registered-models', { method: 'GET', maxBytes: 0, query: true }],
  ['/management/v1/registered-models/registry', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/registered-models/write', { method: 'POST', maxBytes: 262144 }],
  ['/management/v1/registered-models/evidence', { method: 'GET', maxBytes: 0, query: true }],
  ['/management/v1/registered-models/evidence/write', { method: 'POST', maxBytes: 32768 }],
  ['/management/v1/registered-models/reset-health', { method: 'POST', maxBytes: 4096 }],
  [
    '/management/v1/registered-models/probe',
    { method: 'POST', maxBytes: 4096, deadlineMs: 125000 },
  ],
  ['/management/v1/router-models', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/router-models/save', { method: 'POST', maxBytes: ROUTER_MODELS_MAX_BYTES }],
  ['/management/v1/provider-accounts/discover-models', { method: 'POST', maxBytes: 32768 }],
  ['/management/v1/playground/test', { method: 'POST', maxBytes: 262144, deadlineMs: 125000 }],
  ['/management', { method: 'GET', maxBytes: 0 }],
  ['/management.js', { method: 'GET', maxBytes: 0 }],
  ['/management-guardrails.js', { method: 'GET', maxBytes: 0 }],
  ['/management-theme.js', { method: 'GET', maxBytes: 0 }],
  ['/management.css', { method: 'GET', maxBytes: 0 }],
  ['/favicon.svg', { method: 'GET', maxBytes: 0 }],
  ['/favicon-16.png', { method: 'GET', maxBytes: 0 }],
  ['/favicon-32.png', { method: 'GET', maxBytes: 0 }],
  ['/apple-touch-icon.png', { method: 'GET', maxBytes: 0 }],
  ['/management/auth/bootstrap', { method: 'GET', maxBytes: 0 }],
  ['/management/auth/session', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/me', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/overview', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/models', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/usage', { method: 'GET', maxBytes: 0, query: true }],
  ['/management/v1/health', { method: 'GET', maxBytes: 0, query: true }],
  ['/management/v1/reservations', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/audit', { method: 'GET', maxBytes: 0, query: true }],
  ['/management/v1/routing-configurations/read', { method: 'POST', maxBytes: 4096 }],
  [
    '/management/v1/routing-configurations/create',
    { method: 'POST', maxBytes: ROUTING_CONFIGURATION_MAX_BYTES },
  ],
  ['/management/v1/routing-configurations/publish', { method: 'POST', maxBytes: 4096 }],
  [
    '/management/v1/routing-configurations/save',
    { method: 'POST', maxBytes: ROUTING_CONFIGURATION_MAX_BYTES },
  ],
  [
    '/management/v1/routing/dry-run',
    { method: 'POST', maxBytes: ROUTING_CONFIGURATION_MAX_BYTES, deadlineMs: 35000 },
  ],
  ['/management/v1/routing/state', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/routing/state/reset', { method: 'POST', maxBytes: 4096 }],
  ['/management/v1/routing/traces', { method: 'GET', maxBytes: 0, query: true }],
  [
    '/management/v1/routing/jev/test',
    { method: 'POST', maxBytes: 16384, allowEmptyBody: true, bodyKind: 'json', deadlineMs: 35000 },
  ],
  ['/management/v1/proxy-tokens', { method: 'POST', maxBytes: 4096 }],
  ['/management/v1/proxy-tokens/list', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/proxy-tokens/revoke', { method: 'POST', maxBytes: 4096 }],
  ['/management/v1/provider-accounts', { method: 'GET', maxBytes: 0 }],
  [
    '/management/v1/provider-accounts/quota-observations',
    { method: 'GET', maxBytes: 0, query: true },
  ],
  ['/management/v1/provider-accounts/write', { method: 'POST', maxBytes: 16384 }],
  ['/management/v1/providers/catalog', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/users', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/users/write', { method: 'POST', maxBytes: 65536 }],
  ['/management/v1/iam/groups', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/groups/write', { method: 'POST', maxBytes: 65536 }],
  ['/management/v1/iam/roles', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/roles/write', { method: 'POST', maxBytes: 65536 }],
  ['/management/v1/iam/roles/assume', { method: 'POST', maxBytes: 8192 }],
  ['/management/v1/iam/policies', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/policies/write', { method: 'POST', maxBytes: 131072 }],
  ['/management/v1/iam/catalog', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/iam/simulate', { method: 'POST', maxBytes: 16384 }],
  ['/management/v1/account/password', { method: 'POST', maxBytes: 4096 }],
  ['/management/v1/account/sessions', { method: 'GET', maxBytes: 0 }],
  ['/management/v1/account/sessions/revoke', { method: 'POST', maxBytes: 4096 }],
  ['/management/auth/login', { method: 'POST', maxBytes: 4096, bodyKind: 'json' }],
  ['/management/auth/logout', { method: 'POST', maxBytes: 4096, bodyKind: 'json' }],
  ['/management/auth/signup', { method: 'POST', maxBytes: 4096, bodyKind: 'json' }],
  [
    '/management/auth/sso/cancel',
    { method: 'POST', maxBytes: 4096, allowEmptyBody: true, bodyKind: 'json' },
  ],
  ['/management/auth/sso/login', { method: 'POST', maxBytes: 4096, bodyKind: 'form' }],
  ['/management/auth/sso/callback', { method: 'POST', maxBytes: 32768, bodyKind: 'form' }],
]);

function validContentType(kind: 'json' | 'form', value: string | undefined): boolean {
  if (kind === 'json') return value === 'application/json';
  return (
    value === 'application/x-www-form-urlencoded' ||
    (value !== undefined && /^application\/x-www-form-urlencoded;\s*charset=utf-8$/iu.test(value))
  );
}

const multiMethodRoutes = new Map<string, Readonly<Record<string, RouteLimit>>>([
  [
    '/management/v1/routing/jev',
    {
      GET: { method: 'GET', maxBytes: 0 },
      PUT: { method: 'PUT', maxBytes: 16384, bodyKind: 'json' },
      DELETE: { method: 'DELETE', maxBytes: 4096, allowEmptyBody: true, bodyKind: 'json' },
    },
  ],
  [
    '/management/v1/routing/guardrails',
    {
      GET: { method: 'GET', maxBytes: 0 },
      PUT: { method: 'PUT', maxBytes: 16384, bodyKind: 'json' },
    },
  ],
]);

/** Resolve the raw request target to a route without normalization ambiguity. */
function resolveRoute(
  origin: string,
  target: string,
  method: string | undefined,
): RouteLimit | undefined {
  const mark = target.indexOf('?');
  const path = mark < 0 ? target : target.slice(0, mark);
  const search = mark < 0 ? '' : target.slice(mark);
  const multi = multiMethodRoutes.get(path);
  const route = multi
    ? method
      ? multi[method]
      : undefined
    : (routeLimits.get(path) ?? (modelDetailPattern.test(path) ? modelDetail : undefined));
  if (!route) return undefined;
  if (search) {
    if (
      !route.query ||
      search.length - 1 > maxQueryBytes ||
      !/^\?[\x21-\x7e]*$/u.test(search) ||
      search.includes('#')
    )
      return undefined;
  }
  if (route === modelDetail) {
    try {
      const url = new URL(`${origin}${path}`);
      if (url.pathname !== path) return undefined;
      const alias = decodeURIComponent(path.slice('/management/v1/models/'.length));
      if (!alias || alias === '.' || alias === '..') return undefined;
    } catch {
      return undefined;
    }
  }
  return route;
}

/** Separate bounded buffered socket bridge; legacy streaming adapter remains unchanged. */
export function createBuiltinManagementServer(
  originInput: string,
  handle: (request: Request) => Promise<Response>,
  canCommit: (response: Response) => boolean,
): Server {
  if (typeof canCommit !== 'function') throw new Error('Private management commit guard required');
  const origin = managementOrigin(originInput);
  const host = new URL(origin).host;
  let pending = 0;
  let bufferedRequestBytes = 0;
  const server = createServer(
    { maxHeaderSize: 8192, requestTimeout: 35000, headersTimeout: 10000 },
    async (incoming, outgoing) => {
      let counted = false;
      let reservedBodyBytes = 0;
      const abort = new AbortController();
      const cancel = () => abort.abort();
      outgoing.once('close', cancel);
      const path = incoming.url ?? '';
      const route = resolveRoute(origin, path, incoming.method);
      const deadline = setTimeout(() => {
        cancel();
        incoming.destroy();
      }, route?.deadlineMs ?? 15000);
      try {
        const counts = new Map<string, number>();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
          const name = incoming.rawHeaders[index]?.toLowerCase() ?? '';
          counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        const length = incoming.headers['content-length'];
        const contentType = incoming.headers['content-type'];
        const mutation =
          incoming.method === 'POST' || incoming.method === 'PUT' || incoming.method === 'DELETE';

        let bodyValid = false;
        let expectedBytes = 0;
        if (route && incoming.method === route.method) {
          if (!mutation) {
            bodyValid = length === undefined || length === '0';
          } else if (route.allowEmptyBody && (length === undefined || length === '0')) {
            bodyValid =
              contentType === undefined || validContentType(route.bodyKind ?? 'json', contentType);
            expectedBytes = 0;
          } else if (
            typeof length === 'string' &&
            /^[1-9][0-9]{0,6}$/u.test(length) &&
            Number(length) <= route.maxBytes &&
            validContentType(route.bodyKind ?? 'json', contentType)
          ) {
            bodyValid = true;
            expectedBytes = Number(length);
          }
        }

        if (
          pending >= 64 ||
          expectedBytes > maxBufferedRequestBytes - bufferedRequestBytes ||
          !route ||
          !bodyValid ||
          incoming.headers.host !== host ||
          [...counts.values()].some((count) => count !== 1) ||
          incoming.headers['transfer-encoding'] !== undefined ||
          incoming.headers.authorization !== undefined
        ) {
          outgoing.shouldKeepAlive = false;
          outgoing.writeHead(403, {
            'cache-control': 'no-store',
            'content-type': 'application/json',
            'x-content-type-options': 'nosniff',
          });
          outgoing.end('{"error":"forbidden"}');
          return;
        }
        pending++;
        counted = true;
        reservedBodyBytes = expectedBytes;
        bufferedRequestBytes += reservedBodyBytes;
        const chunks: Buffer[] = [];
        let size = 0;
        if (mutation && expectedBytes > 0) {
          for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
            const bytes = Buffer.from(chunk as Uint8Array);
            size += bytes.length;
            if (size > route.maxBytes) throw new Error();
            chunks.push(bytes);
          }
          if (size !== expectedBytes) throw new Error();
        }
        const headers = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
          const name = incoming.rawHeaders[index];
          const value = incoming.rawHeaders[index + 1];
          if (name && value !== undefined) headers.append(name, value);
        }
        const result = await handle(
          new Request(`${origin}${path}`, {
            method: incoming.method ?? 'GET',
            headers,
            signal: abort.signal,
            ...(mutation && expectedBytes > 0 ? { body: Buffer.concat(chunks, size) } : {}),
          }),
        );
        // Keep expanded routing/catalog envelopes bounded; unrelated responses retain 1 MiB.
        const routingResponse =
          path.startsWith('/management/v1/routing-configurations/') ||
          path === '/management/v1/routing/dry-run' ||
          path === '/management/v1/registered-models' ||
          path === '/management/v1/models' ||
          path === '/management/v1/provider-accounts/discover-models' ||
          path === '/management/v1/router-models/save' ||
          path === '/management/v1/router-models';
        const maxResponseBytes =
          path.split('?')[0] === '/management/v1/audit'
            ? AUDIT_HISTORY_MAX_BYTES
            : path === '/management/v1/registered-models'
              ? 16 * 1024 * 1024
              : routingResponse
                ? ROUTING_CONFIGURATION_MAX_BYTES
                : 1024 * 1024;
        // Bytes, not text: PNG icons must not pass through a UTF-8 decoder.
        const body = Buffer.from(await result.arrayBuffer());
        if (abort.signal.aborted || body.length > maxResponseBytes || !canCommit(result))
          throw new Error();
        outgoing.statusCode = result.status;
        const setCookies = result.headers.getSetCookie();
        result.headers.forEach((value, name) => {
          if (name.toLowerCase() !== 'set-cookie') outgoing.setHeader(name, value);
        });
        if (setCookies.length > 0) outgoing.setHeader('set-cookie', setCookies);
        outgoing.setHeader('cache-control', 'no-store');
        outgoing.setHeader('x-content-type-options', 'nosniff');
        outgoing.end(body);
      } catch {
        if (!outgoing.destroyed && !outgoing.headersSent) {
          for (const name of outgoing.getHeaderNames()) outgoing.removeHeader(name);
          outgoing.shouldKeepAlive = false;
          outgoing.writeHead(503, {
            'cache-control': 'no-store',
            'content-type': 'application/json',
            'x-content-type-options': 'nosniff',
          });
          outgoing.end('{"error":"unavailable"}');
        } else outgoing.destroy();
      } finally {
        clearTimeout(deadline);
        outgoing.removeListener('close', cancel);
        if (counted) {
          pending--;
          bufferedRequestBytes -= reservedBodyBytes;
        }
      }
    },
  );
  server.maxConnections = 64;
  server.maxHeadersCount = 64;
  server.keepAliveTimeout = 1000;
  return server;
}
