// Offline place matching against a GeoNames extract (web/public/gazetteer.tsv, built by
// scripts/build-gazetteer.ts). Runs where the tree is (the browser tab or the local UI), so place text is
// never sent anywhere. Matches are shown on the map as "matched by name"; they are not saved to the
// database, so coordinates from the file or entered by hand always win.
// ponytail: exact name match on one comma part, narrowed by country and state/province. No fuzzy
// matching, no historical names, no county centroids; add those when real trees show they matter.

export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[łŁ]/g, 'l').replace(/[øØ]/g, 'o').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').replace(/[đĐ]/g, 'd')
  .toLowerCase().replace(/[.'’]/g, '').replace(/\s+/g, ' ').trim();

// Common ways family files name a country that are not the GeoNames country name.
const COUNTRY_ALIASES: Record<string, string[]> = {
  us: ['usa', 'us', 'united states of america', 'america'], gb: ['uk', 'great britain', 'britain', 'england', 'scotland', 'wales', 'northern ireland'],
  ie: ['eire', 'republic of ireland'], se: ['sverige'], no: ['norge'], dk: ['danmark'], fi: ['suomi'], de: ['deutschland'], es: ['espana'],
  it: ['italia'], nl: ['holland', 'the netherlands', 'nederland'], ch: ['schweiz', 'suisse'], at: ['osterreich'], pl: ['polska'],
  cz: ['czech republic'], ru: ['russian federation'], br: ['brasil'], tr: ['turkiye'],
};

export interface Gazetteer {
  country: Map<string, string>; // folded name -> cc
  admin: Map<string, Map<string, string>>; // cc -> folded name or code -> admin1 code
  adminName: Map<string, string>; // "cc.code" -> name
  byName: Map<string, number[]>; // folded place name -> row indexes
  rows: { name: string; cc: string; a1: string; lat: number; lon: number; pop: number }[];
}

export type GazMatch =
  | { kind: 'match'; lat: number; lon: number; name: string; region: string; cc: string; part: string }
  | { kind: 'ambiguous'; part: string; count: number };

/** Parses the file written by scripts/build-gazetteer.ts. */
export function parseGazetteer(text: string): Gazetteer {
  const g: Gazetteer = { country: new Map(), admin: new Map(), adminName: new Map(), byName: new Map(), rows: [] };
  for (const [cc, names] of Object.entries(COUNTRY_ALIASES)) for (const n of names) g.country.set(n, cc);
  const add = (key: string, i: number) => { const a = g.byName.get(key); if (!a) g.byName.set(key, [i]); else if (a.at(-1) !== i) a.push(i); };
  for (const line of text.split('\n')) {
    if (!line || line[0] === '#') continue;
    const f = line.split('\t');
    if (f[0] === 'C') { if (!g.country.has(fold(f[2]))) g.country.set(fold(f[2]), f[1]); continue; }
    if (f[0] === 'A') {
      const m = g.admin.get(f[1]) ?? g.admin.set(f[1], new Map()).get(f[1])!;
      m.set(fold(f[3]), f[2]);
      if (f[1] === 'us' || f[1] === 'ca' || f[1] === 'au') m.set(fold(f[2]), f[2]); // NY, ON, NSW
      g.adminName.set(`${f[1]}.${f[2]}`, f[3]);
      continue;
    }
    // P name alternates cc admin1 lat lon population
    const i = g.rows.push({ name: f[1], cc: f[3], a1: f[4], lat: +f[5], lon: +f[6], pop: +f[7] }) - 1;
    add(fold(f[1]), i);
    if (f[2]) for (const a of f[2].split(',')) add(a, i);
  }
  return g;
}

const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) =>
  111 * Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180));

/** Matches place text such as "St Mary's, Cork, Ireland" or "Brooklyn, Kings, New York, USA". */
export function matchPlace(raw: string, g: Gazetteer): GazMatch | null {
  let parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  let cc: string | null = g.country.get(fold(parts.at(-1)!)) ?? null;
  if (cc && parts.length > 1) parts = parts.slice(0, -1);
  // State, province or county-level region: the most specific part that names one. Only parts before it can be the town.
  let a1: string | null = null;
  for (let i = parts.length - 1; i > 0 && !a1; i--) {
    const key = fold(parts[i]);
    const hits = cc ? (g.admin.get(cc)?.has(key) ? [cc] : []) : [...g.admin].filter(([, m]) => m.has(key)).map(([c]) => c);
    if (hits.length === 1) { cc = hits[0]; a1 = g.admin.get(cc)!.get(key)!; parts = parts.slice(0, i); }
  }
  // One bare name with no country or region ("St. Mary's", "Springfield") is often a church, farm or one of many
  // towns; only a big city is a safe guess.
  const bare = parts.length === 1 && !cc && !a1;
  for (const part of parts) {
    const ids = (g.byName.get(fold(part)) ?? []).filter((i) => (!cc || g.rows[i].cc === cc) && (!a1 || g.rows[i].a1 === a1));
    if (!ids.length) continue;
    const c = ids.map((i) => g.rows[i]).sort((a, b) => b.pop - a.pop);
    // Same name in places far apart, none clearly the main one: leave it for the person to decide.
    const rival = c.find((r) => km(r, c[0]) > 50);
    if (rival && c[0].pop < 5 * rival.pop) return { kind: 'ambiguous', part, count: c.filter((r) => km(r, c[0]) > 50).length + 1 };
    const top = c[0];
    if (bare && top.pop < 100000) return null;
    return { kind: 'match', lat: top.lat, lon: top.lon, name: top.name, region: g.adminName.get(`${top.cc}.${top.a1}`) ?? '', cc: top.cc.toUpperCase(), part };
  }
  return null;
}

export const gazetteerBasis = (m: Extract<GazMatch, { kind: 'match' }>) =>
  `Matched offline by name: "${m.part}" to ${[m.name, m.region, m.cc].filter(Boolean).join(', ')} in GeoNames (CC BY 4.0). Not from your file; check it.`;
