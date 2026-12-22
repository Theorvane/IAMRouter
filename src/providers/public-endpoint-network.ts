import { lookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as nativeRequest, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import { capturePublicEndpointTarget } from './administrator-endpoint-binding.ts';

export class PublicEndpointUnavailable extends Error {
  constructor() {
    super('Provider endpoint unavailable');
    this.name = 'PublicEndpointUnavailable';
  }
}
function fail(): never {
  throw new PublicEndpointUnavailable();
}
function addressNumber(address: string): bigint | undefined {
  if (address.includes('%')) return undefined;
  if (isIP(address) === 4)
    return address.split('.').reduce((value, byte) => (value << 8n) + BigInt(byte), 0n);
  if (isIP(address) !== 6) return undefined;
  let text = address;
  if (text.includes('.')) {
    const index = text.lastIndexOf(':');
    const value = addressNumber(text.slice(index + 1));
    if (value === undefined) return undefined;
    text = `${text.slice(0, index + 1)}${(value >> 16n).toString(16)}:${(value & 65535n).toString(16)}`;
  }
  const [left = '', right] = text.split('::');
  const front = left.split(':').filter(Boolean);
  const back = (right ?? '').split(':').filter(Boolean);
  const parts =
    right === undefined
      ? front
      : [...front, ...Array<string>(8 - front.length - back.length).fill('0'), ...back];
  return parts.reduce((value, part) => (value << 16n) + BigInt(`0x${part}`), 0n);
}
function prefix(value: bigint, base: string, bits: number, size: number): boolean {
  const start = addressNumber(base);
  return start !== undefined && value >> BigInt(size - bits) === start >> BigInt(size - bits);
}
/** Conservative egress policy: ordinary public unicast only, excluding special-purpose ranges. */
export function isPublicProviderAddress(address: string): boolean {
  try {
    const value = addressNumber(address);
    if (value === undefined) return false;
    if (isIP(address) === 4)
      return ![
        ['0.0.0.0', 8],
        ['10.0.0.0', 8],
        ['100.64.0.0', 10],
        ['127.0.0.0', 8],
        ['169.254.0.0', 16],
        ['172.16.0.0', 12],
        ['192.0.0.0', 24],
        ['192.0.2.0', 24],
        ['192.31.196.0', 24],
        ['192.52.193.0', 24],
        ['192.88.99.0', 24],
        ['192.168.0.0', 16],
        ['192.175.48.0', 24],
        ['198.18.0.0', 15],
        ['198.51.100.0', 24],
        ['203.0.113.0', 24],
        ['224.0.0.0', 4],
        ['240.0.0.0', 4],
      ].some(([base, bits]) => prefix(value, String(base), Number(bits), 32));
    return (
      prefix(value, '2000::', 3, 128) &&
      ![
        ['2001::', 23],
        ['2001:db8::', 32],
        ['2002::', 16],
        ['3ffe::', 16],
        ['3fff::', 20],
      ].some(([base, bits]) => prefix(value, String(base), Number(bits), 128))
    );
  } catch {
    return false;
  }
}
export interface ProviderAddress {
  readonly address: string;
  readonly family: number;
}
export type ProviderAddressResolver = (hostname: string) => Promise<readonly ProviderAddress[]>;
const brand: unique symbol = Symbol('public-endpoint-pin');
export interface PublicEndpointPin {
  readonly [brand]: true;
}
const pins = new WeakMap<
  object,
  Readonly<{ hostname: string; path: string; address: string; family: 4 | 6; method?: 'GET' }>
>();

/** A network pin is not IAM/approval. The adapter must obtain its admitted binding first. */
export async function resolvePublicEndpoint(
  endpoint: unknown,
  signal: AbortSignal,
  resolver: ProviderAddressResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<PublicEndpointPin> {
  try {
    if (signal.aborted) return fail();
    const target = capturePublicEndpointTarget(endpoint);
    const hostname = new URL(target.origin).hostname;
    const answers = await waitForStreamOperation(
      Promise.resolve().then(() => resolver(hostname)),
      signal,
    );
    if (
      signal.aborted ||
      !Array.isArray(answers) ||
      !answers.length ||
      answers.length > 64 ||
      answers.some(
        (answer) =>
          !answer ||
          typeof answer.address !== 'string' ||
          isIP(answer.address) !== answer.family ||
          !isPublicProviderAddress(answer.address),
      )
    )
      return fail();
    const selected = answers.find((answer) => answer.family === 4) ?? answers[0];
    if (!selected || (selected.family !== 4 && selected.family !== 6)) return fail();
    const pin: PublicEndpointPin = Object.freeze({ [brand]: true as const });
    pins.set(
      pin,
      Object.freeze({
        hostname,
        path: target.path,
        address: selected.address,
        family: selected.family,
      }),
    );
    return pin;
  } catch {
    return fail();
  }
}
export type HttpsRequestPort = (
  options: RequestOptions,
  receive: (response: IncomingMessage) => void,
) => ClientRequest;

/** GET discovery shares the same DNS/address pinning; callers cannot supply an arbitrary path. */
export async function resolvePublicModelsEndpoint(
  endpoint: { readonly origin: string; readonly basePath: string },
  signal: AbortSignal,
  resolver?: ProviderAddressResolver,
): Promise<PublicEndpointPin> {
  const pin = await resolvePublicEndpoint(
    { origin: endpoint.origin, path: `${endpoint.basePath}/chat/completions` },
    signal,
    resolver,
  );
  const target = pins.get(pin);
  if (!target) return fail();
  pins.set(pin, Object.freeze({ ...target, path: `${endpoint.basePath}/models`, method: 'GET' }));
  return pin;
}
export interface PinnedJsonResponse {
  readonly status: number;
  readonly body: Uint8Array;
  readonly retryAfter?: string;
}

/** Exactly one HTTPS request, using only the validated address and original TLS hostname. */
export async function sendPinnedJson(
  pin: unknown,
  body: Uint8Array,
  key: string,
  signal: AbortSignal,
  ports: {
    readonly maxResponseBytes: number;
    readonly onResponseStarted: () => void;
    readonly request?: HttpsRequestPort;
  },
): Promise<PinnedJsonResponse> {
  const target = typeof pin === 'object' && pin !== null ? pins.get(pin) : undefined;
  if (
    !target ||
    signal.aborted ||
    !key ||
    /[\s\p{Cc}]/u.test(key) ||
    !Number.isSafeInteger(ports.maxResponseBytes) ||
    ports.maxResponseBytes <= 0 ||
    ports.maxResponseBytes > 1048576
  )
    return fail();
  // Own request bytes, callbacks and pin: mutation during async I/O cannot redirect credentials.
  const payload = Buffer.from(body);
  const limit = ports.maxResponseBytes;
  const onStarted = ports.onResponseStarted;
  const request = ports.request ?? nativeRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    let outgoing: ClientRequest | undefined;
    let incoming: IncomingMessage | undefined;
    const abort = () => failure();
    const failure = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      outgoing?.destroy();
      incoming?.destroy();
      reject(new PublicEndpointUnavailable());
    };
    const complete = (value: PinnedJsonResponse) => {
      if (settled) return;
      if (signal.aborted) return failure();
      settled = true;
      signal.removeEventListener('abort', abort);
      resolve(value);
    };
    try {
      if (signal.aborted) return failure();
      signal.addEventListener('abort', abort, { once: true });
      outgoing = request(
        {
          protocol: 'https:',
          hostname: target.hostname,
          port: 443,
          path: target.path,
          method: target.method ?? 'POST',
          servername: target.hostname,
          rejectUnauthorized: true,
          agent: false,
          lookup: (_hostname, options, callback) => {
            if (options.all) callback(null, [{ address: target.address, family: target.family }]);
            else callback(null, target.address, target.family);
          },
          headers: {
            'content-type': 'application/json',
            'content-length': payload.length,
            authorization: `Bearer ${key}`,
          },
        },
        (response) => {
          incoming = response;
          response.on('error', failure);
          if (settled || signal.aborted) {
            response.destroy();
            return failure();
          }
          try {
            onStarted();
          } catch {
            return failure();
          }
          const status = response.statusCode;
          if (!status || !Number.isSafeInteger(status) || status < 100 || status > 599)
            return failure();
          const retryAfter = response.headers['retry-after'];
          const metadata = typeof retryAfter === 'string' ? { retryAfter } : {};
          if (status < 200 || status >= 300) {
            complete({ status, body: new Uint8Array(), ...metadata });
            response.destroy();
            outgoing?.destroy();
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: unknown) => {
            if (settled) return;
            if (!Buffer.isBuffer(chunk) || size + chunk.length > limit) return failure();
            size += chunk.length;
            chunks.push(Buffer.from(chunk));
          });
          response.on('aborted', failure);
          response.on('end', () =>
            complete({ status, body: Buffer.concat(chunks, size), ...metadata }),
          );
        },
      );
      outgoing.on('error', failure);
      if (signal.aborted) return failure();
      outgoing.end(payload);
    } catch {
      failure();
    }
  });
}
