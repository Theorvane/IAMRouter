/** Inert synthetic exercise only: no listener, environment, network, credential or runtime adapter. */
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, type JSONWebKeySet, jwtVerify } from 'jose';
import { z } from 'zod';
import { canonical, digest } from '../gateway/owned-runtime-approval.ts';
import { evaluate } from '../policy/evaluate.ts';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u);
const syntheticId = z.string().regex(/^synthetic-[a-z0-9-]{1,96}$/u);
const bound = z.number().int().min(1).max(1_000_000);
const routeSchema = z.strictObject({
  id: syntheticId,
  version: identifier,
  model: syntheticId,
  transportProvider: syntheticId,
  inferenceProvider: syntheticId,
  region: syntheticId,
  account: syntheticId,
});
const requestSchema = z.strictObject({
  version: z.literal(1),
  operation: z.literal('synthetic-text'),
  routeId: syntheticId,
  text: z
    .string()
    .min(1)
    .max(4096)
    .refine((text) => !/[\uD800-\uDFFF]/u.test(text)),
  maxOutputTokens: z.number().int().min(1).max(1024),
});
const policySchema = z.strictObject({
  enabled: z.literal(true),
  epoch: identifier,
  validUntil: z.number().int().positive().safe(),
  subject: syntheticId,
  route: routeSchema,
  principals: z
    .array(z.strictObject({ id: syntheticId, cohort: syntheticId, active: z.boolean() }))
    .min(1)
    .max(32),
  revokedIdentities: z.array(identifier).max(1024),
  revokedIntents: z.array(identifier).max(1024),
  statements: z
    .array(
      z.strictObject({
        effect: z.enum(['Allow', 'Deny']),
        actions: z.array(z.string().max(128)).max(16),
        resources: z.array(z.string().max(512)).max(16),
      }),
    )
    .max(64),
  bounds: z.strictObject({
    maxInputBytes: bound.max(16384),
    maxTextBytes: bound.max(4096),
    maxOutputTokens: bound.max(1024),
    maxIntentSeconds: bound.max(60),
    maxConcurrent: bound.max(32),
    maxPrincipalRequests: bound,
    maxCohortRequests: bound,
    maxGlobalRequests: bound,
    maxPrincipalTokens: bound,
    maxCohortTokens: bound,
    maxGlobalTokens: bound,
    maxPrincipalBytes: bound,
    maxCohortBytes: bound,
    maxGlobalBytes: bound,
    liabilityUnits: bound,
    maxPrincipalLiability: bound,
    maxCohortLiability: bound,
    maxGlobalLiability: bound,
  }),
});
type Policy = z.infer<typeof policySchema>;
type Request = z.infer<typeof requestSchema>;
const claimsSchema = z.object({
  iss: z.string(),
  aud: z.string(),
  sub: syntheticId,
  jti: identifier,
  iat: z.number().int().nonnegative().safe(),
  exp: z.number().int().positive().safe(),
  epoch: identifier,
});
const intentSchema = claimsSchema.extend({
  principal: syntheticId,
  routeDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  policyDigest: z.string().regex(/^[a-f0-9]{64}$/u),
});
type Identity = z.infer<typeof claimsSchema>;
type Intent = z.infer<typeof intentSchema>;
class Denied extends Error {}
class Unavailable extends Error {}
const denied = () => {
  throw new Denied();
};

/** Client builds exact canonical UTF8 bytes. This commitment alone grants no authority. */
export function captureOfflineRequest(value: unknown) {
  const request = requestSchema.parse(value);
  const wire = Buffer.from(canonical(request), 'utf8');
  return { wire, digest: digest(request) };
}

