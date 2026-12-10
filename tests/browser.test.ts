// The browser build runs the same core and the same route table as the Node server, against SQLite compiled
// to WebAssembly. These tests run that stack under Node and compare it, request by request, with node:sqlite.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { openDb, type Db } from '../src/core/db.ts';
import { sha256Hex } from '../src/core/gedcom.ts';
import { createBackend, type Backend } from '../web/src/local/backend.ts';
import { exportDb, importDb, memoryDb, wrapDb } from '../web/src/local/sqlite.ts';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const host = { demoFile: () => fixture('demo.ged'), storage: () => ({ databasePath: 'test', explanation: 'test', networkFeatures: 'test' }) };

let sqlite3: Sqlite3Static;
let wasmDb: Db;
let nodeDb: Db;
let wasm: Backend;
let node: Backend;
before(async () => {
  sqlite3 = await sqlite3InitModule();
  wasmDb = wrapDb(sqlite3, memoryDb(sqlite3));
  nodeDb = openDb(':memory:');
  wasm = createBackend(wasmDb, host);
  node = createBackend(nodeDb, host);
});

/** Timestamps and random preview ids differ between two runs by design; everything else must match. */
const stable = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x) => (k === 'importedAt' || k === 'previewId' ? '[varies]' : x)));

/** Sends one request to both backends, requires identical answers, and returns the answer. */
async function both(method: string, path: string, body?: Uint8Array | string, headers?: Record<string, string>): Promise<{ status: number; body: any }> {
  const [a, b] = [await node({ method, path, body, headers }), await wasm({ method, path, body, headers })];
  assert.deepEqual(stable(b), stable(a), `${method} ${path} differs between node:sqlite and sqlite-wasm`);
  return a as { status: number; body: any };
}

async function importFile(name: string): Promise<string> {
  const bytes = fixture(name);
  const [pa, pb] = [await node({ method: 'POST', path: '/api/import/preview', body: bytes, headers: { 'X-File-Name': name } }), await wasm({ method: 'POST', path: '/api/import/preview', body: bytes, headers: { 'X-File-Name': name } })];
  assert.equal(pa.status, 200);
  assert.deepEqual(stable(pb), stable(pa), `preview of ${name} differs`);
  const commit = (be: Backend, p: any) => be({ method: 'POST', path: '/api/import/commit', body: JSON.stringify({ previewId: p.body.previewId, name }) });
  const [ca, cb] = [await commit(node, pa), await commit(wasm, pb)] as { status: number; body: any }[];
  assert.equal(ca.status, 200);
  assert.deepEqual(stable(cb), stable(ca), `commit of ${name} differs`);
  assert.equal(ca.body.id, `ds_${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}`, 'dataset id comes from the SHA-256 of the file bytes');
  return ca.body.id;
}

test('SHA-256 matches node:crypto for every padding boundary, for text, and for a large buffer', () => {
  const ref = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  for (let n = 0; n <= 260; n++) { const b = randomBytes(n); assert.equal(sha256Hex(b), ref(b), `length ${n}`); }
  for (const s of ['Zoë Łucja Ní Bhriain', 'Göteborg, Sweden', '\u{1F600} astral', 'lone surrogate \ud800 end']) assert.equal(sha256Hex(s), ref(s));
  const big = randomBytes(3_000_001);
  assert.equal(sha256Hex(big), ref(big));
});

test('every fixture imports to the same dataset id, summary and warnings in both databases', async () => {
  for (const name of ['demo.ged', 'gedcom7.ged', 'hostile.ged', 'malformed.ged', 'name-variants.ged']) await importFile(name);
  const list = await both('GET', '/api/datasets');
  assert.equal(list.body.length, 5);
});

