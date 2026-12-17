import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';

test('dummy PostgreSQL envelope round trip, tamper denial and rollback', async () => {
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL('../contracts/sql/encrypted-provider-storage.sql', import.meta.url),
        'utf8',
      ),
    );
    const client = {
      query: async (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    };
    const key = Buffer.alloc(32, 7);
    const store = createEncryptedProviderStore(client, async () => key);
    await store.put('dummy-ref', 'dummy-key-v1', 'dummy-provider-secret');
    assert.equal(await store.read('dummy-ref'), 'dummy-provider-secret');
    const first = JSON.stringify(
      (await db.query('SELECT envelope FROM provider_credential_envelopes')).rows,
    );
    assert.ok(!first.includes('dummy-provider-secret'));
    await store.put('dummy-ref', 'dummy-key-v1', 'dummy-provider-secret');
    assert.notEqual(
      JSON.stringify((await db.query('SELECT envelope FROM provider_credential_envelopes')).rows),
      first,
    );
    assert.equal(await store.read('absent'), undefined);
    await assert.rejects(
      createEncryptedProviderStore(client, async () => undefined).read('dummy-ref'),
      /^Error: Provider credential unavailable$/,
    );
    await assert.rejects(
      createEncryptedProviderStore(client, async () => Buffer.alloc(32, 8)).read('dummy-ref'),
      /^Error: Provider credential unavailable$/,
    );
    await db.query("UPDATE provider_credential_envelopes SET credential_ref = 'substituted'");
    await assert.rejects(store.read('substituted'), /^Error: Provider credential unavailable$/);
    await store.put('dummy-ref', 'dummy-key-v1', 'dummy-provider-secret');
    await db.query(
      "UPDATE provider_credential_envelopes SET envelope = jsonb_set(envelope, '{version}', '2') WHERE credential_ref = 'dummy-ref'",
    );
    await assert.rejects(store.read('dummy-ref'), /^Error: Provider credential unavailable$/);
    for (const path of ['payload,tag', 'wrappedKey,tag', 'payload,nonce', 'wrappedKey,nonce']) {
      await store.put('dummy-ref', 'dummy-key-v1', 'dummy-provider-secret');
      await db.query(
        "UPDATE provider_credential_envelopes SET envelope = jsonb_set(envelope, $1::text[], to_jsonb(repeat('0', $2::int))) WHERE credential_ref = $3",
        [`{${path}}`, path.endsWith('nonce') ? 24 : 32, 'dummy-ref'],
      );
      await assert.rejects(store.read('dummy-ref'), /^Error: Provider credential unavailable$/);
    }
    assert.deepEqual(key, Buffer.alloc(32, 7));
    await store.put('dummy-ref', 'dummy-key-v1', 'dummy-provider-secret');
    await db.query(
      `UPDATE provider_credential_envelopes SET envelope = jsonb_set(envelope, '{keyId}', '"dummy-key-v2"') WHERE credential_ref = 'dummy-ref'`,
    );
    // Even a resolver returning the same wrapping bytes cannot authorize metadata substitution.
    await assert.rejects(store.read('dummy-ref'), /^Error: Provider credential unavailable$/);
    await db.exec('DROP TABLE provider_credential_envelopes');
    await assert.rejects(store.read('dummy-ref'), /^Error: Provider credential unavailable$/);
  } finally {
    await db.close();
  }
});

test('storage errors and invalid inputs never expose provider material', async () => {
  const store = createEncryptedProviderStore(
    {
      query: async () => {
        throw new Error('dummy-secret');
      },
    },
    async () => Buffer.alloc(32),
  );
  await assert.rejects(
    store.put('ref', 'key', 'dummy-secret'),
    /^Error: Provider credential unavailable$/,
  );
  await assert.rejects(
    store.put('', 'key', 'dummy-secret'),
    /^Error: Provider credential unavailable$/,
  );
  await assert.rejects(store.read('ref'), /^Error: Provider credential unavailable$/);
});

test('permitted leading BOM is preserved including BOM-only credentials', async () => {
  let stored: unknown;
  const store = createEncryptedProviderStore(
    {
      query: async (sql, params) => {
        if (sql.startsWith('INSERT')) {
          stored = JSON.parse(String(params[1]));
          return { rows: [] };
        }
        return { rows: [{ credential_ref: params[0], envelope: stored }] };
      },
    },
    async () => Buffer.alloc(32, 7),
  );
  for (const secret of ['\uFEFFdummy-text', '\uFEFF']) {
    await store.put('dummy-ref', 'dummy-key', secret);
    assert.equal(await store.read('dummy-ref'), secret);
  }
});

test('decipher intermediates are cleared after success and either layer rejects authentication', async (t) => {
  const intermediates: Buffer[] = [];
  const create = crypto.createDecipheriv;
  t.mock.method(crypto, 'createDecipheriv', (...args: Parameters<typeof create>) => {
    const decipher = create(...args);
    const update = decipher.update.bind(decipher);
    const final = decipher.final.bind(decipher);
    t.mock.method(decipher, 'update', (value: Buffer) => {
      const result = update(value);
      intermediates.push(result);
      return result;
    });
    t.mock.method(decipher, 'final', () => {
      const result = final();
      intermediates.push(result);
      return result;
    });
    return decipher;
  });
  syncBuiltinESMExports();
  try {
    let stored: Record<string, unknown> = {};
    const store = createEncryptedProviderStore(
      {
        query: async (sql, params) => {
          if (sql.startsWith('INSERT')) {
            stored = JSON.parse(String(params[1]));
            return { rows: [] };
          }
          return { rows: [{ credential_ref: params[0], envelope: stored }] };
        },
      },
      async () => Buffer.alloc(32, 7),
    );
    for (const rejected of [undefined, 'wrappedKey', 'payload']) {
      await store.put('dummy-ref', 'dummy-key', 'dummy-provider-secret');
      if (rejected) {
        const part = stored[rejected];
        assert.ok(part && typeof part === 'object');
        Object.assign(part, { tag: '0'.repeat(32) });
      }
      intermediates.length = 0;
      if (rejected)
        await assert.rejects(store.read('dummy-ref'), /^Error: Provider credential unavailable$/);
      else assert.equal(await store.read('dummy-ref'), 'dummy-provider-secret');
      assert.ok(intermediates.some((value) => value.length > 0));
      assert.ok(
        intermediates.every((value) => value.every((byte) => byte === 0)),
        `uncleared intermediates: ${rejected ?? 'success'}`,
      );
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
