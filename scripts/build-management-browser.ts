import { link, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export interface ManagementBrowserBuildOptions {
  readonly root: string;
  readonly entry: string;
  /** Exact reviewed public shared files relative to root. No transitive/directory grant. */
  readonly publicSources?: readonly string[];
}

/** Builds reviewed public source, not a secret scanner or untrusted-code sandbox.
 * No environment injection, disk output, listener or session authority is added.
 */
export async function buildManagementBrowser(
  options: ManagementBrowserBuildOptions,
): Promise<string> {
  const grants = [...(options.publicSources ?? [])];
  const root = await realpath(resolve(options.root));
  const source = await realpath(resolve(root, 'src/management'));
  const repositorySource = await realpath(resolve(root, 'src'));
  function within(parent: string, path: string) {
    const child = relative(parent, path);
    return !!child && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
  }
  if (!within(root, repositorySource) || !within(repositorySource, source))
    throw new Error('Management build requires repository-local sources');
  const allowed = new Set<string>();
  for (const grant of grants) {
    if (typeof grant !== 'string' || isAbsolute(grant))
      throw new Error('Management build requires root-relative public sources');
    const canonical = await realpath(resolve(root, grant));
    if (!within(repositorySource, canonical) || !canonical.endsWith('.ts'))
      throw new Error('Management build requires local TypeScript sources');
    allowed.add(canonical);
  }
  // Fixed reviewed pure closure, not a general shared/server source allowlist.
  const shared = new Set([
    resolve(root, 'src/export/csv.ts'),
    ...['attribution', 'record-usage', 'stored-row', 'cost-comparison', 'json'].map((name) =>
      resolve(root, 'src/shared/usage', `${name}.ts`),
    ),
    ...[
      'history-http',
      'history-filters',
      'time-range',
      'event-projection',
      'history-types',
      'payload-limits',
    ].map((name) => resolve(root, 'src/shared/audit', `${name}.ts`)),
  ]);
  async function local(path: string, transitive = false) {
    const canonical = await realpath(path);
    if (
      !canonical.endsWith('.ts') ||
      (!within(source, canonical) &&
        (!transitive || (!shared.has(canonical) && !allowed.has(canonical))))
    ) {
      throw new Error('Management build requires local TypeScript sources');
    }
    return canonical;
  }
  const entry = await local(resolve(root, options.entry));
  const result = await build({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    outfile: 'app.js',
    write: false,
    sourcemap: false,
    legalComments: 'none',
    metafile: true,
    logLevel: 'silent',
    plugins: [
      {
        name: 'management-public-source-only',
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, async (args) => {
            if (args.kind === 'entry-point') return { path: entry };
            if (!args.path.startsWith('./') && !args.path.startsWith('../')) {
              throw new Error('Management build forbids external dependencies');
            }
            return { path: await local(resolve(dirname(args.importer), args.path), true) };
          });
        },
      },
    ],
  });
  const output = result.outputFiles[0];
  if (
    result.outputFiles.length !== 1 ||
    !output ||
    Object.values(result.metafile.outputs).some((file) => file.imports.length > 0)
  ) {
    throw new Error('Management build requires one self-contained module');
  }
  return output.text;
}

/** Publish complete UTF-8 bytes beside the destination without overwriting it. */
export async function publishManagementBrowserArtifact(javascript: string, destination: string) {
  const staging = await mkdtemp(resolve(dirname(destination), '.iamrouter-build-'));
  try {
    const artifact = resolve(staging, 'app.js');
    await writeFile(artifact, javascript, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await link(artifact, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const entry = args[0];
    if (!entry) throw new Error('Explicit entry required');
    let output: string | undefined;
    const publicSources: string[] = [];
    for (let index = 1; index < args.length; index += 2) {
      const flag = args[index];
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error('Missing option value');
      if (flag === '--output' && output === undefined) output = value;
      else if (flag === '--public-source') publicSources.push(value);
      else throw new Error('Invalid build option');
    }
    const javascript = await buildManagementBrowser({ root: process.cwd(), entry, publicSources });
    if (output === undefined) {
      process.stdout.write(javascript);
    } else {
      // A new versioned artifact is published only after a complete build/write.
      // Hard-link creation is atomic and cannot replace files or symlinks.
      const destination = resolve(output);
      await publishManagementBrowserArtifact(javascript, destination);
    }
  } catch {
    process.stderr.write(
      'Management browser build failed; supply a reviewed local TypeScript entry.\n',
    );
    process.exitCode = 1;
  }
}
