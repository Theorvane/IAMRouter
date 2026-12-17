import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createOwnedConfigurationHandler } from '../src/configuration/owned-configuration-http.ts';
import { createOwnedConfigurationService } from '../src/configuration/owned-configuration-service.ts';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const connectionString =
  process.env.IAMROUTER_TEST_DATABASE_URL ?? process.env.OPENGRANTER_TEST_DATABASE_URL;
test('installed PostgreSQL revision HTTP boundary bounds pages, handles gaps and concurrent commits without reading private JSON', {
  skip: !connectionString,
}, async () => {
  const schema = `revision_navigation_${randomUUID().replaceAll('-', '')}`;
  const admin = createPostgresConnection({ connectionString });
  const connection = createPostgresConnection({
    connectionString,
    options: `-c search_path=${schema}`,
  });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`, []);
    await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), () => 1);
    await connection.query("INSERT INTO iam_principals VALUES ('reader','human',true)", []);
    await connection.query(
      "INSERT INTO iam_sso_identity_bindings VALUES ('https://sso.example','reader','reader')",
      [],
    );
    await connection.query("INSERT INTO iam_policies VALUES ('read','v1',$1::jsonb)", [
      JSON.stringify([
        {
          effect: 'Allow',
          actions: ['routing:ReadConfiguration'],
          resources: ['routing-configuration:organization'],
        },
      ]),
    ]);
    await connection.query("INSERT INTO iam_principal_policies VALUES ('reader','read')", []);
    const append = () =>
      connection.query(
        "INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions) VALUES (1,$1::jsonb,'private-registry',7,'private-actor','[]') RETURNING revision_id",
        [JSON.stringify({ credentialRef: 'private-reference', content: 'private-content' })],
      );
    for (let i = 0; i < 52; i++) await append();
    let id = 0;
    const handler = createOwnedConfigurationHandler({
      newRequestId: () => `pg-list-${++id}`,
      service: createOwnedConfigurationService({
        connection,
        now: () => 1000,
        verifyAccessToken: async () => ({ issuer: 'https://sso.example', subject: 'reader' }),
        loadRegistry: async () => {
          throw new Error('Registry must not be read');
        },
      }),
    });
    const list = async (limit: number, cursor: string | null) => {
      const response = await handler(
        new Request('http://management.local/management/v1/routing-configurations/read', {
          method: 'POST',
          headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
          body: JSON.stringify({ view: 'revisions', limit, cursor }),
        }),
      );
      return {
        status: response.status,
        body: (await response.json()) as {
          revisions: { revision: number; createdAtMs: number }[];
          nextCursor: string | null;
        },
      };
    };
    const first = await list(50, null);
    assert.equal(first.status, 200);
    assert.equal(first.body.revisions.length, 50);
    assert.equal(first.body.nextCursor, 'v1:50:3');
    const [, older] = await Promise.all([append(), list(50, first.body.nextCursor)]);
    assert.deepEqual(older, {
      status: 200,
      body: {
        revisions: [
          { revision: 2, createdAtMs: 7 },
          { revision: 1, createdAtMs: 7 },
        ],
        nextCursor: null,
      },
    });
    assert.equal((await list(1, null)).body.revisions[0]?.revision, 53);
    assert.equal((await list(51, null)).status, 400);
    assert.doesNotMatch(JSON.stringify(first), /private|credential|content|actor|registry/);
    // Rolled-back identity allocation creates a legal gap, not an inferred missing record.
    await assert.rejects(
      connection.transaction(async (tx) => {
        await tx.query(
          "INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions) VALUES (1,'{}','v1',8,'reader','[]')",
          [],
        );
        throw new Error('rollback');
      }),
    );
    await append();
    assert.deepEqual(
      (await list(2, null)).body.revisions.map((row: { revision: number }) => row.revision),
      [55, 53],
    );
    assert.equal((await list(2, 'v1:2:54')).status, 400);
    await connection.query(
      "UPDATE iam_principals SET active=false WHERE principal_id='reader'",
      [],
    );
    assert.equal((await list(50, first.body.nextCursor)).status, 401);
    await connection.query("UPDATE iam_principals SET active=true WHERE principal_id='reader'", []);
    await connection.query('DROP TABLE owned_configuration_audit', []);
    assert.deepEqual(await list(50, null), {
      status: 503,
      body: { error: 'configuration_unavailable' },
    });
  } finally {
    await connection.close();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, []);
    await admin.close();
  }
});
