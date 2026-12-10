// Place lookup core. Every test uses a fake fetcher; nothing here touches the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openDb, commitImport, deleteDataset } from '../src/core/db.ts';
import { parseGedcom } from '../src/core/gedcom.ts';
import * as S from '../src/core/service.ts';
import * as G from '../src/core/geocode.ts';

const demoBuf = readFileSync(new URL('../fixtures/demo.ged', import.meta.url));

const hit = (over: Record<string, unknown> = {}) => ({
  place_id: 1, osm_type: 'relation', osm_id: 1001, lat: '51.8985', lon: '-8.4756', display_name: 'Cork, County Cork, Munster, Ireland',
  category: 'boundary', type: 'administrative', address: { country: 'Ireland', country_code: 'ie' }, ...over,
});
const CORK_US = hit({ osm_id: 2002, osm_type: 'node', lat: '34.0', lon: '-82.0', display_name: 'Cork, Somewhere County, Georgia, United States', category: 'place', type: 'hamlet', address: { country: 'United States', country_code: 'us' } });

function setup(opts: { enabled?: boolean; body?: unknown; respond?: (url: string, init: RequestInit) => Promise<Response> | Response; geocoder?: G.GeocoderOptions } = {}) {
  const db = openDb(':memory:');
  commitImport(db, parseGedcom(demoBuf, 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
  const place = (raw: string) => {
    const p = S.listPlaces(db, 'demo').find((x) => x.raw === raw)!;
    S.setPlaceCoordinates(db, p.id, null); // tests start from a place without coordinates
    return p;
  };
  const calls: { url: string; init: RequestInit }[] = [];
  const logs: string[] = [];
  const fetcher: G.GeocodeFetcher = async (url, init) => {
    calls.push({ url, init });
    if (opts.respond) return opts.respond(url, init);
    return new Response(JSON.stringify(opts.body ?? [hit(), CORK_US]), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let t = 0;
  const sleeps: number[] = [];
  const clock: G.Clock = { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
  const queue = new G.RateQueue(1100, clock);
  const geo = G.createGeocoder(db, { fetcher, queue, log: (l) => logs.push(l), ...opts.geocoder });
  if (opts.enabled !== false) G.setSettings(db, { geocodingEnabled: true });
  return { db, geo, place, calls, logs, sleeps, clock, advance: (ms: number) => { t += ms; } };
}

test('lookup is off by default and refuses without sending anything', async () => {
  const s = setup({ enabled: false });
  assert.equal(G.getSettings(s.db).geocodingEnabled, false);
  const cork = s.place('Cork, Ireland');
  await assert.rejects(s.geo.lookup(cork.id, 'Cork, Ireland'), (e: G.GeocodeError) => e.code === 'disabled');
  assert.throws(() => s.geo.accept({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'relation', osmId: 1001 }), (e: G.GeocodeError) => e.code === 'disabled');
  assert.equal(s.calls.length, 0);
  assert.equal(S.listPlaces(s.db, 'demo').find((p) => p.id === cork.id)!.lat, null);
});

test('turning the switch off again stops lookups', async () => {
  const s = setup();
  G.setSettings(s.db, { geocodingEnabled: false });
  await assert.rejects(s.geo.lookup(s.place('Cork, Ireland').id, 'Cork'), (e: G.GeocodeError) => e.code === 'disabled');
  assert.equal(s.calls.length, 0);
});

test('the request goes only to the allowed host, with the identifying User-Agent and the edited query', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland');
  const r = await s.geo.lookup(cork.id, '  Cork,   Ireland ');
  assert.equal(s.calls.length, 1);
  const u = new URL(s.calls[0].url);
  assert.equal(u.origin, 'https://nominatim.openstreetmap.org');
  assert.equal(u.pathname, '/search');
  assert.equal(u.searchParams.get('q'), 'Cork, Ireland');
  assert.equal(u.searchParams.get('limit'), '5');
  assert.equal(u.searchParams.get('format'), 'jsonv2');
  const h = s.calls[0].init.headers as Record<string, string>;
  assert.equal(h['user-agent'], 'Recordsift/0.1 (+https://github.com/esbuilds/recordsift)');
  assert.equal(s.calls[0].init.redirect, 'error');
  assert.equal(r.query, 'Cork, Ireland');
  assert.equal(r.cached, false);
  assert.equal(r.candidates.length, 2);
  assert.deepEqual(
    { ...r.candidates[0] },
    { osmType: 'relation', osmId: 1001, displayName: 'Cork, County Cork, Munster, Ireland', type: 'boundary / administrative', lat: 51.8985, lon: -8.4756, country: 'Ireland', countryCode: 'ie', countryCheck: 'match', warning: null },
  );
});

test('allowlist: other hosts, plain http, ports and credentials are refused before the fetcher runs', async () => {
  for (const bad of ['https://evil.example/search', 'http://nominatim.openstreetmap.org/search', 'https://nominatim.openstreetmap.org:8443/search', 'https://user:pw@nominatim.openstreetmap.org/search', 'https://nominatim.openstreetmap.org.evil.example/search']) {
    assert.throws(() => G.assertAllowedUrl(new URL(bad)), (e: G.GeocodeError) => e.code === 'forbidden_host', bad);
    const s = setup({ geocoder: { endpoint: bad } });
    await assert.rejects(s.geo.lookup(s.place('Cork, Ireland').id, 'Cork'), (e: G.GeocodeError) => e.code === 'forbidden_host', bad);
    assert.equal(s.calls.length, 0, `${bad} must not be fetched`);
  }
  assert.doesNotThrow(() => G.assertAllowedUrl(new URL('https://nominatim.openstreetmap.org/search?q=x')));
});

test('rate limit: outbound requests start at least 1.1 seconds apart, one at a time', async () => {
  const starts: number[] = [];
  let active = 0, maxActive = 0;
  const s = setup({
    respond: async () => { active++; maxActive = Math.max(maxActive, active); starts.push(s.clock.now()); await Promise.resolve(); active--; return new Response('[]'); },
  });
  const cork = s.place('Cork, Ireland');
  await Promise.all(['a1', 'b2', 'c3'].map((q) => s.geo.lookup(cork.id, q)));
  assert.equal(s.calls.length, 3);
  assert.equal(maxActive, 1);
  assert.ok(starts[1] - starts[0] >= 1100 && starts[2] - starts[1] >= 1100, `starts ${starts}`);
  // After a quiet period the next request does not wait.
  s.advance(5000);
  const before = s.sleeps.length;
  await s.geo.lookup(cork.id, 'd4');
  assert.equal(s.sleeps.length, before);
});

test('rate limit: a long line of waiting lookups is refused instead of queued', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const s = setup({ respond: async () => { await gate; return new Response('[]'); } });
  const cork = s.place('Cork, Ireland');
  const first = Array.from({ length: G.LIMITS.maxQueued }, (_, i) => s.geo.lookup(cork.id, `query ${i}`));
  await assert.rejects(s.geo.lookup(cork.id, 'one too many'), (e: G.GeocodeError) => e.code === 'busy');
  release();
  await Promise.all(first);
});

test('cache: the same query is sent once, whatever its case or spacing, and empty answers are cached too', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland');
  await s.geo.lookup(cork.id, 'Cork, Ireland');
  const again = await s.geo.lookup(cork.id, 'cork,  IRELAND');
  assert.equal(s.calls.length, 1);
  assert.equal(again.cached, true);
  assert.equal(again.candidates.length, 2);
  // Two identical lookups started together still cause one request.
  await Promise.all([s.geo.lookup(cork.id, 'Galway'), s.geo.lookup(cork.id, 'Galway')]);
  assert.equal(s.calls.length, 2);

  const e = setup({ body: [] });
  const p = e.place('Cork, Ireland');
  assert.deepEqual((await e.geo.lookup(p.id, 'Nowhere at all')).candidates, []);
  assert.equal((await e.geo.lookup(p.id, 'Nowhere at all')).cached, true);
  assert.equal(e.calls.length, 1);
  assert.equal(G.getSettings(e.db).geocoding.cachedQueries, 1);
  assert.deepEqual(e.geo.clearCache(), { deleted: 1 });
});

test('provider errors are not cached and never carry the query', async () => {
  const secret = 'Zzyzx Farm, Private Lane';
  for (const respond of [
    () => new Response('slow down', { status: 429 }),
    () => new Response('<html>not json</html>'),
    () => new Response(JSON.stringify({ error: 'x' })),
    () => { throw new TypeError(`fetch failed for https://nominatim.openstreetmap.org/search?q=${secret}`); },
  ]) {
    const s = setup({ respond });
    const cork = s.place('Cork, Ireland');
    await assert.rejects(s.geo.lookup(cork.id, secret), (e: G.GeocodeError) => e.code === 'provider' && !e.message.includes('Zzyzx'));
    assert.equal(G.getSettings(s.db).geocoding.cachedQueries, 0);
    assert.ok(!s.logs.join('\n').includes('Zzyzx'));
  }
});

test('timeout and response size cap', async () => {
  const slow = setup({ respond: () => new Promise<Response>(() => {}), geocoder: { timeoutMs: 20 } });
  await assert.rejects(slow.geo.lookup(slow.place('Cork, Ireland').id, 'Cork'), (e: G.GeocodeError) => e.code === 'provider' && /did not answer/.test(e.message));
  assert.equal((slow.calls[0].init.signal as AbortSignal).aborted, true);

  const big = setup({ respond: () => new Response(JSON.stringify([hit({ display_name: 'x'.repeat(5000) })])), geocoder: { maxResponseBytes: 1000 } });
  await assert.rejects(big.geo.lookup(big.place('Cork, Ireland').id, 'Cork'), (e: G.GeocodeError) => e.code === 'provider' && /larger/.test(e.message));
  assert.equal(G.getSettings(big.db).geocoding.cachedQueries, 0);
});

test('response validation: malformed items are dropped, at most five kept, text is cleaned', () => {
  const many = Array.from({ length: 9 }, (_, i) => hit({ osm_id: 100 + i }));
  assert.equal(G.parseResponse(JSON.stringify(many)).length, 5);
  const out = G.parseResponse(JSON.stringify([
    hit({ lat: '', lon: '1' }), hit({ lat: '91', lon: '0' }), hit({ lat: 'abc' }), hit({ osm_id: 'x' }), hit({ osm_type: 'script' }), hit({ display_name: '' }), 'text', null,
    hit({ osm_id: 7, display_name: 'A\u0000B\nC', address: { country_code: 'IE' } }),
  ]));
  assert.equal(out.length, 1);
  assert.equal(out[0].displayName, 'A B C');
  assert.equal(out[0].countryCode, 'ie');
  assert.equal(out[0].country, null);
  assert.throws(() => G.parseResponse('{'), (e: G.GeocodeError) => e.code === 'provider');
});

test('plausibility: a candidate in a different country from the place text is flagged', async () => {
  const s = setup();
  const r = await s.geo.lookup(s.place('Cork, Ireland').id, 'Cork');
  assert.equal(r.expectedCountry, 'Ireland');
  assert.equal(r.candidates[0].countryCheck, 'match');
  assert.equal(r.candidates[1].countryCheck, 'mismatch');
  assert.match(r.candidates[1].warning!, /ends in "Ireland".*United States/);

  const c = (country: string | null, countryCode: string | null) => ({ country, countryCode });
  assert.equal(G.checkCountry('Boston, Suffolk, Massachusetts, USA', c('United States', 'us')).countryCheck, 'match');
  assert.equal(G.checkCountry('Boston, Suffolk, Massachusetts, U.S.A.', c('United Kingdom', 'gb')).countryCheck, 'mismatch');
  assert.equal(G.checkCountry('Göteborg, Sweden', c('Sweden', 'se')).countryCheck, 'match');
  assert.equal(G.checkCountry('Göteborg, Sverige', c('Norway', 'no')).countryCheck, 'mismatch');
  assert.equal(G.checkCountry('London, England', c('United Kingdom', 'gb')).countryCheck, 'match');
  assert.equal(G.checkCountry('Cork, Ireland', c(null, null)).countryCheck, 'mismatch');
  // No recognised country at the end of the place text: nothing to compare, and no false alarm.
  assert.equal(G.checkCountry('Springfield', c('United States', 'us')).countryCheck, 'unchecked');
  assert.equal(G.checkCountry('Lagos, Nigeria', c('Nigeria', 'ng')).countryCheck, 'match');
  assert.equal(G.checkCountry('Lagos, Nigeria', c('Portugal', 'pt')).countryCheck, 'unchecked');
});

test('nothing is applied until the user accepts; accept records provider, query, OSM id and date', async () => {
  const s = setup({ geocoder: { today: () => new Date('2026-03-04T05:06:07Z') } });
  const cork = s.place('Cork, Ireland');
  await s.geo.lookup(cork.id, 'Cork, Ireland');
  assert.equal(S.listPlaces(s.db, 'demo').find((p) => p.id === cork.id)!.lat, null, 'lookup alone changes nothing');

  const saved = s.geo.accept({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'relation', osmId: 1001 });
  assert.equal(s.calls.length, 1, 'accept sends nothing');
  assert.equal(saved.coordSource, 'geocoder');
  assert.deepEqual([saved.lat, saved.lon], [51.8985, -8.4756]);
  for (const part of ['OpenStreetMap Nominatim', 'Query: "Cork, Ireland"', 'OSM relation 1001', '2026-03-04']) assert.ok(saved.coordBasis!.includes(part), part);

  const d = s.geo.decisions(cork.id);
  assert.equal(d.length, 1);
  assert.deepEqual([d[0].decision, d[0].provider, d[0].query, d[0].decidedAt, d[0].undoneAt], ['accepted', 'nominatim', 'Cork, Ireland', '2026-03-04T05:06:07.000Z', null]);
  assert.equal(d[0].candidate.osmId, 1001);

  // A second accept must not silently replace coordinates.
  assert.throws(() => s.geo.accept({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'node', osmId: 2002, acknowledgeMismatch: true }), (e: G.GeocodeError) => e.code === 'invalid');

  // Undo clears the coordinates and keeps the history.
  const undone = s.geo.undo(cork.id);
  assert.deepEqual([undone.lat, undone.lon, undone.coordSource, undone.coordBasis], [null, null, null, null]);
  assert.ok(s.geo.decisions(cork.id)[0].undoneAt);
  assert.throws(() => s.geo.undo(cork.id), (e: G.GeocodeError) => e.code === 'invalid');
});

test('accept takes coordinates from the cache only, and a mismatch needs explicit acknowledgement', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland');
  assert.throws(() => s.geo.accept({ placeId: cork.id, query: 'Cork', osmType: 'relation', osmId: 1001 }), /not in the lookup cache/);
  await s.geo.lookup(cork.id, 'Cork');
  assert.throws(() => s.geo.accept({ placeId: cork.id, query: 'Cork', osmType: 'way', osmId: 999 }), /not in the lookup cache/);
  assert.throws(() => s.geo.accept({ placeId: cork.id, query: 'Cork', osmType: 'node', osmId: 2002 }), /Country mismatch/);
  const saved = s.geo.accept({ placeId: cork.id, query: 'Cork', osmType: 'node', osmId: 2002, acknowledgeMismatch: true });
  assert.match(saved.coordBasis!, /despite a country mismatch/);
  assert.throws(() => s.geo.accept({ placeId: 'demo:pl:nope', query: 'Cork', osmType: 'node', osmId: 2002 }), (e: G.GeocodeError) => e.code === 'not_found');
});

test('a rejected candidate is not suggested for that place again, but still is for other places', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland'), galway = s.place('Galway, Ireland');
  await s.geo.lookup(cork.id, 'Cork');
  s.geo.reject({ placeId: cork.id, query: 'Cork', osmType: 'node', osmId: 2002 });
  const r = await s.geo.lookup(cork.id, 'Cork');
  assert.deepEqual(r.candidates.map((c) => c.osmId), [1001]);
  assert.equal(r.rejectedCount, 1);
  assert.equal(s.calls.length, 1);
  assert.equal((await s.geo.lookup(galway.id, 'Cork')).candidates.length, 2);
  const d = s.geo.decisions(cork.id);
  assert.deepEqual([d[0].decision, d[0].candidate.osmId, d[0].provider, d[0].query], ['rejected', 2002, 'nominatim', 'Cork']);
  assert.equal(S.listPlaces(s.db, 'demo').find((p) => p.id === cork.id)!.lat, null);

  assert.deepEqual(s.geo.restoreRejected(cork.id), { placeId: cork.id, restored: 1 });
  assert.equal((await s.geo.lookup(cork.id, 'Cork')).candidates.length, 2);
});

