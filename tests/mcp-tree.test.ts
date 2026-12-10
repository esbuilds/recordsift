// What strangers will point the MCP server at. Whatever the chosen "family tree file" turns out to be, the
// server must connect, and every tool call must come back as a result or as a structured error with a message
// a person can act on. Never a crash, never a hang. All data here is the synthetic demo family.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { openDb, commitImport } from '../src/core/db.ts';
import { decode, parseGedcom, LIMITS } from '../src/core/gedcom.ts';
import { extractGedcom, type ZipSource } from '../src/core/gedzip.ts';
import { buildServer } from '../src/mcp/server.ts';
import { cleanPath, openTree, OpenError } from '../src/mcp/tree.ts';
import { zip } from '../scripts/build-zip.ts';
import { generateGedcom } from '../scripts/gen-large.ts';

const dir = mkdtempSync(join(tmpdir(), 'recordsift-tree-'));
const DEMO = readFileSync(new URL('../fixtures/demo.ged', import.meta.url));
const TEXT = DEMO.toString('utf8');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const clients: Client[] = [];
after(async () => { for (const c of clients) await c.close(); rmSync(dir, { recursive: true, force: true }); });

const put = (name: string, data: Uint8Array | string) => { const p = join(dir, name); writeFileSync(p, data); return p; };

