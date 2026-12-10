// Opt-in place lookup. See docs/GEOCODING.md for the data flow.
//
// Rules this module enforces:
// - Off by default. Nothing is sent unless the `geocoding_enabled` setting is on AND the user asks
//   for one place, with query text they have seen and can edit.
// - Only https://nominatim.openstreetmap.org is ever contacted (hard-coded allowlist, no redirects).
// - Nominatim usage policy (https://operations.osmfoundation.org/policies/nominatim/): at most one
//   request per second through one queue, an identifying User-Agent, cached answers, no bulk or
//   automatic lookups, no autocomplete.
// - A match is never applied on its own. The user accepts or rejects each candidate; both are recorded.
// - Log lines never contain place text, query text or coordinates.
import { z } from 'zod';
import { norm, tx, getSetting, setSetting, type Db } from './db.ts';
import { rowToPlace } from './service.ts';

export const PROVIDER = 'nominatim';
export const ALLOWED_HOST = 'nominatim.openstreetmap.org';
export const ENDPOINT = `https://${ALLOWED_HOST}/search`;
export const USER_AGENT = 'Recordsift/0.1 (+https://github.com/esbuilds/recordsift)';
export const POLICY_URL = 'https://operations.osmfoundation.org/policies/nominatim/';
export const ATTRIBUTION = 'Lookup data © OpenStreetMap contributors, ODbL 1.0';
export const LIMITS = { minIntervalMs: 1100, timeoutMs: 10_000, maxResponseBytes: 256 * 1024, maxCandidates: 5, maxQueryChars: 200, maxQueued: 5 };

const SETTING_KEY = 'geocoding_enabled';

export type GeocodeErrorCode = 'disabled' | 'invalid' | 'not_found' | 'busy' | 'provider' | 'forbidden_host';
export class GeocodeError extends Error {
  code: GeocodeErrorCode;
  constructor(code: GeocodeErrorCode, message: string) { super(message); this.code = code; }
}

/** Same shape as the global `fetch`, so tests can pass a fake and never touch the network. */
export type GeocodeFetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface GeocodeCandidate {
  osmType: 'node' | 'way' | 'relation';
  osmId: number;
  displayName: string;
  type: string | null; // provider's category and type, e.g. "place / village"
  lat: number;
  lon: number;
  country: string | null;
  countryCode: string | null; // ISO 3166-1 alpha-2, lowercase
}
export type CountryCheck = 'match' | 'mismatch' | 'unchecked';
export interface CheckedCandidate extends GeocodeCandidate { countryCheck: CountryCheck; warning: string | null }
export interface LookupResult {
  placeId: string;
  query: string; // exactly what was (or would have been) sent
  provider: typeof PROVIDER;
  cached: boolean; // true: answered from this computer, nothing was sent
  fetchedAt: string;
  attribution: string;
  expectedCountry: string | null; // last component of the place text, when it names a known country
  candidates: CheckedCandidate[];
  rejectedCount: number; // candidates hidden because the user rejected them for this place
}
export interface GeocodingSettings {
  geocodingEnabled: boolean;
  geocoding: { provider: string; host: string; userAgent: string; policyUrl: string; attribution: string; cachedQueries: number };
}

// ---------- settings

export const geocodingEnabled = (db: Db) => getSetting(db, SETTING_KEY) === '1';

export function getSettings(db: Db): GeocodingSettings {
  const n = (db.prepare('SELECT count(*) AS n FROM geocode_cache').get() as { n: number }).n;
  return {
    geocodingEnabled: geocodingEnabled(db),
    geocoding: { provider: 'OpenStreetMap Nominatim', host: ALLOWED_HOST, userAgent: USER_AGENT, policyUrl: POLICY_URL, attribution: ATTRIBUTION, cachedQueries: Number(n) },
  };
}

export function setSettings(db: Db, s: { geocodingEnabled: boolean }): GeocodingSettings {
  setSetting(db, SETTING_KEY, s.geocodingEnabled ? '1' : '0');
  return getSettings(db);
}

// ---------- allowlist

/** Throws unless the URL is plain HTTPS to the one allowed host on the default port, with no credentials. */
export function assertAllowedUrl(u: URL): void {
  if (u.protocol !== 'https:' || u.hostname !== ALLOWED_HOST || u.port !== '' || u.username !== '' || u.password !== '') {
    throw new GeocodeError('forbidden_host', `Place lookup may only contact https://${ALLOWED_HOST}.`);
  }
}

// ---------- rate limit

export interface Clock { now: () => number; sleep: (ms: number) => Promise<void> }
const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * One job at a time, and at least `minIntervalMs` between the starts of two outbound requests.
 * A job calls `throttle()` just before it sends, so a job that turns out to be a cache hit costs no slot.
 */
