import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { modelRouterPanelStylesheet } from '../src/management/model-router-panel-css.ts';
import { playgroundStylesheet } from '../src/management/playground-css.ts';
import { paletteStylesheet } from '../src/management/theme/assets.ts';

export interface ShadcnPreviewBanner {
  readonly title: string;
  readonly description: string;
  readonly principalLabel?: string;
}

const execFileAsync = promisify(execFile);

export interface BuiltManagementShadcnAssets {
  readonly javascript: string;
  readonly stylesheet: string;
  readonly javascriptSha256: string;
  readonly stylesheetSha256: string;
}

export interface BuildManagementShadcnOptions {
  readonly root?: string;
  readonly preview?: ShadcnPreviewBanner;
}

/** Compiles Tailwind CSS v4 + shadcn/ui OKLCH tokens into static CSS and bundles the React 19
 * management console into a self-contained browser ESM module under strict CSP boundaries.
 */
export async function buildManagementShadcnAssets(
  rootOrOptions: string | BuildManagementShadcnOptions = process.cwd(),
): Promise<BuiltManagementShadcnAssets> {
  const options = typeof rootOrOptions === 'string' ? { root: rootOrOptions } : rootOrOptions;
  const root = resolve(options.root ?? process.cwd());
  const workDir = await mkdtemp(join(tmpdir(), 'og-shadcn-css-'));
  const cssOut = join(workDir, 'app.css');

  try {
    const tailwindCli = resolve(root, 'node_modules/@tailwindcss/cli/dist/index.mjs');
    const cssIn = resolve(root, 'src/management/shadcn/styles/globals.css');
    await execFileAsync(process.execPath, [tailwindCli, '-i', cssIn, '-o', cssOut, '--minify'], {
      cwd: root,
    });
    const stylesheet =
      (await readFile(cssOut, 'utf8')) +
      modelRouterPanelStylesheet +
      playgroundStylesheet +
      paletteStylesheet;
    if (/url\(\s*['"]?https?:|@import\s+url\s*\(/iu.test(stylesheet)) {
      throw new Error('Compiled shadcn stylesheet must not reference external URLs');
    }

    const previewLiteral = options.preview ? JSON.stringify(options.preview) : 'undefined';
    const jsResult = await build({
      stdin: {
        resolveDir: root,
        loader: 'tsx',
        contents: `
          import { mountManagementShadcnApp } from './src/management/shadcn/main.tsx';
          const root = document.getElementById('app');
          if (root) {
            const request = (path: string, init?: RequestInit) => fetch(path, init);
            const app = mountManagementShadcnApp(root, {
              request,
              initialView: 'overview',
              preview: ${previewLiteral},
            });
            window.addEventListener('pagehide', () => app.dispose());
          }
        `,
      },
      bundle: true,
      minify: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      jsx: 'automatic',
      tsconfig: resolve(root, 'tsconfig.ui.json'),
      charset: 'utf8',
      define: { 'process.env.NODE_ENV': '"production"' },
      // Strict CSP (style-src 'self'): replace the style-injecting scroll-lock helpers used by
      // Radix modal layers with the design system's class-based shims (#1182).
      alias: {
        // Directory alias so the `react-remove-scroll-bar/constants` subpath resolves too.
        'react-remove-scroll-bar': resolve(root, 'src/management/shadcn/ds/csp/remove-scroll-bar'),
        'react-style-singleton': resolve(root, 'src/management/shadcn/ds/csp/style-singleton.ts'),
      },
      write: false,
      sourcemap: false,
      legalComments: 'none',
    });

    const javascript = jsResult.outputFiles[0]?.text;
    if (!javascript) throw new Error('Management shadcn bundle build failed');

    return {
      javascript,
      stylesheet,
      javascriptSha256: createHash('sha256').update(javascript, 'utf8').digest('hex'),
      stylesheetSha256: createHash('sha256').update(stylesheet, 'utf8').digest('hex'),
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