/** A server on the given setting value, as a client sees it. */
async function serve(setting: string | undefined) {
  const logs: string[] = [];
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: 'recordsift-test', version: '0.0.0' });
  await Promise.all([buildServer({ tree: openTree(setting, (m) => logs.push(m)) }).connect(a), c.connect(b)]);
  clients.push(c);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    return { isError: !!r.isError, data: r.structuredContent as any, text: (r.content as any[])[0].text as string };
  };
  return { call, logs };
}
/** The file loads and the demo family is searchable. */
async function works(setting: string, query = 'Sullivan') {
  const s = await serve(setting);
  const ds = await s.call('list_datasets');
  assert.equal(ds.isError, false, ds.text);
  assert.equal(ds.data.datasets.length, 1);
  const r = await s.call('search_people', { query });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.data.total > 0, `no match for ${query}`);
  return { ...s, datasets: ds.data };
}
/** Every tool fails the same structured way, with a message that matches and has no stack trace or errno in it. */
async function refuses(setting: string | undefined, message: RegExp) {
  const s = await serve(setting);
  for (const [name, args] of [['list_datasets', {}], ['search_people', { query: 'Sullivan' }], ['find_research_gaps', {}]] as const) {
    const r = await s.call(name, args);
    assert.equal(r.isError, true, `${name} should fail`);
    assert.equal(r.data.error.code, 'no_database');
    assert.match(r.data.error.message, message);
    assert.doesNotMatch(r.data.error.message, /\bE[A-Z]{4,}\b|\bat .*:\d+:\d+|undefined|\[object/);
  }
  assert.equal(s.logs.length, 1, 'the reason is logged once, not once per call');
  return s;
}

test('the setting is tidied before use: quotes, spaces, a file URL, a home-relative path', () => {
  const real = join(dir, 'Ünï földer 家族', 'my tree é.ged');
  assert.equal(cleanPath(`"${real}"`), real, 'Windows "Copy as path" wraps the path in double quotes');
  assert.equal(cleanPath(`  '${real}'  `), real);
  assert.equal(cleanPath(pathToFileURL(real).href), real);
  assert.equal(cleanPath('"C:\\Users\\Jane Doe\\Documents\\Familie Müller.ged"'), 'C:\\Users\\Jane Doe\\Documents\\Familie Müller.ged');
  const home = process.env.HOME || process.env.USERPROFILE;
  if (home) assert.equal(cleanPath('~/trees/a.ged'), `${home}/trees/a.ged`);
  for (const unset of [undefined, '', '   ', '""', '${user_config.tree_file}']) assert.throws(() => cleanPath(unset), OpenError);
});

test('a path with spaces and non-ASCII characters, also when quoted or given as a file URL', async () => {
  mkdirSync(join(dir, 'Ünï földer 家族'));
  const p = put('Ünï földer 家族/my tree é.ged', DEMO);
  const r = await works(p);
  assert.equal(r.datasets.datasets[0].fileName, 'my tree é.ged');
  await works(`"${p}"`);
  await works(pathToFileURL(p).href);
});

test('nothing chosen, or a template the client never filled in', async () => {
  await refuses('${user_config.tree_file}', /No family tree file has been chosen yet\..*Settings > Extensions/);
  await refuses('', /No family tree file has been chosen yet/);
});

test('a file that is not there, including a Windows-style path and a dangling link', async () => {
  await refuses('C:\\Users\\Jane Doe\\Documents\\tree.ged', /was not found at C:\\Users\\Jane Doe\\Documents\\tree\.ged\. It may have been moved, renamed or deleted/);
  symlinkSync(join(dir, 'gone.ged'), join(dir, 'dangling.ged'));
  await refuses(join(dir, 'dangling.ged'), /was not found at .*dangling\.ged/);
});

test('a folder, an empty file and a named pipe are refused at once', { timeout: 10_000 }, async () => {
  mkdirSync(join(dir, 'Family Tree'));
  await refuses(join(dir, 'Family Tree'), /^Family Tree is a folder, not a file\./);
  await refuses(put('empty.ged', ''), /^empty\.ged is empty \(0 bytes\)\. Export the tree again/);
  if (process.platform !== 'win32') {
    // Opening a pipe for reading blocks until someone writes to it, which would hang the server for good.
    execFileSync('mkfifo', [join(dir, 'pipe.ged')]);
    await refuses(join(dir, 'pipe.ged'), /^pipe\.ged is not an ordinary file\./);
  }
});

test('a file the process may not read says where to allow it', { skip: process.platform === 'win32' || userInfo().uid === 0 }, async () => {
  const p = put('locked.ged', DEMO);
  chmodSync(p, 0o000);
  try {
    await refuses(p, /^Recordsift is not allowed to read locked\.ged\. On a Mac, allow Claude .* Privacy & Security/);
  } finally { chmodSync(p, 0o600); }
});

test('encodings and line endings: UTF-16 with and without a BOM, UTF-8 with a BOM, ANSEL, CRLF, CR', async () => {
  const le = Buffer.from(TEXT, 'utf16le');
  const be = Buffer.from(le).swap16();
  await works(put('utf16le-bom.ged', Buffer.concat([Buffer.from([0xff, 0xfe]), le])));
  await works(put('utf16be-bom.ged', Buffer.concat([Buffer.from([0xfe, 0xff]), be])));
  // Some Windows programs write "UNICODE" files with no byte-order mark. These used to import as zero people.
  assert.equal(decode(le).encoding, 'UTF-16LE (no BOM)');
  assert.equal(decode(be).encoding, 'UTF-16BE (no BOM)');
  await works(put('utf16le.ged', le));
  await works(put('utf16be.ged', be));
  await works(put('utf8-bom.ged', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), DEMO])));
  await works(put('crlf.ged', TEXT.replace(/\r?\n/g, '\r\n')));
  await works(put('cr.ged', TEXT.replace(/\r?\n/g, '\r')));
  // ANSEL writes the diaeresis (0xE8) before its letter.
  const ansel = Buffer.concat([Buffer.from('0 HEAD\r\n1 CHAR ANSEL\r\n0 @I1@ INDI\r\n1 NAME Zo', 'latin1'), Buffer.from([0xe8]), Buffer.from('e /Testperson/\r\n1 BIRT\r\n2 DATE 1 JAN 1850\r\n1 DEAT\r\n2 DATE 1 JAN 1900\r\n0 TRLR\r\n', 'latin1')]);
  const a = await serve(put('ansel.ged', ansel));
  const hit = await a.call('search_people', { query: 'Zoë' });
  assert.equal(hit.data.results[0].person.name, 'Zoë Testperson');
  assert.match(a.logs.join('\n'), /encoding ANSEL/);
});

test('.gdz, and a zip export with media next to the tree', async () => {
  const gdz = await works(put('tree.gdz', zip([{ name: 'gedcom.ged', data: DEMO }, { name: 'media/photo.jpg', data: JPG }])));
  assert.equal(gdz.datasets.datasets[0].fileName, 'gedcom.ged (in tree.gdz)');
  await works(put('Sullivan Family Tree.zip', zip([{ name: 'Sullivan Family Tree/tree.ged', data: DEMO }, { name: 'Sullivan Family Tree/media/a.jpg', data: JPG }, { name: 'Sullivan Family Tree/media/b.pdf', data: JPG }])));
});

