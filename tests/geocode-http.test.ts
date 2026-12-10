// Place lookup over HTTP. The app is built with a fake fetcher; nothing here touches the network.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/server/http.ts';
import { openDb, commitImport } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import { RateQueue } from '../src/core/geocode.ts';
import * as S from '../src/core/service.ts';

const db = openDb(':memory:');
commitImport(db, parseGedcom(readFileSync(new URL('../fixtures/demo.ged', import.meta.url)), 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
const galway = S.listPlaces(db, 'demo').find((p) => p.raw === 'Galway, Ireland')!;
S.setPlaceCoordinates(db, galway.id, null);

const outbound: string[] = [];
const logs: string[] = [];
const app = createApp({
  db,
  geocoder: {
    queue: new RateQueue(0),
    log: (l) => logs.push(l),
    fetcher: async (url) => {
      outbound.push(url);
      return new Response(JSON.stringify([
        { osm_type: 'relation', osm_id: 501, lat: '53.2744', lon: '-9.0490', display_name: 'Galway, County Galway, Connacht, Ireland', category: 'boundary', type: 'administrative', address: { country: 'Ireland', country_code: 'ie' } },
        { osm_type: 'node', osm_id: 502, lat: '42.98', lon: '-74.03', display_name: 'Galway, Saratoga County, New York, United States', category: 'place', type: 'village', address: { country: 'United States', country_code: 'us' } },
      ]));
    },
  },
});
let port = 0;
before(async () => {
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  port = (app.server.address() as AddressInfo).port;
  app.allowPort(port);
});
after(() => app.server.close());

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'x-recordsift-client': '1', ...(payload ? { 'content-length': String(Buffer.byteLength(payload)) } : {}), ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode!, body: t.startsWith('{') || t.startsWith('[') ? JSON.parse(t) : t }); });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('settings default to off, and lookup is refused with 403 until the user turns it on', async () => {
  const s = await call('GET', '/api/settings');
  assert.equal(s.status, 200);
  assert.equal(s.body.geocodingEnabled, false);
  assert.equal(s.body.geocoding.host, 'nominatim.openstreetmap.org');
  const r = await call('POST', '/api/geocode/lookup', { placeId: galway.id, query: 'Galway, Ireland' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'geocode_disabled');
  assert.equal(outbound.length, 0);
});

test('geocode endpoints keep the host, origin, client-header and cross-site checks', async () => {
  const body = { placeId: galway.id, query: 'Galway' };
  assert.equal((await call('POST', '/api/geocode/lookup', body, { host: 'evil.example:80' })).status, 403);
  assert.equal((await call('POST', '/api/geocode/lookup', body, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/geocode/lookup', body, { 'x-recordsift-client': '' })).status, 403);
  assert.equal((await call('PUT', '/api/settings', { geocodingEnabled: true }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call('PUT', '/api/settings', { geocodingEnabled: true }, { 'x-recordsift-client': '' })).status, 403);
  assert.equal((await call('GET', '/api/settings')).body.geocodingEnabled, false, 'a refused request must not flip the switch');
  assert.equal(outbound.length, 0);
});

test('opt in, look up, reject one candidate, accept another, undo', async () => {
  assert.equal((await call('PUT', '/api/settings', { geocodingEnabled: 'yes' })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { geocodingEnabled: true })).body.geocodingEnabled, true);

  const first = await call('POST', '/api/geocode/lookup', { placeId: galway.id, query: 'Galway, Ireland' });
  assert.equal(first.status, 200);
  assert.equal(first.body.cached, false);
  assert.equal(first.body.candidates.length, 2);
  assert.equal(first.body.candidates[1].countryCheck, 'mismatch');
  assert.equal(outbound.length, 1);
  assert.equal(new URL(outbound[0]).hostname, 'nominatim.openstreetmap.org');

  const second = await call('POST', '/api/geocode/lookup', { placeId: galway.id, query: 'Galway, Ireland' });
  assert.equal(second.body.cached, true);
  assert.equal(outbound.length, 1, 'served from cache');

  const pick = { placeId: galway.id, query: 'Galway, Ireland' };
  assert.equal((await call('POST', '/api/geocode/reject', { ...pick, osmType: 'node', osmId: 502 })).status, 200);
  const third = await call('POST', '/api/geocode/lookup', pick);
  assert.deepEqual(third.body.candidates.map((c: any) => c.osmId), [501]);
  assert.equal(third.body.rejectedCount, 1);

  // Coordinates sent by a client are ignored: the schema has no lat/lon, the cache is the source.
  const ok = await call('POST', '/api/geocode/accept', { ...pick, osmType: 'relation', osmId: 501, lat: 0, lon: 0 });
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.lat, ok.body.lon, ok.body.coordSource], [53.2744, -9.049, 'geocoder']);
  assert.match(ok.body.coordBasis, /OpenStreetMap Nominatim.*Galway, Ireland.*OSM relation 501/);
  const listed = (await call('GET', '/api/places?dataset=demo')).body.find((p: any) => p.id === galway.id);
  assert.equal(listed.coordSource, 'geocoder');

  const hist = (await call('GET', `/api/geocode/decisions?place=${encodeURIComponent(galway.id)}`)).body;
  assert.deepEqual(hist.map((d: any) => d.decision), ['accepted', 'rejected']);

  const undo = await call('POST', '/api/geocode/undo', { placeId: galway.id });
  assert.deepEqual([undo.status, undo.body.lat, undo.body.coordSource], [200, null, null]);
  assert.equal(outbound.length, 1, 'accept, reject and undo send nothing');
});

test('errors are structured and server logs hold no place or query text', async () => {
  assert.equal((await call('POST', '/api/geocode/lookup', { placeId: 'demo:pl:missing', query: 'Galway' })).status, 404);
  assert.equal((await call('POST', '/api/geocode/lookup', { placeId: galway.id, query: 'x' })).status, 400);
  assert.equal((await call('POST', '/api/geocode/accept', { placeId: galway.id, query: 'Galway, Ireland', osmType: 'file', osmId: 1 })).status, 400);
  assert.equal((await call('POST', '/api/geocode/accept', { placeId: galway.id, query: 'never looked up', osmType: 'node', osmId: 1 })).body.error.code, 'geocode_invalid');
  const all = logs.join('\n');
  assert.ok(logs.length > 0);
  for (const secret of ['Galway', 'galway', 'Ireland', '53.27', 'q=']) assert.ok(!all.includes(secret), `log contains ${secret}`);
});

test('with lookup off the rest of the API is unaffected, and manual entry still works', async () => {
  await call('PUT', '/api/settings', { geocodingEnabled: false });
  assert.equal((await call('POST', '/api/geocode/lookup', { placeId: galway.id, query: 'Galway, Ireland' })).status, 403, 'even a cached query is refused when off');
  assert.equal((await call('GET', '/api/places?dataset=demo')).status, 200);
  const manual = await call('PUT', `/api/places/${encodeURIComponent(galway.id)}`, { lat: 53.27, lon: -9.05, basis: 'Parish register names the town' });
  assert.deepEqual([manual.status, manual.body.coordSource], [200, 'manual']);
  assert.match((await call('GET', '/api/storage')).body.networkFeatures, /off by default/);
});
