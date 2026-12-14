import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { offlineDockerControl } from '../src/gateway/offline-docker-control.ts';
import { migrationBundleDigest } from '../src/gateway/offline-private-launch.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const exec = promisify(execFile);
const baseImage = process.env.OPENGRANTER_SYNTHETIC_DOCKER_BASE;
const pgImage = process.env.OPENGRANTER_SYNTHETIC_PG_IMAGE;
const owned = process.env.OPENGRANTER_SYNTHETIC_OWNED_CHAT === '1';
const inner = process.env.OPENGRANTER_SYNTHETIC_INNER === '1';

test('fresh least-privilege Docker/PostgreSQL fencing and019 rollback', {
  skip: !baseImage || !pgImage,
  timeout: 180_000,
}, async () => {
  assert.match(baseImage ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.match(pgImage ?? '', /^sha256:[a-f0-9]{64}$/);
  if (!inner) {
    const ctx = await mkdtemp(join(tmpdir(), 'og1150-context-'));
    const prefix = `og1150-${randomBytes(6).toString('hex')}`;
    let image: string | undefined;
    const docker = async (args: string[]) => {
      try {
        return (
          await exec('docker', args, { timeout: 170_000, maxBuffer: 2 * 1024 * 1024 })
        ).stdout.trim();
      } catch (error) {
        if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string')
          process.stdout.write(error.stdout);
        throw new Error('Synthetic Docker command failed');
      }
    };
    try {
      for (const path of ['src', 'scripts', 'migrations', 'test'])
        await cp(path, join(ctx, path), { recursive: true });
      await cp('package.json', join(ctx, 'package.json'));
      await cp('package-lock.json', join(ctx, 'package-lock.json'));
      await chmod(ctx, 0o755);
      await writeFile(
        join(ctx, 'fixture.ts'),
        "import {createBuiltinManagementPortsFromEnv} from './src/gateway/builtin-management-bootstrap-config.ts'; export function createBuiltinManagementPorts(){const p=createBuiltinManagementPortsFromEnv(process.env);return {...p,openConnection:()=>{const c=p.openConnection();return {...c,close:async()=>{await new Promise(r=>setTimeout(r,800));await c.close()}}}};}\n",
      );
      if (owned)
        await writeFile(
          join(ctx, 'fixture.ts'),
          `export function createOwnedGatewayPorts(openConnection){return {openConnection,loadRuntimeApproval:async()=>undefined,readHealth:()=>{throw new Error()},bindingKey:{id:"synthetic",key:Buffer.alloc(32,42)},resolveSecret:async()=>undefined,resolveEvidence:async()=>undefined};}`,
        );
      // Ephemeral synthetic TLS material never enters Git or a production trust store.
      await exec('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(ctx, 'synthetic.key'),
        '-out',
        join(ctx, 'synthetic.crt'),
        '-days',
        '1',
        '-subj',
        '/CN=management.synthetic.test',
        '-addext',
        'subjectAltName=DNS:management.synthetic.test',
      ]);
      const membership: Record<string, string> = {};
      const inventory = async (directory: string, relative = '') => {
        for (const item of await readdir(directory, { withFileTypes: true })) {
          const path = relative ? `${relative}/${item.name}` : item.name;
          if (item.isDirectory()) await inventory(join(directory, item.name), path);
          else if (item.isFile())
            membership[path] = createHash('sha256')
              .update(await readFile(join(directory, item.name)))
              .digest('hex');
          else throw new Error('Unexpected synthetic source member');
        }
      };
      await inventory(ctx);
      await writeFile(join(ctx, 'rehearsal-membership.json'), JSON.stringify(membership));
      // Assemble only from the already-local immutable base; never ask a registry to resolve FROM.
      await docker(['image', 'inspect', baseImage ?? '']);
      await docker([
        'create',
        '--name',
        `${prefix}-assembly`,
        '--network=none',
        '--user',
        '0:0',
        '--entrypoint',
        'node',
        baseImage ?? '',
        '-e',
        "for(const p of ['src','scripts','migrations','test'])require('fs').rmSync('/app/'+p,{recursive:true,force:true})",
      ]);
      await docker(['start', '--attach', `${prefix}-assembly`]);
      await docker(['cp', `${ctx}/.`, `${prefix}-assembly:/app/`]);
      image = await docker(['commit', '--change', 'USER node', `${prefix}-assembly`]);
      await docker(['rm', `${prefix}-assembly`]);
      await docker(['network', 'create', '--internal', `${prefix}-net`]);
      await docker(['volume', 'create', `${prefix}-state`]);
      const report = process.env.OPENGRANTER_SYNTHETIC_REPORT;
      if (report) await mkdir(report, { recursive: true, mode: 0o700 });
      const result = await docker([
        'run',
        '--rm',
        '--name',
        `${prefix}-controller`,
        '--user',
        '0:0',
        '--network',
        `${prefix}-net`,
        '--mount',
        'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
        '--mount',
        `type=volume,src=${prefix}-state,dst=/control`,
        ...(report ? ['--mount', `type=bind,src=${report},dst=/evidence`] : []),
        '--env',
        'OPENGRANTER_SYNTHETIC_INNER=1',
        '--env',
        `OPENGRANTER_SYNTHETIC_DOCKER_BASE=${image}`,
        '--env',
        `OPENGRANTER_SYNTHETIC_PG_IMAGE=${pgImage}`,
        '--env',
        `OPENGRANTER_SYNTHETIC_OWNED_CHAT=${owned ? 1 : 0}`,
        '--env',
        `OPENGRANTER_SYNTHETIC_PREFIX=${prefix}`,
        '--env',
        `OPENGRANTER_SYNTHETIC_REPORT=${report ? '/evidence' : ''}`,
        '--entrypoint',
        'node',
        image,
        '--experimental-strip-types',
        '--test',
        'test/offline-supervision-native.test.ts',
      ]);
      assert.match(result, /# fail 0/);
      process.stdout.write(result);
      if (report)
        await docker(['image', 'save', '--output', join(report, 'synthetic-runtime.tar'), image]);
    } finally {
      await docker(['rm', '--force', `${prefix}-assembly`]).catch(() => {});
      await docker(['rm', '--force', `${prefix}-controller`]).catch(() => {});
      await docker(['network', 'rm', `${prefix}-net`]).catch(() => {});
      await docker(['volume', 'rm', `${prefix}-state`]).catch(() => {});
      if (image) await docker(['image', 'rm', image]).catch(() => {});
      await rm(ctx, { recursive: true, force: true });
    }
    return;
  }
  const prefix = process.env.OPENGRANTER_SYNTHETIC_PREFIX ?? '';
  assert.match(prefix, /^og1150-[a-f0-9]{12}$/);
  const network = `${prefix}-net`;
  const docker = offlineDockerControl('/var/run/docker.sock');
  const evidence: Record<string, unknown> = { image: baseImage, pgImage, network };
  const processes: ReturnType<typeof spawn>[] = [];
  const identities = new Set<string>();
  const password = randomBytes(24).toString('hex');
  let databaseId: string | undefined;
  let admin: pg.Client | undefined;
  const until = async (predicate: () => Promise<boolean>) => {
    for (let i = 0; i < 120; i++) {
      if (await predicate()) return;
      await new Promise<void>((done) => setTimeout(done, 100));
    }
    throw new Error('Synthetic observation timed out');
  };
  const launch = (operation: string) => {
    const child = spawn(
      process.execPath,
      [
        '--experimental-strip-types',
        'scripts/supervise-offline-management.ts',
        operation,
        '/control/supervisor.json',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    processes.push(child);
    let diagnostic = '';
    child.stderr.on('data', (chunk) => {
      diagnostic += String(chunk);
    });
    const done = new Promise<number | null>((resolve) => child.once('exit', resolve));
    return { child, done, diagnostic: () => diagnostic };
  };
  const journal = async () => JSON.parse(await readFile('/control/state/operation.json', 'utf8'));
  const remember = async () => {
    const state = await journal();
    identities.add(state.identity);
    return state;
  };
  const ready = async () => {
    try {
      return (
        (await fetch('http://127.0.0.1:18080/readyz', { signal: AbortSignal.timeout(300) }))
          .status === 200
      );
    } catch {
      return false;
    }
  };
  try {
    const membershipBytes = await readFile('/app/rehearsal-membership.json');
    const membership = JSON.parse(membershipBytes.toString()) as Record<string, string>;
    for (const [path, digest] of Object.entries(membership))
      assert.equal(
        createHash('sha256')
          .update(await readFile(join('/app', path)))
          .digest('hex'),
        digest,
      );
    evidence.sourceMembershipSha256 = createHash('sha256').update(membershipBytes).digest('hex');
    evidence.verifiedSourceFiles = Object.keys(membership).length;
    evidence.node = process.version;
    const packageLock = JSON.parse(await readFile('/app/package-lock.json', 'utf8'));
    for (const name of ['pg', 'zod']) {
      const installed = JSON.parse(
        await readFile(`/app/node_modules/${name}/package.json`, 'utf8'),
      );
      assert.equal(installed.version, packageLock.packages[`node_modules/${name}`].version);
      evidence[`${name}Version`] = installed.version;
    }
    await exec('chmod', ['700', '/control']);
    await mkdir('/control/state', { mode: 0o700 });
    const created = (await docker('POST', `/containers/create?name=${prefix}-db`, {
      Image: pgImage,
      Env: [
        'POSTGRES_USER=fixture_admin',
        `POSTGRES_PASSWORD=${password}`,
        'POSTGRES_DB=synthetic',
      ],
      HostConfig: { NetworkMode: network },
      NetworkingConfig: { EndpointsConfig: { [network]: { Aliases: ['fixture-db'] } } },
    })) as { Id: string };
    databaseId = created.Id;
    await docker('POST', `/containers/${databaseId}/start`);
    const dbConfig = {
      host: 'fixture-db',
      port: 5432,
      database: 'synthetic',
      user: 'fixture_admin',
      password,
      connectionTimeoutMillis: 1000,
    };
    await until(async () => {
      const c = new pg.Client(dbConfig);
      try {
        await c.connect();
        return true;
      } catch {
        return false;
      } finally {
        await c.end();
      }
    });
    admin = new pg.Client(dbConfig);
    await admin.connect();
    const db = admin;
    await db.query(
      "REVOKE CREATE ON SCHEMA public FROM PUBLIC; CREATE ROLE fixture_migrator NOLOGIN; CREATE ROLE fixture_runtime NOLOGIN; CREATE ROLE fixture_operator LOGIN PASSWORD 'synthetic-operator-only'; GRANT USAGE, CREATE ON SCHEMA public TO fixture_migrator; GRANT USAGE ON SCHEMA public TO fixture_runtime; SET ROLE fixture_migrator",
    );
    const sources = await loadPostgresMigrationSources();
    await applyPostgresMigrations(
      {
        transaction: async (callback) => {
          await db.query('BEGIN');
          try {
            const result = await callback({
              exec: (sql) => db.query(sql),
              query: (sql, params) => db.query(sql, [...params]),
            });
            await db.query('COMMIT');
            return result;
          } catch (error) {
            await db.query('ROLLBACK');
            throw error;
          }
        },
      },
      sources,
      () => 1,
    );
    await db.query('RESET ROLE');
    const columns = [
      ['owned_configuration_revisions', 'revision_id'],
      ['owned_configuration_publication', 'singleton'],
      ['owned_configuration_audit', 'event_id'],
      ['reservation_principals', 'blocked'],
      ['routing_reservations', 'window_start_ms'],
      ['routing_reservation_attempts', 'handed_off'],
      ['protected_import_namespaces', 'namespace'],
      ['protected_import_snapshots', 'import_id'],
      ['protected_import_rows', 'effective_enabled'],
      ['protected_import_audit', 'audit_id'],
    ];
    for (const [table, column] of columns)
      await db.query(`GRANT SELECT(${column}) ON ${table} TO fixture_runtime`);
    await db.query(
      'GRANT SELECT(account_name,principal_id,password_record,revision,enabled) ON management_credentials TO fixture_runtime; GRANT SELECT(event_id) ON management_auth_audit TO fixture_runtime',
    );
    await db.query(
      "GRANT SELECT(version,checksum) ON schema_migrations TO fixture_runtime; INSERT INTO management_auth_audit(request_id,operation,outcome,evidence_correlation) VALUES ('synthetic-before','session','denied',jsonb_build_object('kind','synthetic-envelope-sha256-v1','envelopeSha256',repeat('a',64),'bindingSha256',repeat('b',64),'signerSha256',repeat('c',64)))",
    );
    if (owned) await db.query('GRANT EXECUTE ON FUNCTION pg_control_system() TO fixture_runtime');
    const snapshot = async () => ({
      history: (await db.query('SELECT * FROM schema_migrations ORDER BY version')).rows,
      audit: (await db.query('SELECT * FROM management_auth_audit ORDER BY event_id')).rows,
    });
    const before = await snapshot();
    assert.equal(before.history.length, 19);
    const target = (
      await db.query(
        'SELECT system_identifier::text AS system, (SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid FROM pg_control_system()',
      )
    ).rows[0];
    const release = {
      imageId: baseImage,
      bundleDigest: migrationBundleDigest(sources),
      factoryModule: '/app/fixture.ts',
      ...(owned
        ? {
            kind: 'owned-chat',
            feature: 'enabled',
            factorySha256: createHash('sha256')
              .update(await readFile('/app/fixture.ts'))
              .digest('hex'),
          }
        : {}),
    };
    evidence.bundleDigest = release.bundleDigest;
    // Only fixture setup knows this newly created database has never hosted a workload.
    // The executor itself must never auto-initialize missing/lost state.
    await writeFile(
      '/control/state/operation.json',
      JSON.stringify({
        version: 1,
        identity: randomBytes(16).toString('hex'),
        operation: 'deploy',
        supervisorPid: process.pid,
        phase: 'idle',
        binding: { systemIdentifier: target.system, databaseOid: target.oid },
      }),
      { mode: 0o600 },
    );
    const config = {
      version: 1,
      managementOrigin: 'https://management.synthetic.test:43443',
      stateDirectory: '/control/state',
      dockerSocketPath: '/var/run/docker.sock',
      database: {
        host: 'fixture-db',
        port: 5432,
        workloadHost: 'fixture-db',
        workloadPort: 5432,
        database: 'synthetic',
        user: 'fixture_admin',
        password,
        systemIdentifier: target.system,
        databaseOid: target.oid,
      },
      network,
      runtimeRole: 'fixture_runtime',
      migrationRole: 'fixture_migrator',
      ingressPort: 18080,
      containerPort: 8080,
      deploy: release,
      rollback: owned ? { ...release, feature: 'disabled' } : release,
    };
    await writeFile('/control/supervisor.json', JSON.stringify(config), { mode: 0o600 });
    if (owned) {
      for (const field of ['factorySha256', 'bundleDigest']) {
        await writeFile(
          '/control/supervisor.json',
          JSON.stringify({ ...config, deploy: { ...release, [field]: '0'.repeat(64) } }),
          { mode: 0o600 },
        );
        assert.equal(await launch('deploy').done, 1);
        assert.equal(await ready(), false);
        assert.equal((await journal()).phase, 'idle');
      }
      await writeFile('/control/supervisor.json', JSON.stringify(config), { mode: 0o600 });
      evidence.wrongFactoryAndBundleDenied = true;
    }
    const first = launch('deploy');
    let lastLog = '';
    const logWatch = setInterval(() => {
      void (async () => {
        try {
          const state = await journal();
          const matches = (await docker(
            'GET',
            `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ label: [`org.opengranter.operation=${state.identity}`] }))}`,
          )) as { Id: string }[];
          if (!matches[0]) return;
          const log = await new Promise<string>((resolve) => {
            const call = request(
              {
                socketPath: '/var/run/docker.sock',
                path: `/containers/${matches[0]?.Id}/logs?stdout=true&stderr=true&tail=50`,
              },
              (response) => {
                let data = '';
                response.on('data', (chunk) => {
                  data += String(chunk);
                });
                response.on('end', () => resolve(data));
              },
            );
            call.on('error', () => resolve(''));
            call.end();
          });
          if (log) lastLog = log;
        } catch {
          /* Workload may already have been fenced. */
        }
      })();
    }, 25);
    try {
      await until(ready);
    } catch {
      assert.fail(first.diagnostic() + lastLog);
    } finally {
      clearInterval(logWatch);
    }
    const firstState = await remember();
    const admitted = (await docker('GET', `/containers/ogop-${firstState.identity}/json`)) as {
      Config: { Env: string[]; Cmd: string[] };
      HostConfig: { PortBindings: unknown; Binds: unknown; RestartPolicy: { Name: string } };
    };
    if (!owned)
      assert.deepEqual(
        admitted.Config.Env.filter((value) => value.startsWith('OPENGRANTER_MANAGEMENT_ORIGIN=')),
        [`OPENGRANTER_MANAGEMENT_ORIGIN=${config.managementOrigin}`],
      );
    if (owned) {
      assert.equal(admitted.Config.Cmd.at(-1), 'scripts/start-offline-owned-chat.ts');
      assert.deepEqual(admitted.HostConfig.PortBindings ?? {}, {});
      assert.equal(admitted.HostConfig.Binds, null);
      assert.equal(admitted.HostConfig.RestartPolicy.Name, 'no');
      assert.equal(firstState.binding.workloadKind, 'owned-chat');
      assert.equal(firstState.binding.feature, 'enabled');
      const missingAudit = await fetch('http://127.0.0.1:18080/v1/models');
      assert.equal(missingAudit.status, 503);
      await missingAudit.arrayBuffer();
      evidence.mandatoryAuditFailureDenied = true;
      await db.query(
        'GRANT INSERT(occurred_at_ms,kind,request_id,principal_id,credential_id,policy_versions,details), SELECT(event_id) ON gateway_audit_events TO fixture_runtime',
      );
      const response = await fetch('http://127.0.0.1:18080/v1/models');
      assert.equal(response.status, 401);
      await response.arrayBuffer();
      const chat = await fetch('http://127.0.0.1:18080/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'synthetic',
          messages: [{ role: 'user', content: 'synthetic' }],
        }),
      });
      assert.equal(chat.status, 401);
      await chat.arrayBuffer();
      evidence.ownedHttpStartup = true;
      evidence.unauthenticatedAdmissionDenied = true;
      const role = `ogop_${firstState.identity}`;
      const credential = admitted.Config.Env.find((e) => e.startsWith('PGPASSWORD='))?.slice(11);
      const runtime = new pg.Client({ ...dbConfig, user: role, password: credential });
      await runtime.connect();
      try {
        for (const sql of [
          'CREATE TABLE bypass(id int)',
          'UPDATE schema_migrations SET checksum=checksum',
          'DELETE FROM management_auth_audit',
          'CREATE ROLE bypass LOGIN',
          'SET ROLE fixture_migrator',
        ])
          await assert.rejects(
            runtime.query(sql),
            (e: unknown) => e instanceof Error && 'code' in e && e.code === '42501',
          );
      } finally {
        await runtime.end();
      }
      evidence.runtimePrivilegeDenials = true;
    } else {
      const tls = createHttpsServer(
        {
          key: await readFile('/app/synthetic.key'),
          cert: await readFile('/app/synthetic.crt'),
        },
        (incoming, outgoing) => {
          const upstream = request(
            {
              hostname: '127.0.0.1',
              port: config.ingressPort,
              path: incoming.url,
              method: incoming.method,
              headers: incoming.headers,
            },
            (response) => {
              outgoing.writeHead(response.statusCode ?? 502, response.headers);
              response.pipe(outgoing);
            },
          );
          upstream.on('error', () => outgoing.destroy());
          incoming.pipe(upstream);
        },
      );
      await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
      try {
        const address = tls.address();
        assert.ok(address && typeof address === 'object');
        const ca = await readFile('/app/synthetic.crt');
        const wire = (host: string) =>
          new Promise<number>((resolve, reject) => {
            const call = httpsRequest(
              {
                hostname: '127.0.0.1',
                port: address.port,
                servername: 'management.synthetic.test',
                // Trust only this test's ephemeral certificate.
                ca,
                path: '/management/auth/bootstrap',
                headers: {
                  host,
                  accept: 'application/json',
                  'sec-fetch-site': 'same-origin',
                  'sec-fetch-mode': 'same-origin',
                  'sec-fetch-dest': 'empty',
                  'x-opengranter-management': '1',
                },
              },
              (response) => {
                response.resume();
                response.on('end', () => resolve(response.statusCode ?? 0));
              },
            );
            call.on('error', reject);
            call.end();
          });
        assert.equal(await wire(new URL(config.managementOrigin).host), 200);
        assert.equal(await wire('wrong.synthetic.test:43443'), 403);
        evidence.managementOrigin = config.managementOrigin;
        evidence.syntheticHttpsRequest = true;
        evidence.wrongHostDenied = true;
      } finally {
        tls.closeAllConnections();
        await new Promise<void>((resolve) => tls.close(() => resolve()));
      }
    }
    const oldRole = `ogop_${firstState.identity}`;
    assert.equal(await launch('migrate').done, 1);
    assert.ok(
      (
        await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename=$1', [
          oldRole,
        ])
      ).rows[0].n > 0,
    );
    const lock = await db.query(
      "SELECT pid FROM pg_locks WHERE locktype='advisory' AND classid=1150 AND objid=1 AND objsubid=2 AND granted",
    );
    assert.equal(lock.rowCount, 1);
    // Hold the exact old role row so database fencing cannot finish before the
    // replacement contender is observed. This is disposable fixture authority.
    const fenceBlocker = owned ? new pg.Client(dbConfig) : undefined;
    if (fenceBlocker) {
      await fenceBlocker.connect();
      await fenceBlocker.query('BEGIN');
      await fenceBlocker.query('SELECT oid FROM pg_authid WHERE rolname=$1 FOR UPDATE', [oldRole]);
    }
    const lostAt = Date.now();
    await db.query('SELECT pg_terminate_backend($1)', [lock.rows[0].pid]);
    assert.equal(
      await launch('rollback').done,
      1,
      'replacement raced the delayed actual shutdown and must deny',
    );
    evidence.replacementRaceDenied = true;
    if (fenceBlocker) {
      await fenceBlocker.query('ROLLBACK');
      await fenceBlocker.end();
    }
    await until(async () => !(await ready()));
    evidence.withdrawalObservedMs = Date.now() - lostAt;
    assert.equal(await first.done, 1, first.diagnostic());
    assert.equal(
      (
        await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename=$1', [
          oldRole,
        ])
      ).rows[0].n,
      0,
    );
    assert.equal(
      (await db.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname=$1', [oldRole]))
        .rows[0].n,
      0,
    );
    assert.equal((await journal()).phase, 'idle');
    evidence.lockLossFenced = true;
    assert.equal(
      (
        (await docker(
          'GET',
          `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ name: [`^/ogop-${firstState.identity}$`] }))}`,
        )) as unknown[]
      ).length,
      0,
    );
    evidence.exactFences = {
      identity: firstState.identity,
      role: oldRole,
      workloadAbsent: true,
      roleAbsent: true,
      sessions: 0,
    };
    const rollback = launch('rollback');
    await until(ready);
    await remember();
    if (owned) {
      const disabled = await fetch('http://127.0.0.1:18080/v1/chat/completions', {
        method: 'POST',
      });
      assert.equal(disabled.status, 503);
      await disabled.arrayBuffer();
      evidence.explicitFeatureDisabledRollback = true;
    }
    assert.equal(rollback.child.kill('SIGTERM'), true);
    await Promise.race([
      rollback.done,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error(`Rollback stop timed out: ${rollback.diagnostic()}`)),
          10_000,
        ),
      ),
    ]);
    const migration = launch('migrate');
    assert.equal(await migration.done, 0, migration.diagnostic());
    await remember();
    assert.deepEqual(await snapshot(), before);
    evidence.historyRowsPreserved = 19;
    evidence.correlatedAuditRowsPreserved = 1;
    if (owned) {
      const audit = await db.query('SELECT kind FROM gateway_audit_events ORDER BY event_id');
      assert.ok(audit.rows.length >= 2);
      assert.ok(audit.rows.every((row) => row.kind === 'auth-denied'));
      evidence.gatewayDenialAuditRetained = audit.rows.length;
    }
    const permission = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        [
          '-e',
          "const fs=require('fs'),net=require('net');for(const p of ['/control/supervisor.json','/control/state/operation.json']){try{fs.readFileSync(p);process.exit(2)}catch(e){if(e.code!=='EACCES')throw e;console.log(p+':EACCES')}}let s=net.connect('/var/run/docker.sock');s.on('connect',()=>process.exit(3));s.on('error',e=>{if(e.code!=='EACCES')throw e;console.log('daemon:EACCES')});",
        ],
        { uid: 10001, gid: 10001 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
    });
    evidence.operatorCapabilities = permission;
    const operator = new pg.Client({
      ...dbConfig,
      user: 'fixture_operator',
      password: 'synthetic-operator-only',
    });
    await operator.connect();
    try {
      for (const sql of [
        'SELECT * FROM schema_migrations',
        'UPDATE schema_migrations SET checksum=checksum',
        'ALTER TABLE management_auth_audit ADD COLUMN bypass text',
        'SET ROLE fixture_runtime',
        'CREATE ROLE bypass LOGIN',
      ])
        await assert.rejects(
          operator.query(sql),
          (error: unknown) => error instanceof Error && 'code' in error && error.code === '42501',
        );
    } finally {
      await operator.end();
    }
    const raw = (await docker('POST', `/containers/create?name=${prefix}-raw`, {
      Image: baseImage,
      User: '10001:10001',
      Entrypoint: ['node'],
      Cmd: [
        '--experimental-strip-types',
        owned ? 'scripts/start-offline-owned-chat.ts' : 'scripts/start-private-management.ts',
      ],
      Env: [
        'PGHOST=fixture-db',
        'PGDATABASE=synthetic',
        'PGUSER=fixture_operator',
        'PGPASSWORD=synthetic-operator-only',
        `OPENGRANTER_OFFLINE_BUNDLE_SHA256=${release.bundleDigest}`,
        'OPENGRANTER_MANAGEMENT_BOOTSTRAP_MODULE=/app/fixture.ts',
      ],
      HostConfig: { NetworkMode: network, ReadonlyRootfs: true, CapDrop: ['ALL'] },
    })) as { Id: string };
    try {
      await docker('POST', `/containers/${raw.Id}/start`);
      const exited = (await docker('POST', `/containers/${raw.Id}/wait`, undefined, true)) as {
        StatusCode: number;
      };
      assert.equal(exited.StatusCode, 1);
    } finally {
      await docker('DELETE', `/containers/${raw.Id}?force=true`);
    }
    evidence.rawLaunchDenied = true;
    const blocked = launch('deploy');
    await until(ready);
    await remember();
    await db.query("ALTER ROLE fixture_admin PASSWORD 'synthetic-rotated-unavailable'");
    blocked.child.kill('SIGTERM');
    assert.equal(await blocked.done, 1);
    assert.equal((await journal()).phase, 'blocked');
    assert.equal(await launch('rollback').done, 1);
    evidence.unconfirmedCleanupBlocked = true;
    assert.deepEqual(await snapshot(), before);
    evidence.result = 'passed';
  } finally {
    for (const child of processes) if (child.exitCode === null) child.kill('SIGKILL');
    await admin?.end();
    try {
      identities.add((await journal()).identity);
    } catch {
      /* No journal yet. */
    }
    for (const identity of identities) {
      const owned = (await docker(
        'GET',
        `/containers/json?all=true&filters=${encodeURIComponent(JSON.stringify({ name: [`^/ogop-${identity}$`], label: [`org.opengranter.operation=${identity}`] }))}`,
      )) as { Id: string }[];
      for (const container of owned)
        await docker('DELETE', `/containers/${container.Id}?force=true`);
    }
    if (databaseId) await docker('DELETE', `/containers/${databaseId}?force=true&v=true`);
    if (process.env.OPENGRANTER_SYNTHETIC_REPORT)
      await writeFile('/evidence/native.json', JSON.stringify(evidence, null, 2), { mode: 0o600 });
  }
});
