import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import {
  captureOfflineRequest,
  createOfflineBroker,
  createSyntheticDestination,
} from '../../src/broker/offline-operation.ts';
import { digest } from '../../src/gateway/owned-runtime-approval.ts';
import type { MigrationConnection } from '../../src/storage/postgres-migrations.ts';

const route = {
  id: 'synthetic-route',
  version: 'v1',
  model: 'synthetic-model',
  transportProvider: 'synthetic-transport',
  inferenceProvider: 'synthetic-provider',
  region: 'synthetic-region',
  account: 'synthetic-account',
};
const request = {
  version: 1,
  operation: 'synthetic-text',
  routeId: route.id,
  text: 'synthetic prompt',
  maxOutputTokens: 4,
};
function policy() {
  return {
    enabled: true,
    epoch: 'e1',
    route,
    validUntil: 200,
    subject: 'synthetic-operator',
    principals: [
      { id: 'synthetic-vm', cohort: 'synthetic-allocation', active: true },
      { id: 'synthetic-stolen', cohort: 'synthetic-allocation', active: true },
    ],
    revokedIdentities: [],
    revokedIntents: [],
    statements: [{ effect: 'Allow', actions: ['broker:Execute'], resources: ['*'] }],
    bounds: {
      maxInputBytes: 1024,
      maxTextBytes: 256,
      maxOutputTokens: 8,
      maxIntentSeconds: 30,
      maxConcurrent: 2,
      maxPrincipalRequests: 3,
      maxCohortRequests: 3,
      maxGlobalRequests: 4,
      maxPrincipalTokens: 1000,
      maxCohortTokens: 1000,
      maxGlobalTokens: 2000,
      maxPrincipalBytes: 3000,
      maxCohortBytes: 3000,
      maxGlobalBytes: 4000,
      liabilityUnits: 2,
      maxPrincipalLiability: 6,
      maxCohortLiability: 6,
      maxGlobalLiability: 8,
    },
  };
}
async function fixture(directory?: string) {
  const db = new PGlite(directory);
  if (!directory)
    await db.exec(
      await readFile(new URL('../../contracts/sql/offline-broker.sql', import.meta.url), 'utf8'),
    );
  const identity = await generateKeyPair('EdDSA');
  const intent = await generateKeyPair('EdDSA');
  let now = 100;
  const destination = createSyntheticDestination();
  const connection: MigrationConnection = {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
  const options = {
    connection,
    identityKeys: { keys: [{ ...(await exportJWK(identity.publicKey)), kid: 'identity' }] },
    intentKeys: { keys: [{ ...(await exportJWK(intent.publicKey)), kid: 'intent' }] },
    now: () => now,
    destination,
  };
  const broker = createOfflineBroker(options);
  async function tokens(
    nonce = 'synthetic-nonce',
    principal = 'synthetic-vm',
    changes = {},
    body: unknown = request,
    approvedPolicy: unknown = policy(),
  ) {
    const captured = captureOfflineRequest(body);
    const identityToken = await new SignJWT({ epoch: 'e1' })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'identity', typ: 'offline-identity+jwt' })
      .setIssuer('urn:synthetic:identity')
      .setAudience('urn:synthetic:broker')
      .setSubject(principal)
      .setJti(`identity-${principal}`)
      .setIssuedAt(90)
      .setExpirationTime(130)
      .sign(identity.privateKey);
    const intentToken = await new SignJWT({
      principal,
      epoch: 'e1',
      routeDigest: digest(route),
      requestDigest: captured.digest,
      policyDigest: digest(approvedPolicy),
      iss: 'urn:synthetic:intent',
      aud: 'urn:synthetic:broker',
      sub: 'synthetic-operator',
      jti: nonce,
      iat: 95,
      exp: 120,
      ...changes,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'intent', typ: 'offline-intent+jwt' })
      .sign(intent.privateKey);
    return { identityToken, intentToken, wire: captured.wire };
  }
  const setPolicy = async (value: unknown = policy()) => {
    await db.query('UPDATE offline_broker_state SET policy = $1', [JSON.stringify(value)]);
  };
  return {
    db,
    broker,
    tokens,
    setPolicy,
    destination,
    options,
    setNow: (value: number) => {
      now = value;
    },
  };
}

export {
  fixture as createOfflineBrokerFixture,
  policy as syntheticBrokerPolicy,
  request as syntheticBrokerRequest,
  route as syntheticBrokerRoute,
};
