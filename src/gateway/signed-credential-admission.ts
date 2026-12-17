import { createHash } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { createDurableAuditConnection } from '../storage/durable-audit-connection.ts';
import type { MigrationConnection } from '../storage/postgres-migrations.ts';
import { canonical } from './owned-runtime-approval.ts';

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/u);
const hash = z.string().regex(/^[a-f0-9]{64}$/u);
const seconds = z.number().int().nonnegative().safe();
const bindingSchema = z.strictObject({
  principalId: id,
  requestId: id,
  proxyCredentialId: id,
  reservationId: id,
  attemptId: id,
  fencingToken: id,
  destinationDigest: hash,
  routeDigest: hash,
  policyDigest: hash,
  credentialRef: id,
  credentialVersion: id,
});
export type SignedCredentialBinding = z.infer<typeof bindingSchema>;
const profileSchema = z.strictObject({
  issuer: id,
  audience: id,
  publicKey: z.strictObject({
    kty: z.literal('OKP'),
    crv: z.literal('Ed25519'),
    x: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    kid: id,
    alg: z.literal('EdDSA').optional(),
    use: z.literal('sig').optional(),
  }),
  maxLifetimeSeconds: z.number().int().min(1).max(300),
  maxRequestBytes: z.number().int().min(1).max(1048576),
});
const claimsSchema = z.strictObject({
  iss: id,
  aud: id,
  sub: id,
  jti: id,
  iat: seconds,
  nbf: seconds,
  exp: seconds,
  bindingDigest: hash,
});

export class SignedCredentialAdmissionUnavailable extends Error {
  constructor() {
    super('Signed credential admission unavailable');
    this.name = 'SignedCredentialAdmissionUnavailable';
  }
}
function fail(): never {
  throw new SignedCredentialAdmissionUnavailable();
}

/** Commitment only; the binding must come from trusted authenticated admission, never caller claims. */
export function digestSignedCredentialRequest(binding: unknown, request: Uint8Array): string {
  try {
    const captured = bindingSchema.parse(binding);
    return createHash('sha256')
      .update('opengranter-credential-admission-v1\0')
      .update(canonical(captured))
      .update('\0')
      .update(request)
      .digest('hex');
  } catch {
    return fail();
  }
}

/** Inactive composition library. No issuer, HTTP route, migration or runtime factory is installed here. */
export function createSignedCredentialAdmission<T>(options: {
  readonly connection: MigrationConnection;
  readonly profile: unknown;
  /** Trusted clock in integer Unix seconds. */
  readonly now: () => number;
  /** Trusted decryption/provider boundary; existing IAM/reservation/limits remain mandatory. */
  readonly withCredential: (
    binding: Readonly<SignedCredentialBinding>,
    request: Uint8Array,
    signal: AbortSignal,
  ) => Promise<T>;
}) {
  const parsed = profileSchema.safeParse(options.profile);
  const profile = parsed.success ? parsed.data : undefined;
  const key = profile
    ? createLocalJWKSet({
        keys: [
          {
            kty: profile.publicKey.kty,
            crv: profile.publicKey.crv,
            x: profile.publicKey.x,
            kid: profile.publicKey.kid,
            alg: 'EdDSA',
            use: 'sig',
          },
        ],
      })
    : undefined;
  const connection = createDurableAuditConnection(options.connection, ['signed_request_nonces']);
  const now = options.now;
  const withCredential = options.withCredential;
  function clock() {
    const time = now();
    if (!Number.isSafeInteger(time) || time < 0) return fail();
    return time;
  }
  return Object.freeze({
    async execute(input: unknown, trustedBinding: unknown, signal: AbortSignal): Promise<T> {
      try {
        if (!profile || !key || !(signal instanceof AbortSignal) || signal.aborted) return fail();
        const parsedInput = z
          .strictObject({
            token: z.string().min(1).max(8192),
            request: z.instanceof(Uint8Array),
          })
          .safeParse(input);
        if (!parsedInput.success || parsedInput.data.request.byteLength > profile.maxRequestBytes)
          return fail();
        // Capture caller-owned bytes and trusted context before the first asynchronous boundary.
        const request = Buffer.from(parsedInput.data.request);
        const binding = Object.freeze(bindingSchema.parse(trustedBinding));
        const bindingDigest = digestSignedCredentialRequest(binding, request);
        const verified = await jwtVerify(parsedInput.data.token, key, {
          issuer: profile.issuer,
          audience: profile.audience,
          algorithms: ['EdDSA'],
          typ: 'opengranter-credential-admission+jwt',
          currentDate: new Date(clock() * 1000),
          clockTolerance: 0,
        });
        const header = verified.protectedHeader;
        const claims = claimsSchema.parse(verified.payload);
        const assertCurrent = () => {
          const time = clock();
          if (signal.aborted || time < claims.iat || time < claims.nbf || time >= claims.exp)
            return fail();
        };
        if (
          header.kid !== profile.publicKey.kid ||
          header.typ !== 'opengranter-credential-admission+jwt' ||
          Object.keys(header).some((name) => !['alg', 'typ', 'kid'].includes(name)) ||
          claims.sub !== binding.principalId ||
          claims.bindingDigest !== bindingDigest ||
          claims.exp <= claims.iat ||
          claims.exp - claims.iat > profile.maxLifetimeSeconds ||
          claims.nbf < claims.iat ||
          claims.nbf >= claims.exp
        )
          return fail();
        assertCurrent();
        await connection.transaction(async (tx) => {
          assertCurrent();
          const result = await tx.query(
            `INSERT INTO signed_request_nonces(issuer,nonce,binding_digest,expires_at_seconds)
             VALUES($1,$2,$3,$4) ON CONFLICT (issuer,nonce) DO NOTHING RETURNING nonce`,
            [profile.issuer, claims.jti, bindingDigest, claims.exp],
          );
          const row = result.rows[0] as { nonce?: unknown } | undefined;
          if (result.rows.length !== 1 || row?.nonce !== claims.jti) return fail();
        });
        // Commit acknowledgment, cancellation and expiry all precede any protected operation.
        // Lost acknowledgments and downstream failures never refund the nonce.
        assertCurrent();
        return await withCredential(binding, request, signal);
      } catch {
        return fail();
      }
    },
  });
}
