import { lookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request as nativeRequest, type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';
import { capturePublicEndpointTarget } from './administrator-endpoint-binding.ts';
import { isKnownRetiredHostname } from './destination-policy.ts';
import type { QuotaHeaderRecord } from './quota-observation.ts';

/** Closed classification only; the message never carries resolver, socket or response detail. */
export type EndpointFailureReason =
  | 'invalid'
  | 'aborted'
  | 'dns'
  | 'blocked'
  | 'tls'
  | 'connection'
  | 'too-large';

export class PublicEndpointUnavailable extends Error {
  readonly reason: EndpointFailureReason;
  constructor(reason: EndpointFailureReason = 'invalid') {
    super('Provider endpoint unavailable');
    this.name = 'PublicEndpointUnavailable';
    this.reason = reason;
  }
}
function fail(reason: EndpointFailureReason = 'invalid'): never {
  throw new PublicEndpointUnavailable(reason);
}
function transportReason(error: unknown): EndpointFailureReason {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' &&
    /^(?:ERR_TLS_|ERR_SSL_|CERT_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_|HOSTNAME_MISMATCH|EPROTO$)/u.test(
      code,
    )
    ? 'tls'
    : 'connection';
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
  Readonly<{
    hostname: string;
    path: string;
    address: string;
    family: 4 | 6;
    method?: 'GET' | 'DELETE';
    authHeader?: 'authorization' | 'x-goog-api-key';
  }>
>();

/** A network pin is not IAM/approval. The adapter must obtain its admitted binding first. */
export async function resolvePublicEndpoint(
  endpoint: unknown,
  signal: AbortSignal,
  resolver: ProviderAddressResolver = (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<PublicEndpointPin> {
  try {
    if (signal.aborted) return fail('aborted');
    const target = capturePublicEndpointTarget(endpoint);
    const hostname = new URL(target.origin).hostname;
    let answers: readonly ProviderAddress[];
    try {
      answers = await waitForStreamOperation(
        Promise.resolve().then(() => resolver(hostname)),
        signal,
      );
    } catch {
      return fail(signal.aborted ? 'aborted' : 'dns');
    }
    if (signal.aborted) return fail('aborted');
    if (!Array.isArray(answers) || !answers.length || answers.length > 64) return fail('dns');
    if (
      answers.some(
        (answer) =>
          !answer ||
          typeof answer.address !== 'string' ||
          isIP(answer.address) !== answer.family ||
          !isPublicProviderAddress(answer.address),
      )
    )
      return fail('blocked');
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
  } catch (error) {
    return fail(error instanceof PublicEndpointUnavailable ? error.reason : 'invalid');
  }
}
export type HttpsRequestPort = (
  options: RequestOptions,
  receive: (response: IncomingMessage) => void,
) => ClientRequest;

/**
 * Rebinds a validated pin to a request that a provider adapter built. Only the path, method and
 * authentication header change; hostname and resolved address stay fixed. Never pass caller input.
 */
export function bindAdapterRequest(
  pin: PublicEndpointPin,
  request: {
    readonly path: string;
    readonly method: 'GET' | 'POST' | 'DELETE';
    readonly authHeader: 'authorization' | 'x-goog-api-key';
  },
): PublicEndpointPin {
  const target = pins.get(pin);
  if (
    !target ||
    request.path.length > 2048 ||
    !/^(?:\/[A-Za-z0-9._~@:+-]+)+(?:\?[A-Za-z0-9=&_-]+)?$/u.test(request.path) ||
    request.path.split(/[/?]/u).some((part) => part === '.' || part === '..')
  )
    return fail();
  const bound: PublicEndpointPin = Object.freeze({ [brand]: true as const });
  const { method: _method, ...rest } = target;
  pins.set(
    bound,
    Object.freeze({
      ...rest,
      path: request.path,
      authHeader: request.authHeader,
      ...(request.method === 'GET' || request.method === 'DELETE'
        ? { method: request.method }
        : {}),
    }),
  );
  return bound;
}
export interface PinnedJsonResponse {
  readonly status: number;
  readonly body: Uint8Array;
  readonly retryAfter?: string;
  readonly contentType?: string;
  /** Present on bounded HTTP 404/400/422 error bodies read with `maxErrorBodyBytes > 0`; false means interrupted/truncated. */
  readonly errorBodyComplete?: boolean;
}

/** Public catalogues exceed the chat bound: Requesty returned 1.3 MB on 2026-12-23. */
export const MAX_CATALOG_BYTES = 8 * 1024 * 1024;
const MAX_PINNED_ERROR_BODY_BYTES = 16384;

/** Exactly one HTTPS request, using only the validated address and original TLS hostname. */
export async function sendPinnedJson(
  pin: unknown,
  body: Uint8Array,
  key: string,
  signal: AbortSignal,
  ports: {
    readonly maxResponseBytes: number;
    readonly maxErrorBodyBytes?: number;
    readonly onResponseStarted: () => void;
    readonly onHttpStatus?: (status: number) => void;
    readonly onQuotaObservation?: (headersDistinct: QuotaHeaderRecord, status: number) => void;
    readonly request?: HttpsRequestPort;
  },
): Promise<PinnedJsonResponse> {
  const target = typeof pin === 'object' && pin !== null ? pins.get(pin) : undefined;
  if (
    !target ||
    isKnownRetiredHostname(target.hostname) ||
    signal.aborted ||
    !key ||
    /[\s\p{Cc}]/u.test(key) ||
    !Number.isSafeInteger(ports.maxResponseBytes) ||
    ports.maxResponseBytes <= 0 ||
    ports.maxResponseBytes >
      (target.method === 'GET' || target.method === 'DELETE' ? MAX_CATALOG_BYTES : 1048576) ||
    (ports.maxErrorBodyBytes !== undefined &&
      (!Number.isSafeInteger(ports.maxErrorBodyBytes) ||
        ports.maxErrorBodyBytes < 0 ||
        ports.maxErrorBodyBytes > MAX_PINNED_ERROR_BODY_BYTES))
  )
    return fail();
  // Own request bytes, callbacks and pin: mutation during async I/O cannot redirect credentials.
  const payload = Buffer.from(body);
  const limit = ports.maxResponseBytes;
  const errorLimit = ports.maxErrorBodyBytes ?? 0;
  const onStarted = ports.onResponseStarted;
  const onHttpStatus = ports.onHttpStatus;
  const onQuotaObservation = ports.onQuotaObservation;
  const request = ports.request ?? nativeRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    let outgoing: ClientRequest | undefined;
    let incoming: IncomingMessage | undefined;
    let fallback404: (() => void) | undefined;
    const abort = () => {
      if (fallback404) return fallback404();
      failure('aborted');
    };
    const failure = (reason: EndpointFailureReason = 'connection') => {
      if (fallback404) return fallback404();
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      outgoing?.destroy();
      incoming?.destroy();
      reject(new PublicEndpointUnavailable(signal.aborted ? 'aborted' : reason));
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
            accept: 'application/json',
            'user-agent': 'IAMRouter',
            ...(target.method === 'GET' || target.method === 'DELETE'
              ? {}
              : { 'content-type': 'application/json', 'content-length': payload.length }),
            ...(target.authHeader === 'x-goog-api-key'
              ? { 'x-goog-api-key': key }
              : { authorization: `Bearer ${key}` }),
          },
        },
        (response) => {
          incoming = response;
          response.on('error', (error) => failure(transportReason(error)));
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
          try {
            onHttpStatus?.(status);
          } catch {
            return failure();
          }
          if ((status >= 200 && status < 300) || status === 429) {
            try {
              const observed: unknown = onQuotaObservation?.(response.headersDistinct, status);
              if (
                observed !== null &&
                (typeof observed === 'object' || typeof observed === 'function') &&
                typeof (observed as { then?: unknown }).then === 'function'
              ) {
                Promise.resolve(observed).catch(() => {});
              }
            } catch {
              // Optional quota evidence must never alter the provider response or failover outcome.
            }
          }
          const retryAfter = response.headers['retry-after'];
          const contentType = response.headers['content-type'];
          const metadata = {
            ...(typeof retryAfter === 'string' ? { retryAfter } : {}),
            ...(typeof contentType === 'string' ? { contentType } : {}),
          };
          if (status < 200 || status >= 300) {
            const inspectableErrorBody =
              errorLimit > 0 &&
              (status === 404 || status === 400 || status === 422 || status === 429);
            if (!inspectableErrorBody) {
              complete({ status, body: new Uint8Array(), ...metadata });
              response.destroy();
              outgoing?.destroy();
              return;
            }
            // Once inspectable error headers are observed, any body read error, abort, close,
            // timeout, or overflow preserves the observed status with an empty body and
            // complete=false so callers fail closed instead of converting it into a
            // retryable network/timeout error.
            const finishError = (errBody: Uint8Array, complete: boolean) => {
              if (settled) return;
              settled = true;
              signal.removeEventListener('abort', abort);
              response.destroy();
              outgoing?.destroy();
              resolve({ status, body: errBody, errorBodyComplete: complete, ...metadata });
            };
            fallback404 = () => finishError(new Uint8Array(), false);
            const errChunks: Buffer[] = [];
            let errSize = 0;
            response.on('data', (chunk: unknown) => {
              if (settled) return;
              if (!Buffer.isBuffer(chunk) || errSize + chunk.length > errorLimit) {
                finishError(new Uint8Array(), false);
                return;
              }
              errSize += chunk.length;
              errChunks.push(Buffer.from(chunk));
            });
            response.on('aborted', () => finishError(new Uint8Array(), false));
            response.on('close', () => finishError(new Uint8Array(), false));
            response.on('end', () => finishError(Buffer.concat(errChunks, errSize), true));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: unknown) => {
            if (settled) return;
            if (!Buffer.isBuffer(chunk)) return failure();
            if (size + chunk.length > limit) return failure('too-large');
            size += chunk.length;
            chunks.push(Buffer.from(chunk));
          });
          response.on('aborted', () => failure());
          response.on('end', () =>
            complete({ status, body: Buffer.concat(chunks, size), ...metadata }),
          );
        },
      );
      outgoing.on('error', (error) => failure(transportReason(error)));
      if (signal.aborted) return failure();
      outgoing.end(payload);
    } catch {
      failure();
    }
  });
}
