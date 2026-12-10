// The Claude Desktop extension, tested the way Claude Desktop would run it: build the .mcpb, unpack it into an
// empty folder outside the repository (so no node_modules or TypeScript source can be picked up by accident),
// read manifest.json, fill in its ${__dirname} and ${user_config.*} placeholders, start the command it names,
// and call the tools through the MCP SDK client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { listZip, crc32 } from '../src/core/gedzip.ts';
import { buildMcpb } from '../scripts/build-mcpb.ts';
import { zip } from '../scripts/build-zip.ts';

const dir = mkdtempSync(join(tmpdir(), 'recordsift-mcpb-'));
const dbPath = join(dir, 'my tree', 'recordsift.db'); // a space in the path, as a home folder often has
const installDir = join(dir, 'Claude Extensions', 'recordsift');
let manifest: any;
let stderr = '';
const clients: Client[] = [];

/** Start the server exactly as the manifest's mcp_config says, with the user's settings substituted. */
async function launch(userConfig: Record<string, string | boolean | undefined>) {
  const fill = (s: string) => s.replace(/\$\{__dirname\}/g, installDir).replace(/\$\{user_config\.([a-z_]+)\}/g, (whole, k) => (userConfig[k] === undefined ? whole : String(userConfig[k])));
  const cfg = manifest.server.mcp_config;
  assert.equal(cfg.command, 'node');
  const c = new Client({ name: 'recordsift-bundle-test', version: '0.0.0' });
  const t = new StdioClientTransport({
    // "node": this test's own Node stands in for the one Claude Desktop provides.
    // Set RECORDSIFT_TEST_NODE=/path/to/another/node to run the shipped bundle on a different Node version.
    command: process.env.RECORDSIFT_TEST_NODE || process.execPath,
    args: cfg.args.map(fill),
    env: { ...Object.fromEntries(Object.entries(cfg.env as Record<string, string>).map(([k, v]) => [k, fill(v)])), PATH: process.env.PATH ?? '' },
    cwd: dir,
    stderr: 'pipe',
  });
  t.stderr?.on('data', (d) => { stderr += String(d); });
  await c.connect(t);
  clients.push(c);
  return c;
}
const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, data: r.structuredContent as any, text: (r.content as any[])[0].text as string };
};

before(async () => {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = openDb(dbPath);
  commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'ds_test'), { id: 'ds_test', name: 'Test import', kind: 'import' });
  db.close();
  const built = await buildMcpb({ outDir: join(dir, 'dist'), quiet: true });
  // Unpack the archive itself, not the staging folder, so what is tested is what ships.
  const zip = readFileSync(built.file);
  for (const e of listZip(zip)) {
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const start = e.headerOffset + 30 + dv.getUint16(e.headerOffset + 26, true) + dv.getUint16(e.headerOffset + 28, true);
    const raw = zip.subarray(start, start + e.compressedSize);
    const data = e.method === 0 ? raw : inflateRawSync(raw);
    assert.equal(crc32(data), e.crc32, e.name);
    mkdirSync(dirname(join(installDir, e.name)), { recursive: true });
    writeFileSync(join(installDir, e.name), data);
  }
  manifest = JSON.parse(readFileSync(join(installDir, 'manifest.json'), 'utf8'));
});
after(async () => { for (const c of clients) await c.close(); rmSync(dir, { recursive: true, force: true }); });