export class RateQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private last = -Infinity;
  private waiting = 0;
  private minIntervalMs: number;
  private clock: Clock;
  private maxQueued: number;
  constructor(minIntervalMs = LIMITS.minIntervalMs, clock: Clock = realClock, maxQueued = LIMITS.maxQueued) {
    this.minIntervalMs = minIntervalMs; this.clock = clock; this.maxQueued = maxQueued;
  }
  run<T>(job: (throttle: () => Promise<void>) => Promise<T>): Promise<T> {
    if (this.waiting >= this.maxQueued) return Promise.reject(new GeocodeError('busy', 'Too many lookups are waiting. Try again in a few seconds.'));
    this.waiting++;
    const throttle = async () => {
      const wait = this.last + this.minIntervalMs - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait);
      this.last = this.clock.now();
    };
    const next = this.tail.then(() => job(throttle)).finally(() => { this.waiting--; });
    this.tail = next.catch(() => {});
    return next;
  }
}

/** Shared by every geocoder in this process, so the one-per-second limit is global. */
const sharedQueue = new RateQueue();

// ---------- query and country helpers

/** The text that is sent: Unicode-normalised, control characters removed, whitespace collapsed. */
export function cleanQuery(q: string): string {
  return q.normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}
/** Cache key for a query. */
export const normaliseQuery = (q: string) => cleanQuery(q).toLowerCase();

const COUNTRY_NAMES: Record<string, string[]> = {
  us: ['usa', 'us', 'united states', 'united states of america', 'america'],
  gb: ['uk', 'united kingdom', 'great britain', 'britain', 'england', 'scotland', 'wales', 'northern ireland'],
  ie: ['ireland', 'eire', 'republic of ireland'],
  se: ['sweden', 'sverige'], no: ['norway', 'norge'], dk: ['denmark', 'danmark'], fi: ['finland', 'suomi'], is: ['iceland'],
  de: ['germany', 'deutschland'], fr: ['france'], es: ['spain', 'espana'], pt: ['portugal'], it: ['italy', 'italia'],
  nl: ['netherlands', 'the netherlands', 'holland', 'nederland'], be: ['belgium'], lu: ['luxembourg'],
  ch: ['switzerland', 'schweiz', 'suisse'], at: ['austria', 'osterreich'], pl: ['poland', 'polska'],
  cz: ['czech republic', 'czechia'], sk: ['slovakia'], hu: ['hungary'], ro: ['romania'], bg: ['bulgaria'], gr: ['greece'],
  hr: ['croatia'], rs: ['serbia'], si: ['slovenia'], ua: ['ukraine'], by: ['belarus'], ru: ['russia', 'russian federation'],
  lt: ['lithuania'], lv: ['latvia'], ee: ['estonia'], ca: ['canada'], mx: ['mexico'], br: ['brazil', 'brasil'],
  ar: ['argentina'], cl: ['chile'], cu: ['cuba'], jm: ['jamaica'], au: ['australia'], nz: ['new zealand'],
  za: ['south africa'], in: ['india'], cn: ['china'], jp: ['japan'], ph: ['philippines'], il: ['israel'], tr: ['turkey', 'turkiye'],
};
const COUNTRY_CODE = new Map<string, string>(Object.entries(COUNTRY_NAMES).flatMap(([code, names]) => names.map((n) => [n, code] as [string, string])));
const countryKey = (s: string) => norm(s).replace(/\./g, '').trim();

/** The last comma-separated component of the place text, and its country code when it names a known country. */
export function expectedCountry(placeText: string): { text: string; code: string | null } | null {
  const text = placeText.split(',').map((x) => x.trim()).filter(Boolean).at(-1);
  if (!text) return null;
  return { text, code: COUNTRY_CODE.get(countryKey(text)) ?? null };
}

/** Plausibility check: does the candidate's country agree with the country the place text ends in? */
export function checkCountry(placeText: string, c: Pick<GeocodeCandidate, 'country' | 'countryCode'>): { countryCheck: CountryCheck; warning: string | null } {
  const exp = expectedCountry(placeText);
  if (!exp) return { countryCheck: 'unchecked', warning: null };
  const sameName = !!c.country && countryKey(c.country) === countryKey(exp.text);
  if (exp.code == null) return { countryCheck: sameName ? 'match' : 'unchecked', warning: null };
  if (sameName || c.countryCode === exp.code) return { countryCheck: 'match', warning: null };
  return {
    countryCheck: 'mismatch',
    warning: `Country mismatch: the place text ends in "${exp.text}", but this result is in ${c.country ?? 'no country (for example open sea)'}.`,
  };
}