test('a zip with several GEDCOM files, or none, names what is in it', async () => {
  await refuses(put('backup.zip', zip([{ name: 'tree 2019.ged', data: DEMO }, { name: 'tree 2024.ged', data: DEMO }, { name: 'media/a.jpg', data: JPG }])),
    /^backup\.zip could not be used\. This zip contains 2 GEDCOM files \("tree 2019\.ged", "tree 2024\.ged"\)\. Unzip it and choose the one you want\./);
  await refuses(put('photos.zip', zip([{ name: 'a.jpg', data: JPG }])), /^photos\.zip could not be used\. This zip does not contain a GEDCOM/);
  await refuses(put('cut.zip', zip([{ name: 'tree.ged', data: DEMO }]).subarray(0, 400)), /^cut\.zip could not be used\. This zip file is incomplete or damaged/);
});

test('size limits: media in a zip does not count, an oversized GEDCOM is refused in megabytes', async () => {
  const before = LIMITS.maxBytes;
  LIMITS.maxBytes = 1024 * 1024;
  try {
    // Three megabytes of photos around a small tree: more than the limit, and none of it is read.
    const photos = Array.from({ length: 3 }, (_, i) => ({ name: `media/photo${i}.jpg`, data: new Uint8Array(1024 * 1024).fill(i + 1), store: true }));
    await works(put('with-photos.zip', zip([photos[0], { name: 'tree.ged', data: DEMO }, photos[1], photos[2]])));
    const big = Buffer.concat([DEMO, Buffer.alloc(2 * 1024 * 1024, 0x20)]);
    await refuses(put('big.ged', big), /^big\.ged is 2\.0 MB and the limit for a GEDCOM file is 1\.0 MB\. Export a smaller branch/);
    await refuses(put('big-inside.zip', zip([{ name: 'tree.ged', data: big, store: true }])), /^big-inside\.zip could not be used\. The GEDCOM file inside this zip is 2\.0 MB; the limit is 1\.0 MB\./);
  } finally { LIMITS.maxBytes = before; }
});

test('a zip on disk is read by range: the directory and the one GEDCOM entry, nothing else', async () => {
  const bytes = zip([{ name: 'media/a.jpg', data: new Uint8Array(4 * 1024 * 1024).fill(7), store: true }, { name: 'tree.ged', data: DEMO }, { name: 'media/b.jpg', data: new Uint8Array(4 * 1024 * 1024).fill(9), store: true }]);
  let read = 0;
  const src: ZipSource = { size: bytes.length, read: (o, n) => { read += n; return bytes.subarray(o, o + n); } };
  const r = await extractGedcom(src);
  assert.deepEqual(Buffer.from(r.bytes), DEMO);
  assert.equal(r.others.media, 2);
  assert.ok(read < 100_000, `read ${read} of ${bytes.length} bytes`);
});

test('a SQLite database that is not a Recordsift database, and a damaged one', async () => {
  const other = join(dir, 'Photos Library.db');
  const d = new DatabaseSync(other);
  d.exec('CREATE TABLE albums (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO albums (title) VALUES (\'Holiday\')');
  d.close();
  await refuses(other, /^Photos Library\.db is a database, but not one the Recordsift app created/);
  await refuses(put('damaged.db', Buffer.concat([Buffer.from('SQLite format 3\0', 'latin1'), Buffer.alloc(200, 7)])), /^damaged\.db looks like a database but could not be opened .*It may be damaged or still being copied\./);
});

test('the app database with several trees: tools ask for dataset_id and work with it', async () => {
  const p = join(dir, 'recordsift.db');
  const db = openDb(p);
  commitImport(db, parseGedcom(DEMO, 'mine.ged', 'ds_mine'), { id: 'ds_mine', name: 'My side', kind: 'import' });
  commitImport(db, parseGedcom(DEMO, 'theirs.ged', 'ds_theirs'), { id: 'ds_theirs', name: 'In-laws', kind: 'import' });
  db.close();
  const s = await serve(p);
  const ds = await s.call('list_datasets');
  assert.deepEqual(ds.data.datasets.map((x: any) => x.id).sort(), ['ds_mine', 'ds_theirs']);
  assert.equal(ds.data.source.kind, 'database');
  const vague = await s.call('search_people', { query: 'Sullivan' });
  assert.equal(vague.data.error.code, 'invalid');
  assert.match(vague.data.error.message, /Several datasets exist; pass dataset_id\. Known: .*ds_mine \(My side\)/);
  const exact = await s.call('search_people', { query: 'Sullivan', dataset_id: 'ds_theirs' });
  assert.ok(exact.data.total > 0);
  assert.equal((await s.call('search_people', { query: 'Sullivan' })).data.stale, undefined, 'the app database is read live, so it is never stale');
});

