/** Reuses canonical handler/PGlite; native IAM/PG/HTTPS evidence remains e15059. */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { digest } from '../src/routing/synthetic-health-binding.ts';
import { createSyntheticFileTransport } from '../src/routing/synthetic-health-transport.ts';
import {
  createCaptureProducer,
  createScopedReader,
} from '../src/routing/synthetic-passive-health.ts';
import type { MigrationTransaction } from '../src/storage/postgres-migrations.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

test('new binding crosses canonical session authorization, audit and expiry boundary', async () => {
  const db = new PGlite();
  const directory = await mkdtemp(join(tmpdir(), 'og-health-management-'));
  const path = join(directory, 'current.json');
  const transport = createSyntheticFileTransport({ syntheticOnly: true, path });
  let now = 100000,
    reads = 0;
  let afterCorrelatedAudit: (() => void) | undefined;
  try {
    await applyPgliteTestMigrations(db);
    const connection = {
      query: async (sql: string, params: readonly unknown[] = []) => {
        const result = await db.query(sql, [...params]);
        if (
          sql.startsWith('INSERT INTO management_auth_audit') &&
          sql.includes('evidence_correlation')
        )
          afterCorrelatedAudit?.();
        return result;
      },
      transaction: <T>(fn: (tx: MigrationTransaction) => Promise<T>) =>
        db.transaction((tx) =>
          fn({
            exec: (sql: string) => tx.exec(sql),
            query: (sql: string, params: readonly unknown[] = []) => tx.query(sql, [...params]),
          }),
        ),
    };
    await db.exec("INSERT INTO iam_principals VALUES ('synthetic-human','human',true)");
    const password = 'synthetic proposal test only';
    await createBuiltinManagementStore(connection).enroll(
      'synthetic.user',
      'synthetic-human',
      await hashManagementPassword(password),
      'synthetic-enroll',
    );
    const destination = {
      id: 'synthetic-destination',
      transportProviderId: 'synthetic-transport',
      providerId: 'synthetic-inference',
      upstreamModelId: 'synthetic-model',
      region: 'synthetic-region',
    };
    const policy = {
      version: 'synthetic-v1',
      mode: 'passive',
      windowMs: 10000,
      freshnessMs: 5000,
      minimumSamples: 2,
      maxSamples: 10,
      maxFailurePermille: 0,
      pollIntervalMs: 1000,
      timeoutMs: 100,
      backoffBaseMs: 1000,
      backoffMaxMs: 2000,
    };
    const binding = {
      approvalId: 'synthetic-approval',
      approvedBy: 'synthetic-reviewer',
      approvedAt: 90000,
      validUntil: 120000,
      sourceId: 'synthetic-gateway-events',
      adapterSha256: 'a'.repeat(64),
      destination,
      policy,
    };
    const bytes = JSON.stringify(binding),
      sha = digest(bytes);
    const snapshot = {
      sourceId: binding.sourceId,
      adapterSha256: binding.adapterSha256,
      bindingSha256: sha,
      producedAt: 99999,
      observations: [
        {
          id: 'synthetic-older-success',
          observedAt: 95002,
          classification: 'upstream-success',
          destination,
          policyVersion: policy.version,
        },
        {
          id: 'synthetic-event-1',
          observedAt: 99999,
          classification: 'upstream-success',
          destination,
          policyVersion: policy.version,
        },
      ],
    };

    const keys = generateKeyPairSync('ed25519');
    const scope = {
      destinationId: destination.id,
      accountRef: 'synthetic-account',
      credentialVersionRef: 'synthetic-version',
      requestedModel: 'synthetic-requested',
      servedModel: destination.upstreamModelId,
      finalProvider: destination.providerId,
      region: destination.region,
    };
    const producer = createCaptureProducer({ syntheticOnly: true, privateKey: keys.privateKey });
    let aborted = false;
    let envelopeValidUntil = 110000;
    let acceptedEnvelope: unknown;
    const loader = createScopedReader({
      syntheticOnly: true,
      publicKey: keys.publicKey,
      scope,
      bindingBytes: bytes,
      expectedBindingSha256: sha,
      now: () => now,
      // The reads use real files, so a busy machine needs more than a few milliseconds.
      readTimeoutMs: 1000,
      readEnvelope: async (context) => {
        const { signal } = context;
        reads++;
        if (aborted)
          return new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(Error('private source failure')), {
              once: true,
            }),
          );
        const envelope = producer.capture({
          scope,
          attestation: {
            kind: 'synthetic-custodian-assertion',
            accountEvidenceRef: 'synthetic-same',
            servedEvidenceRef: 'synthetic-same',
            regionEvidenceRef: 'synthetic-same',
          },
          approvedAt: 90000,
          validUntil: envelopeValidUntil,
          snapshot,
        });
        acceptedEnvelope = envelope;
        await writeFile(path, JSON.stringify(envelope));
        return transport(context);
      },
      // Canonical handler below owns mandatory durable audit before public response release.
      audit: async () => true,
    });
    const origin = 'https://management.synthetic.test';
    let legacySnapshot = false;
    const handle = createBuiltinManagementHandler({
      client: connection,
      connection,
      origin,
      now: () => now,
      monotonic: () => 100000,
      readHealth: async (id) => {
        const snapshot = await loader.readSnapshot('synthetic-reader', id);
        return legacySnapshot ? structuredClone(snapshot) : snapshot;
      },
    });
    const request = (path: string, cookie?: string, body?: unknown) =>
      handle(
        new Request(origin + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            host: 'management.synthetic.test',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'same-origin',
            'sec-fetch-dest': 'empty',
            'x-iamrouter-management': '1',
            accept: 'application/json',
            ...(cookie ? { cookie } : {}),
            ...(body === undefined ? {} : { origin, 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
    const health = '/management/v1/health?destination=synthetic-destination';
    assert.equal((await request(health)).status, 401);
    assert.equal(reads, 0);
    const boot = await request('/management/auth/bootstrap');
    const login = await request(
      '/management/auth/login',
      boot.headers.get('set-cookie')?.split(';')[0],
      { account: 'synthetic.user', password, csrf: ((await boot.json()) as { csrf: string }).csrf },
    );
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.equal((await request(health, cookie)).status, 403);
    assert.equal(reads, 0);
    await db.query("INSERT INTO iam_policies VALUES ('synthetic','v1',$1::jsonb)", [
      JSON.stringify([
        {
          effect: 'Allow',
          actions: ['health:Read'],
          resources: ['health-destination:synthetic-destination'],
        },
      ]),
    ]);
    await db.exec("INSERT INTO iam_principal_policies VALUES ('synthetic-human','synthetic')");
    const good = await request(health, cookie);
    assert.equal(good.status, 200);
    assert.equal(good.headers.get('cache-control'), 'no-store');
    const output = await good.clone().text();
    assert.match(output, /healthy/);
    assert.doesNotMatch(
      output,
      /sourceId|adapterSha256|synthetic-model|synthetic-region|approvalId|Sha256|correlation/,
    );
    const correlated = await db.query<{ evidence_correlation: unknown }>(
      "SELECT evidence_correlation FROM management_auth_audit WHERE operation='session' AND outcome='allowed' ORDER BY event_id DESC LIMIT 1",
    );
    assert.deepEqual(correlated.rows[0]?.evidence_correlation, {
      kind: 'synthetic-envelope-sha256-v1',
      envelopeSha256: digest(JSON.stringify(acceptedEnvelope)),
      bindingSha256: sha,
      signerSha256: createHash('sha256')
        .update(keys.publicKey.export({ type: 'spki', format: 'der' }))
        .digest('hex'),
    });
    const access = (
      await db.query<{
        request_id: string;
        principal_id: string;
        policy_versions: unknown;
      }>(
        'SELECT request_id,principal_id,policy_versions FROM management_auth_audit WHERE evidence_correlation IS NOT NULL ORDER BY event_id DESC LIMIT 1',
      )
    ).rows[0];
    assert.ok(access?.request_id);
    assert.equal(access.principal_id, 'synthetic-human');
    assert.deepEqual(access.policy_versions, [{ id: 'synthetic', version: 'v1' }]);
    const legacy = await db.query<{ evidence_correlation: unknown }>(
      "SELECT evidence_correlation FROM management_auth_audit WHERE operation='enroll'",
    );
    assert.equal(legacy.rows[0]?.evidence_correlation, null);
    legacySnapshot = true;
    assert.equal((await request(health, cookie)).status, 200);
    assert.equal(
      (
        await db.query<{ evidence_correlation: unknown }>(
          'SELECT evidence_correlation FROM management_auth_audit ORDER BY event_id DESC LIMIT 1',
        )
      ).rows[0]?.evidence_correlation,
      null,
    );
    legacySnapshot = false;
    const replacementObservation = snapshot.observations[1];
    assert.ok(replacementObservation);
    replacementObservation.id = 'synthetic-replacement';
    assert.equal((await request(health, cookie)).status, 200);
    const replacement = (
      await db.query<{ evidence_correlation: unknown }>(
        'SELECT evidence_correlation FROM management_auth_audit ORDER BY event_id DESC LIMIT 1',
      )
    ).rows[0]?.evidence_correlation;
    assert.notDeepEqual(replacement, correlated.rows[0]?.evidence_correlation);
    assert.deepEqual(replacement, {
      ...(correlated.rows[0]?.evidence_correlation as object),
      envelopeSha256: digest(JSON.stringify(acceptedEnvelope)),
    });
    await db.exec('ALTER TABLE management_auth_audit DROP COLUMN evidence_correlation');
    assert.equal((await request(health, cookie)).status, 503);
    legacySnapshot = true;
    assert.equal((await request(health, cookie)).status, 200);
    legacySnapshot = false;
    await db.exec(
      await readFile(
        new URL('../migrations/019_management_evidence_correlation.sql', import.meta.url),
        'utf8',
      ),
    );
    await db.query("INSERT INTO iam_policies VALUES ('synthetic-deny','v1',$1::jsonb)", [
      JSON.stringify([{ effect: 'Deny', actions: ['health:Read'], resources: ['*'] }]),
    ]);
    await db.exec("INSERT INTO iam_principal_policies VALUES ('synthetic-human','synthetic-deny')");
    const beforeDeny = reads;
    assert.equal((await request(health, cookie)).status, 403);
    assert.equal(reads, beforeDeny);
    await db.exec("DELETE FROM iam_principal_policies WHERE policy_id='synthetic-deny'");
    const count = reads;
    assert.equal((await request('/management/v1/health?destination=foreign', cookie)).status, 403);
    assert.equal(reads, count);
    snapshot.sourceId = 'foreign';
    assert.equal((await request(health, cookie)).status, 503);
    snapshot.sourceId = binding.sourceId;
    aborted = true;
    assert.equal((await request(health, cookie)).status, 503);
    aborted = false;
    await db.exec('SET synchronous_commit=off');
    const failed = await request(health, cookie);
    assert.equal(failed.status, 503);
    assert.doesNotMatch(await failed.text(), /destinationId|synthetic-model|adapterSha256/);
    await db.exec('SET synchronous_commit=on');
    envelopeValidUntil = 100001;
    const shortLived = await request(health, cookie);
    assert.equal(shortLived.status, 200);
    now = 100001;
    assert.equal(handle.canCommit(shortLived), false);
    assert.equal((await request(health, cookie)).status, 503);
    now = 100002;
    assert.equal(handle.canCommit(good), false);
    now = 104999;
    assert.equal(handle.canCommit(good), false);
    assert.equal((await request(health, cookie)).status, 503);
    const audit = await db.query<{ outcome: string }>(
      "SELECT outcome FROM management_auth_audit WHERE operation='session'",
    );
    for (const outcome of ['allowed', 'denied', 'unavailable'])
      assert.ok(audit.rows.some((r) => r.outcome === outcome));
    assert.equal(
      (
        await db.query(
          "SELECT event_id FROM management_auth_audit WHERE outcome<>'allowed' AND evidence_correlation IS NOT NULL",
        )
      ).rows.length,
      0,
    );
    now = 110000;
    envelopeValidUntil = 110001;
    snapshot.producedAt = 110000;
    for (const observation of snapshot.observations) observation.observedAt = 109999;
    afterCorrelatedAudit = () => {
      now = 110001;
    };
    assert.equal((await request(health, cookie)).status, 503);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
