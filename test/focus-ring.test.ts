import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';
import { playgroundStylesheet } from '../src/management/playground-css.ts';

const shadcnAssets = (() => {
  let cached: ReturnType<typeof buildManagementShadcnAssets> | undefined;
  return () => (cached ??= buildManagementShadcnAssets());
})();

const innerComposerRule = /\.pg-box > textarea\.pg-input:focus-visible\s*\{([^}]+)\}/u;
const outerComposerRule = /\.pg-box:has\(> textarea\.pg-input:focus-visible\)\s*\{([^}]+)\}/u;

interface ComputedOutline {
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly outlineColor: string;
  readonly outlineOffset: string;
}

interface ComposerFocusState {
  readonly active: 'input' | 'button' | 'other';
  readonly input: ComputedOutline;
  readonly box: ComputedOutline;
  readonly button: ComputedOutline;
  readonly ringColor: string;
  readonly inputBorderWidth: string;
}

const composerFixture = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>body { margin: 0; padding: 24px; }</style>
<link rel="stylesheet" href="/app.css?surface=__SURFACE__">
</head>
<body>
<button class="pg-start" type="button">Before</button>
<div class="pg">
  <div class="pg-composer">
    <div class="pg-box">
      <textarea class="pg-input" rows="2" aria-label="Synthetic message">Synthetic composer prompt</textarea>
      <div class="pg-box-row">
        <div class="pg-actions"><button class="pg-btn pg-btn-icon" type="button">Send</button></div>
      </div>
    </div>
  </div>
</div>
</body>
</html>`;

function hasVisibleOutline(outline: ComputedOutline): boolean {
  return outline.outlineStyle !== 'none' && outline.outlineWidth !== '0px';
}

async function findChrome(): Promise<string | undefined> {
  const candidates = [
    process.env.CHROMIUM_PATH,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const candidate of candidates) {
    if (
      candidate &&
      (await access(candidate).then(
        () => true,
        () => false,
      ))
    )
      return candidate;
  }
  return undefined;
}

const CDP_COMMAND_TIMEOUT_MS = 10_000;
const BROWSER_EXIT_TIMEOUT_MS = 5_000;

interface CdpTransport {
  send(payload: string): void;
  close(): void;
  onMessage(listener: (data: string) => void): void;
  onClose(listener: () => void): void;
  onError(listener: () => void): void;
}

interface PendingCdpCall {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

function createCdpClient(transport: CdpTransport, timeoutMs: number) {
  let sequence = 0;
  let closed = false;
  const pending = new Map<number, PendingCdpCall>();
  const failPending = (error: Error) => {
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    pending.clear();
  };
  transport.onMessage((data) => {
    let message: { id?: unknown; error?: unknown; result?: unknown };
    try {
      message = JSON.parse(data) as { id?: unknown; error?: unknown; result?: unknown };
    } catch {
      return;
    }
    if (typeof message.id !== 'number') return;
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    clearTimeout(call.timer);
    if (message.error !== undefined) {
      call.reject(new Error(`CDP error: ${JSON.stringify(message.error)}`));
      return;
    }
    call.resolve(
      message.result && typeof message.result === 'object'
        ? (message.result as Record<string, unknown>)
        : {},
    );
  });
  transport.onClose(() => {
    closed = true;
    failPending(new Error('CDP connection closed'));
  });
  transport.onError(() => {
    closed = true;
    failPending(new Error('CDP WebSocket error'));
  });
  return {
    send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
      if (closed)
        return Promise.reject(new Error(`CDP command ${method} failed: connection closed`));
      const id = ++sequence;
      const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          transport.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          pending.delete(id);
          clearTimeout(timer);
          reject(error instanceof Error ? error : new Error(`CDP send failed: ${String(error)}`));
        }
      });
      // Mark the internal promise handled; callers still observe the rejection.
      void promise.catch(() => undefined);
      return promise;
    },
    close() {
      if (closed) return;
      closed = true;
      failPending(new Error('CDP connection closed during cleanup'));
      try {
        transport.close();
      } catch {
        // Socket teardown failures must not block server and profile cleanup.
      }
    },
  };
}

function webSocketTransport(ws: WebSocket): CdpTransport {
  return {
    send: (payload) => ws.send(payload),
    close: () => ws.close(),
    onMessage: (listener) =>
      ws.addEventListener('message', (event) => listener(String(event.data))),
    onClose: (listener) => ws.addEventListener('close', () => listener()),
    onError: (listener) => ws.addEventListener('error', () => listener()),
  };
}

async function openCdpSocket(url: string, timeoutMs: number): Promise<WebSocket> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    let cleanup = () => undefined;
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('CDP WebSocket failed to open'));
    };
    const onClose = () => {
      cleanup();
      reject(new Error('CDP WebSocket closed before opening'));
    };
    const timer = setTimeout(() => {
      cleanup();
      ws.close();
      reject(new Error(`CDP WebSocket open timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    };
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);
  });
  return ws;
}