test('the app database before anything was imported', async () => {
  const p = join(dir, 'fresh.db');
  openDb(p).close();
  const s = await serve(p);
  assert.deepEqual((await s.call('list_datasets')).data.datasets, []);
  const r = await s.call('search_people', { query: 'Sullivan' });
  assert.match(r.data.error.message, /has no family tree in it yet\. Import a GEDCOM file in the Recordsift app first/);
});

test('a symlink to a tree file is followed', async () => {
  put('real.ged', DEMO);
  symlinkSync(join(dir, 'real.ged'), join(dir, 'link.ged'));
  await works(join(dir, 'link.ged'));
});

test('a file replaced or deleted while the server runs: results come from the snapshot and say so', async () => {
  const p = put('family.ged', DEMO);
  const s = await works(p);
  assert.equal(s.datasets.source.kind, 'snapshot');
  assert.match(s.datasets.source.note, /Read once from family\.ged and kept in memory\. Later changes to the file are not picked up\. .*turn the Recordsift extension off and on/);
  assert.equal(s.datasets.stale, undefined);
  assert.match(s.logs.join('\n'), /read family\.ged into memory in [\d.]+ s: 30 people, 12 families.*This is a snapshot/);

  // A new export saved over the old one, the way a genealogy program does it: write beside, then rename.
  writeFileSync(p + '.tmp', TEXT.replace(/Sullivan/g, 'Sullavan'));
  renameSync(p + '.tmp', p);
  const after = await s.call('search_people', { query: 'Sullivan' });
  assert.ok(after.data.total > 0, 'still the tree that was read at the start');
  assert.match(after.data.stale, /^family\.ged has changed on disk .*These results come from the earlier copy held in memory\. .*off and on/);

  unlinkSync(p);
  const gone = await s.call('list_datasets');
  assert.equal(gone.isError, false, 'deleting the file does not take the snapshot away');
  assert.match(gone.data.stale, /has changed on disk \(or was moved or deleted\)/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('family.ged')), [], 'nothing was written next to it');
});

test('a bad file that is then fixed works on the next call, with no restart', async () => {
  const p = put('later.ged', 'Dear diary, today I looked for my family.\n');
  const s = await refuses(p, /^later\.ged has no people in it, so it does not look like a GEDCOM family tree\./);
  writeFileSync(p, DEMO);
  const r = await s.call('search_people', { query: 'Sullivan' });
  assert.equal(r.isError, false, r.text);
  assert.ok(r.data.total > 0);
});

test('other things people pick: a photo, random bytes, a GEDCOM with sources but no people', async () => {
  await refuses(put('photo.jpg', JPG), /^photo\.jpg has no people in it/);
  await refuses(put('noise.ged', Buffer.from(Array.from({ length: 20_000 }, (_, i) => (i * 7919 + (i >> 3)) & 255))), /^noise\.ged has no people in it/);
  await refuses(put('sources-only.ged', '0 HEAD\n1 CHAR UTF-8\n0 @S1@ SOUR\n1 TITL Parish register\n0 TRLR\n'), /^sources-only\.ged has no people in it/);
});

test('a tree too large for the memory the process was given is refused, not left to crash it', { timeout: 60_000 }, async () => {
  // 20,000 synthetic people is about 3.5 MB of GEDCOM. With a 64 MB heap, importing it would run out of memory
  // and kill the process with no message.
  const p = put('large.ged', generateGedcom(20_000));
  let stderr = '';
  const c = new Client({ name: 'recordsift-test', version: '0.0.0' });
  const t = new StdioClientTransport({
    command: process.execPath,
    args: ['--max-old-space-size=64', '--disable-warning=ExperimentalWarning', new URL('../src/mcp/server.ts', import.meta.url).pathname],
    env: { RECORDSIFT_DB: p, PATH: process.env.PATH ?? '' },
    stderr: 'pipe',
  });
  t.stderr?.on('data', (d) => { stderr += String(d); });
  await c.connect(t);
  clients.push(c);
  // If the server dies, show its own output: the reason is there, not in the client's "Connection closed".
  const r = await c.callTool({ name: 'search_people', arguments: { query: 'Sullivan' } }).catch((err) => { throw new Error(`${err.message}\nserver stderr:\n${stderr.slice(-2000)}`); });
  const e = (r.structuredContent as any).error;
  assert.equal(e.code, 'no_database');
  assert.match(e.message, /^large\.ged holds a [\d.]+ MB family tree, which is more than this computer's memory allows the extension to load( \(about [\d.]+ MB\))?\. Export a smaller branch/);
  assert.doesNotMatch(stderr, /heap out of memory/);
});
