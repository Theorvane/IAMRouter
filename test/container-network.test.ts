import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('container CI covers host and explicit bridge networking', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  for (const value of [
    'network: [host, bridge]',
    'fail-fast: false',
    'CONTAINER_NETWORK_MODE:',
    'job.services.postgres.id',
    '.NetworkSettings.Networks',
    'IAMROUTER_HOST=0.0.0.0',
    '127.0.0.1:18080:18080',
    'PGHOST',
  ])
    assert.ok(text.includes(value), value);
});

test('container CI checks persisted catalog and migration history across restart', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  for (const value of [
    'INSERT INTO catalog_models',
    'restart-probe',
    'schema_migrations ORDER BY version',
    'migration_history_before',
    'migration_history_after',
    'docker start iamrouter-smoke',
    'for phase in initial restarted',
    'persisted_model',
  ])
    assert.ok(text.includes(value), value);
});

test('container CI restores a cold disposable PostgreSQL archive before reopening', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  for (const value of [
    'for phase in initial restarted restored',
    'if [[ "$phase" == restored ]]',
    'pg_dump -U postgres --format=custom --no-owner --no-privileges postgres',
    '{{.State.Running}}',
    'test -s "$fixture/recovery.dump"',
    'chmod 600 "$fixture/recovery.dump"',
    'DELETE FROM catalog_models WHERE alias =',
    'test -z "$deleted_model"',
    'pg_restore -U postgres --exit-on-error --clean --if-exists --no-owner --no-privileges -d postgres',
    'docker exec -i "$POSTGRES_CONTAINER"',
    'test "$restored_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$restored_history"',
    'test "$phase" != initial',
    'checkLimit: async () => false',
    'No provider credentials in smoke test',
  ])
    assert.ok(text.includes(value), value);
  const start = text.indexOf('if [[ "$phase" == restored ]]');
  const dump = text.indexOf('pg_dump -U postgres', start);
  const remove = text.indexOf('DELETE FROM catalog_models', dump);
  const absent = text.indexOf('test -z "$deleted_model"', remove);
  const restore = text.indexOf('pg_restore -U postgres', absent);
  const data = text.indexOf('test "$restored_model"', restore);
  const history = text.indexOf('test "$migration_history_before" = "$restored_history"', data);
  const reopen = text.indexOf('docker start iamrouter-smoke', history);
  assert.ok(start < dump && dump < remove && remove < absent && absent < restore);
  assert.ok(restore < data && data < history && history < reopen);
  assert.ok(text.indexOf('test "$status" = 401', reopen) > reopen);
  assert.ok(text.indexOf('docker stop --time 40 iamrouter-smoke', reopen) > reopen);
});

test('container CI verifies database server restart before gateway startup', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  const tokens = [
    'for phase in initial restarted restored database_restarted',
    'if [[ "$phase" == database_restarted ]]',
    `test "$(docker inspect --format '{{.State.Running}}' iamrouter-smoke)" = false`,
    'docker stop --time 40 "$POSTGRES_CONTAINER"',
    `test "$(docker inspect --format '{{.State.ExitCode}}' "$POSTGRES_CONTAINER")" = 0`,
    'docker start "$POSTGRES_CONTAINER"',
    'for attempt in $(seq 1 60); do',
    'pg_isready -U postgres',
    'test "$database_ready" = true',
    'test "$restarted_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$restarted_history"',
    'docker start iamrouter-smoke',
    'test "$status" = 401',
    'test "$persisted_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$migration_history_after"',
    'docker stop --time 40 iamrouter-smoke',
  ];
  let cursor = -1;
  for (const token of tokens) {
    const next = text.indexOf(token, cursor + 1);
    assert.ok(next > cursor, `missing or out of order: ${token}`);
    cursor = next;
  }
  assert.ok(text.includes('checkLimit: async () => false'));
  assert.ok(text.includes('No provider credentials in smoke test'));
});