test('the demo family answers every read endpoint identically', async () => {
  const p = await both('POST', '/api/demo/preview');
  assert.equal(p.status, 200);
  for (const be of [node, wasm]) {
    const again = await be({ method: 'POST', path: '/api/demo/preview' }) as { body: any };
    assert.equal((await be({ method: 'POST', path: '/api/import/commit', body: JSON.stringify({ previewId: again.body.previewId }) })).status, 200);
  }
  assert.equal((await both('GET', '/api/datasets/demo')).status, 200);
  const ids = (nodeDb.prepare(`SELECT id FROM persons WHERE dataset_id = 'demo' ORDER BY id`).all() as { id: string }[]).map((r) => r.id);
  assert.deepEqual((wasmDb.prepare(`SELECT id FROM persons WHERE dataset_id = 'demo' ORDER BY id`).all() as { id: string }[]).map((r) => r.id), ids);
  assert.ok(ids.length > 10);
  const enc = encodeURIComponent;
  for (const q of ['dataset=demo', 'dataset=demo&q=a', 'dataset=demo&q=sul&birthYear=1850&tolerance=20&includeUnknown=1', 'dataset=demo&q=~sulivan', 'dataset=demo&q=mary&phonetic=1', 'dataset=demo&place=cork']) {
    assert.equal((await both('GET', `/api/search?${q}`)).status, 200, q);
  }
  for (const id of ids) {
    assert.equal((await both('GET', `/api/person/${enc(id)}`)).status, 200);
    assert.equal((await both('GET', `/api/graph?focus=${enc(id)}&up=3&down=2`)).status, 200);
    assert.equal((await both('GET', `/api/timeline?person=${enc(id)}&relatives=1`)).status, 200);
    assert.equal((await both('GET', `/api/evidence?person=${enc(id)}`)).status, 200);
    assert.equal((await both('GET', `/api/coverage?root=${enc(id)}&depth=4`)).status, 200);
    assert.equal((await both('GET', `/api/relationship?a=${enc(ids[0])}&b=${enc(id)}`)).status, 200);
  }
  assert.equal((await both('GET', '/api/research?dataset=demo')).status, 200);
  assert.equal((await both('GET', `/api/research?dataset=demo&root=${enc(ids[0])}&depth=5`)).status, 200);
  const places = await both('GET', '/api/places?dataset=demo');
  assert.ok(places.body.length > 0);
  assert.equal((await both('GET', '/api/person/demo%3Anobody')).status, 404);
  assert.equal((await both('GET', '/api/search')).status, 400);
  assert.equal((await both('GET', '/api/nothing')).status, 404);
});

test('writes behave the same: manual coordinates, settings, delete', async () => {
  const places = await both('GET', '/api/places?dataset=demo');
  const place = places.body.find((p: any) => p.lat === null) ?? places.body[0];
  const path = `/api/places/${encodeURIComponent(place.id)}`;
  assert.equal((await both('PUT', path, JSON.stringify({ lat: 51.9, lon: -8.47, basis: 'Parish register names the townland' }))).status, 200);
  assert.equal((await both('GET', '/api/places?dataset=demo')).body.find((p: any) => p.id === place.id).lat, 51.9);
  assert.equal((await both('PUT', path, JSON.stringify({ clear: true }))).status, 200);
  assert.equal((await both('PUT', path, 'not json')).status, 400);
  assert.equal((await both('GET', '/api/settings')).body.geocodingEnabled, false);
  assert.equal((await both('DELETE', '/api/geocode/cache')).status, 200);
  const before = (await both('GET', '/api/datasets')).body as { id: string; name: string }[];
  const victim = before.find((d) => d.id !== 'demo')!;
  assert.equal((await both('DELETE', `/api/datasets/${victim.id}`, JSON.stringify({ confirmName: 'wrong' }))).status, 400);
  assert.equal((await both('DELETE', `/api/datasets/${victim.id}`, JSON.stringify({ confirmName: victim.name }))).body.deleted, true);
  assert.equal((await both('GET', '/api/datasets')).body.length, before.length - 1);
});

