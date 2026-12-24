import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

test('shared React primitives compose explicit table headers, safe form actions and mixed selection', async () => {
  const result = await build({
    stdin: {
      contents: `
        import { renderToStaticMarkup } from 'react-dom/server';
        import { Button } from './src/management/shadcn/ds/button.tsx';
        import { Checkbox } from './src/management/shadcn/ds/checkbox.tsx';
        import { Table, TableHeader, TableRow, TableHead } from './src/management/shadcn/ds/table.tsx';
        export const markup = renderToStaticMarkup(<form>
          <Button>Cancel</Button><Button type="submit">Save</Button>
          <Button asChild><a href="/help">Help</a></Button>
          <Checkbox checked="indeterminate" aria-label="Select filtered rows" />
          <Table><TableHeader><TableRow><TableHead>Model</TableHead><TableHead scope="row">Account</TableHead></TableRow></TableHeader></Table>
        </form>);
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
  });
  const module = { exports: {} as { markup: string } };
  new Function('require', 'module', 'exports', result.outputFiles[0]!.text)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  const html = module.exports.markup;
  assert.match(html, /<button[^>]*type="button"[^>]*>Cancel<\/button>/u);
  assert.match(html, /<button[^>]*type="submit"[^>]*>Save<\/button>/u);
  assert.match(html, /<a(?![^>]*type=)[^>]*href="\/help"[^>]*>Help<\/a>/u);
  assert.match(html, /<th[^>]*scope="col"[^>]*>Model<\/th>/u);
  assert.match(html, /<th[^>]*scope="row"[^>]*>Account<\/th>/u);
  assert.match(html, /aria-checked="mixed"/u);
  assert.match(html, /data-slot="checkbox-mixed-icon"/u);
});