test('container CI replaces the stopped gateway without losing database state', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  const tokens = [
    'for phase in initial restarted restored database_restarted recreated',
    'if [[ "$phase" == recreated ]]',
    `test "$(docker inspect --format '{{.State.Running}}' iamrouter-smoke)" = false`,
    `old_gateway_id=$(docker inspect --format '{{.Id}}' iamrouter-smoke)`,
    'test -n "$old_gateway_id"',
    'docker rm iamrouter-smoke',
    'test "$replacement_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$replacement_history"',
    'launch_gateway',
    `new_gateway_id=$(docker inspect --format '{{.Id}}' iamrouter-smoke)`,
    'test -n "$new_gateway_id"',
    'test "$old_gateway_id" != "$new_gateway_id"',
    'elif test "$phase" != initial; then',
    'docker start iamrouter-smoke',
    'test "$status" = 401',
    'test "$persisted_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$migration_history_after"',
    'docker stop --time 40 iamrouter-smoke',
  ];
  let cursor = -1;
  for (const token of tokens) {
    const next = text.indexOf(token, cursor + 1);
    assert.ok(next > cursor, `missing or out of order: ${token}`);
    cursor = next;
  }
  const launch = text.slice(
    text.indexOf('launch_gateway() {'),
    text.indexOf('for attempt in $(seq 1 60); do'),
  );
  for (const token of [
    '--read-only --cap-drop ALL',
    '--security-opt no-new-privileges',
    'readonly',
    'IAMROUTER_BOOTSTRAP_MODULE',
    'PGHOST',
  ])
    assert.ok(launch.includes(token), token);
  assert.equal((text.match(/docker run -d --name iamrouter-smoke/g) ?? []).length, 1);
});

test('container CI reconstructs lost public schema before gateway startup', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  const tokens = [
    'if [[ "$phase" == schema_restored ]]',
    `test "$(docker inspect --format '{{.State.Running}}' iamrouter-smoke)" = false`,
    'pg_dump -U postgres --format=custom --no-owner --no-privileges postgres',
    'test -s "$fixture/schema-recovery.dump"',
    'chmod 600 "$fixture/schema-recovery.dump"',
    'DROP SCHEMA public CASCADE',
    "SELECT to_regclass('public.catalog_models') IS NULL AND to_regclass('public.schema_migrations') IS NULL",
    'test "$schema_absent" = t',
    'psql -U postgres -v ON_ERROR_STOP=1 -c \\',
    'CREATE SCHEMA public',
    'pg_restore -U postgres --exit-on-error --clean --if-exists --no-owner --no-privileges -d postgres < "$fixture/schema-recovery.dump"',
    'test "$schema_restored_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$schema_restored_history"',
    'if [[ "$phase" == recreated ]]',
    'elif test "$phase" != initial; then',
    'docker start iamrouter-smoke',
    'test "$status" = 401',
    'test "$persisted_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$migration_history_after"',
    'docker stop --time 40 iamrouter-smoke',
  ];
  assert.ok(text.includes('database_restarted recreated schema_restored database_restored; do'));
  let cursor = -1;
  for (const token of tokens) {
    const next = text.indexOf(token, cursor + 1);
    assert.ok(next > cursor, `missing or out of order: ${token}`);
    cursor = next;
  }
});

test('container CI restores into a recreated database before gateway startup', async () => {
  const text = await readFile(
    new URL('../.github/workflows/container.yml', import.meta.url),
    'utf8',
  );
  assert.ok(text.includes('schema_restored database_restored; do'));
  const tokens = [
    'if [[ "$phase" == database_restored ]]',
    `test "$(docker inspect --format '{{.State.Running}}' iamrouter-smoke)" = false`,
    'pg_dump -U postgres --format=custom --no-owner --no-privileges postgres',
    'test -s "$fixture/database-recovery.dump"',
    'chmod 600 "$fixture/database-recovery.dump"',
    'psql -U postgres -d template1 -v ON_ERROR_STOP=1',
    'DROP DATABASE postgres',
    "SELECT count(*) FROM pg_database WHERE datname = 'postgres'",
    'test "$database_absent" = 0',
    'CREATE DATABASE postgres TEMPLATE template0',
    "SELECT to_regclass('public.catalog_models') IS NULL AND to_regclass('public.schema_migrations') IS NULL",
    'test "$database_tables_absent" = t',
    'pg_restore -U postgres --exit-on-error --clean --if-exists --no-owner --no-privileges -d postgres < "$fixture/database-recovery.dump"',
    'test "$database_restored_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$database_restored_history"',
    'if [[ "$phase" == recreated ]]',
    'docker start iamrouter-smoke',
    'test "$status" = 401',
    'test "$persisted_model" = "restart-probe|f"',
    'test "$migration_history_before" = "$migration_history_after"',
    'docker stop --time 40 iamrouter-smoke',
  ];
  let cursor = -1;
  for (const token of tokens) {
    const next = text.indexOf(token, cursor + 1);
    assert.ok(next > cursor, `missing or out of order: ${token}`);
    cursor = next;
  }
});
