import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/http.ts';
import { openDb } from '../src/core/db.ts';
import { LIMITS } from '../src/core/gedcom.ts';

let port = 0;
const app = createApp({ db: openDb(':memory:') });
before(async () => {
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  port = (app.server.address() as AddressInfo).port;
  app.allowPort(port);
});
after(() => app.server.close());

function call(method: string, path: string, opts: { headers?: Record<string, string>; body?: Buffer | string } = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'x-recordsift-client': '1', ...(opts.body ? { 'content-length': String(Buffer.byteLength(opts.body)) } : {}), ...opts.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode!, body: t.startsWith('{') || t.startsWith('[') ? JSON.parse(t) : t }); });
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('rejects foreign Host (DNS rebinding), foreign Origin, missing client header, cross-site fetches', async () => {
  assert.equal((await call('GET', '/api/datasets', { headers: { host: 'evil.example:80' } })).status, 403);
  assert.equal((await call('GET', '/api/datasets', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('GET', '/api/datasets', { headers: { 'x-recordsift-client': '' } })).status, 403);
  assert.equal((await call('GET', '/api/datasets', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('GET', '/api/datasets', { headers: { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' } })).status, 200);
});

test('import preview writes nothing until commit; re-import is detected', async () => {
  const ged = readFileSync(new URL('../fixtures/demo.ged', import.meta.url));
  const prev = await call('POST', '/api/import/preview', { body: ged, headers: { 'x-file-name': 'family.ged' } });
  assert.equal(prev.status, 200);
  assert.equal(prev.body.summary.stats.people, 30);
  assert.equal(prev.body.existing, null);
  assert.deepEqual((await call('GET', '/api/datasets')).body, [], 'preview did not persist anything');
  const commit = await call('POST', '/api/import/commit', { body: JSON.stringify({ previewId: prev.body.previewId, name: 'My tree' }) });
  assert.equal(commit.status, 200);
  assert.equal(commit.body.stats.people, 30);
  const again = await call('POST', '/api/import/preview', { body: ged, headers: { 'x-file-name': 'family.ged' } });
  assert.equal(again.body.existing.name, 'My tree');
  const reuse = await call('POST', '/api/import/commit', { body: JSON.stringify({ previewId: prev.body.previewId }) });
  assert.equal(reuse.status, 404, 'a preview can only be committed once');
});

test('search: a "~" query prefix asks for similar spellings', async () => {
  const ds = (await call('GET', '/api/datasets')).body[0].id;
  const plain = await call('GET', `/api/search?dataset=${ds}&q=Novak`);
  assert.equal(plain.body.total, 0);
  const similar = await call('GET', `/api/search?dataset=${ds}&q=${encodeURIComponent('~Novak')}&phonetic=1`);
  assert.equal(similar.status, 200);
  assert.equal(similar.body.phonetic, true);
  assert.deepEqual(similar.body.results.map((r: any) => r.person.name), ['Łucja Nowak']);
  assert.match(similar.body.results[0].matchReasons[0], /^sounds like/);
});

test('similar-spelling search over HTTP', async () => {
  const ds = (await call('GET', '/api/datasets')).body[0].id;
  const exact = await call('GET', `/api/search?dataset=${ds}&q=Lindquist`);
  assert.equal(exact.body.total, 0, 'plain search does not match a different spelling');
  const similar = await call('GET', `/api/search?dataset=${ds}&q=Lindquist&phonetic=1`);
  assert.ok(similar.body.results.some((r: any) => r.person.name === 'Søren Lindqvist'));
  assert.ok(similar.body.results.every((r: any) => r.matchReasons.join(' ').length > 0));
});

test('validation errors and not-found are structured', async () => {
  const bad = await call('GET', '/api/search?dataset=x&birthYear=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'invalid');
  const nf = await call('GET', '/api/person/nope');
  assert.equal(nf.status, 404);
  assert.equal(nf.body.error.code, 'not_found');
});

test('oversized upload is refused', async () => {
  const old = LIMITS.maxBytes;
  LIMITS.maxBytes = 1000;
  try {
    const r = await call('POST', '/api/import/preview', { body: Buffer.alloc(2000, 0x20) });
    assert.equal(r.status, 413);
  } finally { LIMITS.maxBytes = old; }
});

test('deleting a dataset requires typing its name', async () => {
  const list = (await call('GET', '/api/datasets')).body;
  const ds = list[0];
  assert.equal((await call('DELETE', `/api/datasets/${ds.id}`, { body: JSON.stringify({ confirmName: 'wrong' }) })).status, 400);
  const ok = await call('DELETE', `/api/datasets/${ds.id}`, { body: JSON.stringify({ confirmName: ds.name }) });
  assert.deepEqual([ok.status, ok.body], [200, { deleted: true }]);
});

test('malformed percent-encoding is a 400, not a 500', async () => {
  assert.equal((await call('GET', '/api/person/%E0%A4%A')).status, 400);
  assert.equal((await call('GET', '/%E0%A4%A.js')).status, 400);
});

test('static paths cannot escape the web directory', async () => {
  const r = await call('GET', '/..%2f..%2fpackage.json');
  assert.notEqual(r.status, 200, 'traversal must not serve files outside dist/web');
});
