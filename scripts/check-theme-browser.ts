/** THE-275: Settings changes appearance; signed-out documents only read it. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { THEMES } from '@theorvane/design-system/themes';
import { build } from 'esbuild';
import { createNodeRequestServer } from '../src/gateway/node-request-server.ts';
import { createManagementBrowserServer } from '../src/management/browser-http.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { buildManagementShadcnAssets } from './build-management-shadcn.ts';

const output = process.env.THEME_SCREENSHOT_DIR ?? 'test/fixtures/themes-1255';
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'iamrouter-theme-browser-'));
const session = {
  principalId: 'synthetic-theme-review',
  csrf: 'inert',
  authMethod: 'standard',
  capabilities: {},
  permissions: {},
};
let signedIn = false;
let suppressMain = false;
const synthetic = async (request: Request) => {
  const path = new URL(request.url).pathname;
  if (request.method !== 'GET') return new Response('', { status: 405 });
  if (path === '/management/auth/session')
    return Response.json(session, { status: signedIn ? 200 : 401 });
  if (path === '/management/auth/bootstrap')
    return Response.json({
      methods: { standard: { enabled: true }, sso: { enabled: false } },
      signup: { enabled: false },
    });
  if (path === '/management/v1/me') return Response.json({ principalId: session.principalId });
  return Response.json({ object: 'list', data: [], has_more: false });
};
let builtinOrigin = '';
const builtin = createNodeRequestServer(async (request) =>
  suppressMain && new URL(request.url).pathname === '/management.js'
    ? new Response('', { headers: { 'content-type': 'application/javascript' } })
    : (managementBrowserResponse(request, builtinOrigin) ?? synthetic(request)),
);
await new Promise<void>((resolve) => builtin.listen(0, '127.0.0.1', resolve));
const address = builtin.address();
assert.ok(address && typeof address !== 'string');
builtinOrigin = `http://127.0.0.1:${address.port}`;
const assets = await buildManagementShadcnAssets();
const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `import {mountManagementShadcnApp} from './src/management/shadcn/main.tsx'; mountManagementShadcnApp(document.getElementById('app'),{request:(path,init)=>fetch(path,init),initialView:'settings'});`,
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  jsx: 'automatic',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
});
const workspace = createManagementBrowserServer({
  javascript: bundle.outputFiles[0]?.text ?? '',
  stylesheet: assets.stylesheet,
  application: synthetic,
});
await new Promise<void>((resolve) => workspace.listen(0, '127.0.0.1', resolve));
const workspaceAddress = workspace.address();
assert.ok(workspaceAddress && typeof workspaceAddress !== 'string');
const workspaceOrigin = `http://127.0.0.1:${workspaceAddress.port}`;
const browser = spawn(
  process.env.CHROMIUM_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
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
let socket: WebSocket | undefined;
const pending = new Map<
  number,
  { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }
>();
let id = 0;
const errors: string[] = [];
async function until(check: () => Promise<unknown>) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await delay(50);
  }
  throw new Error('Theme browser condition timed out');
}
async function send(
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const current = ++id;
  return new Promise((resolve, reject) => {
    pending.set(current, { resolve, reject });
    socket?.send(JSON.stringify({ id: current, method, params }));
  });
}
async function evaluate(expression: string) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return (result.result as { value?: unknown }).value;
}
const evidence: unknown[] = [];
try {
  let port = '';
  await until(async () => {
    port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
    return port.includes('\n');
  });
  const targets = (await (
    await fetch(`http://127.0.0.1:${port.split('\n')[0]}/json/list`)
  ).json()) as { webSocketDebuggerUrl: string }[];
  assert.ok(targets[0]);
  socket = new WebSocket(targets[0].webSocketDebuggerUrl);
  await once(socket, 'open');
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id) {
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(new Error(JSON.stringify(message.error)));
      else callback?.resolve(message.result ?? {});
    } else if (message.method === 'Runtime.exceptionThrown')
      errors.push(JSON.stringify(message.params));
    else if (
      message.method === 'Log.entryAdded' &&
      message.params.entry.level === 'error' &&
      !message.params.entry.text.includes('status of 401')
    )
      errors.push(message.params.entry.text);
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__themeWrites=[];const originalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(['iamrouter.palette','iamrouter.theme'].includes(key))window.__themeWrites.push(key);return originalSetItem.call(this,key,value);};`,
  });
  for (const surface of ['signin', 'builtin', 'workspace']) {
    signedIn = surface !== 'signin';
    const origin = surface === 'workspace' ? workspaceOrigin : builtinOrigin;
    await send('Page.navigate', { url: 'about:blank' });
    await send('Page.navigate', { url: `${origin}/management#settings` });
    await until(async () => evaluate(`document.readyState === 'complete'`));
    await until(async () =>
      evaluate(
        surface === 'signin'
          ? `!!document.querySelector('#signin-btn')`
          : surface === 'builtin'
            ? `!!document.querySelector('[data-palette-option]')`
            : `!!document.querySelector('select[aria-label="Color palette"]')`,
      ),
    );
    for (const width of [1440, 390]) {
      await send('Emulation.setDeviceMetricsOverride', {
        width,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false,
      });
      for (const theme of THEMES)
        for (const mode of ['light', 'dark']) {
          if (surface === 'signin') {
            await evaluate(
              `localStorage.setItem('iamrouter.palette',${JSON.stringify(theme.id)});localStorage.setItem('iamrouter.theme','${mode}');`,
            );
            await send('Page.reload');
            await until(async () => evaluate(`document.readyState === 'complete'`));
            assert.equal(
              await evaluate(
                `document.querySelectorAll('#appearance-palette,#appearance-mode,[data-palette-option],[data-theme-option],[data-settings-theme]').length`,
              ),
              0,
            );
            assert.deepEqual(await evaluate(`window.__themeWrites`), []);
          } else
            await evaluate(
              surface === 'builtin'
                ? `document.querySelector('[data-palette-option="${theme.id}"]').click(); document.querySelector('[data-theme-option="${mode}"]').click();`
                : `(()=>{const s=document.querySelector('select[aria-label="Color palette"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(s,${JSON.stringify(theme.id)});s.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('[data-settings-theme="${mode}"]').click();})()`,
            );
          await until(async () =>
            evaluate(
              `document.documentElement.dataset.palette === '${theme.id}' && document.documentElement.dataset.theme === '${mode}'`,
            ),
          );
          await delay(surface === 'signin' ? 700 : 80);
          const audit = (await evaluate(`(() => {
          const root=document.documentElement, style=getComputedStyle(root);
          const rgb=value=>{const p=document.createElement('span');p.style.color=value;document.body.append(p);const c=getComputedStyle(p).color;p.remove();return c.match(/[\\d.]+/g).slice(0,3).map(Number);};
          const lum=c=>c.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4}).reduce((a,x,i)=>a+x*[.2126,.7152,.0722][i],0);
          const ratio=(a,b)=>{a=lum(rgb(a));b=lum(rgb(b));return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);};
          const token=n=>style.getPropertyValue('--tv-'+n).trim();
          const pairs=[['fg','bg'],['fg-muted','surface'],['accent-fg','accent'],['accent-soft-fg','accent-soft'],...['success','warning','danger','info'].map(s=>[s,s+'-soft'])].map(([fg,bg])=>({fg,bg,ratio:ratio(token(fg),token(bg))}));
          const samples=[];
          for (const el of document.querySelectorAll('p,label,input,select,.settings-option-title,.settings-option-desc,.settings-option-card')) {
            if (!el.getClientRects().length || el.closest('[disabled],[aria-disabled="true"]')) continue;
            let parent=el,bg='';
            while(parent){const c=getComputedStyle(parent).backgroundColor;if(c!=='rgba(0, 0, 0, 0)'&&c!=='transparent'){bg=c;break;}parent=parent.parentElement;}
            if(bg) samples.push({text:(el.textContent||el.getAttribute('placeholder')||el.tagName).trim().slice(0,60),ratio:ratio(getComputedStyle(el).color,bg)});
          }
          return {palette:root.dataset.palette,mode:root.dataset.theme,overflow:root.scrollWidth>innerWidth,pairs,samples,focus:ratio(token('accent'),token('surface')),background:token('bg'),accent:token('accent'),stored:localStorage.getItem('iamrouter.palette')};
        })()`)) as {
            pairs: { ratio: number }[];
            samples: { text: string; ratio: number }[];
            overflow: boolean;
            focus: number;
          };
          assert.equal(audit.overflow, false, `${surface}/${theme.id}/${mode}/${width} overflow`);
          for (const pair of audit.pairs)
            assert.ok(pair.ratio >= 4.5, JSON.stringify({ surface, theme: theme.id, mode, pair }));
          assert.ok(audit.focus >= 3);
          assert.equal(
            await evaluate(
              `localStorage.getItem('iamrouter.palette') === '${theme.id}' && localStorage.getItem('iamrouter.theme') === '${mode}'`,
            ),
            true,
          );
          for (const sample of audit.samples)
            assert.ok(
              sample.ratio >= 4.5,
              JSON.stringify({ surface, theme: theme.id, mode, sample }),
            );
          evidence.push({ surface, width, ...audit });
          if (['theorvane', 'catppuccin', 'tokyo-night'].includes(theme.id)) {
            const image = await send('Page.captureScreenshot', { format: 'png' });
            await writeFile(
              join(output, `${surface}-${theme.id}-${mode}-${width}.png`),
              Buffer.from(image.data as string, 'base64'),
            );
          }
        }
    }
    if (surface === 'builtin') {
      assert.equal(
        await evaluate(
          `(() => {const button=document.querySelector('[data-palette-option="catppuccin"]');button.focus();button.click();return document.activeElement.dataset.paletteOption === 'catppuccin';})()`,
        ),
        true,
        'palette activation retains focus after settings update',
      );
      assert.equal(
        await evaluate(
          `(() => {const button=document.querySelector('[data-theme-option="light"]');button.focus();button.click();return document.activeElement.dataset.themeOption === 'light';})()`,
        ),
        true,
        'mode activation retains focus after settings update',
      );
    }
    const saved = (await evaluate(
      `({palette:localStorage.getItem('iamrouter.palette'),mode:localStorage.getItem('iamrouter.theme')})`,
    )) as { palette: string; mode: string };
    await send('Page.reload');
    await until(async () =>
      evaluate(
        `document.readyState === 'complete' && document.documentElement.dataset.palette === ${JSON.stringify(saved.palette)} && document.documentElement.dataset.theme === ${JSON.stringify(saved.mode)}`,
      ),
    );
    await until(async () =>
      evaluate(
        surface === 'signin'
          ? `!!document.querySelector('#signin-btn')`
          : surface === 'builtin'
            ? `!!document.querySelector('[data-palette-option]')`
            : `!!document.querySelector('select[aria-label="Color palette"]')`,
      ),
    );
    await send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
    });
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Tab',
      code: 'Tab',
      windowsVirtualKeyCode: 9,
    });
    assert.equal(await evaluate(`document.activeElement !== document.body`), true);
  }
  // Prove persisted attributes are applied even without the main application.
  signedIn = false;
  await send('Page.navigate', { url: `${builtinOrigin}/management` });
  await until(async () =>
    evaluate(`document.readyState === 'complete' && !!document.querySelector('#signin-btn')`),
  );
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await evaluate(
    `localStorage.setItem('iamrouter.palette','unknown');localStorage.setItem('iamrouter.theme','unknown');`,
  );
  await send('Page.reload');
  await until(async () =>
    evaluate(
      `document.readyState === 'complete' && document.documentElement.dataset.palette === 'theorvane'`,
    ),
  );
  assert.equal(await evaluate(`document.documentElement.dataset.theme`), 'light');
  assert.deepEqual(await evaluate(`window.__themeWrites`), []);
  await evaluate(
    `localStorage.setItem('iamrouter.palette','catppuccin');localStorage.setItem('iamrouter.theme','dark');`,
  );
  suppressMain = true;
  await send('Page.reload');
  await until(async () =>
    evaluate(
      `document.readyState === 'complete' && document.documentElement.dataset.palette === 'catppuccin'`,
    ),
  );
  assert.equal(
    await evaluate(
      `document.documentElement.dataset.theme === 'dark' && !document.querySelector('#appearance-palette,#appearance-mode')`,
    ),
    true,
  );
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `Object.defineProperty(window,'localStorage',{get(){throw new Error('denied')}});`,
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await send('Page.reload');
  await until(async () =>
    evaluate(
      `document.readyState === 'complete' && document.documentElement.dataset.palette === 'theorvane'`,
    ),
  );
  assert.equal(await evaluate(`document.documentElement.dataset.theme`), 'light');
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, 'evidence.json'),
    JSON.stringify(
      {
        scope:
          'Synthetic localhost sign-in and both real console documents; no real authentication or upstreams',
        variants: evidence,
        errors,
      },
      null,
      2,
    ) + '\n',
  );
  console.log(
    `PASS ${evidence.length} actual-document theme/viewport renders, AA semantic text/status and focus pairs, keyboard focus, no overflow or browser errors`,
  );
} catch (error) {
  console.error(await evaluate('({url:location.href,text:document.body.innerText.slice(0,1800)})'));
  console.error(errors);
  throw error;
} finally {
  socket?.close();
  browser.kill('SIGTERM');
  if (browser.exitCode === null) await once(browser, 'exit');
  builtin.closeAllConnections();
  workspace.closeAllConnections();
  await Promise.all([
    new Promise<void>((resolve) => builtin.close(() => resolve())),
    new Promise<void>((resolve) => workspace.close(() => resolve())),
  ]);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
