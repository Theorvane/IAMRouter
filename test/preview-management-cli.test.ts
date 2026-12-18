import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import test from 'node:test';
import { parsePreviewCliOptions } from '../scripts/preview-management.ts';

const SCRIPT_PATH = 'scripts/preview-management.ts';
const EXPECTED_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; img-src 'self'";

function cleanEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PORT;
  delete env.HOST;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

async function allocateFreeLoopbackPort(): Promise<number> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const probe = createServer();
      probe.once('error', rejectPort);
      probe.listen(0, '127.0.0.1', () => {
        const address = probe.address();
        if (!address || typeof address === 'string') {
          probe.close(() => rejectPort(new Error('Failed to allocate loopback port')));
          return;
        }
        const chosen = address.port;
        probe.close((error) => (error ? rejectPort(error) : resolvePort(chosen)));
      });
    });
    if (port !== 18777) return port;
  }
  throw new Error('Could not allocate non-default loopback port');
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveStop) => {
    const killTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 3000);
    child.once('exit', () => {
      clearTimeout(killTimer);
      resolveStop();
    });
    child.kill('SIGTERM');
  });
}

async function startCliPreview(
  args: readonly string[],
  envOverrides: Record<string, string | undefined>,
): Promise<{ child: ChildProcess; url: string; stdout: string }> {
  const child = spawn(process.execPath, ['--experimental-strip-types', SCRIPT_PATH, ...args], {
    cwd: process.cwd(),
    env: cleanEnv(envOverrides),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  try {
    const url = await new Promise<string>((resolveUrl, rejectUrl) => {
      const timeout = setTimeout(() => {
        rejectUrl(
          new Error(`Preview CLI timed out before ready. stdout=${stdout} stderr=${stderr}`),
        );
      }, 15000);
      const cleanup = () => {
        clearTimeout(timeout);
        child.stdout.off('data', onStdout);
        child.stderr.off('data', onStderr);
        child.off('exit', onExit);
        child.off('error', onError);
      };
      const onStdout = (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        const match = stdout.match(/Read-only synthetic management preview:\s+(http:\/\/\S+)/u);
        if (match?.[1]) {
          cleanup();
          resolveUrl(match[1]);
        }
      };
      const onStderr = (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        rejectUrl(
          new Error(
            `Preview CLI exited early (code=${code}, signal=${signal}). stdout=${stdout} stderr=${stderr}`,
          ),
        );
      };
      const onError = (error: Error) => {
        cleanup();
        rejectUrl(error);
      };
      child.stdout.on('data', onStdout);
      child.stderr.on('data', onStderr);
      child.once('exit', onExit);
      child.once('error', onError);
    });
    return { child, url, stdout };
  } catch (error) {
    await stopChild(child);
    throw error;
  }
}

async function runCliExpectFailure(
  args: readonly string[],
  envOverrides: Record<string, string | undefined>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--experimental-strip-types', SCRIPT_PATH, ...args], {
    cwd: process.cwd(),
    env: cleanEnv(envOverrides),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });
  try {
    const code = await new Promise<number | null>((resolveExit, rejectExit) => {
      const timeout = setTimeout(() => {
        rejectExit(
          new Error(`Expected CLI failure exit, timed out. stdout=${stdout} stderr=${stderr}`),
        );
      }, 15000);
      child.once('error', (error) => {
        clearTimeout(timeout);
        rejectExit(error);
      });
      child.once('exit', (exitCode) => {
        clearTimeout(timeout);
        resolveExit(exitCode);
      });
    });
    return { code, stdout, stderr };
  } finally {
    await stopChild(child);
  }
}