async function waitForExit(browser: ReturnType<typeof spawn>, timeoutMs: number): Promise<boolean> {
  if (browser.exitCode !== null || browser.signalCode !== null) return true;
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onExit = () => {
      if (timer !== undefined) clearTimeout(timer);
      resolve(true);
    };
    timer = setTimeout(() => {
      browser.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    browser.once('exit', onExit);
  });
}

async function stopBrowser(browser: ReturnType<typeof spawn>): Promise<void> {
  if (browser.exitCode !== null || browser.signalCode !== null || browser.pid === undefined) return;
  browser.kill('SIGTERM');
  if (await waitForExit(browser, BROWSER_EXIT_TIMEOUT_MS)) return;
  browser.kill('SIGKILL');
  await waitForExit(browser, BROWSER_EXIT_TIMEOUT_MS);
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => {
    const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
}

function contrastRatio(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function readToken(block: string, token: string): string {
  const match = new RegExp(`${token}:\\s*(#[0-9a-f]{6})`, 'iu').exec(block);
  assert.ok(match?.[1], `missing token ${token}`);
  return match[1];
}

test('built-in management CSS removes 5px focus shadow and keeps crisp outline and forced-colors', () => {
  assert.doesNotMatch(
    managementStylesheet,
    /0\s+0\s+0\s+5px/u,
    'built-in stylesheet must not declare an opaque 5px focus box-shadow',
  );

  const focusRule = /:root body :focus-visible\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1];
  assert.ok(focusRule, 'built-in stylesheet must declare :root body :focus-visible');
  assert.match(focusRule, /outline:\s*2px solid var\(--tv-ring\);/u);
  assert.match(focusRule, /outline-offset:\s*(?:0|1px);/u);
  const focusShadows = [...focusRule.matchAll(/box-shadow:\s*([^;]+)/gu)].map((match) =>
    match[1]?.trim(),
  );
  assert.deepEqual(focusShadows, ['none']);

  const lightFocusBorder = /\.input:focus,\s*\.console \.input:focus\s*\{([^}]+)\}/u.exec(
    managementStylesheet,
  )?.[1];
  assert.ok(lightFocusBorder, 'built-in light field focus rule must exist');
  assert.match(lightFocusBorder, /border-color:\s*var\(--tv-fg-muted\);/u);

  const darkFocusBorder =
    /:root\[data-theme="dark"\] \.input:focus,\s*:root\[data-theme="dark"\] select\.input:focus,\s*:root\[data-theme="dark"\] textarea\.input:focus\s*\{([^}]+)\}/u.exec(
      managementStylesheet,
    )?.[1];
  assert.ok(darkFocusBorder, 'built-in dark field focus rule must exist');
  assert.match(darkFocusBorder, /border-color:\s*var\(--tv-fg-muted\);/u);

  assert.match(
    managementStylesheet,
    /@media\s*\(forced-colors:\s*active\)/u,
    'built-in stylesheet must preserve forced-colors rules',
  );
  assert.match(
    managementStylesheet,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?:focus-visible\s*\{[^}]*transition:\s*outline-color/u,
    'built-in stylesheet must preserve reduced-motion focus-visible transition',
  );

  const lightBlock = /:root\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1] ?? '';
  const darkBlock =
    /:root\[data-theme="dark"\]\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1] ?? '';
  for (const [mode, block] of [
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const) {
    const ring = readToken(block, '--tv-ring');
    const border = readToken(block, '--tv-fg-muted');
    for (const surfaceToken of ['--tv-surface', '--tv-bg', '--tv-surface-elevated']) {
      const surface = readToken(block, surfaceToken);
      assert.ok(
        contrastRatio(ring, surface) >= 3,
        `${mode} --tv-ring (${ring}) vs ${surfaceToken} (${surface}) must meet WCAG 2.2 AA 3:1`,
      );
    }
    assert.ok(
      contrastRatio(border, readToken(block, '--tv-surface')) >= 4.5,
      `${mode} calm neutral field border must meet 4.5:1 against surface`,
    );
  }
});

