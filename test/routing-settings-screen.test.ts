import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

test('standard routing screen uses settings and Save without publication, revision history or runtime readiness panels', async () => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
    import React from 'react'; import { renderToStaticMarkup } from 'react-dom/server';
    import { RoutingView } from './src/management/shadcn/views/RoutingView.tsx';
    export const html = renderToStaticMarkup(<RoutingView request={async()=>new Response('{}')} canWrite={true} onUnauthenticated={()=>{}} />);
  `,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const module = { exports: {} as { html?: string } };
  new Function(
    'exports',
    'module',
    'require',
    'process',
    'Buffer',
    result.outputFiles[0]?.text ?? '',
  )(module.exports, module, createRequire(import.meta.url), process, Buffer);
  const html = module.exports.html ?? '';
  assert.match(html, /Routing &amp; Fallbacks/);
  assert.doesNotMatch(
    html,
    /Publication|publication|revision history|Generation|Runtime readiness|Saved revisions|Loading publication/,
  );
  assert.match(html, /Save/);
});