test('place lookup cannot be switched on or reach the network without a server', async () => {
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (() => { fetched++; return Promise.reject(new Error('blocked')); }) as typeof fetch;
  try {
    const on = await wasm({ method: 'PUT', path: '/api/settings', body: JSON.stringify({ geocodingEnabled: true }) }) as { status: number; body: any };
    assert.equal(on.status, 403);
    assert.match(on.body.error.message, /desktop app/);
    assert.equal(((await wasm({ method: 'GET', path: '/api/settings' })) as { body: any }).body.geocodingEnabled, false);
    const place = ((await wasm({ method: 'GET', path: '/api/places?dataset=demo' })) as { body: any }).body[0];
    const look = await wasm({ method: 'POST', path: '/api/geocode/lookup', body: JSON.stringify({ placeId: place.id, query: 'Cork, Ireland' }) });
    assert.equal(look.status, 403);
    assert.equal(fetched, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('an oversized upload is refused before it is parsed', async () => {
  const r = await wasm({ method: 'POST', path: '/api/import/preview', body: new Uint8Array(0) });
  assert.equal(r.status, 400);
  const big = { method: 'POST', path: '/api/import/commit', body: new Uint8Array(70 * 1024) };
  assert.equal((await wasm(big)).status, 413);
});

test('the saved copy is an ordinary SQLite file: it restores in the browser stack and opens in node:sqlite', async () => {
  const raw = memoryDb(sqlite3);
  const source = wrapDb(sqlite3, raw);
  const be = createBackend(source, host);
  const p = await be({ method: 'POST', path: '/api/demo/preview' }) as { body: any };
  await be({ method: 'POST', path: '/api/import/commit', body: JSON.stringify({ previewId: p.body.previewId }) });
  const expected = stable((await be({ method: 'GET', path: '/api/datasets/demo' })).body);
  const bytes = exportDb(sqlite3, raw);
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 15)), 'SQLite format 3');

  const restored = createBackend(wrapDb(sqlite3, importDb(sqlite3, bytes)), host);
  assert.deepEqual(stable((await restored({ method: 'GET', path: '/api/datasets/demo' })).body), expected);
  // The restored copy accepts writes (the buffer is resizeable).
  const again = await restored({ method: 'POST', path: '/api/import/preview', body: fixture('gedcom7.ged'), headers: { 'x-file-name': 'gedcom7.ged' } }) as { status: number; body: any };
  assert.equal((await restored({ method: 'POST', path: '/api/import/commit', body: JSON.stringify({ previewId: again.body.previewId, name: 'seven' }) })).status, 200);

  const dir = mkdtempSync(join(tmpdir(), 'recordsift-browser-'));
  try {
    const file = join(dir, 'saved.sqlite');
    writeFileSync(file, bytes);
    const native = new DatabaseSync(file, { readOnly: true });
    assert.equal((native.prepare('SELECT count(*) AS n FROM persons').get() as { n: number }).n, (source.prepare('SELECT count(*) AS n FROM persons').get() as { n: number }).n);
    native.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }

  assert.throws(() => importDb(sqlite3, new TextEncoder().encode('this is not a database, it is a sentence that is long enough')));
});

test('the statement cache survives many distinct statements and reports syntax errors at prepare time', () => {
  const db = wrapDb(sqlite3, memoryDb(sqlite3));
  db.exec('CREATE TABLE t (a INTEGER PRIMARY KEY, b TEXT)');
  for (let i = 0; i < 900; i++) assert.equal(Number(db.prepare(`INSERT INTO t (b) VALUES ('v${i}')`).run().lastInsertRowid), i + 1);
  assert.equal(db.prepare('SELECT b FROM t WHERE a = ?').get(900)!.b, 'v899');
  assert.equal(db.prepare('SELECT b FROM t WHERE a = ?').get(5000), undefined);
  assert.equal(Number(db.prepare('DELETE FROM t WHERE a > ?').run(450).changes), 450);
  assert.equal(db.prepare('SELECT b FROM t WHERE a < ? ORDER BY a').all(3).length, 2);
  assert.throws(() => db.prepare('SELEC nonsense'));
});