// ---------- response validation

const coord = (max: number) => z.union([z.number(), z.string().regex(/^-?\d{1,3}(\.\d+)?$/)]).transform(Number).pipe(z.number().min(-max).max(max));
const Hit = z.object({
  osm_type: z.enum(['node', 'way', 'relation']),
  osm_id: z.number().int().positive(),
  lat: coord(90), lon: coord(180),
  display_name: z.string().min(1),
  category: z.string().optional(), type: z.string().optional(),
  address: z.object({ country: z.string().optional(), country_code: z.string().optional() }).optional(),
});
const clip = (s: string | undefined, n: number) => (s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

/** Turns the provider's body into at most five plain candidates. Anything that does not validate is dropped. */
export function parseResponse(body: string): GeocodeCandidate[] {
  let data: unknown;
  try { data = JSON.parse(body); } catch { throw new GeocodeError('provider', 'The lookup service sent an answer that is not valid JSON.'); }
  if (!Array.isArray(data) || data.length > 50) throw new GeocodeError('provider', 'The lookup service sent an answer in an unexpected format.');
  const out: GeocodeCandidate[] = [];
  for (const item of data) {
    const r = Hit.safeParse(item);
    if (!r.success) continue;
    const h = r.data;
    const cc = clip(h.address?.country_code, 2).toLowerCase();
    out.push({
      osmType: h.osm_type, osmId: h.osm_id, displayName: clip(h.display_name, 300),
      type: [clip(h.category, 40), clip(h.type, 40)].filter(Boolean).join(' / ') || null,
      lat: h.lat, lon: h.lon,
      country: clip(h.address?.country, 80) || null, countryCode: /^[a-z]{2}$/.test(cc) ? cc : null,
    });
    if (out.length >= LIMITS.maxCandidates) break;
  }
  return out;
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (Number(res.headers.get('content-length') ?? 0) > max) throw new GeocodeError('provider', 'The lookup service sent a larger answer than expected. It was discarded.');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new GeocodeError('provider', 'The lookup service sent a larger answer than expected. It was discarded.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- geocoder

export interface GeocoderOptions {
  fetcher?: GeocodeFetcher;
  queue?: RateQueue;
  /** Log sink. Receives fixed wording plus counts and status codes only. */
  log?: (line: string) => void;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Exists so tests can prove the allowlist refuses other hosts. Anything but ENDPOINT's host is refused. */
  endpoint?: string;
  today?: () => Date;
}

const osmKey = (c: { osmType: string; osmId: number }) => `${c.osmType}/${c.osmId}`;
type CacheRow = { candidates: GeocodeCandidate[]; fetchedAt: string };

export function createGeocoder(db: Db, opts: GeocoderOptions = {}) {
  const fetcher: GeocodeFetcher = opts.fetcher ?? ((url, init) => fetch(url, init));
  const queue = opts.queue ?? sharedQueue;
  const log = opts.log ?? ((line: string) => console.log(line));
  const timeoutMs = opts.timeoutMs ?? LIMITS.timeoutMs;
  const maxBytes = opts.maxResponseBytes ?? LIMITS.maxResponseBytes;
  const endpoint = opts.endpoint ?? ENDPOINT;
  const today = opts.today ?? (() => new Date());

  const placeRow = (placeId: string) => {
    const r = db.prepare('SELECT * FROM places WHERE id = ?').get(placeId) as any;
    if (!r) throw new GeocodeError('not_found', 'No such place.');
    return r as { id: string; dataset_id: string; raw: string; lat: number | null; coord_source: string | null };
  };
  const requireEnabled = () => {
    if (!geocodingEnabled(db)) throw new GeocodeError('disabled', 'Online place lookup is turned off. Nothing was sent.');
  };
  const query = (raw: string) => {
    const q = cleanQuery(raw);
    if (q.length < 2 || q.length > LIMITS.maxQueryChars) throw new GeocodeError('invalid', `The query must be 2 to ${LIMITS.maxQueryChars} characters.`);
    return q;
  };
  const readCache = (key: string): CacheRow | null => {
    const r = db.prepare('SELECT response, fetched_at FROM geocode_cache WHERE provider = ? AND query = ?').get(PROVIDER, key) as { response: string; fetched_at: string } | undefined;
    return r ? { candidates: JSON.parse(r.response) as GeocodeCandidate[], fetchedAt: r.fetched_at } : null;
  };
  const rejectedKeys = (placeId: string) =>
    new Set((db.prepare(`SELECT osm_key FROM geocode_decision WHERE place_id = ? AND decision = 'rejected' AND undone_at IS NULL`).all(placeId) as { osm_key: string }[]).map((r) => r.osm_key));

  async function fetchCandidates(q: string): Promise<GeocodeCandidate[]> {
    const url = new URL(endpoint);
    url.search = new URLSearchParams({ q, format: 'jsonv2', limit: String(LIMITS.maxCandidates), addressdetails: '1', 'accept-language': 'en' }).toString();
    assertAllowedUrl(url); // before anything leaves this process
    log(`[recordsift] place lookup: sending one query (${q.length} characters) to ${ALLOWED_HOST}`);
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { ctl.abort(); reject(new GeocodeError('provider', `The lookup service did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)); }, timeoutMs);
    });
    const attempt = (async () => {
      let res: Response;
      try {
        res = await fetcher(url.href, {
          method: 'GET', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl.signal,
          headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
        });
      } catch {
        // The underlying error can carry the URL, and with it the query. Never pass it on.
        throw new GeocodeError('provider', 'The lookup service could not be reached. The rest of the app is not affected.');
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => {});
        log(`[recordsift] place lookup: ${ALLOWED_HOST} answered ${res.status}`);
        throw new GeocodeError('provider', res.status === 429 || res.status === 403
          ? `The lookup service is refusing requests for now (status ${res.status}). Wait before trying again.`
          : `The lookup service answered with status ${res.status}.`);
      }
      let body: string;
      try { body = await readCapped(res, maxBytes); } catch (e) {
        if (e instanceof GeocodeError) throw e;
        throw new GeocodeError('provider', 'The answer from the lookup service could not be read.');
      }
      const candidates = parseResponse(body);
      log(`[recordsift] place lookup: ${ALLOWED_HOST} answered 200 with ${candidates.length} usable result(s)`);
      return candidates;
    })();
    attempt.catch(() => {}); // a late failure after the timeout must not be an unhandled rejection
    try { return await Promise.race([attempt, timeout]); } finally { clearTimeout(timer); }
  }

  function present(place: { id: string; raw: string }, q: string, row: CacheRow, cached: boolean): LookupResult {
    const rejected = rejectedKeys(place.id);
    const exp = expectedCountry(place.raw);
    return {
      placeId: place.id, query: q, provider: PROVIDER, cached, fetchedAt: row.fetchedAt, attribution: ATTRIBUTION,
      expectedCountry: exp?.code ? exp.text : null,
      candidates: row.candidates.filter((c) => !rejected.has(osmKey(c))).map((c) => ({ ...c, ...checkCountry(place.raw, c) })),
      rejectedCount: row.candidates.filter((c) => rejected.has(osmKey(c))).length,
    };
  }

  /** One explicit lookup for one place. Served from the local cache when the same query was answered before. */
  async function lookup(placeId: string, rawQuery: string): Promise<LookupResult> {
    requireEnabled();
    const place = placeRow(placeId);
    const q = query(rawQuery);
    const key = normaliseQuery(q);
    const hit = readCache(key);
    if (hit) return present(place, q, hit, true);
    let cached = false;
    const row = await queue.run(async (throttle) => {
      const again = readCache(key); // an identical lookup may have finished while this one waited
      if (again) { cached = true; return again; }
      await throttle();
      requireEnabled(); // the switch may have been turned off while this waited
      const candidates = await fetchCandidates(q);
      const fresh: CacheRow = { candidates, fetchedAt: today().toISOString() };
      db.prepare('INSERT OR REPLACE INTO geocode_cache (provider, query, response, fetched_at) VALUES (?,?,?,?)').run(PROVIDER, key, JSON.stringify(candidates), fresh.fetchedAt);
      return fresh;
    });
    return present(place, q, row, cached);
  }

  type Pick1 = { placeId: string; query: string; osmType: GeocodeCandidate['osmType']; osmId: number };
  const cachedCandidate = (p: Pick1) => {
    const q = query(p.query);
    const row = readCache(normaliseQuery(q));
    const c = row?.candidates.find((x) => osmKey(x) === osmKey(p));
    return { q, row, c };
  };
  const insertDecision = (place: { id: string; dataset_id: string }, decision: 'accepted' | 'rejected', candidate: object, key: string, q: string, at: string) =>
    db.prepare('INSERT INTO geocode_decision (dataset_id, place_id, decision, candidate, osm_key, provider, query, query_key, decided_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(place.dataset_id, place.id, decision, JSON.stringify(candidate), key, PROVIDER, q, normaliseQuery(q), at);

  /** Applies a candidate the user chose. Coordinates come from the cached answer, never from the request. Sends nothing. */
  function accept(p: Pick1 & { acknowledgeMismatch?: boolean }) {
    requireEnabled();
    const place = placeRow(p.placeId);
    const { q, row, c } = cachedCandidate(p);
    if (!row || !c) throw new GeocodeError('invalid', 'That result is not in the lookup cache. Look the place up again.');
    if (place.lat != null) throw new GeocodeError('invalid', 'This place already has coordinates. Remove them before accepting a lookup result.');
    const check = checkCountry(place.raw, c);
    if (check.countryCheck === 'mismatch' && !p.acknowledgeMismatch) throw new GeocodeError('invalid', `${check.warning} Confirm that you have seen this before accepting.`);
    const at = today().toISOString();
    const basis = [
      `OpenStreetMap Nominatim lookup. Query: "${q}".`,
      `Match: OSM ${c.osmType} ${c.osmId} (${c.displayName.slice(0, 150)}).`,
      `Looked up ${row.fetchedAt.slice(0, 10)}, accepted by you ${at.slice(0, 10)}.`,
      check.countryCheck === 'mismatch' ? 'Accepted despite a country mismatch warning.' : '',
    ].filter(Boolean).join(' ').slice(0, 500);
    return tx(db, () => {
      db.prepare(`UPDATE places SET lat = ?, lon = ?, coord_basis = ?, coord_source = 'geocoder', updated_at = ? WHERE id = ?`).run(c.lat, c.lon, basis, at, place.id);
      insertDecision(place, 'accepted', { ...c, countryCheck: check.countryCheck, fetchedAt: row.fetchedAt }, osmKey(c), q, at);
      return rowToPlace(db.prepare('SELECT * FROM places WHERE id = ?').get(place.id));
    });
  }

  /** Remembers that this candidate is wrong for this place, so it is not suggested for it again. Sends nothing. */
  function reject(p: Pick1) {
    const place = placeRow(p.placeId);
    const { q, row, c } = cachedCandidate(p);
    const key = osmKey(p);
    const at = today().toISOString();
    return tx(db, () => {
      db.prepare(`DELETE FROM geocode_decision WHERE place_id = ? AND osm_key = ? AND decision = 'rejected'`).run(place.id, key);
      insertDecision(place, 'rejected', c ? { ...c, fetchedAt: row!.fetchedAt } : { osmType: p.osmType, osmId: p.osmId }, key, q, at);
      return { placeId: place.id, rejected: key };
    });
  }

  /** Brings rejected candidates for a place back into its lookup results. */
  function restoreRejected(placeId: string) {
    const place = placeRow(placeId);
    const n = db.prepare(`UPDATE geocode_decision SET undone_at = ? WHERE place_id = ? AND decision = 'rejected' AND undone_at IS NULL`).run(today().toISOString(), place.id).changes;
    return { placeId: place.id, restored: Number(n) };
  }

  /** Removes coordinates that came from an accepted lookup. The decision stays in the history, marked undone. */
  function undo(placeId: string) {
    const place = placeRow(placeId);
    if (place.coord_source !== 'geocoder') throw new GeocodeError('invalid', 'This place does not have coordinates from a lookup.');
    const at = today().toISOString();
    return tx(db, () => {
      db.prepare('UPDATE places SET lat = NULL, lon = NULL, coord_basis = NULL, coord_source = NULL, updated_at = ? WHERE id = ?').run(at, place.id);
      db.prepare(`UPDATE geocode_decision SET undone_at = ? WHERE place_id = ? AND decision = 'accepted' AND undone_at IS NULL`).run(at, place.id);
      return rowToPlace(db.prepare('SELECT * FROM places WHERE id = ?').get(place.id));
    });
  }

  /** Decision history for one place, newest first. */
  function decisions(placeId: string) {
    return (db.prepare('SELECT decision, candidate, provider, query, decided_at, undone_at FROM geocode_decision WHERE place_id = ? ORDER BY id DESC').all(placeId) as any[]).map((r) => ({
      decision: r.decision as 'accepted' | 'rejected', candidate: JSON.parse(r.candidate) as Partial<GeocodeCandidate>,
      provider: r.provider as string, query: r.query as string, decidedAt: r.decided_at as string, undoneAt: r.undone_at as string | null,
    }));
  }

  /** Forgets every cached answer. Decisions and assigned coordinates are kept. */
  function clearCache() {
    return { deleted: Number(db.prepare('DELETE FROM geocode_cache').run().changes) };
  }

  return { lookup, accept, reject, restoreRejected, undo, decisions, clearCache };
}
export type Geocoder = ReturnType<typeof createGeocoder>;
