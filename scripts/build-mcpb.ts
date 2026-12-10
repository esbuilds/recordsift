// Builds the Claude Desktop extension: dist/recordsift-<version>.mcpb (unsigned).
//   node --disable-warning=ExperimentalWarning scripts/build-mcpb.ts
//
// An .mcpb is a zip with manifest.json at its root (https://github.com/modelcontextprotocol/mcpb). Claude Desktop
// starts the server with its own Node.js, so nothing here may depend on TypeScript being run directly or on a
// node_modules folder: the server and its dependencies (@modelcontextprotocol/sdk, zod) are bundled into one
// JavaScript module with Vite, which this project already uses. The only thing left external is Node's built-in
// modules, including node:sqlite. See packaging/mcpb/README.md for why, and for what was and was not verified.
import { build } from 'vite';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zip, type ZipInput } from './build-zip.ts';

const root = resolve(import.meta.dirname, '..');

export async function buildMcpb(opts: { outDir?: string; quiet?: boolean } = {}): Promise<{ file: string; stage: string; bytes: number; files: string[] }> {
  const outDir = opts.outDir ?? join(root, 'dist');
  const stage = join(outDir, 'mcpb');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, 'server'), { recursive: true });

  await build({
    configFile: false,
    root,
    logLevel: opts.quiet ? 'silent' : 'warn',
    // Bundle every npm dependency; keep only Node built-ins external.
    ssr: { noExternal: true, target: 'node' },
    build: {
      ssr: join(root, 'src/mcp/bundle.ts'),
      outDir: join(stage, 'server'),
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      sourcemap: false,
      rolldownOptions: { output: { format: 'es', entryFileNames: 'recordsift-mcp.mjs', codeSplitting: false } },
    },
  });

  cpSync(join(root, 'packaging/mcpb/launcher.cjs'), join(stage, 'server/index.js'));
  // server/index.js is CommonJS whatever a parent folder says.
  writeFileSync(join(stage, 'server/package.json'), JSON.stringify({ name: 'recordsift-mcp', version: pkg.version, private: true, type: 'commonjs' }, null, 2) + '\n');
  const manifest = JSON.parse(readFileSync(join(root, 'packaging/mcpb/manifest.json'), 'utf8'));
  manifest.version = pkg.version;
  writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  cpSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
  cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(stage, 'THIRD_PARTY_NOTICES.md'));
  cpSync(join(root, 'packaging/mcpb/README.md'), join(stage, 'README.md'));

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p); else files.push(relative(stage, p).split('\\').join('/'));
    }
  };
  walk(stage);
  const inputs: ZipInput[] = files.map((f) => ({ name: f, data: readFileSync(join(stage, f)) }));
  const bytes = zip(inputs);
  const file = join(outDir, `recordsift-${pkg.version}.mcpb`);
  writeFileSync(file, bytes);
  return { file, stage, bytes: bytes.length, files };
}

const isMain = !!process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const r = await buildMcpb();
  console.log(`Wrote ${relative(root, r.file)} (${(r.bytes / 1024).toFixed(0)} KB, ${r.files.length} files, unsigned).`);
  console.log('Contents: ' + r.files.join(', '));
  console.log('Install for testing: Claude Desktop > Settings > Extensions > Advanced settings > Install Extension…, then switch it to Enabled (see docs/CLAUDE-DESKTOP.md).');
}
