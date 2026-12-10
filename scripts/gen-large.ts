// Deterministic synthetic GEDCOM generator for performance smoke tests. Every person is invented.
// Usage: npm run gen:large -- 20000   (writes fixtures/large.ged, which is git-ignored)
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const GIVEN = ['Mary', 'John', 'Anna', 'Erik', 'Zoë', 'Łucja', 'Chinedu', 'Aoife', 'Tomás', 'Ingrid', 'Patrick', 'Grace', 'Søren', 'Amara', 'Liam', 'Nora'];
const SURN = ['Sullivan', 'Lindqvist', 'Okafor', 'Nowak', 'Becker', 'Walsh', 'Ní Bhriain', 'Eze', 'Bennett', 'Daly'];
const PLACES = ['Cork, Ireland', 'Boston, Suffolk, Massachusetts, USA', 'Göteborg, Sweden', 'Lagos, Nigeria', 'Kraków, Poland', 'Springfield'];

export function generateGedcom(target: number, seed = 42): string {
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  type P = { id: number; sex: 'M' | 'F'; given: string; surname: string; birth: number; famc?: number; fams: number[] };
  type F = { id: number; h: number; w: number; year: number; kids: number[] };
  const people: P[] = [];
  const fams: F[] = [];
  const person = (sex: 'M' | 'F', surname: string, birth: number, famc?: number) => {
    const p: P = { id: people.length + 1, sex, given: pick(GIVEN), surname, birth, famc, fams: [] };
    people.push(p);
    return p;
  };
  let gen: P[] = [];
  for (let i = 0; i < Math.max(4, Math.floor(target / 50)); i++) gen.push(person(i % 2 ? 'F' : 'M', pick(SURN), 1700 + Math.floor(rnd() * 20)));
  while (people.length < target) {
    const men = gen.filter((p) => p.sex === 'M'), women = gen.filter((p) => p.sex === 'F');
    const next: P[] = [];
    for (let i = 0; i < Math.min(men.length, women.length) && people.length < target; i++) {
      const h = men[i], w = women[(i * 7) % women.length];
      if (w.fams.length > 1) continue;
      const f: F = { id: fams.length + 1, h: h.id, w: w.id, year: Math.max(h.birth, w.birth) + 20 + Math.floor(rnd() * 8), kids: [] };
      fams.push(f); h.fams.push(f.id); w.fams.push(f.id);
      const n = 1 + Math.floor(rnd() * 4);
      for (let k = 0; k < n && people.length < target; k++) {
        const c = person(rnd() < 0.5 ? 'M' : 'F', h.surname, f.year + 1 + k * 2, f.id);
        f.kids.push(c.id); next.push(c);
      }
    }
    if (!next.length) break;
    gen = next;
  }
  const L: string[] = ['0 HEAD', '1 SOUR RECORDSIFT_SYNTHETIC', '1 GEDC', '2 VERS 5.5.1', '1 CHAR UTF-8', '0 @S1@ SOUR', '1 TITL Synthetic register'];
  for (const p of people) {
    L.push(`0 @I${p.id}@ INDI`, `1 NAME ${p.given} /${p.surname}/`, `1 SEX ${p.sex}`, '1 BIRT', `2 DATE ${rnd() < 0.3 ? 'ABT ' : ''}${p.birth}`, `2 PLAC ${pick(PLACES)}`);
    if (rnd() < 0.4) L.push('2 SOUR @S1@', `3 PAGE p. ${p.id}`);
    if (p.birth < 1900) L.push('1 DEAT', `2 DATE ${p.birth + 40 + Math.floor(rnd() * 40)}`);
    if (p.famc) L.push(`1 FAMC @F${p.famc}@`);
    for (const f of p.fams) L.push(`1 FAMS @F${f}@`);
  }
  for (const f of fams) {
    L.push(`0 @F${f.id}@ FAM`, `1 HUSB @I${f.h}@`, `1 WIFE @I${f.w}@`, '1 MARR', `2 DATE ${f.year}`);
    for (const k of f.kids) L.push(`1 CHIL @I${k}@`);
  }
  L.push('0 TRLR');
  return L.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const n = Number(process.argv[2] ?? 20000);
  const out = resolve(import.meta.dirname, '../fixtures/large.ged');
  writeFileSync(out, generateGedcom(n));
  console.log(`Wrote ${n} synthetic people to ${out}`);
}