test('logs never contain place text, query text or coordinates', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland');
  await s.geo.lookup(cork.id, 'Cork, Ireland');
  s.geo.accept({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'relation', osmId: 1001 });
  s.geo.undo(cork.id);
  s.geo.reject({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'node', osmId: 2002 });
  const all = s.logs.join('\n');
  assert.ok(s.logs.length >= 2, 'outbound requests are logged');
  assert.match(all, /nominatim\.openstreetmap\.org/);
  for (const secret of ['Cork', 'cork', 'Ireland', 'Munster', '51.8985', '8.4756', 'q=']) assert.ok(!all.includes(secret), `log contains ${secret}`);
});

test('re-import keeps accepted coordinates; deleting the dataset removes lookup history and its cached answers', async () => {
  const s = setup();
  const cork = s.place('Cork, Ireland');
  await s.geo.lookup(cork.id, 'Cork, Ireland');
  s.geo.accept({ placeId: cork.id, query: 'Cork, Ireland', osmType: 'relation', osmId: 1001 });
  commitImport(s.db, parseGedcom(demoBuf, 'demo.ged', 'demo'), { id: 'demo', name: 'Demo', kind: 'demo' });
  const kept = S.listPlaces(s.db, 'demo').find((p) => p.id === cork.id)!;
  assert.deepEqual([kept.lat, kept.coordSource], [51.8985, 'geocoder']);
  assert.equal(s.geo.decisions(cork.id).length, 1);

  deleteDataset(s.db, 'demo');
  const count = (t: string) => Number((s.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n);
  assert.equal(count('geocode_decision'), 0);
  assert.equal(count('geocode_cache'), 0);
});