test('shadcn CSS source and compiled bundle remove 5px focus shadow and keep forced-colors', async () => {
  const globals = await readFile(
    new URL('../src/management/shadcn/styles/globals.css', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    globals,
    /0\s+0\s+0\s+5px/u,
    'globals.css must not declare an opaque 5px focus box-shadow',
  );

  const focusRule =
    /:root body :where\(button, a, input, select, textarea, \[tabindex\]\):focus-visible\s*\{([^}]+)\}/u.exec(
      globals,
    )?.[1];
  assert.ok(focusRule, 'globals.css must declare :focus-visible rule');
  assert.match(focusRule, /outline:\s*2px solid var\(--tv-ring\);/u);
  assert.match(focusRule, /outline-offset:\s*(?:0|1px);/u);
  assert.match(focusRule, /box-shadow:\s*none;/u);

  const fieldFocusRule = /:where\(input, textarea, select\):focus-visible\s*\{([^}]+)\}/u.exec(
    globals,
  )?.[1];
  assert.ok(fieldFocusRule, 'globals.css must declare field :focus-visible rule');
  assert.match(fieldFocusRule, /border-color:\s*var\(--input\);/u);

  const assets = await shadcnAssets();
  assert.doesNotMatch(
    assets.stylesheet,
    /0\s+0\s+0\s+5px/u,
    'compiled shadcn stylesheet must not contain a 5px focus box-shadow',
  );
  assert.match(
    assets.stylesheet,
    /:focus-visible\{[^}]*outline:2px solid var\(--tv-ring\)[^}]*box-shadow:none/u,
    'compiled shadcn stylesheet must keep 2px var(--tv-ring) outline with box-shadow:none',
  );
  assert.match(
    assets.stylesheet,
    /@media\s*\(forced-colors:\s*active\)/u,
    'compiled shadcn stylesheet must preserve forced-colors rules',
  );
});

test('shadcn Input, Textarea, and Select drop dormant overlapping focus ring utilities', async () => {
  const inputSource = await readFile(
    new URL('../src/management/shadcn/ds/input.tsx', import.meta.url),
    'utf8',
  );
  const selectSource = await readFile(
    new URL('../src/management/shadcn/ds/select.tsx', import.meta.url),
    'utf8',
  );

  for (const [name, source] of [
    ['input.tsx', inputSource],
    ['select.tsx', selectSource],
  ] as const) {
    assert.doesNotMatch(
      source,
      /focus-visible:ring-/u,
      `${name} must not declare overlapping focus-visible:ring-* utilities`,
    );
    assert.doesNotMatch(
      source,
      /focus-visible:border-ring/u,
      `${name} must not declare dormant focus-visible:border-ring utility`,
    );
    assert.doesNotMatch(
      source,
      /\boutline-none\b/u,
      `${name} must not suppress focus outline with outline-none`,
    );
  }
  assert.match(
    selectSource,
    /fieldControl/u,
    'select.tsx must continue sharing fieldControl from input.tsx',
  );
  assert.match(
    inputSource,
    /aria-invalid:border-destructive/u,
    'input.tsx must preserve invalid field styling',
  );
});