test('parsePreviewCliOptions enforces defaults, precedence, canonical ports, and loopback hosts', () => {
  assert.deepEqual(parsePreviewCliOptions([], {}), { host: '127.0.0.1', port: 18777 });
  assert.deepEqual(parsePreviewCliOptions([], { PORT: '41088', HOST: '127.0.0.1' }), {
    host: '127.0.0.1',
    port: 41088,
  });
  assert.deepEqual(parsePreviewCliOptions([], { PORT: '0', HOST: 'localhost' }), {
    host: '127.0.0.1',
    port: 0,
  });
  assert.deepEqual(parsePreviewCliOptions([], { PORT: '65535', HOST: '::1' }), {
    host: '::1',
    port: 65535,
  });
  assert.deepEqual(
    parsePreviewCliOptions(['--port', '41099', '--host', '::1'], {
      PORT: '41088',
      HOST: '127.0.0.1',
    }),
    { host: '::1', port: 41099 },
  );
  assert.deepEqual(
    parsePreviewCliOptions(['--port=0', '--host=localhost'], {
      PORT: '41088',
      HOST: '::1',
    }),
    { host: '127.0.0.1', port: 0 },
  );

  for (const badPort of [
    '',
    ' ',
    'abc',
    '-1',
    '65536',
    '41088abc',
    '41088.5',
    '08080',
    '00',
    ' 41088',
    '41088 ',
  ]) {
    assert.throws(() => parsePreviewCliOptions([], { PORT: badPort }), /port/i, `PORT=${badPort}`);
    assert.throws(
      () => parsePreviewCliOptions([`--port=${badPort}`], {}),
      /port/i,
      `--port=${badPort}`,
    );
  }

  for (const badHost of [
    '',
    ' ',
    '0.0.0.0',
    '::',
    '192.168.0.199',
    'example.com',
    '127.0.0.2',
    ' 127.0.0.1',
  ]) {
    assert.throws(() => parsePreviewCliOptions([], { HOST: badHost }), /loopback|host/i, badHost);
    assert.throws(
      () => parsePreviewCliOptions([`--host=${badHost}`], {}),
      /loopback|host/i,
      badHost,
    );
  }

  assert.throws(() => parsePreviewCliOptions(['--unknown'], {}), /unknown/i);
  assert.throws(() => parsePreviewCliOptions(['extra'], {}), /unknown/i);
  assert.throws(() => parsePreviewCliOptions(['--port'], {}), /missing/i);
  assert.throws(() => parsePreviewCliOptions(['--host'], {}), /missing/i);
});

test('preview CLI honors PORT and HOST env, serves strict CSP, and rejects writes/inference with 405', async () => {
  const configuredPort = await allocateFreeLoopbackPort();
  const { child, url } = await startCliPreview([], {
    PORT: String(configuredPort),
    HOST: '127.0.0.1',
  });
  try {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.equal(Number(parsed.port), configuredPort);
    assert.notEqual(Number(parsed.port), 18777);

    const htmlRes = await fetch(`${parsed.origin}/management/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') ?? '';
    assert.equal(csp, EXPECTED_CSP);
    assert.doesNotMatch(csp, /unsafe-inline/i);

    for (const path of ['/v1/chat/completions', '/management/v1/proxy-tokens']) {
      const blocked = await fetch(`${parsed.origin}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(blocked.status, 405, `Expected 405 for ${path}`);
    }
  } finally {
    await stopChild(child);
  }
});

test('preview CLI defaults host to 127.0.0.1 and prints actual OS port for PORT=0', async () => {
  const { child, url } = await startCliPreview([], { PORT: '0' });
  try {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.ok(Number(parsed.port) > 0);
    assert.notEqual(Number(parsed.port), 18777);

    const htmlRes = await fetch(`${parsed.origin}/management/`);
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers.get('content-security-policy'), EXPECTED_CSP);
  } finally {
    await stopChild(child);
  }
});

test('preview CLI --port and --host override PORT and HOST env', async () => {
  const overridePort = await allocateFreeLoopbackPort();
  const { child, url } = await startCliPreview(
    ['--port', String(overridePort), '--host', '127.0.0.1'],
    { PORT: '18777', HOST: 'localhost' },
  );
  try {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, '127.0.0.1');
    assert.equal(Number(parsed.port), overridePort);
    assert.notEqual(Number(parsed.port), 18777);

    const res = await fetch(`${parsed.origin}/management/`);
    assert.equal(res.status, 200);
  } finally {
    await stopChild(child);
  }
});

test('preview CLI fails closed with non-zero exit on invalid PORT values without binding', async () => {
  for (const badPort of ['abc', '-1', '65536', '41088abc']) {
    const result = await runCliExpectFailure([], { PORT: badPort });
    assert.notEqual(result.code, 0, `Expected non-zero exit for PORT=${badPort}`);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /port/i);
  }
});

test('preview CLI fails closed with non-zero exit on non-loopback HOST via env or --host', async () => {
  for (const badHost of ['0.0.0.0', '::', '192.168.0.199']) {
    const envResult = await runCliExpectFailure([], { PORT: '0', HOST: badHost });
    assert.notEqual(envResult.code, 0, `Expected non-zero exit for HOST=${badHost}`);
    assert.equal(envResult.stdout, '');
    assert.match(envResult.stderr, /loopback|host/i);

    const flagResult = await runCliExpectFailure(['--port=0', `--host=${badHost}`], {});
    assert.notEqual(flagResult.code, 0, `Expected non-zero exit for --host=${badHost}`);
    assert.equal(flagResult.stdout, '');
    assert.match(flagResult.stderr, /loopback|host/i);
  }
});