const destinations = new WeakMap<object, () => void>();
/** Fixed synchronous fake; no supplied handler, URL, credential, output, redirect or network capability. */
export function createSyntheticDestination(mode: 'success' | 'uncertain' = 'success') {
  let count = 0;
  const destination = Object.freeze({ contacts: () => count });
  destinations.set(destination, () => {
    count++;
    const dummyKey = 'dummy-provider-key-never-exported';
    if (mode !== 'success' || dummyKey.length === 0) throw new Unavailable();
  });
  return destination;
}
interface Options {
  readonly connection: MigrationConnection;
  readonly identityKeys: JSONWebKeySet;
  readonly intentKeys: JSONWebKeySet;
  readonly now: () => number;
  readonly destination: ReturnType<typeof createSyntheticDestination>;
}
interface Input {
  readonly identityToken: string;
  readonly intentToken: string;
  readonly wire: Uint8Array;
}
type Result = {
  readonly status: 200 | 403 | 503;
  readonly outcome: 'synthetic-complete' | 'denied' | 'unavailable';
};

/** No default enabled policy: missing fixture/composition always returns unavailable. */
export function createOfflineBroker(options: Options) {
  const connection = createDurableAuditConnection(options.connection, [
    'offline_broker_state',
    'offline_broker_nonces',
    'offline_broker_counters',
    'offline_broker_audit',
  ]);
  // Pin local public keys only: no remote JWKS, caller key selection or shared issuer key.
  const keysSchema = z.strictObject({
    keys: z
      .array(
        z.strictObject({
          kty: z.literal('OKP'),
          crv: z.literal('Ed25519'),
          x: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
          kid: identifier,
          alg: z.literal('EdDSA').optional(),
          use: z.literal('sig').optional(),
        }),
      )
      .length(1),
  });
  let identityKey: ReturnType<typeof createLocalJWKSet>;
  let intentKey: ReturnType<typeof createLocalJWKSet>;
  let ready = false;
  try {
    const identity = keysSchema.parse(options.identityKeys),
      intent = keysSchema.parse(options.intentKeys);
    if (identity.keys[0]?.x === intent.keys[0]?.x) throw new Unavailable();
    const publicSet = (set: typeof identity): JSONWebKeySet => ({
      keys: set.keys.map(({ kty, crv, x, kid }) => ({
        kty,
        crv,
        x,
        kid,
        alg: 'EdDSA',
        use: 'sig',
      })),
    });
    identityKey = createLocalJWKSet(publicSet(identity));
    intentKey = createLocalJWKSet(publicSet(intent));
    ready = destinations.has(options.destination);
  } catch {
    ready = false;
  }
  function now() {
    const value = options.now();
    if (!Number.isSafeInteger(value) || value < 0) throw new Unavailable();
    return value;
  }
  async function policy(tx: MigrationTransaction) {
    const { rows } = await tx.query(
      'SELECT policy FROM offline_broker_state WHERE id = 1 FOR UPDATE',
      [],
    );
    const row = rows[0] as { policy?: unknown } | undefined;
    const parsed = policySchema.safeParse(row?.policy);
    if (rows.length !== 1 || !parsed.success || parsed.data.validUntil <= now())
      throw new Unavailable();
    if (
      new Set(parsed.data.principals.map((principal) => principal.id)).size !==
      parsed.data.principals.length
    )
      throw new Unavailable();
    return parsed.data;
  }
  async function audit(
    tx: MigrationTransaction,
    correlation: string,
    action: string,
    epoch: string,
    principal: string | null,
    routeVersion: string | null,
  ) {
    const result = await tx.query(
      'INSERT INTO offline_broker_audit(correlation,action,epoch,principal,route_version,at_seconds) VALUES($1,$2,$3,$4,$5,$6) RETURNING sequence',
      [correlation, action, epoch, principal, routeVersion, now()],
    );
    const acknowledgment = z.strictObject({
      sequence: z.union([
        z.number().int().positive().safe(),
        z.string().regex(/^[1-9][0-9]{0,18}$/u),
      ]),
    });
    if (result.rows.length !== 1 || !acknowledgment.safeParse(result.rows[0]).success)
      throw new Unavailable();
  }
  function authorize(
    p: Policy,
    identity: Identity,
    intent: Intent,
    request: Request,
    inputBytes: number,
  ) {
    const time = now(),
      b = p.bounds;
    const principal = p.principals.find((entry) => entry.id === identity.sub);
    if (
      !principal?.active ||
      identity.epoch !== p.epoch ||
      intent.epoch !== p.epoch ||
      intent.sub !== p.subject ||
      intent.principal !== identity.sub ||
      p.revokedIdentities.includes(identity.jti) ||
      p.revokedIntents.includes(intent.jti) ||
      identity.iat > time ||
      identity.exp <= time ||
      identity.exp - identity.iat > 60 ||
      intent.iat > time ||
      intent.exp <= time ||
      intent.exp <= intent.iat ||
      intent.exp - intent.iat > b.maxIntentSeconds ||
      request.routeId !== p.route.id ||
      intent.routeDigest !== digest(p.route) ||
      intent.requestDigest !== digest(request) ||
      intent.policyDigest !== digest(p) ||
      inputBytes > b.maxInputBytes ||
      Buffer.byteLength(request.text) > b.maxTextBytes ||
      request.maxOutputTokens > b.maxOutputTokens
    )
      return denied();
    const resources = [
      p.route.model,
      p.route.transportProvider,
      p.route.inferenceProvider,
      p.route.region,
      p.route.account,
      p.route.id,
    ];
    if (
      resources.some(
        (resource) =>
          evaluate({
            principalActive: principal.active,
            action: 'broker:Execute',
            resource,
            statements: p.statements,
          }).effect !== 'Allow',
      )
    )
      return denied();
    return principal;
  }
  async function reserve(
    tx: MigrationTransaction,
    p: Policy,
    principal: { id: string; cohort: string },
    request: Request,
    bytes: number,
  ) {
    const b = p.bounds;
    // UTF8 byte count is a conservative synthetic input-token bound, not provider tokenization or monetary attestation.
    const tokens = Buffer.byteLength(request.text) + request.maxOutputTokens;
    const scopes = [
      [
        `principal:${principal.id}`,
        b.maxPrincipalRequests,
        b.maxPrincipalTokens,
        b.maxPrincipalBytes,
        b.maxPrincipalLiability,
      ],
      [
        `cohort:${principal.cohort}`,
        b.maxCohortRequests,
        b.maxCohortTokens,
        b.maxCohortBytes,
        b.maxCohortLiability,
      ],
      ['global', b.maxGlobalRequests, b.maxGlobalTokens, b.maxGlobalBytes, b.maxGlobalLiability],
    ] as const;
    for (const [scope, requests, tokenLimit, byteLimit, liability] of scopes) {
      await tx.query(
        'INSERT INTO offline_broker_counters VALUES($1,0,0,0,0,0) ON CONFLICT DO NOTHING',
        [scope],
      );
      const result = await tx.query(
        `UPDATE offline_broker_counters SET requests=requests+1,tokens=tokens+$2,bytes=bytes+$3,liability=liability+$4,active=active+1
        WHERE scope=$1 AND requests < $5 AND tokens+$2 <= $6 AND bytes+$3 <= $7 AND liability+$4 <= $8 AND active < $9 RETURNING scope`,
        [
          scope,
          tokens,
          bytes,
          b.liabilityUnits,
          requests,
          tokenLimit,
          byteLimit,
          liability,
          b.maxConcurrent,
        ],
      );
      if (result.rows.length !== 1) return denied();
    }
    return scopes.map(([scope]) => scope);
  }
  return Object.freeze({
    async execute(input: Input): Promise<Result> {
      const correlation = randomUUID();
      let epoch = 'unverified';
      let principalId: string | null = null;
      let routeVersion: string | null = null;
      try {
        if (!ready) throw new Unavailable();
        if (
          typeof input.identityToken !== 'string' ||
          typeof input.intentToken !== 'string' ||
          input.identityToken.length > 4096 ||
          input.intentToken.length > 4096 ||
          !(input.wire instanceof Uint8Array) ||
          input.wire.byteLength > 16384
        )
          return denied();
        // Snapshot all caller inputs before any asynchronous boundary.
        const wire = Buffer.from(input.wire),
          identityToken = input.identityToken,
          intentToken = input.intentToken;
        let identity: Identity, intent: Intent, request: Request;
        try {
          const decoded = new TextDecoder('utf-8', { fatal: true }).decode(wire);
          request = requestSchema.parse(JSON.parse(decoded));
          if (!wire.equals(Buffer.from(canonical(request)))) return denied();
          const date = new Date(now() * 1000);
          identity = claimsSchema.parse(
            (
              await jwtVerify(identityToken, identityKey, {
                issuer: 'urn:synthetic:identity',
                audience: 'urn:synthetic:broker',
                algorithms: ['EdDSA'],
                typ: 'offline-identity+jwt',
                currentDate: date,
                clockTolerance: 0,
              })
            ).payload,
          );
          intent = intentSchema.parse(
            (
              await jwtVerify(intentToken, intentKey, {
                issuer: 'urn:synthetic:intent',
                audience: 'urn:synthetic:broker',
                algorithms: ['EdDSA'],
                typ: 'offline-intent+jwt',
                currentDate: date,
                clockTolerance: 0,
              })
            ).payload,
          );
        } catch {
          return denied();
        }
        principalId = identity.sub;
        const scopes = await connection.transaction(async (tx) => {
          const p = await policy(tx);
          epoch = p.epoch;
          routeVersion = p.route.version;
          const principal = authorize(p, identity, intent, request, wire.byteLength);
          const nonce = await tx.query(
            "INSERT INTO offline_broker_nonces VALUES($1,$2,'admitted') ON CONFLICT DO NOTHING RETURNING nonce",
            [intent.jti, correlation],
          );
          if (nonce.rows.length !== 1) return denied();
          const scopes = await reserve(tx, p, principal, request, wire.byteLength);
          await audit(tx, correlation, 'admitted', epoch, principalId, routeVersion);
          return scopes;
        });
        await connection.transaction(async (tx) => {
          const p = await policy(tx);
          authorize(p, identity, intent, request, wire.byteLength);
          const started = await tx.query(
            "UPDATE offline_broker_nonces SET state='started' WHERE nonce=$1 AND correlation=$2 AND state='admitted' RETURNING nonce",
            [intent.jti, correlation],
          );
          if (started.rows.length !== 1) throw new Unavailable();
          await audit(tx, correlation, 'contact-intent', epoch, principalId, routeVersion);
        });
        const contact = destinations.get(options.destination);
        if (!contact) throw new Unavailable();
        if (identity.exp <= now() || intent.exp <= now()) return denied();
        contact(); // Synchronous synthetic operation; deliberately no async transport port.
        await connection.transaction(async (tx) => {
          const p = await policy(tx);
          authorize(p, identity, intent, request, wire.byteLength);
          await audit(tx, correlation, 'completed', epoch, principalId, routeVersion);
          const completed = await tx.query(
            "UPDATE offline_broker_nonces SET state='completed' WHERE nonce=$1 AND correlation=$2 AND state='started' RETURNING nonce",
            [intent.jti, correlation],
          );
          if (completed.rows.length !== 1) throw new Unavailable();
          for (const scope of scopes) {
            const released = await tx.query(
              'UPDATE offline_broker_counters SET active=active-1 WHERE scope=$1 AND active > 0 RETURNING scope',
              [scope],
            );
            if (released.rows.length !== 1) throw new Unavailable();
          }
        });
        return { status: 200, outcome: 'synthetic-complete' };
      } catch (error) {
        if (error instanceof Denied) {
          try {
            await connection.transaction((tx) =>
              audit(tx, correlation, 'denied', epoch, principalId, routeVersion),
            );
          } catch {
            return { status: 503, outcome: 'unavailable' };
          }
          return { status: 403, outcome: 'denied' };
        }
        return { status: 503, outcome: 'unavailable' };
      }
    },
  });
}