test('bundle layout: manifest at the root, one JavaScript server, no node_modules, no TypeScript', () => {
  assert.equal(manifest.manifest_version, '0.3');
  assert.equal(manifest.version, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert.equal(manifest.server.type, 'node');
  assert.ok(existsSync(join(installDir, manifest.server.entry_point)));
  assert.ok(manifest.server.mcp_config.args.includes('${__dirname}/' + manifest.server.entry_point));
  assert.equal(existsSync(join(installDir, 'node_modules')), false);
  const js = readFileSync(join(installDir, 'server/recordsift-mcp.mjs'), 'utf8');
  // Everything except Node built-ins is inside the file.
  const imports = [...js.matchAll(/^import .* from ["']([^"']+)["'];?$/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0 && imports.every((s) => s.startsWith('node:')), imports.filter((s) => !s.startsWith('node:')).join(', '));
  assert.ok(imports.includes('node:sqlite'));
});

test('the shipped server has no way to reach the network', () => {
  const js = readFileSync(join(installDir, 'server/recordsift-mcp.mjs'), 'utf8') + readFileSync(join(installDir, 'server/index.js'), 'utf8');
  const builtins = [...new Set([...js.matchAll(/(?:from\s*|import\(\s*|require\(\s*)["'](node:[a-z0-9_/]+)["']/g)].map((m) => m[1]))].sort();
  // File system, paths, the process object, SQLite, URL parsing and V8 (asked only for the heap limit, so a tree
  // that cannot fit is refused before it is read). No net, http, https, tls, dns, dgram, child_process or worker_threads.
  assert.deepEqual(builtins, ['node:fs', 'node:path', 'node:process', 'node:sqlite', 'node:url', 'node:v8']);
  assert.equal(/\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b|\bEventSource\b/.test(js), false);
});

test('manifest: required fields, user settings and a privacy section', () => {
  for (const k of ['name', 'version', 'description', 'author', 'server']) assert.ok(manifest[k], k);
  assert.equal(manifest.user_config.tree_file.type, 'file');
  assert.equal(manifest.user_config.tree_file.required, true);
  assert.equal(manifest.user_config.include_living.type, 'boolean');
  assert.equal(manifest.user_config.include_living.default, false, 'possibly-living people are withheld unless the user opts in');
  assert.match(manifest.description, /sent to your AI provider/);
  assert.match(manifest.long_description, /## Privacy/);
  assert.match(manifest.long_description, /sent to Anthropic/);
  assert.match(manifest.long_description, /may still be living is withheld/);
  assert.match(manifest.compatibility.runtimes.node, /^>=22\.13/);
  assert.equal(manifest.privacy_policies, undefined, 'the extension itself contacts no external service');
});

test('default settings: server starts, lists the manifest tools, withholds possibly-living people', async () => {
  // Claude Desktop substitutes the declared default (false) for a boolean the user left alone.
  const c = await launch({ tree_file: dbPath, include_living: false });
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), manifest.tools.map((t: any) => t.name).sort());
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint === true));
  const s = await call(c, 'search_people', { query: 'Okafor' });
  assert.equal(s.isError, false);
  assert.match(s.data.notice, /sent to your AI provider/);
  assert.equal(s.data.privacy.possiblyLiving, 'withheld');
  assert.equal(s.data.privacy.withheldMatches, 2);
  assert.equal(s.text.includes('Adaeze'), false);
  assert.equal((await call(c, 'get_person', { person_id: 'ds_test:I18' })).data.error.code, 'possibly_living');
  const ev = await call(c, 'get_sources', { event_id: 'ds_test:I9:e0' });
  assert.equal(ev.data.citations[0].page, 'p. 112');
  const rel = await call(c, 'find_relationship', { person_a: 'ds_test:I9', person_b: 'ds_test:I17' });
  assert.equal(rel.isError, false);
  assert.match(stderr, /ready \(file: .*my tree.*possibly-living people: withheld\)/);
  assert.match(stderr, /opened the database recordsift\.db read-only/);
});

test('a placeholder the client left unfilled still means "withhold"', async () => {
  const c = await launch({ tree_file: dbPath });
  assert.equal((await call(c, 'get_person', { person_id: 'ds_test:I18' })).data.error.code, 'possibly_living');
});

test('opt-in: the include_living setting sends possibly-living people and says so', async () => {
  const c = await launch({ tree_file: dbPath, include_living: true });
  const p = await call(c, 'get_person', { person_id: 'ds_test:I18' });
  assert.equal(p.isError, false);
  assert.equal(p.data.person.ref.name, 'Adaeze Okafor');
  assert.match(p.data.notice, /sent to your AI provider/);
  assert.match(p.data.notice, /chose to include people who may still be living/);
});

test('a missing database file is a structured error, not a crash', async () => {
  const c = await launch({ tree_file: join(dir, 'nope.db'), include_living: false });
  const r = await call(c, 'list_datasets', {});
  assert.equal(r.data.error.code, 'no_database');
  assert.match(r.data.error.message, /was not found at .*nope\.db\. It may have been moved, renamed or deleted/);
  assert.equal(existsSync(join(dir, 'nope.db')), false, 'read-only: nothing is created');
});

test('a .ged file works on its own, without the app, and nothing is written next to it', async () => {
  const gedDir = join(dir, 'ged only');
  mkdirSync(gedDir);
  const ged = join(gedDir, 'family.ged');
  writeFileSync(ged, readFileSync(new URL('../fixtures/demo.ged', import.meta.url)));
  const c = await launch({ tree_file: ged, include_living: false });
  const ds = await call(c, 'list_datasets', {});
  assert.equal(ds.isError, false);
  assert.equal(ds.data.datasets.length, 1);
  assert.equal(ds.data.datasets[0].fileName, 'family.ged');
  const s = await call(c, 'search_people', { query: 'Okafor' });
  assert.equal(s.data.privacy.withheldMatches, 2, 'living people are withheld for a .ged too');
  assert.equal(s.text.includes('Adaeze'), false);
  const gaps = await call(c, 'find_research_gaps', {});
  assert.equal(gaps.isError, false);
  assert.match(stderr, /ready \(file: .*family\.ged/);
  assert.match(stderr, /read family\.ged into memory in [\d.]+ s: 30 people, 12 families, encoding UTF-8.*Nothing was written to disk\. This is a snapshot/);
  assert.equal(ds.data.source.kind, 'snapshot');
  assert.deepEqual(readdirSync(gedDir), ['family.ged']);
});

test('a .zip export works the same way', async () => {
  const z = join(dir, 'export.zip');
  writeFileSync(z, zip([{ name: 'tree/family.ged', data: readFileSync(new URL('../fixtures/demo.ged', import.meta.url)) }]));
  const c = await launch({ tree_file: z, include_living: false });
  const s = await call(c, 'search_people', { query: 'Okafor' });
  assert.equal(s.isError, false);
  assert.ok(s.data.results.length > 0);
});

test('a file that is not a family tree is a structured error that says what to pick', async () => {
  const bad = join(dir, 'photo.jpg');
  writeFileSync(bad, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
  const c = await launch({ tree_file: bad, include_living: false });
  const r = await call(c, 'search_people', { query: 'x' });
  assert.equal(r.data.error.code, 'no_database');
  assert.match(r.data.error.message, /^photo\.jpg has no people in it.*Choose a GEDCOM file \(\.ged\), a \.zip export/);
});

// The cases below run the shipped bundle against what a stranger is likely to choose. tests/mcp-tree.test.ts
// covers the full list in-process; these confirm the packaged server behaves the same.
test('the server answers the handshake at once and reads the tree only when a tool is first called', async () => {
  // Claude Desktop keeps more than one copy of the server running; a copy that is never asked must not hold the tree.
  const ged = join(dir, 'warm.ged');
  writeFileSync(ged, readFileSync(new URL('../fixtures/demo.ged', import.meta.url)));
  stderr = '';
  const c = await launch({ tree_file: ged, include_living: false });
  await c.listTools();
  assert.match(stderr, /ready \(file: .*warm\.ged/);
  await new Promise((r) => setTimeout(r, 2000));
  assert.doesNotMatch(stderr, /read warm\.ged into memory/, 'connected and idle: nothing read yet');
  assert.equal((await call(c, 'search_people', { query: 'Sullivan' })).isError, false);
  assert.match(stderr, /read warm\.ged into memory/);
});

test('a quoted path with non-ASCII characters, to a zip whose photos are larger than the import limit', async () => {
  const folder = join(dir, 'Släkt 家族');
  mkdirSync(folder);
  const z = join(folder, 'Familie Müller export.zip');
  const photo = { name: 'media/portrait.jpg', data: new Uint8Array(56 * 1024 * 1024), store: true };
  writeFileSync(z, zip([photo, { name: 'Familie Müller/tree.ged', data: readFileSync(new URL('../fixtures/demo.ged', import.meta.url)) }]));
  const c = await launch({ tree_file: `"${z}"`, include_living: false });
  const ds = await call(c, 'list_datasets', {});
  assert.equal(ds.isError, false, ds.text);
  assert.equal(ds.data.datasets[0].fileName, 'tree.ged (in Familie Müller export.zip)');
  assert.equal((await call(c, 'search_people', { query: 'Sullivan' })).isError, false);
});

test('a database from some other program is refused in plain words', async () => {
  const other = join(dir, 'notes.sqlite');
  const d = new DatabaseSync(other);
  d.exec('CREATE TABLE notes (body TEXT)');
  d.close();
  const c = await launch({ tree_file: other, include_living: false });
  const r = await call(c, 'find_research_gaps', {});
  assert.equal(r.data.error.code, 'no_database');
  assert.match(r.data.error.message, /^notes\.sqlite is a database, but not one the Recordsift app created/);
});

test('a folder, and a setting that was never filled in', async () => {
  const a = await launch({ tree_file: dir, include_living: false });
  assert.match((await call(a, 'list_datasets', {})).data.error.message, /is a folder, not a file\./);
  const b = await launch({ include_living: false });
  assert.match((await call(b, 'list_datasets', {})).data.error.message, /^No family tree file has been chosen yet\./);
});

test('a tree file replaced while the extension runs: the snapshot is served and marked stale', async () => {
  const ged = join(dir, 'replaced.ged');
  const demo = readFileSync(new URL('../fixtures/demo.ged', import.meta.url), 'utf8');
  writeFileSync(ged, demo);
  const c = await launch({ tree_file: ged, include_living: false });
  assert.equal((await call(c, 'search_people', { query: 'Sullivan' })).data.stale, undefined);
  writeFileSync(ged, demo.replace(/Sullivan/g, 'Sullavan') + '\n');
  const s = await call(c, 'search_people', { query: 'Sullivan' });
  assert.ok(s.data.total > 0);
  assert.match(s.data.stale, /^replaced\.ged has changed on disk/);
});
