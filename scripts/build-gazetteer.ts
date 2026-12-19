// Builds web/public/gazetteer.tsv from GeoNames (https://www.geonames.org, CC BY 4.0): every populated
// place with 1,000+ people, plus country and first-level region names. The app matches place text against it
// offline (src/core/gazetteer.ts). Run when you want fresher data: node scripts/build-gazetteer.ts
import { writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { listZip } from '../src/core/gedzip.ts';
import { fold } from '../src/core/gazetteer.ts';

const BASE = 'https://download.geonames.org/export/dump/';
const get = async (f: string) => {
  const r = await fetch(BASE + f);
  if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};
const [zip, admin, countries] = await Promise.all([get('cities1000.zip'), get('admin1CodesASCII.txt'), get('countryInfo.txt')]);
const e = listZip(zip).find((x) => x.name === 'cities1000.txt');
if (!e || e.method !== 8) throw new Error('cities1000.txt not found or not deflated');
const dv = new DataView(zip.buffer, zip.byteOffset);
const start = e.headerOffset + 30 + dv.getUint16(e.headerOffset + 26, true) + dv.getUint16(e.headerOffset + 28, true);
const cities = inflateRawSync(zip.subarray(start, start + e.compressedSize)).toString('utf8');
const text = (b: Uint8Array) => new TextDecoder().decode(b);

const out = [`# GeoNames, https://www.geonames.org, CC BY 4.0. cities1000, admin1CodesASCII, countryInfo; built ${new Date().toISOString().slice(0, 10)}`];
for (const l of text(countries).split('\n')) { const f = l.split('\t'); if (l && l[0] !== '#' && f[4]) out.push(`C\t${f[0].toLowerCase()}\t${f[4]}`); }
for (const l of text(admin).split('\n')) { const f = l.split('\t'); if (f[1]) { const [cc, code] = f[0].split('.'); out.push(`A\t${cc.toLowerCase()}\t${code}\t${f[1]}`); } }
const LATIN = /^[\p{Script=Latin}\s'.-]+$/u;
let n = 0;
for (const l of cities.split('\n')) {
  const f = l.split('\t');
  if (f.length < 15) continue;
  const pop = Number(f[14]) || 0;
  const own = new Set([fold(f[1]), fold(f[2])]);
  // Other Latin-script names (Köln for Cologne, Göteborg for Gothenburg) for towns big enough to have them.
  const alts = pop >= 15000 ? [...new Set(f[3].split(',').filter((a) => LATIN.test(a)).map(fold))].filter((a) => a && !own.has(a)) : [];
  if (fold(f[2]) !== fold(f[1])) alts.unshift(fold(f[2]));
  out.push(['P', f[1], alts.join(','), f[8].toLowerCase(), f[10], (+f[4]).toFixed(3), (+f[5]).toFixed(3), pop].join('\t'));
  n++;
}
writeFileSync(new URL('../web/public/gazetteer.tsv', import.meta.url), out.join('\n') + '\n');
console.log(`web/public/gazetteer.tsv: ${n} places`);
