import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { bootstrapFirstOwner } from '../src/identity/postgres-builtin-management.ts';
import { createPostgresIdentitySnapshotStore } from '../src/identity/postgres-snapshots.ts';
import { evaluateAttachments } from '../src/policy/evaluate-attachments.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

function pgliteConnection(db: PGlite) {
  return {
    query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    transaction: <T>(
      callback: (tx: {
        exec: (sql: string) => Promise<unknown>;
        query: (sql: string, params: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      }) => Promise<T>,
    ) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
}

test('migration 020 migrates legacy iam_roles into iam_groups and backfills policy versions', async () => {
  const db = new PGlite();
  try {
    const sources = (await loadPostgresMigrationSources()).filter(
      (source) => source.version <= '020',
    );
    assert.equal(sources.length, 20);
    assert.equal(sources.at(-1)?.version, '020');

    // Apply 001..019 and populate legacy IAM data
    await applyPostgresMigrations(pgliteConnection(db), sources.slice(0, 19), () => 1000);
    await db.exec(`
      INSERT INTO iam_principals VALUES ('human:alice', 'human', true);
      INSERT INTO iam_roles VALUES ('developers');
      INSERT INTO iam_policies VALUES (
        'dev-allow',
        'v1',
        '[{"effect":"Allow","actions":["llm:InvokeModel"],"resources":["model:chat"]}]'
      );
      INSERT INTO iam_principal_roles VALUES ('human:alice', 'developers');
      INSERT INTO iam_role_policies VALUES ('developers', 'dev-allow');
    `);

    // Apply 020 and verify migration of roles -> groups + policy version backfill
    assert.deepEqual(await applyPostgresMigrations(pgliteConnection(db), sources, () => 2000), [
      '020',
    ]);
    assert.deepEqual(await applyPostgresMigrations(pgliteConnection(db), sources, () => 3000), []);

    const groups = await db.query<{ group_id: string }>('SELECT group_id FROM iam_groups');
    assert.deepEqual(groups.rows, [{ group_id: 'developers' }]);

    const members = await db.query<{ group_id: string; principal_id: string }>(
      'SELECT group_id, principal_id FROM iam_group_members',
    );
    assert.deepEqual(members.rows, [{ group_id: 'developers', principal_id: 'human:alice' }]);

    const groupPolicies = await db.query<{ group_id: string; policy_id: string }>(
      'SELECT group_id, policy_id FROM iam_group_policies',
    );
    assert.deepEqual(groupPolicies.rows, [{ group_id: 'developers', policy_id: 'dev-allow' }]);

    const versions = await db.query<{ policy_id: string; version_number: number }>(
      'SELECT policy_id, version_number FROM iam_policy_versions',
    );
    assert.deepEqual(versions.rows, [{ policy_id: 'dev-allow', version_number: 1 }]);

    // Snapshot loader evaluates the migrated group policy cleanly
    const snapshots = createPostgresIdentitySnapshotStore(pgliteConnection(db));
    const snapshot = await snapshots.loadSnapshot('human:alice');
    assert.ok(snapshot);
    assert.deepEqual(snapshot.principal.groupIds, ['developers']);
    assert.equal(
      evaluateAttachments({
        ...snapshot,
        action: 'llm:InvokeModel',
        resource: 'model:chat',
      }).effect,
      'Allow',
    );

    // P1 #5 regression: migration 020 retired legacy iam_principal_roles and legacy non-assumable iam_roles
    // so removing the user from the migrated group immediately revokes permissions with zero ghost access.
    const remainingLegacyBindings = await db.query('SELECT * FROM iam_principal_roles');
    assert.equal(remainingLegacyBindings.rows.length, 0);
    const remainingLegacyRoles = await db.query(
      'SELECT * FROM iam_roles WHERE trust_policy IS NULL',
    );
    assert.equal(remainingLegacyRoles.rows.length, 0);

    await db.exec("DELETE FROM iam_group_members WHERE principal_id = 'human:alice'");
    const afterRemoval = await snapshots.loadSnapshot('human:alice');
    assert.ok(afterRemoval);
    assert.deepEqual(afterRemoval.principal.groupIds, []);
    assert.equal(
      evaluateAttachments({
        ...afterRemoval,
        action: 'llm:InvokeModel',
        resource: 'model:chat',
      }).effect,
      'Deny',
    );

    // Even if a rogue iam_principal_roles row targets an assumable role (trust_policy IS NOT NULL),
    // SNAPSHOT_SQL_V2 must never grant permanent access without role assumption.
    await db.exec(`
      INSERT INTO iam_roles (role_id, description, trust_policy, max_session_seconds)
      VALUES ('assumable-ops', 'Assumable', '{"Version":"2026-12-17","Statement":[{"Effect":"Allow","Principal":{"IAM":"arn:iamrouter::user/human:alice"},"Action":"iam:AssumeRole"}]}'::jsonb, 3600);
      INSERT INTO iam_role_policies VALUES ('assumable-ops', 'dev-allow');
      INSERT INTO iam_principal_roles VALUES ('human:alice', 'assumable-ops');
    `);
    const withAssumableRole = await snapshots.loadSnapshot('human:alice');
    assert.ok(withAssumableRole);
    assert.deepEqual(withAssumableRole.principal.roleIds, []);
    assert.equal(
      evaluateAttachments({
        ...withAssumableRole,
        action: 'llm:InvokeModel',
        resource: 'model:chat',
      }).effect,
      'Deny',
    );
  } finally {
    await db.close();
  }
});

test('bootstrapFirstOwner attaches AdministratorAccess atomically and enables immediate admin access', async () => {
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    const conn = pgliteConnection(db);
    const pw = await hashManagementPassword('synthetic-owner-password-1234');
    const result = await bootstrapFirstOwner(conn, 'owner.one', pw, 'req-bootstrap-1');
    assert.deepEqual(result, { status: 'enrolled', principalId: 'human:owner.one' });

    const snapshots = createPostgresIdentitySnapshotStore(conn);
    const snapshot = await snapshots.loadSnapshot('human:owner.one');
    assert.ok(snapshot);
    assert.equal(snapshot.principal.active, true);
    assert.ok(snapshot.principal.directPolicyIds.includes('AdministratorAccess'));
    assert.ok(snapshot.principal.groupIds?.includes('admins'));

    for (const [action, resource] of [
      ['iam:Write', 'arn:iamrouter::iam/settings'],
      ['iam:Read', 'arn:iamrouter::iam/settings'],
      ['route:Invoke', 'arn:iamrouter::route/auto'],
      ['iam:Manage', 'principal:service:ci'],
    ] as const) {
      assert.equal(
        evaluateAttachments({
          ...snapshot,
          action,
          resource,
        }).effect,
        'Allow',
      );
    }

    // Managed policies are seeded
    const managed = await db.query<{ policy_id: string; kind: string }>(
      "SELECT policy_id, kind FROM iam_policies WHERE kind = 'managed' ORDER BY policy_id",
    );
    assert.deepEqual(managed.rows, [
      { policy_id: 'AdministratorAccess', kind: 'managed' },
      { policy_id: 'ModelInvokeAll', kind: 'managed' },
      { policy_id: 'ProviderKeyManager', kind: 'managed' },
      { policy_id: 'ReadOnlyAudit', kind: 'managed' },
      { policy_id: 'RoutingOperator', kind: 'managed' },
      { policy_id: 'SelfService', kind: 'managed' },
      { policy_id: 'UsageAnalyticsViewer', kind: 'managed' },
    ]);
  } finally {
    await db.close();
  }
});