test('playground composer moves its focus ring from the inner textarea to the outer box', async () => {
  const inner = innerComposerRule.exec(playgroundStylesheet)?.[1];
  assert.ok(inner, 'playground stylesheet must suppress the inner textarea focus outline');
  assert.match(inner, /outline:\s*none;/u);
  const outer = outerComposerRule.exec(playgroundStylesheet)?.[1];
  assert.ok(outer, 'playground stylesheet must draw the focus outline on the outer box');
  assert.match(outer, /outline:\s*2px solid var\(--tv-ring\);/u);
  assert.match(outer, /outline-offset:\s*1px;/u);

  for (const [surface, sheet] of [
    ['built-in', managementStylesheet],
    ['workspace', (await shadcnAssets()).stylesheet],
  ] as const) {
    assert.match(
      innerComposerRule.exec(sheet)?.[1] ?? '',
      /outline:\s*none;/u,
      `${surface} stylesheet must suppress the inner textarea focus outline`,
    );
    const compiledOuter = outerComposerRule.exec(sheet)?.[1] ?? '';
    assert.match(
      compiledOuter,
      /outline:\s*2px solid var\(--tv-ring\);/u,
      `${surface} stylesheet must outline the outer playground box`,
    );
    assert.match(compiledOuter, /outline-offset:\s*1px;/u);
  }
});

test('CDP command client bounds commands and rejects pending work on timeout, close, and error', async () => {
  const fakeTransport = () => {
    let message: (data: string) => void = () => undefined;
    let close: () => void = () => undefined;
    let error: () => void = () => undefined;
    const sent: { id: number; method: string; params: Record<string, unknown> }[] = [];
    let transportClosed = false;
    const transport: CdpTransport = {
      send(payload) {
        sent.push(
          JSON.parse(payload) as { id: number; method: string; params: Record<string, unknown> },
        );
      },
      close() {
        transportClosed = true;
      },
      onMessage(listener) {
        message = listener;
      },
      onClose(listener) {
        close = listener;
      },
      onError(listener) {
        error = listener;
      },
    };
    return {
      transport,
      sent,
      emitMessage: (value: unknown) => message(JSON.stringify(value)),
      emitClose: () => close(),
      emitError: () => error(),
      isClosed: () => transportClosed,
    };
  };

  const timedTransport = fakeTransport();
  const timed = createCdpClient(timedTransport.transport, 25);
  await assert.rejects(
    timed.send('Runtime.evaluate'),
    /CDP command Runtime\.evaluate timed out after 25ms/,
  );
  assert.equal(timedTransport.sent.length, 1);
  timed.close();

  const closingTransport = fakeTransport();
  const closing = createCdpClient(closingTransport.transport, CDP_COMMAND_TIMEOUT_MS);
  const pendingCloseA = closing.send('Page.enable');
  const pendingCloseB = closing.send('Runtime.evaluate');
  closingTransport.emitClose();
  await assert.rejects(pendingCloseA, /CDP connection closed$/);
  await assert.rejects(pendingCloseB, /CDP connection closed$/);
  await assert.rejects(closing.send('Runtime.evaluate'), /connection closed/);
  closing.close();

  const errorTransport = fakeTransport();
  const errored = createCdpClient(errorTransport.transport, CDP_COMMAND_TIMEOUT_MS);
  const pendingError = errored.send('Page.captureScreenshot');
  errorTransport.emitError();
  await assert.rejects(pendingError, /CDP WebSocket error$/);
  errored.close();

  const responseTransport = fakeTransport();
  const responding = createCdpClient(responseTransport.transport, CDP_COMMAND_TIMEOUT_MS);
  const response = responding.send('Runtime.evaluate', { expression: '1 + 1' });
  const request = responseTransport.sent[0];
  assert.ok(request);
  responseTransport.emitMessage({ id: request.id, result: { result: { value: 2 } } });
  assert.deepEqual(await response, { result: { value: 2 } });

  const cleanupTransport = fakeTransport();
  const cleanup = createCdpClient(cleanupTransport.transport, CDP_COMMAND_TIMEOUT_MS);
  const pendingCleanup = cleanup.send('Page.navigate');
  cleanup.close();
  await assert.rejects(pendingCleanup, /closed during cleanup$/);
  assert.equal(cleanupTransport.isClosed(), true);

  responding.close();
  assert.equal(responseTransport.isClosed(), true);
});

test('playground composer computed focus styles across blur, click, programmatic focus, and Tab', async (t) => {
  const binary = await findChrome();
  if (!binary) {
    t.skip('headless Chrome is not available');
    return;
  }
  const sheets: Record<string, string> = {
    builtin: managementStylesheet,
    workspace: (await shadcnAssets()).stylesheet,
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/app.css') {
      response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' });
      response.end(sheets[url.searchParams.get('surface') ?? ''] ?? '');
      return;
    }
    const surface = url.searchParams.get('surface') === 'workspace' ? 'workspace' : 'builtin';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(composerFixture.replace('__SURFACE__', surface));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  let profile: string | undefined;
  let browser: ReturnType<typeof spawn> | undefined;
  let socket: WebSocket | undefined;
  let cdp: ReturnType<typeof createCdpClient> | undefined;
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    profile = await mkdtemp(join(tmpdir(), 'iamrouter-focus-browser-'));
    browser = spawn(
      binary,
      [
        '--headless=new',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-extensions',
        '--no-first-run',
        '--no-default-browser-check',
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      { stdio: 'ignore' },
    );
    browser.on('error', () => undefined);
    let port = '';
    for (let attempt = 0; attempt < 200; attempt++) {
      const text = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      if (text.includes('\n')) {
        port = text.split('\n')[0] ?? '';
        break;
      }
      await delay(100);
    }
    assert.ok(port, 'headless Chrome did not publish its DevTools port');
    const targets = (await (
      await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(CDP_COMMAND_TIMEOUT_MS),
      })
    ).json()) as { webSocketDebuggerUrl?: string }[];
    const webSocketUrl = targets[0]?.webSocketDebuggerUrl;
    assert.ok(webSocketUrl, 'headless Chrome did not expose a page target');
    socket = await openCdpSocket(webSocketUrl, CDP_COMMAND_TIMEOUT_MS);
    const client = createCdpClient(webSocketTransport(socket), CDP_COMMAND_TIMEOUT_MS);
    cdp = client;
    const send = client.send;
    const evaluate = async <T>(expression: string): Promise<T> => {
      const result = await send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
      });
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
      return (result.result as { value: T }).value;
    };
    const readState = () =>
      evaluate<ComposerFocusState>(`(() => {
        const input = document.querySelector('textarea.pg-input');
        const box = input.closest('.pg-box');
        const button = document.querySelector('.pg-btn');
        const ring = document.createElement('span');
        ring.style.color = 'var(--tv-ring)';
        document.body.append(ring);
        const ringColor = getComputedStyle(ring).color;
        ring.remove();
        const outline = (element) => {
          const computed = getComputedStyle(element);
          return {
            outlineStyle: computed.outlineStyle,
            outlineWidth: computed.outlineWidth,
            outlineColor: computed.outlineColor,
            outlineOffset: computed.outlineOffset,
          };
        };
        return {
          active: document.activeElement === input ? 'input' : document.activeElement === button ? 'button' : 'other',
          input: outline(input),
          box: outline(box),
          button: outline(button),
          ringColor,
          inputBorderWidth: getComputedStyle(input).borderTopWidth,
        };
      })()`);
    const assertInnerFocused = (state: ComposerFocusState, label: string) => {
      assert.equal(state.active, 'input', `${label}: textarea focus`);
      assert.equal(state.inputBorderWidth, '0px', `${label}: inner border`);
      assert.equal(hasVisibleOutline(state.input), false, `${label}: inner textarea outline`);
      assert.equal(state.box.outlineStyle, 'solid', `${label}: outer outline style`);
      assert.equal(state.box.outlineWidth, '2px', `${label}: outer outline width`);
      assert.equal(state.box.outlineColor, state.ringColor, `${label}: outer outline colour`);
      assert.equal(state.box.outlineOffset, '1px', `${label}: outer outline offset`);
    };
    await send('Page.enable');
    await send('Runtime.enable');
    for (const surface of ['builtin', 'workspace'] as const) {
      for (const theme of ['light', 'dark'] as const) {
        const label = `${surface}/${theme}`;
        await send('Page.navigate', { url: `${origin}/?surface=${surface}` });
        for (let attempt = 0; attempt < 200; attempt++) {
          const ready = await evaluate<boolean>(
            `document.readyState === 'complete' && !!document.querySelector('textarea.pg-input')`,
          );
          if (ready) break;
          await delay(50);
        }
        await evaluate(`(() => {
          document.documentElement.dataset.theme = ${JSON.stringify(theme)};
          document.documentElement.classList.toggle('dark', ${JSON.stringify(theme === 'dark')});
          const active = document.activeElement;
          if (active instanceof HTMLElement) active.blur();
        })()`);
        await delay(180);
        const blurred = await readState();
        assert.equal(blurred.active, 'other', `${label}: blurred active element`);
        assert.equal(blurred.inputBorderWidth, '0px', `${label}: blurred inner border`);
        assert.equal(hasVisibleOutline(blurred.input), false, `${label}: blurred inner outline`);
        assert.equal(hasVisibleOutline(blurred.box), false, `${label}: blurred outer outline`);

        const point = await evaluate<{ x: number; y: number }>(`(() => {
          const rect = document.querySelector('textarea.pg-input').getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', {
          type: 'mousePressed',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        await send('Input.dispatchMouseEvent', {
          type: 'mouseReleased',
          x: point.x,
          y: point.y,
          button: 'left',
          clickCount: 1,
        });
        await delay(180);
        assertInnerFocused(await readState(), `${label} click`);

        await evaluate(`(() => {
          const input = document.querySelector('textarea.pg-input');
          const button = document.querySelector('.pg-btn');
          button.focus();
          input.focus();
        })()`);
        await delay(180);
        assertInnerFocused(await readState(), `${label} programmatic focus`);

        await evaluate(`document.querySelector('.pg-start').focus()`);
        await delay(180);
        for (const type of ['keyDown', 'keyUp'] as const) {
          await send('Input.dispatchKeyEvent', {
            type,
            key: 'Tab',
            code: 'Tab',
            windowsVirtualKeyCode: 9,
          });
        }
        await delay(180);
        assertInnerFocused(await readState(), `${label} Tab focus`);

        for (const type of ['keyDown', 'keyUp'] as const) {
          await send('Input.dispatchKeyEvent', {
            type,
            key: 'Tab',
            code: 'Tab',
            windowsVirtualKeyCode: 9,
          });
        }
        await delay(180);
        const buttonFocused = await readState();
        assert.equal(buttonFocused.active, 'button', `${label}: button Tab focus`);
        assert.equal(hasVisibleOutline(buttonFocused.input), false, `${label}: button focus inner`);
        assert.equal(
          hasVisibleOutline(buttonFocused.box),
          false,
          `${label}: button focus outer box`,
        );
        assert.equal(buttonFocused.button.outlineStyle, 'solid', `${label}: button outline style`);
        assert.equal(buttonFocused.button.outlineWidth, '2px', `${label}: button outline width`);
        assert.equal(
          buttonFocused.button.outlineColor,
          buttonFocused.ringColor,
          `${label}: button outline colour`,
        );
      }
    }
  } finally {
    try {
      if (cdp) cdp.close();
      try {
        socket?.close();
      } catch {
        // Socket may already be closed during Chrome teardown.
      }
      if (browser) await stopBrowser(browser);
    } finally {
      try {
        await new Promise<void>((resolve) => {
          if (!server.listening) {
            resolve();
            return;
          }
          server.close(() => resolve());
          server.closeAllConnections();
        });
      } finally {
        if (profile)
          await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }
});
